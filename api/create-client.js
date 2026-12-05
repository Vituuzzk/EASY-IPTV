// api/create-client.js — cria o login de um cliente do Easy IPTV.
//
// Uso (só o dono, logado no app):
//   GET  /api/create-client            -> { ok: true, configured: true|false }
//   POST /api/create-client            -> cria o usuário no Supabase Auth
//      (e-mail confirmado automaticamente, com a senha informada) e a
//      linha correspondente em public.clients (ou liga o login a uma linha
//      que já existe com esse e-mail e ainda não tem user_id).
//      Corpo JSON: { name, email, password, expires_at, pix_key,
//                    pay_method, status }
//      Cabeçalho: Authorization: Bearer <token da sessão do dono>
//
// O QUE ESTE ARQUIVO FAZ E O QUE NÃO FAZ
// - A chave service_role do Supabase é lida SOMENTE da variável de
//   ambiente SUPABASE_SERVICE_ROLE_KEY. Sem ela, a função responde 501
//   (configured: false) e o painel do app mostra a pendência — o app
//   NUNCA quebra por falta da chave. A chave nunca entra no código,
//   nunca entra no repositório e nunca é registrada em log.
// - O dono é verificado de verdade: o token JWT da sessão é validado no
//   Supabase Auth e o usuário tem que estar na tabela owners. Sem token
//   de dono, a função recusa (401/403). O CORS segue o mesmo padrão do
//   api/proxy.js (ALLOWED_ORIGINS ou o próprio site + localhost).
// - Sem dependências novas: só Node e o fetch global. As chamadas ao
//   Supabase usam a API REST/Auth direto (admin users + PostgREST).
// - Se a linha em clients falhar depois do usuário criado, a função
//   tenta apagar o usuário Auth criado (pra não deixar login órfão).
// - Rate limit em memória (30 req/min por IP). Em serverless o contador
//   é POR INSTÂNCIA — é um freio, não um limite forte, igual ao proxy.
// - Variáveis de ambiente necessárias no Vercel (Production):
//   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.

const SITE_ORIGIN = "https://easy-iptv-vituuzzks-projects.vercel.app";
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 30;
const BODY_MAX_BYTES = 16 * 1024; // 16 KB: só cabem os campos do formulário

// ---------------------------------------------------------------------------
// Origens permitidas (mesmo padrão do api/proxy.js)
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

function corsHeaders(req) {
  const origin = requestOrigin(req);
  const allowed = allowedOrigins();
  if (origin && (allowed.includes(origin) || isLocalOrigin(origin))) {
    return { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
  }
  return {};
}

// ---------------------------------------------------------------------------
// Rate limit em memória por IP (freio, não limite forte — ver proxy.js)
// ---------------------------------------------------------------------------

const rateMap = new Map(); // ip -> { count, resetAt }
function rateLimited(req, res) {
  const ip =
    (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    req.socket?.remoteAddress ||
    "unknown";
  const now = Date.now();
  let slot = rateMap.get(ip);
  if (!slot || now > slot.resetAt) {
    slot = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    rateMap.set(ip, slot);
  }
  slot.count += 1;
  if (slot.count > RATE_LIMIT_MAX) {
    const retry = Math.ceil((slot.resetAt - now) / 1000);
    res
      .status(429)
      .setHeader("Retry-After", String(retry))
      .json({ ok: false, code: "rate_limited", error: "Muitas tentativas. Espere um pouco e tente de novo." });
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

function sendJson(res, status, obj, req) {
  const h = corsHeaders(req);
  for (const k of Object.keys(h)) res.setHeader(k, h[k]);
  res.status(status).json(obj);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let tooBig = false;
    req.on("data", (c) => {
      size += c.length;
      if (size > BODY_MAX_BYTES) {
        tooBig = true;
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (tooBig) return reject(new Error("body_too_big"));
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        reject(new Error("bad_json"));
      }
    });
    req.on("error", reject);
  });
}

function isValidEmail(email) {
  return typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

function supabaseEnv() {
  const url = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
  return {
    url,
    anonKey: process.env.SUPABASE_ANON_KEY || "",
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || "",
    configured: Boolean(url && process.env.SUPABASE_SERVICE_ROLE_KEY),
  };
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

module.exports = async (req, res) => {
  const cors = corsHeaders(req);

  if (req.method === "OPTIONS") {
    for (const k of Object.keys(cors)) res.setHeader(k, cors[k]);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.status(204).end();
    return;
  }

  const env = supabaseEnv();

  // Sonda de configuração: o painel do app usa pra saber se pode criar logins.
  if (req.method === "GET") {
    sendJson(res, 200, { ok: true, configured: env.configured }, req);
    return;
  }

  if (req.method !== "POST") {
    sendJson(res, 405, { ok: false, code: "method", error: "Use POST." }, req);
    return;
  }

  if (rateLimited(req, res)) return;

  if (!env.configured) {
    sendJson(
      res,
      501,
      {
        ok: false,
        code: "not_configured",
        error:
          "A criação de login ainda não foi ligada: falta configurar SUPABASE_SERVICE_ROLE_KEY (e SUPABASE_URL) nas variáveis de ambiente do projeto no Vercel.",
      },
      req
    );
    return;
  }

  // -------------------------------------------------------------------------
  // 1. Quem chamou tem que ser o dono (token JWT da sessão + tabela owners)
  // -------------------------------------------------------------------------
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token) {
    sendJson(res, 401, { ok: false, code: "unauthorized", error: "Entre como dono pra criar clientes." }, req);
    return;
  }

  let caller;
  try {
    const r = await fetch(env.url + "/auth/v1/user", {
      headers: { apikey: env.anonKey, Authorization: "Bearer " + token },
    });
    if (!r.ok) {
      sendJson(res, 401, { ok: false, code: "unauthorized", error: "Sessão inválida. Entre de novo como dono." }, req);
      return;
    }
    caller = await r.json();
  } catch {
    sendJson(res, 502, { ok: false, code: "auth_unreachable", error: "Não consegui confirmar sua sessão agora. Tente de novo." }, req);
    return;
  }

  try {
    const r = await fetch(
      env.url + "/rest/v1/owners?select=user_id&user_id=eq." + encodeURIComponent(caller.id),
      {
        headers: {
          apikey: env.serviceKey,
          Authorization: "Bearer " + env.serviceKey,
        },
      }
    );
    const rows = await r.json().catch(() => []);
    if (!r.ok || !Array.isArray(rows) || rows.length === 0) {
      sendJson(res, 403, { ok: false, code: "forbidden", error: "Só o dono pode criar clientes." }, req);
      return;
    }
  } catch {
    sendJson(res, 502, { ok: false, code: "auth_unreachable", error: "Não consegui confirmar que você é o dono agora. Tente de novo." }, req);
    return;
  }

  // -------------------------------------------------------------------------
  // 2. Validação do formulário
  // -------------------------------------------------------------------------
  let body;
  try {
    body = await readBody(req);
  } catch (e) {
    sendJson(
      res,
      400,
      { ok: false, code: "bad_body", error: "Não consegui ler os dados do formulário. Tente de novo." },
      req
    );
    return;
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const expires_at =
    typeof body.expires_at === "string" && body.expires_at.trim() ? body.expires_at.trim() : null;
  const pix_key = typeof body.pix_key === "string" && body.pix_key.trim() ? body.pix_key.trim() : null;
  const pay_method =
    typeof body.pay_method === "string" && body.pay_method.trim() ? body.pay_method.trim() : null;
  const status = body.status === "suspenso" || body.status === "cancelado" ? body.status : "ativo";

  if (!name) {
    sendJson(res, 400, { ok: false, code: "bad_name", error: "Preencha o nome do cliente." }, req);
    return;
  }
  if (!isValidEmail(email)) {
    sendJson(res, 400, { ok: false, code: "bad_email", error: "O e-mail do login não parece válido." }, req);
    return;
  }
  if (password.length < 6) {
    sendJson(res, 400, { ok: false, code: "bad_password", error: "A senha inicial precisa de pelo menos 6 caracteres." }, req);
    return;
  }

  const sbHeaders = {
    apikey: env.serviceKey,
    Authorization: "Bearer " + env.serviceKey,
    "Content-Type": "application/json",
  };

  // -------------------------------------------------------------------------
  // 3. Linha em clients que já existe com esse e-mail?
  // -------------------------------------------------------------------------
  let existing = null;
  try {
    const r = await fetch(
      env.url + "/rest/v1/clients?select=id,user_id&contact=eq." + encodeURIComponent(email),
      { headers: sbHeaders }
    );
    const rows = await r.json().catch(() => []);
    if (r.ok && Array.isArray(rows) && rows.length) existing = rows[0];
  } catch {
    // Se a leitura falhar, segue: o insert vai dizer se deu problema.
  }
  if (existing && existing.user_id) {
    sendJson(
      res,
      409,
      { ok: false, code: "already_linked", error: "Esse e-mail já tem um login ligado a um cliente." },
      req
    );
    return;
  }

  // -------------------------------------------------------------------------
  // 4. Cria o usuário no Supabase Auth (e-mail já confirmado)
  // -------------------------------------------------------------------------
  let userId = null;
  try {
    const r = await fetch(env.url + "/auth/v1/admin/users", {
      method: "POST",
      headers: sbHeaders,
      body: JSON.stringify({
        email,
        password,
        email_confirm: true,
        user_metadata: { name },
      }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = String((data && (data.msg || data.message || data.error_description)) || "");
      if (/already exists|already registered|already been registered/i.test(msg)) {
        sendJson(res, 409, { ok: false, code: "email_exists", error: "Já existe um login com esse e-mail." }, req);
        return;
      }
      sendJson(res, 500, { ok: false, code: "auth_create_failed", error: "Não consegui criar o login: " + (msg || "erro no Supabase Auth.") }, req);
      return;
    }
    userId = data.id;
  } catch {
    sendJson(res, 502, { ok: false, code: "auth_unreachable", error: "Não consegui falar com o Supabase Auth agora. Tente de novo." }, req);
    return;
  }

  // -------------------------------------------------------------------------
  // 5. Liga o login à linha em clients (cria ou atualiza a existente)
  // -------------------------------------------------------------------------
  const row = {
    name,
    contact: email,
    user_id: userId,
    expires_at,
    status,
    pix_key,
    pay_method,
  };
  try {
    let r;
    if (existing) {
      r = await fetch(env.url + "/rest/v1/clients?id=eq." + encodeURIComponent(existing.id), {
        method: "PATCH",
        headers: { ...sbHeaders, Prefer: "return=representation" },
        body: JSON.stringify(row),
      });
    } else {
      r = await fetch(env.url + "/rest/v1/clients", {
        method: "POST",
        headers: { ...sbHeaders, Prefer: "return=representation" },
        body: JSON.stringify(row),
      });
    }
    const saved = await r.json().catch(() => []);
    if (!r.ok) {
      // Desfaz o usuário criado pra não deixar login órfão.
      try {
        await fetch(env.url + "/auth/v1/admin/users/" + encodeURIComponent(userId), {
          method: "DELETE",
          headers: sbHeaders,
        });
      } catch {}
      const msg = String((saved && (saved.message || saved.msg)) || "");
      sendJson(
        res,
        500,
        { ok: false, code: "client_save_failed", error: "O login foi criado, mas não consegui salvar o cliente: " + (msg || "erro no banco.") + " O login foi desfeito — tente de novo." },
        req
      );
      return;
    }
    const clientId = Array.isArray(saved) && saved.length ? saved[0].id : existing ? existing.id : null;
    sendJson(res, 200, { ok: true, user_id: userId, client_id: clientId, linked: Boolean(existing) }, req);
  } catch {
    try {
      await fetch(env.url + "/auth/v1/admin/users/" + encodeURIComponent(userId), {
        method: "DELETE",
        headers: sbHeaders,
      });
    } catch {}
    sendJson(res, 502, { ok: false, code: "client_save_failed", error: "Não consegui salvar o cliente agora. O login foi desfeito — tente de novo." }, req);
  }
};
