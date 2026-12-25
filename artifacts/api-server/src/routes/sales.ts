import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { eq, and, sql, desc } from "drizzle-orm";
import { db, salesTable, sellersTable, productsTable, auditLogsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { ehGestao } from "../lib/permissoes";

const router: IRouter = Router();

// Só a gestão (gestor, diretor, Master Admin) registra/consulta vendas; vendedor não.
function requireManager(req: Request, res: Response, next: NextFunction): void {
  const role = req.user?.role;
  if (!role) { res.status(401).json({ error: "Não autenticado. Faça login novamente." }); return; }
  if (!ehGestao(role)) {
    res.status(403).json({ error: "Você não tem permissão para esta ação." });
    return;
  }
  next();
}

router.use("/sales", requireManager);

function formatSale(s: typeof salesTable.$inferSelect) {
  return {
    ...s,
    value: parseFloat(s.value),
    commissionRate: parseFloat(s.commissionRate),
    commission_rate: parseFloat(s.commissionRate),
    commissionValue: parseFloat(s.commissionValue),
    commission_value: parseFloat(s.commissionValue),
    createdAt: s.createdAt,
    created_at: s.createdAt,
  };
}

// GET /sales?sellerId= — lista de vendas (histórico), opcionalmente por vendedor
router.get("/sales", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const sellerIdRaw = req.query.sellerId;
  let rows;
  if (sellerIdRaw !== undefined) {
    const sellerId = parseInt(String(sellerIdRaw), 10);
    if (isNaN(sellerId)) { res.status(400).json({ error: "sellerId inválido" }); return; }
    rows = await db.select().from(salesTable).where(and(eq(salesTable.sellerId, sellerId), eq(salesTable.ownerId, oid))).orderBy(desc(salesTable.createdAt));
  } else {
    rows = await db.select().from(salesTable).where(eq(salesTable.ownerId, oid)).orderBy(desc(salesTable.createdAt));
  }
  res.json(rows.map(formatSale));
});

// POST /sales — registrar venda com cálculo automático de comissão pelo produto
router.post("/sales", async (req, res): Promise<void> => {
  const { sellerId, productId, quantity, value } = req.body;
  const oid = ownerId(req);

  const sid = parseInt(String(sellerId), 10);
  if (isNaN(sid)) { res.status(400).json({ error: "sellerId é obrigatório" }); return; }

  const [seller] = await db.select().from(sellersTable).where(and(eq(sellersTable.id, sid), eq(sellersTable.ownerId, oid)));
  if (!seller) { res.status(404).json({ error: "Vendedor não encontrado" }); return; }

  const qty = Math.max(1, parseInt(String(quantity ?? 1), 10) || 1);

  // Produto é opcional; se informado, a comissão vem da % do produto.
  let product: typeof productsTable.$inferSelect | undefined;
  if (productId !== undefined && productId !== null && String(productId) !== "") {
    const pid = parseInt(String(productId), 10);
    if (!isNaN(pid)) {
      [product] = await db.select().from(productsTable).where(and(eq(productsTable.id, pid), eq(productsTable.ownerId, oid)));
      if (!product) { res.status(404).json({ error: "Produto não encontrado" }); return; }
    }
  }

  // Valor da venda: informado explicitamente ou preço do produto * quantidade.
  let saleValue: number;
  if (value !== undefined && value !== null && String(value) !== "" && !isNaN(parseFloat(value))) {
    saleValue = parseFloat(value);
  } else if (product) {
    saleValue = parseFloat(product.price) * qty;
  } else {
    res.status(400).json({ error: "value é obrigatório quando não há produto com preço" });
    return;
  }

  if (isNaN(saleValue) || saleValue < 0) { res.status(400).json({ error: "value inválido" }); return; }

  // Comissão: % do produto (modelo por produto). Sem produto, cai na % base do vendedor.
  const rate = product ? parseFloat(product.commissionRate) : parseFloat(seller.commissionRate);
  const commissionValue = saleValue * rate / 100;

  // Transação: insere a venda, incrementa a receita do vendedor de forma
  // atômica (revenue = revenue + valor, sem race condition) e grava a auditoria.
  const sale = await db.transaction(async (tx) => {
    const [inserted] = await tx.insert(salesTable).values({
      ownerId: oid,
      sellerId: sid,
      sellerName: seller.name,
      productId: product ? product.id : null,
      productName: product ? product.name : null,
      quantity: qty,
      value: String(saleValue),
      commissionRate: String(rate),
      commissionValue: String(commissionValue),
    }).returning();

    await tx.update(sellersTable)
      .set({ revenue: sql`${sellersTable.revenue} + ${saleValue}` })
      .where(and(eq(sellersTable.id, sid), eq(sellersTable.ownerId, oid)));

    await tx.insert(auditLogsTable).values({
      ownerId: oid,
      operador: req.user?.name ?? "Sistema",
      evento: "VENDA_REGISTRADA",
      detalhes: `Venda de R$ ${saleValue.toFixed(2)}${product ? ` (${product.name} x${qty})` : ""} para ${seller.name}. Comissão: R$ ${commissionValue.toFixed(2)} (${rate}%).`,
    });

    return inserted;
  });

  res.status(201).json(formatSale(sale));
});

export default router;
