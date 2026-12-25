// ───────────────────────────────────────────────────────────
// melhorias-112 — Barbearia Pro: o fechamento do dia e as metas do mês (as contas; o banco fica em
// barbearia-fechamento.ts). Tudo em centavos; "pontos" são centésimos de por cento (10000 = 100%).
//
// As vendas são o preço das comandas fechadas menos o cupom e o que o clube cobre (a mensalidade entrou no caixa no
// dia em que foi paga). O sinal pago antes pelo Pix conta nas vendas do dia do atendimento, mas não no "entrou no
// caixa hoje". A caixinha é do barbeiro: entra no caixa e fica fora das vendas.
// ───────────────────────────────────────────────────────────
import { CEM, lerCentavos } from "./precificacao-regras.ts";
import { dataValida, diaDaSemana, somarDias, type Barbeiro } from "./barbearia-agenda-regras.ts";
import type { PerfilBarbearia } from "./barbearia-regras.ts";

type Lido<T> = { ok: true; valor: T } | { ok: false; erro: string };
export const FORMAS_DO_CAIXA = ["dinheiro", "pix", "debito", "credito"] as const;
export type FormaDoCaixa = (typeof FORMAS_DO_CAIXA)[number];
export const MAX_META = 1_000_000_000; // R$ 10 milhões por mês

export type ComandaFechada = { id: number; totalCentavos: number; caixinhaCentavos: number; caixinhaBarbeiroId: number | null; pagamentos: unknown };
export type ItemFechado = {
  comandaId: number; tipo: string; refId: number | null; quantidade: number; totalCentavos: number; clubeCentavos: number;
  comissaoCentavos: number; barbeiroId: number | null; barbeiroNome: string | null;
};
export type Equipe = { id: number; barbeiro: Barbeiro }[];
/** Por serviço: os minutos de cadeira (execução e limpeza) e o que gasta de produto e cortesia. */
export type CustosDosServicos = Map<number, { minutos: number; insumos: number }>;

type Pagamento = { forma: string; valor: number; taxa: number };
function pagamentosDe(v: unknown): Pagamento[] {
  return (Array.isArray(v) ? v : []).flatMap((p) => {
    if (!p || typeof p !== "object") return [];
    const o = p as Record<string, unknown>, valor = Number(o.valor_centavos), taxa = Number(o.taxa_centavos);
    return typeof o.forma === "string" && Number.isFinite(valor) ? [{ forma: o.forma, valor: Math.round(valor), taxa: Number.isFinite(taxa) ? Math.round(taxa) : 0 }] : [];
  });
}

/** Os minutos de turno do barbeiro no dia, sem o almoço; 0 se ele não trabalha nesse dia da semana. */
export function turnoDoDia(b: Barbeiro, data: string): number {
  if (!b.dias.includes(diaDaSemana(data))) return 0;
  const almoco = b.almocoInicio !== null && b.almocoFim !== null ? Math.max(0, b.almocoFim - b.almocoInicio) : 0;
  return Math.max(0, b.fim - b.inicio - almoco);
}

/** O que cada item vendeu: o preço menos o clube, e menos a parte dele no cupom da comanda (pelo peso do item). */
export function vendidoPorItem(comandas: ComandaFechada[], itens: ItemFechado[]): { item: ItemFechado; vendido: number }[] {
  const cupom = new Map(comandas.map((c) => [c.id, pagamentosDe(c.pagamentos).filter((p) => p.forma === "cupom").reduce((t, p) => t + p.valor, 0)]));
  const base = new Map<number, number>();
  for (const i of itens) base.set(i.comandaId, (base.get(i.comandaId) ?? 0) + i.totalCentavos - i.clubeCentavos);
  return itens.filter((i) => cupom.has(i.comandaId)).map((i) => {
    const v = i.totalCentavos - i.clubeCentavos, b = base.get(i.comandaId) ?? 0, desc = Math.min(cupom.get(i.comandaId) ?? 0, Math.max(0, b));
    return { item: i, vendido: Math.max(0, b > 0 ? Math.round(v - (desc * v) / b) : v) };
  });
}

/** As vendas do período: a barbearia (pelas comandas) e cada barbeiro (pelos itens dele). */
export function vendasDe(comandas: ComandaFechada[], itens: ItemFechado[]): { total: number; porBarbeiro: Map<number, number> } {
  const base = new Map<number, number>();
  for (const i of itens) base.set(i.comandaId, (base.get(i.comandaId) ?? 0) + i.totalCentavos - i.clubeCentavos);
  let total = 0;
  for (const c of comandas) {
    const cupom = pagamentosDe(c.pagamentos).filter((p) => p.forma === "cupom").reduce((t, p) => t + p.valor, 0);
    total += Math.max(0, (base.get(c.id) ?? 0) - cupom);
  }
  const porBarbeiro = new Map<number, number>();
  for (const { item, vendido } of vendidoPorItem(comandas, itens)) {
    if (item.barbeiroId !== null) porBarbeiro.set(item.barbeiroId, (porBarbeiro.get(item.barbeiroId) ?? 0) + vendido);
  }
  return { total, porBarbeiro };
}

export type LinhaDoBarbeiro = {
  id: number; nome: string; atendimentos: number; vendas_centavos: number; comissao_centavos: number; caixinha_centavos: number;
  minutos_atendidos: number; minutos_turno: number; ocupacao: number | null; rende_minuto_centavos: number | null;
};
export type ContasDoDia = {
  comandas: number; ticket_medio_centavos: number | null;
  vendas_centavos: number; servicos_centavos: number; produtos_centavos: number; bar_centavos: number; cupons_centavos: number;
  clube_centavos: number; servicos_do_clube: number;
  comissoes_centavos: number; insumos_centavos: number; taxas_centavos: number; impostos_centavos: number; custo_fixo_dia_centavos: number; sobra_centavos: number;
  entrou_centavos: number; por_forma: Record<FormaDoCaixa, number>; sinal_centavos: number; caixinhas_centavos: number;
  vales_centavos: number; dinheiro_esperado_centavos: number;
  minutos_atendidos: number; minutos_turno: number; ocupacao: number | null; rende_minuto_centavos: number | null; custo_minuto_centavos: number;
  barbeiros: LinhaDoBarbeiro[];
};
const pontos = (parte: number, todo: number): number | null => (todo > 0 ? Math.round((parte * CEM) / todo) : null);

/** As contas do dia: as vendas, o que sai delas, o que entrou no caixa, a ocupação das cadeiras e cada barbeiro. */
export function contasDoDia(o: {
  data: string; comandas: ComandaFechada[]; itens: ItemFechado[]; equipe: Equipe; servicos: CustosDosServicos;
  custoDosProdutos: Map<number, number>; perfil: PerfilBarbearia; custoMinuto: number; vales: number;
}): ContasDoDia {
  const doDia = new Set(o.comandas.map((c) => c.id));
  const itens = o.itens.filter((i) => doDia.has(i.comandaId));
  const { total: vendas } = vendasDe(o.comandas, itens);
  const porTipo = (t: string) => itens.filter((i) => i.tipo === t).reduce((s, i) => s + i.totalCentavos - i.clubeCentavos, 0);
  const servicos = porTipo("servico"), produtos = porTipo("produto"), bar = porTipo("bar");
  const por_forma = { dinheiro: 0, pix: 0, debito: 0, credito: 0 } as Record<FormaDoCaixa, number>;
  let sinal = 0, taxas = 0;
  for (const c of o.comandas) {
    for (const p of pagamentosDe(c.pagamentos)) {
      if ((FORMAS_DO_CAIXA as readonly string[]).includes(p.forma)) { por_forma[p.forma as FormaDoCaixa] += p.valor; taxas += p.taxa; }
      else if (p.forma === "sinal") sinal += p.valor;
    }
  }
  const entrou = FORMAS_DO_CAIXA.reduce((t, f) => t + por_forma[f], 0);
  const caixinhas = o.comandas.reduce((t, c) => t + c.caixinhaCentavos, 0);
  const comissoes = itens.reduce((t, i) => t + i.comissaoCentavos, 0);
  const insumos = itens.reduce((t, i) => t + i.quantidade * (i.refId === null ? 0
    : i.tipo === "servico" ? (o.servicos.get(i.refId)?.insumos ?? 0) : (o.custoDosProdutos.get(i.refId) ?? 0)), 0);
  const base = o.perfil.salaoParceiro ? Math.max(0, vendas - comissoes) : vendas;
  const impostos = Math.round((base * o.perfil.imposto) / CEM);
  const custoFixo = o.perfil.diasMes > 0 ? Math.round(o.perfil.custosFixos / o.perfil.diasMes) : 0;

  // Cada barbeiro: quem trabalha no dia da semana, e quem atendeu, vendeu ou ganhou caixinha (mesmo fora do turno).
  const linhas = new Map<number, LinhaDoBarbeiro & { servicos: number; comandas: Set<number> }>();
  const linha = (id: number, nome: string) => {
    let l = linhas.get(id);
    if (!l) {
      l = { id, nome, atendimentos: 0, vendas_centavos: 0, comissao_centavos: 0, caixinha_centavos: 0, minutos_atendidos: 0, minutos_turno: 0, ocupacao: null, rende_minuto_centavos: null, servicos: 0, comandas: new Set() };
      linhas.set(id, l);
    }
    return l;
  };
  for (const b of o.equipe) { const t = turnoDoDia(b.barbeiro, o.data); if (t > 0) linha(b.id, b.barbeiro.nome).minutos_turno = t; }
  const nomeDe = (id: number, nome: string | null) => o.equipe.find((b) => b.id === id)?.barbeiro.nome ?? nome ?? "Barbeiro";
  for (const { item, vendido } of vendidoPorItem(o.comandas, itens)) {
    if (item.barbeiroId === null) continue;
    const l = linha(item.barbeiroId, nomeDe(item.barbeiroId, item.barbeiroNome));
    l.vendas_centavos += vendido; l.comissao_centavos += item.comissaoCentavos;
    if (item.tipo === "servico") {
      l.servicos += vendido; l.comandas.add(item.comandaId);
      l.minutos_atendidos += item.quantidade * (item.refId === null ? 0 : o.servicos.get(item.refId)?.minutos ?? 0);
    }
  }
  for (const c of o.comandas) if (c.caixinhaCentavos > 0 && c.caixinhaBarbeiroId !== null) linha(c.caixinhaBarbeiroId, nomeDe(c.caixinhaBarbeiroId, null)).caixinha_centavos += c.caixinhaCentavos;
  const barbeiros: LinhaDoBarbeiro[] = [...linhas.values()].map(({ servicos: sv, comandas, ...l }) => {
    const turno = Math.max(l.minutos_turno, l.minutos_atendidos);
    return { ...l, atendimentos: comandas.size, minutos_turno: turno, ocupacao: pontos(l.minutos_atendidos, turno), rende_minuto_centavos: l.minutos_atendidos > 0 ? Math.round(sv / l.minutos_atendidos) : null };
  }).sort((a, b) => b.vendas_centavos - a.vendas_centavos || a.nome.localeCompare(b.nome));
  const atendidos = barbeiros.reduce((t, b) => t + b.minutos_atendidos, 0), turno = barbeiros.reduce((t, b) => t + b.minutos_turno, 0);
  const servicosVendidos = vendidoPorItem(o.comandas, itens).filter((x) => x.item.tipo === "servico").reduce((t, x) => t + x.vendido, 0);
  const cupons = o.comandas.reduce((t, c) => t + pagamentosDe(c.pagamentos).filter((p) => p.forma === "cupom").reduce((s, p) => s + p.valor, 0), 0);
  return {
    comandas: o.comandas.length, ticket_medio_centavos: o.comandas.length ? Math.round(vendas / o.comandas.length) : null,
    vendas_centavos: vendas, servicos_centavos: servicos, produtos_centavos: produtos, bar_centavos: bar, cupons_centavos: Math.min(cupons, servicos + produtos + bar),
    clube_centavos: itens.reduce((t, i) => t + i.clubeCentavos, 0), servicos_do_clube: itens.filter((i) => i.tipo === "servico" && i.clubeCentavos > 0).reduce((t, i) => t + i.quantidade, 0),
    comissoes_centavos: comissoes, insumos_centavos: insumos, taxas_centavos: taxas, impostos_centavos: impostos, custo_fixo_dia_centavos: custoFixo,
    sobra_centavos: vendas - comissoes - insumos - taxas - impostos - custoFixo,
    entrou_centavos: entrou, por_forma, sinal_centavos: sinal, caixinhas_centavos: caixinhas, vales_centavos: o.vales, dinheiro_esperado_centavos: por_forma.dinheiro - o.vales,
    minutos_atendidos: atendidos, minutos_turno: turno, ocupacao: pontos(atendidos, turno),
    rende_minuto_centavos: atendidos > 0 ? Math.round(servicosVendidos / atendidos) : null, custo_minuto_centavos: Math.round(o.custoMinuto),
    barbeiros,
  };
}

// ── As metas do mês ───────────────────────────────────────────────────
/** Os dias de trabalho do mês da data: quantos no mês inteiro e quantos até a data (com ela). */
export function diasDeTrabalho(data: string, trabalha: (d: string) => boolean): { total: number; ate: number } {
  let total = 0, ate = 0;
  for (let d = `${data.slice(0, 7)}-01`; d.slice(0, 7) === data.slice(0, 7); d = somarDias(d, 1)) {
    if (!trabalha(d)) continue;
    total++;
    if (d <= data) ate++;
  }
  return { total, ate };
}
export type Progresso = {
  meta_centavos: number; feito_centavos: number; pct: number; projecao_centavos: number | null; falta_centavos: number;
  por_dia_centavos: number | null; dias_restantes: number; situacao: "batida" | "no_ritmo" | "abaixo";
};
/** Quanto da meta já foi, para onde o ritmo leva o mês e quanto falta por dia de trabalho. */
export function progressoDaMeta(meta: number, feito: number, dias: { total: number; ate: number }): Progresso {
  const restantes = Math.max(0, dias.total - dias.ate);
  const projecao = dias.ate > 0 ? Math.round((feito / dias.ate) * dias.total) : null;
  const falta = Math.max(0, meta - feito);
  return {
    meta_centavos: meta, feito_centavos: feito, pct: Math.min(99_900, Math.round((feito * CEM) / meta)), projecao_centavos: projecao, falta_centavos: falta,
    por_dia_centavos: falta > 0 && restantes > 0 ? Math.ceil(falta / restantes) : null, dias_restantes: restantes,
    situacao: feito >= meta ? "batida" : projecao !== null && projecao >= meta ? "no_ritmo" : "abaixo",
  };
}
/** As metas da tela: a da barbearia e a de cada barbeiro (em branco ou zero, sem meta; o que não veio, não muda). */
export function lerMetas(corpo: unknown): Lido<{ barbearia: number | null | undefined; barbeiros: Map<number, number | null> }> {
  const o = (corpo && typeof corpo === "object" ? corpo : {}) as Record<string, unknown>;
  const valor = (v: unknown, quem: string): Lido<number | null> => {
    const c = lerCentavos(v);
    if (c === null || c === 0) return { ok: true, valor: null };
    if (Number.isNaN(c) || c > MAX_META) return { ok: false, erro: `${quem}: digite a meta do mês em reais (ou deixe em branco).` };
    return { ok: true, valor: c };
  };
  const loja: Lido<number | null | undefined> = "barbearia" in o ? valor(o.barbearia, "A meta da barbearia") : { ok: true, valor: undefined };
  if (!loja.ok) return loja;
  const barbeiros = new Map<number, number | null>();
  const lista = o.barbeiros && typeof o.barbeiros === "object" ? Object.entries(o.barbeiros as Record<string, unknown>) : [];
  if (lista.length > 200) return { ok: false, erro: "Metas demais de uma vez." };
  for (const [k, v] of lista) {
    const id = Number(k);
    if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, erro: "Barbeiro inválido nas metas." };
    const lido = valor(v, "A meta do barbeiro");
    if (!lido.ok) return lido;
    barbeiros.set(id, lido.valor);
  }
  return { ok: true, valor: { barbearia: loja.valor, barbeiros } };
}

// ── Fechar o dia: a conferência do dinheiro da gaveta ─────────────────
export type Conferencia = { data: string; troco: number; contado: number; nota: string };
export function lerConferencia(corpo: unknown, hoje: string): Lido<Conferencia> {
  const o = (corpo && typeof corpo === "object" ? corpo : {}) as Record<string, unknown>;
  if (!dataValida(o.data)) return { ok: false, erro: "Escolha o dia." };
  if (o.data > hoje) return { ok: false, erro: "Só dá para fechar um dia que já começou." };
  const troco = lerCentavos(o.troco) ?? 0, contado = lerCentavos(o.contado);
  if (Number.isNaN(troco) || troco > MAX_META) return { ok: false, erro: "Troco de manhã: um valor em reais (ou deixe em branco)." };
  if (contado === null || Number.isNaN(contado) || contado > MAX_META) return { ok: false, erro: "Digite quanto tem de dinheiro na gaveta agora." };
  return { ok: true, valor: { data: o.data, troco, contado, nota: String(o.nota ?? "").trim().replace(/\s+/g, " ").slice(0, 200) } };
}

// ── O resumo falado (a voz lê, sem gastar IA) ─────────────────────────
const milhar = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
/** Reais para a voz: "1.240 reais"; com centavos, "2 reais e 20 centavos". */
export function reaisFalados(centavos: number, comCentavos = false): string {
  const c = Math.round(Math.abs(centavos)), r = Math.floor(c / 100), ct = c % 100;
  if (!comCentavos || r >= 100) { const n = Math.round(c / 100); return `${milhar(n)} ${n === 1 ? "real" : "reais"}`; }
  if (r === 0) return `${ct} ${ct === 1 ? "centavo" : "centavos"}`;
  return `${milhar(r)} ${r === 1 ? "real" : "reais"}${ct ? ` e ${ct} ${ct === 1 ? "centavo" : "centavos"}` : ""}`;
}
export function falaDoDia(o: { data: string; hoje: string; contas: ContasDoDia; meta: Progresso | null; abertas: number }): string {
  const c = o.contas, quando = o.data === o.hoje ? "Hoje" : `No dia ${o.data.slice(8, 10)}/${o.data.slice(5, 7)}`;
  const partes: string[] = [];
  if (!c.comandas) partes.push(`${quando}, ainda não tem comanda fechada.`);
  else {
    partes.push(`${quando}, a barbearia vendeu ${reaisFalados(c.vendas_centavos)} em ${c.comandas} ${c.comandas === 1 ? "comanda" : "comandas"}, com ticket médio de ${reaisFalados(c.ticket_medio_centavos ?? 0)}.`);
    if (c.ocupacao !== null) {
      partes.push(`As cadeiras ficaram ${Math.round(c.ocupacao / 100)}% ocupadas${c.rende_minuto_centavos !== null ? `, e cada minuto atendido rendeu ${reaisFalados(c.rende_minuto_centavos, true)}` : ""}.`
        + (c.custo_minuto_centavos > 0 ? ` O minuto da cadeira custa ${reaisFalados(c.custo_minuto_centavos, true)}.` : ""));
    }
    partes.push(`Tirando as comissões, os produtos, as taxas, os impostos e o custo fixo do dia, ${c.sobra_centavos >= 0 ? `sobraram ${reaisFalados(c.sobra_centavos)} para a casa` : `faltaram ${reaisFalados(c.sobra_centavos)} para pagar o dia`}.`);
    const top = c.barbeiros.filter((b) => b.vendas_centavos > 0);
    if (top.length > 1) partes.push(`Quem mais vendeu foi ${top[0]!.nome}, com ${reaisFalados(top[0]!.vendas_centavos)}.`);
  }
  const m = o.meta;
  if (m) {
    partes.push(`Meta do mês: ${Math.round(m.pct / 100)}% feitos.`);
    if (m.situacao === "batida") partes.push("A meta já foi batida!");
    else if (m.situacao === "no_ritmo" && m.projecao_centavos !== null) partes.push(`No ritmo de agora, o mês fecha em ${reaisFalados(m.projecao_centavos)}, acima da meta.`);
    else if (m.por_dia_centavos !== null) partes.push(`Para bater, faltam ${reaisFalados(m.falta_centavos)}: ${reaisFalados(m.por_dia_centavos)} por dia de trabalho.`);
  }
  if (o.abertas) partes.push(`Atenção: ${o.abertas === 1 ? "uma comanda ainda está aberta" : `${o.abertas} comandas ainda estão abertas`}.`);
  return partes.join(" ");
}
