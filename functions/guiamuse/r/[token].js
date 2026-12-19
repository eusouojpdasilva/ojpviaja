// Link único rastreável do Guia Muse.
//
// A automação do Instagram gera um token aleatório por pessoa e envia:
// https://guiamuse.ojpviaja.com.br/r/<token>?utm_...
//
// O middleware reescreve o domínio para /guiamuse/r/<token>, que cai aqui.
// Registramos o clique no KV GUIA_MUSE_CLICKS e redirecionamos para o guia
// preservando as UTMs. O token não carrega nome, usuário nem dado pessoal.

const TOKEN_RE = /^[A-Za-z0-9_-]{16,80}$/;
const BOT_RE =
  /bot|crawler|spider|facebookexternalhit|twitterbot|slackbot|discordbot|telegrambot|whatsapp|preview|headless/i;

async function registrarClique(env, token, source) {
  if (!env.GUIA_MUSE_CLICKS) return;
  const chave = `click:${token}`;
  const agora = new Date().toISOString();
  let atual = null;
  try {
    atual = await env.GUIA_MUSE_CLICKS.get(chave, "json");
  } catch (_) {
    atual = null;
  }
  const registro = {
    first_clicked_at: atual?.first_clicked_at || agora,
    last_clicked_at: agora,
    count: Number(atual?.count || 0) + 1,
    source: source || atual?.source || null,
  };
  await env.GUIA_MUSE_CLICKS.put(chave, JSON.stringify(registro), {
    expirationTtl: 60 * 60 * 24 * 180,
  });
}

export async function onRequest(context) {
  const { request, env, params, waitUntil } = context;
  const url = new URL(request.url);
  const token = String(params.token || "");

  const destino = new URL("https://guiamuse.ojpviaja.com.br/");
  for (const [chave, valor] of url.searchParams.entries()) {
    if (chave.startsWith("utm_")) destino.searchParams.set(chave, valor);
  }
  if (!destino.searchParams.has("utm_source")) {
    destino.searchParams.set("utm_source", "instagram");
  }
  if (!destino.searchParams.has("utm_campaign")) {
    destino.searchParams.set("utm_campaign", "guia-muse");
  }
  if (!destino.searchParams.has("utm_content")) {
    destino.searchParams.set("utm_content", "ojpviaja");
  }

  if (TOKEN_RE.test(token)) destino.searchParams.set("tk", token);

  const userAgent = request.headers.get("user-agent") || "";
  const purpose =
    request.headers.get("purpose") ||
    request.headers.get("sec-purpose") ||
    "";
  const deveRegistrar =
    request.method === "GET" &&
    TOKEN_RE.test(token) &&
    !BOT_RE.test(userAgent) &&
    !/prefetch/i.test(purpose);

  if (deveRegistrar) {
    waitUntil(
      registrarClique(env, token, destino.searchParams.get("utm_medium")).catch(
        () => {}
      )
    );
  }

  return new Response(null, {
    status: 302,
    headers: {
      Location: destino.toString(),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
