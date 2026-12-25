// A sequência de e-mails (melhorias-66): as regras puras — a sequência que vem da tela (o nome e os passos: o dia e o
// modelo), a hora de cada passo (o primeiro na hora, os outros às 9h de Brasília em dia útil) e o assunto do passo que
// responde na mesma conversa (o modelo sem assunto vira "Re: <o assunto do primeiro>").
export const PASSOS_MAX = 6;
export const DIA_MAX = 60;
export const NOME_MAX = 80;
export const SEQUENCIAS_MAX = 50;
const DIA_MS = 24 * 3600_000;
const BRT = -3 * 3600_000;   // o Brasil não tem horário de verão desde 2019

export type Passo = { dia: number; modelo_id: number };

/** A sequência da tela: nome (1 a 80) e de 1 a 6 passos, com o dia (0 a 60, crescente) e um modelo da empresa. */
export function lerSequencia(b: Record<string, unknown> | null | undefined, modelos: ReadonlySet<number>): { nome: string; passos: Passo[] } | { erro: string } {
  const x = b ?? {};
  const nome = typeof x.nome === "string" ? x.nome.replace(/\s+/g, " ").trim() : "";
  if (!nome) return { erro: "Dê um nome à sequência." };
  if (nome.length > NOME_MAX) return { erro: `O nome da sequência vai até ${NOME_MAX} letras.` };
  const brutos = Array.isArray(x.passos) ? x.passos : [];
  if (!brutos.length) return { erro: "Ponha pelo menos um passo na sequência." };
  if (brutos.length > PASSOS_MAX) return { erro: `A sequência vai até ${PASSOS_MAX} passos.` };
  const passos: Passo[] = [];
  for (const [i, p] of brutos.entries()) {
    const o = (p ?? {}) as Record<string, unknown>;
    const dia = Number(o.dia), modelo = Number(o.modelo_id);
    if (!Number.isInteger(dia) || dia < 0 || dia > DIA_MAX) return { erro: `O dia do passo ${i + 1} vai de 0 a ${DIA_MAX}.` };
    if (!Number.isInteger(modelo) || !modelos.has(modelo)) return { erro: `Escolha o modelo do passo ${i + 1}.` };
    if (passos.length && dia <= passos[passos.length - 1].dia) return { erro: `O passo ${i + 1} tem de ser depois do passo ${i} (dia maior).` };
    passos.push({ dia, modelo_id: modelo });
  }
  return { nome, passos };
}

/** A hora do passo: o dia 0 sai na hora; os outros, no dia (contado do início) às 9h de Brasília — sábado e domingo
 *  passam para a segunda. Nunca antes de agora. */
export function horaDoPasso(inicio: Date, dia: number, agora = new Date()): Date {
  if (dia <= 0) return agora;
  const local = new Date(inicio.getTime() + BRT + dia * DIA_MS);
  let alvo = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 9) - BRT;
  const semana = new Date(alvo + BRT).getUTCDay();
  if (semana === 6) alvo += 2 * DIA_MS; else if (semana === 0) alvo += DIA_MS;
  return new Date(Math.max(alvo, agora.getTime()));
}

/** As horas de todos os passos, para a tela mostrar antes de começar. */
export const planoDaSequencia = (passos: Passo[], inicio: Date, agora = inicio): Date[] => passos.map((p) => horaDoPasso(inicio, p.dia, agora));

/** O assunto do passo: o do modelo; sem assunto no modelo, a resposta na mesma conversa do primeiro e-mail. */
export function assuntoDoPasso(assuntoDoModelo: string, primeiroAssunto: string | null): { assunto: string; naConversa: boolean } {
  const a = String(assuntoDoModelo ?? "").trim();
  if (a || !primeiroAssunto) return { assunto: a || "(sem assunto)", naConversa: false };
  return { assunto: /^(re|res)\s*:/i.test(primeiroAssunto) ? primeiroAssunto : `Re: ${primeiroAssunto}`, naConversa: true };
}
