import { Router, type IRouter } from "express";
import { eq, and, desc } from "drizzle-orm";
import { db, leadsTable, auditLogsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";

const router: IRouter = Router();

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

  res.json(leads.map((l) => ({
    ...l,
    valor: parseFloat(l.valor),
    data_criacao: l.dataCriacao,
    updated_at: l.updatedAt,
    seller_id: l.sellerId,
    contact_id: l.contactId,
  })));
});

router.post("/leads", async (req, res): Promise<void> => {
  const { nome, empresa, email, telefone, valor, score, estagio, segmento, faturamento, decisor, seller_id, contact_id } = req.body;
  const oid = ownerId(req);

  if (!nome || !empresa) {
    res.status(400).json({ error: "nome e empresa são obrigatórios" });
    return;
  }

  const [lead] = await db.insert(leadsTable).values({
    ownerId: oid,
    nome,
    empresa,
    email: email || null,
    telefone: telefone || null,
    valor: String(valor ?? 0),
    score: score ?? 70,
    estagio: estagio ?? "prospeccao",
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

  res.status(201).json({
    ...lead,
    valor: parseFloat(lead.valor),
    data_criacao: lead.dataCriacao,
    updated_at: lead.updatedAt,
    seller_id: lead.sellerId,
    contact_id: lead.contactId,
  });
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

  res.json({
    ...lead,
    valor: parseFloat(lead.valor),
    data_criacao: lead.dataCriacao,
    updated_at: lead.updatedAt,
    seller_id: lead.sellerId,
    contact_id: lead.contactId,
  });
});

router.put("/leads/:id", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(raw, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: "ID inválido" });
    return;
  }

  const { nome, empresa, email, telefone, valor, score, estagio, segmento, faturamento, decisor, seller_id, contact_id } = req.body;

  const updateData: Record<string, unknown> = {};
  if (nome !== undefined) updateData.nome = nome;
  if (empresa !== undefined) updateData.empresa = empresa;
  if (email !== undefined) updateData.email = email;
  if (telefone !== undefined) updateData.telefone = telefone;
  if (valor !== undefined) updateData.valor = String(valor);
  if (score !== undefined) updateData.score = score;
  if (estagio !== undefined) updateData.estagio = estagio;
  if (segmento !== undefined) updateData.segmento = segmento;
  if (faturamento !== undefined) updateData.faturamento = faturamento;
  if (decisor !== undefined) updateData.decisor = decisor;
  if (seller_id !== undefined) updateData.sellerId = seller_id;
  if (contact_id !== undefined) updateData.contactId = contact_id;

  const oid = ownerId(req);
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

  res.json({
    ...lead,
    valor: parseFloat(lead.valor),
    data_criacao: lead.dataCriacao,
    updated_at: lead.updatedAt,
    seller_id: lead.sellerId,
    contact_id: lead.contactId,
  });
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
