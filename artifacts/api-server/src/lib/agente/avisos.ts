// ── Os avisos do Agente: um cérebro fora e quem respondeu no lugar ──────────
//
// O revezamento tira da fila, sem dizer nada, o provedor que falhou de um jeito
// que não passa no dia (sem crédito, cota do dia, chave recusada). Para a
// conversa não parar, é o certo; mas a pessoa escolheu "Claude" na tela, recebe
// a Gemini e nunca descobre por quê. Estas frases contam qual cérebro está fora,
// o motivo e quem respondeu. Puro: entra o que o revezamento sabe, sai texto.

import { DEFINITIVAS, type Descansos, type TipoDeFalha } from "./falhas.ts";
import { alvosDe, type Plano, type Tentativa } from "./revezamento.ts";

export type Problema = {
  provedor: string;
  rotuloChave: Plano["rotuloChave"];
  tipo: TipoDeFalha;
  /** A cota estourada é a do plano gratuito (quando o provedor disse). */
  gratuito?: boolean;
};

export type QuemRespondeu = { provedor: string; rotuloChave: Plano["rotuloChave"] };

/** Os planos que a fila vai pular agora por castigo definitivo — olhado antes de a pergunta começar. */
export function problemasGuardados(planos: readonly Plano[], d: Descansos): Problema[] {
  const out: Problema[] = [];
  for (const p of planos) {
    const c = alvosDe(p).map((a) => d.consultar(a)).find((x) => x !== undefined && DEFINITIVAS.has(x.tipo));
    if (c) out.push({ provedor: p.provedor, rotuloChave: p.rotuloChave, tipo: c.tipo });
  }
  return out;
}

/** As falhas desta pergunta que não passam no dia. */
export function problemasDasTentativas(tentativas: readonly Tentativa[]): Problema[] {
  return tentativas
    .filter((t) => DEFINITIVAS.has(t.falha.tipo))
    .map((t) => ({ provedor: t.plano.provedor, rotuloChave: t.plano.rotuloChave, tipo: t.falha.tipo, gratuito: t.falha.gratuito }));
}

function motivo(p: Problema): string | null {
  if (p.tipo === "cota-dia") {
    return p.gratuito ? "está com a cota grátis do dia esgotada" : "está sem crédito ou com a cota do dia esgotada";
  }
  if (p.tipo === "chave") return "teve a chave recusada (confira em Configurações → Sua assinatura de IA)";
  return null; // "modelo": trocar de modelo é com o JOE, não com a conta da pessoa
}

/**
 * Uma frase por cérebro (ou por chave) fora, dizendo quem respondeu no lugar.
 * `respondeu` nulo: ninguém respondeu, e a frase vai junto da mensagem de erro.
 */
export function avisosDeFora(
  problemas: readonly Problema[],
  respondeu: QuemRespondeu | null,
  nomes: Readonly<Record<string, string>>,
): string[] {
  const avisos: string[] = [];
  const vistos = new Set<string>();
  for (const p of problemas) {
    const m = motivo(p);
    if (!m) continue;
    // A mesma chave respondeu (com outro modelo): a conta está bem.
    if (respondeu !== null && respondeu.provedor === p.provedor && respondeu.rotuloChave === p.rotuloChave) continue;
    const mesmoProvedor = respondeu !== null && respondeu.provedor === p.provedor;
    const id = mesmoProvedor ? `${p.provedor}:${p.rotuloChave}` : p.provedor;
    if (vistos.has(id)) continue;
    vistos.add(id);
    const nome = nomes[p.provedor] ?? p.provedor;
    const quem = mesmoProvedor ? `A chave ${p.rotuloChave} da ${nome}` : `A ${nome}`;
    const lugar = respondeu === null ? ""
      : mesmoProvedor ? ` Respondi com a chave ${respondeu.rotuloChave}.`
      : ` Respondi com a ${nomes[respondeu.provedor] ?? respondeu.provedor}.`;
    avisos.push(`${quem} ${m}.${lugar}`);
  }
  return avisos;
}

/**
 * A mensagem de prazo certa. Quando a pergunta já gastou quase todo o tempo dela
 * nas voltas anteriores, a última chamada recebe menos que o prazo cheio, e
 * "não respondeu em 45s" seria falso: o que passou foi o tempo da pergunta.
 */
export function mensagemDePrazo(nome: string, orcamentoMs: number, prazoPorChamadaMs: number, prazoDaPerguntaMs: number): string {
  if (orcamentoMs < prazoPorChamadaMs) {
    return `A ${nome} está lenta agora e esta pergunta passou do tempo que eu espero (${prazoDaPerguntaMs / 1000}s). Tente de novo em instantes.`;
  }
  return `A ${nome} não respondeu dentro do prazo (${prazoPorChamadaMs / 1000}s por tentativa).`;
}
