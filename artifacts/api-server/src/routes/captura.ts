import { Router, type IRouter } from "express";
import { asc, eq } from "drizzle-orm";
import { db, settingsTable, leadsTable, boardListsTable, auditLogsTable } from "@workspace/db";
import { lerLeadDaCaptura } from "../lib/marketing-regras";
import { ipDoPedido } from "../lib/trilha-regras";
import { notificar } from "../lib/push";

// ─────────────────────────────────────────────────────────────────────────────
// A captura de leads do site (pública, sem login)
//
// O formulário da landing page da empresa manda o lead para cá, com as UTMs
// da página do anúncio (o script /api/captura.js guarda e envia). A chave é
// pública por natureza (fica no site da empresa): ela só serve para CRIAR um
// lead naquela empresa — nada se lê por aqui. Contra abuso: limite por IP e
// por chave, campo-isca para robôs e tamanhos máximos. O lead entra na
// primeira etapa do funil, sem vendedor: a gestão distribui pelo Kanban.
// ─────────────────────────────────────────────────────────────────────────────
const router: IRouter = Router();

type Janela = { n: number; ate: number };
const porIp = new Map<string, Janela>(), porChave = new Map<string, Janela>();
function estourou(mapa: Map<string, Janela>, k: string, max: number, ms: number): boolean {
  const agora = Date.now();
  const j = mapa.get(k);
  if (!j || j.ate < agora) { mapa.set(k, { n: 1, ate: agora + ms }); if (mapa.size > 20_000) mapa.clear(); return false; }
  j.n++;
  return j.n > max;
}

router.post("/captura/leads", async (req, res): Promise<void> => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const chave = typeof b.chave === "string" ? b.chave.trim() : "";
  if (!/^cap_[A-Za-z0-9_-]{16,64}$/.test(chave)) { res.status(400).json({ error: "Formulário sem a chave do JOE." }); return; }
  const ip = ipDoPedido({ remoto: req.socket?.remoteAddress ?? null, encaminhado: req.headers["x-forwarded-for"] }) ?? "?";
  if (estourou(porIp, ip, 10, 10 * 60_000) || estourou(porChave, chave, 300, 60 * 60_000)) {
    res.status(429).json({ error: "Muitos envios seguidos. Tente de novo em alguns minutos." });
    return;
  }
  // Campo-isca: invisível para pessoas; robô que preenche recebe "ok" e nada é gravado.
  if (typeof b.website === "string" && b.website.trim() !== "") { res.json({ ok: true }); return; }
  const lido = lerLeadDaCaptura(b);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  const [s] = await db.select({ ownerId: settingsTable.ownerId }).from(settingsTable).where(eq(settingsTable.capturaChave, chave)).limit(1);
  if (!s?.ownerId) { res.status(404).json({ error: "Chave do JOE inválida ou trocada." }); return; }
  const oid = s.ownerId;
  const v = lido.valor;
  const [lista] = await db.select({ id: boardListsTable.id }).from(boardListsTable).where(eq(boardListsTable.ownerId, oid)).orderBy(asc(boardListsTable.position), asc(boardListsTable.id)).limit(1);
  const origem = v.utmSource ? `Site (${v.utmSource})` : "Site";
  const [lead] = await db.insert(leadsTable).values({
    ownerId: oid, nome: v.nome, empresa: v.empresa, email: v.email, telefone: v.telefone, valor: "0", score: 70,
    estagio: "prospeccao", listId: lista?.id ?? null, sellerId: null, origem, obs: v.mensagem,
    utmSource: v.utmSource, utmMedium: v.utmMedium, utmCampaign: v.utmCampaign, utmContent: v.utmContent, utmTerm: v.utmTerm,
  }).returning({ id: leadsTable.id });
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: "Site (captura)", evento: "LEAD_CAPTURADO",
    detalhes: `Lead do site: ${v.nome}${v.utmCampaign ? ` — campanha ${v.utmCampaign}` : ""}${v.utmSource ? ` (${v.utmSource})` : ""}.` });
  // O aviso para a gestão (o sino e o celular): o lead chega sem vendedor e é ela quem distribui.
  await notificar({
    empresaId: oid, tipo: "lead_novo", titulo: `Lead novo do site: ${v.empresa || v.nome}`,
    mensagem: `${v.nome}${v.empresa && v.empresa !== v.nome ? ` · ${v.empresa}` : ""}${v.utmCampaign ? ` — campanha ${v.utmCampaign}` : ""}`,
    dados: { aba: "kanban", lead: lead!.id },
  }).catch((err) => req.log.warn({ msg: (err as Error)?.message }, "[captura] o aviso do lead novo falhou"));
  res.status(201).json({ ok: true, id: lead!.id });
});

// O script do formulário: guarda as UTMs da página do anúncio e manda o
// formulário marcado com data-joe para a captura, sem sair da página.
const SCRIPT = `(function(){
  var s=document.currentScript,chave=s&&s.getAttribute('data-chave'),base=s&&s.src.replace(/\\/api\\/captura\\.js.*$/,'');
  if(!chave||!base)return;
  var K='joe_utm',P=['utm_source','utm_medium','utm_campaign','utm_content','utm_term'];
  try{var q=new URLSearchParams(location.search),u={},tem=false;P.forEach(function(k){var v=q.get(k);if(v){u[k]=v;tem=true;}});if(tem)sessionStorage.setItem(K,JSON.stringify(u));}catch(e){}
  function utms(){try{return JSON.parse(sessionStorage.getItem(K)||'{}')||{};}catch(e){return {};}}
  function campo(f,nomes){for(var i=0;i<nomes.length;i++){var el=f.querySelector('[name="'+nomes[i]+'"]');if(el&&el.value)return el.value;}return '';}
  function aviso(f,t,ok){var p=f.querySelector('[data-joe-msg]');if(!p){p=document.createElement('p');p.setAttribute('data-joe-msg','');f.appendChild(p);}p.textContent=t;p.setAttribute('data-joe-ok',ok?'1':'0');}
  document.addEventListener('submit',function(ev){
    var f=ev.target;if(!f||!f.hasAttribute||!f.hasAttribute('data-joe'))return;
    ev.preventDefault();
    var corpo={chave:chave,nome:campo(f,['nome','name']),email:campo(f,['email']),telefone:campo(f,['telefone','phone','whatsapp']),empresa:campo(f,['empresa','company']),mensagem:campo(f,['mensagem','message']),website:campo(f,['website'])};
    var u=utms();P.forEach(function(k){if(u[k])corpo[k]=u[k];});
    var b=f.querySelector('[type=submit]');if(b)b.disabled=true;
    fetch(base+'/api/captura/leads',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(corpo)})
      .then(function(r){return r.json().catch(function(){return {};}).then(function(j){return {ok:r.ok,j:j};});})
      .then(function(x){
        if(x.ok){f.reset();aviso(f,f.getAttribute('data-joe-ok')||'Recebemos o seu contato. Em breve falamos com você.',true);var d=f.getAttribute('data-joe-redirect');if(d)location.href=d;}
        else aviso(f,(x.j&&x.j.error)||'Não foi possível enviar agora.',false);
      })
      .catch(function(){aviso(f,'Sem conexão: tente de novo.',false);})
      .then(function(){if(b)b.disabled=false;});
  },true);
})();
`;
router.get("/captura.js", (_req, res) => {
  res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.send(SCRIPT);
});

export default router;
