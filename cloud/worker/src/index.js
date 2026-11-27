const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type,Authorization",
  "Access-Control-Max-Age": "86400"
};
const CHUNK_SIZE = 900_000; // bytes UTF-8 por linha, abaixo do limite de 2 MB do D1
const MAX_PAYLOAD_BYTES = 40 * 1024 * 1024; // margem abaixo do limite de 50 MB por resultado

function response(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS }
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
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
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
  let received;
  try { received = fromB64url(signature); } catch { return false; }
  if (expected.length !== received.length || !expected.every((v, i) => v === received[i])) return false;
  try {
    const data = JSON.parse(new TextDecoder().decode(fromB64url(payload)));
    return data.aud === "buffet" && data.exp > Date.now();
  } catch { return false; }
}
async function readData(env) {
  const meta = await env.DB.prepare("SELECT revision, updated_at, chunk_count FROM shared_data_meta WHERE id = 1").first();
  if (!meta) return { data: null, revision: 0, updatedAt: null };
  const rows = await env.DB.prepare("SELECT payload FROM shared_data_chunks WHERE id = 1 ORDER BY chunk_index").all();
  const serialized = (rows.results || []).map(row => row.payload).join("");
  if ((rows.results || []).length !== meta.chunk_count) throw new Error("Dados incompletos no banco.");
  return { data: JSON.parse(serialized), revision: meta.revision, updatedAt: meta.updated_at };
}
export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
    const url = new URL(request.url);
    if (url.pathname === "/api/health" && request.method === "GET") return response({ ok: true, service: "checklist-buffet-d1" });
    if (url.pathname === "/api/login" && request.method === "POST") {
      if (!env.ACCESS_CODE || !env.SESSION_SECRET) return response({ error: "Serviço ainda não configurado." }, 503);
      let body;
      try { body = await request.json(); } catch { return response({ error: "Requisição inválida." }, 400); }
      const encoder = new TextEncoder();
      const a = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(String(body.code || ""))));
      const b = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(env.ACCESS_CODE)));
      if (a.length !== b.length || !a.every((v, i) => v === b[i])) return response({ error: "Código de acesso incorreto." }, 401);
      return response({ token: await issueToken(env), expiresIn: 604800 });
    }
    if (url.pathname.startsWith("/api/") && !(await authorized(request, env))) return response({ error: "Sessão inválida ou expirada." }, 401);
    if (url.pathname === "/api/data" && request.method === "GET") {
      try { return response(await readData(env)); }
      catch (error) { return response({ error: error.message || "Não foi possível ler os dados." }, 500); }
    }
    if (url.pathname === "/api/data" && request.method === "PUT") {
      let body;
      try { body = await request.json(); } catch { return response({ error: "JSON inválido." }, 400); }
      if (!body || typeof body.data !== "object" || !Number.isInteger(body.revision)) return response({ error: "Formato de sincronização inválido." }, 400);
      const current = await env.DB.prepare("SELECT revision FROM shared_data_meta WHERE id = 1").first();
      const currentRevision = current?.revision || 0;
      if (body.revision !== currentRevision) return response({ error: "Os dados foram alterados em outro dispositivo. Atualize antes de salvar.", conflict: true, revision: currentRevision }, 409);
      const serialized = JSON.stringify(body.data);
      const encoder = new TextEncoder();
      const totalBytes = encoder.encode(serialized).byteLength;
      if (totalBytes > MAX_PAYLOAD_BYTES) return response({ error: "Os dados ultrapassam 40 MB. Reduza fotos/históricos ou faça uma limpeza antes de sincronizar." }, 413);
      const chunks = [];
      let current = "";
      let currentBytes = 0;
      // Itera por pontos de código para nunca separar pares substitutos Unicode.
      for (const character of serialized) {
        const bytes = encoder.encode(character).byteLength;
        if (currentBytes + bytes > CHUNK_SIZE && current) {
          chunks.push(current);
          current = "";
          currentBytes = 0;
        }
        current += character;
        currentBytes += bytes;
      }
      if (current) chunks.push(current);
      if (!chunks.length) chunks.push("{}");
      const now = new Date().toISOString();
      const nextRevision = currentRevision + 1;
      const statements = [
        env.DB.prepare("DELETE FROM shared_data_chunks WHERE id = 1"),
        ...chunks.map((payload, index) => env.DB.prepare("INSERT INTO shared_data_chunks (id, chunk_index, payload) VALUES (1, ?, ?)").bind(index, payload)),
        env.DB.prepare("INSERT INTO shared_data_meta (id, revision, updated_at, chunk_count) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, updated_at=excluded.updated_at, chunk_count=excluded.chunk_count").bind(nextRevision, now, chunks.length)
      ];
      try {
        await env.DB.batch(statements);
        return response({ ok: true, revision: nextRevision, updatedAt: now, chunks: chunks.length });
      } catch (error) { return response({ error: error.message || "Falha ao gravar no D1." }, 500); }
    }
    return response({ error: "Rota não encontrada." }, 404);
  }
};