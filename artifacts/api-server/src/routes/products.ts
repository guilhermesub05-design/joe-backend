import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { eq, and, desc } from "drizzle-orm";
import { db, productsTable, auditLogsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";

const router: IRouter = Router();

// Só admin e gestor gerenciam produtos/comissões (vendedor não tem acesso).
// Baseado na sessão (req.user vem do requireAuth global), não no header.
function requireManager(req: Request, res: Response, next: NextFunction): void {
  const role = req.user?.role;
  if (!role) { res.status(401).json({ error: "Não autenticado. Faça login novamente." }); return; }
  if (role !== "admin" && role !== "gestor") {
    res.status(403).json({ error: "Você não tem permissão para esta ação." });
    return;
  }
  next();
}

router.use("/products", requireManager);

function formatProduct(p: typeof productsTable.$inferSelect) {
  return {
    ...p,
    price: parseFloat(p.price),
    commissionRate: parseFloat(p.commissionRate),
    commission_rate: parseFloat(p.commissionRate),
    createdAt: p.createdAt,
    created_at: p.createdAt,
  };
}

router.get("/products", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const products = await db.select().from(productsTable).where(eq(productsTable.ownerId, oid)).orderBy(desc(productsTable.createdAt));
  res.json(products.map(formatProduct));
});

router.post("/products", async (req, res): Promise<void> => {
  const { name, category, price, commissionRate, commission_rate, active } = req.body;
  const oid = ownerId(req);

  if (!name || String(name).trim() === "") {
    res.status(400).json({ error: "name é obrigatório" });
    return;
  }

  const [product] = await db.insert(productsTable).values({
    ownerId: oid,
    name: String(name).trim(),
    category: category || null,
    price: String(price ?? 0),
    commissionRate: String(commissionRate ?? commission_rate ?? 0),
    active: active === undefined ? true : Boolean(active),
  }).returning();

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: req.user?.name ?? "Admin",
    evento: "PRODUTO_ADICIONADO",
    detalhes: `Produto cadastrado: ${product.name} (comissão ${parseFloat(product.commissionRate)}%)`,
  });

  res.status(201).json(formatProduct(product));
});

router.get("/products/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const [product] = await db.select().from(productsTable).where(and(eq(productsTable.id, id), eq(productsTable.ownerId, oid)));
  if (!product) { res.status(404).json({ error: "Produto não encontrado" }); return; }

  res.json(formatProduct(product));
});

router.put("/products/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const { name, category, price, commissionRate, commission_rate, active } = req.body;

  const updateData: Record<string, unknown> = {};
  if (name !== undefined) updateData.name = String(name).trim();
  if (category !== undefined) updateData.category = category || null;
  if (price !== undefined) updateData.price = String(price);
  if (commissionRate !== undefined) updateData.commissionRate = String(commissionRate);
  if (commission_rate !== undefined) updateData.commissionRate = String(commission_rate);
  if (active !== undefined) updateData.active = Boolean(active);

  const [product] = await db.update(productsTable).set(updateData).where(and(eq(productsTable.id, id), eq(productsTable.ownerId, oid))).returning();
  if (!product) { res.status(404).json({ error: "Produto não encontrado" }); return; }

  res.json(formatProduct(product));
});

router.delete("/products/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const oid = ownerId(req);

  const [product] = await db.delete(productsTable).where(and(eq(productsTable.id, id), eq(productsTable.ownerId, oid))).returning();
  if (!product) { res.status(404).json({ error: "Produto não encontrado" }); return; }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: req.user?.name ?? "Admin",
    evento: "PRODUTO_REMOVIDO",
    detalhes: `Produto removido: ${product.name} (ID: ${id})`,
  });

  res.sendStatus(204);
});

export default router;
