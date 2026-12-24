// ─────────────────────────────────────────────────────────────────────────────
// Um dono só para o WhatsApp — a eleição pelo banco e o repasse dos pedidos
// (as regras, puras e testadas, estão em processos-regras.ts)
//
//   · A ELEIÇÃO. Cada processo, de 10 em 10 s: dá sinal de vida (tabela
//     processos), tenta renovar ou pegar a vez do seu grupo (processo_dono)
//     e confere quem é o dono. O grupo são os processos da mesma máquina e da
//     mesma pasta de sessões do WhatsApp — o JOE do computador de alguém,
//     ligado no banco de produção, é outro grupo e nunca disputa a vez com o
//     site. Quem pega a vez abre o WhatsApp (resumeWppSessions); quem perde,
//     fecha (largarTodasAsSessoes).
//
//   · O REPASSE. O dono abre uma porta interna só da máquina (127.0.0.1, porta
//     sorteada) e grava no banco a porta e um token sorteado. Os outros
//     processos repassam para ele os pedidos da API e do tempo real, com o
//     token num cabeçalho; o dono só aceita na porta interna quem traz o token
//     dele. A porta interna entrega a conexão ao MESMO servidor HTTP — o dono
//     atende o pedido repassado exatamente como atenderia um de fora.
//
//   · NADA É REPASSADO SEM TESTE. Na Hostinger a porta interna de um processo
//     não é alcançável pelo outro (a conexão nunca volta) — e o primeiro
//     melhorias-8 deixava o pedido preso esperando. Agora o processo testa a
//     porta do dono (1,5 s no máximo) antes de repassar qualquer coisa, e um
//     repasse que não conecta em 1,5 s desiste e atende ali mesmo. Sem
//     repasse: cada processo atende o que recebe; o que precisa da conexão do
//     WhatsApp na mão volta com "tente de novo" (o navegador repete, e a
//     hospedagem manda para o processo livre — quase sempre o dono); o estado
//     do WhatsApp e o conectar/desconectar passam pelo banco
//     (whatsapp-ponte.ts); e a vez vai depressa para quem recebe a maior parte
//     dos pedidos.
//
//   · SEM ELEIÇÃO (JOE_ELEICAO=desligada, ou sem banco configurado), todo
//     processo é dono — o comportamento de antes.
// ─────────────────────────────────────────────────────────────────────────────
import http, { type IncomingMessage, type ServerResponse, type Server as ServidorHttp } from "node:http";
import net from "node:net";
import os from "node:os";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import type { Duplex } from "node:stream";
import { isDatabaseConfigured, pool } from "@workspace/db";
import { logger } from "./logger";
import { garantirTabelasDosProcessos } from "./ensure-schema";
import {
  CAB_OUTRO_PROCESSO, CAB_SALTOS, CAB_TOKEN, SALTOS_MAX, cabecalhosDaResposta, cabecalhosDoRepasse, caminhoDoDono,
  devePassarAVez, donoMorto, eleicaoLigada, motivoDaFalhaDoRepasse, motivoParaPedirAVez, pedidosPorMinuto,
  podeRepetir, prazosDoAmbiente, precisaDoDono, precisaTestar, repasseLiberado, retratoDosProcessos,
  saltosDoPedido, temCorpo, type DonoVisto, type EstadoDoRepasse, type LinhaDoProcesso,
} from "./processos-regras";

// ── Quem é este processo ─────────────────────────────────────────────────────
const PRAZOS = prazosDoAmbiente(process.env);
const LIGADA = eleicaoLigada(process.env) && isDatabaseConfigured;
const HOST = (() => { try { return os.hostname() || "sem-nome"; } catch { return "sem-nome"; } })();
const PID = process.pid;
const INSTANCIA = `${HOST}:${PID}:${randomBytes(4).toString("hex")}`;
const TOKEN = randomBytes(24).toString("base64url");
const TOKEN_BUF = Buffer.from(TOKEN);
const INICIO = performance.now();

/**
 * A versão é o instante da compilação: o build.mjs grava JOE_CONSTRUIDO_EM no
 * bundle. Sem ela (código rodando sem compilar), a data do arquivo. JOE_VERSAO
 * só existe para os testes simularem um deploy.
 */
function versaoDestaCompilacao(): string {
  const teste = process.env.JOE_VERSAO?.trim();
  if (teste) return teste;
  const gravada = process.env.JOE_CONSTRUIDO_EM;
  if (gravada) return gravada;
  try { return new Date(statSync(fileURLToPath(import.meta.url)).mtimeMs).toISOString(); } catch { return "desconhecida"; }
}
export const VERSAO = versaoDestaCompilacao();

let grupo = "";
let portaInterna: number | null = null;
let iniciado = false;
let parado = false;
/**
 * A rede de segurança: se a eleição não consegue NEM COMEÇAR por um defeito
 * do banco (sem permissão para criar as tabelas, banco só de leitura), este
 * processo volta ao comportamento de antes — cuida do WhatsApp sozinho — em
 * vez de deixar o WhatsApp parado para sempre. Avisa no log como erro (o que
 * dispara o alerta de falhas).
 */
let semEleicao = false;
let jaFalouComOBanco = false;
const eleicaoAtiva = (): boolean => LIGADA && !semEleicao;

// ── O estado da vez ──────────────────────────────────────────────────────────
let souDonoAgora = false;
/** Quando (performance.now) começou a última renovação que deu certo: o dono confia em si até validadeMs depois. */
let renovadoEm = -Infinity;
let donoDesdeMs: number | null = null;
let donoAteMs: number | null = null;
/** Depois de uma troca, ciclos rápidos até este instante (performance.now). */
let rapidoAte = 0;
type Alvo = { instancia: string; pid: number; host: string; porta: number; token: string };
let donoConhecido: (DonoVisto & { token: string | null; validoAteLocal: number; marcador: boolean }) | null = null;
const contas = { externas: 0, repassadas: 0, recebidas: 0 };
let ultimaExternaMs: number | null = null;
/** A última vez que a porta interna de um dono recusou conexão (para a prova de dono morto). */
let recusa: { instancia: string; em: number } | null = null;
/**
 * A porta que o dono publica. JOE_TESTE_PORTA_PUBLICADA existe só para os
 * testes imitarem a Hostinger: publica uma porta que aceita a conexão e nunca
 * responde, como a porta interna que um processo de lá não alcança.
 */
function portaPublicada(): number | null {
  const teste = Number(process.env.JOE_TESTE_PORTA_PUBLICADA);
  return Number.isInteger(teste) && teste > 0 && portaInterna !== null ? teste : portaInterna;
}
/** O teste da porta interna do dono atual: só com ele aprovado algo é repassado. */
let repasse: EstadoDoRepasse | null = null;
/** Este processo enxerga o mesmo disco que o dono? (o marcador que o dono grava na pasta de sessões) */
let disco: string | null = null;
/** De qual dono é o `disco` acima (o dono mudou: ainda não sei). */
let discoDe: string | null = null;
/** Sendo o dono: consegui gravar o marcador? (os outros só concluem "outro disco" se eu gravei) */
let marcadorGravado = false;
let pastaDoMarcador: string | null = null;
const MARCADOR = ".dono-do-whatsapp";
const SONDA = "/__joe/sonda";
/** Pedidos que voltaram com "tente de novo" (precisavam do dono e não havia repasse). */
let devolvidas = 0;
/** O contador de pedidos de fora, amostrado a cada ciclo: deste processo e do dono (para o ritmo). */
const amostrasMinhas: { t: number; n: number }[] = [];
let amostrasDoDono: { instancia: string; a: { t: number; n: number }[] } = { instancia: "", a: [] };
const guardarAmostra = (lista: { t: number; n: number }[], n: number) => {
  const agora = performance.now();
  lista.push({ t: agora, n });
  while (lista.length && lista[0]!.t < agora - 2 * PRAZOS.semRepasseMs) lista.shift();
};

type Retorno = { aoAssumir?: () => Promise<unknown> | unknown; aoLargar?: (o: { salvar: boolean }) => Promise<unknown> | unknown };
let ganchos: Retorno = {};

/** O nome deste processo na eleição (máquina:pid:sorteio) — não é segredo. */
export function instanciaDesteProcesso(): string { return INSTANCIA; }
/** O grupo deste processo (a máquina e a pasta de sessões); null antes de iniciarProcessos. */
export function grupoDesteProcesso(): string | null { return grupo || null; }

/** Este processo é quem cuida do WhatsApp e das rotinas agora? */
export function souDono(): boolean {
  if (!eleicaoAtiva()) return true;
  return souDonoAgora && performance.now() < renovadoEm + PRAZOS.validadeMs;
}

export function modoDaEleicao(): "ligada" | "desligada" | "sem banco" | "parada por erro" {
  if (!isDatabaseConfigured) return "sem banco";
  if (semEleicao) return "parada por erro";
  return LIGADA ? "ligada" : "desligada";
}

/** Para as rotinas: roda só no dono (em todos, sem eleição). */
export function soNoDono(nome: string): boolean {
  if (souDono()) return true;
  logger.debug({ rotina: nome }, "[processos] rotina fica com o dono");
  return false;
}

// ── As transições, uma de cada vez ───────────────────────────────────────────
let fila: Promise<void> = Promise.resolve();
function emSerie(fazer: () => Promise<void>): Promise<void> {
  const p = fila.then(fazer).catch((err) => { logger.error({ err }, "[processos] falha numa troca de dono"); });
  fila = p;
  return p;
}

function assumir(motivo: string): Promise<void> {
  return emSerie(async () => {
    if (souDonoAgora || parado) return;
    souDonoAgora = true;
    donoDesdeMs = performance.now();
    donoAteMs = null;
    logger.info({ pid: PID, versao: VERSAO, motivo }, "[processos] este processo agora é o dono do WhatsApp e das rotinas");
    // O marcador na pasta de sessões: quem enxergar este arquivo com o nome
    // deste processo está no MESMO disco (o Command Center mostra).
    marcadorGravado = false;
    if (pastaDoMarcador) { try { writeFileSync(path.join(pastaDoMarcador, MARCADOR), INSTANCIA); marcadorGravado = true; } catch { /* pasta sem escrita: fica sem o diagnóstico */ } }
    // A retomada corre por fora: a renovação da vez não pode esperar o WhatsApp
    // de todas as empresas conectar. Se a vez cair no meio, a própria sessão
    // percebe (startWppSession só abre no dono).
    const fazer = ganchos.aoAssumir;
    if (fazer) void Promise.resolve().then(fazer).catch((err) => logger.error({ err }, "[processos] falha ao retomar o WhatsApp como dono"));
  });
}

/**
 * Deixa de ser o dono. `salvar`: ainda com a vez na mão (passou a vez, ou o
 * processo vai ser desligado) — grava as conversas antes de fechar. Sem a vez
 * garantida (não renovou a tempo; outro pode já ter assumido), fecha sem
 * gravar: gravar agora poderia escrever por cima do que o dono novo já gravou.
 * `liberar`: devolve a vez no banco na hora, sem esperar vencer.
 */
function largar(motivo: string, o: { salvar: boolean; liberar: boolean }): Promise<void> {
  return emSerie(async () => {
    if (!souDonoAgora) return;
    logger.info({ pid: PID, motivo }, "[processos] este processo deixa de ser o dono do WhatsApp");
    if (o.salvar) {
      try { await ganchos.aoLargar?.({ salvar: true }); } catch (err) { logger.error({ err }, "[processos] falha ao fechar o WhatsApp"); }
      souDonoAgora = false;
    } else {
      souDonoAgora = false;
      try { await ganchos.aoLargar?.({ salvar: false }); } catch (err) { logger.error({ err }, "[processos] falha ao fechar o WhatsApp"); }
    }
    donoAteMs = performance.now();
    rapidoAte = performance.now() + 20 * PRAZOS.cicloRapidoMs;
    donoConhecido = null;
    if (o.liberar && LIGADA) {
      try {
        await pool.query(`UPDATE "processo_dono" SET "ate" = now() - interval '1 second' WHERE "grupo" = $1 AND "instancia" = $2`, [grupo, INSTANCIA]);
      } catch (err) {
        logger.warn({ msg: (err as Error)?.message }, "[processos] não consegui devolver a vez no banco — ela vence sozinha em instantes");
      }
    }
  });
}

// ── O ciclo ──────────────────────────────────────────────────────────────────
const ms = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const idade = (inicio: number | null): number | null => (inicio === null ? null : Math.max(0, performance.now() - inicio));

let tabelasProntas = false;
let falhasSeguidas = 0;
let rodando = false;
let deNovo = false;
let relogio: NodeJS.Timeout | null = null;
let limpezaEm = 0;

async function sinalDeVida(): Promise<void> {
  await pool.query(
    `INSERT INTO "processos" ("instancia", "grupo", "pid", "host", "versao", "iniciado_em", "visto_em", "dono", "dono_desde", "dono_ate",
       "externas", "repassadas", "recebidas", "ultima_externa", "memoria_mb", "porta_interna", "encerrado_em", "motivo", "diagnostico")
     VALUES ($1, $2, $3, $4, $5, now() - make_interval(secs => $6::float8 / 1000), now(), $7,
       CASE WHEN $8::float8 IS NULL THEN NULL ELSE now() - make_interval(secs => $8::float8 / 1000) END,
       CASE WHEN $9::float8 IS NULL THEN NULL ELSE now() - make_interval(secs => $9::float8 / 1000) END,
       $10, $11, $12,
       CASE WHEN $13::float8 IS NULL THEN NULL ELSE now() - make_interval(secs => $13::float8 / 1000) END,
       $14, $15, NULL, NULL, $16::jsonb)
     ON CONFLICT ("instancia") DO UPDATE SET
       "diagnostico" = EXCLUDED."diagnostico",
       "visto_em" = now(), "dono" = EXCLUDED."dono", "dono_desde" = EXCLUDED."dono_desde", "dono_ate" = EXCLUDED."dono_ate",
       "externas" = EXCLUDED."externas", "repassadas" = EXCLUDED."repassadas", "recebidas" = EXCLUDED."recebidas",
       "ultima_externa" = EXCLUDED."ultima_externa", "memoria_mb" = EXCLUDED."memoria_mb", "porta_interna" = EXCLUDED."porta_interna",
       "grupo" = EXCLUDED."grupo"`,
    [
      INSTANCIA, grupo, PID, HOST, VERSAO, performance.now() - INICIO, souDono(),
      idade(donoDesdeMs), idade(donoAteMs),
      contas.externas, contas.repassadas, contas.recebidas,
      ultimaExternaMs === null ? null : Math.max(0, Date.now() - ultimaExternaMs),
      Math.round(process.memoryUsage().rss / 1_048_576), portaInterna !== null,
      JSON.stringify(diagnostico()),
    ],
  );
}

/** O que este processo descobriu sobre a hospedagem (o dono não repassa: nada a dizer). */
function diagnostico(): { repasse: string | null; disco: string | null; devolvidas: number; marcador?: boolean } | null {
  // O dono diz se gravou o marcador na pasta de sessões: é o que deixa os
  // outros concluírem "outro disco" quando não o enxergam.
  if (souDonoAgora) return marcadorGravado || devolvidas ? { repasse: null, disco: null, devolvidas, marcador: marcadorGravado } : null;
  const r = repasse;
  const rotulo = !r ? null : r.estado === "ok" ? "ok" : r.estado === "testando" ? "testando" : motivoDaFalhaDoRepasse(r.erro);
  return { repasse: rotulo, disco, devolvidas };
}

/** Renova a vez (sou o dono) ou pega a vez (venceu, e ninguém mais pediu antes). Devolve null se o dono é outro. */
async function renovarOuPegar(): Promise<{ pedidoPor: string | null; pedidoHaMs: number | null; pedinteVistoHaMs: number | null } | null> {
  const { rows } = await pool.query(
    // "porta"/"token" ficam vazias de propósito: são as que a versão anterior
    // lê, e ela repassava sem testar a porta (onde a porta não responde, como
    // na Hostinger, o pedido ficava preso). A desta versão vai nas _repasse.
    `INSERT INTO "processo_dono" ("grupo", "instancia", "pid", "host", "versao", "porta", "token", "porta_repasse", "token_repasse", "desde", "ate")
     VALUES ($1, $2, $3, $4, $5, NULL, NULL, $6, $7, now(), now() + make_interval(secs => $8::float8 / 1000))
     ON CONFLICT ("grupo") DO UPDATE SET
       "instancia" = EXCLUDED."instancia", "pid" = EXCLUDED."pid", "host" = EXCLUDED."host", "versao" = EXCLUDED."versao",
       "porta" = NULL, "token" = NULL, "porta_repasse" = EXCLUDED."porta_repasse", "token_repasse" = EXCLUDED."token_repasse", "ate" = EXCLUDED."ate",
       "desde" = CASE WHEN "processo_dono"."instancia" = EXCLUDED."instancia" THEN "processo_dono"."desde" ELSE now() END,
       "pedido_por" = CASE WHEN "processo_dono"."instancia" = EXCLUDED."instancia" THEN "processo_dono"."pedido_por" ELSE NULL END,
       "pedido_em" = CASE WHEN "processo_dono"."instancia" = EXCLUDED."instancia" THEN "processo_dono"."pedido_em" ELSE NULL END
     WHERE ("processo_dono"."instancia" = EXCLUDED."instancia" AND "processo_dono"."ate" >= now())
        OR ("processo_dono"."ate" < now()
            AND ("processo_dono"."pedido_por" IS NULL OR "processo_dono"."pedido_por" = EXCLUDED."instancia"
                 OR "processo_dono"."pedido_em" < now() - make_interval(secs => $9::float8 / 1000)))
     RETURNING "pedido_por",
       (extract(epoch from (now() - "pedido_em")) * 1000)::float8 AS "pedido_ha_ms",
       (SELECT (extract(epoch from (now() - p."visto_em")) * 1000)::float8 FROM "processos" p WHERE p."instancia" = "processo_dono"."pedido_por") AS "pedinte_visto_ha_ms"`,
    [grupo, INSTANCIA, PID, HOST, VERSAO, portaPublicada(), portaInterna === null ? null : TOKEN, PRAZOS.mandatoMs, PRAZOS.pedidoValeMs],
  );
  const r = rows[0] as Record<string, unknown> | undefined;
  if (!r) return null;
  return { pedidoPor: (r.pedido_por as string | null) ?? null, pedidoHaMs: ms(r.pedido_ha_ms), pedinteVistoHaMs: ms(r.pedinte_visto_ha_ms) };
}

async function lerODono(): Promise<void> {
  const inicio = performance.now();
  const { rows } = await pool.query(
    `SELECT d."instancia", d."pid", d."host", d."versao", d."porta_repasse" AS "porta", d."token_repasse" AS "token",
       (extract(epoch from (d."ate" - now())) * 1000)::float8 AS "restante_ms",
       (extract(epoch from (now() - d."desde")) * 1000)::float8 AS "dono_ha_ms",
       (extract(epoch from (now() - p."ultima_externa")) * 1000)::float8 AS "externa_ha_ms",
       (extract(epoch from (now() - p."visto_em")) * 1000)::float8 AS "visto_ha_ms",
       p."externas" AS "externas_dono", p."diagnostico"->>'marcador' AS "marcador_dono"
     FROM "processo_dono" d LEFT JOIN "processos" p ON p."instancia" = d."instancia"
     WHERE d."grupo" = $1`,
    [grupo],
  );
  const r = rows[0] as Record<string, unknown> | undefined;
  if (!r) { donoConhecido = null; return; }
  const restanteMs = Number(r.restante_ms);
  donoConhecido = {
    instancia: String(r.instancia), pid: Number(r.pid), host: String(r.host), versao: String(r.versao),
    porta: r.porta === null || r.porta === undefined ? null : Number(r.porta),
    token: (r.token as string | null) ?? null,
    restanteMs, donoHaMs: Number(r.dono_ha_ms), externaHaMs: ms(r.externa_ha_ms), vistoHaMs: ms(r.visto_ha_ms),
    validoAteLocal: inicio + restanteMs,
    marcador: r.marcador_dono === "true",
  };
  if (amostrasDoDono.instancia !== donoConhecido.instancia) amostrasDoDono = { instancia: donoConhecido.instancia, a: [] };
  if (r.externas_dono !== null && r.externas_dono !== undefined) guardarAmostra(amostrasDoDono.a, Number(r.externas_dono));
}

// ── O teste da porta interna do dono ─────────────────────────────────────────
// Um pedido curto, com o token, a um caminho que só a porta interna conhece;
// quem responde diz quem é. Até 1,5 s: passou disso, a porta não serve.
function testarRepasse(alvo: Alvo): void {
  const inst = alvo.instancia;
  repasse = { instancia: inst, estado: "testando", em: performance.now(), erro: null };
  const fim = (estado: "ok" | "falhou", erro: string | null) => {
    if (repasse?.instancia !== inst || repasse.estado !== "testando") return;
    repasse = { instancia: inst, estado, em: performance.now(), erro };
    if (estado === "falhou") {
      logger.warn({ dono: alvo.pid, motivo: motivoDaFalhaDoRepasse(erro) }, "[processos] não alcanço o dono pela porta interna — atendo aqui o que eu receber; o que precisa do WhatsApp volta para o navegador tentar de novo");
    } else {
      logger.info({ dono: alvo.pid }, "[processos] alcanço o dono pela porta interna — repasso a ele a API e o tempo real");
    }
  };
  let up: http.ClientRequest;
  try {
    up = http.request({ host: "127.0.0.1", port: alvo.porta, method: "GET", path: SONDA, headers: { [CAB_TOKEN]: alvo.token, [CAB_SALTOS]: "1" }, agent: false });
  } catch (err) {
    fim("falhou", (err as NodeJS.ErrnoException)?.code ?? "ERRO");
    return;
  }
  const relogio = setTimeout(() => up.destroy(Object.assign(new Error("tempo esgotado"), { code: "TEMPO" })), PRAZOS.conexaoMs);
  relogio.unref?.();
  up.on("response", (r) => {
    let corpo = "";
    r.setEncoding("utf8");
    r.on("data", (c: string) => { if (corpo.length < 4_096) corpo += c; });
    r.on("end", () => {
      clearTimeout(relogio);
      let quem: string | null = null;
      try { quem = (JSON.parse(corpo) as { instancia?: string })?.instancia ?? null; } catch { quem = null; }
      if (r.statusCode !== 200 || !quem) fim("falhou", "RESPOSTA");
      else fim(quem === inst ? "ok" : "falhou", quem === inst ? null : "OUTRO_DONO");
    });
    r.on("error", () => { clearTimeout(relogio); fim("falhou", "RESPOSTA"); });
  });
  up.on("error", (err) => { clearTimeout(relogio); fim("falhou", (err as NodeJS.ErrnoException)?.code ?? "ERRO"); });
  up.end();
}

function conferirRepasse(): void {
  const d = donoConhecido;
  if (!d || d.instancia === INSTANCIA || d.host !== HOST || !d.porta || !d.token || d.restanteMs <= 0) return;
  if (!precisaTestar(repasse, d.instancia, performance.now(), PRAZOS)) return;
  testarRepasse({ instancia: d.instancia, pid: d.pid, host: d.host, porta: d.porta, token: d.token });
}

function conferirDisco(): void {
  const d = donoConhecido;
  if (!pastaDoMarcador || !d || d.instancia === INSTANCIA) { disco = null; discoDe = null; return; }
  if (discoDe !== d.instancia) { disco = null; discoDe = d.instancia; } // dono novo: ainda não sei
  if (d.donoHaMs < 2 * PRAZOS.cicloMs) return; // o dono acabou de assumir: o marcador ainda pode ser o do anterior
  const antes = disco;
  let visto: string | null = null;
  try { visto = readFileSync(path.join(pastaDoMarcador, MARCADOR), "utf8").trim(); } catch { visto = null; }
  // "Outro disco" só com certeza: o dono gravou o marcador e eu não o vejo. Um
  // dono que não gravou (versão anterior, pasta sem escrita) não diz nada.
  disco = visto === d.instancia ? "o mesmo do dono" : d.marcador ? "outro disco" : "não sei (o dono não marcou a pasta)";
  if (disco === "outro disco" && antes !== disco) {
    logger.warn({ dono: d.pid }, "[processos] este processo não enxerga a pasta de sessões do dono — não peço a vez (só assumo se o dono sair)");
  }
}

async function talvezPedirAVez(): Promise<void> {
  const dono = donoConhecido;
  const semRepasse = !!dono && !!repasse && repasse.instancia === dono.instancia && repasse.estado === "falhou";
  const agora = performance.now();
  const meu = pedidosPorMinuto(amostrasMinhas, PRAZOS.semRepasseMs, agora);
  const doDono = dono && amostrasDoDono.instancia === dono.instancia ? pedidosPorMinuto(amostrasDoDono.a, PRAZOS.semRepasseMs, agora) : null;
  const motivo = motivoParaPedirAVez({
    eu: { instancia: INSTANCIA, versao: VERSAO, externaHaMs: ultimaExternaMs === null ? null : Date.now() - ultimaExternaMs },
    dono, prazos: PRAZOS, semRepasse,
    ritmo: meu !== null && doDono !== null ? { meu, dono: doDono } : null,
    outroDisco: disco === "outro disco",
  });
  if (!motivo || !dono) return;
  const { rowCount } = await pool.query(
    `UPDATE "processo_dono" SET "pedido_por" = $2, "pedido_em" = now()
     WHERE "grupo" = $1 AND "instancia" = $3 AND "ate" > now()
       AND ("pedido_por" IS NULL OR "pedido_por" = $2 OR "pedido_em" < now() - make_interval(secs => $4::float8 / 1000))`,
    [grupo, INSTANCIA, dono.instancia, PRAZOS.pedidoValeMs],
  );
  if (rowCount) {
    rapidoAte = performance.now() + 2 * PRAZOS.mandatoMs;
    logger.info({ pid: PID, dono: dono.pid, motivo: motivo === "versao" ? "versão mais nova" : "a hospedagem manda os pedidos para cá" }, "[processos] pedi a vez ao dono do WhatsApp");
  }
}

function processoExiste(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException)?.code === "EPERM"; }
}

/** O dono morreu sem devolver a vez (morto à força)? Então vence a vez agora, em vez de esperar 30 s. */
async function conferirDonoMorto(): Promise<boolean> {
  const dono = donoConhecido;
  if (!dono || dono.instancia === INSTANCIA) return false;
  const recusou = !!recusa && recusa.instancia === dono.instancia && Date.now() - recusa.em <= 2 * PRAZOS.cicloMs;
  if (!donoMorto({ dono, meuHost: HOST, portaRecusou: recusou, processoExiste: dono.host === HOST && processoExiste(dono.pid), prazos: PRAZOS })) return false;
  const { rowCount } = await pool.query(
    `UPDATE "processo_dono" SET "ate" = now() - interval '1 second' WHERE "grupo" = $1 AND "instancia" = $2 AND "ate" > now()`,
    [grupo, dono.instancia],
  );
  if (rowCount) logger.warn({ dono: dono.pid }, "[processos] o dono do WhatsApp morreu sem devolver a vez — assumo agora");
  return !!rowCount;
}

async function limparAntigos(): Promise<void> {
  if (Date.now() - limpezaEm < 3_600_000) return;
  limpezaEm = Date.now();
  await pool.query(`DELETE FROM "processos" WHERE "visto_em" < now() - interval '3 days'`);
}

async function ciclo(): Promise<void> {
  if (parado) return;
  if (rodando) { deNovo = true; return; }
  rodando = true;
  const inicio = performance.now();
  try {
    if (!tabelasProntas) { await garantirTabelasDosProcessos(); tabelasProntas = true; }
    if (!LIGADA) {
      await sinalDeVida();
      return;
    }
    const minha = await renovarOuPegar();
    if (minha) {
      renovadoEm = inicio;
      if (!souDonoAgora) await assumir(donoAteMs === null && donoDesdeMs === null ? "primeiro dono deste grupo ou a vez estava livre" : "a vez estava livre");
      if (devePassarAVez({ eu: INSTANCIA, ...minha, prazos: PRAZOS })) {
        await largar("outro processo pediu a vez (versão nova ou é ele quem a hospedagem está usando)", { salvar: true, liberar: true });
      }
    } else if (souDonoAgora) {
      await largar("outro processo pegou a vez", { salvar: false, liberar: false });
    }
    guardarAmostra(amostrasMinhas, contas.externas);
    await sinalDeVida();
    await lerODono();
    if (!souDonoAgora) {
      conferirRepasse();
      conferirDisco();
      if (await conferirDonoMorto()) deNovo = true;
      else await talvezPedirAVez();
    } else {
      await limparAntigos().catch(() => undefined);
    }
    if (falhasSeguidas >= 3) logger.info("[processos] a eleição voltou a falar com o banco");
    falhasSeguidas = 0;
    jaFalouComOBanco = true;
  } catch (err) {
    falhasSeguidas++;
    const msg = (err as Error)?.message ?? String(err);
    const code = String((err as { code?: string })?.code ?? "");
    const defeitoDoBanco = code.startsWith("42") || code === "0A000" || code === "25006";
    if (LIGADA && !jaFalouComOBanco && defeitoDoBanco && falhasSeguidas >= 3) {
      semEleicao = true;
      logger.error({ msg, code }, "[processos] a eleição do dono do WhatsApp não consegue usar o banco — este processo cuida do WhatsApp sozinho, como antes");
      if (!souDonoAgora) {
        souDonoAgora = true;
        donoDesdeMs = performance.now();
        void Promise.resolve().then(() => ganchos.aoAssumir?.()).catch((e) => logger.error({ err: e }, "[processos] falha ao retomar o WhatsApp"));
      }
      return;
    }
    if (falhasSeguidas === 6) logger.error({ msg }, "[processos] há um minuto a eleição não fala com o banco — o WhatsApp fica parado até voltar");
    else if (falhasSeguidas === 1 || falhasSeguidas % 30 === 0) logger.warn({ msg, falhasSeguidas }, "[processos] a eleição não falou com o banco — tento de novo no próximo ciclo");
  } finally {
    rodando = false;
    if (deNovo && !parado) { deNovo = false; setImmediate(() => void ciclo()); }
    else agendar();
  }
}

function agendar(): void {
  if (parado || semEleicao) return;
  if (relogio) clearTimeout(relogio);
  const espera = performance.now() < rapidoAte ? PRAZOS.cicloRapidoMs : PRAZOS.cicloMs;
  relogio = setTimeout(() => { relogio = null; void ciclo(); }, espera);
  relogio.unref?.();
}

/** Confere já, fora do ciclo (a porta do dono recusou conexão, por exemplo). */
function conferirJa(): void {
  if (parado || !eleicaoAtiva()) return;
  if (rodando) { deNovo = true; return; }
  if (relogio) { clearTimeout(relogio); relogio = null; }
  setImmediate(() => void ciclo());
}

/** O dono que não conseguiu renovar a tempo para de agir como dono antes de a vez vencer no banco. */
function vigiar(): void {
  if (!eleicaoAtiva() || !souDonoAgora || parado) return;
  if (performance.now() >= renovadoEm + PRAZOS.validadeMs) void largar("não consegui renovar a vez no banco a tempo", { salvar: false, liberar: false });
}

// ── O repasse ────────────────────────────────────────────────────────────────
const internos = new WeakSet<object>();
const agente = new http.Agent({ keepAlive: true, maxSockets: 256, maxFreeSockets: 32 });
let avisoDeRepasseEm = 0;

function alvoDoRepasse(url: string | undefined): Alvo | null {
  if (!eleicaoAtiva() || souDono() || !caminhoDoDono(url)) return null;
  const d = donoConhecido;
  if (!d || d.instancia === INSTANCIA || d.host !== HOST || !d.porta || !d.token) return null;
  if (performance.now() >= d.validoAteLocal) return null; // a vez dele venceu: ninguém para repassar
  if (!repasseLiberado(repasse, d.instancia)) return null; // porta não testada ou que não atende
  return { instancia: d.instancia, pid: d.pid, host: d.host, porta: d.porta, token: d.token };
}

function tokenConfere(v: string | string[] | undefined): boolean {
  const s = Array.isArray(v) ? v[0] : v;
  if (typeof s !== "string") return false;
  const b = Buffer.from(s);
  return b.length === TOKEN_BUF.length && timingSafeEqual(b, TOKEN_BUF);
}

function apagarCabecalhosInternos(req: IncomingMessage): void {
  delete req.headers[CAB_TOKEN];
  delete req.headers[CAB_SALTOS];
}

function quandoODonoNaoAtende(alvo: Alvo, err: unknown): void {
  const code = (err as NodeJS.ErrnoException)?.code;
  if (code === "ECONNREFUSED") recusa = { instancia: alvo.instancia, em: Date.now() };
  repasse = { instancia: alvo.instancia, estado: "falhou", em: performance.now(), erro: code ?? "ERRO" };
  if (Date.now() - avisoDeRepasseEm > 30_000) {
    avisoDeRepasseEm = Date.now();
    logger.warn({ code, dono: alvo.pid }, "[processos] o dono do WhatsApp não atendeu na porta interna — atendo aqui e confiro quem é o dono");
  }
  conferirJa();
}

type Local = (req: IncomingMessage, res: ServerResponse) => void;
type LocalUpgrade = (req: IncomingMessage, sock: Duplex, head: Buffer) => void;

function repassar(req: IncomingMessage, res: ServerResponse, alvo: Alvo, saltos: number, local: Local, tentativa = 0): void {
  const repetivel = podeRepetir(req.method, req.headers as Record<string, string>);
  if (tentativa === 0) contas.repassadas++;
  let conectou = false, respondeu = false, cancelado = false;
  const up = http.request({
    host: "127.0.0.1", port: alvo.porta, method: req.method, path: req.url,
    headers: cabecalhosDoRepasse(req.rawHeaders, alvo.token, saltos) as unknown as http.OutgoingHttpHeaders,
    agent: repetivel ? agente : false, setHost: false,
  });
  const aoFechar = () => { if (!res.writableFinished) { cancelado = true; up.destroy(); } };
  res.once("close", aoFechar);
  let semResposta: NodeJS.Timeout | null = null;
  up.on("socket", (s) => {
    const comecar = () => {
      conectou = true;
      // O dono travado: sem nem o começo da resposta em 2 min, desiste.
      semResposta = setTimeout(() => up.destroy(Object.assign(new Error("sem resposta"), { code: "SEM_RESPOSTA" })), 120_000);
      semResposta.unref?.();
      if (repetivel) up.end(); else req.pipe(up);
    };
    if ((s as net.Socket).connecting) {
      // A porta do dono não conectou em 1,5 s: nada saiu daqui, atende aqui.
      const t = setTimeout(() => { if (!conectou) up.destroy(Object.assign(new Error("tempo esgotado"), { code: "TEMPO" })); }, PRAZOS.conexaoMs);
      t.unref?.();
      s.once("connect", () => { clearTimeout(t); comecar(); });
    } else comecar();
  });
  up.on("response", (r) => {
    respondeu = true;
    if (semResposta) clearTimeout(semResposta);
    if (cancelado || res.headersSent || res.destroyed) { r.resume(); return; }
    try {
      res.writeHead(r.statusCode ?? 502, r.statusMessage, cabecalhosDaResposta(r.rawHeaders) as unknown as http.OutgoingHttpHeaders);
    } catch {
      r.resume(); res.destroy(); return;
    }
    r.on("error", () => res.destroy());
    r.pipe(res);
  });
  up.on("error", (err) => {
    if (semResposta) clearTimeout(semResposta);
    if (cancelado || res.destroyed) return;
    if (respondeu) { res.destroy(); return; }
    if ((err as NodeJS.ErrnoException)?.code === "SEM_RESPOSTA") quandoODonoNaoAtende(alvo, err);
    if (!conectou) {
      // A porta do dono não atendeu, e nada deste pedido saiu daqui: atende este processo mesmo.
      res.removeListener("close", aoFechar);
      quandoODonoNaoAtende(alvo, err);
      if (!res.headersSent) local(req, res);
      return;
    }
    if (repetivel && (up as unknown as { reusedSocket?: boolean }).reusedSocket && tentativa === 0) {
      // A conexão guardada tinha sido fechada pelo dono: uma leitura pode ir de novo, numa conexão nova.
      res.removeListener("close", aoFechar);
      repassar(req, res, alvo, saltos, local, 1);
      return;
    }
    logger.warn({ code: (err as NodeJS.ErrnoException)?.code, url: req.url?.split("?")[0] }, "[processos] o repasse ao dono falhou no meio do pedido");
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "O JOE trocou de processo no meio do seu pedido. Tente de novo." }));
    } else res.destroy();
  });
}

function repassarUpgrade(req: IncomingMessage, sock: Duplex, head: Buffer, alvo: Alvo, saltos: number, localUpgrade: LocalUpgrade): void {
  contas.repassadas++;
  let conectou = false;
  const up = net.connect({ host: "127.0.0.1", port: alvo.porta });
  const limite = setTimeout(() => { if (!conectou) up.destroy(Object.assign(new Error("tempo esgotado"), { code: "TEMPO" })); }, PRAZOS.conexaoMs);
  limite.unref?.();
  const aoFechar = () => up.destroy();
  sock.once("close", aoFechar);
  sock.on("error", () => up.destroy());
  up.once("connect", () => {
    conectou = true;
    clearTimeout(limite);
    const cab = cabecalhosDoRepasse(req.rawHeaders, alvo.token, saltos, true);
    let txt = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
    for (let i = 0; i + 1 < cab.length; i += 2) txt += `${cab[i]}: ${cab[i + 1]}\r\n`;
    up.write(txt + "\r\n");
    if (head?.length) up.write(head);
    sock.pipe(up);
    up.pipe(sock);
    up.once("close", () => sock.destroy());
  });
  up.on("error", (err) => {
    clearTimeout(limite);
    if (!conectou) {
      sock.removeListener("close", aoFechar);
      quandoODonoNaoAtende(alvo, err);
      if (!sock.destroyed) localUpgrade(req, sock, head);
      return;
    }
    sock.destroy();
  });
}

function instalarRepasse(httpServer: ServidorHttp): void {
  const pedidos = httpServer.listeners("request").slice() as Local[];
  const upgrades = httpServer.listeners("upgrade").slice() as LocalUpgrade[];
  httpServer.removeAllListeners("request");
  httpServer.removeAllListeners("upgrade");
  const local: Local = (req, res) => { for (const f of pedidos) f.call(httpServer, req, res); };
  const localUpgrade: LocalUpgrade = (req, sock, head) => {
    if (!upgrades.length) { sock.destroy(); return; }
    for (const f of upgrades) f.call(httpServer, req, sock, head);
  };

  httpServer.on("request", (req: IncomingMessage, res: ServerResponse) => {
    if (internos.has(req.socket)) {
      // Pedido repassado por outro processo: só com o token deste processo.
      if (!tokenConfere(req.headers[CAB_TOKEN])) { res.writeHead(403, { connection: "close" }).end(); return; }
      if (req.url === SONDA) {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ instancia: INSTANCIA, dono: souDono() }));
        return;
      }
      const saltos = saltosDoPedido(req.headers[CAB_SALTOS]);
      apagarCabecalhosInternos(req);
      contas.recebidas++;
      // Este processo deixou de ser o dono e já sabe quem é o novo: passa adiante (no máximo dois saltos).
      const alvo = saltos < SALTOS_MAX ? alvoDoRepasse(req.url) : null;
      if (alvo) repassar(req, res, alvo, saltos + 1, local); else local(req, res);
      return;
    }
    contas.externas++;
    ultimaExternaMs = Date.now();
    apagarCabecalhosInternos(req);
    const alvo = alvoDoRepasse(req.url);
    if (alvo) { repassar(req, res, alvo, 1, local); return; }
    if (eleicaoAtiva() && !souDono() && precisaDoDono(req.method, req.url)) {
      // Precisa da conexão do WhatsApp, que está no dono, e não há como
      // repassar: volta na hora, sem fazer nada, e o navegador tenta de novo.
      devolvidas++;
      res.writeHead(503, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "retry-after": "1", [CAB_OUTRO_PROCESSO]: "1" });
      res.end(JSON.stringify({ error: "O processo que cuida do WhatsApp está ocupado. Tente de novo em instantes.", outroProcesso: true }));
      return;
    }
    local(req, res);
  });

  httpServer.on("upgrade", (req: IncomingMessage, sock: Duplex, head: Buffer) => {
    if (internos.has(req.socket)) {
      if (!tokenConfere(req.headers[CAB_TOKEN])) { sock.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); return; }
      const saltos = saltosDoPedido(req.headers[CAB_SALTOS]);
      apagarCabecalhosInternos(req);
      contas.recebidas++;
      const alvo = saltos < SALTOS_MAX ? alvoDoRepasse(req.url) : null;
      if (alvo) repassarUpgrade(req, sock, head, alvo, saltos + 1, localUpgrade); else localUpgrade(req, sock, head);
      return;
    }
    contas.externas++;
    ultimaExternaMs = Date.now();
    apagarCabecalhosInternos(req);
    const alvo = alvoDoRepasse(req.url);
    if (alvo) repassarUpgrade(req, sock, head, alvo, 1, localUpgrade); else localUpgrade(req, sock, head);
  });
}

/** A porta interna: só 127.0.0.1, porta sorteada. Cada conexão vai para o MESMO servidor HTTP, marcada como interna. */
function abrirPortaInterna(httpServer: ServidorHttp): Promise<void> {
  return new Promise((pronto) => {
    try {
      const srv = net.createServer((sock) => {
        internos.add(sock);
        sock.on("error", () => undefined);
        httpServer.emit("connection", sock);
      });
      srv.on("error", (err) => {
        logger.warn({ msg: (err as Error)?.message }, "[processos] a porta interna não abriu — este processo não recebe repasses (se for o dono, os outros atendem sozinhos)");
        portaInterna = null;
        pronto();
      });
      srv.listen(0, "127.0.0.1", () => {
        const a = srv.address();
        portaInterna = a && typeof a === "object" ? a.port : null;
        pronto();
      });
      srv.unref();
      httpServer.once("close", () => { try { srv.close(); } catch { /* já fechada */ } });
    } catch (err) {
      logger.warn({ msg: (err as Error)?.message }, "[processos] a porta interna não abriu");
      pronto();
    }
  });
}

// ── Encerrar com calma ───────────────────────────────────────────────────────
function instalarEncerramento(httpServer: ServidorHttp): void {
  const encerrar = (sinal: NodeJS.Signals) => {
    if (parado) return;
    parado = true;
    if (relogio) { clearTimeout(relogio); relogio = null; }
    // A porta pública fecha na hora (um processo novo pode querer a mesma porta);
    // os pedidos em andamento terminam enquanto a vez é devolvida.
    try { httpServer.close(); } catch { /* já fechado */ }
    logger.info({ sinal, pid: PID, ...contas }, "[processos] encerrando este processo");
    const prazo = setTimeout(() => process.exit(0), 4_000);
    prazo.unref?.();
    const motivo = sinal === "SIGINT" ? "desligado à mão (Ctrl+C)" : "desligado pela hospedagem (reinício ou publicação)";
    void (async () => {
      if (souDonoAgora) await largar(`o processo vai ser desligado (${sinal})`, { salvar: true, liberar: true });
      await fila;
      if (isDatabaseConfigured && grupo) {
        await pool.query(
          `UPDATE "processos" SET "encerrado_em" = now(), "visto_em" = now(), "dono" = false, "motivo" = $2,
             "externas" = $3, "repassadas" = $4, "recebidas" = $5 WHERE "instancia" = $1`,
          [INSTANCIA, motivo, contas.externas, contas.repassadas, contas.recebidas],
        ).catch(() => undefined);
      }
    })().finally(() => process.exit(0));
  };
  process.once("SIGTERM", encerrar);
  process.once("SIGINT", encerrar);
}

// ── Ligar ────────────────────────────────────────────────────────────────────
/**
 * Liga a eleição e o repasse. Chamar UMA vez, no arranque, DEPOIS de tudo o
 * que escuta o servidor HTTP já estar ligado (o socket.io do Funil) — o
 * repasse embrulha quem já está escutando.
 */
export function iniciarProcessos(httpServer: ServidorHttp, o: { pastaDasSessoes: string; pastaDoMarcador?: string } & Retorno): void {
  if (iniciado) return;
  iniciado = true;
  pastaDoMarcador = o.pastaDoMarcador ?? null;
  ganchos = { aoAssumir: o.aoAssumir, aoLargar: o.aoLargar };
  grupo = createHash("sha256").update(`${HOST}\n${o.pastaDasSessoes}`).digest("hex").slice(0, 16);
  instalarEncerramento(httpServer);
  if (!LIGADA) {
    logger.info({ modo: modoDaEleicao() }, "[processos] sem eleição: este processo cuida do WhatsApp e das rotinas sozinho");
    void Promise.resolve().then(() => ganchos.aoAssumir?.()).catch((err) => logger.error({ err }, "[processos] falha ao retomar o WhatsApp"));
    if (isDatabaseConfigured) void ciclo(); // só o sinal de vida, para o Command Center
    return;
  }
  instalarRepasse(httpServer);
  setInterval(vigiar, Math.max(100, Math.min(1_000, Math.round(PRAZOS.cicloMs / 2)))).unref?.();
  void abrirPortaInterna(httpServer).then(() => {
    logger.info({ pid: PID, versao: VERSAO, portaInterna: portaInterna !== null }, "[processos] eleição do dono do WhatsApp ligada");
    void ciclo();
  });
}

/** Para a tela e para os testes: quem é este processo. */
export function desteProcesso(): { pid: number; versao: string; dono: boolean; modo: string; portaInterna: boolean; externas: number; repassadas: number; recebidas: number } {
  return { pid: PID, versao: VERSAO, dono: souDono(), modo: modoDaEleicao(), portaInterna: portaInterna !== null, ...contas };
}

/** O painel "Processos do JOE" do Command Center. */
export async function processosParaATela(): Promise<{
  modo: string;
  este: ReturnType<typeof desteProcesso>;
} & Partial<ReturnType<typeof retratoDosProcessos>>> {
  const este = desteProcesso();
  if (!isDatabaseConfigured || !grupo) return { modo: modoDaEleicao(), este };
  const { rows } = await pool.query(
    `SELECT "instancia", "grupo", "pid", "host", "versao", "dono", "externas", "repassadas", "recebidas", "memoria_mb", "porta_interna", "motivo", "diagnostico",
       (extract(epoch from (now() - "iniciado_em")) * 1000)::float8 AS "iniciado_ha_ms",
       (extract(epoch from (now() - "visto_em")) * 1000)::float8 AS "visto_ha_ms",
       (extract(epoch from (now() - "dono_desde")) * 1000)::float8 AS "dono_desde_ha_ms",
       (extract(epoch from (now() - "dono_ate")) * 1000)::float8 AS "dono_ate_ha_ms",
       (extract(epoch from (now() - "ultima_externa")) * 1000)::float8 AS "externa_ha_ms",
       (extract(epoch from (now() - "encerrado_em")) * 1000)::float8 AS "encerrado_ha_ms"
     FROM "processos"
     WHERE "visto_em" > now() - interval '25 hours'
     ORDER BY "visto_em" DESC
     LIMIT 500`,
  );
  const linhas: LinhaDoProcesso[] = rows.map((r: Record<string, unknown>) => ({
    instancia: String(r.instancia), grupo: String(r.grupo), pid: Number(r.pid), host: String(r.host), versao: String(r.versao),
    iniciadoHaMs: Number(r.iniciado_ha_ms), vistoHaMs: Number(r.visto_ha_ms), dono: r.dono === true,
    donoDesdeHaMs: ms(r.dono_desde_ha_ms), donoAteHaMs: ms(r.dono_ate_ha_ms),
    externas: Number(r.externas ?? 0), repassadas: Number(r.repassadas ?? 0), recebidas: Number(r.recebidas ?? 0),
    externaHaMs: ms(r.externa_ha_ms), memoriaMb: ms(r.memoria_mb), portaInterna: r.porta_interna === true,
    encerradoHaMs: ms(r.encerrado_ha_ms), motivo: (r.motivo as string | null) ?? null,
    diagnostico: (r.diagnostico as LinhaDoProcesso["diagnostico"]) ?? null,
  }));
  return { modo: modoDaEleicao(), este, ...retratoDosProcessos({ linhas, grupo, euInstancia: INSTANCIA, prazos: PRAZOS }) };
}
