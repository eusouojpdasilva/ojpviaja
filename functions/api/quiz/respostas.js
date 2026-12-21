// Quiz de perfil da aula: grava respostas no D1 e mostra dashboard para o João com token.
// O token de leitura nao fica no repo; aqui so o hash SHA-256 dele.
const TOKEN_HASH = "4e93b8c919aef570acc28bc1d9721a2513f1e24c1c05ea0283161549790cc176";

const PERGUNTAS = [
  { id: "perfil", q: "Hoje você é:", ops: ["Trabalho por conta própria", "Tenho agência com equipe", "Trabalho numa agência", "Estou começando, ainda sem vendas"] },
  { id: "tempo", q: "Há quanto tempo você está no mercado de viagens?", ops: ["Menos de 6 meses", "De 6 meses a 2 anos", "De 2 a 5 anos", "De 5 a 10 anos", "Mais de 10 anos"] },
  { id: "vende", q: "O que você mais vende hoje?", ops: ["Pacotes fechados", "Roteiros personalizados", "Grupos", "Passagem e hospedagem avulsa"] },
  { id: "faturamento", q: "Em média, quanto sua operação fatura por mês?", ops: ["Até R$ 5 mil", "De R$ 5 a 15 mil", "De R$ 15 a 30 mil", "De R$ 30 a 60 mil", "Acima de R$ 60 mil", "Prefiro não dizer"] },
  { id: "clientes", q: "De onde vem a maioria dos seus clientes?", ops: ["Indicação", "Instagram", "Anúncio", "Base e WhatsApp", "Quase ninguém chega"] },
  { id: "trava", q: "Hoje, o que mais trava sua operação?", ops: ["Postar com constância", "Responder e qualificar quem chama", "Montar proposta e roteiro", "Fazer follow-up", "Captar cliente novo"] },
  { id: "muse", q: "Como está seu uso do Muse?", ops: ["Nunca usei", "Estou testando", "Uso toda semana", "Já tenho algo rodando sozinho"] },
  { id: "amanha", q: "Amanhã você quer sair da aula sabendo:", ops: ["Criar a influencer", "Montar o aplicativo de roteiro", "Os dois", "O sistema completo na agência"] },
];

async function sha256(texto) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texto));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function esc(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function quando(iso) {
  return new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function dashboard(results) {
  const total = results.length;
  const ultima = total ? quando(results[0].criado_em) : "nenhuma ainda";
  const parsed = results.map((r) => {
    let resp = {};
    try { resp = JSON.parse(r.respostas); } catch {}
    return { ...r, resp };
  });

  const graficos = PERGUNTAS.map((p, idx) => {
    const cont = new Map(p.ops.map((o) => [o, 0]));
    let respondidas = 0;
    for (const r of parsed) {
      const v = r.resp[p.id];
      if (typeof v === "string" && v) {
        respondidas++;
        cont.set(v, (cont.get(v) || 0) + 1);
      }
    }
    const ordenadas = [...cont.entries()].sort((a, b) => b[1] - a[1]);
    const maior = ordenadas.length ? ordenadas[0][1] : 0;
    const barras = ordenadas.map(([op, n], i) => {
      const pct = respondidas ? Math.round((n / respondidas) * 100) : 0;
      const largura = maior ? Math.max(Math.round((n / maior) * 100), n ? 3 : 0) : 0;
      const vencedora = i === 0 && n > 0;
      return `<div class="linha${vencedora ? " vencedora" : ""}">
        <div class="rotulo"><span>${esc(op)}</span><strong>${n} · ${pct}%</strong></div>
        <div class="trilho"><div class="barra" style="width:${largura}%"></div></div>
      </div>`;
    }).join("");
    return `<section class="card">
      <p class="passo">Pergunta ${idx + 1} de 8</p>
      <h2>${esc(p.q)}</h2>
      <div class="barras">${barras}</div>
    </section>`;
  }).join("");

  const comentarios = parsed
    .filter((r) => typeof r.resp.comentario === "string" && r.resp.comentario.trim())
    .map((r) => `<div class="comentario"><p class="meta">${quando(r.criado_em)}</p><p>${esc(r.resp.comentario.trim())}</p></div>`)
    .join("");

  const individuais = parsed.map((r) => {
    const itens = PERGUNTAS.map((p) => r.resp[p.id] ? `<li><strong>${esc(p.q)}</strong> ${esc(r.resp[p.id])}</li>` : "").join("");
    const com = r.resp.comentario && String(r.resp.comentario).trim()
      ? `<li><strong>Comentário:</strong> ${esc(String(r.resp.comentario).trim())}</li>` : "";
    return `<section class="individual"><p class="meta">#${r.id} · ${quando(r.criado_em)}</p><ul>${itens}${com}</ul></section>`;
  }).join("");

  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Dashboard do quiz de perfil</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Montserrat:wght@600;700;800&display=swap" rel="stylesheet">
<style>
:root{--navy:#0c1d3d;--navy2:#13294f;--blue:#2f5da8;--sky:#7ca6dc;--pale:#e9eff9;--paper:#fffdf8;--ink:#16233a;--muted:#5d6b82;--line:#dbe4f1;--gold:#e3c877}
*{margin:0;padding:0;box-sizing:border-box}
html,body{overflow-x:clip}
body{font-family:Inter,system-ui,sans-serif;background:var(--paper);color:var(--ink)}
.topo{background:var(--navy);color:#fff;text-align:center;padding:34px 24px 30px}
.topo .marca{font-family:Montserrat,sans-serif;font-weight:800;letter-spacing:.14em;font-size:.78rem;text-transform:uppercase;color:var(--sky)}
h1{font-family:Montserrat,sans-serif;font-size:clamp(1.55rem,5vw,2.3rem);font-weight:800;line-height:1.18;margin-top:10px}
.resumo{display:flex;justify-content:center;gap:14px;flex-wrap:wrap;margin-top:24px}
.numero{background:var(--navy2);border-radius:16px;padding:16px 26px;min-width:150px}
.numero strong{display:block;font-family:Montserrat,sans-serif;font-size:1.9rem;font-weight:800}
.numero span{color:var(--sky);font-size:.85rem;font-weight:600}
main{max-width:820px;margin:0 auto;padding:36px 24px 64px}
.card{padding:30px 0;border-top:2px solid var(--line)}
.card:first-child{border-top:none;padding-top:6px}
.passo{text-align:center;color:var(--blue);font-weight:700;font-size:.78rem;letter-spacing:.12em;text-transform:uppercase}
h2{font-family:Montserrat,sans-serif;text-align:center;color:var(--navy);font-size:clamp(1.2rem,4vw,1.55rem);font-weight:700;line-height:1.25;margin:10px auto 0;max-width:34ch}
.barras{margin-top:24px;display:flex;flex-direction:column;gap:16px}
.rotulo{display:flex;justify-content:space-between;gap:16px;font-size:.98rem;line-height:1.4}
.rotulo strong{white-space:nowrap;color:var(--muted);font-weight:700}
.trilho{height:14px;background:var(--pale);border-radius:999px;margin-top:6px;overflow:hidden}
.barra{height:100%;background:var(--sky);border-radius:999px}
.vencedora .rotulo{font-weight:700;color:var(--navy)}
.vencedora .rotulo strong{color:var(--blue)}
.vencedora .barra{background:var(--blue)}
.secao{padding:34px 0;border-top:2px solid var(--line)}
.comentario{background:#fff;border:2px solid var(--line);border-radius:16px;padding:18px 20px;margin-top:16px;line-height:1.6}
.meta{color:var(--muted);font-size:.85rem;font-weight:700;margin-bottom:6px}
.vazio{text-align:center;color:var(--muted);margin-top:18px}
details{border-top:2px solid var(--line);padding:26px 0}
summary{font-family:Montserrat,sans-serif;font-weight:700;color:var(--navy);text-align:center;cursor:pointer;font-size:1.1rem;padding:8px}
.individual{padding:18px 0;border-top:1px solid var(--line)}
.individual ul{margin:8px 0 0 18px;line-height:1.65}
@media(max-width:480px){main{padding:28px 18px 52px}.numero{min-width:130px;padding:14px 18px}}
</style></head><body>
<header class="topo">
  <div class="marca">O JP Viaja · Quiz de perfil</div>
  <h1>Quem vai assistir à aula</h1>
  <div class="resumo">
    <div class="numero"><strong>${total}</strong><span>resposta(s)</span></div>
    <div class="numero"><strong style="font-size:1.25rem;padding-top:8px">${esc(ultima)}</strong><span>última resposta</span></div>
  </div>
</header>
<main>
${total ? graficos : '<p class="vazio">Nenhuma resposta ainda. Assim que o grupo responder, os gráficos aparecem aqui.</p>'}
<section class="secao">
  <p class="passo">Pergunta aberta</p>
  <h2>Comentários, sugestões e dúvidas</h2>
  ${comentarios || '<p class="vazio">Nenhum comentário ainda.</p>'}
</section>
<details>
  <summary>Respostas individuais (${total})</summary>
  ${individuais || '<p class="vazio">Nenhuma resposta ainda.</p>'}
</details>
</main></body></html>`;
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
      "SELECT id, criado_em, respostas FROM quiz_perfil_respostas ORDER BY id DESC LIMIT 1000"
    ).all();
    return new Response(dashboard(results), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }

  return new Response("Método não permitido.", { status: 405 });
}
