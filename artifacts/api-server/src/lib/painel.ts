// ─────────────────────────────────────────────────────────────────────────────
// O Dashboard de quem está começando — e o do vendedor. As regras, puras.
//
// Uma empresa nova abria o Dashboard e via "Abaixo do ritmo", em vermelho,
// contra uma meta de R$ 50 mil que ninguém definiu (é o número com que a
// coluna nasce), e um CAC "✓ OK" calculado sobre um investimento de R$ 5 mil
// que ninguém informou. E o vendedor abria um Dashboard da empresa inteira em
// que nada carregava (os números da empresa são da gestão: 403), com zeros e
// um erro de JavaScript no meio.
//
// Daqui saem: o ritmo do mês, que agora sabe dizer "sem meta" e "começando";
// os primeiros passos da gestão; e o painel do vendedor, com os números DELE.
// ─────────────────────────────────────────────────────────────────────────────

export type LeadDoPainel = {
  id: number; nome: string; empresa: string; valor: number;
  listId: number | null; estagio: string; closedAt: Date | null; criadoEm: Date;
};
export type ColunaDoPainel = { id: number; title: string; color: string | null; isWon: boolean; isLost: boolean };

/** Ganho como nos relatórios (analytics.ts): pela coluna de ganhos; sem nenhuma, pelo estágio. */
export function ehGanho(l: { listId: number | null; estagio: string }, colunasDeGanho: ReadonlySet<number>): boolean {
  return colunasDeGanho.size > 0 ? l.listId !== null && colunasDeGanho.has(l.listId) : l.estagio === "ganho";
}

/** A data cai no mês corrente? Em UTC, como sempre fez o ritmo do mês. */
export function noMesDe(d: Date | null, agora: Date): boolean {
  return !!d && d.getUTCFullYear() === agora.getUTCFullYear() && d.getUTCMonth() === agora.getUTCMonth();
}

// ── Ritmo do mês ─────────────────────────────────────────────────────────────
export type StatusDoRitmo = "on_track" | "behind" | "sem_meta" | "sem_vendas";
export type Ritmo = {
  meta_mensal: number; receita_mes_atual: number;
  dias_passados: number; dias_no_mes: number; dias_restantes: number;
  ritmo_diario: number; ritmo_necessario_diario: number; projecao_fim_mes: number;
  pct_atual: number | null; pct_projetado: number | null;
  status: StatusDoRitmo;
};

/**
 * A projeção do mês contra a meta (a conta que o goal-pace sempre fez).
 * `meta` null ou zero: sem meta. `temVenda` falso: a empresa (ou o vendedor)
 * nunca fechou um negócio no JOE — "começando", não "abaixo do ritmo".
 */
export function ritmoDoMes(receitaMes: number, meta: number | null, temVenda: boolean, agora: Date): Ritmo {
  const m = meta && meta > 0 ? meta : 0;
  const diasNoMes = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth() + 1, 0)).getUTCDate();
  const diasPassados = agora.getUTCDate(); // inclui hoje
  const diasRestantes = Math.max(0, diasNoMes - diasPassados);
  const ritmoDiario = diasPassados > 0 ? receitaMes / diasPassados : 0;
  const projecao = Math.round(ritmoDiario * diasNoMes);
  const falta = Math.max(0, m - receitaMes);
  const pctProjetado = m > 0 ? Math.round((projecao / m) * 1000) / 10 : null;
  // "on_track": a projeção bate a meta (com 2 pontos de folga, para não
  // oscilar por arredondamento); "behind": vai ficar aquém.
  const status: StatusDoRitmo = m <= 0 ? "sem_meta" : !temVenda ? "sem_vendas" : (pctProjetado ?? 0) >= 98 ? "on_track" : "behind";
  return {
    meta_mensal: m,
    receita_mes_atual: Math.round(receitaMes),
    dias_passados: diasPassados,
    dias_no_mes: diasNoMes,
    dias_restantes: diasRestantes,
    ritmo_diario: Math.round(ritmoDiario),
    ritmo_necessario_diario: diasRestantes > 0 ? Math.round(falta / diasRestantes) : falta > 0 ? falta : 0,
    projecao_fim_mes: projecao,
    pct_atual: m > 0 ? Math.round((receitaMes / m) * 1000) / 10 : null,
    pct_projetado: pctProjetado,
    status,
  };
}

// ── Primeiros passos da gestão ───────────────────────────────────────────────
export type ChaveDoPasso = "equipe" | "convite" | "base" | "meta" | "whatsapp";
export type Passo = { chave: ChaveDoPasso; feito: boolean };

/**
 * O que falta para a empresa usar o JOE de verdade, na ordem em que faz
 * sentido. `whatsapp` null: o plano não tem WhatsApp — o passo nem aparece.
 */
export function passosIniciais(c: {
  vendedores: number; pessoas: number; clientes: number; negocios: number; metaDefinida: boolean; whatsapp: boolean | null;
}): Passo[] {
  const passos: Passo[] = [
    { chave: "equipe", feito: c.vendedores > 0 },
    { chave: "convite", feito: c.pessoas > 1 },
    { chave: "base", feito: c.clientes + c.negocios > 0 },
    { chave: "meta", feito: c.metaDefinida },
  ];
  if (c.whatsapp !== null) passos.push({ chave: "whatsapp", feito: c.whatsapp });
  return passos;
}

// ── O painel do vendedor ─────────────────────────────────────────────────────
export const DIAS_PARADO = 7;

export function painelDoVendedor(a: {
  sellerId: number; nome: string; meta: number | null;
  leads: readonly LeadDoPainel[];
  colunas: readonly ColunaDoPainel[];
  ultimaAtividade: ReadonlyMap<number, number>;
  /** Receita do mês de cada cadastro da Equipe (só para a posição dele). */
  receitaDoMesPorVendedor: ReadonlyMap<number, number>;
  agora: Date;
}) {
  const ganhoIds = new Set(a.colunas.filter((c) => c.isWon).map((c) => c.id));
  const perdidoIds = new Set(a.colunas.filter((c) => c.isLost).map((c) => c.id));
  const ganhos = a.leads.filter((l) => ehGanho(l, ganhoIds));
  const doMes = ganhos.filter((l) => noMesDe(l.closedAt, a.agora));
  // A receita do mês vem da fonte única quando a rota a passa (lib/metricas.ts,
  // issue #3: fechado no CRM + vendas avulsas); sem ela, os ganhos do mês.
  const receitaMes = a.receitaDoMesPorVendedor.get(a.sellerId) ?? doMes.reduce((s, l) => s + l.valor, 0);
  const abertos = a.leads.filter((l) => !ehGanho(l, ganhoIds) && !(l.listId !== null && perdidoIds.has(l.listId)));
  const titulo = new Map(a.colunas.map((c) => [c.id, c.title]));

  const parados = abertos
    .filter((l) => l.listId !== null)
    .map((l) => {
      const ultima = a.ultimaAtividade.get(l.id) ?? l.criadoEm.getTime();
      const dias = Math.floor((a.agora.getTime() - ultima) / 86400000);
      return { id: l.id, empresa: l.empresa, nome: l.nome, lista: titulo.get(l.listId!) ?? "", valor: l.valor, dias_parado: dias };
    })
    .filter((l) => l.dias_parado >= DIAS_PARADO)
    .sort((x, y) => y.valor * y.dias_parado - x.valor * x.dias_parado || y.dias_parado - x.dias_parado);

  // A posição pela receita do mês. Ninguém vendeu ainda: não há ranking.
  const receitas = [...a.receitaDoMesPorVendedor.entries()];
  const minha = a.receitaDoMesPorVendedor.get(a.sellerId) ?? receitaMes;
  const alguemVendeu = receitas.some(([, v]) => v > 0) || minha > 0;
  const posicao = alguemVendeu
    ? { lugar: 1 + receitas.filter(([id, v]) => id !== a.sellerId && v > minha).length, de: Math.max(receitas.length, 1) }
    : null;

  return {
    vendedor: { id: a.sellerId, nome: a.nome, meta: a.meta && a.meta > 0 ? a.meta : null },
    mes: { receita: Math.round(receitaMes * 100) / 100, ganhos: doMes.length },
    aberto: { negocios: abertos.length, valor: Math.round(abertos.reduce((s, l) => s + l.valor, 0) * 100) / 100 },
    total: {
      negocios: a.leads.length,
      ganhos: ganhos.length,
      win_rate: a.leads.length ? Math.round((ganhos.length / a.leads.length) * 1000) / 10 : null,
    },
    ritmo: ritmoDoMes(receitaMes, a.meta, ganhos.length > 0, a.agora),
    funil: a.colunas.map((c) => {
      const meus = a.leads.filter((l) => l.listId === c.id);
      return { list_id: c.id, title: c.title, color: c.color, is_won: c.isWon, is_lost: c.isLost, count: meus.length, valor: meus.reduce((s, l) => s + l.valor, 0) };
    }),
    parados: parados.slice(0, 10),
    parados_total: parados.length,
    posicao,
  };
}
