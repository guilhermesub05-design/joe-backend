// ───────────────────────────────────────────────────────────
// A fonte única de receita, meta e MRR (issue #3, B1)
//
// Antes, cada tela somava do seu jeito: o Dashboard juntava TODOS os negócios
// ganhos desde sempre com o contador sellers.revenue (que nunca zera e que
// cada venda avulsa aumenta), o "Ritmo da meta" usava só os ganhos do mês, a
// Equipe e o Ranking liam o contador, a "Previsão" ignorava o já realizado, e
// a meta da empresa (Configurações) brigava com a soma das cotas.
//
// Aqui mora a conta, uma vez só, e todas as telas (Dashboard, Equipe, Ranking,
// painel do vendedor, JOE AI, resumo semanal) leem dela:
//   • Fechado no CRM    — negócios em coluna de Ganho, fechados no mês.
//   • Vendas avulsas    — lançamentos da tabela de vendas no mês.
//   • Receita do mês    — as duas parcelas somadas (a oficial).
//   • Meta da empresa   — a de Configurações, quando definida. As metas dos
//                         vendedores são cotas individuais; a soma delas vem
//                         rotulada, com aviso quando não bate com a meta.
//   • Projeção no ritmo — realizado + ritmo diário × dias restantes.
//   • Projeção c/ funil — realizado + negócios abertos ponderados pela etapa.
//   • MRR               — o informado em "Editar dados", rotulado assim.
// Cada parcela traz os itens que entraram nela (o detalhe do número), para
// um lançamento em dobro ficar à vista. Funções puras, em reais.
// ───────────────────────────────────────────────────────────
import { ehGanho, ritmoDoMes, type Ritmo } from "./painel.ts";

export type NegocioDaMetrica = {
  id: number; nome: string; empresa: string; valor: number;
  sellerId: number | null; listId: number | null; estagio: string; closedAt: Date | null;
};
export type VendaDaMetrica = { id: number; sellerId: number; produto: string | null; valor: number; criadaEm: Date };
export type ColunaDaMetrica = { id: number; position: number; isWon: boolean; isLost: boolean };
export type VendedorDaMetrica = { id: number; nome: string; cota: number | null };

export type ItemDaBase =
  | { tipo: "negocio"; id: number; titulo: string; vendedor_id: number | null; valor: number; data: string }
  | { tipo: "venda"; id: number; titulo: string; vendedor_id: number; valor: number; data: string };
export type Base = { rotulo: string; total: number; n: number; itens: ItemDaBase[] };

export type Metricas = {
  mes: string; nome_do_mes: string; de_quem: "empresa" | "vendedor";
  bases: { fechado_crm: Base; vendas_avulsas: Base };
  receita_mes: number;
  meta: {
    valor: number | null; rotulo: string;
    soma_das_cotas: number | null; cotas_diferem_da_meta: boolean;
  };
  ritmo: Ritmo;
  projecao: { no_ritmo: number; com_funil: number; funil_aberto_ponderado: number };
  /** Um por vendedor da Equipe e, na visão da empresa, a linha "Sem dono" (id null) com o que não é de ninguém da Equipe: a soma fecha com a receita do mês. */
  por_vendedor: { id: number | null; nome: string; receita_mes: number; fechado_crm: number; vendas_avulsas: number; cota: number | null; pct_da_cota: number | null; negocios_sem_dono?: number; negocios_sem_dono_total?: number }[];
  mrr: { valor: number; rotulo: string; informado_em: string | null } | null;
};

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Issue #33: a regra única de "sem dono", a mesma no Ranking, no Dashboard e
 * no Kanban. Sem dono = sem vendedor, ou de quem saiu da Equipe; o perdido
 * não conta. Separa em abertos (numa etapa que não é ganho nem perda), ganhos
 * e sem etapa — o total é a soma dos três.
 */
export function separarSemDono(
  negocios: readonly { sellerId: number | null; listId: number | null; estagio: string }[],
  daEquipe: ReadonlySet<number>, ganhoIds: ReadonlySet<number>, perdaIds: ReadonlySet<number>,
): { total: number; abertos: number; ganhos: number; sem_etapa: number } {
  const out = { total: 0, abertos: 0, ganhos: 0, sem_etapa: 0 };
  for (const l of negocios) {
    if (l.sellerId != null && daEquipe.has(l.sellerId)) continue;
    if (l.listId != null && perdaIds.has(l.listId)) continue;
    out.total++;
    if (ehGanho(l, ganhoIds)) out.ganhos++;
    else if (l.listId == null) out.sem_etapa++;
    else out.abertos++;
  }
  return out;
}
const chaveDoMes = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;

/** "2026-12" → o mês; inválido → null. */
export function lerMes(v: unknown): { ano: number; mes0: number } | null {
  const m = typeof v === "string" ? /^(\d{4})-(\d{2})$/.exec(v) : null;
  if (!m) return null;
  const ano = Number(m[1]), mes0 = Number(m[2]) - 1;
  return ano >= 2000 && ano <= 2100 && mes0 >= 0 && mes0 <= 11 ? { ano, mes0 } : null;
}

/**
 * O "agora" da conta para o mês pedido: o mês corrente usa agora; um mês
 * passado usa o último dia dele (o mês fechado: nada mais a projetar); um mês
 * futuro, o primeiro dia.
 */
export function referenciaDoMes(agora: Date, mes: { ano: number; mes0: number } | null): Date {
  if (!mes) return agora;
  const k = mes.ano * 12 + mes.mes0, ka = agora.getUTCFullYear() * 12 + agora.getUTCMonth();
  if (k === ka) return agora;
  return k < ka ? new Date(Date.UTC(mes.ano, mes.mes0 + 1, 0, 12)) : new Date(Date.UTC(mes.ano, mes.mes0, 1, 12));
}

/** O peso de cada coluna aberta na previsão: as mais perto do fim do funil pesam mais (o mesmo de antes). */
export function pesoDasColunas(colunas: readonly ColunaDaMetrica[]): Map<number, number> {
  const abertas = colunas.filter((c) => !c.isWon && !c.isLost);
  const maxPos = abertas.length ? Math.max(...abertas.map((c) => c.position)) : 0;
  return new Map(abertas.map((c) => [c.id, maxPos > 0 ? (c.position + 1) / (maxPos + 1) : 0.5]));
}

const NOME_DO_MES = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });

export function metricasDoMes(e: {
  /** O momento de referência (referenciaDoMes): o mês dele é o mês da conta. */
  agora: Date;
  negocios: readonly NegocioDaMetrica[];
  colunas: readonly ColunaDaMetrica[];
  vendas: readonly VendaDaMetrica[];
  vendedores: readonly VendedorDaMetrica[];
  /** A meta da empresa, só quando a empresa a definiu. */
  metaDaEmpresa: number | null;
  mrr: { valor: number; informadoEm: Date | null } | null;
  /** Corte opcional: só o que aconteceu antes deste instante (o resumo da semana olha o mês até o domingo). */
  ate?: Date;
  /** Visão de um vendedor: só os negócios e as vendas dele, e a cota dele como meta. */
  sellerId?: number | null;
}): Metricas {
  const ref = e.agora, mes = chaveDoMes(ref);
  const noMes = (d: Date | null) => !!d && chaveDoMes(d) === mes && (!e.ate || d.getTime() < e.ate.getTime());
  const doVendedor = e.sellerId != null;
  const negocios = doVendedor ? e.negocios.filter((l) => l.sellerId === e.sellerId) : e.negocios;
  const vendas = doVendedor ? e.vendas.filter((v) => v.sellerId === e.sellerId) : e.vendas;
  const ganhoIds = new Set(e.colunas.filter((c) => c.isWon).map((c) => c.id));
  const perdaIds = new Set(e.colunas.filter((c) => c.isLost).map((c) => c.id));

  const ganhos = negocios.filter((l) => ehGanho(l, ganhoIds));
  const ganhosDoMes = ganhos.filter((l) => noMes(l.closedAt));
  const vendasDoMes = vendas.filter((v) => noMes(v.criadaEm));

  const base = (rotulo: string, itens: ItemDaBase[]): Base =>
    ({ rotulo, total: r2(itens.reduce((s, i) => s + i.valor, 0)), n: itens.length, itens: itens.sort((a, b) => b.data.localeCompare(a.data) || b.valor - a.valor) });
  const fechado = base("Fechado no CRM", ganhosDoMes.map((l) => ({
    tipo: "negocio" as const, id: l.id, titulo: l.empresa || l.nome || `Negócio #${l.id}`, vendedor_id: l.sellerId, valor: r2(l.valor), data: l.closedAt!.toISOString(),
  })));
  const avulsas = base("Vendas avulsas", vendasDoMes.map((v) => ({
    tipo: "venda" as const, id: v.id, titulo: v.produto || "Venda sem produto", vendedor_id: v.sellerId, valor: r2(v.valor), data: v.criadaEm.toISOString(),
  })));
  const receita = r2(fechado.total + avulsas.total);

  // A meta: a da empresa; na visão do vendedor, a cota dele.
  const cotas = e.vendedores.map((v) => v.cota).filter((c): c is number => c != null && c > 0);
  const somaDasCotas = cotas.length ? r2(cotas.reduce((s, c) => s + c, 0)) : null;
  const eu = doVendedor ? e.vendedores.find((v) => v.id === e.sellerId) : undefined;
  const meta = doVendedor ? (eu?.cota && eu.cota > 0 ? eu.cota : null) : (e.metaDaEmpresa && e.metaDaEmpresa > 0 ? e.metaDaEmpresa : null);

  const temVenda = ganhos.length > 0 || vendas.length > 0;
  const ritmo = ritmoDoMes(receita, meta, temVenda, ref);
  const peso = pesoDasColunas(e.colunas);
  const ponderado = r2(negocios
    .filter((l) => l.listId != null && !ganhoIds.has(l.listId) && !perdaIds.has(l.listId))
    .reduce((s, l) => s + l.valor * (peso.get(l.listId!) ?? 0.3), 0));

  const porVendedor = e.vendedores
    .filter((v) => !doVendedor || v.id === e.sellerId)
    .map((v): Metricas["por_vendedor"][number] => {
      const f = r2(ganhosDoMes.filter((l) => l.sellerId === v.id).reduce((s, l) => s + l.valor, 0));
      const a = r2(vendasDoMes.filter((x) => x.sellerId === v.id).reduce((s, x) => s + x.valor, 0));
      const cota = v.cota && v.cota > 0 ? v.cota : null;
      return { id: v.id, nome: v.nome, receita_mes: r2(f + a), fechado_crm: f, vendas_avulsas: a, cota, pct_da_cota: cota ? Math.round(((f + a) / cota) * 1000) / 10 : null };
    })
    .sort((x, y) => y.receita_mes - x.receita_mes);
  // Issue #5: o que não é de ninguém da Equipe (sem vendedor, ou de um vendedor
  // removido) vira a linha "Sem dono", para o Ranking fechar com a empresa.
  if (!doVendedor) {
    const daEquipe = new Set(e.vendedores.map((v) => v.id));
    const f = r2(ganhosDoMes.filter((l) => l.sellerId == null || !daEquipe.has(l.sellerId)).reduce((s, l) => s + l.valor, 0));
    const a = r2(vendasDoMes.filter((x) => !daEquipe.has(x.sellerId)).reduce((s, x) => s + x.valor, 0));
    // Validação do Charlie: a linha aparece sempre que houver negócio aberto sem dono, mesmo com a receita do mês zerada.
    const sd = separarSemDono(negocios, daEquipe, ganhoIds, perdaIds);
    if (f + a > 0 || sd.abertos > 0) porVendedor.push({ id: null, nome: "Sem dono", receita_mes: r2(f + a), fechado_crm: f, vendas_avulsas: a, cota: null, pct_da_cota: null, negocios_sem_dono: sd.abertos, negocios_sem_dono_total: sd.total });
  }

  return {
    mes, nome_do_mes: NOME_DO_MES.format(ref), de_quem: doVendedor ? "vendedor" : "empresa",
    bases: { fechado_crm: fechado, vendas_avulsas: avulsas },
    receita_mes: receita,
    meta: {
      valor: meta,
      rotulo: doVendedor ? "Sua cota do mês" : meta ? "Meta da empresa (Configurações)" : "Meta da empresa ainda não definida",
      soma_das_cotas: doVendedor ? null : somaDasCotas,
      cotas_diferem_da_meta: !doVendedor && meta != null && somaDasCotas != null && Math.abs(somaDasCotas - meta) >= 0.01,
    },
    ritmo,
    projecao: {
      no_ritmo: r2(receita + (ritmo.dias_passados > 0 ? (receita / ritmo.dias_passados) * ritmo.dias_restantes : 0)),
      com_funil: r2(receita + ponderado),
      funil_aberto_ponderado: ponderado,
    },
    por_vendedor: porVendedor,
    mrr: doVendedor || !e.mrr ? null : { valor: r2(e.mrr.valor), rotulo: "Informado por você em Editar dados", informado_em: e.mrr.informadoEm ? e.mrr.informadoEm.toISOString() : null },
  };
}
