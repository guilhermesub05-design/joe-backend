// CRUD dos fluxos do Construtor Visual + endpoint pra iniciar um lead num
// fluxo. O canvas (React Flow) ainda não existe — por enquanto o `definicao`
// (nodes/edges) chega direto como JSON no corpo do PUT.
import { Router, type IRouter } from "express";
import { eq, and, desc, notInArray, lt } from "drizzle-orm";
import { db, funilFlowsTable, funilFlowVersoesTable, funilLeadStateTable, funilLeadsTable, type FunilFlow } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { iniciarFluxo, garantirFunilLead } from "../lib/funil/flow-engine";
import type { FlowDefinition } from "../lib/funil/flow-types";
import { ehGestao } from "../lib/permissoes";
import { leadsTable } from "@workspace/db";
import { alcance, condDoAlcance } from "../lib/alcance";
import { funilAlcancavel } from "../lib/alcance-funil";

const router: IRouter = Router();

function canManage(req: import("express").Request): boolean {
  return ehGestao(req.user?.role);
}

function toJSON(f: FunilFlow) {
  return {
    id: f.id,
    nome: f.nome,
    ativo: f.ativo,
    versao: f.versao,
    definicao: f.definicao,
    created_at: f.createdAt,
    updated_at: f.updatedAt,
  };
}

// Fluxo novo começa só com o nó de início — o canvas (quando existir) parte
// daqui; por ora dá pra montar o resto direto num PUT com o JSON completo.
const FLUXO_VAZIO: FlowDefinition = {
  nodes: [{ id: "trigger-1", type: "trigger", position: { x: 0, y: 0 }, data: {} }],
  edges: [],
};

router.get("/funil/flows", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const rows = await db.select().from(funilFlowsTable).where(eq(funilFlowsTable.ownerId, oid)).orderBy(desc(funilFlowsTable.updatedAt));
  res.json(rows.map(toJSON));
});

router.get("/funil/flows/:id", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const [row] = await db.select().from(funilFlowsTable).where(and(eq(funilFlowsTable.id, id), eq(funilFlowsTable.ownerId, oid)));
  if (!row) { res.status(404).json({ error: "Fluxo não encontrado" }); return; }
  res.json(toJSON(row));
});

router.post("/funil/flows", async (req, res): Promise<void> => {
  if (!canManage(req)) { res.status(403).json({ error: "Apenas administradores e gestores podem criar fluxos." }); return; }
  const oid = ownerId(req);
  const nome = String(req.body?.nome ?? "").trim();
  if (!nome) { res.status(400).json({ error: "Nome é obrigatório." }); return; }
  const [row] = await db.insert(funilFlowsTable).values({ ownerId: oid, nome, definicao: FLUXO_VAZIO, ativo: true, versao: 1 }).returning();
  res.status(201).json(toJSON(row));
});

// PUT /funil/flows/:id — body: { nome?, ativo?, nodes, edges }. Salva a
// versão anterior em funil_flow_versoes antes de sobrescrever (permite
// reverter uma publicação ruim mais tarde).
router.put("/funil/flows/:id", async (req, res): Promise<void> => {
  if (!canManage(req)) { res.status(403).json({ error: "Apenas administradores e gestores podem editar fluxos." }); return; }
  const oid = ownerId(req);
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }

  const [atual] = await db.select().from(funilFlowsTable).where(and(eq(funilFlowsTable.id, id), eq(funilFlowsTable.ownerId, oid)));
  if (!atual) { res.status(404).json({ error: "Fluxo não encontrado" }); return; }

  const definicaoAtual = atual.definicao as FlowDefinition;
  const nodes = Array.isArray(req.body?.nodes) ? req.body.nodes : definicaoAtual.nodes;
  const edges = Array.isArray(req.body?.edges) ? req.body.edges : definicaoAtual.edges;
  const novaDefinicao: FlowDefinition = { nodes, edges };
  const nome = typeof req.body?.nome === "string" && req.body.nome.trim() ? req.body.nome.trim() : atual.nome;
  const ativo = typeof req.body?.ativo === "boolean" ? req.body.ativo : atual.ativo;

  await db.insert(funilFlowVersoesTable).values({ flowId: atual.id, versao: atual.versao, definicao: atual.definicao });

  const [row] = await db
    .update(funilFlowsTable)
    .set({ nome, definicao: novaDefinicao, ativo, versao: atual.versao + 1 })
    .where(eq(funilFlowsTable.id, id))
    .returning();
  res.json(toJSON(row));
});

router.delete("/funil/flows/:id", async (req, res): Promise<void> => {
  if (!canManage(req)) { res.status(403).json({ error: "Apenas administradores e gestores podem remover fluxos." }); return; }
  const oid = ownerId(req);
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const [row] = await db.delete(funilFlowsTable).where(and(eq(funilFlowsTable.id, id), eq(funilFlowsTable.ownerId, oid))).returning();
  if (!row) { res.status(404).json({ error: "Fluxo não encontrado" }); return; }
  res.json({ success: true });
});

// POST /funil/flows/:id/iniciar — body: { lead_id } (qualquer lead do
// Kanban) ou, por compatibilidade, { funil_lead_id } — entra (ou reinicia)
// um lead neste fluxo, a partir do nó de início. Quando vem lead_id, garante
// a linha funil_leads na hora (garantirFunilLead) — não precisa ter passado
// pelo motor antigo/"Iniciar funil" antes pra poder testar ou usar aqui.
router.post("/funil/flows/:id/iniciar", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID do fluxo é obrigatório." }); return; }

  // Confere que o fluxo é DESTE portal — as outras cinco rotas deste arquivo
  // já faziam isso; só esta tinha esquecido. O lead era validado lá dentro
  // (iniciarFluxo filtra funil_leads por ownerId), o fluxo não: bastava
  // percorrer os ids apontando para um lead próprio de teste para o motor
  // executar o fluxo de outra empresa e entregar, mensagem a mensagem, o
  // script comercial inteiro dela — abordagem, perguntas de qualificação,
  // prompts de IA.
  //
  // 404 e não 403, de propósito: "não existe" não conta ao curioso que o id
  // existe e é de outra pessoa.
  const [flow] = await db
    .select({ id: funilFlowsTable.id })
    .from(funilFlowsTable)
    .where(and(eq(funilFlowsTable.id, id), eq(funilFlowsTable.ownerId, oid)));
  if (!flow) { res.status(404).json({ error: "Fluxo não encontrado." }); return; }

  let funilLeadId: number;
  const leadId = parseInt(String(req.body?.lead_id), 10);
  if (!isNaN(leadId)) {
    // O lead tem de ser desta empresa e, para o vendedor, dele. Antes, o id de
    // um lead de outro cliente entrava no funil de quem pediu, com nome e
    // telefone (auditoria de outubro/2026).
    const [lead] = await db.select({ id: leadsTable.id }).from(leadsTable)
      .where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, oid), condDoAlcance(alcance(req), leadsTable.sellerId)));
    if (!lead) { res.status(404).json({ error: "Lead não encontrado." }); return; }
    try {
      funilLeadId = await garantirFunilLead(oid, leadId);
    } catch (err) {
      req.log.error({ err }, "Falha ao garantir funil_lead pro lead");
      res.status(400).json({ error: "Não foi possível preparar esse lead pro funil." });
      return;
    }
  } else {
    funilLeadId = parseInt(String(req.body?.funil_lead_id), 10);
    if (isNaN(funilLeadId)) { res.status(400).json({ error: "lead_id (ou funil_lead_id) é obrigatório." }); return; }
    if (!(await funilAlcancavel(req, funilLeadId))) { res.status(404).json({ error: "Lead do funil não encontrado." }); return; }
  }

  try {
    const estado = await iniciarFluxo(oid, funilLeadId, id);
    res.status(201).json({ success: true, estado: { current_node_id: estado.currentNodeId, status: estado.status } });
  } catch (err) {
    req.log.error({ err }, "Falha ao iniciar fluxo pro lead");
    res.status(400).json({ error: err instanceof Error ? err.message : "Não foi possível iniciar o fluxo." });
  }
});

// GET /funil/flows/:id/analytics — números pro "Painel de Controle": quantos
// leads entraram, quantos chegaram em cada nó (drop-off, calculado a partir
// do histórico gravado em contexto._historicoNodes a cada nó executado — ver
// registrarEntradaNode em flow-engine.ts) e a distribuição por canal de
// origem (funil_leads.origem — preenchido pelo nó "Perguntar Origem", quando
// o lead responde). O front (que já tem os nodes/edges do fluxo carregados)
// cuida de ordenar os nós e escolher os rótulos.
router.get("/funil/flows/:id/analytics", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID do fluxo é obrigatório." }); return; }

  const [flow] = await db.select({ id: funilFlowsTable.id }).from(funilFlowsTable).where(and(eq(funilFlowsTable.id, id), eq(funilFlowsTable.ownerId, oid)));
  if (!flow) { res.status(404).json({ error: "Fluxo não encontrado." }); return; }

  const estados = await db
    .select({ status: funilLeadStateTable.status, contexto: funilLeadStateTable.contexto, origem: funilLeadsTable.origem })
    .from(funilLeadStateTable)
    .innerJoin(funilLeadsTable, eq(funilLeadStateTable.funilLeadId, funilLeadsTable.id))
    .where(eq(funilLeadStateTable.flowId, id));

  const porNode: Record<string, number> = {};
  const porOrigem: Record<string, number> = {};
  let concluidos = 0;
  let erros = 0;
  let emAndamento = 0;

  for (const estado of estados) {
    if (estado.status === "concluido") concluidos++;
    else if (estado.status === "erro") erros++;
    else emAndamento++;

    const historico = Array.isArray((estado.contexto as { _historicoNodes?: unknown })?._historicoNodes)
      ? ((estado.contexto as { _historicoNodes: { nodeId: string }[] })._historicoNodes)
      : [];
    const nodesVistos = new Set(historico.map((h) => h.nodeId));
    for (const nodeId of nodesVistos) porNode[nodeId] = (porNode[nodeId] ?? 0) + 1;

    const chaveOrigem = estado.origem && estado.origem.trim() ? estado.origem.trim() : "Não informado";
    porOrigem[chaveOrigem] = (porOrigem[chaveOrigem] ?? 0) + 1;
  }

  res.json({
    total_iniciados: estados.length,
    concluidos,
    erros,
    em_andamento: emAndamento,
    por_node: porNode,
    por_origem: porOrigem,
  });
});

// POST /funil/flows/:id/limpar-travados — encerra (marca como "concluido")
// conversas que ficaram penduradas "em andamento" há muito tempo sem
// ninguém mexer (leftover de bugs antigos, ou lead que simplesmente nunca
// mais respondeu). Só mexe em quem está realmente parado há muito tempo
// (`horasInatividade`, padrão 48h) — nunca em algo em processamento agora
// nem em quem já está concluído/com erro. Não apaga nada, só marca como
// concluído (dá pra reiniciar manualmente pelo Kanban se precisar).
router.post("/funil/flows/:id/limpar-travados", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  if (!canManage(req)) { res.status(403).json({ error: "Sem permissão pra fazer isso." }); return; }
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID do fluxo é obrigatório." }); return; }

  const [flow] = await db.select({ id: funilFlowsTable.id }).from(funilFlowsTable).where(and(eq(funilFlowsTable.id, id), eq(funilFlowsTable.ownerId, oid)));
  if (!flow) { res.status(404).json({ error: "Fluxo não encontrado." }); return; }

  const horasBrutas = Number(req.body?.horasInatividade);
  const horasInatividade = Number.isFinite(horasBrutas) && horasBrutas > 0 ? horasBrutas : 48;
  const corte = new Date(Date.now() - horasInatividade * 60 * 60 * 1000);

  const atualizados = await db
    .update(funilLeadStateTable)
    .set({ status: "concluido", waitingUntil: null })
    .where(
      and(
        eq(funilLeadStateTable.flowId, id),
        eq(funilLeadStateTable.ownerId, oid),
        notInArray(funilLeadStateTable.status, ["concluido", "erro", "processando"]),
        lt(funilLeadStateTable.updatedAt, corte),
      ),
    )
    .returning({ id: funilLeadStateTable.id });

  res.json({ atualizados: atualizados.length, corte_usado: corte.toISOString() });
});

export default router;
