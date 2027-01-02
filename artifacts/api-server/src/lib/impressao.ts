// Servidor de impressão para restaurantes (melhorias-154): praças, fila de tickets em nuvem (imp_jobs) e a ponte com
// o JOE Print Bridge (joe-print-agent.js no PC do caixa) pelo socket.io, namespace /print-agent, com o token de
// pareamento da loja (no banco, só o hash). O agente manda os bytes ESC/POS para a impressora na rede local (9100).
import { createHash, randomBytes } from "node:crypto";
import type { Server as SocketIOServer, Namespace, Socket } from "socket.io";
import { pool } from "@workspace/db";
import { logger } from "./logger";
import { emitToPortal } from "./funil/realtime";
import { escpos, linhasDoTicket, rotear, type Estacao, type Item, type Ticket } from "./impressao-regras";

const hash = (t: string) => createHash("sha256").update(`joe-print:${t}`).digest("hex");
const agentes = new Map<number, Socket>(); // empresa → a conexão do agente (neste processo)

export async function estacoes(oid: number): Promise<(Estacao & { conexao: string; ip: string | null; porta: number })[]> {
  const r = await pool.query(`SELECT id, nome, largura, conexao, ip, porta, vias, corte, categorias, padrao, ativo FROM imp_estacoes WHERE owner_id = $1 ORDER BY padrao DESC, id`, [oid]);
  return r.rows;
}

/** Um token novo de pareamento (o anterior deixa de valer). Mostrado uma vez só. */
export async function novoToken(oid: number): Promise<string> {
  const t = "jpa_" + randomBytes(24).toString("base64url");
  await pool.query(`INSERT INTO imp_agentes (owner_id, token_hash, pareado_em) VALUES ($1, $2, now())
    ON CONFLICT (owner_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, pareado_em = now(), online = false`, [oid, hash(t)]);
  agentes.get(oid)?.disconnect(true);
  return t;
}

export async function situacao(oid: number) {
  const a = (await pool.query(`SELECT pareado_em, ultimo_sinal, latencia_ms, versao, online FROM imp_agentes WHERE owner_id = $1`, [oid])).rows[0] ?? null;
  const f = (await pool.query(`SELECT status, count(*)::int AS n FROM imp_jobs WHERE owner_id = $1 AND criado_em > now() - interval '1 day' GROUP BY status`, [oid])).rows;
  const fila = Object.fromEntries(f.map((x) => [x.status, x.n]));
  const vivo = !!a && (agentes.has(oid) || (a.online && a.ultimo_sinal && Date.now() - new Date(a.ultimo_sinal).getTime() < 60_000));
  return { pareado: !!a, online: vivo, latenciaMs: a?.latencia_ms ?? null, ultimoSinal: a?.ultimo_sinal ?? null, versao: a?.versao ?? null, fila };
}

/** Cria os tickets de um pedido, um por praça (a cerveja só no Bar, a carne só na Parrilla). */
export async function imprimirPedido(oid: number, p: { titulo: string; itens: Item[]; observacao?: string | null; referencia?: string | null; criadoPor: string }) {
  const ests = await estacoes(oid);
  if (!ests.filter((e) => e.ativo).length) return { ok: false as const, erro: "Cadastre pelo menos uma praça de impressão." };
  const empresa = (await pool.query(`SELECT nome FROM companies WHERE id = $1`, [oid]).catch(() => ({ rows: [] as { nome: string }[] }))).rows[0]?.nome ?? null;
  // A praça e a categoria de cada item saem do produto, quando o item vem pelo código ou id.
  const rota = rotear(p.itens, ests);
  const jobs: number[] = [];
  for (const [estId, itens] of rota) {
    const e = ests.find((x) => x.id === estId)!;
    const ticket: Ticket = { empresa, estacao: e.nome, titulo: p.titulo, itens, quando: new Date(), observacao: p.observacao, referencia: p.referencia };
    const r = await pool.query(`INSERT INTO imp_jobs (owner_id, estacao_id, status, titulo, ticket, referencia, criado_por) VALUES ($1, $2, 'QUEUED', $3, $4, $5, $6) RETURNING id`,
      [oid, estId, p.titulo.slice(0, 120), JSON.stringify({ ...ticket, quando: ticket.quando.toISOString() }), p.referencia ?? null, p.criadoPor.slice(0, 120)]);
    jobs.push(r.rows[0].id);
  }
  void despachar(oid);
  emitToPortal(oid, "impressao:fila", {});
  return { ok: true as const, jobs, pracas: [...rota.keys()].map((id) => ests.find((e) => e.id === id)!.nome) };
}

export async function reimprimir(oid: number, jobId: number | null, criadoPor: string) {
  const r = await pool.query(`SELECT estacao_id, titulo, ticket, referencia FROM imp_jobs WHERE owner_id = $1 ${jobId ? "AND id = $2" : ""} ORDER BY id DESC LIMIT 1`, jobId ? [oid, jobId] : [oid]);
  const j = r.rows[0];
  if (!j) return { ok: false as const, erro: "Nenhuma comanda impressa ainda." };
  const n = await pool.query(`INSERT INTO imp_jobs (owner_id, estacao_id, status, titulo, ticket, referencia, criado_por) VALUES ($1, $2, 'QUEUED', $3, $4, $5, $6) RETURNING id`,
    [oid, j.estacao_id, `${j.titulo} (reimpressão)`.slice(0, 120), JSON.stringify(j.ticket), j.referencia, criadoPor.slice(0, 120)]);
  void despachar(oid); emitToPortal(oid, "impressao:fila", {});
  return { ok: true as const, jobs: [n.rows[0].id] };
}

export async function fila(oid: number) {
  const r = await pool.query(`SELECT j.id, j.status, j.titulo, j.erro, j.tentativas, j.criado_em, j.impresso_em, e.nome AS praca, e.largura, e.conexao, j.ticket
    FROM imp_jobs j LEFT JOIN imp_estacoes e ON e.id = j.estacao_id WHERE j.owner_id = $1 ORDER BY j.id DESC LIMIT 30`, [oid]);
  return r.rows.map((x) => ({ id: x.id, status: x.status, titulo: x.titulo, erro: x.erro, tentativas: x.tentativas, criadoEm: x.criado_em, impressoEm: x.impresso_em, praca: x.praca, conexao: x.conexao,
    linhas: linhasDoTicket({ ...x.ticket, quando: new Date(x.ticket.quando) }, x.largura ?? 80) }));
}

/** A tela imprimiu pelo navegador (praça "pelo navegador" ou sem agente): marca como impresso. */
export async function marcarImpresso(oid: number, jobId: number, ok: boolean, erro?: string) {
  await pool.query(`UPDATE imp_jobs SET status = $3, impresso_em = CASE WHEN $3 = 'PRINTED' THEN now() ELSE impresso_em END, erro = $4 WHERE id = $1 AND owner_id = $2`,
    [jobId, oid, ok ? "PRINTED" : "ERROR", ok ? null : String(erro ?? "").slice(0, 200)]);
  emitToPortal(oid, "impressao:fila", {});
}

/** Manda ao agente conectado os tickets na fila (e os enviados há mais de 60 s sem resposta: a rede caiu). */
async function despachar(oid: number) {
  const s = agentes.get(oid);
  if (!s) return;
  const r = await pool.query(`SELECT j.id, j.ticket, e.nome, e.largura, e.conexao, e.ip, e.porta, e.vias, e.corte FROM imp_jobs j JOIN imp_estacoes e ON e.id = j.estacao_id
    WHERE j.owner_id = $1 AND e.conexao IN ('LAN_TCP_9100', 'LOCAL_USB_SPOOLER') AND j.tentativas < 8
      AND (j.status = 'QUEUED' OR (j.status = 'SENT_TO_AGENT' AND j.enviado_em < now() - interval '60 seconds')) ORDER BY j.id LIMIT 20`, [oid]);
  for (const j of r.rows) {
    const bytes = escpos({ ...j.ticket, quando: new Date(j.ticket.quando) }, j.largura, j.vias, j.corte);
    await pool.query(`UPDATE imp_jobs SET status = 'SENT_TO_AGENT', enviado_em = now(), tentativas = tentativas + 1 WHERE id = $1`, [j.id]);
    s.emit("job", { id: j.id, praca: j.nome, conexao: j.conexao, ip: j.ip, porta: j.porta || 9100, escpos: bytes.toString("base64") });
  }
  if (r.rowCount) emitToPortal(oid, "impressao:fila", {});
}

let ligado = false;
/** O namespace /print-agent: o agente entra com o token da loja; recebe os tickets; responde impresso/erro; ping de latência. */
export function ligarAgentesDeImpressao(io: SocketIOServer | null) {
  if (!io || ligado) return; ligado = true;
  const ns: Namespace = io.of("/print-agent");
  ns.use(async (socket, next) => {
    const t = String(socket.handshake.auth?.token ?? "");
    if (!/^jpa_[\w-]{20,}$/.test(t)) return next(new Error("unauthorized"));
    const r = await pool.query(`SELECT owner_id FROM imp_agentes WHERE token_hash = $1`, [hash(t)]).catch(() => null);
    if (!r?.rows[0]) return next(new Error("unauthorized"));
    socket.data.oid = r.rows[0].owner_id as number;
    next();
  });
  ns.on("connection", (socket) => {
    const oid = socket.data.oid as number;
    agentes.get(oid)?.disconnect(true);
    agentes.set(oid, socket);
    void pool.query(`UPDATE imp_agentes SET online = true, ultimo_sinal = now(), versao = $2 WHERE owner_id = $1`, [oid, String(socket.handshake.auth?.versao ?? "").slice(0, 20)]).catch(() => undefined);
    emitToPortal(oid, "impressao:fila", {});
    logger.info({ oid }, "[impressão] agente conectado");
    const tick = setInterval(() => { socket.emit("ping_joe", Date.now()); void despachar(oid); }, 5_000);
    socket.on("pong_joe", (t: number) => {
      const lat = Math.max(0, Math.min(60_000, Date.now() - Number(t)));
      void pool.query(`UPDATE imp_agentes SET ultimo_sinal = now(), latencia_ms = $2, online = true WHERE owner_id = $1`, [oid, lat]).catch(() => undefined);
    });
    socket.on("job:resultado", async (m: { id?: number; ok?: boolean; erro?: string }) => {
      const id = Number(m?.id); if (!Number.isSafeInteger(id)) return;
      await pool.query(`UPDATE imp_jobs SET status = $3, impresso_em = CASE WHEN $3 = 'PRINTED' THEN now() ELSE impresso_em END, erro = $4
        WHERE id = $1 AND owner_id = $2 AND status <> 'PRINTED'`, [id, oid, m.ok ? "PRINTED" : "ERROR", m.ok ? null : String(m.erro ?? "falhou").slice(0, 200)]).catch(() => undefined);
      emitToPortal(oid, "impressao:fila", {});
    });
    socket.on("disconnect", () => {
      clearInterval(tick);
      if (agentes.get(oid) === socket) { agentes.delete(oid); void pool.query(`UPDATE imp_agentes SET online = false WHERE owner_id = $1`, [oid]).catch(() => undefined); emitToPortal(oid, "impressao:fila", {}); }
    });
    void despachar(oid);
  });
}
