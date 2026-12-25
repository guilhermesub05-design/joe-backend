// ─────────────────────────────────────────────────────────────────────────────
// Revezamento: com quem falar, em que ordem, e quando desistir
//
// Antes, uma pergunta ao JOE AI era UMA chamada: o primeiro provedor da fila,
// o modelo padrão, a chave principal. Se o Google respondesse "alta demanda"
// (503) ou "limite por minuto" (429), a tela mostrava o erro — embora houvesse
// uma chave reserva cadastrada e outros modelos Gemini livres na mesma chave.
//
// Agora cada pergunta tem PLANOS (provedor × modelo × chave) e um orçamento de
// tempo. A regra, curta:
//
//  · Sobrecarga (503) e cota são do PAR chave × modelo: tenta o mesmo modelo
//    com a chave reserva, depois outro modelo. A primeira versão tratava 503
//    como problema do modelo inteiro; o diagnóstico de 28/09, com as chaves de
//    verdade, desmentiu: gemini-3.5-flash dava 503 na chave principal e
//    respondia na reserva, e o 3.8 fazia o contrário. O Google corta por
//    projeto, principalmente no plano gratuito.
//    Vale mesmo quando o 503 demora: às 20:01 de 28/09 o 3.5-flash levou 17 s
//    para recusar na chave principal, enquanto a reserva tinha respondido com
//    ele segundos antes. Uma versão intermediária tratava 503 lento como "o
//    modelo inteiro lotado" e pulou justamente a chave que funcionava.
//  · Prazo estourado e modelo inexistente são do MODELO: pula os outros planos
//    com o mesmo modelo. Esperar mais 45 s pelo mesmo modelo mudo não ajuda.
//  · Chave recusada é da CHAVE: pula todos os planos com ela.
//  · Requisição recusada (400) é defeito NOSSO: para na hora. Repetir em três
//    contas só esconderia o defeito, e gastaria nas três.
//  · Terminada a primeira volta, só se repete o que é passageiro, e só se der
//    tempo de esperar o que o provedor pediu.
//
// Os modelos reserva não precisam existir na fila de saída: `maisModelos` é
// consultado uma vez por provedor, só quando trocar de modelo ajuda — o caminho
// feliz não gasta nem uma requisição a mais.
//
// Puro: o fetch, o relógio e o sono chegam de fora, e os testes simulam os
// três sem rede e sem esperar de verdade.
// ─────────────────────────────────────────────────────────────────────────────

import {
  DEFINITIVAS,
  PASSAGEIRAS,
  tempoDeDescanso,
  type Descansos,
  type Falha,
  type TipoDeFalha,
} from "./falhas.ts";

export type Plano = {
  provedor: string;
  modelo: string;
  /** A chave de verdade. Nunca vai para log nem para mensagem. */
  chave: string;
  /** Impressão curta da chave (hash) — é ela que identifica a chave nos castigos. */
  idChave: string;
  rotuloChave: "principal" | "reserva";
};

export type Tentativa = { plano: Plano; falha: Falha; ms: number };

/** Erro que saiu do revezamento: carrega a falha do primeiro plano e tudo que foi tentado. */
export type ErroRevezado = Error & { falha?: Falha; tentativas?: Tentativa[] };

/** Tempo total de uma chamada ao modelo, contando trocas e esperas. */
export const ORCAMENTO_MS = 55_000;
/** Prazo de UMA requisição. O 503 que motivou isto chegou em 23 s. */
export const PRAZO_POR_CHAMADA_MS = 45_000;
const MIN_PARA_TENTAR_MS = 4_000;
/** Espera máxima entre voltas. Mais que isto, a pessoa já desistiu da tela. */
const MAX_ESPERA_MS = 20_000;
const MAX_VOLTAS_DE_TENTATIVA = 3;
const MAX_TENTATIVAS = 8;
/** Espera antes da 2ª e da 3ª volta, quando o provedor não disse quanto. */
const ESPERA_PADRAO = [0, 2_000, 6_000];

/** Sobrecarga e cota do Google são por modelo: outro modelo resolve. */
const TROCAR_DE_MODELO_AJUDA: ReadonlySet<TipoDeFalha> = new Set<TipoDeFalha>([
  "sobrecarga", "cota-minuto", "cota-dia", "modelo", "tempo",
]);

export function alvosDe(p: Plano): string[] {
  return [
    `provedor:${p.provedor}`,
    `chave:${p.idChave}`,
    `modelo:${p.provedor}:${p.modelo}`,
    `par:${p.idChave}:${p.modelo}`,
  ];
}

/** O que a falha põe de castigo: o provedor, a chave, o modelo — ou só o par. */
export function alvoDaFalha(p: Plano, f: Falha): string {
  switch (f.tipo) {
    case "tempo":
    case "modelo":
      return `modelo:${p.provedor}:${p.modelo}`;
    case "chave":
      return `chave:${p.idChave}`;
    case "rede":
      return `provedor:${p.provedor}`;
    default:
      return `par:${p.idChave}:${p.modelo}`;
  }
}

function castigosDe(p: Plano, d: Descansos): { resta: number; tipo: TipoDeFalha }[] {
  return alvosDe(p)
    .map((a) => d.consultar(a))
    .filter((c): c is { resta: number; tipo: TipoDeFalha } => Boolean(c));
}

/**
 * A ordem no começo de uma pergunta.
 *
 * Castigo definitivo (chave recusada, cota do dia, modelo inexistente) tira o
 * plano da fila; castigo passageiro (sobrecarga, limite por minuto) só manda
 * para o fim. Se TUDO estiver de castigo, tenta na ordem original: uma
 * resposta nova do provedor vale mais que uma recusa lembrada — alguém pode
 * ter ativado o faturamento cinco minutos atrás.
 */
export function ordenar(planos: readonly Plano[], d: Descansos): Plano[] {
  const livres: Plano[] = [];
  const descansando: Plano[] = [];
  for (const p of planos) {
    const castigos = castigosDe(p, d);
    if (castigos.some((c) => DEFINITIVAS.has(c.tipo))) continue;
    (castigos.length ? descansando : livres).push(p);
  }
  const fila = [...livres, ...descansando];
  return fila.length ? fila : [...planos];
}

/** Os planos de um modelo reserva: um por chave já em uso naquele provedor. */
export function planosDeReserva(fila: readonly Plano[], provedor: string, modelos: readonly string[]): Plano[] {
  const chaves: Plano[] = [];
  for (const p of fila) {
    if (p.provedor === provedor && !chaves.some((c) => c.idChave === p.idChave)) chaves.push(p);
  }
  const novos: Plano[] = [];
  for (const modelo of modelos) {
    if (fila.some((p) => p.provedor === provedor && p.modelo === modelo)) continue;
    for (const c of chaves) novos.push({ ...c, modelo });
  }
  return novos;
}

function inserirDepoisDoProvedor(lista: Plano[], provedor: string, novos: Plano[]): void {
  let ultimo = -1;
  lista.forEach((p, i) => { if (p.provedor === provedor) ultimo = i; });
  lista.splice(ultimo + 1, 0, ...novos);
}

function comTentativas(err: unknown, tentativas: Tentativa[], falha?: Falha): ErroRevezado {
  const e = (err instanceof Error ? err : new Error(String(err))) as ErroRevezado;
  e.tentativas = [...tentativas];
  if (falha && !e.falha) e.falha = falha;
  return e;
}

export async function revezar<T>(o: {
  planos: readonly Plano[];
  chamar: (p: Plano, prazoMs: number) => Promise<T>;
  /** Lê a Falha de um erro lançado por `chamar`. */
  falhaDe: (err: unknown) => Falha;
  descansos: Descansos;
  /** Modelos reserva do provedor — consultado no máximo uma vez por provedor. */
  maisModelos?: (p: Plano) => Promise<string[]>;
  aoFalhar?: (t: Tentativa) => void;
  aoEsperar?: (ms: number, motivo: TipoDeFalha) => void;
  agora?: () => number;
  dormir?: (ms: number) => Promise<void>;
  orcamentoMs?: number;
  prazoPorChamadaMs?: number;
}): Promise<{ resultado: T; plano: Plano; tentativas: Tentativa[] }> {
  const agora = o.agora ?? Date.now;
  const dormir = o.dormir ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const orcamento = o.orcamentoMs ?? ORCAMENTO_MS;
  const prazo = o.prazoPorChamadaMs ?? PRAZO_POR_CHAMADA_MS;
  const inicio = agora();
  const fila = ordenar(o.planos, o.descansos);
  const tentativas: Tentativa[] = [];
  const jaPediuModelos = new Set<string>();
  let primeiroErro: unknown = null;
  let primeiraFalha: Falha | undefined;
  let falhasDaVolta = new Map<Plano, Falha>();

  for (let volta = 0; volta < MAX_VOLTAS_DE_TENTATIVA; volta++) {
    let candidatos: Plano[] = fila;
    if (volta > 0) {
      candidatos = fila.filter((p) => {
        const f = falhasDaVolta.get(p);
        return f !== undefined && PASSAGEIRAS.has(f.tipo);
      });
      if (!candidatos.length) break;
      const esperas = candidatos.map((p) => falhasDaVolta.get(p)?.esperarMs ?? ESPERA_PADRAO[volta] ?? 6_000);
      const espera = Math.min(...esperas);
      if (espera > MAX_ESPERA_MS) break;
      if (agora() - inicio + espera + MIN_PARA_TENTAR_MS > orcamento) break;
      const motivo = falhasDaVolta.get(candidatos[esperas.indexOf(espera)])?.tipo ?? "sobrecarga";
      o.aoEsperar?.(espera, motivo);
      await dormir(espera);
    }

    const bloqueados = new Set<string>();
    const falhasDestaVolta = new Map<Plano, Falha>();
    // `candidatos` pode crescer durante o laço (modelos reserva entram no meio).
    for (let i = 0; i < candidatos.length; i++) {
      const p = candidatos[i];
      if (alvosDe(p).some((a) => bloqueados.has(a))) continue;
      if (tentativas.length >= MAX_TENTATIVAS) break;
      const resta = orcamento - (agora() - inicio);
      if (resta < MIN_PARA_TENTAR_MS) break;
      const t0 = agora();
      try {
        const resultado = await o.chamar(p, Math.min(prazo, resta));
        // Respondeu: o que estava de castigo neste plano já não vale.
        for (const a of alvosDe(p)) o.descansos.liberar(a);
        return { resultado, plano: p, tentativas };
      } catch (err) {
        const falha = o.falhaDe(err);
        const t: Tentativa = { plano: p, falha, ms: agora() - t0 };
        tentativas.push(t);
        if (primeiroErro === null) {
          primeiroErro = err;
          primeiraFalha = falha;
        }
        o.aoFalhar?.(t);
        if (falha.tipo === "requisicao") throw comTentativas(err, tentativas, falha);

        const alvo = alvoDaFalha(p, falha);
        o.descansos.marcar(alvo, tempoDeDescanso(falha), falha.tipo);
        bloqueados.add(alvo);
        falhasDestaVolta.set(p, falha);

        // Só pergunta pelos modelos reserva quando ACABARAM as opções deste
        // provedor nesta volta. Com a outra chave ainda por tentar, listar
        // modelos é uma requisição a mais no caminho que costuma dar certo.
        const aindaHaNoProvedor = candidatos.slice(i + 1)
          .some((q) => q.provedor === p.provedor && !alvosDe(q).some((a) => bloqueados.has(a)));
        if (o.maisModelos && TROCAR_DE_MODELO_AJUDA.has(falha.tipo) && !jaPediuModelos.has(p.provedor) && !aindaHaNoProvedor) {
          jaPediuModelos.add(p.provedor);
          const extras = await o.maisModelos(p).catch(() => [] as string[]);
          const novos = planosDeReserva(fila, p.provedor, extras)
            .filter((n) => !castigosDe(n, o.descansos).some((c) => DEFINITIVAS.has(c.tipo)));
          if (novos.length) {
            inserirDepoisDoProvedor(fila, p.provedor, novos);
            if (candidatos !== fila) inserirDepoisDoProvedor(candidatos, p.provedor, novos);
          }
        }
      }
    }
    falhasDaVolta = falhasDestaVolta;
  }

  throw comTentativas(primeiroErro ?? new Error("Nenhum provedor de IA respondeu."), tentativas, primeiraFalha);
}
