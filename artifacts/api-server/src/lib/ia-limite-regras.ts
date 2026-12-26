// ─────────────────────────────────────────────────────────────────────────────
// O limite da IA do JOE por plano (melhorias-33): a inteligência da plataforma
// continua sendo o padrão, com um número de perguntas ao Agente por mês; a
// empresa que conecta a própria IA (a chave de API dela) não tem limite do JOE.
// Puro e sem imports de banco: testa em milissegundos.
// ─────────────────────────────────────────────────────────────────────────────
import type { Plano } from "./plano-regras";

/** Perguntas ao Agente por mês, com a IA da plataforma. */
// Issue #17: a franquia de IA em CONVERSAS por mês: Essencial ("pro") 500, Pro ("business") 1.500, Scale ("ultra") 3.000.
// Reformulação PME (#17): Essencial 300, Pro 1.000, Scale 2.500 conversas; o Standard não tem o agente de IA.
export const LIMITE_IA_PADRAO: Readonly<Record<Plano, number>> = { free: 0, standard: 0, pro: 300, business: 1000, ultra: 2500 };
const NOME: Readonly<Record<Plano, string>> = { free: "Gratuito", standard: "Standard", pro: "Essencial", business: "Pro", ultra: "Scale" };

/** JOE_IA_LIMITE="30,300,1000" (Gratuito, Standard, Pro) muda os números sem publicar de novo. */
export function limitesDeIa(variavel: string | undefined = process.env.JOE_IA_LIMITE): Record<Plano, number> {
  const partes = String(variavel ?? "").split(",").map((p) => Number(p.trim()));
  const ok = partes.length === 3 && partes.every((n) => Number.isInteger(n) && n >= 0);
  if (!ok) return { ...LIMITE_IA_PADRAO };
  const business = Math.max(partes[2], LIMITE_IA_PADRAO.business);
  return { free: partes[0], standard: partes[1], pro: partes[2], business, ultra: Math.max(business, LIMITE_IA_PADRAO.ultra) };
}

export type VereditoDeIa = { plano: Plano; nomeDoPlano: string; usado: number; limite: number; restante: number; esgotado: boolean };

export function vereditoDeIa(plano: Plano, usado: number, limites: Record<Plano, number> = limitesDeIa()): VereditoDeIa {
  const limite = limites[plano] ?? LIMITE_IA_PADRAO.free;
  const u = Math.max(0, Math.floor(usado || 0));
  return { plano, nomeDoPlano: NOME[plano] ?? plano, usado: u, limite, restante: Math.max(0, limite - u), esgotado: u >= limite };
}

/** O recado quando o limite acaba: o que aconteceu e os dois caminhos. */
export function recadoDoLimite(v: VereditoDeIa): string {
  return `Vocês usaram as ${v.limite.toLocaleString("pt-BR")} conversas de IA do plano ${v.nomeDoPlano} neste mês. ` +
    "Para continuar agora, contrate um pacote extra de conversas, conecte a IA da sua empresa (Configurações › Sua assinatura de IA) ou faça upgrade do plano. " +
    "O limite renova no dia 1º.";
}

/** A empresa tem IA própria? (qualquer chave cadastrada por ela) */
export function temIaPropria(row: { anthropic?: string | null; openai?: string | null; gemini?: string | null; geminiReserva?: string | null } | undefined): boolean {
  return !!row && [row.anthropic, row.openai, row.gemini, row.geminiReserva].some((c) => !!(c ?? "").trim());
}
