// ─────────────────────────────────────────────────────────────────────────────
// O CFO Virtual (melhorias-68): as REGRAS, sem banco
//
// Divide a receita real do mês — o que entrou, menos os repasses aos parceiros e
// os impostos separados — em quatro pilares, pelas metas da empresa:
//
//   lucro        Lucro e retirada do sócio (Profit First: o lucro sai primeiro)
//   reserva      Reserva de emergência, até um teto de N meses de custo fixo
//   operacao     Operação e infraestrutura (servidores, APIs, equipe, aluguel…)
//   crescimento  Crescimento e marketing (anúncios, eventos, aquisição)
//
// Compara a meta com o que saiu de cada pilar (as despesas pagas no mês, pela
// categoria do lançamento) e escreve o diagnóstico com o plano de ação. A IA do
// JOE (a "Análise do JOE") só escreve por cima destes números; as contas são
// estas. Dinheiro em centavos e percentual em pontos-base, como no Hub
// Financeiro (financeiro-regras.ts): R$ 5.000,00 é 500000; 15% é 1500.
// ─────────────────────────────────────────────────────────────────────────────
import { reais, porcento, lerPontos, lerCentavos } from "./precificacao-regras.ts";
import { MAX_CATEGORIA, type Lido } from "./financeiro-regras.ts";

export const PILARES = ["lucro", "reserva", "operacao", "crescimento"] as const;
export type Pilar = (typeof PILARES)[number];
export const NOME_DO_PILAR: Record<Pilar, string> = {
  lucro: "Lucro e retirada", reserva: "Reserva de emergência", operacao: "Operação e infraestrutura", crescimento: "Crescimento e marketing",
};
/** Para onde vai cada despesa: um dos pilares ou os impostos. */
export const DESTINOS = [...PILARES, "impostos"] as const;
export type Destino = (typeof DESTINOS)[number];
const ehDestino = (v: unknown): v is Destino => typeof v === "string" && (DESTINOS as readonly string[]).includes(v);

export type ConfigCfo = {
  metas: Record<Pilar, number>;          // pontos-base, somam 10000
  impostos: number;                      // pontos-base da receita bruta separados para os impostos (0 = não separa)
  reservaMeses: number;                  // o teto da reserva, em meses de custo fixo
  reservaAtual: number;                  // centavos já guardados na reserva (a pessoa informa)
  custoFixo: number | null;              // centavos por mês; null = automático (a média da operação)
  excedente: "crescimento" | "lucro";    // para onde vai a parte da reserva quando ela está completa
  categorias: Record<string, Destino>;   // a escolha da empresa por categoria (a chave é a categoria normalizada)
};
/** A sugestão inicial: editável na tela ("Ajustar metas"). */
export const PADRAO_CFO: ConfigCfo = {
  metas: { lucro: 1500, reserva: 1000, operacao: 5500, crescimento: 2000 },
  impostos: 0, reservaMeses: 6, reservaAtual: 0, custoFixo: null, excedente: "crescimento", categorias: {},
};
export const MESES_MAX = 24;
export const IMPOSTOS_MAX = 5000;
export const CATEGORIAS_MAX = 300;

// ── A categoria de cada despesa ─────────────────────────────────────────────
const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");
/** "  Marketing  Digital " → "marketing digital": a chave que a escolha da empresa usa. */
export const chaveDaCategoria = (c: string | null | undefined): string => semAcento(String(c ?? "")).toLowerCase().replace(/\s+/g, " ").trim();

/** O destino pelo nome da categoria, quando a empresa não escolheu: na dúvida, operação. */
export function destinoPadrao(categoria: string | null | undefined): Destino {
  const c = chaveDaCategoria(categoria);
  if (/\b(impostos?|tributos?|das|simples nacional|iss|icms|pis|cofins|irpj|csll|ipi)\b/.test(c)) return "impostos";
  if (/(pro.?labore|retirada|distribuicao de lucros?|dividendos?|\blucros?\b)/.test(c)) return "lucro";
  if (/(\breserva|aplicacao financeira|investimento financeiro|poupanca|\bcdb\b|tesouro direto)/.test(c)) return "reserva";
  if (/(marketing|anuncio|publicidade|propaganda|trafego|\bads\b|midia|eventos?\b|feiras?\b|patrocinio|branding|\bseo\b|influenciador|brindes?\b)/.test(c)) return "crescimento";
  return "operacao";
}
export function destinoDaCategoria(categoria: string | null | undefined, cfg: ConfigCfo): Destino {
  const k = chaveDaCategoria(categoria);
  return (k && cfg.categorias[k]) || destinoPadrao(categoria);
}

// ── Ler a configuração ──────────────────────────────────────────────────────
/** O que está no banco (settings.fin_cfo), por cima da sugestão: lixo vira o padrão, nunca erro. */
export function configDoBanco(v: unknown): ConfigCfo {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const m = (o.metas && typeof o.metas === "object" ? o.metas : {}) as Record<string, unknown>;
  const int = (x: unknown, min: number, max: number) => (Number.isSafeInteger(x) && (x as number) >= min && (x as number) <= max ? (x as number) : null);
  const metas = Object.fromEntries(PILARES.map((p) => [p, int(m[p], 0, 10_000)])) as Record<Pilar, number | null>;
  const metasOk = PILARES.every((p) => metas[p] !== null) && PILARES.reduce((s, p) => s + (metas[p] as number), 0) === 10_000;
  const cats: Record<string, Destino> = {};
  if (o.categorias && typeof o.categorias === "object") {
    for (const [k, d] of Object.entries(o.categorias as Record<string, unknown>).slice(0, CATEGORIAS_MAX)) if (k && ehDestino(d)) cats[chaveDaCategoria(k)] = d;
  }
  return {
    metas: metasOk ? (metas as Record<Pilar, number>) : { ...PADRAO_CFO.metas },
    impostos: int(o.impostos, 0, IMPOSTOS_MAX) ?? 0,
    reservaMeses: int(o.reservaMeses, 1, MESES_MAX) ?? PADRAO_CFO.reservaMeses,
    reservaAtual: int(o.reservaAtual, 0, Number.MAX_SAFE_INTEGER) ?? 0,
    custoFixo: int(o.custoFixo, 1, Number.MAX_SAFE_INTEGER),
    excedente: o.excedente === "lucro" ? "lucro" : "crescimento",
    categorias: cats,
  };
}

/** O que a tela manda ("Ajustar metas"): percentuais e valores como a pessoa digitou. */
export function lerConfigCfo(b: unknown): Lido<ConfigCfo> {
  const o = (b && typeof b === "object" ? b : {}) as Record<string, unknown>;
  const erro = (e: string): Lido<ConfigCfo> => ({ ok: false, erro: e });
  const m = (o.metas && typeof o.metas === "object" ? o.metas : {}) as Record<string, unknown>;
  const metas = {} as Record<Pilar, number>;
  for (const p of PILARES) {
    const v = lerPontos(m[p]);
    if (v === null || Number.isNaN(v)) return erro(`Informe a meta de ${NOME_DO_PILAR[p]} (de 0% a 100%).`);
    metas[p] = v;
  }
  const soma = PILARES.reduce((s, p) => s + metas[p], 0);
  if (soma !== 10_000) return erro(`As quatro metas somam ${porcento(soma)}; precisam somar 100%.`);
  const imp = lerPontos(o.impostos);
  if (Number.isNaN(imp) || (imp ?? 0) > IMPOSTOS_MAX) return erro(`Os impostos vão de 0% a ${porcento(IMPOSTOS_MAX)} da receita.`);
  const meses = Number(o.reserva_meses);
  if (!Number.isSafeInteger(meses) || meses < 1 || meses > MESES_MAX) return erro(`O teto da reserva vai de 1 a ${MESES_MAX} meses de custo fixo.`);
  const atual = lerCentavos(o.reserva_atual);
  if (Number.isNaN(atual)) return erro("O valor guardado na reserva não está legível.");
  const fixo = lerCentavos(o.custo_fixo);
  if (Number.isNaN(fixo)) return erro("O custo fixo por mês não está legível.");
  if (o.excedente !== undefined && o.excedente !== "crescimento" && o.excedente !== "lucro") return erro("A reserva completa manda a parte dela para o Crescimento ou para o Lucro.");
  const categorias: Record<string, Destino> = {};
  const c = o.categorias && typeof o.categorias === "object" ? Object.entries(o.categorias as Record<string, unknown>) : [];
  if (c.length > CATEGORIAS_MAX) return erro(`São no máximo ${CATEGORIAS_MAX} categorias.`);
  for (const [k, d] of c) {
    const chave = chaveDaCategoria(k);
    if (!chave || chave.length > MAX_CATEGORIA) continue;
    if (!ehDestino(d)) return erro(`A categoria "${k.trim().slice(0, MAX_CATEGORIA)}" tem um destino que não existe.`);
    if (d !== destinoPadrao(k)) categorias[chave] = d;     // guarda só o que muda o padrão
  }
  return {
    ok: true,
    valor: {
      metas, impostos: imp ?? 0, reservaMeses: meses, reservaAtual: atual ?? 0, custoFixo: fixo ? fixo : null,
      excedente: o.excedente === "lucro" ? "lucro" : "crescimento", categorias,
    },
  };
}

// ── As contas ───────────────────────────────────────────────────────────────
/** Pontos-base de um valor, meio para cima, sem ponto flutuante: fatia(R$ 100,01; 50%) = R$ 50,01. */
export function fatia(centavos: number, pontos: number): number {
  const b = BigInt(Math.max(0, Math.round(centavos))) * BigInt(Math.round(pontos));
  return Number((b + 5000n) / 10_000n);
}
/** Divide o total pelas metas sem perder nem inventar centavo (o resto vai para as maiores frações). */
export function dividir(total: number, metas: Record<Pilar, number>): Record<Pilar, number> {
  const base = BigInt(Math.max(0, Math.round(total)));
  const partes = PILARES.map((p, i) => { const x = base * BigInt(metas[p]); return { p, i, v: Number(x / 10_000n), resto: Number(x % 10_000n) }; });
  let sobra = Number(base) - partes.reduce((s, x) => s + x.v, 0);
  for (const x of [...partes].sort((a, b) => b.resto - a.resto || a.i - b.i)) { if (sobra <= 0) break; x.v += 1; sobra -= 1; }
  return Object.fromEntries(partes.map((x) => [x.p, x.v])) as Record<Pilar, number>;
}
/** Quanto do total é este valor, em pontos-base (null sem total). */
const parteDe = (v: number, total: number): number | null => (total > 0 ? Number((BigInt(Math.round(v)) * 10_000n + BigInt(Math.floor(total / 2))) / BigInt(Math.round(total))) : null);

export type DespesaDoMes = { ym: string; categoria: string | null; centavos: number; n: number };
export type DadosDoCfo = {
  mes: string;                      // o mês olhado ("2026-11")
  anteriores: string[];             // os 3 meses antes dele, para o custo fixo automático
  bruta: number; brutaN: number;    // o que entrou no mês (recebimentos confirmados)
  repasses: number;                 // o que foi repassado a parceiros (split) no mês
  despesas: DespesaDoMes[];         // as despesas pagas (sem os repasses) do mês e dos 3 anteriores, por categoria
  receberVencido: { centavos: number; n: number };
};
export type Nivel = "critico" | "atencao" | "bom";
export type Diagnostico = { nivel: Nivel; pilar: Pilar | "impostos" | "caixa"; titulo: string; texto: string; acao: string };
export type LinhaDoPilar = {
  chave: Pilar; nome: string; meta_pontos: number; meta_centavos: number; real_centavos: number;
  real_pontos: number | null; diferenca_centavos: number; situacao: "dentro" | "acima" | "abaixo";
};
export type Cfo = {
  receita: { bruta: number; n: number; repasses: number; impostos: number; real: number };
  pilares: LinhaDoPilar[];
  reserva: { atual: number; teto: number | null; falta: number | null; meses: number; custo_fixo: number | null; custo_fixo_auto: boolean;
    meses_para_teto: number | null; completa: boolean; excedente: number; excedente_para: "crescimento" | "lucro" };
  impostos: { separado: number; pago: number };
  resultado: number;
  despesas: { categoria: string; chave: string; destino: Destino; destino_padrao: Destino; centavos: number; n: number }[];
  receber_vencido: { centavos: number; n: number };
  diagnosticos: Diagnostico[];
};

/** O custo fixo automático: a média da operação nos meses anteriores que tiveram despesa (ou a do próprio mês). */
export function custoFixoAutomatico(operacaoDosAnteriores: number[], operacaoDoMes: number): number | null {
  const com = operacaoDosAnteriores.filter((v) => v > 0);
  if (com.length) return Math.round(com.reduce((s, v) => s + v, 0) / com.length);
  return operacaoDoMes > 0 ? operacaoDoMes : null;
}

export function montarCfo(d: DadosDoCfo, cfg: ConfigCfo): Cfo {
  const doMes = d.despesas.filter((x) => x.ym === d.mes);
  // Sem impostos separados, o imposto pago é custo da operação (não some da conta).
  const destino = (cat: string | null): Destino => { const x = destinoDaCategoria(cat, cfg); return x === "impostos" && cfg.impostos === 0 ? "operacao" : x; };
  const porCategoria = new Map<string, { categoria: string; chave: string; destino: Destino; destino_padrao: Destino; centavos: number; n: number }>();
  for (const x of doMes) {
    const chave = chaveDaCategoria(x.categoria);
    const atual = porCategoria.get(chave) ?? { categoria: (x.categoria ?? "").trim() || "Sem categoria", chave, destino: destino(x.categoria), destino_padrao: destinoPadrao(x.categoria), centavos: 0, n: 0 };
    atual.centavos += x.centavos; atual.n += x.n;
    porCategoria.set(chave, atual);
  }
  const despesas = [...porCategoria.values()].sort((a, b) => b.centavos - a.centavos || a.categoria.localeCompare(b.categoria, "pt-BR"));
  const real: Record<Destino, number> = { lucro: 0, reserva: 0, operacao: 0, crescimento: 0, impostos: 0 };
  for (const x of despesas) real[x.destino] += x.centavos;

  const separado = cfg.impostos > 0 ? fatia(d.bruta, cfg.impostos) : 0;
  const receitaReal = Math.max(0, d.bruta - d.repasses - separado);
  const metas = dividir(receitaReal, cfg.metas);

  // A reserva: acumula até o teto (N meses de custo fixo); completa, a parte dela vai para o excedente.
  const opAnteriores = d.anteriores.map((ym) => d.despesas.filter((x) => x.ym === ym && destino(x.categoria) === "operacao").reduce((s, x) => s + x.centavos, 0));
  const custoFixo = cfg.custoFixo ?? custoFixoAutomatico(opAnteriores, real.operacao);
  const teto = custoFixo !== null ? custoFixo * cfg.reservaMeses : null;
  const falta = teto !== null ? Math.max(0, teto - cfg.reservaAtual) : null;
  let excedente = 0;
  if (falta !== null && metas.reserva > falta) { excedente = metas.reserva - falta; metas.reserva = falta; metas[cfg.excedente] += excedente; }
  const completa = falta === 0;
  const mesesParaTeto = falta === null ? null : falta === 0 ? 0 : metas.reserva > 0 ? Math.ceil(falta / metas.reserva) : null;

  const pilares: LinhaDoPilar[] = PILARES.map((p) => {
    const meta = metas[p], feito = real[p];
    return {
      chave: p, nome: NOME_DO_PILAR[p], meta_pontos: cfg.metas[p], meta_centavos: meta, real_centavos: feito,
      real_pontos: parteDe(feito, receitaReal), diferenca_centavos: feito - meta,
      situacao: feito > meta ? "acima" : feito < meta ? "abaixo" : "dentro",
    };
  });
  const totalDespesas = despesas.reduce((s, x) => s + x.centavos, 0);
  const cfo: Cfo = {
    receita: { bruta: d.bruta, n: d.brutaN, repasses: d.repasses, impostos: separado, real: receitaReal },
    pilares,
    reserva: { atual: cfg.reservaAtual, teto, falta, meses: cfg.reservaMeses, custo_fixo: custoFixo, custo_fixo_auto: cfg.custoFixo === null,
      meses_para_teto: mesesParaTeto, completa, excedente, excedente_para: cfg.excedente },
    impostos: { separado, pago: real.impostos },
    resultado: d.bruta - d.repasses - totalDespesas,
    despesas,
    receber_vencido: d.receberVencido,
    diagnosticos: [],
  };
  cfo.diagnosticos = diagnosticar(cfo, cfg);
  return cfo;
}

// ── O diagnóstico e o plano de ação ─────────────────────────────────────────
const ORDEM: Record<Nivel, number> = { critico: 0, atencao: 1, bom: 2 };
export function diagnosticar(c: Cfo, cfg: ConfigCfo): Diagnostico[] {
  const out: Diagnostico[] = [];
  const p = Object.fromEntries(c.pilares.map((x) => [x.chave, x])) as Record<Pilar, LinhaDoPilar>;
  const vencido = c.receber_vencido.centavos > 0
    ? ` e cobre os ${reais(c.receber_vencido.centavos)} a receber já vencidos (${c.receber_vencido.n} ${c.receber_vencido.n === 1 ? "conta" : "contas"})` : "";
  if (c.receita.bruta <= 0) {
    out.push({ nivel: "atencao", pilar: "caixa", titulo: "Nenhum recebimento confirmado neste mês",
      texto: "O CFO Virtual divide o dinheiro que entrou. Sem recebimento confirmado, não há o que dividir.",
      acao: `Confirme em Contas a pagar e receber o que já entrou neste mês${vencido}.` });
    return out;
  }
  if (c.resultado < 0) {
    out.push({ nivel: "critico", pilar: "caixa", titulo: `O mês fechou no vermelho: ${reais(-c.resultado)}`,
      texto: `Saíram ${reais(-c.resultado)} a mais do que entrou (já descontados os repasses aos parceiros).`,
      acao: `Adie o que não é essencial${vencido || " e antecipe o que der para receber"}.` });
  } else if (c.receber_vencido.centavos > 0) {
    out.push({ nivel: "atencao", pilar: "caixa", titulo: `${reais(c.receber_vencido.centavos)} a receber vencidos`,
      texto: `${c.receber_vencido.n === 1 ? "Uma conta a receber passou" : `${c.receber_vencido.n} contas a receber passaram`} do vencimento sem pagamento.`,
      acao: "Cobre esses clientes esta semana: cada dia de atraso é caixa que falta para os pilares." });
  }
  // Operação: o pilar que mais cresce sem ninguém ver.
  const op = p.operacao;
  const maiores = c.despesas.filter((x) => x.destino === "operacao").slice(0, 3).map((x) => `${x.categoria} (${reais(x.centavos)})`);
  if (op.real_centavos > op.meta_centavos) {
    const muito = op.real_centavos > fatia(op.meta_centavos, 12_500);
    out.push({ nivel: muito ? "critico" : "atencao", pilar: "operacao", titulo: `A operação passou da meta em ${reais(op.diferenca_centavos)}`,
      texto: `A operação levou ${reais(op.real_centavos)}${op.real_pontos !== null ? ` (${porcento(op.real_pontos)} da receita real)` : ""}; a meta é ${porcento(op.meta_pontos)} (${reais(op.meta_centavos)}).`,
      acao: maiores.length ? `Revise as maiores despesas da operação: ${maiores.join(", ")}.` : "Revise as despesas da operação deste mês." });
  } else {
    out.push({ nivel: "bom", pilar: "operacao", titulo: "A operação ficou dentro da meta",
      texto: `${reais(op.real_centavos)} de ${reais(op.meta_centavos)} (${porcento(op.meta_pontos)} da receita real).`,
      acao: "Mantenha: renegocie contratos que vencem antes de renovar no automático." });
  }
  // Lucro e retirada: primeiro o lucro, não o que sobra.
  const lu = p.lucro;
  if (lu.meta_centavos > 0 && lu.real_centavos > lu.meta_centavos) {
    out.push({ nivel: lu.real_centavos > fatia(lu.meta_centavos, 15_000) ? "critico" : "atencao", pilar: "lucro", titulo: `As retiradas passaram da meta em ${reais(lu.diferenca_centavos)}`,
      texto: `Saíram ${reais(lu.real_centavos)} de retirada e lucro; a meta deste mês é ${reais(lu.meta_centavos)} (${porcento(lu.meta_pontos)}).`,
      acao: "Segure as próximas retiradas até a receita alcançar: retirada acima da meta sai da reserva ou da operação." });
  } else if (lu.meta_centavos > 0) {
    out.push({ nivel: lu.real_centavos === 0 ? "atencao" : "bom", pilar: "lucro",
      titulo: lu.real_centavos === 0 ? `Separe ${reais(lu.meta_centavos)} de lucro e retirada` : "As retiradas estão dentro da meta",
      texto: lu.real_centavos === 0 ? `Nenhuma retirada lançada neste mês; a meta é ${porcento(lu.meta_pontos)} da receita real.` : `${reais(lu.real_centavos)} de ${reais(lu.meta_centavos)}.`,
      acao: lu.real_centavos === 0 ? "Transfira o lucro para uma conta separada logo que o dinheiro entra (o lucro sai primeiro, não do que sobra) e lance como \"Pró-labore\" ou \"Distribuição de lucros\"." : "Mantenha a retirada na data fixa do mês." });
  }
  // A reserva: o teto em meses de custo fixo.
  const r = c.reserva;
  if (r.teto === null) {
    out.push({ nivel: "atencao", pilar: "reserva", titulo: "Falta o custo fixo para calcular o teto da reserva",
      texto: "Sem despesas de operação lançadas nos últimos meses, o JOE não sabe quanto custa manter a empresa aberta.",
      acao: "Informe o custo fixo por mês em \"Ajustar metas\" (ou lance as despesas da operação)." });
  } else if (r.completa) {
    out.push({ nivel: "bom", pilar: "reserva", titulo: "A reserva está completa",
      texto: `${reais(r.atual)} guardados: ${r.meses} ${r.meses === 1 ? "mês" : "meses"} de custo fixo (${reais(r.custo_fixo ?? 0)} por mês).`,
      acao: r.excedente > 0 ? `Os ${reais(r.excedente)} da reserva deste mês vão para ${r.excedente_para === "lucro" ? "o Lucro" : "o Crescimento"}.` : "Atualize o saldo da reserva quando ele mudar." });
  } else {
    const pct = r.teto > 0 ? Math.min(100, Math.floor((r.atual * 100) / r.teto)) : 0;
    out.push({ nivel: pct < 50 ? "atencao" : "bom", pilar: "reserva", titulo: `A reserva está em ${pct}% do teto`,
      texto: `${reais(r.atual)} de ${reais(r.teto)} (${r.meses} ${r.meses === 1 ? "mês" : "meses"} de custo fixo).${r.meses_para_teto ? ` No ritmo deste mês, completa em ${r.meses_para_teto} ${r.meses_para_teto === 1 ? "mês" : "meses"}.` : ""}`,
      acao: p.reserva.meta_centavos > 0 ? `Transfira ${reais(p.reserva.meta_centavos)} para a conta da reserva e atualize o saldo em "Ajustar metas".` : "Ponha uma meta de reserva acima de 0% para começar a guardar." });
  }
  // Crescimento: o fundo da aquisição de clientes.
  const cr = p.crescimento;
  if (cr.meta_centavos > 0 && cr.real_centavos > fatia(cr.meta_centavos, 11_000)) {
    out.push({ nivel: "atencao", pilar: "crescimento", titulo: `O crescimento passou da meta em ${reais(cr.diferenca_centavos)}`,
      texto: `${reais(cr.real_centavos)} em marketing e aquisição; a meta é ${reais(cr.meta_centavos)} (${porcento(cr.meta_pontos)}).`,
      acao: "Confira quantos negócios vieram dessas campanhas no Marketing antes de manter o investimento." });
  } else if (cr.meta_centavos > 0 && cr.real_centavos < Math.floor(cr.meta_centavos / 2)) {
    out.push({ nivel: "atencao", pilar: "crescimento", titulo: `O fundo de crescimento usou ${reais(cr.real_centavos)} de ${reais(cr.meta_centavos)}`,
      texto: "Menos da metade do que a meta separa para marketing e aquisição de clientes.",
      acao: `Planeje onde investir os ${reais(cr.meta_centavos - cr.real_centavos)} que sobraram (anúncios, eventos, indicações) ou guarde no fundo para o próximo mês.` });
  } else if (cr.meta_centavos > 0) {
    out.push({ nivel: "bom", pilar: "crescimento", titulo: "O crescimento está no ritmo da meta",
      texto: `${reais(cr.real_centavos)} de ${reais(cr.meta_centavos)}.`, acao: "Acompanhe o retorno de cada campanha no Marketing." });
  }
  // Os impostos separados contra os pagos.
  if (cfg.impostos > 0 && c.impostos.pago > fatia(c.impostos.separado, 11_000)) {
    out.push({ nivel: "atencao", pilar: "impostos", titulo: `Os impostos pagos passaram do separado em ${reais(c.impostos.pago - c.impostos.separado)}`,
      texto: `Pagos ${reais(c.impostos.pago)}; separados ${reais(c.impostos.separado)} (${porcento(cfg.impostos)} da receita bruta).`,
      acao: "Confira o percentual de impostos com o seu contador e ajuste em \"Ajustar metas\"." });
  } else if (cfg.impostos === 0 && c.despesas.some((x) => x.destino_padrao === "impostos")) {
    out.push({ nivel: "atencao", pilar: "impostos", titulo: "Os impostos estão saindo da operação",
      texto: "Há impostos pagos neste mês e nenhum percentual separado para eles.",
      acao: "Informe em \"Ajustar metas\" o percentual de impostos sobre a receita (o seu contador sabe qual é)." });
  }
  return out.sort((a, b) => ORDEM[a.nivel] - ORDEM[b.nivel]);
}

// ── A "Análise do JOE" (a IA escreve por cima destes números) ────────────────
export const SISTEMA_CFO = [
  "Você é o JOE no papel de CFO VIRTUAL: um diretor financeiro sênior que fala com o dono de uma pequena ou média empresa brasileira.",
  "Use só os números recebidos; não invente valores, datas nem fatos. Valores em reais no formato R$ 1.234,56.",
  "A metodologia é a da alocação por pilares (Profit First): lucro e retirada primeiro, reserva de emergência até o teto, operação e infraestrutura, crescimento e marketing.",
  "Seja direto e prático, sem jargão e sem markdown. Não dê conselho jurídico nem contábil: para impostos, mande falar com o contador.",
  'Responda só um JSON: {"resumo": "2 ou 3 frases sobre o mês", "prioridades": ["até 3 frases curtas"], "plano": [{"acao": "o que fazer", "prazo": "esta semana | este mês | próximo mês"}], "alerta": "o maior risco em uma frase, ou vazio"}.',
].join("\n");

export function montarPedidoDoCfo(nomeDoMes: string, empresa: string, c: Cfo): string {
  const l: string[] = [`EMPRESA: ${empresa || "—"}`, `MÊS: ${nomeDoMes}`, "",
    `RECEITA BRUTA (recebimentos confirmados): ${reais(c.receita.bruta)} em ${c.receita.n} ${c.receita.n === 1 ? "recebimento" : "recebimentos"}`,
    `REPASSES A PARCEIROS: ${reais(c.receita.repasses)}`, `IMPOSTOS SEPARADOS: ${reais(c.receita.impostos)} (pagos no mês: ${reais(c.impostos.pago)})`,
    `RECEITA REAL (a que se divide): ${reais(c.receita.real)}`, `RESULTADO DO MÊS (entrou menos saiu): ${reais(c.resultado)}`, "", "PILARES (meta × realizado):"];
  for (const p of c.pilares) l.push(`- ${p.nome}: meta ${porcento(p.meta_pontos)} = ${reais(p.meta_centavos)}; realizado ${reais(p.real_centavos)}${p.real_pontos !== null ? ` (${porcento(p.real_pontos)})` : ""}`);
  const r = c.reserva;
  l.push("", `RESERVA: guardado ${reais(r.atual)}; teto ${r.teto !== null ? `${reais(r.teto)} (${r.meses} meses de custo fixo de ${reais(r.custo_fixo ?? 0)})` : "sem custo fixo conhecido"}${r.completa ? "; completa" : r.meses_para_teto ? `; completa em ${r.meses_para_teto} meses no ritmo atual` : ""}`);
  if (c.receber_vencido.centavos > 0) l.push(`A RECEBER VENCIDO: ${reais(c.receber_vencido.centavos)} (${c.receber_vencido.n})`);
  if (c.despesas.length) {
    l.push("", "MAIORES DESPESAS PAGAS:");
    for (const x of c.despesas.slice(0, 8)) l.push(`- ${x.categoria} → ${x.destino === "impostos" ? "Impostos" : NOME_DO_PILAR[x.destino]}: ${reais(x.centavos)}`);
  }
  l.push("", "DIAGNÓSTICO DAS REGRAS:");
  for (const d of c.diagnosticos) l.push(`- [${d.nivel}] ${d.titulo}. ${d.acao}`);
  return l.join("\n");
}

export type AnaliseDoCfo = { resumo: string; prioridades: string[]; plano: { acao: string; prazo: string }[]; alerta: string };
const limpo = (s: unknown, max: number) => String(s ?? "").replace(/\*\*|__|`|^#+\s*/gm, "").replace(/\s+/g, " ").trim().slice(0, max);
/** O JSON da IA, limpo (sem markdown, com limites); null se não der para ler. */
export function lerAnaliseDoCfo(raw: string): AnaliseDoCfo | null {
  let o: Record<string, unknown>;
  try { o = JSON.parse(String(raw ?? "").replace(/^```(?:json)?\s*|\s*```$/g, "").trim()); } catch { return null; }
  if (!o || typeof o !== "object") return null;
  const resumo = limpo(o.resumo, 700);
  if (!resumo) return null;
  const prioridades = (Array.isArray(o.prioridades) ? o.prioridades : []).map((x) => limpo(x, 240)).filter(Boolean).slice(0, 3);
  const plano = (Array.isArray(o.plano) ? o.plano : []).map((x) => {
    const y = (x && typeof x === "object" ? x : { acao: x }) as Record<string, unknown>;
    return { acao: limpo(y.acao, 240), prazo: limpo(y.prazo, 40) };
  }).filter((x) => x.acao).slice(0, 6);
  return { resumo, prioridades, plano, alerta: limpo(o.alerta, 300) };
}
