// melhorias-82: quem é a IA para cada empresa com marca própria publicada. Fica em memória (a montagem da instrução
// de sistema em lib/gemini.ts é síncrona) e é refeita no boot, a cada 10 minutos e na hora em que a empresa salva
// a marca (lib/marca.ts). Sem banco e sem imports pesados aqui, para o lib/gemini.ts poder usar sem ciclo.
import { instrucaoDaIdentidade } from "./marca-regras";

let leitorDoDono: () => number | null = () => null;
const identidades = new Map<number, { agente: string; empresa: string | null }>();

/** O boot liga aqui o leitor da empresa da requisição (o contexto da IA, lib/ia-carteira.ts). */
export function ligarIdentidadeDaMarca(leitor: () => number | null): void {
  leitorDoDono = leitor;
}

export function guardarIdentidade(empresa: number, v: { agente: string; empresa: string | null } | null): void {
  if (v) identidades.set(empresa, v);
  else identidades.delete(empresa);
}

export function trocarIdentidades(todas: Map<number, { agente: string; empresa: string | null }>): void {
  identidades.clear();
  for (const [k, v] of todas) identidades.set(k, v);
}

/** A instrução de identidade da empresa da chamada de IA atual ("" quando não há marca publicada com agente). */
export function identidadeDaChamada(): string {
  let dono: number | null = null;
  try { dono = leitorDoDono(); } catch { dono = null; }
  const v = dono ? identidades.get(dono) : undefined;
  return v ? instrucaoDaIdentidade(v.agente, v.empresa) : "";
}
