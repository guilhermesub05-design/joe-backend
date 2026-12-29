import { Router, type IRouter } from "express";
import { eq, and, desc, isNull } from "drizzle-orm";
import { db, funilLeadsTable, funilMensagensTable, leadsTable, sellersTable, funilFlowsTable, auditLogsTable } from "@workspace/db";
import { automacaoAtiva } from "../lib/funil/flow-engine";
import { ultimasDecisoes } from "../lib/funil/decisoes";
import { isFeatureEnabled, gravarFlagDaEmpresa } from "../lib/feature-flags";
import { ownerId } from "../lib/tenant";
import { alcance, condDoAlcance } from "../lib/alcance";
import { condDoFunil, juncaoDoNegocio, funilAlcancavel } from "../lib/alcance-funil";
import { synthesizeJoeVoice } from "../lib/joe_voice";
import { vozDoCliente } from "../lib/voz-da-empresa";
import { iniciarFunil, processarMensagem, gerarSussurroSeElegivel, registrarMensagem } from "../lib/funil/engine";
import { isHandedOff, type FunilStage } from "../lib/funil/state-machine";
import { emitToFunil } from "../lib/funil/realtime";
import { isWppConnected, sendWppText as sendWppTextBruto, sendWppAudio as sendWppAudioBruto } from "../lib/whatsapp";
import { comTipoDeEnvio } from "../lib/whatsapp-canal";

// Issue #6: todo envio deste arquivo é do tipo "agente" (lib/whatsapp-canal.ts).
const sendWppText = (...a: Parameters<typeof sendWppTextBruto>) => comTipoDeEnvio("agente", () => sendWppTextBruto(...a));
// Issue #6: todo envio deste arquivo é do tipo "agente" (lib/whatsapp-canal.ts).
const sendWppAudio = (...a: Parameters<typeof sendWppAudioBruto>) => comTipoDeEnvio("agente", () => sendWppAudioBruto(...a));

const router: IRouter = Router();

function toInt(v: unknown): number | null {
  const n = parseInt(String(v), 10);
  return isNaN(n) ? null : n;
}

// Aceita tanto uma data URL ("data:audio/webm;base64,...", o que o navegador
// produz a partir do microfone/upload) quanto uma string base64 crua.
function parseAudioBase64(input: unknown): { buffer: Buffer; mimetype: string } | null {
  if (typeof input !== "string" || !input.trim()) return null;
  const trimmed = input.trim();
  const match = /^data:([^;]+);base64,([\s\S]+)$/.exec(trimmed);
  try {
    if (match) return { buffer: Buffer.from(match[2], "base64"), mimetype: match[1] };
    return { buffer: Buffer.from(trimmed, "base64"), mimetype: "audio/ogg; codecs=opus" };
  } catch {
    return null;
  }
}

function toJSON(f: typeof funilLeadsTable.$inferSelect) {
  return {
    id: f.id,
    lead_id: f.leadId,
    channel: f.channel,
    stage: f.stage,
    warmth_score: f.warmthScore,
    context_summary: f.contextSummary,
    assigned_seller_id: f.assignedSellerId,
    handoff_at: f.handoffAt,
    meeting_scheduled_at: f.meetingScheduledAt,
    last_message_at: f.lastMessageAt,
    copiloto_ativo: f.copilotoAtivo,
    automacao_pausada: f.automacaoPausada,
    dossie: f.dossie,
    paused_until: f.pausedUntil,
    pause_motivo: f.pauseMotivo,
    origem: f.origem,
    is_automated: !isHandedOff(f.stage as FunilStage) && !f.automacaoPausada,
  };
}

// POST /funil/leads — entra um lead na Prospecção e dispara a 1ª abordagem.
// Se o WhatsApp estiver conectado e o lead tiver telefone, a mensagem sai de
// verdade (texto ou áudio) — não fica só disponível pra copiar. Em voz, aceita
// um áudio gravado por voz humana (upload ou microfone) no lugar do TTS.
// body: { lead_id, canal?: "texto"|"voz", origem?, audio_humano_base64? }
router.post("/funil/leads", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const leadId = toInt(req.body?.lead_id);
  if (leadId === null) {
    res.status(400).json({ error: "lead_id é obrigatório." });
    return;
  }
  // O vendedor põe no funil só os negócios dele (lib/alcance.ts).
  const [lead] = await db.select().from(leadsTable).where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, oid), condDoAlcance(alcance(req), leadsTable.sellerId)));
  if (!lead) {
    res.status(404).json({ error: "Lead não encontrado." });
    return;
  }
  const canal = req.body?.canal === "voz" ? "voz" : "texto";
  const empresaVendedora = req.user?.name || "nossa equipe";
  const audioHumano = parseAudioBase64(req.body?.audio_humano_base64);

  try {
    const { funilLead, mensagemInicial } = await iniciarFunil(oid, leadId, canal, empresaVendedora, req.body?.origem ?? null);

    let audioBase64: string | null = null;
    let audioMimetype = "audio/mpeg";
    if (canal === "voz") {
      if (audioHumano) {
        audioBase64 = audioHumano.buffer.toString("base64");
        audioMimetype = audioHumano.mimetype;
      } else {
        try {
          // melhorias-101: a empresa cliente fala pela conta de IA dela (sem conta: vai só o texto).
          const doCliente = await vozDoCliente(mensagemInicial);
          if (doCliente === "plataforma") audioBase64 = await synthesizeJoeVoice(mensagemInicial);
          else if (doCliente) { audioBase64 = doCliente.audioContent; audioMimetype = doCliente.mime; }
        } catch (err) {
          req.log.error({ err }, "Falha ao sintetizar áudio da 1ª abordagem do funil");
        }
      }
    }

    let enviadoViaWhatsapp = false;
    if (lead.telefone && isWppConnected(oid)) {
      try {
        if (canal === "voz" && audioBase64) {
          await sendWppAudio(oid, lead.telefone, Buffer.from(audioBase64, "base64"), audioMimetype);
        } else {
          await sendWppText(oid, lead.telefone, mensagemInicial);
        }
        enviadoViaWhatsapp = true;
      } catch (err) {
        req.log.error({ err }, "Falha ao enviar a 1ª abordagem do funil pelo WhatsApp");
      }
    }

    res.status(201).json({
      funil_lead: toJSON(funilLead),
      mensagem: mensagemInicial,
      audio_base64: audioBase64,
      audio_humano: Boolean(audioHumano),
      enviado_via_whatsapp: enviadoViaWhatsapp,
    });
  } catch (err) {
    req.log.error({ err }, "Falha ao iniciar o Funil de Vendas");
    res.status(500).json({ error: "Não foi possível iniciar o funil para este lead." });
  }
});

// POST /funil/leads/:id/mensagem-vendedor — o vendedor manda uma mensagem pro
// lead AO VIVO, de dentro do Modo Sombra (texto digitado, áudio gravado no
// microfone, ou um arquivo de áudio). Sai de verdade pelo WhatsApp conectado.
// body: { texto?: string, audio_base64?: string }
router.post("/funil/leads/:id/mensagem-vendedor", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (id === null) {
    res.status(400).json({ error: "ID inválido." });
    return;
  }
  const texto = typeof req.body?.texto === "string" ? req.body.texto.trim() : "";
  const audio = parseAudioBase64(req.body?.audio_base64);
  if (!texto && !audio) {
    res.status(400).json({ error: "Envie 'texto' ou 'audio_base64'." });
    return;
  }

  const [row] = await db
    .select({ funilLead: funilLeadsTable, telefone: leadsTable.telefone })
    .from(funilLeadsTable)
    .innerJoin(leadsTable, juncaoDoNegocio())
    .where(and(eq(funilLeadsTable.id, id), eq(funilLeadsTable.ownerId, oid), condDoFunil(req)));
  if (!row) {
    res.status(404).json({ error: "Lead do funil não encontrado." });
    return;
  }
  if (!row.telefone) {
    res.status(400).json({ error: "Este lead não tem telefone cadastrado." });
    return;
  }
  if (!isWppConnected(oid)) {
    res.status(503).json({ error: "WhatsApp não conectado. Conecte a sessão em WhatsApp antes de enviar." });
    return;
  }

  try {
    let audioUrlSalva: string | null = null;
    if (audio) {
      await sendWppAudio(oid, row.telefone, audio.buffer, audio.mimetype);
      audioUrlSalva = `data:${audio.mimetype};base64,${audio.buffer.toString("base64")}`;
    } else {
      await sendWppText(oid, row.telefone, texto);
    }
    await registrarMensagem(oid, id, "vendedor", audio ? "voz" : "texto", texto || "[áudio]", audioUrlSalva);
    res.status(201).json({ success: true });
  } catch (err) {
    req.log.error({ err }, "Falha ao enviar mensagem do vendedor pelo WhatsApp");
    res.status(502).json({ error: "Falha ao enviar pelo WhatsApp. Tente novamente." });
  }
});

// POST /funil/mensagem — webhook de entrada: o lead respondeu (texto ou voz já
// transcrita). Roda o motor e devolve a réplica do JOE (ou silêncio, se o
// atendimento já é humano — nesse caso o copiloto pode gerar um sussurro).
// body: { funil_lead_id, texto, canal?, transcricao_baixa_confianca? }
router.post("/funil/mensagem", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const funilLeadId = toInt(req.body?.funil_lead_id);
  const texto = typeof req.body?.texto === "string" ? req.body.texto.trim() : "";
  if (funilLeadId === null || !texto) {
    res.status(400).json({ error: "funil_lead_id e texto são obrigatórios." });
    return;
  }

  const [funilLead] = (await funilAlcancavel(req, funilLeadId))
    ? await db.select().from(funilLeadsTable).where(and(eq(funilLeadsTable.id, funilLeadId), eq(funilLeadsTable.ownerId, oid)))
    : [];
  if (!funilLead) {
    res.status(404).json({ error: "Lead do funil não encontrado." });
    return;
  }

  // Indicador de humanização: dispara ANTES da IA gerar a resposta, pra quem
  // está com o Modo Sombra aberto ver "JOE está digitando..." em tempo real.
  emitToFunil(funilLead.id, "funil:digitando", { funil_lead_id: funilLead.id, canal: req.body?.canal === "voz" ? "voz" : funilLead.channel });

  try {
    const baixaConfianca = req.body?.transcricao_baixa_confianca === true;
    const resultado = await processarMensagem(oid, funilLead, texto, { baixaConfianca });

    // Bot em silêncio (já em modo sombra/humano) — a mensagem do lead ainda
    // pode render um sussurro privado pro vendedor.
    if (resultado.textoResposta === null) {
      void gerarSussurroSeElegivel(oid, resultado.funilLead, texto);
    }

    let audioBase64: string | null = null;
    const canal = req.body?.canal === "voz" ? "voz" : funilLead.channel;
    if (canal === "voz" && resultado.textoResposta) {
      try {
        const doCliente = await vozDoCliente(resultado.textoResposta);
        audioBase64 = doCliente === "plataforma" ? await synthesizeJoeVoice(resultado.textoResposta) : doCliente ? doCliente.audioContent : null;
      } catch (err) {
        req.log.error({ err }, "Falha ao sintetizar áudio da resposta do funil");
      }
    }
    res.json({
      funil_lead: toJSON(resultado.funilLead),
      texto_resposta: resultado.textoResposta,
      audio_base64: audioBase64,
      quick_replies: resultado.quickReplies,
      handoff_disparado_agora: resultado.handoffDisparadoAgora,
      pausado: resultado.textoResposta === null,
    });
  } catch (err) {
    req.log.error({ err }, "Falha ao processar mensagem do funil");
    res.status(500).json({ error: "Não foi possível processar a mensagem agora. Tente novamente em instantes." });
  }
});

// GET /funil/leads — TODOS os negócios que já entraram no funil automatizado,
// em qualquer estágio (não só handoff). Alimenta a página fixa "Funil de
// Vendas" do menu lateral, com a visão completa que o handoffs-only não dá.
router.get("/funil/leads", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const rows = await db
    .select({
      id: funilLeadsTable.id,
      lead_id: funilLeadsTable.leadId,
      stage: funilLeadsTable.stage,
      channel: funilLeadsTable.channel,
      warmth_score: funilLeadsTable.warmthScore,
      handoff_at: funilLeadsTable.handoffAt,
      last_message_at: funilLeadsTable.lastMessageAt,
      origem: funilLeadsTable.origem,
      dossie: funilLeadsTable.dossie,
      assigned_seller_id: funilLeadsTable.assignedSellerId,
      automacao_pausada: funilLeadsTable.automacaoPausada,
      empresa: leadsTable.empresa,
      nome: leadsTable.nome,
      telefone: leadsTable.telefone,
    })
    .from(funilLeadsTable)
    .innerJoin(leadsTable, juncaoDoNegocio())
    .where(and(eq(funilLeadsTable.ownerId, oid), condDoFunil(req)))
    .orderBy(desc(funilLeadsTable.updatedAt));
  res.json(rows);
});

// GET /funil/handoffs — leads atualmente em Smart Handoff (Modo Sombra),
// pra alimentar o badge/lista do painel do vendedor.
router.get("/funil/handoffs", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const rows = await db
    .select({
      id: funilLeadsTable.id,
      lead_id: funilLeadsTable.leadId,
      stage: funilLeadsTable.stage,
      warmth_score: funilLeadsTable.warmthScore,
      handoff_at: funilLeadsTable.handoffAt,
      dossie: funilLeadsTable.dossie,
      assigned_seller_id: funilLeadsTable.assignedSellerId,
      automacao_pausada: funilLeadsTable.automacaoPausada,
      empresa: leadsTable.empresa,
      nome: leadsTable.nome,
      telefone: leadsTable.telefone,
    })
    .from(funilLeadsTable)
    .innerJoin(leadsTable, juncaoDoNegocio())
    .where(and(eq(funilLeadsTable.ownerId, oid), eq(funilLeadsTable.stage, "mofu_handoff"), condDoFunil(req)))
    .orderBy(desc(funilLeadsTable.handoffAt));
  res.json(rows);
});

// GET /funil/leads/:id/mensagens — transcrição completa (Modo Sombra / dossiê).
router.get("/funil/leads/:id/mensagens", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (id === null) {
    res.status(400).json({ error: "ID inválido." });
    return;
  }
  if (!(await funilAlcancavel(req, id))) {
    res.status(404).json({ error: "Lead do funil não encontrado." });
    return;
  }
  const [funilLead] = await db.select().from(funilLeadsTable).where(and(eq(funilLeadsTable.id, id), eq(funilLeadsTable.ownerId, oid)));
  if (!funilLead) {
    res.status(404).json({ error: "Lead do funil não encontrado." });
    return;
  }
  const mensagens = await db.select().from(funilMensagensTable).where(eq(funilMensagensTable.funilLeadId, id)).orderBy(funilMensagensTable.criadoEm);
  res.json(
    mensagens.map((m) => ({
      id: m.id,
      remetente: m.remetente,
      canal: m.canal,
      texto: m.texto,
      audio_url: m.audioUrl,
      criado_em: m.criadoEm,
    })),
  );
});

// GET /funil/leads/:id — status atual (estágio, score, resumo) de um lead no funil.
router.get("/funil/leads/:id", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (id === null) {
    res.status(400).json({ error: "ID inválido." });
    return;
  }
  if (!(await funilAlcancavel(req, id))) {
    res.status(404).json({ error: "Lead do funil não encontrado." });
    return;
  }
  const [funilLead] = await db.select().from(funilLeadsTable).where(and(eq(funilLeadsTable.id, id), eq(funilLeadsTable.ownerId, oid)));
  if (!funilLead) {
    res.status(404).json({ error: "Lead do funil não encontrado." });
    return;
  }
  res.json(toJSON(funilLead));
});

// POST /funil/leads/:id/retomar — o vendedor assume o atendimento após o
// Smart Handoff (Takeover). Desliga o bot E o copiloto instantaneamente, e
// avisa quem mais estiver com essa conversa aberta em Modo Sombra.
router.post("/funil/leads/:id/retomar", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (id === null) {
    res.status(400).json({ error: "ID inválido." });
    return;
  }
  if (!(await funilAlcancavel(req, id))) {
    res.status(404).json({ error: "Lead do funil não encontrado." });
    return;
  }
  // Quem assume é atribuído à conversa: o vendedor, a ele mesmo; a gestão
  // escolhe — mas só alguém da Equipe desta empresa.
  const a = alcance(req);
  let sellerId = a.tipo === "meus" ? a.sellerId : toInt(req.body?.seller_id);
  if (sellerId !== null && a.tipo !== "meus") {
    const [s] = await db.select({ id: sellersTable.id }).from(sellersTable).where(and(eq(sellersTable.id, sellerId), eq(sellersTable.ownerId, oid))).limit(1);
    if (!s) sellerId = null;
  }
  const updateData: Record<string, unknown> = { stage: "bofu_humano", copilotoAtivo: false };
  if (sellerId !== null) updateData.assignedSellerId = sellerId;

  const [funilLead] = await db
    .update(funilLeadsTable)
    .set(updateData)
    .where(and(eq(funilLeadsTable.id, id), eq(funilLeadsTable.ownerId, oid)))
    .returning();
  if (!funilLead) {
    res.status(404).json({ error: "Lead do funil não encontrado." });
    return;
  }
  // Quem assume a conversa vira o dono do negócio no Kanban, se ele não tinha dono.
  if (sellerId !== null) {
    await db.update(leadsTable).set({ sellerId })
      .where(and(eq(leadsTable.id, funilLead.leadId), eq(leadsTable.ownerId, oid), isNull(leadsTable.sellerId)));
  }
  emitToFunil(id, "funil:bot_desligado", { funil_lead_id: id, assumido_por: req.user?.name ?? "vendedor" });
  res.json(toJSON(funilLead));
});

// POST /funil/leads/:id/copiloto — liga/desliga o sussurro sem mudar o stage.
// body: { ativo: boolean }
router.post("/funil/leads/:id/copiloto", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (id === null) {
    res.status(400).json({ error: "ID inválido." });
    return;
  }
  if (!(await funilAlcancavel(req, id))) {
    res.status(404).json({ error: "Lead do funil não encontrado." });
    return;
  }
  const ativo = req.body?.ativo !== false;
  const [funilLead] = await db
    .update(funilLeadsTable)
    .set({ copilotoAtivo: ativo })
    .where(and(eq(funilLeadsTable.id, id), eq(funilLeadsTable.ownerId, oid)))
    .returning();
  if (!funilLead) {
    res.status(404).json({ error: "Lead do funil não encontrado." });
    return;
  }
  res.json(toJSON(funilLead));
});

// POST /funil/leads/:id/automacao — kill switch manual: liga/desliga a
// resposta automática do JOE só PARA ESTA CONVERSA, sem mudar o `stage` nem o
// vendedor atribuído. Diferente de /retomar (handoff definitivo, um sentido
// só): isto é reversível — o vendedor pode ligar de novo quando quiser, e o
// funil retoma exatamente de onde parou (score/estágio ficam congelados
// enquanto pausado). body: { ativo: boolean }
router.post("/funil/leads/:id/automacao", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (id === null) {
    res.status(400).json({ error: "ID inválido." });
    return;
  }
  if (!(await funilAlcancavel(req, id))) {
    res.status(404).json({ error: "Lead do funil não encontrado." });
    return;
  }
  const ativo = req.body?.ativo !== false;
  const [funilLead] = await db
    .update(funilLeadsTable)
    .set({ automacaoPausada: !ativo })
    .where(and(eq(funilLeadsTable.id, id), eq(funilLeadsTable.ownerId, oid)))
    .returning();
  if (!funilLead) {
    res.status(404).json({ error: "Lead do funil não encontrado." });
    return;
  }
  emitToFunil(id, "funil:automacao_alterada", { funil_lead_id: id, ativo, alterado_por: req.user?.name ?? "vendedor" });
  res.json(toJSON(funilLead));
});

// POST /funil/leads/:id/agendar — fecha o funil com uma reunião marcada.
// body: { scheduled_at: ISO string }
router.post("/funil/leads/:id/agendar", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  const scheduledAt = typeof req.body?.scheduled_at === "string" ? new Date(req.body.scheduled_at) : null;
  if (id === null || !scheduledAt || isNaN(scheduledAt.getTime())) {
    res.status(400).json({ error: "ID e scheduled_at (ISO) são obrigatórios." });
    return;
  }

  if (!(await funilAlcancavel(req, id))) {
    res.status(404).json({ error: "Lead do funil não encontrado." });
    return;
  }
  const [funilLead] = await db
    .update(funilLeadsTable)
    .set({ stage: "fechado_agendado", meetingScheduledAt: scheduledAt })
    .where(and(eq(funilLeadsTable.id, id), eq(funilLeadsTable.ownerId, oid)))
    .returning();
  if (!funilLead) {
    res.status(404).json({ error: "Lead do funil não encontrado." });
    return;
  }
  res.json(toJSON(funilLead));
});

// ── melhorias-80: o quadro "Respostas automáticas no WhatsApp" ──────────────
// GET /funil/diagnostico: o que faz o JOE responder (ou não) nesta empresa — automação ligada, o fluxo que vale,
// números novos e quem já terminou — e o que ele fez com as últimas mensagens (só para a gestão: tem nome de cliente).
router.get("/funil/diagnostico", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const gestao = alcance(req).tipo === "todos";
  const [ligada, fluxos, contatoNovo, reinicia, exigeAprovacao] = await Promise.all([
    automacaoAtiva(oid),
    db.select({ id: funilFlowsTable.id, nome: funilFlowsTable.nome, ativo: funilFlowsTable.ativo, atualizado: funilFlowsTable.updatedAt })
      .from(funilFlowsTable).where(eq(funilFlowsTable.ownerId, oid)).orderBy(desc(funilFlowsTable.updatedAt)),
    isFeatureEnabled(oid, "funil_auto_inicio_contato_novo"),
    isFeatureEnabled(oid, "funil_reinicia_apos_concluido"),
    isFeatureEnabled(oid, "funil_exige_aprovacao"),
  ]);
  const vale = fluxos.find((f) => f.ativo) ?? null;
  res.json({
    automacao_ligada: ligada,
    fluxo: vale ? { id: vale.id, nome: vale.nome, atualizado_em: vale.atualizado } : null,
    fluxos_salvos: fluxos.length,
    contato_novo: contatoNovo, reinicia, exige_aprovacao: exigeAprovacao,
    pode_ajustar: gestao,
    ultimas: gestao ? await ultimasDecisoes(oid) : [],
  });
});

// PUT /funil/ajustes { contato_novo?: boolean, reinicia?: boolean } — a gestão da empresa decide se o JOE responde
// números novos e se responde de novo quem já terminou o fluxo (num delivery, o cliente volta toda semana).
// Grava a escolha da EMPRESA (feature_flag_empresas), que vale acima da escolha por pessoa da tela de Funcionalidades.
const AJUSTES_DO_FUNIL = { contato_novo: "funil_auto_inicio_contato_novo", reinicia: "funil_reinicia_apos_concluido" } as const;
router.put("/funil/ajustes", async (req, res): Promise<void> => {
  if (alcance(req).tipo !== "todos") { res.status(403).json({ error: "Só a gestão da empresa muda as respostas automáticas." }); return; }
  const oid = ownerId(req);
  const b = (req.body ?? {}) as Record<string, unknown>;
  const mudou: string[] = [];
  for (const [campo, chave] of Object.entries(AJUSTES_DO_FUNIL)) {
    if (typeof b[campo] !== "boolean") continue;
    const habilitado = b[campo] as boolean;
    await gravarFlagDaEmpresa(oid, chave, habilitado);
    mudou.push(`${campo === "contato_novo" ? "Responder números novos" : "Responder de novo quem já terminou"}: ${habilitado ? "ligado" : "desligado"}`);
  }
  if (!mudou.length) { res.status(400).json({ error: "Nada para mudar." }); return; }
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Sistema", evento: "FUNIL_AJUSTE", detalhes: mudou.join(" · ") });
  res.json({
    contato_novo: await isFeatureEnabled(oid, AJUSTES_DO_FUNIL.contato_novo),
    reinicia: await isFeatureEnabled(oid, AJUSTES_DO_FUNIL.reinicia),
  });
});

export default router;
