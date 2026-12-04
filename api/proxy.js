// api/proxy.js — Vercel serverless: re-serve um stream http(s) por https.
// Uso: /api/proxy?url=<url do stream codificada>
// Só aceita http/https e bloqueia localhost/redes privadas (proteção SSRF).
// Dentro de playlists .m3u8, reescreve os links relativos (segmentos e chaves)
// para também passarem pelo proxy, e repassa Range (pra vídeo sob demanda).

const BLOCKED_HOST = /^(localhost|127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|0\.0\.0\.0|\[::1\])/i;

function isAllowed(target) {
  let u;
  try {
    u = new URL(target);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (BLOCKED_HOST.test(u.hostname)) return false;
  return true;
}

function rewritePlaylist(text, base) {
  return text
    .split("\n")
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith("#EXT-X-KEY")) {
        return line.replace(/URI="([^"]+)"/, (m, uri) => {
          try {
            const abs = new URL(uri, base).toString();
            return `URI="/api/proxy?url=${encodeURIComponent(abs)}"`;
          } catch {
            return m;
          }
        });
      }
      if (t.startsWith("#")) return line;
      try {
        const abs = new URL(t, base).toString();
        return `/api/proxy?url=${encodeURIComponent(abs)}`;
      } catch {
        return line;
      }
    })
    .join("\n");
}

module.exports = async (req, res) => {
  const target = req.query.url;
  if (!target || !isAllowed(target)) {
    res.status(400).send("url inválida");
    return;
  }

  const headers = {};
  if (req.headers.range) headers.Range = req.headers.range;
  if (req.headers["user-agent"]) headers["User-Agent"] = req.headers["user-agent"];

  let upstream;
  try {
    upstream = await fetch(target, { headers, redirect: "follow" });
  } catch (e) {
    res.status(502).send("não consegui buscar o stream");
    return;
  }

  const ct = upstream.headers.get("content-type") || "";
  res.status(upstream.status);
  for (const h of ["content-type", "content-length", "accept-ranges", "content-range", "cache-control"]) {
    const v = upstream.headers.get(h);
    if (v) res.setHeader(h, v);
  }
  res.setHeader("Access-Control-Allow-Origin", "*");

  const isPlaylist =
    ct.includes("mpegurl") || ct.includes("x-mpegurl") || target.toLowerCase().includes(".m3u8");

  if (isPlaylist) {
    const text = await upstream.text();
    res.setHeader("content-type", "application/vnd.apple.mpegurl");
    res.send(rewritePlaylist(text, target));
    return;
  }

  const buf = Buffer.from(await upstream.arrayBuffer());
  res.send(buf);
};
