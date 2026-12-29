// Issue #35: o MRR de uma fonte só. A Carteira é a base oficial (a soma da mensalidade dos clientes ativos);
// o número digitado em Configurações só vale para quem ainda não tem cliente na Carteira. A base vai junto,
// rotulada, para o Dashboard, a Carteira e o Financeiro dizerem a mesma coisa. Sem base: null (a tela mostra "—").
export type BaseDoMrr = "carteira" | "configuracoes";
export type Mrr = { valor: number | null; base: BaseDoMrr | null; clientes: number; rotulo: string };

export function mrrUnico(o: { carteira: { clientes: number; totalCentavos: number }; manual: number | null }): Mrr {
  if (o.carteira.clientes > 0) {
    const n = o.carteira.clientes;
    return { valor: Math.round(o.carteira.totalCentavos) / 100, base: "carteira", clientes: n, rotulo: `Carteira: ${n} ${n === 1 ? "cliente ativo" : "clientes ativos"}` };
  }
  if (o.manual !== null && Number.isFinite(o.manual) && o.manual > 0) {
    return { valor: o.manual, base: "configuracoes", clientes: 0, rotulo: "Informado em Configurações (sem clientes na Carteira)" };
  }
  return { valor: null, base: null, clientes: 0, rotulo: "Sem base: nenhum cliente ativo na Carteira" };
}
