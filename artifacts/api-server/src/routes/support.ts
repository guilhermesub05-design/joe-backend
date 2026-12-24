import { Router, type IRouter, type Request } from "express";
import { eq, and, desc } from "drizzle-orm";
import { db, supportTicketsTable, auditLogsTable } from "@workspace/db";
import { getSupportModel, isGeminiConfigured, geminiUserError } from "../lib/gemini";
import { ownerId, veTodasAsEmpresas } from "../lib/tenant";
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
// em que está. Antes bastava ser admin, e a central inteira (assunto, texto e
// autor dos chamados de todos os clientes) aparecia dentro do portal da Acme.
router.get("/support/tickets", async (req, res): Promise<void> => {
  const rows = veTodasAsEmpresas(req)
    ? await db.select().from(supportTicketsTable).orderBy(desc(supportTicketsTable.createdAt))
    : await db
        .select()
        .from(supportTicketsTable)
        .where(eq(supportTicketsTable.ownerId, ownerId(req)))
        .orderBy(desc(supportTicketsTable.createdAt));

  res.json(soOsMeus(req) ? rows.filter((t) => ehMeu(req, t)) : rows);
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
  // Fora da central, só os chamados da empresa em que se está. 404, e não 403:
  // um 403 confirmaria que o chamado de número tal existe em outro cliente.
  if (!veTodasAsEmpresas(req) && existing.ownerId !== ownerId(req)) {
    res.status(404).json({ error: "Chamado não encontrado" });
    return;
  }
  if (soOsMeus(req) && !ehMeu(req, existing)) {
    res.status(404).json({ error: "Chamado não encontrado" });
    return;
  }

  const { assunto, mensagem, status, prioridade, categoria, resposta } = req.body as Record<string, unknown>;
  const upd: Record<string, unknown> = {};
  if (assunto !== undefined) upd.assunto = String(assunto);
  if (mensagem !== undefined) upd.mensagem = String(mensagem);
  if (status !== undefined) upd.status = String(status);
  if (prioridade !== undefined) upd.prioridade = String(prioridade);
  if (categoria !== undefined) upd.categoria = String(categoria);
  // Só o suporte responde — o admin na central, não de dentro do cliente.
  if (resposta !== undefined && veTodasAsEmpresas(req)) upd.resposta = resposta ? String(resposta) : null;
  if (Object.keys(upd).length === 0) {
    res.status(400).json({ error: "Nada para atualizar." });
    return;
  }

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
  if (!veTodasAsEmpresas(req)) conds.push(eq(supportTicketsTable.ownerId, ownerId(req)));
  if (soOsMeus(req)) {
    const [t] = await db.select({ autorEmail: supportTicketsTable.autorEmail }).from(supportTicketsTable).where(and(...conds));
    if (!t || !ehMeu(req, t)) {
      res.status(404).json({ error: "Chamado não encontrado" });
      return;
    }
  }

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

  const model = getSupportModel(SUPPORT_PROMPT, req.iaChaveOpenAi);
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
