import { Router, type IRouter, type Request } from "express";
import { eq, desc } from "drizzle-orm";
import { db, supportTicketsTable, supportMensagensTable, auditLogsTable, type SupportTicket } from "@workspace/db";
import { getSupportModel, isGeminiConfigured, geminiUserError } from "../lib/gemini";
import { ownerId, veTodasAsEmpresas, exigePlataforma } from "../lib/tenant";
import { abrirChamado, slaDoChamado, mensagensDoChamado, novaMensagem, mudarStatus, mudarPrioridade, filaDoSuporte, chaveDaEmpresa } from "../lib/suporte";
import { statusNovo, prazos, regraSla } from "../lib/suporte-sla-regras";
import { artigosDaAjuda } from "../lib/ajuda-vigor";
import { TEMAS, buscarArtigos, baseParaIa } from "../lib/ajuda-artigos";
import { ehGestao } from "../lib/permissoes";

const router: IRouter = Router();

// Dentro da empresa, o chamado é de quem o abriu: a gestão vê e mexe em todos
// os da empresa; o vendedor, só nos dele. Antes, qualquer vendedor lia e
// fechava (ou apagava) o chamado que o diretor tinha aberto.
function soOsMeus(req: Request): boolean {
  return !veTodasAsEmpresas(req) && !ehGestao(req.user?.role);
}
function ehMeu(req: Request, t: { autorEmail: string | null }): boolean {
  const meu = (req.user?.email ?? "").trim().toLowerCase();
  return !!meu && (t.autorEmail ?? "").trim().toLowerCase() === meu;
}

function toInt(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = parseInt(String(v), 10);
  return isNaN(n) ? null : n;
}

// ── Listar chamados ────────────────────────────────────────────────
// Admin, no portal dele, vê todos os chamados (central de suporte). Todo o
// resto — inclusive o admin DENTRO da empresa de um cliente — vê os da empresa
// em que está. Issue #12: cada chamado vem com o relógio do SLA.
router.get("/support/tickets", async (req, res): Promise<void> => {
  const rows = veTodasAsEmpresas(req)
    ? await db.select().from(supportTicketsTable).orderBy(desc(supportTicketsTable.createdAt))
    : await db
        .select()
        .from(supportTicketsTable)
        .where(eq(supportTicketsTable.ownerId, ownerId(req)))
        .orderBy(desc(supportTicketsTable.createdAt));
  const agora = new Date();
  res.json((soOsMeus(req) ? rows.filter((t) => ehMeu(req, t)) : rows).map((t) => ({ ...t, status: statusNovo(t.status), sla: slaDoChamado(t, agora) })));
});

/** O chamado que a pessoa pode ver (404 para o resto, sem confirmar que existe). */
async function chamadoVisivel(req: Request): Promise<SupportTicket | null> {
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (id === null) return null;
  const [t] = await db.select().from(supportTicketsTable).where(eq(supportTicketsTable.id, id));
  if (!t) return null;
  if (!veTodasAsEmpresas(req) && t.ownerId !== ownerId(req)) return null;
  if (soOsMeus(req) && !ehMeu(req, t)) return null;
  return t;
}

router.get("/support/tickets/:id", async (req, res): Promise<void> => {
  const t = await chamadoVisivel(req);
  if (!t) { res.status(404).json({ error: "Chamado não encontrado" }); return; }
  res.json({ ...t, status: statusNovo(t.status), sla: slaDoChamado(t), mensagens: await mensagensDoChamado(t.id) });
});

// ── Abrir chamado ──────────────────────────────────────────────────
router.post("/support/tickets", async (req, res): Promise<void> => {
  const { assunto, mensagem, categoria, prioridade, urgente } = req.body as Record<string, unknown>;
  if (!String(assunto ?? "").trim() || !String(mensagem ?? "").trim()) {
    res.status(400).json({ error: "assunto e mensagem são obrigatórios" });
    return;
  }
  // Urgente (app fora do ar, WhatsApp parado, cobrança errada) é o crítico: hora corrida em qualquer plano.
  const prio = urgente === true || prioridade === "critica" ? "critica" : String(prioridade ?? "media");
  const ticket = await abrirChamado({
    ownerId: veTodasAsEmpresas(req) ? null : ownerId(req) || null,
    assunto: String(assunto).trim(), mensagem: String(mensagem).trim(),
    categoria: categoria ? String(categoria) : "geral", prioridade: prio,
    autor: req.user!.name, autorEmail: req.user!.email, canal: "app",
  });
  res.status(201).json({ ...ticket, sla: slaDoChamado(ticket) });
});

// ── Conversa no chamado ────────────────────────────────────────────
// Do suporte (o admin na central): a primeira mensagem cumpre o prazo de
// resposta; "aguardar" pausa o relógio da solução; "resolver" fecha. Do
// cliente: se o chamado esperava por ele, o relógio volta a andar.
router.post("/support/tickets/:id/mensagens", async (req, res): Promise<void> => {
  const t = await chamadoVisivel(req);
  if (!t) { res.status(404).json({ error: "Chamado não encontrado" }); return; }
  const texto = String((req.body ?? {}).texto ?? "").trim();
  if (!texto) { res.status(400).json({ error: "Escreva a mensagem." }); return; }
  const doSuporte = veTodasAsEmpresas(req);
  const r = await novaMensagem(t, {
    autor: doSuporte ? `${req.user!.name} (Suporte JOE)` : req.user!.name, autorEmail: req.user!.email ?? null, doSuporte, texto,
    aguardar: doSuporte && (req.body ?? {}).aguardar === true, resolver: doSuporte && (req.body ?? {}).resolver === true,
  });
  res.status(201).json({ mensagem: r.mensagem, chamado: { ...r.chamado, status: statusNovo(r.chamado.status), sla: slaDoChamado(r.chamado) } });
});

// ── Atualizar chamado (status / prioridade) ────────────────────────
router.put("/support/tickets/:id", async (req, res): Promise<void> => {
  const t = await chamadoVisivel(req);
  if (!t) { res.status(404).json({ error: "Chamado não encontrado" }); return; }
  const { status, prioridade, resposta } = req.body as Record<string, unknown>;
  const central = veTodasAsEmpresas(req);
  let atual = t;
  // Compatível com a tela de antes: "resposta" vira uma mensagem do suporte.
  if (resposta !== undefined && central && String(resposta).trim()) {
    atual = (await novaMensagem(atual, { autor: `${req.user!.name} (Suporte JOE)`, autorEmail: req.user!.email ?? null, doSuporte: true, texto: String(resposta), aguardar: true })).chamado;
  } else if (status !== undefined) {
    // O cliente só resolve ou reabre o dele; a fila mexe em tudo.
    const alvo = statusNovo(String(status));
    if (!central && alvo !== "resolvido" && alvo !== "aberto") { res.status(403).json({ error: "Só o suporte muda esse estado." }); return; }
    atual = await mudarStatus(atual, alvo);
  }
  if (prioridade !== undefined && central) atual = await mudarPrioridade(atual, String(prioridade));
  if (atual === t) { res.status(400).json({ error: "Nada para atualizar." }); return; }
  res.json({ ...atual, status: statusNovo(atual.status), sla: slaDoChamado(atual) });
});

// ── Remover chamado ────────────────────────────────────────────────
router.delete("/support/tickets/:id", async (req, res): Promise<void> => {
  const t = await chamadoVisivel(req);
  if (!t) { res.status(404).json({ error: "Chamado não encontrado" }); return; }
  await db.delete(supportMensagensTable).where(eq(supportMensagensTable.ticketId, t.id));
  await db.delete(supportTicketsTable).where(eq(supportTicketsTable.id, t.id));
  res.json({ success: true });
});

// ── A fila do Command Center (#12) ─────────────────────────────────
router.get("/admin/suporte/fila", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const fila = await filaDoSuporte({ incluirResolvidos: req.query.todos === "1" });
  const resumo = { abertos: 0, estourados: 0, atencao: 0, semResponsavel: 0 };
  for (const t of fila) {
    if (statusNovo(t.status) === "resolvido") continue;
    resumo.abertos++;
    if (t.sla.resposta.estado === "estourado" || t.sla.resolucao.estado === "estourado") resumo.estourados++;
    else if (t.sla.resposta.estado === "atencao" || t.sla.resolucao.estado === "atencao") resumo.atencao++;
    if (!t.responsavelId) resumo.semResponsavel++;
  }
  res.json({ resumo, fila: fila.map((t) => ({ ...t, status: statusNovo(t.status) })) });
});

router.post("/admin/suporte/:id/assumir", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const id = toInt(req.params.id);
  if (id === null) { res.status(400).json({ error: "ID inválido" }); return; }
  const soltar = (req.body ?? {}).soltar === true;
  const [t] = await db.update(supportTicketsTable)
    .set(soltar ? { responsavelId: null, responsavelNome: null } : { responsavelId: req.user!.userId, responsavelNome: req.user!.name })
    .where(eq(supportTicketsTable.id, id)).returning();
  if (!t) { res.status(404).json({ error: "Chamado não encontrado" }); return; }
  res.json({ ...t, status: statusNovo(t.status), sla: slaDoChamado(t) });
});

/** O chamado do site sem empresa reconhecida: a fila liga à empresa certa (o prazo passa a ser o do plano dela). */
router.post("/admin/suporte/:id/vincular", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const id = toInt(req.params.id), empresa = toInt((req.body ?? {}).empresaId);
  if (id === null || empresa === null) { res.status(400).json({ error: "Informe o chamado e a empresa." }); return; }
  const [t] = await db.select().from(supportTicketsTable).where(eq(supportTicketsTable.id, id));
  if (!t) { res.status(404).json({ error: "Chamado não encontrado" }); return; }
  const chave = await chaveDaEmpresa(empresa);
  const p = prazos(t.createdAt, regraSla(chave, t.prioridade));
  const upd: Partial<SupportTicket> = { ownerId: empresa, planoSla: chave };
  if (!t.respondidoEm) upd.responderAte = p.responderAte;
  if (statusNovo(t.status) !== "resolvido" && statusNovo(t.status) !== "aguardando_cliente") upd.resolverAte = p.resolverAte;
  const [novo] = await db.update(supportTicketsTable).set(upd).where(eq(supportTicketsTable.id, id)).returning();
  await db.insert(auditLogsTable).values({ ownerId: empresa, operador: req.user!.name, evento: "SUPORTE_CHAMADO_VINCULADO", detalhes: `Chamado #${id} ligado à empresa` }).catch(() => undefined);
  res.json({ ...novo, status: statusNovo(novo.status), sla: slaDoChamado(novo) });
});

// ── Base de ajuda (#12) ────────────────────────────────────────────
router.get("/ajuda", async (req, res): Promise<void> => {
  const q = String(req.query.q ?? "");
  const artigos = await artigosDaAjuda();
  res.json({ temas: TEMAS, artigos: q.trim() ? buscarArtigos(q, 8, artigos) : artigos });
});

// ── JOE Suporte (IA) — responde dúvidas de uso da plataforma ───────
// Melhorias-127: o prompt é montado a cada pergunta (a base de planos sai da vitrine em vigor). Antes ele era uma
// constante com `await` no topo do módulo, e a Hostinger (que carrega o servidor com require) não ligava.
const promptDoSuporte = async (): Promise<string> => `Você é o JOE Suporte, o assistente de ajuda da plataforma B2B App — um CRM de inteligência comercial B2B em português do Brasil.
Ajude o usuário a USAR a plataforma. Você conhece os módulos: Dashboard (métricas CAC, LTV, ROI, win rate, MRR, metas), Funil Kanban (estágios Prospecção → Qualificado → Negociação → Ganho), Contatos (base de clientes + importação HubSpot), Equipe (vendedores, comissões, perfil DISC), Produtos, Vendas, Propostas e Contratos, Agenda (reuniões com lembretes por e-mail/WhatsApp), Chat da equipe (War Room), Analytics/BI, JOE (copiloto de vendas), módulo JOE AI (Plano Pro: segmentação, copy, tráfego pago, disparo em massa, distribuição por DISC) e Configurações.
Responda de forma objetiva, passo a passo, em português do Brasil, com listas em markdown quando ajudar. Se a dúvida não for sobre a plataforma, oriente o usuário a abrir um chamado de suporte. Seja gentil e direto.
Use a base de ajuda oficial abaixo como fonte: quando ela responder, siga o texto dela (planos, preços, prazos e regras da IA).

# Base de ajuda oficial
${baseParaIa(await artigosDaAjuda())}`;

router.post("/support/ai", async (req, res): Promise<void> => {
  if (!isGeminiConfigured()) {
    res.status(503).json({ error: "Suporte por IA indisponível: configure a variável GEMINI_API_KEY." });
    return;
  }

  const pergunta = String(req.body?.pergunta ?? req.body?.message ?? "").trim();
  if (!pergunta) {
    res.status(400).json({ error: "pergunta é obrigatória" });
    return;
  }

  const model = getSupportModel(await promptDoSuporte(), req.iaChaveOpenAi);
  if (!model) {
    res.status(503).json({ error: "Suporte por IA indisponível." });
    return;
  }

  try {
    const result = await model.generateContent(pergunta);
    res.json({ reply: result.response.text() });
  } catch (err) {
    req.log.error({ err }, "Falha no JOE Suporte");
    { const ge = geminiUserError(err, "Não foi possível gerar a resposta agora. Tente novamente."); res.status(ge.status).json({ error: ge.error }); }
  }
});

export default router;
