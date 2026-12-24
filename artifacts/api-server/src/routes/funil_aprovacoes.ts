// Fila de aprovação manual antes de iniciar (ou reiniciar) o fluxo — só tem
// linhas aqui quando a conta liga a feature flag funil_exige_aprovacao (ver
// lib/feature-flags.ts). As linhas são criadas em pedirAprovacaoParaIniciar,
// dentro de lib/funil/flow-engine.ts, quando uma mensagem nova dispararia um
// início automático mas a conta exige aprovação primeiro.
import { Router, type IRouter } from "express";
import { eq, and, desc } from "drizzle-orm";
import { db, funilAprovacoesTable, funilFlowsTable, funilLeadsTable, leadsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { condDoFunil, juncaoDoNegocio, funilAlcancavel } from "../lib/alcance-funil";
import { iniciarFluxo } from "../lib/funil/flow-engine";

const router: IRouter = Router();

// GET /funil/aprovacoes — pedidos pendentes da conta, mais recentes primeiro.
// A tela "Aprovações pendentes" (dentro do Funil de Vendas) consulta isso.
router.get("/funil/aprovacoes", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const rows = await db
    .select({
      id: funilAprovacoesTable.id,
      funil_lead_id: funilAprovacoesTable.funilLeadId,
      flow_id: funilAprovacoesTable.flowId,
      telefone: funilAprovacoesTable.telefone,
      lead_nome: funilAprovacoesTable.leadNome,
      status: funilAprovacoesTable.status,
      created_at: funilAprovacoesTable.createdAt,
      flow_nome: funilFlowsTable.nome,
    })
    .from(funilAprovacoesTable)
    .leftJoin(funilFlowsTable, eq(funilAprovacoesTable.flowId, funilFlowsTable.id))
    // A conversa do pedido segue o alcance do funil: o vendedor vê os pedidos
    // dos leads dele; a gestão, todos (lib/alcance-funil.ts).
    .innerJoin(funilLeadsTable, eq(funilAprovacoesTable.funilLeadId, funilLeadsTable.id))
    .innerJoin(leadsTable, juncaoDoNegocio())
    .where(and(eq(funilAprovacoesTable.ownerId, oid), eq(funilAprovacoesTable.status, "pendente"), condDoFunil(req)))
    .orderBy(desc(funilAprovacoesTable.createdAt));
  res.json(rows);
});

// POST /funil/aprovacoes/:id/aprovar — inicia (ou reinicia) o fluxo de
// verdade pro lead do pedido, e marca o pedido como decidido.
router.post("/funil/aprovacoes/:id/aprovar", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido." }); return; }

  const [pedido] = await db.select().from(funilAprovacoesTable).where(and(eq(funilAprovacoesTable.id, id), eq(funilAprovacoesTable.ownerId, oid)));
  if (!pedido || !(await funilAlcancavel(req, pedido.funilLeadId))) { res.status(404).json({ error: "Pedido não encontrado." }); return; }
  if (pedido.status !== "pendente") { res.status(400).json({ error: "Esse pedido já foi decidido." }); return; }

  try {
    await iniciarFluxo(oid, pedido.funilLeadId, pedido.flowId);
  } catch (err) {
    req.log.error({ err }, "Falha ao iniciar fluxo aprovado");
    res.status(400).json({ error: err instanceof Error ? err.message : "Falha ao iniciar o fluxo." });
    return;
  }

  await db.update(funilAprovacoesTable).set({ status: "aprovado", decidedAt: new Date() }).where(eq(funilAprovacoesTable.id, id));
  res.json({ success: true });
});

// POST /funil/aprovacoes/:id/recusar — só marca como recusado, não inicia
// nada. Uma mensagem futura desse mesmo lead pode gerar um novo pedido.
router.post("/funil/aprovacoes/:id/recusar", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido." }); return; }
  const [alvo] = await db.select({ funilLeadId: funilAprovacoesTable.funilLeadId }).from(funilAprovacoesTable)
    .where(and(eq(funilAprovacoesTable.id, id), eq(funilAprovacoesTable.ownerId, oid)));
  if (!alvo || !(await funilAlcancavel(req, alvo.funilLeadId))) { res.status(404).json({ error: "Pedido não encontrado ou já decidido." }); return; }

  const [row] = await db
    .update(funilAprovacoesTable)
    .set({ status: "recusado", decidedAt: new Date() })
    .where(and(eq(funilAprovacoesTable.id, id), eq(funilAprovacoesTable.ownerId, oid), eq(funilAprovacoesTable.status, "pendente")))
    .returning();
  if (!row) { res.status(404).json({ error: "Pedido não encontrado ou já decidido." }); return; }
  res.json({ success: true });
});

export default router;
