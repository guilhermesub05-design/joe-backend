// Estoque e código de barras (melhorias-153): o produto pelo código, o movimento atômico (linha do produto travada,
// saldo conferido, Kardex gravado), o estorno, o Kardex, os alertas de mínimo e a entrada no Financeiro.
import { pool } from "@workspace/db";
import { notificar } from "./push";
import { logger } from "./logger";
import { cruzouMinimo, fmtQ, saldoDepois, NOME_DO_TIPO, type TipoDeMovimento } from "./estoque-regras";

export type Quem = { uid: number | null; nome: string; gestao: boolean };
export type Movimento = { id: number; tipo: TipoDeMovimento; quantidade: number; saldoAntes: number; saldoDepois: number; custoUnit: number | null; motivo: string | null;
  referencia: string | null; operador: string | null; criadoEm: string; estornoDe: number | null; estornadoPor: number | null; lancamentoId: number | null };
type Falha = { ok: false; erro: string; status: number };

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const movDaLinha = (r: Record<string, unknown>): Movimento => ({ id: r.id as number, tipo: r.tipo as TipoDeMovimento, quantidade: Number(r.quantidade), saldoAntes: Number(r.saldo_antes),
  saldoDepois: Number(r.saldo_depois), custoUnit: num(r.custo_unit), motivo: (r.motivo as string) ?? null, referencia: (r.referencia as string) ?? null, operador: (r.operador as string) ?? null,
  criadoEm: new Date(r.criado_em as string).toISOString(), estornoDe: num(r.estorno_de), estornadoPor: num(r.estornado_por), lancamentoId: num(r.lancamento_id) });

export async function produtoPorCodigo(oid: number, codigo: string) {
  const r = await pool.query(`SELECT id, name, category, price::float AS preco, custo_aquisicao::float AS custo, codigo_barras, sku, controla_estoque, estoque::float AS estoque,
      estoque_minimo::float AS estoque_minimo, permite_negativo, unidade_estoque, praca, active FROM products WHERE owner_id = $1 AND (codigo_barras = $2 OR sku = $2) ORDER BY (codigo_barras = $2) DESC LIMIT 1`, [oid, codigo]);
  return r.rows[0] ?? null;
}

/** Um movimento de estoque, numa transação: trava a linha do produto, confere o saldo, grava o Kardex. */
export async function movimentar(oid: number, o: { productId: number; tipo: TipoDeMovimento; quantidade: number; ajusteAlvo?: number; motivo?: string | null; custoUnit?: number | null;
  referencia?: string | null; lancarFinanceiro?: boolean; estornoDe?: number }, quem: Quem): Promise<{ ok: true; movimento: Movimento; produto: { id: number; nome: string; estoque: number; minimo: number | null }; alerta: boolean; lancamentoId: number | null } | Falha> {
  const cli = await pool.connect();
  let alerta = false, nome = "", minimo: number | null = null;
  try {
    await cli.query("BEGIN");
    const p = (await cli.query(`SELECT id, name, controla_estoque, estoque::float AS estoque, estoque_minimo::float AS minimo, permite_negativo FROM products WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [o.productId, oid])).rows[0];
    if (!p) { await cli.query("ROLLBACK"); return { ok: false, erro: "Produto não encontrado.", status: 404 }; }
    if (!p.controla_estoque) { await cli.query("ROLLBACK"); return { ok: false, erro: `"${p.name}" não controla estoque. Ligue "Controlar estoque" no produto.`, status: 409 }; }
    const s = saldoDepois(Number(p.estoque), o.tipo, o.quantidade, !!p.permite_negativo, o.ajusteAlvo);
    if (!s.ok) { await cli.query("ROLLBACK"); return { ok: false, erro: s.erro, status: 409 }; }
    nome = p.name; minimo = p.minimo === null ? null : Number(p.minimo);
    await cli.query(`UPDATE products SET estoque = $3 WHERE id = $1 AND owner_id = $2`, [o.productId, oid, s.saldo]);
    let lancamentoId: number | null = null;
    if (o.tipo === "ENTRADA" && o.lancarFinanceiro && o.custoUnit && o.custoUnit > 0) {
      const total = Math.round(o.custoUnit * o.quantidade * 100) / 100;
      const hoje = new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 10);
      const l = await cli.query(`INSERT INTO fin_lancamentos (owner_id, tipo, origem, descricao, categoria, valor, taxa, vencimento, status, criado_por, criado_por_nome)
        VALUES ($1, 'despesa', 'manual', $2, 'Compra de mercadoria', $3, 0, $4, 'pendente', $5, $6) RETURNING id`,
        [oid, `Compra (estoque): ${fmtQ(o.quantidade)} × ${p.name}`.slice(0, 200), total.toFixed(2), hoje, quem.uid, quem.nome.slice(0, 120)]);
      lancamentoId = l.rows[0].id as number;
    }
    const m = await cli.query(`INSERT INTO estoque_movimentos (owner_id, product_id, tipo, quantidade, saldo_antes, saldo_depois, custo_unit, motivo, referencia, operador, user_id, estorno_de, lancamento_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
      [oid, o.productId, o.tipo, Math.abs(s.delta), p.estoque, s.saldo, o.custoUnit ?? null, o.motivo ?? null, o.referencia ?? null, quem.nome.slice(0, 120), quem.uid, o.estornoDe ?? null, lancamentoId]);
    if (o.estornoDe) await cli.query(`UPDATE estoque_movimentos SET estornado_por = $3 WHERE id = $1 AND owner_id = $2`, [o.estornoDe, oid, m.rows[0].id]);
    await cli.query("COMMIT");
    alerta = cruzouMinimo(Number(p.estoque), s.saldo, minimo);
    if (alerta) {
      void notificar({ empresaId: oid, sellerId: null, paraDiretoria: true, tipo: "estoque_minimo", titulo: `Estoque baixo: ${nome}`,
        mensagem: `${nome} chegou a ${fmtQ(s.saldo)} (mínimo ${fmtQ(minimo!)}). Hora de repor.`, dados: { aba: "produtos" } }).catch((err) => logger.warn({ msg: String(err) }, "[estoque] aviso não saiu"));
    }
    return { ok: true, movimento: movDaLinha(m.rows[0]), produto: { id: o.productId, nome, estoque: s.saldo, minimo }, alerta, lancamentoId };
  } catch (err) {
    await cli.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally { cli.release(); }
}

/** Estorna um movimento (o bip duplo): a gestão sempre; quem bipou, nos primeiros 15 minutos. Uma vez só. */
export async function estornar(oid: number, movId: number, quem: Quem) {
  const r = (await pool.query(`SELECT * FROM estoque_movimentos WHERE id = $1 AND owner_id = $2`, [movId, oid])).rows[0];
  if (!r) return { ok: false as const, erro: "Movimento não encontrado.", status: 404 };
  if (r.tipo === "ESTORNO" || r.tipo === "AJUSTE") return { ok: false as const, erro: "Este movimento não se estorna (ajuste de inventário se corrige com outro ajuste).", status: 409 };
  if (r.estornado_por) return { ok: false as const, erro: "Este movimento já foi estornado.", status: 409 };
  const recente = Date.now() - new Date(r.criado_em).getTime() < 15 * 60_000;
  if (!quem.gestao && !(recente && r.user_id === quem.uid)) return { ok: false as const, erro: "Estornar é com a gestão (ou quem bipou, nos primeiros 15 minutos).", status: 403 };
  const devolve = r.tipo === "ENTRADA" ? -Number(r.quantidade) : Number(r.quantidade);
  const feito = await movimentar(oid, { productId: r.product_id, tipo: "ESTORNO", quantidade: devolve, motivo: `Estorno de ${NOME_DO_TIPO[r.tipo as TipoDeMovimento].toLowerCase()} #${r.id}`, estornoDe: r.id }, quem);
  if (!feito.ok) return feito;
  return { ...feito, avisoFinanceiro: r.lancamento_id ? "A despesa dessa compra continua no Financeiro: apague ou ajuste lá, se for o caso." : null };
}

export async function kardex(oid: number, productId: number, limite = 100): Promise<Movimento[]> {
  const r = await pool.query(`SELECT * FROM estoque_movimentos WHERE owner_id = $1 AND product_id = $2 ORDER BY criado_em DESC, id DESC LIMIT $3`, [oid, productId, Math.min(Math.max(limite, 1), 500)]);
  return r.rows.map(movDaLinha);
}

export async function alertasDeEstoque(oid: number) {
  const r = await pool.query(`SELECT id, name AS nome, estoque::float AS estoque, estoque_minimo::float AS minimo, unidade_estoque AS unidade FROM products
    WHERE owner_id = $1 AND controla_estoque AND active AND estoque_minimo IS NOT NULL AND estoque <= estoque_minimo ORDER BY (estoque - estoque_minimo), name LIMIT 100`, [oid]);
  return r.rows;
}
