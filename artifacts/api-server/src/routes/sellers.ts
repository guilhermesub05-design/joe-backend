import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, sellersTable, auditLogsTable } from "@workspace/db";

const router: IRouter = Router();

router.get("/sellers", async (_req, res): Promise<void> => {
  const sellers = await db.select().from(sellersTable).orderBy(sellersTable.createdAt);

  res.json(sellers.map((s) => ({
    ...s,
    revenue: parseFloat(s.revenue),
    target: parseFloat(s.target),
    commission_rate: parseFloat(s.commissionRate),
    disc_profile: s.discProfile,
    created_at: s.createdAt,
  })));
});

router.post("/sellers", async (req, res): Promise<void> => {
  const { name, role, email, status, target, commission_rate, disc_profile, avatar } = req.body;

  if (!name || !role) {
    res.status(400).json({ error: "name e role são obrigatórios" });
    return;
  }

  const [seller] = await db.insert(sellersTable).values({
    name,
    role,
    email: email || null,
    status: status ?? "offline",
    target: String(target ?? 15000),
    commissionRate: String(commission_rate ?? 5),
    discProfile: disc_profile || null,
    avatar: avatar || null,
  }).returning();

  await db.insert(auditLogsTable).values({
    operador: "Admin",
    evento: "VENDEDOR_ADICIONADO",
    detalhes: `Vendedor integrado: ${name} (${role})`,
  });

  res.status(201).json({
    ...seller,
    revenue: parseFloat(seller.revenue),
    target: parseFloat(seller.target),
    commission_rate: parseFloat(seller.commissionRate),
    disc_profile: seller.discProfile,
    created_at: seller.createdAt,
  });
});

router.get("/sellers/:id", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(raw, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: "ID inválido" });
    return;
  }

  const [seller] = await db.select().from(sellersTable).where(eq(sellersTable.id, id));

  if (!seller) {
    res.status(404).json({ error: "Vendedor não encontrado" });
    return;
  }

  res.json({
    ...seller,
    revenue: parseFloat(seller.revenue),
    target: parseFloat(seller.target),
    commission_rate: parseFloat(seller.commissionRate),
    disc_profile: seller.discProfile,
    created_at: seller.createdAt,
  });
});

router.put("/sellers/:id", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(raw, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: "ID inválido" });
    return;
  }

  const { name, role, email, status, revenue, target, commission_rate, disc_profile, avatar } = req.body;

  const updateData: Record<string, unknown> = {};
  if (name !== undefined) updateData.name = name;
  if (role !== undefined) updateData.role = role;
  if (email !== undefined) updateData.email = email;
  if (status !== undefined) updateData.status = status;
  if (revenue !== undefined) updateData.revenue = String(revenue);
  if (target !== undefined) updateData.target = String(target);
  if (commission_rate !== undefined) updateData.commissionRate = String(commission_rate);
  if (disc_profile !== undefined) updateData.discProfile = disc_profile;
  if (avatar !== undefined) updateData.avatar = avatar;

  const [seller] = await db.update(sellersTable).set(updateData).where(eq(sellersTable.id, id)).returning();

  if (!seller) {
    res.status(404).json({ error: "Vendedor não encontrado" });
    return;
  }

  res.json({
    ...seller,
    revenue: parseFloat(seller.revenue),
    target: parseFloat(seller.target),
    commission_rate: parseFloat(seller.commissionRate),
    disc_profile: seller.discProfile,
    created_at: seller.createdAt,
  });
});

router.delete("/sellers/:id", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(raw, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: "ID inválido" });
    return;
  }

  const [seller] = await db.delete(sellersTable).where(eq(sellersTable.id, id)).returning();

  if (!seller) {
    res.status(404).json({ error: "Vendedor não encontrado" });
    return;
  }

  await db.insert(auditLogsTable).values({
    operador: "Admin",
    evento: "VENDEDOR_REMOVIDO",
    detalhes: `Vendedor removido: ${seller.name} (ID: ${id})`,
  });

  res.sendStatus(204);
});

router.post("/sellers/:id/venda", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(raw, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: "ID inválido" });
    return;
  }

  const { valor } = req.body;

  if (!valor || isNaN(parseFloat(valor))) {
    res.status(400).json({ error: "valor é obrigatório e deve ser numérico" });
    return;
  }

  const [current] = await db.select().from(sellersTable).where(eq(sellersTable.id, id));

  if (!current) {
    res.status(404).json({ error: "Vendedor não encontrado" });
    return;
  }

  const newRevenue = parseFloat(current.revenue) + parseFloat(valor);

  const [seller] = await db.update(sellersTable)
    .set({ revenue: String(newRevenue) })
    .where(eq(sellersTable.id, id))
    .returning();

  await db.insert(auditLogsTable).values({
    operador: "Sistema",
    evento: "VENDA_COMPUTADA",
    detalhes: `Venda de R$ ${parseFloat(valor).toFixed(2)} computada para ${seller.name}. Receita total: R$ ${newRevenue.toFixed(2)}`,
  });

  res.json({
    ...seller,
    revenue: parseFloat(seller.revenue),
    target: parseFloat(seller.target),
    commission_rate: parseFloat(seller.commissionRate),
    disc_profile: seller.discProfile,
    created_at: seller.createdAt,
  });
});

export default router;
