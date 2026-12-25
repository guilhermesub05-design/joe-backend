import { Router, type IRouter } from "express";
import { eq, and, sql } from "drizzle-orm";
import { db, sellersTable, salesTable, auditLogsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";

const router: IRouter = Router();

function formatSeller(s: typeof sellersTable.$inferSelect, dealsCount = 0) {
  return {
    ...s,
    revenue: parseFloat(s.revenue),
    target: parseFloat(s.target),
    commissionRate: parseFloat(s.commissionRate),
    commission_rate: parseFloat(s.commissionRate),
    discProfile: s.discProfile,
    disc_profile: s.discProfile,
    dealsCount,
    deals_count: dealsCount,
    createdAt: s.createdAt,
    created_at: s.createdAt,
  };
}

router.get("/sellers", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const sellers = await db.select().from(sellersTable).where(eq(sellersTable.ownerId, oid)).orderBy(sellersTable.createdAt);
  // Ranking & Prêmios precisa de quantos negócios cada um fechou de verdade
  // (tabela `sales`, não só a receita acumulada em `sellersTable.revenue`).
  const dealCounts = await db
    .select({ sellerId: salesTable.sellerId, count: sql<number>`count(*)::int` })
    .from(salesTable)
    .where(eq(salesTable.ownerId, oid))
    .groupBy(salesTable.sellerId);
  const countsById = new Map(dealCounts.map((d) => [d.sellerId, d.count]));
  res.json(sellers.map((s) => formatSeller(s, countsById.get(s.id) ?? 0)));
});

router.post("/sellers", async (req, res): Promise<void> => {
  const { name, role, email, status, target, commissionRate, commission_rate, discProfile, disc_profile, avatar } = req.body;
  const oid = ownerId(req);

  if (!name || !role) {
    res.status(400).json({ error: "name e role são obrigatórios" });
    return;
  }

  const [seller] = await db.insert(sellersTable).values({
    ownerId: oid,
    name,
    role,
    email: email || null,
    status: status ?? "offline",
    target: String(target ?? 15000),
    commissionRate: String(commissionRate ?? commission_rate ?? 5),
    discProfile: discProfile ?? disc_profile ?? null,
    avatar: avatar || null,
  }).returning();

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Admin",
    evento: "VENDEDOR_ADICIONADO",
    detalhes: `Vendedor integrado: ${name} (${role})`,
  });

  res.status(201).json(formatSeller(seller));
});

router.get("/sellers/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const [seller] = await db.select().from(sellersTable).where(and(eq(sellersTable.id, id), eq(sellersTable.ownerId, oid)));
  if (!seller) { res.status(404).json({ error: "Vendedor não encontrado" }); return; }

  res.json(formatSeller(seller));
});

router.put("/sellers/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const { name, role, email, status, revenue, target, commissionRate, commission_rate, discProfile, disc_profile, avatar } = req.body;

  const updateData: Record<string, unknown> = {};
  if (name !== undefined) updateData.name = name;
  if (role !== undefined) updateData.role = role;
  if (email !== undefined) updateData.email = email;
  if (status !== undefined) updateData.status = status;
  if (revenue !== undefined) updateData.revenue = String(revenue);
  if (target !== undefined) updateData.target = String(target);
  if (commissionRate !== undefined) updateData.commissionRate = String(commissionRate);
  if (commission_rate !== undefined) updateData.commissionRate = String(commission_rate);
  if (discProfile !== undefined) updateData.discProfile = discProfile;
  if (disc_profile !== undefined) updateData.discProfile = disc_profile;
  if (avatar !== undefined) updateData.avatar = avatar;

  const [seller] = await db.update(sellersTable).set(updateData).where(and(eq(sellersTable.id, id), eq(sellersTable.ownerId, oid))).returning();
  if (!seller) { res.status(404).json({ error: "Vendedor não encontrado" }); return; }

  res.json(formatSeller(seller));
});

// PUT /sellers/:id/status — atualizar só o status (online/busy/offline)
router.put("/sellers/:id/status", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const { status } = req.body;
  if (!status) { res.status(400).json({ error: "status é obrigatório" }); return; }

  const [seller] = await db.update(sellersTable)
    .set({ status })
    .where(and(eq(sellersTable.id, id), eq(sellersTable.ownerId, oid)))
    .returning();

  if (!seller) { res.status(404).json({ error: "Vendedor não encontrado" }); return; }

  res.json(formatSeller(seller));
});

router.delete("/sellers/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const [seller] = await db.delete(sellersTable).where(and(eq(sellersTable.id, id), eq(sellersTable.ownerId, oid))).returning();
  if (!seller) { res.status(404).json({ error: "Vendedor não encontrado" }); return; }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Admin",
    evento: "VENDEDOR_REMOVIDO",
    detalhes: `Vendedor removido: ${seller.name} (ID: ${id})`,
  });

  res.sendStatus(204);
});

// Registra a venda em `salesTable` (com comissão pela % do vendedor) na MESMA
// transação que incrementa `sellersTable.revenue` — antes, este endpoint só
// mexia na receita, deixando "Comissão acumulada" e "Histórico de Vendas"
// (que leem de `salesTable`) sempre zerados mesmo com meta batendo.
async function registrarVendaEIncrementarReceita(oid: number, sellerId: number, valor: number) {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(sellersTable).where(and(eq(sellersTable.id, sellerId), eq(sellersTable.ownerId, oid)));
    if (!current) return null;

    const rate = parseFloat(current.commissionRate);
    const commissionValue = (valor * rate) / 100;

    await tx.insert(salesTable).values({
      ownerId: oid,
      sellerId,
      sellerName: current.name,
      productId: null,
      productName: null,
      quantity: 1,
      value: String(valor),
      commissionRate: String(rate),
      commissionValue: String(commissionValue),
    });

    const [seller] = await tx
      .update(sellersTable)
      .set({ revenue: sql`${sellersTable.revenue} + ${valor}` })
      .where(and(eq(sellersTable.id, sellerId), eq(sellersTable.ownerId, oid)))
      .returning();

    await tx.insert(auditLogsTable).values({
      ownerId: oid,
      operador: "Sistema",
      evento: "VENDA_COMPUTADA",
      detalhes: `Venda de R$ ${valor.toFixed(2)} para ${seller.name}. Comissão: R$ ${commissionValue.toFixed(2)} (${rate}%). Total: R$ ${parseFloat(seller.revenue).toFixed(2)}`,
    });

    return seller;
  });
}

router.post("/sellers/:id/venda", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const { valor } = req.body;
  if (!valor || isNaN(parseFloat(valor))) {
    res.status(400).json({ error: "valor é obrigatório e deve ser numérico" });
    return;
  }

  const seller = await registrarVendaEIncrementarReceita(oid, id, parseFloat(valor));
  if (!seller) { res.status(404).json({ error: "Vendedor não encontrado" }); return; }

  res.json(formatSeller(seller));
});

// POST /vender — registrar venda via {sellerId, value} (chamado pelo frontend)
router.post("/vender", async (req, res): Promise<void> => {
  const { sellerId, value } = req.body;
  const oid = ownerId(req);

  if (!sellerId || !value || isNaN(parseFloat(value))) {
    res.status(400).json({ error: "sellerId e value são obrigatórios" });
    return;
  }

  const id = parseInt(String(sellerId), 10);
  const seller = await registrarVendaEIncrementarReceita(oid, id, parseFloat(value));
  if (!seller) { res.status(404).json({ error: "Vendedor não encontrado" }); return; }

  res.json({ success: true, seller: formatSeller(seller) });
});

// POST /atualizar-equipe — simular sync de presença corporativa
router.post("/atualizar-equipe", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const sellers = await db.select().from(sellersTable).where(eq(sellersTable.ownerId, oid));
  const statuses: Array<"online" | "busy" | "offline"> = ["online", "online", "busy", "offline"];

  for (const s of sellers) {
    const randomStatus = statuses[Math.floor(Math.random() * statuses.length)];
    await db.update(sellersTable).set({ status: randomStatus }).where(and(eq(sellersTable.id, s.id), eq(sellersTable.ownerId, oid)));
  }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Sistema",
    evento: "PRESENCA_SINCRONIZADA",
    detalhes: `Presença da equipe atualizada via rede corporativa`,
  });

  res.json({ success: true, message: "Presença da equipe sincronizada" });
});

export default router;
