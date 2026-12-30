// ─────────────────────────────────────────────────────────────────────────────
// A ponte do WhatsApp pelo banco (o dono e os outros processos)
//
// Só o processo dono tem a conexão do WhatsApp na mão (lib/processos.ts).
// Quando os outros processos não alcançam o dono pela porta interna — é assim
// na Hostinger —, a tela do WhatsApp atendida por um deles ficava sem saber de
// nada: o QR code nascia no dono e a tela, atendida pelo outro, dizia
// "conectando" para sempre. A ponte resolve pelo banco, que todos alcançam:
//
//   · o DONO publica, a cada mudança, o estado de cada empresa (conectado,
//     QR code, número, erro) na tabela whatsapp_estado — e de minuto em minuto
//     confirma que segue valendo;
//   · os OUTROS leem dali: a tela de status, o "WhatsApp conectado?" do Painel;
//   · CONECTAR e DESCONECTAR pedidos a um processo que não é o dono viram um
//     pedido na mesma linha; o dono confere os pedidos a cada 2 s e atende.
//
// Cada linha é de um GRUPO (lib/processos.ts: a máquina e a pasta de sessões):
// um JOE rodando em outro lugar contra o mesmo banco (o computador de alguém,
// com o .env de produção) tem o seu próprio dono e não lê, não publica nem
// atende o que é do grupo da hospedagem.
//
// Mandar mensagem e ler as conversas não passam por aqui: precisam da
// conexão na hora, e voltam para o navegador tentar de novo
// (processos-regras.ts, precisaDoDono).
// ─────────────────────────────────────────────────────────────────────────────
import { isDatabaseConfigured, pool } from "@workspace/db";
import { logger } from "./logger";
import { grupoDesteProcesso, instanciaDesteProcesso, souDono } from "./processos";
import { juntarCopia, lerTudo, SQL_COPIA, type LinhaDoEstado } from "./whatsapp-ponte-regras";
import { disconnectWppSession, estadosDasSessoes, startWppSession, usarEstadoDeFora, type WppStatus } from "./whatsapp";

export type EstadoNoBanco = { status: WppStatus; qr: string | null; number: string | null; name: string | null; lastError: string | null };

const VAZIO: EstadoNoBanco = { status: "disconnected", qr: null, number: null, name: null, lastError: null };
/** Um estado de "conectando"/QR que o dono não confirma há tanto tempo já não vale. */
const ESTADO_VALE_MS = 3 * 60_000;
const PUBLICAR_A_CADA_MS = 1_000;
const CONFIRMAR_A_CADA_MS = 60_000;
const PEDIDOS_A_CADA_MS = 2_000;
const PEDIDO_VALE = "2 minutes";

// Tudo o que este processo grava na whatsapp_estado passa por uma fila só: uma
// publicação que começou antes de um "desconectar" não grava o estado velho
// ("conectando") por cima do "desconectado".
let fila: Promise<void> = Promise.resolve();
function naFila(f: () => Promise<void>): Promise<void> {
  const vez = fila.then(f);
  fila = vez.catch(() => undefined);
  return vez;
}

// ── O dono publica ───────────────────────────────────────────────────────────
const publicados = new Map<number, { marca: string; em: number }>();
let eraDono = false;

async function publicar(): Promise<void> {
  const grupo = grupoDesteProcesso();
  if (!grupo) return;
  if (!souDono()) { eraDono = false; return; }
  if (!eraDono) {
    eraDono = true;
    publicados.clear();
    await continuarPareamentos().catch((err) => logger.warn({ msg: (err as Error)?.message }, "[whatsapp] não consegui conferir os pareamentos do dono anterior"));
  }
  const agora = Date.now();
  for (const s of estadosDasSessoes()) {
    const e = s.estado;
    const interessante = e.status !== "disconnected" || s.pareada || !!e.lastError;
    const antes = publicados.get(s.empresa);
    if (!interessante && !antes) continue; // só perguntaram o estado: não vira linha
    const marca = JSON.stringify([e.status, e.qr, e.number, e.name, e.lastError, s.pareada]);
    if (antes && antes.marca === marca && agora - antes.em < CONFIRMAR_A_CADA_MS) continue;
    try {
      await pool.query(
        `INSERT INTO "whatsapp_estado" ("grupo", "empresa_id", "status", "qr", "numero", "nome", "erro", "pareada", "instancia", "atualizado_em")
         VALUES ($9, $1, $2, $3, $4, $5, $6, $7, $8, now())
         ON CONFLICT ("grupo", "empresa_id") DO UPDATE SET "status" = EXCLUDED."status", "qr" = EXCLUDED."qr", "numero" = EXCLUDED."numero",
           "nome" = EXCLUDED."nome", "erro" = EXCLUDED."erro", "pareada" = EXCLUDED."pareada", "instancia" = EXCLUDED."instancia",
           "atualizado_em" = now()`,
        [s.empresa, e.status, e.qr, e.number, e.name, e.lastError, s.pareada, instanciaDesteProcesso(), grupo],
      );
      publicados.set(s.empresa, { marca, em: agora });
    } catch (err) {
      logger.warn({ msg: (err as Error)?.message, empresa: s.empresa }, "[whatsapp] não consegui publicar o estado no banco — tento no próximo segundo");
      return;
    }
  }
}

/**
 * Um dono novo: a sessão que estava pareando (QR na tela de alguém) ficou com
 * o dono anterior e fechou com ele. Se o pareamento é recente, este dono
 * começa de novo — a tela recebe um QR novo em segundos, sem ninguém clicar.
 * O que já era velho volta a "desconectado" (um QR antigo na tela não vale).
 * As empresas pareadas ele já retoma do disco (resumeWppSessions).
 */
async function continuarPareamentos(): Promise<void> {
  const eu = instanciaDesteProcesso();
  const grupo = grupoDesteProcesso();
  if (!grupo) return;
  const { rows } = await pool.query(
    `SELECT "empresa_id" FROM "whatsapp_estado"
     WHERE "grupo" = $2 AND "status" IN ('qr', 'connecting') AND NOT "pareada" AND "instancia" IS DISTINCT FROM $1
       AND "atualizado_em" > now() - interval '2 minutes'`,
    [eu, grupo],
  );
  await pool.query(
    `UPDATE "whatsapp_estado" SET "status" = 'disconnected', "qr" = NULL, "atualizado_em" = now()
     WHERE "grupo" = $2 AND "status" IN ('qr', 'connecting') AND NOT "pareada" AND "instancia" IS DISTINCT FROM $1
       AND "atualizado_em" <= now() - interval '2 minutes'`,
    [eu, grupo],
  );
  for (const r of rows as Array<{ empresa_id: number }>) {
    const empresa = Number(r.empresa_id);
    logger.info({ empresa }, "[whatsapp] continuo o pareamento que estava com o dono anterior (QR novo)");
    publicados.set(empresa, { marca: "", em: 0 });
    try { await startWppSession(empresa); } catch (err) { logger.warn({ empresa, msg: (err as Error)?.message }, "[whatsapp] não consegui continuar o pareamento"); }
  }
}

/** A empresa foi desconectada (o dono, direto na tela): o banco diz o mesmo na hora. */
export function marcarDesconectada(empresa: number): Promise<void> {
  if (!isDatabaseConfigured) return Promise.resolve();
  return naFila(() => gravarDesconectada(empresa));
}
async function gravarDesconectada(empresa: number): Promise<void> {
  publicados.delete(empresa);
  const grupo = grupoDesteProcesso();
  if (!grupo) return;
  await pool.query(
    `UPDATE "whatsapp_estado" SET "status" = 'disconnected', "qr" = NULL, "numero" = NULL, "nome" = NULL, "erro" = NULL, "pareada" = false, "atualizado_em" = now()
     WHERE "grupo" = $2 AND "empresa_id" = $1`, [empresa, grupo]);
}

// ── O dono atende os pedidos ─────────────────────────────────────────────────
async function atenderPedidos(): Promise<void> {
  const grupo = grupoDesteProcesso();
  if (!grupo || !souDono()) return;
  // Pega os pedidos e marca como atendidos NUM comando só: um pedido que chega
  // no meio (desconectar logo depois de conectar) não é marcado sem ser feito.
  // clock_timestamp(): a hora de agora, depois da trava da linha — sempre
  // depois do pedido que ela marca. Marca antes de atender: um pedido que
  // falha não vira laço.
  const { rows } = await pool.query(
    `UPDATE "whatsapp_estado" SET "pedido_atendido_em" = clock_timestamp()
     WHERE "grupo" = $1 AND "pedido" IS NOT NULL AND "pedido_em" > now() - interval '${PEDIDO_VALE}'
       AND ("pedido_atendido_em" IS NULL OR "pedido_atendido_em" < "pedido_em")
     RETURNING "empresa_id", "pedido"`,
    [grupo],
  );
  for (const r of rows as Array<{ empresa_id: number; pedido: string }>) {
    const empresa = Number(r.empresa_id);
    try {
      if (r.pedido === "conectar") {
        logger.info({ empresa }, "[whatsapp] pedido de conectar vindo de outro processo — conectando");
        // O estado desta empresa vai para o banco mesmo que a tentativa caia
        // logo (sem rede, o "conectando" dura um instante): a tela vê o erro.
        publicados.set(empresa, { marca: "", em: 0 });
        await startWppSession(empresa, true); // o pedido veio de alguém na tela (melhorias-95)
      } else if (r.pedido === "desconectar") {
        logger.info({ empresa }, "[whatsapp] pedido de desconectar vindo de outro processo — desconectando");
        await disconnectWppSession(empresa);
        await gravarDesconectada(empresa); // já dentro da fila
      }
    } catch (err) {
      logger.warn({ empresa, msg: (err as Error)?.message }, "[whatsapp] não consegui atender o pedido de outro processo");
    }
  }
}

// ── Os outros leem ───────────────────────────────────────────────────────────
function daLinha(r: Record<string, unknown> | undefined, agora: number): EstadoNoBanco {
  if (!r) return { ...VAZIO };
  let status = String(r.status ?? "disconnected") as WppStatus;
  let qr = (r.qr as string | null) ?? null;
  const idadeMs = agora - new Date(r.atualizado_em as string).getTime();
  // Um QR ou um "conectando" que o dono parou de confirmar: o dono mudou ou
  // caiu. Melhor dizer "conectando" sem QR do que mostrar um QR que já expirou.
  if ((status === "qr" || status === "connecting") && idadeMs > ESTADO_VALE_MS) { status = "connecting"; qr = null; }
  return { status, qr, number: (r.numero as string | null) ?? null, name: (r.nome as string | null) ?? null, lastError: (r.erro as string | null) ?? null };
}

/** O estado do WhatsApp da empresa como o dono publicou — para um processo que não é o dono. */
export async function estadoNoBanco(empresa: number): Promise<EstadoNoBanco> {
  const grupo = grupoDesteProcesso();
  if (!isDatabaseConfigured || !grupo) return { ...VAZIO };
  const { rows } = await pool.query(`SELECT "status", "qr", "numero", "nome", "erro", "atualizado_em" FROM "whatsapp_estado" WHERE "grupo" = $2 AND "empresa_id" = $1`, [empresa, grupo]);
  return daLinha(rows[0] as Record<string, unknown> | undefined, Date.now());
}

/** Um processo que não é o dono pede ao dono para conectar ou desconectar a empresa. */
export async function pedirAoDono(empresa: number, pedido: "conectar" | "desconectar"): Promise<void> {
  const grupo = grupoDesteProcesso();
  if (!grupo) throw new Error("Este processo ainda não sabe quem cuida do WhatsApp. Tente de novo em instantes.");
  await pool.query(
    `INSERT INTO "whatsapp_estado" ("grupo", "empresa_id", "status", "pedido", "pedido_em", "atualizado_em")
     VALUES ($3, $1, 'connecting', $2, now(), now())
     ON CONFLICT ("grupo", "empresa_id") DO UPDATE SET "pedido" = EXCLUDED."pedido", "pedido_em" = now()`,
    [empresa, pedido, grupo],
  );
}

/** O retrato do WhatsApp das empresas pelo banco (o Command Center, num processo que não é o dono). */
export async function retratoNoBanco(): Promise<{ pareadas: number[]; conectadas: number[]; caidas: number[] }> {
  const grupo = grupoDesteProcesso();
  if (!grupo) return { pareadas: [], conectadas: [], caidas: [] };
  const { rows } = await pool.query(`SELECT "empresa_id", "status" FROM "whatsapp_estado" WHERE "grupo" = $1 AND "pareada"`, [grupo]);
  const pareadas: number[] = [], conectadas: number[] = [], caidas: number[] = [];
  for (const r of rows as Array<{ empresa_id: number; status: string }>) {
    pareadas.push(Number(r.empresa_id));
    (r.status === "connected" ? conectadas : caidas).push(Number(r.empresa_id));
  }
  return { pareadas, conectadas, caidas };
}

// O "está conectado?" síncrono do resto do JOE (Painel, Agente), num processo
// que não é o dono: uma cópia do banco, renovada a cada 2 s.
// A cópia guarda as linhas cruas: a idade (o QR que expirou) se calcula na hora de usar (daLinha).
let copia = new Map<number, LinhaDoEstado>();
let marcaDaCopia: string | null = null;
let ultimaCompletaEm = 0;
async function renovarCopia(): Promise<void> {
  const grupo = grupoDesteProcesso();
  if (souDono() || !grupo) { copia = new Map(); marcaDaCopia = null; return; }
  const agora = Date.now();
  const completa = lerTudo(marcaDaCopia, ultimaCompletaEm, agora);
  const { rows } = await pool.query(SQL_COPIA, [grupo, completa ? null : marcaDaCopia]);
  const r = juntarCopia(copia, rows as LinhaDoEstado[], completa, marcaDaCopia);
  copia = r.copia; marcaDaCopia = r.marca;
  if (completa) ultimaCompletaEm = agora;
}

let ligada = false;
/**
 * Liga a ponte (uma vez, no arranque). Cada relógio confere se este processo
 * é o dono a cada volta: a vez muda sem a ponte precisar saber.
 */
export function ligarPonteDoWhatsapp(): void {
  if (ligada || !isDatabaseConfigured) return;
  ligada = true;
  usarEstadoDeFora((empresa) => { const l = copia.get(empresa); return l ? daLinha(l as unknown as Record<string, unknown>, Date.now()) : null; });
  let publicando = false, atendendo = false, copiando = false;
  setInterval(() => {
    if (publicando) return;
    publicando = true;
    void naFila(publicar).catch(() => undefined).finally(() => { publicando = false; });
  }, PUBLICAR_A_CADA_MS).unref?.();
  setInterval(() => {
    if (atendendo) return;
    atendendo = true;
    void naFila(atenderPedidos).catch((err) => logger.warn({ msg: (err as Error)?.message }, "[whatsapp] não consegui conferir os pedidos de outros processos")).finally(() => { atendendo = false; });
  }, PEDIDOS_A_CADA_MS).unref?.();
  setInterval(() => {
    if (copiando) return;
    copiando = true;
    void renovarCopia().catch(() => undefined).finally(() => { copiando = false; });
  }, PEDIDOS_A_CADA_MS).unref?.();
}
