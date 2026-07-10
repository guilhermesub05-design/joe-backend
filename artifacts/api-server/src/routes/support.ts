import { Router, type IRouter } from "express";
import { eq, and, desc } from "drizzle-orm";
import { db, supportTicketsTable, auditLogsTable } from "@workspace/db";
import { getSupportModel, isGeminiConfigured, geminiUserError } from "../lib/gemini";
import { isAdmin, ownerId } from "../lib/tenant";

const router: IRouter = Router();

function toInt(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = parseInt(String(v), 10);
  return isNaN(n) ? null : n;
}

// ── Listar chamados ────────────────────────────────────────────────
// Admin vê todos os chamados (central de suporte). Usuário vê só os seus.
router.get("/support/tickets", async (req, res): Promise<void> => {
  const rows = isAdmin(req)
    ? await db.select().from(supportTicketsTable).orderBy(desc(supportTicketsTable.createdAt))
    : await db
        .select()
        .from(supportTicketsTable)
        .where(eq(supportTicketsTable.ownerId, ownerId(req)))
        .orderBy(desc(supportTicketsTable.createdAt));

  res.json(rows);
});

// ── Abrir chamado ──────────────────────────────────────────────────
router.post("/support/tickets", async (req, res): Promise<void> => {
  const { assunto, mensagem, categoria, prioridade } = req.body as Record<string, unknown>;
  if (!assunto || !mensagem) {
    res.status(400).json({ error: "assunto e mensagem são obrigatórios" });
    return;
  }

  const [ticket] = await db
    .insert(supportTicketsTable)
    .values({
      ownerId: ownerId(req),
      assunto: String(assunto),
      mensagem: String(mensagem),
      categoria: categoria ? String(categoria) : "geral",
      prioridade: prioridade ? String(prioridade) : "media",
      autor: req.user!.name,
      autorEmail: req.user!.email,
    })
    .returning();

  await db.insert(auditLogsTable).values({
    ownerId: ownerId(req),
    operador: req.user!.name,
    evento: "SUPORTE_CHAMADO_ABERTO",
    detalhes: `Chamado #${ticket.id}: ${ticket.assunto}`,
  });

  res.status(201).json(ticket);
});

// ── Atualizar chamado (status / resposta / prioridade) ─────────────
router.put("/support/tickets/:id", async (req, res): Promise<void> => {
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (id === null) {
    res.status(400).json({ error: "ID inválido" });
    return;
  }

  const [existing] = await db.select().from(supportTicketsTable).where(eq(supportTicketsTable.id, id));
  if (!existing) {
    res.status(404).json({ error: "Chamado não encontrado" });
    return;
  }
  // Usuário comum só mexe nos próprios chamados.
  if (!isAdmin(req) && existing.ownerId !== ownerId(req)) {
    res.status(403).json({ error: "Sem permissão para este chamado" });
    return;
  }

  const { assunto, mensagem, status, prioridade, categoria, resposta } = req.body as Record<string, unknown>;
  const upd: Record<string, unknown> = {};
  if (assunto !== undefined) upd.assunto = String(assunto);
  if (mensagem !== undefined) upd.mensagem = String(mensagem);
  if (status !== undefined) upd.status = String(status);
  if (prioridade !== undefined) upd.prioridade = String(prioridade);
  if (categoria !== undefined) upd.categoria = String(categoria);
  // Só o admin (suporte) responde.
  if (resposta !== undefined && isAdmin(req)) upd.resposta = resposta ? String(resposta) : null;

  const [ticket] = await db.update(supportTicketsTable).set(upd).where(eq(supportTicketsTable.id, id)).returning();
  res.json(ticket);
});

// ── Remover chamado ────────────────────────────────────────────────
router.delete("/support/tickets/:id", async (req, res): Promise<void> => {
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (id === null) {
    res.status(400).json({ error: "ID inválido" });
    return;
  }

  const conds = [eq(supportTicketsTable.id, id)];
  if (!isAdmin(req)) conds.push(eq(supportTicketsTable.ownerId, ownerId(req)));

  const [ticket] = await db.delete(supportTicketsTable).where(and(...conds)).returning();
  if (!ticket) {
    res.status(404).json({ error: "Chamado não encontrado" });
    return;
  }
  res.json({ success: true });
});

// ── JOE Suporte (IA) — responde dúvidas de uso da plataforma ───────
const SUPPORT_PROMPT = `Você é o JOE Suporte, o assistente de ajuda da plataforma B2B App — um CRM de inteligência comercial B2B em português do Brasil.
Ajude o usuário a USAR a plataforma. Você conhece os módulos: Dashboard (métricas CAC, LTV, ROI, win rate, MRR, metas), Funil Kanban (estágios Prospecção → Qualificado → Negociação → Ganho), Contatos (base de clientes + importação HubSpot), Equipe (vendedores, comissões, perfil DISC), Produtos, Vendas, Propostas e Contratos, Agenda (reuniões com lembretes por e-mail/WhatsApp), Chat da equipe (War Room), Analytics/BI, JOE (copiloto de vendas), módulo JOE AI (Plano Pro: segmentação, copy, tráfego pago, disparo em massa, distribuição por DISC) e Configurações.
Responda de forma objetiva, passo a passo, em português do Brasil, com listas em markdown quando ajudar. Se a dúvida não for sobre a plataforma, oriente o usuário a abrir um chamado de suporte. Seja gentil e direto.`;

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

  const model = getSupportModel(SUPPORT_PROMPT);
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
