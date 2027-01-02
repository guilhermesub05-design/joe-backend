// Estoque e código de barras (melhorias-153), dentro de Produtos:
//   GET  /products/estoque/codigo/:codigo       o produto do código (ou "novo": abre o cadastro por bipagem)
//   POST /products/estoque/cadastro             cadastra pela bipagem (código, SKU, nome, categoria, unidade, custo, preço, estoque inicial, mínimo, praça)
//   PUT  /products/estoque/:id/config            código, SKU, controlar estoque, mínimo, negativo, unidade, praça
//   POST /products/estoque/movimentos            entrada, baixa (motivo) ou ajuste — por id ou código; "3*" já vem como quantidade
//   POST /products/estoque/movimentos/:id/estornar
//   GET  /products/estoque/:id/kardex            os movimentos do produto
//   GET  /products/estoque/alertas               abaixo do mínimo
import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { ehGestao } from "../lib/permissoes";
import { alertasDeEstoque, estornar, kardex, movimentar, produtoPorCodigo, type Quem } from "../lib/estoque";
import { MOTIVOS_DE_BAIXA, UNIDADES, digitoConfere, limparCodigo, quantidadeValida, tipoDaBaixa, type MotivoDeBaixa } from "../lib/estoque-regras";

const router: IRouter = Router();
const quemDe = (req: Parameters<Parameters<IRouter["get"]>[1]>[0]): Quem => ({ uid: req.user?.userId ?? null, nome: req.user?.name ?? "Usuário", gestao: ehGestao(req.user?.role as never) });
/** Reais: número ou texto ("12,50", "1.234,56", "R$ 9,90"). Vazio = nulo; inválido = NaN. */
const dinheiroJs = (v: unknown): number | null => {
  if (v === undefined || v === null || v === "") return null;
  let n: number;
  if (typeof v === "number") n = v;
  else { const t = String(v).replace(/[^\d,.-]/g, ""); n = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t); }
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : NaN;
};
const qtdOuZero = (v: unknown) => (v === undefined || v === null || v === "" ? 0 : quantidadeValida(v));

router.get("/products/estoque/alertas", async (req, res): Promise<void> => {
  res.json({ alertas: await alertasDeEstoque(ownerId(req)) });
});

router.get("/products/estoque/codigo/:codigo", async (req, res): Promise<void> => {
  const c = limparCodigo(req.params.codigo);
  if (!c) { res.status(400).json({ error: "Código inválido." }); return; }
  const p = await produtoPorCodigo(ownerId(req), c);
  if (p) { res.json({ produto: p }); return; }
  res.json({ novo: true, codigo: c, digitoConfere: digitoConfere(c) });
});

router.post("/products/estoque/cadastro", async (req, res): Promise<void> => {
  const oid = ownerId(req), b = (req.body ?? {}) as Record<string, unknown>;
  const nome = String(b.nome ?? "").trim().slice(0, 160);
  if (!nome) { res.status(400).json({ error: "Dê um nome ao produto." }); return; }
  const codigo = b.codigo ? limparCodigo(b.codigo) : null;
  if (b.codigo && !codigo) { res.status(400).json({ error: "Código de barras inválido." }); return; }
  if (codigo && digitoConfere(codigo) === false) { res.status(400).json({ error: "O dígito verificador desse código não confere. Bipe de novo." }); return; }
  const unidade = String(b.unidade ?? "UN").toUpperCase();
  if (!(UNIDADES as readonly string[]).includes(unidade)) { res.status(400).json({ error: "Unidade: UN, KG, L ou CX." }); return; }
  const custo = dinheiroJs(b.custo), preco = dinheiroJs(b.preco);
  if (Number.isNaN(custo) || Number.isNaN(preco)) { res.status(400).json({ error: "Custo e preço em reais (ex.: 12,50)." }); return; }
  const inicial = qtdOuZero(b.estoqueInicial), minimo = b.estoqueMinimo === undefined || b.estoqueMinimo === "" ? null : qtdOuZero(b.estoqueMinimo);
  if (inicial === null || (b.estoqueMinimo !== undefined && b.estoqueMinimo !== "" && minimo === null)) { res.status(400).json({ error: "Estoque inicial e mínimo são números positivos." }); return; }
  const controla = b.controlaEstoque !== false;
  let id: number;
  try {
    const r = await pool.query(`INSERT INTO products (owner_id, name, category, price, custo_aquisicao, codigo_barras, sku, controla_estoque, estoque, estoque_minimo, permite_negativo, unidade_estoque, praca)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, $10, $11, $12) RETURNING id`,
      [oid, nome, String(b.categoria ?? "").trim().slice(0, 80) || null, (preco ?? 0).toFixed(2), custo === null ? null : custo.toFixed(2), codigo, String(b.sku ?? "").trim().slice(0, 60) || null,
        controla, minimo, b.permiteNegativo === true, unidade, String(b.praca ?? "").trim().slice(0, 60) || null]);
    id = r.rows[0].id;
  } catch (err) {
    if (String((err as { code?: string }).code) === "23505") { res.status(409).json({ error: "Esse código de barras já está em outro produto." }); return; }
    throw err;
  }
  let mov = null;
  if (controla && inicial && inicial > 0) {
    const m = await movimentar(oid, { productId: id, tipo: "ENTRADA", quantidade: inicial, custoUnit: custo, motivo: "Estoque inicial" }, quemDe(req));
    if (m.ok) mov = m.movimento;
  }
  res.status(201).json({ ok: true, produto: await produtoPorCodigo(oid, codigo ?? String(b.sku ?? "")) ?? { id, name: nome }, movimento: mov });
});

router.put("/products/estoque/:id/config", async (req, res): Promise<void> => {
  const oid = ownerId(req), id = Number(req.params.id), b = (req.body ?? {}) as Record<string, unknown>;
  if (!Number.isSafeInteger(id)) { res.status(400).json({ error: "ID inválido." }); return; }
  const sets: string[] = [], vals: unknown[] = [id, oid];
  const por = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
  if (b.codigo !== undefined) {
    const c = b.codigo ? limparCodigo(b.codigo) : null;
    if (b.codigo && !c) { res.status(400).json({ error: "Código de barras inválido." }); return; }
    if (c && digitoConfere(c) === false) { res.status(400).json({ error: "O dígito verificador desse código não confere." }); return; }
    por("codigo_barras", c);
  }
  if (b.sku !== undefined) por("sku", String(b.sku ?? "").trim().slice(0, 60) || null);
  if (b.controlaEstoque !== undefined) por("controla_estoque", b.controlaEstoque === true);
  if (b.permiteNegativo !== undefined) por("permite_negativo", b.permiteNegativo === true);
  if (b.estoqueMinimo !== undefined) { const m = b.estoqueMinimo === null || b.estoqueMinimo === "" ? null : qtdOuZero(b.estoqueMinimo); if (m === null && b.estoqueMinimo !== null && b.estoqueMinimo !== "") { res.status(400).json({ error: "Mínimo inválido." }); return; } por("estoque_minimo", m); }
  if (b.unidade !== undefined) { const u = String(b.unidade).toUpperCase(); if (!(UNIDADES as readonly string[]).includes(u)) { res.status(400).json({ error: "Unidade: UN, KG, L ou CX." }); return; } por("unidade_estoque", u); }
  if (b.praca !== undefined) por("praca", String(b.praca ?? "").trim().slice(0, 60) || null);
  if (!sets.length) { res.status(400).json({ error: "Nada para mudar." }); return; }
  try {
    const r = await pool.query(`UPDATE products SET ${sets.join(", ")} WHERE id = $1 AND owner_id = $2 RETURNING id`, vals);
    if (!r.rowCount) { res.status(404).json({ error: "Produto não encontrado." }); return; }
  } catch (err) {
    if (String((err as { code?: string }).code) === "23505") { res.status(409).json({ error: "Esse código de barras já está em outro produto." }); return; }
    throw err;
  }
  res.json({ ok: true });
});

router.post("/products/estoque/movimentos", async (req, res): Promise<void> => {
  const oid = ownerId(req), b = (req.body ?? {}) as Record<string, unknown>;
  let productId = Number(b.productId);
  if (!Number.isSafeInteger(productId) || productId <= 0) {
    const c = limparCodigo(b.codigo);
    const p = c ? await produtoPorCodigo(oid, c) : null;
    if (!p) { res.status(404).json({ error: c ? `Nenhum produto com o código ${c}.` : "Informe o produto ou o código." , novo: !!c, codigo: c }); return; }
    productId = p.id;
  }
  const operacao = String(b.operacao ?? "");
  const quem = quemDe(req);
  if (operacao === "ajuste") {
    if (!quem.gestao) { res.status(403).json({ error: "Ajuste de inventário é com a gestão." }); return; }
    const alvo = Number(String(b.saldo ?? "").replace(",", "."));
    if (!Number.isFinite(alvo)) { res.status(400).json({ error: "Informe o saldo contado." }); return; }
    const r = await movimentar(oid, { productId, tipo: "AJUSTE", quantidade: 0, ajusteAlvo: Math.round(alvo * 1000) / 1000, motivo: String(b.observacao ?? "Inventário").slice(0, 200) }, quem);
    if (!r.ok) { res.status(r.status).json({ error: r.erro }); return; }
    res.json(r); return;
  }
  const q = quantidadeValida(b.quantidade ?? 1);
  if (q === null) { res.status(400).json({ error: "Quantidade inválida." }); return; }
  if (operacao === "entrada") {
    const custo = dinheiroJs(b.custoUnit);
    if (Number.isNaN(custo)) { res.status(400).json({ error: "Custo inválido." }); return; }
    const r = await movimentar(oid, { productId, tipo: "ENTRADA", quantidade: q, custoUnit: custo, motivo: String(b.observacao ?? "Entrada de mercadoria").slice(0, 200),
      referencia: String(b.referencia ?? "").slice(0, 80) || null, lancarFinanceiro: b.lancarFinanceiro === true }, quem);
    if (!r.ok) { res.status(r.status).json({ error: r.erro }); return; }
    res.json(r); return;
  }
  if (operacao === "baixa") {
    const motivo = String(b.motivo ?? "VENDA_BALCAO") as MotivoDeBaixa;
    if (!(motivo in MOTIVOS_DE_BAIXA)) { res.status(400).json({ error: "Motivo: venda no balcão, comanda, consumo interno ou perda." }); return; }
    const r = await movimentar(oid, { productId, tipo: tipoDaBaixa(motivo), quantidade: q, motivo: MOTIVOS_DE_BAIXA[motivo], referencia: String(b.referencia ?? "").slice(0, 80) || null }, quem);
    if (!r.ok) { res.status(r.status).json({ error: r.erro }); return; }
    res.json(r); return;
  }
  res.status(400).json({ error: "Operação: entrada, baixa ou ajuste." });
});

router.post("/products/estoque/movimentos/:id/estornar", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id)) { res.status(400).json({ error: "ID inválido." }); return; }
  const r = await estornar(ownerId(req), id, quemDe(req));
  if (!r.ok) { res.status(r.status).json({ error: r.erro }); return; }
  res.json(r);
});

router.get("/products/estoque/:id/kardex", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id)) { res.status(400).json({ error: "ID inválido." }); return; }
  res.json({ movimentos: await kardex(ownerId(req), id, Number(req.query.limite) || 100) });
});

export default router;
