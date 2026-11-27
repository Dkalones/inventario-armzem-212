const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type,Authorization,If-Match",
  "Access-Control-Max-Age": "86400"
};

function response(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS, ...extra }
  });
}
function b64url(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function fromB64url(value) {
  const s = value.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(s + "=".repeat((4 - s.length % 4) % 4));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function hmac(secret, value) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
}
async function issueToken(env) {
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ exp: Date.now() + 7 * 86400000, aud: "buffet" })));
  return payload + "." + b64url(await hmac(env.SESSION_SECRET, payload));
}
async function authorized(request, env) {
  const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token || !env.SESSION_SECRET) return false;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return false;
  const expected = await hmac(env.SESSION_SECRET, payload);
  const received = fromB64url(signature);
  if (expected.length !== received.length || !expected.every((v, i) => v === received[i])) return false;
  try {
    const data = JSON.parse(new TextDecoder().decode(fromB64url(payload)));
    return data.aud === "buffet" && data.exp > Date.now();
  } catch { return false; }
}
function toBase64(bytes) {
  let out = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(out);
}
async function digest(value) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", value))].map(b => b.toString(16).padStart(2, "0")).join("");
}
async function externalize(value, env) {
  if (Array.isArray(value)) return Promise.all(value.map(v => externalize(v, env)));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = await externalize(v, env);
    return out;
  }
  if (typeof value !== "string" || !value.startsWith("data:image/")) return value;
  const match = value.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/);
  if (!match) return value;
  const bytes = Uint8Array.from(atob(match[2]), c => c.charCodeAt(0));
  const key = "photos/" + await digest(bytes);
  await env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: match[1] } });
  return "__BUFFET_R2__:" + key;
}
async function internalize(value, env) {
  if (Array.isArray(value)) return Promise.all(value.map(v => internalize(v, env)));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = await internalize(v, env);
    return out;
  }
  if (typeof value !== "string" || !value.startsWith("__BUFFET_R2__:")) return value;
  const key = value.slice("__BUFFET_R2__:".length);
  const object = await env.PHOTOS.get(key);
  if (!object) return "";
  const bytes = new Uint8Array(await object.arrayBuffer());
  return "data:" + (object.httpMetadata?.contentType || "image/jpeg") + ";base64," + toBase64(bytes);
}
export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
    const url = new URL(request.url);
    if (url.pathname === "/api/health" && request.method === "GET") return response({ ok: true, service: "checklist-buffet-cloud" });
    if (url.pathname === "/api/login" && request.method === "POST") {
      if (!env.ACCESS_CODE || !env.SESSION_SECRET) return response({ error: "Serviço ainda não configurado." }, 503);
      let body;
      try { body = await request.json(); } catch { return response({ error: "Requisição inválida." }, 400); }
      const supplied = String(body.code || "");
      const encoder = new TextEncoder();
      const a = await crypto.subtle.digest("SHA-256", encoder.encode(supplied));
      const b = await crypto.subtle.digest("SHA-256", encoder.encode(env.ACCESS_CODE));
      const aa = new Uint8Array(a), bb = new Uint8Array(b);
      if (aa.length !== bb.length || !aa.every((v, i) => v === bb[i])) return response({ error: "Código de acesso incorreto." }, 401);
      return response({ token: await issueToken(env), expiresIn: 604800 });
    }
    if (url.pathname.startsWith("/api/")) {
      if (!(await authorized(request, env))) return response({ error: "Sessão inválida ou expirada." }, 401);
    }
    if (url.pathname === "/api/data" && request.method === "GET") {
      const row = await env.DB.prepare("SELECT payload, revision, updated_at FROM shared_data WHERE id = 1").first();
      if (!row) return response({ data: null, revision: 0, updatedAt: null });
      let data;
      try { data = await internalize(JSON.parse(row.payload), env); } catch { return response({ error: "Não foi possível ler os dados armazenados." }, 500); }
      return response({ data, revision: row.revision, updatedAt: row.updated_at });
    }
    if (url.pathname === "/api/data" && request.method === "PUT") {
      let body;
      try { body = await request.json(); } catch { return response({ error: "JSON inválido." }, 400); }
      if (!body || typeof body.data !== "object" || !Number.isInteger(body.revision)) return response({ error: "Formato de sincronização inválido." }, 400);
      const current = await env.DB.prepare("SELECT revision FROM shared_data WHERE id = 1").first();
      const currentRevision = current?.revision || 0;
      if (body.revision !== currentRevision) return response({ error: "Os dados foram alterados em outro dispositivo. Atualize antes de salvar.", conflict: true, revision: currentRevision }, 409);
      const stored = await externalize(body.data, env);
      const now = new Date().toISOString();
      const nextRevision = currentRevision + 1;
      await env.DB.prepare("INSERT INTO shared_data (id, payload, revision, updated_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload, revision=excluded.revision, updated_at=excluded.updated_at")
        .bind(JSON.stringify(stored), nextRevision, now).run();
      return response({ ok: true, revision: nextRevision, updatedAt: now });
    }
    return response({ error: "Rota não encontrada." }, 404);
  }
};