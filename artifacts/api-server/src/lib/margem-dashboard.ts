// A margem do mês (o cartão do Dashboard), lida do banco num lugar só: o Dashboard e o JOE AI chamam daqui.
import { and, eq, gte } from "drizzle-orm";
import { db, salesTable, productsTable } from "@workspace/db";
import { lerCentavos } from "./precificacao-regras";
import { margemDoMes, type MargemDoMes } from "./margem-dashboard-regras";
import { noMesDe } from "./painel";

export async function margemDaEmpresa(oid: number, agora: Date = new Date()): Promise<MargemDoMes> {
  const rows = await db
    .select({
      criadaEm: salesTable.createdAt, produtoId: salesTable.productId, produtoNome: salesTable.productName,
      quantidade: salesTable.quantity, valor: salesTable.value,
      custo: productsTable.custoAquisicao, frete: productsTable.freteEntrada, nomeAtual: productsTable.name,
    })
    .from(salesTable)
    .leftJoin(productsTable, and(eq(productsTable.id, salesTable.productId), eq(productsTable.ownerId, oid)))
    .where(and(eq(salesTable.ownerId, oid), gte(salesTable.createdAt, new Date(agora.getTime() - 32 * 86_400_000))));
  const vendas = rows.filter((r) => noMesDe(r.criadaEm, agora)).map((r) => {
    const custo = lerCentavos(r.custo);
    return {
      produtoId: r.produtoId, produtoNome: r.nomeAtual ?? r.produtoNome, quantidade: r.quantidade,
      valor: lerCentavos(r.valor) ?? 0,
      custoUnitario: custo == null ? null : custo + (lerCentavos(r.frete) ?? 0),
    };
  });
  return margemDoMes(vendas);
}
