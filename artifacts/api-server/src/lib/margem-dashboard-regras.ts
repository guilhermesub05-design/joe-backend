// ───────────────────────────────────────────────────────────
// A margem do mês no Dashboard (issue #10)
//
// Margem bruta = (o que foi vendido − o custo do que foi vendido) ÷ o que foi
// vendido. O custo de cada venda é o custo do produto (custo de aquisição +
// frete de entrada, como na Precificação) × a quantidade. Só entram na conta
// as vendas de produto COM custo cadastrado; os produtos vendidos sem custo
// voltam numa lista, para o alerta "cadastre o custo". Venda lançada sem
// produto não tem custo a buscar: fica fora e é só contada.
// Tudo em centavos, sem ponto flutuante na soma.
// ───────────────────────────────────────────────────────────
import { CEM } from "./precificacao-regras.ts";

export type VendaParaMargem = {
  produtoId: number | null;
  produtoNome: string | null;
  quantidade: number;
  /** O valor da venda, em centavos. */
  valor: number;
  /** Custo de uma unidade do produto (aquisição + frete de entrada), em centavos; null = sem custo cadastrado. */
  custoUnitario: number | null;
};

export type MargemDoMes = {
  /** Vendido nas vendas que têm custo, em centavos. */
  receita: number;
  custo: number;
  lucro: number;
  /** Margem bruta em pontos-base (35,20% → 3520); null quando nenhuma venda tem custo. */
  margem: number | null;
  vendasComCusto: number;
  vendasSemProduto: number;
  /** Produtos vendidos no mês sem custo cadastrado, do que mais vendeu para o que menos vendeu. */
  semCusto: { id: number; nome: string; vendas: number; valor: number }[];
};

export function margemDoMes(vendas: readonly VendaParaMargem[]): MargemDoMes {
  let receita = 0, custo = 0, vendasComCusto = 0, vendasSemProduto = 0;
  const semCusto = new Map<number, { id: number; nome: string; vendas: number; valor: number }>();
  for (const v of vendas) {
    if (v.produtoId == null) { vendasSemProduto++; continue; }
    if (v.custoUnitario == null || v.custoUnitario <= 0) {
      const s = semCusto.get(v.produtoId) ?? { id: v.produtoId, nome: v.produtoNome || `Produto #${v.produtoId}`, vendas: 0, valor: 0 };
      s.vendas++; s.valor += v.valor;
      semCusto.set(v.produtoId, s);
      continue;
    }
    receita += v.valor;
    custo += v.custoUnitario * Math.max(1, v.quantidade);
    vendasComCusto++;
  }
  const lucro = receita - custo;
  const margem = vendasComCusto && receita > 0 ? Math.round((lucro * CEM) / receita) : null;
  return {
    receita, custo, lucro, margem, vendasComCusto, vendasSemProduto,
    semCusto: [...semCusto.values()].sort((a, b) => b.valor - a.valor || b.vendas - a.vendas),
  };
}
