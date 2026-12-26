// ───────────────────────────────────────────────────────────
// O custo da IA inclusa (issue #7) — as regras puras.
//
// Cada chamada da IA da plataforma anota os tokens de entrada e de saída e o
// modelo; o preço de cada modelo (US$ por milhão de tokens) e a cotação do
// dólar ficam no Command Center. Daqui saem o custo em reais por empresa e a
// margem do mês (a mensalidade e os pacotes contra o custo da IA).
// ───────────────────────────────────────────────────────────

export type PrecoDoModelo = { entrada: number; saida: number };
export type TabelaDeCustos = { dolar: number; modelos: Record<string, PrecoDoModelo>; padrao: PrecoDoModelo };

/**
 * Os preços de saída (US$ por milhão de tokens, a tabela pública da OpenRouter e do Google em 12/2026).
 * O Command Center muda: mudou o preço do provedor, muda aqui sem publicar.
 */
export const CUSTOS_PADRAO: TabelaDeCustos = {
  dolar: 5.5,
  modelos: {
    "openai/gpt-4o-mini": { entrada: 0.15, saida: 0.6 },
    "gemini-3.6-flash": { entrada: 0.3, saida: 2.5 },
    "meta/muse-spark-1.3": { entrada: 1.25, saida: 4.25 },
  },
  padrao: { entrada: 0.3, saida: 2.5 },
};

/** O preço de um modelo: o nome exato, ou o que começa igual (gemini-3.6-flash-lite cai no gemini-3.6-flash), ou o padrão. */
export function precoDoModelo(modelo: string, t: TabelaDeCustos = CUSTOS_PADRAO): PrecoDoModelo {
  const m = String(modelo || "").toLowerCase().replace(/^models\//, "");
  if (t.modelos[m]) return t.modelos[m]!;
  const prefixo = Object.keys(t.modelos).filter((k) => m.startsWith(k) || m.endsWith("/" + k)).sort((a, b) => b.length - a.length)[0];
  return prefixo ? t.modelos[prefixo]! : t.padrao;
}

/** O custo de uma chamada, em dólar. */
export function custoUsd(o: { modelo: string; entrada: number; saida: number }, t: TabelaDeCustos = CUSTOS_PADRAO): number {
  const p = precoDoModelo(o.modelo, t);
  return (Math.max(0, o.entrada || 0) * p.entrada + Math.max(0, o.saida || 0) * p.saida) / 1_000_000;
}

const numero = (v: unknown, max: number): number | null => {
  const n = typeof v === "string" ? Number(v.replace(",", ".")) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n * 10_000) / 10_000 : null;
};

/** O que o Command Center manda: a cotação e os preços (nome do modelo → entrada e saída). */
export function lerTabelaDeCustos(v: unknown): { tabela: TabelaDeCustos; erros: string[] } {
  const erros: string[] = [];
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const tabela: TabelaDeCustos = { dolar: CUSTOS_PADRAO.dolar, modelos: { ...CUSTOS_PADRAO.modelos }, padrao: { ...CUSTOS_PADRAO.padrao } };
  if ("dolar" in o) { const d = numero(o.dolar, 100); if (d && d > 0) tabela.dolar = d; else erros.push("A cotação do dólar: um número maior que zero."); }
  const preco = (x: unknown, nome: string): PrecoDoModelo | null => {
    const p = x && typeof x === "object" ? (x as Record<string, unknown>) : {};
    const e = numero(p.entrada, 1000), s = numero(p.saida, 1000);
    if (e === null || s === null) { erros.push(`${nome}: o preço de entrada e o de saída, em US$ por milhão de tokens (de 0 a 1.000).`); return null; }
    return { entrada: e, saida: s };
  };
  if ("padrao" in o) { const p = preco(o.padrao, "O modelo padrão"); if (p) tabela.padrao = p; }
  if (o.modelos && typeof o.modelos === "object") {
    tabela.modelos = {};
    for (const [k, x] of Object.entries(o.modelos as Record<string, unknown>)) {
      const nome = k.trim().toLowerCase().slice(0, 120);
      if (!nome) continue;
      const p = preco(x, nome);
      if (p) tabela.modelos[nome] = p;
    }
  }
  return { tabela, erros };
}

export type LinhaDeMargem = {
  empresa: number; nome: string; plano: string;
  conversas: number; franquia: number; pacotes: number;
  custo: number; mensalidade: number; receitaPacotes: number; margem: number;
  /** Consome mais do que paga (custo da IA acima da mensalidade e dos pacotes do mês). */
  noPrejuizo: boolean;
};

/** A margem de IA do mês de uma empresa: o que ela paga (mensalidade e pacotes) menos o custo da IA, em reais. */
export function margemDoMes(o: { custoUsd: number; dolar: number; mensalidade: number; receitaPacotes: number }): { custo: number; margem: number; noPrejuizo: boolean } {
  const custo = Math.round(o.custoUsd * o.dolar * 100) / 100;
  const margem = Math.round((o.mensalidade + o.receitaPacotes - custo) * 100) / 100;
  return { custo, margem, noPrejuizo: custo > o.mensalidade + o.receitaPacotes };
}
