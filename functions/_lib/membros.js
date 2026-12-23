// Área de membros O JP Viaja — núcleo das Pages Functions /api/membros/*
//
// Decisões (João, 13/12/2026):
// - HeroSpark só processa pagamento; a área de membros é própria.
// - Vídeos privados no Cloudflare R2 (binding MEMBROS_VIDEOS), servidos com
//   Range somente para quem tem entitlement ativo do curso.
// - Uma conta só: muse.ojpviaja.com.br (entrada do curso Muse) e
//   app.ojpviaja.com.br (casa da comunidade) compartilham a sessão via
//   cookie Domain=.ojpviaja.com.br.
// - Curso avulso e comunidade são entitlements separados por origem/produto:
//   cancelar a comunidade nunca remove o curso comprado.
// - Login sem senha: link por e-mail (Resend, remetente avisos.ojpviaja.com.br).
//   A conta nasce da compra (webhook) ou de inserção manual; pedir link não
//   cria conta e a resposta é sempre genérica (sem enumerar e-mails).
//
// Bindings/vars esperados: MEMBROS_DB (D1), MEMBROS_VIDEOS (R2),
// RESEND_API_KEY, HEROSPARK_WEBHOOK_SECRET. Ver membros/README.md.

const COOKIE_NAME = "ojpv_session";
const ALLOWED_HOSTS = new Set([
  "muse.ojpviaja.com.br",
  "app.ojpviaja.com.br",
  "ojpviaja.com.br",
  "www.ojpviaja.com.br",
]);
const DEFAULT_FROM = "O JP Viaja <acesso@avisos.ojpviaja.com.br>";
const LOGIN_RATE_EMAIL_PER_HOUR = 5;
const LOGIN_RATE_IP_PER_HOUR = 20;

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

function nowISO() {
  return new Date().toISOString();
}
function isoPlus(ms) {
  return new Date(Date.now() + ms).toISOString();
}
function uuid() {
  return crypto.randomUUID();
}
function randomToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function sha256Hex(text) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(String(text))
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
// Comparação em tempo constante via hash (não vaza tamanho nem prefixo).
async function timingSafeEqual(a, b) {
  const [ha, hb] = await Promise.all([sha256Hex(a), sha256Hex(b)]);
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha.charCodeAt(i) ^ hb.charCodeAt(i);
  return diff === 0;
}
function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}
function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 254;
}
function clientIp(request) {
  return (
    request.headers.get("cf-connecting-ip") ||
    (request.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
    "unknown"
  );
}
function isTestMode(env) {
  return String(env.MEMBROS_TEST_MODE || "") === "1";
}

const BASE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};
function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...BASE_HEADERS, ...extraHeaders },
  });
}
function jsonError(status, code, message, extraHeaders = {}) {
  return json({ error: { code, message } }, status, extraHeaders);
}
async function readJsonBody(request, maxBytes = 64 * 1024) {
  const text = await request.text();
  if (text.length > maxBytes) throw new Error("body_too_large");
  if (!text.trim()) return {};
  return JSON.parse(text);
}

// Redirect seguro: só caminho relativo interno ou host conhecido do projeto.
function sanitizeNext(next, requestUrl) {
  const fallback = "/";
  if (!next || typeof next !== "string") return fallback;
  const value = next.trim();
  if (value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")) {
    return value;
  }
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && ALLOWED_HOSTS.has(url.hostname.toLowerCase())) {
      return url.toString();
    }
    if (
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1")
    ) {
      return url.toString();
    }
  } catch (_) {}
  return fallback;
}

// CSRF p/ POST autenticado: Origin/Referer de host permitido OU header
// customizado (que um form cross-site não consegue enviar sem preflight).
function csrfOk(request, url) {
  if (request.headers.get("x-ojpv-client")) return true;
  const origin = request.headers.get("origin") || request.headers.get("referer");
  if (!origin) return false;
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return (
      host === url.hostname.toLowerCase() ||
      ALLOWED_HOSTS.has(host) ||
      host === "localhost" ||
      host === "127.0.0.1"
    );
  } catch (_) {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Sessão / cookie
// ---------------------------------------------------------------------------

const DEFAULT_SESSION_DAYS = 90;
const SESSION_RENEW_AFTER_MS = 24 * 60 * 60 * 1000;

function sessionDays(env) {
  const n = Number(env.MEMBROS_SESSION_DAYS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_SESSION_DAYS;
}
function sessionHeaders(user) {
  return user?.refreshCookie ? { "Set-Cookie": user.refreshCookie } : {};
}
function cookieHeader(url, token, maxAgeSeconds) {
  const host = url.hostname.toLowerCase();
  const parts = [
    `${COOKIE_NAME}=${token}`,
    "Path=/",
    `Max-Age=${maxAgeSeconds}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  // Secure sempre, exceto dev local em http://localhost.
  if (!(url.protocol === "http:" && (host === "localhost" || host === "127.0.0.1"))) {
    parts.push("Secure");
  }
  // Uma conta nos dois subdomínios: cookie compartilhado do domínio raiz.
  if (host === "ojpviaja.com.br" || host.endsWith(".ojpviaja.com.br")) {
    parts.push("Domain=.ojpviaja.com.br");
  }
  return parts.join("; ");
}
function parseCookies(request) {
  const out = {};
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return out;
}

async function audit(db, userId, action, metadata) {
  try {
    await db
      .prepare(
        "INSERT INTO membros_audit_log (id, user_id, action, metadata_json, created_at) VALUES (?, ?, ?, ?, ?)"
      )
      .bind(uuid(), userId || null, action, metadata ? JSON.stringify(metadata) : null, nowISO())
      .run();
  } catch (_) {
    // Auditoria nunca derruba o fluxo principal.
  }
}

async function getSessionUser(db, request, { env = {}, url = null, renew = true } = {}) {
  const token = parseCookies(request)[COOKIE_NAME];
  if (!token) return null;
  const hash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT s.id AS session_id, s.expires_at, s.revoked_at, s.last_seen_at,
              u.id AS user_id, u.email, u.name, u.status
         FROM membros_sessions s JOIN membros_users u ON u.id = s.user_id
        WHERE s.token_hash = ?`
    )
    .bind(hash)
    .first();
  const now = nowISO();
  if (!row || row.revoked_at || row.expires_at <= now || row.status !== "active") {
    return null;
  }

  let refreshCookie = null;
  const days = sessionDays(env);
  const sessionMs = days * 24 * 60 * 60 * 1000;
  const expiresAtMs = Date.parse(row.expires_at);
  // Renova no máximo 1x/dia: quando já passou pelo menos um dia desde a
  // emissão/última renovação, empurra a validade para 90 dias a partir do uso.
  // Sessões antigas de 30 dias entram nessa regra no primeiro acesso válido.
  const shouldRenew =
    renew &&
    url &&
    Number.isFinite(expiresAtMs) &&
    expiresAtMs < Date.now() + sessionMs - SESSION_RENEW_AFTER_MS;

  if (shouldRenew) {
    const renewedExpiresAt = isoPlus(sessionMs);
    try {
      const updated = await db
        .prepare(
          `UPDATE membros_sessions
              SET expires_at = ?, last_seen_at = ?
            WHERE id = ? AND revoked_at IS NULL AND expires_at > ? AND expires_at < ?`
        )
        .bind(
          renewedExpiresAt,
          now,
          row.session_id,
          now,
          new Date(Date.now() + sessionMs - SESSION_RENEW_AFTER_MS).toISOString()
        )
        .run();
      if (Number(updated?.meta?.changes || 0) === 1) {
        refreshCookie = cookieHeader(url, token, days * 24 * 60 * 60);
      }
    } catch (_) {
      // Falha de renovação não derruba um acesso ainda válido.
    }
  } else if (!row.last_seen_at || row.last_seen_at < isoPlus(-60 * 60 * 1000)) {
    // last_seen no máximo 1x/hora para não escrever a cada request.
    try {
      await db
        .prepare(
          "UPDATE membros_sessions SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL AND expires_at > ?"
        )
        .bind(now, row.session_id, now)
        .run();
    } catch (_) {}
  }

  return {
    id: row.user_id,
    email: row.email,
    name: row.name,
    sessionId: row.session_id,
    refreshCookie,
  };
}

async function createSession(db, env, request, url, userId) {
  const token = randomToken();
  const hash = await sha256Hex(token);
  const days = sessionDays(env);
  await db
    .prepare(
      `INSERT INTO membros_sessions (id, user_id, token_hash, expires_at, user_agent, ip, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      uuid(),
      userId,
      hash,
      isoPlus(days * 24 * 60 * 60 * 1000),
      (request.headers.get("user-agent") || "").slice(0, 300),
      clientIp(request),
      nowISO(),
      nowISO()
    )
    .run();
  await db
    .prepare("UPDATE membros_users SET last_login_at = ?, updated_at = ? WHERE id = ?")
    .bind(nowISO(), nowISO(), userId)
    .run();
  return cookieHeader(url, token, days * 24 * 60 * 60);
}

// ---------------------------------------------------------------------------
// Acesso (entitlements)
// ---------------------------------------------------------------------------

async function activeEntitlements(db, userId) {
  const now = nowISO();
  const { results } = await db
    .prepare(
      `SELECT e.id, e.source, e.source_ref, e.offer_ref, e.starts_at, e.ends_at,
              p.slug AS product_slug, p.name AS product_name
         FROM membros_user_entitlements e JOIN membros_products p ON p.id = e.product_id
        WHERE e.user_id = ? AND e.status = 'active'
          AND e.starts_at <= ? AND (e.ends_at IS NULL OR e.ends_at > ?)
        ORDER BY e.created_at`
    )
    .bind(userId, now, now)
    .all();
  return results || [];
}

async function hasCourseAccess(db, userId, courseId) {
  const now = nowISO();
  const row = await db
    .prepare(
      `SELECT 1 AS ok
         FROM membros_user_entitlements e
         JOIN membros_product_courses pc ON pc.product_id = e.product_id
        WHERE e.user_id = ? AND pc.course_id = ? AND e.status = 'active'
          AND e.starts_at <= ? AND (e.ends_at IS NULL OR e.ends_at > ?)
        LIMIT 1`
    )
    .bind(userId, courseId, now, now)
    .first();
  return Boolean(row);
}

// ---------------------------------------------------------------------------
// E-mail de acesso (Resend)
// ---------------------------------------------------------------------------

function loginTokenMinutes(env) {
  const n = Number(env.MEMBROS_LOGIN_TOKEN_MINUTES);
  return Number.isFinite(n) && n > 0 ? n : 30;
}

// Cria o token (invalida os anteriores não usados) e tenta enviar o e-mail.
// Retorna { token, emailed }. Quem chama decide se pode expor o token
// (só em MEMBROS_TEST_MODE=1; em produção nunca).
async function issueLoginLink(db, env, { user, baseUrl, next, ip }) {
  const token = randomToken();
  const hash = await sha256Hex(token);
  const now = nowISO();
  await db
    .prepare(
      "UPDATE membros_login_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL"
    )
    .bind(now, user.id)
    .run();
  await db
    .prepare(
      `INSERT INTO membros_login_tokens (id, user_id, token_hash, expires_at, requested_ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(uuid(), user.id, hash, isoPlus(loginTokenMinutes(env) * 60 * 1000), ip || null, now)
    .run();

  const link = new URL("/api/membros/auth/verify", baseUrl);
  link.searchParams.set("token", token);
  if (next) link.searchParams.set("next", next);

  let emailed = false;
  if (env.RESEND_API_KEY) {
    const firstName = (user.name || "").trim().split(/\s+/)[0];
    const greeting = firstName ? `Oi, ${firstName}.` : "Oi.";
    const minutes = loginTokenMinutes(env);
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: env.MEMBROS_EMAIL_FROM || DEFAULT_FROM,
          to: [user.email],
          subject: "Seu acesso à área de membros O JP Viaja",
          text:
            `${greeting}\n\n` +
            `Use este link para entrar na área de membros (vale por ${minutes} minutos e só pode ser usado uma vez):\n\n` +
            `${link.toString()}\n\n` +
            `Se você não pediu este acesso, ignore este e-mail.\n\nO JP Viaja`,
          html:
            `<p>${greeting}</p>` +
            `<p>Use o botão abaixo para entrar na área de membros. O link vale por ${minutes} minutos e só pode ser usado uma vez.</p>` +
            `<p><a href="${link.toString()}">Entrar na área de membros</a></p>` +
            `<p>Se você não pediu este acesso, ignore este e-mail.</p><p>O JP Viaja</p>`,
        }),
      });
      emailed = res.ok;
      if (!res.ok) console.error("resend_failed", res.status);
    } catch (err) {
      console.error("resend_error", String(err && err.message));
    }
  }
  return { token, link: link.toString(), emailed };
}

// ---------------------------------------------------------------------------
// Auth: pedir link / verificar / sair
// ---------------------------------------------------------------------------

async function rateLimitExceeded(db, kind, key, limit) {
  const keyHash = await sha256Hex(key);
  const since = isoPlus(-60 * 60 * 1000);
  const row = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM membros_rate_limit_events WHERE kind = ? AND key_hash = ? AND created_at > ?"
    )
    .bind(kind, keyHash, since)
    .first();
  return { exceeded: Number(row?.n || 0) >= limit, keyHash };
}

async function actionRequestLink({ request, env, db, url }) {
  if (request.method !== "POST") return jsonError(405, "method_not_allowed", "Método não permitido.");
  let body;
  try {
    body = await readJsonBody(request);
  } catch (_) {
    return jsonError(400, "invalid_json", "Corpo inválido.");
  }
  const email = normalizeEmail(body.email);
  if (!isValidEmail(email)) {
    return jsonError(400, "invalid_email", "Informe um e-mail válido.");
  }
  // Sem provedor configurado, não fingimos envio. A resposta é igual para
  // qualquer e-mail e acontece antes da consulta de conta, sem vazar cadastro.
  if (!env.RESEND_API_KEY && !isTestMode(env)) {
    return jsonError(
      503,
      "email_unavailable",
      "O acesso por e-mail está em configuração no momento. Tente novamente mais tarde ou fale com o suporte em contato@ojpviaja.com.br."
    );
  }
  const ip = clientIp(request);
  const [byEmail, byIp] = await Promise.all([
    rateLimitExceeded(db, "login_email", email, LOGIN_RATE_EMAIL_PER_HOUR),
    rateLimitExceeded(db, "login_ip", ip, LOGIN_RATE_IP_PER_HOUR),
  ]);
  if (byEmail.exceeded || byIp.exceeded) {
    return jsonError(429, "rate_limited", "Muitos pedidos de acesso. Aguarde um pouco e tente de novo.");
  }
  const now = nowISO();
  await db
    .prepare("INSERT INTO membros_rate_limit_events (id, kind, key_hash, created_at) VALUES (?, ?, ?, ?)")
    .bind(uuid(), "login_email", byEmail.keyHash, now)
    .run();
  await db
    .prepare("INSERT INTO membros_rate_limit_events (id, kind, key_hash, created_at) VALUES (?, ?, ?, ?)")
    .bind(uuid(), "login_ip", byIp.keyHash, now)
    .run();
  // Limpeza oportunista (barata, indexada por created_at via kind/key; volume baixo).
  try {
    await db
      .prepare("DELETE FROM membros_rate_limit_events WHERE created_at < ?")
      .bind(isoPlus(-48 * 60 * 60 * 1000))
      .run();
  } catch (_) {}

  // Resposta sempre genérica: não revela se o e-mail tem conta.
  // Token só é criado/enviado se existir usuário ativo (conta nasce da compra).
  const user = await db
    .prepare("SELECT id, email, name, status FROM membros_users WHERE email = ?")
    .bind(email)
    .first();
  let dev = null;
  if (user && user.status === "active") {
    const next = sanitizeNext(body.next, url);
    const issued = await issueLoginLink(db, env, {
      user,
      baseUrl: url.origin,
      next: next === "/" ? null : next,
      ip,
    });
    if (isTestMode(env)) dev = { dev_token: issued.token, dev_link: issued.link, emailed: issued.emailed };
  }
  return json({
    ok: true,
    message:
      "Se este e-mail tiver acesso, o link de entrada foi solicitado. Confira sua caixa de entrada e o spam; se não chegar em alguns minutos, peça novamente ou fale com o suporte em contato@ojpviaja.com.br.",
    ...(dev || {}),
  });
}

function verifyErrorPage() {
  const html =
    "<!doctype html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\">" +
    "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
    "<title>Link inválido — O JP Viaja</title></head><body style=\"font-family:system-ui,sans-serif;padding:2rem;max-width:32rem;margin:auto\">" +
    "<h1>Este link não vale mais</h1>" +
    "<p>Ele pode ter expirado ou já ter sido usado. Volte à página de entrada e peça um novo link de acesso.</p>" +
    "</body></html>";
  return new Response(html, {
    status: 401,
    headers: { "Content-Type": "text/html; charset=utf-8", ...BASE_HEADERS },
  });
}

async function actionVerify({ request, env, db, url }) {
  if (request.method !== "GET" && request.method !== "POST") {
    return jsonError(405, "method_not_allowed", "Método não permitido.");
  }
  let token = url.searchParams.get("token") || "";
  let next = url.searchParams.get("next") || "";
  let wantsJson = request.method === "POST";
  if (request.method === "POST") {
    const contentType = request.headers.get("content-type") || "";
    try {
      if (contentType.includes("application/json")) {
        const body = await readJsonBody(request);
        token = token || String(body.token || "");
        next = next || String(body.next || "");
      } else {
        const form = await request.formData();
        token = token || String(form.get("token") || "");
        next = next || String(form.get("next") || "");
        wantsJson = false;
      }
    } catch (_) {
      return jsonError(400, "invalid_body", "Corpo inválido.");
    }
  }
  const fail = () =>
    wantsJson
      ? jsonError(401, "invalid_token", "Link inválido, expirado ou já usado. Peça um novo.")
      : verifyErrorPage();

  if (!token || token.length > 200) return fail();
  const hash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT t.id AS token_id, t.expires_at, t.used_at, u.id AS user_id, u.email, u.name, u.status
         FROM membros_login_tokens t JOIN membros_users u ON u.id = t.user_id
        WHERE t.token_hash = ?`
    )
    .bind(hash)
    .first();
  if (!row || row.used_at || row.expires_at <= nowISO() || row.status !== "active") {
    return fail();
  }
  // Uso único: marca antes de criar a sessão (corrida perde para quem marcou).
  const marked = await db
    .prepare("UPDATE membros_login_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL")
    .bind(nowISO(), row.token_id)
    .run();
  if (!marked?.meta || Number(marked.meta.changes || 0) !== 1) return fail();

  const cookie = await createSession(db, env, request, url, row.user_id);
  await audit(db, row.user_id, "login", { via: "magic_link" });
  const destination = sanitizeNext(next, url);
  if (wantsJson) {
    return json(
      { ok: true, user: { id: row.user_id, email: row.email, name: row.name }, next: destination },
      200,
      { "Set-Cookie": cookie }
    );
  }
  return new Response(null, {
    status: 302,
    headers: { Location: destination, "Set-Cookie": cookie, ...BASE_HEADERS },
  });
}

async function actionLogout({ request, env, db, url }) {
  if (request.method !== "POST") return jsonError(405, "method_not_allowed", "Método não permitido.");
  if (!csrfOk(request, url)) return jsonError(403, "csrf", "Origem não permitida.");
  const user = await getSessionUser(db, request, { env, url, renew: false });
  if (user) {
    await db
      .prepare("UPDATE membros_sessions SET revoked_at = ? WHERE id = ?")
      .bind(nowISO(), user.sessionId)
      .run();
    await audit(db, user.id, "logout", null);
  }
  return json({ ok: true }, 200, { "Set-Cookie": cookieHeader(url, "", 0) });
}

// ---------------------------------------------------------------------------
// Me / cursos / progresso
// ---------------------------------------------------------------------------

async function actionMe({ request, env, db, url }) {
  if (request.method !== "GET") return jsonError(405, "method_not_allowed", "Método não permitido.");
  const user = await getSessionUser(db, request, { env, url });
  if (!user) return jsonError(401, "unauthorized", "Entre para continuar.");
  const entitlements = await activeEntitlements(db, user.id);
  return json({
    user: { id: user.id, email: user.email, name: user.name },
    grupo_alunos_url: entitlements.some((e) => e.product_slug === "curso-muse")
      ? "https://chat.whatsapp.com/Kaj6RMwkJk02Ba4cDKCP1w"
      : null,
    entitlements: entitlements.map((e) => ({
      product_slug: e.product_slug,
      product_name: e.product_name,
      source: e.source,
      starts_at: e.starts_at,
      ends_at: e.ends_at,
    })),
  }, 200, sessionHeaders(user));
}

async function listCourses(db, userId) {
  const { results: courses } = await db
    .prepare(
      "SELECT id, slug, title, subtitle, description, sort_order FROM membros_courses WHERE active = 1 ORDER BY sort_order, title"
    )
    .all();
  const out = [];
  for (const course of courses || []) {
    const unlocked = await hasCourseAccess(db, userId, course.id);
    const counts = await db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN p.completed = 1 THEN 1 ELSE 0 END) AS done
           FROM membros_lessons l
           LEFT JOIN membros_progress p ON p.lesson_id = l.id AND p.user_id = ?
          WHERE l.course_id = ? AND l.active = 1`
      )
      .bind(userId, course.id)
      .first();
    const { results: unlockers } = await db
      .prepare(
        `SELECT p.slug FROM membros_product_courses pc JOIN membros_products p ON p.id = pc.product_id
          WHERE pc.course_id = ? AND p.active = 1 ORDER BY p.slug`
      )
      .bind(course.id)
      .all();
    const total = Number(counts?.total || 0);
    const done = Number(counts?.done || 0);
    out.push({
      slug: course.slug,
      title: course.title,
      subtitle: course.subtitle,
      description: course.description,
      unlocked,
      unlock_products: (unlockers || []).map((r) => r.slug),
      lessons_total: total,
      lessons_completed: done,
      progress_percent: total ? Math.round((done / total) * 100) : 0,
    });
  }
  return out;
}

async function actionCursos({ request, env, db, url }) {
  if (request.method !== "GET") return jsonError(405, "method_not_allowed", "Método não permitido.");
  const user = await getSessionUser(db, request, { env, url });
  if (!user) return jsonError(401, "unauthorized", "Entre para continuar.");
  return json({ courses: await listCourses(db, user.id) }, 200, sessionHeaders(user));
}

async function actionCursoDetalhe({ request, env, db, url, params }) {
  if (request.method !== "GET") return jsonError(405, "method_not_allowed", "Método não permitido.");
  const user = await getSessionUser(db, request, { env, url });
  if (!user) return jsonError(401, "unauthorized", "Entre para continuar.");
  const slug = String(params.slug || "");
  const course = await db
    .prepare(
      "SELECT id, slug, title, subtitle, description FROM membros_courses WHERE slug = ? AND active = 1"
    )
    .bind(slug)
    .first();
  if (!course) return jsonError(404, "course_not_found", "Curso não encontrado.", sessionHeaders(user));
  if (!(await hasCourseAccess(db, user.id, course.id))) {
    const { results: unlockers } = await db
      .prepare(
        `SELECT p.slug FROM membros_product_courses pc JOIN membros_products p ON p.id = pc.product_id
          WHERE pc.course_id = ? AND p.active = 1 ORDER BY p.slug`
      )
      .bind(course.id)
      .all();
    return json(
      {
        error: { code: "forbidden", message: "Você ainda não tem acesso a este curso." },
        course: { slug: course.slug, title: course.title, subtitle: course.subtitle, unlocked: false },
        unlock_products: (unlockers || []).map((r) => r.slug),
      },
      403,
      sessionHeaders(user)
    );
  }
  const { results: modules } = await db
    .prepare(
      "SELECT id, title, description, sort_order FROM membros_modules WHERE course_id = ? ORDER BY sort_order"
    )
    .bind(course.id)
    .all();
  const { results: lessons } = await db
    .prepare(
      `SELECT l.id, l.module_id, l.title, l.description, l.sort_order,
              l.video_key, l.duration_seconds,
              COALESCE(p.completed, 0) AS completed,
              COALESCE(p.position_seconds, 0) AS position_seconds
         FROM membros_lessons l
         LEFT JOIN membros_progress p ON p.lesson_id = l.id AND p.user_id = ?
        WHERE l.course_id = ? AND l.active = 1
        ORDER BY l.sort_order`
    )
    .bind(user.id, course.id)
    .all();
  const byModule = new Map((modules || []).map((m) => [m.id, { ...m, lessons: [] }]));
  for (const lesson of lessons || []) {
    const mod = byModule.get(lesson.module_id);
    if (!mod) continue;
    mod.lessons.push({
      id: lesson.id,
      title: lesson.title,
      description: lesson.description,
      sort_order: lesson.sort_order,
      duration_seconds: lesson.duration_seconds,
      completed: Boolean(lesson.completed),
      position_seconds: Number(lesson.position_seconds || 0),
      has_video: Boolean(lesson.video_key),
      video_url: lesson.video_key ? `/api/membros/video/${lesson.id}` : null,
    });
  }
  return json({
    course: {
      slug: course.slug,
      title: course.title,
      subtitle: course.subtitle,
      description: course.description,
      unlocked: true,
    },
    modules: [...byModule.values()],
  }, 200, sessionHeaders(user));
}

async function actionProgresso({ request, env, db, url }) {
  if (request.method !== "POST") return jsonError(405, "method_not_allowed", "Método não permitido.");
  if (!csrfOk(request, url)) return jsonError(403, "csrf", "Origem não permitida.");
  const user = await getSessionUser(db, request, { env, url });
  if (!user) return jsonError(401, "unauthorized", "Entre para continuar.");
  let body;
  try {
    body = await readJsonBody(request);
  } catch (_) {
    return jsonError(400, "invalid_json", "Corpo inválido.", sessionHeaders(user));
  }
  const lessonId = String(body.lesson_id || body.lessonId || "");
  if (!lessonId) return jsonError(400, "invalid_lesson", "Informe lesson_id.", sessionHeaders(user));
  const lesson = await db
    .prepare("SELECT id, course_id FROM membros_lessons WHERE id = ? AND active = 1")
    .bind(lessonId)
    .first();
  if (!lesson) return jsonError(404, "lesson_not_found", "Aula não encontrada.", sessionHeaders(user));
  if (!(await hasCourseAccess(db, user.id, lesson.course_id))) {
    return jsonError(403, "forbidden", "Você ainda não tem acesso a este curso.", sessionHeaders(user));
  }
  const existing = await db
    .prepare("SELECT completed, position_seconds FROM membros_progress WHERE user_id = ? AND lesson_id = ?")
    .bind(user.id, lessonId)
    .first();
  const completed =
    body.completed === undefined ? Boolean(existing?.completed) : Boolean(body.completed);
  let position =
    body.position_seconds === undefined
      ? Number(existing?.position_seconds || 0)
      : Number(body.position_seconds);
  if (!Number.isFinite(position) || position < 0) position = 0;
  position = Math.min(Math.floor(position), 24 * 60 * 60);
  await db
    .prepare(
      `INSERT INTO membros_progress (user_id, lesson_id, completed, position_seconds, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, lesson_id) DO UPDATE SET
         completed = excluded.completed,
         position_seconds = excluded.position_seconds,
         updated_at = excluded.updated_at`
    )
    .bind(user.id, lessonId, completed ? 1 : 0, position, nowISO())
    .run();
  return json({ ok: true, lesson_id: lessonId, completed, position_seconds: position }, 200, sessionHeaders(user));
}

// ---------------------------------------------------------------------------
// Vídeo privado no R2 com Range
// ---------------------------------------------------------------------------

// Retorna { offset, length } | null (sem Range) | "invalid"
function parseRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!match || (match[1] === "" && match[2] === "")) return "invalid";
  if (match[1] === "") {
    // Sufixo: últimos N bytes.
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
    const length = Math.min(suffix, size);
    return { offset: size - length, length };
  }
  const offset = Number(match[1]);
  if (!Number.isFinite(offset) || offset >= size) return "invalid";
  const end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (!Number.isFinite(end) || end < offset) return "invalid";
  return { offset, length: end - offset + 1 };
}

async function actionVideo({ request, env, db, url, params }) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return jsonError(405, "method_not_allowed", "Método não permitido.");
  }
  const user = await getSessionUser(db, request, { env, url });
  if (!user) return jsonError(401, "unauthorized", "Entre para continuar.");
  const lessonId = String(params.lessonId || "");
  const lesson = await db
    .prepare(
      "SELECT id, course_id, video_key, video_content_type FROM membros_lessons WHERE id = ? AND active = 1"
    )
    .bind(lessonId)
    .first();
  if (!lesson) return jsonError(404, "lesson_not_found", "Aula não encontrada.", sessionHeaders(user));
  if (!(await hasCourseAccess(db, user.id, lesson.course_id))) {
    return jsonError(403, "forbidden", "Você ainda não tem acesso a este curso.", sessionHeaders(user));
  }
  if (!lesson.video_key) {
    return jsonError(404, "video_not_available", "O vídeo desta aula ainda não foi publicado.", sessionHeaders(user));
  }
  const bucket = env.MEMBROS_VIDEOS;
  if (!bucket || typeof bucket.get !== "function") {
    return jsonError(503, "videos_not_configured", "Vídeos ainda não configurados.", sessionHeaders(user));
  }
  const head = typeof bucket.head === "function" ? await bucket.head(lesson.video_key) : null;
  if (!head) return jsonError(404, "video_not_available", "O vídeo desta aula ainda não foi publicado.", sessionHeaders(user));
  const size = Number(head.size);
  const contentType =
    lesson.video_content_type || head.httpMetadata?.contentType || "video/mp4";
  const range = parseRange(request.headers.get("range"), size);
  if (range === "invalid") {
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${size}`, ...BASE_HEADERS, ...sessionHeaders(user) },
    });
  }
  const headers = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Content-Disposition": "inline",
    ...BASE_HEADERS,
    ...sessionHeaders(user),
  };
  if (head.etag) headers.ETag = head.etag;
  if (request.method === "HEAD") {
    headers["Content-Length"] = String(range ? range.length : size);
    if (range) {
      headers["Content-Range"] =
        `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`;
      return new Response(null, { status: 206, headers });
    }
    return new Response(null, { status: 200, headers });
  }
  const object = range
    ? await bucket.get(lesson.video_key, { range: { offset: range.offset, length: range.length } })
    : await bucket.get(lesson.video_key);
  if (!object || !object.body) {
    return jsonError(404, "video_not_available", "O vídeo desta aula ainda não foi publicado.", sessionHeaders(user));
  }
  headers["Content-Length"] = String(range ? range.length : size);
  if (range) {
    headers["Content-Range"] =
      `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`;
    return new Response(object.body, { status: 206, headers });
  }
  return new Response(object.body, { status: 200, headers });
}

// ---------------------------------------------------------------------------
// Webhook HeroSpark
//
// O formato exato do payload da HeroSpark precisa ser confirmado no painel
// (ver README). A extração abaixo é propositalmente flexível: aceita os
// campos em payload/data/order/purchase/subscription/customer/buyer e
// vários nomes de evento em português e inglês. Fail closed sem segredo.
// ---------------------------------------------------------------------------

const REVOKE_WORDS = [
  "refund", "refunded", "reembolso", "reembolsado", "estorno", "estornado",
  "chargeback", "cancel", "cancelado", "cancelamento", "unpaid", "overdue",
  "inadimpl", "failed", "falha", "expired", "expirado", "revoked", "revogado",
  "suspended", "suspenso", "payment_failed", "past_due",
];
const GRANT_WORDS = [
  "paid", "approved", "aprovado", "confirmed", "confirmado", "completed",
  "concluido", "concluído", "active", "ativo", "activated", "purchase",
  "compra", "order_paid", "payment_confirmed", "pagamento_confirmado",
  "assinatura_ativa", "subscription_active", "renewed", "renovado",
];

function classifyEvent(rawType) {
  const type = String(rawType || "").toLowerCase();
  if (!type) return "unknown";
  // Revogação primeiro: "unpaid"/"payment_failed" contêm palavras de concessão.
  if (REVOKE_WORDS.some((w) => type.includes(w))) return "revoke";
  if (GRANT_WORDS.some((w) => type.includes(w))) return "grant";
  return "unknown";
}

function pick(obj, paths) {
  for (const path of paths) {
    let cur = obj;
    for (const part of path.split(".")) {
      if (cur == null || typeof cur !== "object") { cur = undefined; break; }
      cur = cur[part];
    }
    if (cur !== undefined && cur !== null && cur !== "") return cur;
  }
  return undefined;
}
function asId(value) {
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

function extractWebhook(payload) {
  const roots = [payload, payload?.data, payload?.order, payload?.purchase, payload?.subscription]
    .filter((r) => r && typeof r === "object");
  const fromRoots = (paths) => {
    for (const root of roots) {
      const value = pick(root, paths);
      if (value !== undefined) return value;
    }
    return undefined;
  };
  const eventType = asId(
    fromRoots(["event", "event_type", "type", "action", "status", "payment_status", "order_status"])
  );
  const email = normalizeEmail(
    fromRoots([
      "customer.email", "buyer.email", "user.email", "subscriber.email",
      "email", "customer_email", "buyer_email",
    ])
  );
  const name = asId(
    fromRoots([
      "customer.name", "buyer.name", "user.name", "name", "customer_name",
      "buyer_name",
    ])
  );
  const heroProductId = asId(
    fromRoots(["product.id", "product_id", "offer.product_id", "plan.product_id", "productId"])
  );
  const heroOfferId = asId(
    fromRoots(["offer.id", "offer_id", "plan.id", "plan_id", "price.id", "offerId"])
  );
  const subscriptionId = asId(
    fromRoots(["subscription.id", "subscription_id", "assinatura.id"])
  );
  const orderId = asId(
    fromRoots([
      "order.id", "order_id", "payment.id", "payment_id", "item_id",
      "transaction.id", "transaction_id", "purchase.id", "id",
    ])
  );
  const endsRaw = fromRoots([
    "current_period_end", "subscription.current_period_end", "access_until",
    "expires_at", "next_billing_date", "valid_until",
  ]);
  let endsAt = null;
  if (endsRaw) {
    const parsed = new Date(endsRaw);
    if (!Number.isNaN(parsed.getTime()) && parsed.getTime() > Date.now()) {
      endsAt = parsed.toISOString();
    }
  }
  return {
    eventType,
    kind: classifyEvent(eventType),
    email,
    name,
    heroProductId,
    heroOfferId,
    // Assinatura é a referência estável da comunidade; pedido, do curso avulso.
    sourceRef: subscriptionId || orderId || "",
    endsAt,
  };
}

function sanitizePayload(value, depth = 0) {
  if (depth > 6) return "[truncado]";
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => sanitizePayload(v, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (/secret|token|password|authorization|api[_-]?key/i.test(key)) continue;
      out[key] = sanitizePayload(val, depth + 1);
    }
    return out;
  }
  if (typeof value === "string" && value.length > 500) return value.slice(0, 500) + "…";
  return value;
}

async function mapHeroProduct(db, env, heroProductId, heroOfferId) {
  // 1) Tabela configurável: oferta exata > produto qualquer oferta > só oferta.
  const attempts = [
    [heroProductId, heroOfferId],
    [heroProductId, ""],
    ["", heroOfferId],
  ];
  for (const [pid, oid] of attempts) {
    if (!pid && !oid) continue;
    const row = await db
      .prepare(
        `SELECT product_slug FROM membros_hero_mappings
          WHERE hero_product_id = ? AND hero_offer_id = ? AND active = 1`
      )
      .bind(pid, oid)
      .first();
    if (row) return row.product_slug;
  }
  // 2) Fallback por variáveis de ambiente.
  const envMap = [
    ["curso-muse", env.HEROSPARK_CURSO_MUSE_PRODUCT_ID, env.HEROSPARK_CURSO_MUSE_OFFER_ID || env.HEROSPARK_CURSO_MUSE_OFFER_IDS],
    ["comunidade-desenvolvedores", env.HEROSPARK_COMUNIDADE_PRODUCT_ID, env.HEROSPARK_COMUNIDADE_OFFER_IDS],
  ];
  for (const [slug, productId, offerIds] of envMap) {
    if (productId && heroProductId && String(productId).trim() === heroProductId) return slug;
    const offers = String(offerIds || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (heroOfferId && offers.includes(heroOfferId)) return slug;
  }
  return null;
}

async function upsertUserByEmail(db, email, name) {
  const existing = await db
    .prepare("SELECT id, email, name, status FROM membros_users WHERE email = ?")
    .bind(email)
    .first();
  if (existing) {
    if (name && !existing.name) {
      await db
        .prepare("UPDATE membros_users SET name = ?, updated_at = ? WHERE id = ?")
        .bind(name, nowISO(), existing.id)
        .run();
      existing.name = name;
    }
    return existing;
  }
  const user = { id: uuid(), email, name: name || null, status: "active" };
  await db
    .prepare(
      "INSERT INTO membros_users (id, email, name, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)"
    )
    .bind(user.id, email, user.name, nowISO(), nowISO())
    .run();
  return user;
}

async function grantEntitlement(db, { user, product, sourceRef, offerRef, endsAt }) {
  const now = nowISO();
  await db
    .prepare(
      `INSERT INTO membros_user_entitlements
         (id, user_id, product_id, source, source_ref, offer_ref, status, starts_at, ends_at, created_at, updated_at)
       VALUES (?, ?, ?, 'herospark', ?, ?, 'active', ?, ?, ?, ?)
       ON CONFLICT(user_id, product_id, source, source_ref) DO UPDATE SET
         status = 'active',
         offer_ref = excluded.offer_ref,
         ends_at = excluded.ends_at,
         updated_at = excluded.updated_at`
    )
    .bind(uuid(), user.id, product.id, sourceRef || "", offerRef || null, now, endsAt || null, now, now)
    .run();
  await audit(db, user.id, "entitlement_granted", {
    product_slug: product.slug, source: "herospark", source_ref: sourceRef || "",
  });
}

async function revokeEntitlement(db, { user, product, sourceRef }) {
  const now = nowISO();
  let changes = 0;
  if (sourceRef) {
    const res = await db
      .prepare(
        `UPDATE membros_user_entitlements SET status = 'revoked', updated_at = ?
          WHERE user_id = ? AND product_id = ? AND source = 'herospark'
            AND source_ref = ? AND status = 'active'`
      )
      .bind(now, user.id, product.id, sourceRef)
      .run();
    changes = Number(res?.meta?.changes || 0);
  }
  if (changes === 0) {
    // Evento de estorno/cancelamento pode trazer id de transação diferente do
    // pedido original. Revoga só os entitlements HeroSpark DESTE produto:
    // curso avulso e comunidade nunca se derrubam.
    const res = await db
      .prepare(
        `UPDATE membros_user_entitlements SET status = 'revoked', updated_at = ?
          WHERE user_id = ? AND product_id = ? AND source = 'herospark' AND status = 'active'`
      )
      .bind(now, user.id, product.id)
      .run();
    changes = Number(res?.meta?.changes || 0);
  }
  if (changes > 0) {
    await audit(db, user.id, "entitlement_revoked", {
      product_slug: product.slug, source: "herospark", source_ref: sourceRef || "", count: changes,
    });
  }
  return changes;
}

async function actionWebhookHerospark({ request, env, db }) {
  if (request.method !== "POST") return jsonError(405, "method_not_allowed", "Método não permitido.");
  const secret = env.HEROSPARK_WEBHOOK_SECRET;
  if (!secret) {
    // Fail closed: sem segredo configurado, nenhum webhook é aceito.
    return jsonError(503, "webhook_not_configured", "Webhook não configurado.");
  }
  const provided =
    request.headers.get("x-herospark-secret") ||
    (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!provided || !(await timingSafeEqual(provided, String(secret)))) {
    return jsonError(401, "invalid_secret", "Assinatura inválida.");
  }
  const raw = await request.text();
  if (raw.length > 256 * 1024) return jsonError(413, "body_too_large", "Corpo muito grande.");
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (_) {
    return jsonError(400, "invalid_json", "JSON inválido.");
  }
  const info = extractWebhook(payload);
  const headerEventId =
    request.headers.get("x-herospark-event-id") || request.headers.get("x-event-id") || "";
  const payloadEventId = asId(pick(payload, ["event_id", "eventId"]));
  const eventKey = headerEventId || payloadEventId
    ? `herospark:${headerEventId || payloadEventId}`
    : `herospark:sha256:${await sha256Hex(raw)}`;

  const existing = await db
    .prepare("SELECT id, status FROM membros_webhook_events WHERE event_key = ?")
    .bind(eventKey)
    .first();
  if (existing && existing.status === "processed") {
    return json({ ok: true, duplicate: true });
  }
  // Evento antes ignorado/sem mapeamento pode ser reprocessado após correção
  // do mapeamento (replay manual), sem quebrar a idempotência dos processados.
  const eventRowId = existing?.id || uuid();
  const sanitized = JSON.stringify(sanitizePayload(payload)).slice(0, 20000);
  if (existing) {
    await db
      .prepare(
        `UPDATE membros_webhook_events SET status = 'received', event_type = ?, email = ?,
                payload_json = ?, error = NULL, received_at = ?, processed_at = NULL
          WHERE id = ?`
      )
      .bind(info.eventType || null, info.email || null, sanitized, nowISO(), eventRowId)
      .run();
  } else {
    try {
      await db
        .prepare(
          `INSERT INTO membros_webhook_events
             (id, provider, event_key, event_type, status, email, payload_json, received_at)
           VALUES (?, 'herospark', ?, ?, 'received', ?, ?, ?)`
        )
        .bind(eventRowId, eventKey, info.eventType || null, info.email || null, sanitized, nowISO())
        .run();
    } catch (_) {
      // Corrida com o mesmo evento: o outro request processa.
      return json({ ok: true, duplicate: true });
    }
  }
  const finish = async (status, productSlug, error) => {
    await db
      .prepare(
        `UPDATE membros_webhook_events SET status = ?, product_slug = ?, error = ?, processed_at = ?
          WHERE id = ?`
      )
      .bind(status, productSlug || null, error || null, nowISO(), eventRowId)
      .run();
  };

  try {
    if (info.kind === "unknown") {
      await finish("ignored", null, "unknown_event_type");
      return json({ ok: true, ignored: "unknown_event_type" }, 202);
    }
    if (!isValidEmail(info.email)) {
      await finish("ignored", null, "missing_or_invalid_email");
      return json({ ok: true, ignored: "missing_or_invalid_email" }, 202);
    }
    const productSlug = await mapHeroProduct(db, env, info.heroProductId, info.heroOfferId);
    if (!productSlug) {
      await finish("unmapped", null, "no_product_mapping");
      return json({ ok: true, ignored: "unmapped_product" }, 202);
    }
    const product = await db
      .prepare("SELECT id, slug, name FROM membros_products WHERE slug = ? AND active = 1")
      .bind(productSlug)
      .first();
    if (!product) {
      await finish("unmapped", productSlug, "product_not_found");
      return json({ ok: true, ignored: "product_not_found" }, 202);
    }
    const user = await upsertUserByEmail(db, info.email, info.name);
    if (info.kind === "grant") {
      await grantEntitlement(db, {
        user, product, sourceRef: info.sourceRef, offerRef: info.heroOfferId, endsAt: info.endsAt,
      });
      // E-mail de acesso pós-compra (best-effort: falha de e-mail não derruba
      // o webhook; a aluna pode pedir link na página de entrada).
      const baseUrl =
        env.MEMBROS_BASE_URL ||
        (productSlug === "comunidade-desenvolvedores"
          ? "https://app.ojpviaja.com.br"
          : "https://muse.ojpviaja.com.br");
      try {
        await issueLoginLink(db, env, { user, baseUrl, next: null, ip: null });
      } catch (err) {
        console.error("welcome_email_error", String(err && err.message));
      }
      await finish("processed", productSlug, null);
      return json({ ok: true, granted: productSlug });
    }
    const revoked = await revokeEntitlement(db, { user, product, sourceRef: info.sourceRef });
    await finish("processed", productSlug, null);
    return json({ ok: true, revoked: productSlug, entitlements_revoked: revoked });
  } catch (err) {
    console.error("webhook_error", String(err && err.message));
    await finish("error", null, String(err && err.message).slice(0, 300)).catch(() => {});
    return jsonError(500, "webhook_processing_error", "Erro ao processar o evento.");
  }
}

// ---------------------------------------------------------------------------
// Dispatcher (arquivos de rota são finos e chamam daqui)
// ---------------------------------------------------------------------------

const ACTIONS = {
  "auth/request-link": actionRequestLink,
  "auth/verify": actionVerify,
  "auth/logout": actionLogout,
  me: actionMe,
  cursos: actionCursos,
  "cursos/detalhe": actionCursoDetalhe,
  progresso: actionProgresso,
  video: actionVideo,
  "webhooks/herospark": actionWebhookHerospark,
};

export async function handleMembros(context, action) {
  const { request, env, params } = context;
  const url = new URL(request.url);
  const handler = ACTIONS[action];
  if (!handler) return jsonError(404, "not_found", "Rota não encontrada.");
  const db = env.MEMBROS_DB;
  if (!db || typeof db.prepare !== "function") {
    return jsonError(503, "db_not_configured", "Área de membros ainda não configurada.");
  }
  try {
    return await handler({ request, env, db, url, params: params || {} });
  } catch (err) {
    console.error("membros_error", action, String(err && err.message));
    return jsonError(500, "internal_error", "Erro interno. Tente de novo em instantes.");
  }
}

// Exportados para os testes locais (membros/tests/).
export const _test = {
  sha256Hex,
  parseRange,
  classifyEvent,
  extractWebhook,
  sanitizeNext,
  sanitizePayload,
  normalizeEmail,
  isValidEmail,
};
