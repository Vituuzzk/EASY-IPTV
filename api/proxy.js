// api/proxy.js — proxy reverso mínimo para streams http(s) na Vercel.
//
// Uso: GET /api/proxy?url=<url do stream codificada>
// Sem ?url= responde 400 (o app usa isso para detectar se o proxy existe).
//
// O QUE ESTE ARQUIVO FAZ E O QUE NÃO FAZ
// - Só serve origens permitidas (ALLOWED_ORIGINS, ou o padrão: o próprio
//   site + localhost). Responde CORS só para a origem permitida, nunca "*".
// - Proteção SSRF: resolve o DNS do destino e bloqueia se QUALQUER IP
//   resolvido for privado/reservado. Atenção: a checagem é feita antes do
//   fetch; um DNS malicioso poderia trocar o IP entre a checagem e a
//   conexão (rebinding). Para eliminar isso de vez seria preciso fixar o IP
//   resolvido na conexão (agente HTTP próprio) — fora do escopo aqui.
// - Rate limit em memória por IP (120 req/min). EM SERVERLESS o contador é
//   POR INSTÂNCIA e reseta quando a instância morre ou quando há várias
//   instâncias em paralelo — é um freio, não um limite forte. Para limite
//   forte, use Upstash Rate Limit / Vercel KV.
// - Streaming: o corpo do vídeo é repassado sem carregar tudo na memória.
//   A Vercel Hobby limita a duração da função (~10s): o proxy serve bem
//   playlists .m3u8 e segmentos HLS curtos; vídeos longos progressivos
//   podem ser cortados no meio. Não use o proxy para downloads longos.
// - Sem dependências novas: só Node (dns, stream) e fetch global.

const dns = require("node:dns").promises;
const { Readable } = require("node:stream");

const SITE_ORIGIN = "https://easy-iptv-vituuzzks-projects.vercel.app";
const USER_AGENT = "EasyIPTV-Proxy/1.0";
const FETCH_TIMEOUT_MS = 15000;
const PLAYLIST_MAX_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_REDIRECTS = 5;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 120;

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

// ---------------------------------------------------------------------------
// Origens permitidas
// ---------------------------------------------------------------------------

function allowedOrigins() {
  const raw = process.env.ALLOWED_ORIGINS || "";
  const list = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.length) return list;
  return [SITE_ORIGIN];
}

function isLocalOrigin(origin) {
  let u;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  return (
    u.hostname === "localhost" ||
    u.hostname === "127.0.0.1" ||
    u.hostname === "[::1]"
  );
}

// Origem da requisição: Origin, ou a origem do Referer quando não há Origin.
function requestOrigin(req) {
  const o = req.headers.origin;
  if (typeof o === "string" && o) return o;
  const r = req.headers.referer || req.headers.referrer;
  if (typeof r === "string" && r) {
    try {
      return new URL(r).origin;
    } catch {
      return "";
    }
  }
  return "";
}

function originAllowed(req) {
  const origin = requestOrigin(req);
  // Sem Origin e sem Referer: não é requisição de navegador (curl,
  // healthcheck, o próprio player em mesma origem). Permite — o bloqueio
  // de destino (SSRF) continua valendo para todo mundo.
  if (!origin) return true;
  if (isLocalOrigin(origin)) return true;
  const allowed = allowedOrigins();
  // "*" nunca é aceito, mesmo se alguém configurar por engano.
  if (allowed.includes("*")) return false;
  return allowed.includes(origin);
}

// ---------------------------------------------------------------------------
// Rate limit em memória (por instância — ver o aviso no topo do arquivo)
// ---------------------------------------------------------------------------

const rateMap = new Map(); // ip -> { count, resetAt }

function clientIp(req) {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff) return xff.split(",")[0].trim();
  if (Array.isArray(xff) && xff.length) return String(xff[0]).split(",")[0].trim();
  return (req.socket && req.socket.remoteAddress) || "desconhecido";
}

function rateLimited(ip) {
  const now = Date.now();
  let entry = rateMap.get(ip);
  if (!entry || now >= entry.resetAt) {
    entry = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    rateMap.set(ip, entry);
  }
  entry.count += 1;
  if (rateMap.size > 5000) {
    for (const [key, value] of rateMap) {
      if (now >= value.resetAt) rateMap.delete(key);
    }
  }
  return entry.count > RATE_LIMIT_MAX;
}

// ---------------------------------------------------------------------------
// Checagem de IP privado/reservado (SSRF)
// ---------------------------------------------------------------------------

function ipv4ToInt(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const s of parts) {
    if (!/^\d{1,3}$/.test(s)) return null;
    const v = Number(s);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

function isPrivateIPv4Int(n) {
  const b0 = (n >>> 24) & 0xff;
  const b1 = (n >>> 16) & 0xff;
  if (b0 === 0) return true; // 0.0.0.0/8
  if (b0 === 10) return true; // 10.0.0.0/8
  if (b0 === 100 && b1 >= 64 && b1 <= 127) return true; // 100.64.0.0/10
  if (b0 === 127) return true; // 127.0.0.0/8
  if (b0 === 169 && b1 === 254) return true; // 169.254.0.0/16
  if (b0 === 172 && b1 >= 16 && b1 <= 31) return true; // 172.16.0.0/12
  if (b0 === 192 && b1 === 168) return true; // 192.168.0.0/16
  return false;
}

function isPrivateIPv4(ip) {
  const n = ipv4ToInt(ip);
  if (n === null) return false;
  return isPrivateIPv4Int(n);
}

function expandIPv6(ip) {
  // Expande para 8 grupos numéricos, ou null se inválido.
  let s = ip.toLowerCase();
  if (s.includes(".")) {
    // IPv4 embutido no fim (ex.: ::ffff:1.2.3.4): vira dois grupos.
    const cut = s.lastIndexOf(":");
    const tail = s.slice(cut + 1);
    const n = ipv4ToInt(tail);
    if (n === null) return null;
    s = s.slice(0, cut + 1) + "0:0";
    const groups = expandIPv6(s);
    if (!groups) return null;
    groups[6] = (n >>> 16) & 0xffff;
    groups[7] = n & 0xffff;
    return groups;
  }
  const parts = s.split("::");
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(":") : [];
  const tail = parts.length === 2 ? (parts[1] ? parts[1].split(":") : []) : [];
  if (parts.length === 1 && head.length !== 8) return null;
  const missing = 8 - head.length - tail.length;
  if (missing < 0) return null;
  const groups = [...head, ...Array(missing).fill("0"), ...tail];
  if (groups.length !== 8) return null;
  const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  if (nums.some((n) => Number.isNaN(n))) return null;
  return nums;
}

function isPrivateIP(ip) {
  if (!ip) return true;
  if (ip.includes(":")) {
    // IPv6 (pode ter IPv4 embutido, ex.: ::ffff:1.2.3.4)
    if (ip.includes(".")) {
      const last = ip.split(":").pop();
      return isPrivateIPv4(last);
    }
    const g = expandIPv6(ip);
    if (!g) return true; // não consegui interpretar: bloqueia por segurança
    if (g.every((n) => n === 0)) return true; // :: (não especificado)
    if (g[7] === 1 && g.slice(0, 7).every((n) => n === 0)) return true; // ::1
    if (g[0] >= 0xfc00 && g[0] <= 0xfdff) return true; // fc00::/7 (único local)
    if (g[0] >= 0xfe80 && g[0] <= 0xfebf) return true; // fe80::/10 (link-local)
    // IPv4 mapeado em IPv6 (::ffff:a.b.c.d): vale o IPv4 embutido.
    if (g[5] === 0xffff && g.slice(0, 5).every((n) => n === 0)) {
      const n = ((g[6] << 16) | g[7]) >>> 0;
      return isPrivateIPv4Int(n);
    }
    return false;
  }
  return isPrivateIPv4(ip);
}

// Valida protocolo e resolve o DNS; bloqueia se QUALQUER IP for privado.
async function validateTarget(target) {
  let u;
  try {
    u = new URL(target);
  } catch {
    return { ok: false, error: "url inválida" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { ok: false, error: "url inválida" };
  }
  const host = u.hostname;
  if (!host || host === "localhost" || host.endsWith(".localhost")) {
    return { ok: false, error: "destino bloqueado" };
  }
  let addrs;
  try {
    addrs = await dns.lookup(host, { all: true });
  } catch {
    return { ok: false, error: "não consegui resolver o destino" };
  }
  if (!addrs || !addrs.length) return { ok: false, error: "destino sem endereço" };
  for (const a of addrs) {
    if (isPrivateIP(a.address)) return { ok: false, error: "destino bloqueado" };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Reescrita de playlists .m3u8
// ---------------------------------------------------------------------------

const URI_TAGS = [
  "#EXT-X-KEY",
  "#EXT-X-MAP",
  "#EXT-X-MEDIA",
  "#EXT-X-SESSION-KEY",
  "#EXT-X-I-FRAME-STREAM-INF",
];

function rewritePlaylist(text, base) {
  return text
    .split("\n")
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith("#")) {
        if (URI_TAGS.some((tag) => t.startsWith(tag))) {
          return line.replace(/URI="([^"]+)"/g, (m, uri) => {
            try {
              const abs = new URL(uri, base).toString();
              return `URI="/api/proxy?url=${encodeURIComponent(abs)}"`;
            } catch {
              return m;
            }
          });
        }
        return line;
      }
      try {
        const abs = new URL(t, base).toString();
        return `/api/proxy?url=${encodeURIComponent(abs)}`;
      } catch {
        return line;
      }
    })
    .join("\n");
}

// Lê um stream com limite de bytes (para playlists: não estourar a memória).
async function readLimited(stream, maxBytes) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {}
        throw new Error("playlist muito grande");
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
  return new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

const SAFE_RESPONSE_HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "cache-control",
];

module.exports = async (req, res) => {
  const origin = requestOrigin(req);
  const originOk = originAllowed(req);
  const corsHeaders = {};
  if (origin && originOk) {
    corsHeaders["Access-Control-Allow-Origin"] = origin;
    corsHeaders.Vary = "Origin";
  }
  const sendCors = () => {
    for (const [k, v] of Object.entries(corsHeaders)) res.setHeader(k, v);
  };

  // Preflight CORS.
  if (req.method === "OPTIONS") {
    if (!originOk) {
      res.status(403).send("origem não permitida");
      return;
    }
    sendCors();
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Range");
    res.setHeader("Access-Control-Max-Age", "86400");
    res.status(204).end();
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    sendCors();
    res.status(405).send("método não permitido");
    return;
  }

  // Rate limit por IP.
  if (rateLimited(clientIp(req))) {
    sendCors();
    res.setHeader("Retry-After", "60");
    res.status(429).send("muitas requisições, tente de novo em instantes");
    return;
  }

  if (!originOk) {
    res.status(403).send("origem não permitida");
    return;
  }

  const target = req.query.url;
  if (!target || typeof target !== "string") {
    // Sem ?url= responde 400 — o app usa isso para detectar o proxy.
    sendCors();
    res.status(400).send("url inválida");
    return;
  }

  // Fetch com redirecionamento manual (máx. 5), revalidando cada destino.
  let current = target;
  let upstream = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = await validateTarget(current);
    if (!check.ok) {
      sendCors();
      res.status(400).send(check.error);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    const headers = { "User-Agent": USER_AGENT };
    if (req.headers.range) headers.Range = req.headers.range;
    try {
      upstream = await fetch(current, {
        method: req.method,
        headers,
        redirect: "manual",
        signal: ctrl.signal,
      });
    } catch {
      clearTimeout(timer);
      sendCors();
      res.status(502).send("não consegui buscar o stream");
      return;
    }
    clearTimeout(timer);

    if (REDIRECT_STATUS.has(upstream.status)) {
      const loc = upstream.headers.get("location");
      if (!loc) break; // redirect sem destino: trata como resposta normal
      if (hop === MAX_REDIRECTS) {
        try {
          await upstream.arrayBuffer();
        } catch {}
        sendCors();
        res.status(502).send("redirecionamentos demais");
        return;
      }
      try {
        current = new URL(loc, current).toString();
      } catch {
        sendCors();
        res.status(502).send("redirecionamento inválido");
        return;
      }
      try {
        await upstream.arrayBuffer();
      } catch {}
      upstream = null;
      continue;
    }
    break;
  }

  if (!upstream) {
    sendCors();
    res.status(502).send("não consegui buscar o stream");
    return;
  }

  const ct = upstream.headers.get("content-type") || "";
  let pathname = "";
  try {
    pathname = new URL(current).pathname.toLowerCase();
  } catch {}
  const isPlaylist =
    ct.includes("mpegurl") || ct.includes("x-mpegurl") || pathname.endsWith(".m3u8");

  sendCors();
  res.status(upstream.status);
  for (const h of SAFE_RESPONSE_HEADERS) {
    // Na playlist o texto é reescrito: content-length antigo não vale.
    if (isPlaylist && h === "content-length") continue;
    const v = upstream.headers.get(h);
    if (v) res.setHeader(h, v);
  }

  if (req.method === "HEAD") {
    res.end();
    return;
  }

  if (isPlaylist) {
    let text;
    try {
      text = await readLimited(upstream.body, PLAYLIST_MAX_BYTES);
    } catch {
      res.status(502).send("não consegui ler a playlist");
      return;
    }
    res.setHeader("content-type", "application/vnd.apple.mpegurl");
    res.send(rewritePlaylist(text, current));
    return;
  }

  // Vídeo/segmento: repassa em stream, sem carregar tudo na memória.
  const ctrl = new AbortController();
  const nodeStream = Readable.fromWeb(upstream.body);
  nodeStream.on("error", () => {
    ctrl.abort();
    try {
      res.destroy();
    } catch {}
  });
  req.on("close", () => {
    ctrl.abort();
    try {
      nodeStream.destroy();
    } catch {}
  });
  nodeStream.pipe(res);
};
