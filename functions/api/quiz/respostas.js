// Quiz de perfil da aula: grava respostas no D1 e lista para o João com token.
// O token de leitura nao fica no repo; aqui so o hash SHA-256 dele.
const TOKEN_HASH = "4e93b8c919aef570acc28bc1d9721a2513f1e24c1c05ea0283161549790cc176";

async function sha256(texto) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texto));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function onRequest(context) {
  const { request, env } = context;
  const db = env.MEMBROS_DB;
  if (!db) return Response.json({ error: "db" }, { status: 500 });

  if (request.method === "POST") {
    let corpo;
    try { corpo = await request.json(); } catch { return Response.json({ error: "json" }, { status: 400 }); }
    const respostas = corpo && corpo.respostas;
    if (!respostas || typeof respostas !== "object") return Response.json({ error: "respostas" }, { status: 400 });
    const limpas = {};
    for (const [k, v] of Object.entries(respostas)) {
      if (typeof v === "string") limpas[String(k).slice(0, 40)] = v.slice(0, 2000);
    }
    if (Object.keys(limpas).length < 8) return Response.json({ error: "incompleto" }, { status: 400 });
    await db.prepare(
      "INSERT INTO quiz_perfil_respostas (criado_em, respostas, nome, whatsapp, user_agent) VALUES (?, ?, ?, ?, ?)"
    ).bind(
      new Date().toISOString(),
      JSON.stringify(limpas),
      String(corpo.nome || "").slice(0, 120) || null,
      String(corpo.whatsapp || "").slice(0, 40) || null,
      String(request.headers.get("user-agent") || "").slice(0, 300)
    ).run();
    return Response.json({ ok: true });
  }

  if (request.method === "GET") {
    const url = new URL(request.url);
    const token = url.searchParams.get("token") || "";
    if (!token || (await sha256(token)) !== TOKEN_HASH) {
      return new Response("Acesso negado.", { status: 401 });
    }
    const { results } = await db.prepare(
      "SELECT id, criado_em, respostas, nome, whatsapp FROM quiz_perfil_respostas ORDER BY id DESC LIMIT 500"
    ).all();
    const linhas = results.map((r) => {
      let resp = {};
      try { resp = JSON.parse(r.respostas); } catch {}
      const quando = new Date(r.criado_em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
      const itens = Object.entries(resp).map(([k, v]) =>
        `<li><strong>${k}:</strong> ${String(v).replace(/</g, "&lt;")}</li>`).join("");
      return `<section style="border-top:2px solid #dbe4f1;padding:18px 0">
        <p><strong>#${r.id}</strong> · ${quando}${r.nome ? " · " + String(r.nome).replace(/</g, "&lt;") : ""}${r.whatsapp ? " · WhatsApp " + String(r.whatsapp).replace(/</g, "&lt;") : ""}</p>
        <ul style="margin:10px 0 0 18px;line-height:1.6">${itens}</ul></section>`;
    }).join("");
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta name="robots" content="noindex"><title>Respostas do quiz de perfil</title></head>
      <body style="font-family:system-ui,sans-serif;max-width:760px;margin:0 auto;padding:32px 24px;color:#16233a">
      <h1 style="text-align:center;color:#0c1d3d">Respostas do quiz de perfil</h1>
      <p style="text-align:center;color:#5d6b82">${results.length} resposta(s), da mais recente para a mais antiga.</p>
      ${linhas || "<p style='text-align:center'>Nenhuma resposta ainda.</p>"}</body></html>`;
    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }

  return new Response("Método não permitido.", { status: 405 });
}
