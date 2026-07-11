import { Router, type IRouter } from "express";
import { eq, and, desc } from "drizzle-orm";
import { db, leadsTable, boardListsTable, auditLogsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";

const router: IRouter = Router();

// Serializa um lead para o frontend com os aliases esperados (snake_case).
function toJSON(l: typeof leadsTable.$inferSelect) {
  return {
    ...l,
    valor: parseFloat(l.valor),
    data_criacao: l.dataCriacao,
    updated_at: l.updatedAt,
    seller_id: l.sellerId,
    contact_id: l.contactId,
    list_id: l.listId,
    position: l.position,
  };
}

// Confirma que a lista pertence ao portal e retorna o estágio legado coerente
// com o conceito de "ganho" da lista (para as métricas antigas continuarem OK).
// Retorna { ok:false } quando o list_id é de outro portal / inexistente.
async function resolveList(oid: number, listId: number): Promise<{ ok: boolean; estagio?: "ganho" | "prospeccao" }> {
  const [list] = await db
    .select()
    .from(boardListsTable)
    .where(and(eq(boardListsTable.id, listId), eq(boardListsTable.ownerId, oid)));
  if (!list) return { ok: false };
  return { ok: true, estagio: list.isWon ? "ganho" : "prospeccao" };
}

router.get("/leads", async (req, res): Promise<void> => {
  const { estagio } = req.query;
  const oid = ownerId(req);

  const conds = [eq(leadsTable.ownerId, oid)];
  if (estagio && typeof estagio === "string") {
    conds.push(eq(leadsTable.estagio, estagio as "prospeccao" | "qualificado" | "negociacao" | "ganho"));
  }

  const leads = await db
    .select()
    .from(leadsTable)
    .where(and(...conds))
    .orderBy(desc(leadsTable.dataCriacao));

  res.json(leads.map(toJSON));
});

router.post("/leads", async (req, res): Promise<void> => {
  const { nome, empresa, email, telefone, valor, score, estagio, segmento, faturamento, decisor, seller_id, contact_id, list_id } = req.body;
  const oid = ownerId(req);

  if (!nome || !empresa) {
    res.status(400).json({ error: "nome e empresa são obrigatórios" });
    return;
  }

  // Quando um list_id é informado, valida a posse e deriva o estágio legado da lista.
  let estagioFinal: "prospeccao" | "qualificado" | "negociacao" | "ganho" = estagio ?? "prospeccao";
  if (list_id != null) {
    const r = await resolveList(oid, Number(list_id));
    if (!r.ok) {
      res.status(404).json({ error: "Lista não encontrada" });
      return;
    }
    estagioFinal = r.estagio!;
  }

  const [lead] = await db.insert(leadsTable).values({
    ownerId: oid,
    nome,
    empresa,
    email: email || null,
    telefone: telefone || null,
    valor: String(valor ?? 0),
    score: score ?? 70,
    estagio: estagioFinal,
    listId: list_id ?? null,
    segmento: segmento || null,
    faturamento: faturamento || null,
    decisor: decisor || null,
    sellerId: seller_id || null,
    contactId: contact_id || null,
  }).returning();

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Sistema",
    evento: "LEAD_CRIADO",
    detalhes: `Lead criado: ${empresa} (${nome}) - Estágio: ${lead.estagio}`,
  });

  res.status(201).json(toJSON(lead));
});

// POST /leads/move — move um card entre listas e reordena (Kanban Trello).
router.post("/leads/move", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = parseInt(String(req.body?.id), 10);
  const listId = parseInt(String(req.body?.list_id), 10);
  if (isNaN(id) || isNaN(listId)) {
    res.status(400).json({ error: "id e list_id são obrigatórios" });
    return;
  }

  // Confirma que a lista de destino pertence ao portal.
  const [list] = await db
    .select()
    .from(boardListsTable)
    .where(and(eq(boardListsTable.id, listId), eq(boardListsTable.ownerId, oid)));
  if (!list) {
    res.status(404).json({ error: "Lista não encontrada" });
    return;
  }

  // Mantém o estágio legado coerente com o conceito de "ganho" da lista, para as
  // métricas antigas continuarem funcionando.
  const [lead] = await db
    .update(leadsTable)
    .set({ listId, estagio: list.isWon ? "ganho" : "prospeccao" })
    .where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, oid)))
    .returning();
  if (!lead) {
    res.status(404).json({ error: "Lead não encontrado" });
    return;
  }

  // Reordena os cards da lista de destino conforme a ordem enviada.
  const orderedIds = Array.isArray(req.body?.ordered_ids)
    ? req.body.ordered_ids.map((n: unknown) => parseInt(String(n), 10)).filter((n: number) => !isNaN(n))
    : [];
  for (let i = 0; i < orderedIds.length; i++) {
    await db
      .update(leadsTable)
      .set({ position: i, listId })
      .where(and(eq(leadsTable.id, orderedIds[i]), eq(leadsTable.ownerId, oid)));
  }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: req.user?.name ?? "Sistema",
    evento: "LEAD_MOVIDO",
    detalhes: `Lead ${lead.empresa} (ID ${id}) movido para a lista: ${list.title}`,
  });

  res.json(toJSON(lead));
});

// DELETE /leads/all — reset completo (alias usado pelo frontend)
router.delete("/leads/all", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  await db.delete(leadsTable).where(eq(leadsTable.ownerId, oid));

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Admin",
    evento: "FUNIL_RESETADO",
    detalhes: "Todos os leads foram removidos do CRM (reset completo)",
  });

  res.json({ success: true, message: "Funil resetado com sucesso" });
});

// POST /leads/sync — importação em massa de leads mock
router.post("/leads/sync", async (req, res): Promise<void> => {
  const { mockLeads } = req.body;
  const oid = ownerId(req);

  if (!Array.isArray(mockLeads) || mockLeads.length === 0) {
    res.status(400).json({ error: "mockLeads deve ser um array não vazio" });
    return;
  }

  let imported = 0;
  for (const ml of mockLeads) {
    if (!ml.nome && !ml.empresa) continue;
    await db.insert(leadsTable).values({
      ownerId: oid,
      nome: ml.nome || ml.name || "Decisor",
      empresa: ml.empresa || ml.company || "Empresa",
      email: ml.email || null,
      telefone: ml.telefone || ml.phone || null,
      valor: String(ml.valor ?? ml.value ?? 0),
      score: ml.score ?? 70,
      estagio: ml.estagio ?? "prospeccao",
      segmento: ml.segmento || null,
      faturamento: ml.faturamento || null,
      decisor: ml.decisor || null,
      sellerId: ml.seller_id || null,
    });
    imported++;
  }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Sistema",
    evento: "LEADS_SINCRONIZADOS",
    detalhes: `${imported} leads importados via sync`,
  });

  res.json({ success: true, imported, message: `${imported} leads sincronizados com sucesso` });
});

router.get("/leads/:id", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(raw, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: "ID inválido" });
    return;
  }

  const [lead] = await db.select().from(leadsTable).where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, ownerId(req))));

  if (!lead) {
    res.status(404).json({ error: "Lead não encontrado" });
    return;
  }

  res.json(toJSON(lead));
});

router.put("/leads/:id", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(raw, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: "ID inválido" });
    return;
  }

  const { nome, empresa, email, telefone, valor, score, estagio, segmento, faturamento, decisor, seller_id, contact_id, list_id, position } = req.body;
  const oid = ownerId(req);

  const updateData: Record<string, unknown> = {};
  if (nome !== undefined) updateData.nome = nome;
  if (empresa !== undefined) updateData.empresa = empresa;
  if (email !== undefined) updateData.email = email;
  if (telefone !== undefined) updateData.telefone = telefone;
  if (valor !== undefined) updateData.valor = String(valor);
  if (score !== undefined) updateData.score = score;
  if (estagio !== undefined) updateData.estagio = estagio;
  // Mudança de lista: valida a posse e mantém o estágio legado coerente com a lista.
  if (list_id !== undefined) {
    if (list_id != null) {
      const r = await resolveList(oid, Number(list_id));
      if (!r.ok) {
        res.status(404).json({ error: "Lista não encontrada" });
        return;
      }
      updateData.estagio = r.estagio!;
    }
    updateData.listId = list_id;
  }
  if (position !== undefined) updateData.position = position;
  if (segmento !== undefined) updateData.segmento = segmento;
  if (faturamento !== undefined) updateData.faturamento = faturamento;
  if (decisor !== undefined) updateData.decisor = decisor;
  if (seller_id !== undefined) updateData.sellerId = seller_id;
  if (contact_id !== undefined) updateData.contactId = contact_id;
  const [lead] = await db.update(leadsTable).set(updateData).where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, oid))).returning();

  if (!lead) {
    res.status(404).json({ error: "Lead não encontrado" });
    return;
  }

  if (estagio) {
    await db.insert(auditLogsTable).values({
      ownerId: oid,
      operador: "Sistema",
      evento: "LEAD_ATUALIZADO",
      detalhes: `Lead ID ${id} movido para estágio: ${estagio}`,
    });
  }

  res.json(toJSON(lead));
});

router.delete("/leads/:id", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(raw, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: "ID inválido" });
    return;
  }

  const oid = ownerId(req);
  const [lead] = await db.delete(leadsTable).where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, oid))).returning();

  if (!lead) {
    res.status(404).json({ error: "Lead não encontrado" });
    return;
  }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Sistema",
    evento: "LEAD_DELETADO",
    detalhes: `Lead ${lead.empresa} (ID: ${id}) removido do CRM`,
  });

  res.sendStatus(204);
});

// DELETE /leads — reset completo
router.delete("/leads", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  await db.delete(leadsTable).where(eq(leadsTable.ownerId, oid));

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Admin",
    evento: "FUNIL_RESETADO",
    detalhes: "Todos os leads foram removidos do CRM (reset completo)",
  });

  res.json({ success: true, message: "Funil resetado com sucesso" });
});

export default router;
