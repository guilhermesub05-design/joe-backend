import { Router, type IRouter } from "express";
import { eq, and, desc } from "drizzle-orm";
import { db, contactsTable, leadsTable, auditLogsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";

const router: IRouter = Router();

function formatContact(c: typeof contactsTable.$inferSelect) {
  return {
    ...c,
    seller_id: c.sellerId,
    created_at: c.createdAt,
    updated_at: c.updatedAt,
  };
}

// GET /contacts — listar toda a base de clientes
router.get("/contacts", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const contacts = await db.select().from(contactsTable).where(eq(contactsTable.ownerId, oid)).orderBy(desc(contactsTable.createdAt));
  res.json(contacts.map(formatContact));
});

// POST /contacts — cadastrar cliente
router.post("/contacts", async (req, res): Promise<void> => {
  const { empresa, nome, email, telefone, documento, cargo, segmento, endereco, observacoes, seller_id, sellerId } = req.body;
  const oid = ownerId(req);

  if (!empresa || !String(empresa).trim()) {
    res.status(400).json({ error: "empresa é obrigatória" });
    return;
  }

  const [contact] = await db.insert(contactsTable).values({
    ownerId: oid,
    empresa: String(empresa).trim(),
    nome: nome || null,
    email: email || null,
    telefone: telefone || null,
    documento: documento || null,
    cargo: cargo || null,
    segmento: segmento || null,
    endereco: endereco || null,
    observacoes: observacoes || null,
    sellerId: seller_id ?? sellerId ?? null,
  }).returning();

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Admin",
    evento: "CLIENTE_CADASTRADO",
    detalhes: `Cliente cadastrado: ${contact.empresa}${contact.nome ? ` (${contact.nome})` : ""}`,
  });

  res.status(201).json(formatContact(contact));
});

// GET /contacts/:id — buscar cliente + negócios vinculados
router.get("/contacts/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const [contact] = await db.select().from(contactsTable).where(and(eq(contactsTable.id, id), eq(contactsTable.ownerId, oid)));
  if (!contact) { res.status(404).json({ error: "Cliente não encontrado" }); return; }

  const leads = await db.select().from(leadsTable).where(and(eq(leadsTable.contactId, id), eq(leadsTable.ownerId, oid))).orderBy(desc(leadsTable.dataCriacao));

  res.json({
    ...formatContact(contact),
    leads: leads.map((l) => ({
      ...l,
      valor: parseFloat(l.valor),
      data_criacao: l.dataCriacao,
      updated_at: l.updatedAt,
      seller_id: l.sellerId,
      contact_id: l.contactId,
    })),
  });
});

// PUT /contacts/:id — atualizar cliente
router.put("/contacts/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const { empresa, nome, email, telefone, documento, cargo, segmento, endereco, observacoes, seller_id, sellerId } = req.body;

  const updateData: Record<string, unknown> = {};
  if (empresa !== undefined) updateData.empresa = empresa;
  if (nome !== undefined) updateData.nome = nome;
  if (email !== undefined) updateData.email = email;
  if (telefone !== undefined) updateData.telefone = telefone;
  if (documento !== undefined) updateData.documento = documento;
  if (cargo !== undefined) updateData.cargo = cargo;
  if (segmento !== undefined) updateData.segmento = segmento;
  if (endereco !== undefined) updateData.endereco = endereco;
  if (observacoes !== undefined) updateData.observacoes = observacoes;
  if (seller_id !== undefined) updateData.sellerId = seller_id;
  if (sellerId !== undefined) updateData.sellerId = sellerId;

  const [contact] = await db.update(contactsTable).set(updateData).where(and(eq(contactsTable.id, id), eq(contactsTable.ownerId, oid))).returning();
  if (!contact) { res.status(404).json({ error: "Cliente não encontrado" }); return; }

  res.json(formatContact(contact));
});

// DELETE /contacts/:id — remover cliente (desvincula negócios)
router.delete("/contacts/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  await db.update(leadsTable).set({ contactId: null }).where(and(eq(leadsTable.contactId, id), eq(leadsTable.ownerId, oid)));

  const [contact] = await db.delete(contactsTable).where(and(eq(contactsTable.id, id), eq(contactsTable.ownerId, oid))).returning();
  if (!contact) { res.status(404).json({ error: "Cliente não encontrado" }); return; }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Admin",
    evento: "CLIENTE_REMOVIDO",
    detalhes: `Cliente removido: ${contact.empresa} (ID: ${id})`,
  });

  res.sendStatus(204);
});

export default router;
