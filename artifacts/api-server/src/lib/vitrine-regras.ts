// ─────────────────────────────────────────────────────────────────────────────
// A vitrine dos planos (a landing, joeapp.com.br/landing) e o teste grátis do
// cadastro — sem banco.
//
// O que cada plano tem sai da MESMA matriz que trava o app (a aba Planos em
// Usuários & Acessos): mudou lá, muda no site, sem ninguém reescrever a página.
// O preço é o mesmo da cobrança (PRECO_MENSAL) e o mesmo dos cards da tela de
// Planos do app — um teste confere as três coisas juntas.
// ─────────────────────────────────────────────────────────────────────────────
import { PLANOS, NOME_PLANO, RECURSOS, planosDoRecurso, TETO_DE_NEGOCIOS_ATIVOS, type Cotas, type Matriz, type Plano, type Recurso } from "./plano-regras.ts";
import { CONVERSAS_DO_PERSONALIZADO, CONVERSAS_NO_TESTE, TOKENS_POR_CONVERSA } from "./ia-carteira-regras.ts";
import { PRECO_MENSAL, PRECO_VENDEDOR_AVULSO, PLANOS_NA_VITRINE, precoNoCiclo, vendeAvulsos } from "./cobranca-regras.ts";
import { CONFIG_PADRAO, type ConfigDosPlanos } from "./planos-config-regras.ts";

/**
 * Quem se cadastra pelo site ganha este teste, sem cartão. No fim, a empresa
 * volta sozinha ao plano contratado (o Gratuito) — ou assina pela tela de
 * Planos. É o mesmo teste por tempo que o Command Center concede à mão.
 */
// Issue #17: o Gratuito para sempre sai; o cadastro ganha 14 dias do Pro (a chave "business").
export const TESTE_DO_CADASTRO: { plano: Exclude<Plano, "free">; dias: number } = { plano: "business", dias: 14 };

/** A frase de cada plano — a mesma dos cards da tela de Planos do app. */
export const TEXTO_DOS_PLANOS: Record<Plano, { para: string; nota: string; popular?: boolean }> = {
  free: { para: "Para quem está organizando o próprio funil.", nota: "para sempre" },
  standard: { para: "Para o time operando — execução do dia a dia.", nota: "por mês, sem fidelidade", popular: true },
  pro: { para: "Para o gestor — inteligência sobre o que aconteceu e por quê.", nota: "por mês, sem fidelidade" },
  business: { para: "Para quem vive de IA — o Agente no WhatsApp e as ligações.", nota: "por mês, sem fidelidade" },
  ultra: { para: "Para quem vive de IA — o Agente no WhatsApp e as ligações.", nota: "por mês, sem fidelidade" },
};

/** A ordem em que as funcionalidades aparecem nos cards (a da aba Planos). */
export const ORDEM_DA_VITRINE: readonly Recurso[] = [
  "kanban", "contatos", "team", "agenda", "caixa", "suporte", "dashboard", "prospeccao", "propostas", "contratos", "produtos",
  "financeiro", "governanca", "marketing", "cs", "carteira", "funil", "chat", "whatsapp", "integracoes",
  "analytics_bi", "ranking", "copilot", "copilot_vivo", "b2bai",
];

export function precoDoPlano(p: Plano): number {
  return p === "free" ? 0 : PRECO_MENSAL[p];
}

/**
 * A linha de baixo da tabela do Custom sem repetir o nome que está em cima:
 * "Hub Financeiro: fluxo de caixa…" → "Fluxo de caixa…"; igual ao nome → nada.
 */
export function detalheSemONome(nome: string, detalhe: string): string {
  const d = detalhe.trim();
  if (d.toLowerCase() === nome.trim().toLowerCase()) return "";
  if (!d.toLowerCase().startsWith(nome.trim().toLowerCase())) return d;
  const resto = d.slice(nome.trim().length).trim();
  const m = /^(?:[:—–-]\s*(.+)|\((.+)\)$)/.exec(resto);
  const t = m ? (m[1] ?? m[2] ?? "").trim() : "";
  return t ? t.charAt(0).toLocaleUpperCase("pt-BR") + t.slice(1) : d;
}

export type CardDoPlano = {
  chave: Plano; nome: string; preco: number; para: string; nota: string; popular: boolean;
  /** O ano no plano anual (12 meses pelo preço de 10); 0 no Gratuito. */
  preco_anual: number;
  /** O vendedor avulso por mês, nos planos que vendem (o Standard); null nos outros. */
  avulso: number | null;
  /** Tudo o que o plano tem, na ordem da vitrine. */
  recursos: string[];
  /** "Tudo do <base>, e mais:" — só quando é verdade (o plano tem tudo o que o de baixo tem). */
  base: Plano | null;
  /** O que o card lista: o que o plano tem a mais que a base, ou tudo, quando não há base. */
  novos: string[];
  cotas: Cotas;
  /** Os tokens de IA por mês. */
  tokens: number;
  /**
   * melhorias-54 — o card pronto, linha a linha, montado da matriz e do que o
   * Master Admin escreveu no Command Center: "Tudo do <anterior>", os tokens, os
   * vendedores, o Copilot, as funcionalidades novas e as linhas livres.
   */
  /** `cota`: a linha mede uma cota (a tela põe a barra de uso no plano em vigor). */
  itens: { t: string; destaque?: boolean; cota?: "vendedores" | "reunioes" | "usuarios" | "conversas" }[];
  /** Issue #17: o plano está à venda (Essential, Pro e Scale); o Gratuito e o Standard ficam só para quem já está neles. */
  na_vitrine: boolean;
  /** Issue #17: a franquia de IA do plano, em conversas por mês (nunca tokens na tela). */
  conversas: number;
  /** O que o próximo plano tem e este não (riscado no card), até 6 linhas. */
  fora: string[];
  /** Issue #35: o plano de onde vêm as linhas de `fora` ("Vem no Pro:"), para a tela não ler o riscado como promessa. */
  fora_no: string | null;
  /** Issue #35: o teto de negócios ativos (o Gratuito); null = sem teto. */
  teto_negocios: number | null;
  /** Issue #35: as conversas de IA do teste de 14 dias, quando este é o plano do teste (rotulado à parte da franquia). */
  conversas_no_teste: number | null;
};

const fmtTokens = (n: number): string => {
  if (n >= 1_000_000) return `${(n / 1_000_000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mi`;
  if (n >= 1_000) return `${(n / 1_000).toLocaleString("pt-BR", { maximumFractionDigits: 0 })} mil`;
  return String(n);
};
const linhaLivre = (s: string): { t: string; destaque?: boolean } => (s.startsWith("*") ? { t: s.slice(1).trim(), destaque: true } : { t: s });

export function vitrineDosPlanos(matriz: Matriz, cotasPorPlano: Record<Plano, Cotas>, cfg: ConfigDosPlanos = CONFIG_PADRAO): CardDoPlano[] {
  const ordem = [...ORDEM_DA_VITRINE, ...(Object.keys(RECURSOS) as Recurso[]).filter((r) => !ORDEM_DA_VITRINE.includes(r))];
  const tem = (p: Plano) => ordem.filter((r) => planosDoRecurso(r, matriz).includes(p));
  const texto = (r: Recurso) => cfg.textos[r] ?? RECURSOS[r].nome;
  const reunioes = (n: number | null) => `${texto("copilot")} — ${n === null ? "reuniões ilimitadas" : `${n} ${n === 1 ? "reunião" : "reuniões"} por mês`}`;
  // Issue #37: a franquia do card é a MESMA que a cobrança e a Minha IA usam (os tokens do plano em conversas),
  // não a variável JOE_IA_LIMITE — foi dela que saiu o "Essential com 100 conversas" da 127.
  const ia = Object.fromEntries(PLANOS.map((p) => [p, Math.floor((cfg.tokens[p] ?? 0) / TOKENS_POR_CONVERSA)])) as Record<Plano, number>;
  // Issue #35: o Gratuito volta à vitrine como isca (não se assina: é a conta grátis); os pagos são os à venda.
  const naVitrine = (p: Plano) => p === "free" || (PLANOS_NA_VITRINE as readonly string[]).includes(p);
  return PLANOS.map((p, i) => {
    const meus = tem(p);
    // Issue #17: na vitrine, o "Tudo do <anterior>" é do plano de baixo que também está à venda.
    const anteriores = PLANOS.slice(0, i).filter((x) => !naVitrine(p) || naVitrine(x));
    const anterior = anteriores.length ? anteriores[anteriores.length - 1]! : null;
    const doAnterior = anterior ? tem(anterior) : [];
    // Com chave por plano, o de cima pode NÃO ter tudo o que o de baixo tem;
    // aí "Tudo do Standard" seria mentira, e o card lista tudo o que tem.
    const aninhado = anterior !== null && doAnterior.every((r) => meus.includes(r));
    const novos = aninhado ? meus.filter((r) => !doAnterior.includes(r)) : meus;
    const cotas = cotasPorPlano[p];
    const tokens = cfg.tokens[p] ?? 0;
    const itens: CardDoPlano["itens"] = [];
    if (aninhado) itens.push({ t: `Tudo do ${NOME_PLANO[anterior!]}` });
    const tokAnt = anterior ? (cfg.tokens[anterior] ?? 0) : 0;
    // melhorias-101: o JOE não vende tokens — os cards não falam de tokens (a IA sai pela conta de IA da empresa).
    void tokAnt;
    // Issue #17: os planos de venda limitam usuários; o lugar da Equipe só nos planos antigos.
    if (cotas.usuarios !== null && naVitrine(p)) itens.push({ t: `Até ${cotas.usuarios} ${cotas.usuarios === 1 ? "usuário" : "usuários"}`, cota: "usuarios" });
    else itens.push({ t: cotas.vendedores === null ? "Vendedores ilimitados" : `Até ${cotas.vendedores} ${cotas.vendedores === 1 ? "vendedor" : "vendedores"}`, cota: "vendedores" });
    // Reformulação PME (#17): o Standard não tem o agente de IA (a linha diz isso, em vez de "0 conversas").
    if (naVitrine(p)) itens.push((ia[p] ?? 0) > 0
      ? { t: `IA do JOE: ${(ia[p] ?? 0).toLocaleString("pt-BR")} conversas por mês`, cota: "conversas", destaque: true }
      : { t: "Sem o agente de IA", cota: "conversas" });
    // O Copilot vai com a cota: quando entra no plano, ou quando a cota muda.
    if (meus.includes("copilot")) {
      const antes = anterior && doAnterior.includes("copilot") ? cotasPorPlano[anterior].reunioes : undefined;
      if (antes === undefined || antes !== cotas.reunioes) itens.push({ t: reunioes(cotas.reunioes), cota: "reunioes", ...(antes !== undefined ? { destaque: true } : {}) });
    }
    // Issue #35: o teto do Gratuito é parte do que ele é (e o gatilho para o Starter).
    const teto = TETO_DE_NEGOCIOS_ATIVOS[p];
    if (teto !== null) itens.push({ t: `Até ${teto} negócios ativos no funil` });
    for (const r of novos) if (r !== "copilot") itens.push({ t: texto(r) });
    for (const l of cfg.planos[p]?.extras ?? []) itens.push(linhaLivre(l));
    if (p === "free" && !itens.some((x) => /follow/i.test(x.t))) itens.push({ t: "Follow-ups com lembrete na Agenda" });
    const proximos = PLANOS.slice(i + 1).filter((x) => !naVitrine(p) || naVitrine(x));
    const proximo = proximos.length ? proximos[0]! : null;
    const fora = proximo ? tem(proximo).filter((r) => !meus.includes(r)).map(texto) : [];

    const frase = cfg.planos[p]?.para ?? TEXTO_DOS_PLANOS[p].para;
    return {
      chave: p, nome: NOME_PLANO[p], preco: precoDoPlano(p), para: frase, nota: TEXTO_DOS_PLANOS[p].nota, popular: cfg.popular === p,
      preco_anual: precoNoCiclo(precoDoPlano(p), "anual"), avulso: vendeAvulsos(p) ? PRECO_VENDEDOR_AVULSO : null,
      recursos: meus.map((r) => RECURSOS[r].nome),
      base: aninhado ? anterior : null,
      novos: novos.map((r) => RECURSOS[r].nome),
      cotas,
      tokens,
      itens,
      fora: fora.slice(0, 6),
      fora_no: fora.length && proximo ? NOME_PLANO[proximo] : null,
      teto_negocios: teto,
      conversas_no_teste: p === TESTE_DO_CADASTRO.plano ? CONVERSAS_NO_TESTE : null,
      na_vitrine: naVitrine(p),
      conversas: ia[p] ?? 0,
    };
  });
}

/** O Custom na vitrine: a base, os lugares, e cada item avulso com o preço (a tabela de marcação). */
export function vitrineDoPersonalizado(
  matriz: Matriz, catalogo: Readonly<Record<string, { nome: string; preco: number; detalhe: string; recursos: readonly string[]; tokens?: number; maximo: number }>>,
  extra: { base: number; vendedores: number; avulso: number; requisitos: Readonly<Record<string, string>>; inclui: Readonly<Record<string, readonly string[]>> },
  cfg: ConfigDosPlanos = CONFIG_PADRAO,
) {
  const ordem = [...ORDEM_DA_VITRINE, ...(Object.keys(RECURSOS) as Recurso[]).filter((r) => !ORDEM_DA_VITRINE.includes(r))];
  const daBase = ordem.filter((r) => planosDoRecurso(r, matriz).includes("free") || r === "suporte");
  const pos = (k: string) => { const n = ordem.indexOf(k as Recurso); return n < 0 ? 999 : n; };
  const itens = Object.entries(catalogo)
    .filter(([k]) => k === "ia" || !daBase.includes(k as Recurso))
    .sort(([a], [b]) => (a === "ia" ? 1 : 0) - (b === "ia" ? 1 : 0) || pos(a) - pos(b))
    .map(([k, d]) => ({ chave: k, nome: d.nome, detalhe: detalheSemONome(d.nome, d.detalhe), preco: d.preco, maximo: d.maximo, tokens: d.tokens ?? 0,
      requisito: extra.requisitos[k] ?? null, inclui: [...(extra.inclui[k] ?? [])] }));
  return {
    base: extra.base, vendedores: extra.vendedores, avulso: extra.avulso,
    // Issue #35: a decisão do B5 — o Custom tem 500 conversas de IA por mês (a mesma franquia que a cobrança usa).
    conversas: CONVERSAS_DO_PERSONALIZADO,
    base_itens: daBase.map((r) => cfg.textos[r] ?? RECURSOS[r].nome),
    itens,
    // Para quem ainda lê o formato da melhorias-51 (o simulador antigo): os mesmos itens.
    modulos: itens,
  };
}
