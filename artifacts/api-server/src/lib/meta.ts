// A conexão com a Meta: login (OAuth com PKCE), o token no cofre, status e desconectar (revoga na Meta), as
// permissões por área, as ações que o assistente prepara e a gestão aprova, a auditoria e a exclusão de dados.
import { randomBytes } from "node:crypto";
import { pool } from "@workspace/db";
import { AREAS, aadDaEmpresa, cifrar, configDaMeta, decifrar, hashDoVinculo, novoPkce, permissoesCompletas, type Area, type ConfigMeta, type Nivel } from "./meta-regras";
import { db, leadsTable, boardListsTable, leadHistoryTable } from "@workspace/db";
import { and as e_, asc, eq as igual } from "drizzle-orm";
import { notificar } from "./push";
import { logger } from "./logger";
import { ehInteresse, eventosDoAviso, type EventoDaMeta } from "./meta-regras";

export class ErroDaMeta extends Error { constructor(public status: number, msg: string, public codigo = "falha") { super(msg); } }

const GRAPH = () => (process.env.META_GRAPH_BASE ?? "https://graph.facebook.com/v21.0").replace(/\/+$/, "");
const DIALOGO = () => (process.env.META_DIALOG_BASE ?? "https://www.facebook.com/v21.0/dialog/oauth").replace(/\/+$/, "");
const ESCOPOS = () => (process.env.META_ESCOPOS ?? "public_profile,pages_show_list,pages_read_engagement,instagram_basic,business_management").trim();
export const config = (): ConfigMeta | null => configDaMeta(process.env);
const exigir = () => { const c = config(); if (!c) throw new ErroDaMeta(503, "A conexão com a Meta ainda não foi ligada na plataforma.", "desligada"); return c; };

export async function auditar(oid: number | null, evento: string, quem: string | null, detalhe: Record<string, unknown> = {}) {
  await pool.query(`INSERT INTO meta_auditoria (owner_id, evento, detalhe, quem) VALUES ($1, $2, $3, $4)`, [oid, evento, JSON.stringify(detalhe), quem]).catch(() => undefined);
}

export async function linkParaConectar(oid: number, uid: number, base: string): Promise<{ url: string; vinculo: string }> {
  const c = exigir();
  const estado = randomBytes(24).toString("base64url"), vinculo = randomBytes(24).toString("base64url");
  const { verificador, desafio } = novoPkce();
  await pool.query(`DELETE FROM meta_oauth_estado WHERE criado_em < now() - interval '15 minutes'`);
  await pool.query(`INSERT INTO meta_oauth_estado (estado, owner_id, user_id, verificador, vinculo) VALUES ($1, $2, $3, $4, $5)`, [estado, oid, uid, cifrar(c.chaveDoCofre, verificador, `pkce:${estado}`), hashDoVinculo(vinculo)]);
  const q = new URLSearchParams({ client_id: c.appId, redirect_uri: `${base}/api/meta/retorno`, state: estado, response_type: "code", scope: ESCOPOS(), code_challenge: desafio, code_challenge_method: "S256" });
  return { url: `${DIALOGO()}?${q.toString()}`, vinculo };
}

async function graph(caminho: string, q: Record<string, string>, metodo = "GET") {
  const url = `${GRAPH()}${caminho}?${new URLSearchParams(q).toString()}`;
  const r = await fetch(url, { method: metodo, signal: AbortSignal.timeout(15_000) });
  const j = await r.json().catch(() => ({})) as Record<string, unknown>;
  if (!r.ok) throw new ErroDaMeta(502, String((j.error as { message?: string })?.message ?? `A Meta respondeu ${r.status}.`).slice(0, 200));
  return j;
}

export async function concluirConexao(estado: unknown, code: unknown, base: string, quem: (uid: number) => Promise<string>, vinculo: string | null): Promise<number> {
  const c = exigir();
  // O retorno só vale no MESMO navegador que clicou em Conectar (o cookie do vínculo); o state é de uso único.
  const r = await pool.query(`DELETE FROM meta_oauth_estado WHERE estado = $1 AND criado_em > now() - interval '15 minutes' AND vinculo = $2 RETURNING owner_id, user_id, verificador`,
    [String(estado ?? ""), vinculo ? hashDoVinculo(vinculo) : "-"]);
  const e = r.rows[0];
  if (!e || typeof code !== "string" || !code) throw new ErroDaMeta(400, "O pedido de conexão expirou ou veio de outro navegador. Tente de novo.", "expirou");
  const verificador = decifrar(c.chaveDoCofre, e.verificador, `pkce:${String(estado)}`);
  if (!verificador) throw new ErroDaMeta(400, "O pedido de conexão não confere.", "expirou");
  const curto = await graph("/oauth/access_token", { client_id: c.appId, client_secret: c.appSecret, redirect_uri: `${base}/api/meta/retorno`, code, code_verifier: verificador });
  const longo = await graph("/oauth/access_token", { grant_type: "fb_exchange_token", client_id: c.appId, client_secret: c.appSecret, fb_exchange_token: String(curto.access_token ?? "") }).catch(() => curto);
  const token = String(longo.access_token ?? curto.access_token ?? "");
  if (!token) throw new ErroDaMeta(502, "A Meta não devolveu o acesso.");
  const eu = await graph("/me", { fields: "id,name", access_token: token });
  const segundos = Number(longo.expires_in ?? curto.expires_in ?? 0);
  const nome = await quem(e.user_id);
  await pool.query(`INSERT INTO meta_conexoes (owner_id, meta_user_id, nome, token_cifrado, expira_em, escopos, conectado_por)
    VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (owner_id) DO UPDATE SET meta_user_id = EXCLUDED.meta_user_id, nome = EXCLUDED.nome,
    token_cifrado = EXCLUDED.token_cifrado, expira_em = EXCLUDED.expira_em, escopos = EXCLUDED.escopos, conectado_por = EXCLUDED.conectado_por, conectado_em = now()`,
    [e.owner_id, String(eu.id ?? ""), String(eu.name ?? "").slice(0, 120), cifrar(c.chaveDoCofre, token, aadDaEmpresa(e.owner_id)), segundos > 0 ? new Date(Date.now() + segundos * 1000) : null, ESCOPOS(), nome]);
  await auditar(e.owner_id, "conectou", nome, { conta: String(eu.name ?? ""), escopos: ESCOPOS() });
  return e.owner_id;
}

export async function permissoes(oid: number): Promise<Record<Area, Nivel>> {
  const r = await pool.query(`SELECT area, nivel FROM meta_permissoes WHERE owner_id = $1`, [oid]);
  return permissoesCompletas(Object.fromEntries(r.rows.map((x) => [x.area, x.nivel])));
}
export async function salvarPermissoes(oid: number, novas: Record<string, unknown>, quem: string) {
  const antes = await permissoes(oid);
  const depois = permissoesCompletas({ ...antes, ...Object.fromEntries(Object.entries(novas ?? {}).filter(([a]) => (AREAS as readonly string[]).includes(a)).map(([a, v]) => [a, String(v)])) });
  for (const a of AREAS) await pool.query(`INSERT INTO meta_permissoes (owner_id, area, nivel) VALUES ($1, $2, $3) ON CONFLICT (owner_id, area) DO UPDATE SET nivel = EXCLUDED.nivel`, [oid, a, depois[a]]);
  const mudou = AREAS.filter((a) => antes[a] !== depois[a]).map((a) => `${a}: ${antes[a]} → ${depois[a]}`);
  if (mudou.length) await auditar(oid, "permissoes", quem, { mudou });
  return depois;
}

export async function situacao(oid: number) {
  const c = config();
  const r = await pool.query(`SELECT nome, expira_em, escopos, conectado_por, conectado_em FROM meta_conexoes WHERE owner_id = $1`, [oid]);
  const x = r.rows[0];
  return {
    ligada: !!c, conectada: !!x,
    ...(x ? { conta: x.nome, expiraEm: x.expira_em, escopos: String(x.escopos ?? "").split(",").filter(Boolean), conectadoPor: x.conectado_por, conectadoEm: x.conectado_em } : {}),
    permissoes: await permissoes(oid),
  };
}

export async function desconectar(oid: number, quem: string) {
  const c = config();
  const r = await pool.query(`DELETE FROM meta_conexoes WHERE owner_id = $1 RETURNING token_cifrado`, [oid]);
  await pool.query(`DELETE FROM meta_paginas WHERE owner_id = $1`, [oid]);
  const cofre = r.rows[0]?.token_cifrado;
  let revogou = false;
  if (c && cofre) {
    const token = decifrar(c.chaveDoCofre, cofre, aadDaEmpresa(oid));
    if (token) revogou = await graph("/me/permissions", { access_token: token }, "DELETE").then(() => true).catch(() => false);
  }
  await auditar(oid, "desconectou", quem, { revogou_na_meta: revogou });
  return { revogou };
}

// ── As ações que o assistente prepara e a gestão aprova ──────────────────────
export async function prepararAcao(oid: number, o: { area: unknown; tipo: unknown; resumo: unknown; dados?: unknown }, quem: string) {
  const area = String(o.area ?? "") as Area;
  if (!(AREAS as readonly string[]).includes(area)) throw new ErroDaMeta(400, "Área desconhecida.");
  if ((await permissoes(oid))[area] !== "preparar") throw new ErroDaMeta(403, `O assistente não tem permissão para preparar ações em ${area}.`, "sem_permissao");
  const resumo = String(o.resumo ?? "").trim().slice(0, 300);
  if (!resumo) throw new ErroDaMeta(400, "Descreva a ação.");
  const r = await pool.query(`INSERT INTO meta_acoes (owner_id, area, tipo, resumo, dados, criado_por) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [oid, area, String(o.tipo ?? "acao").slice(0, 60), resumo, JSON.stringify(o.dados ?? {}), quem]);
  await auditar(oid, "acao_preparada", quem, { id: r.rows[0].id, area, resumo });
  return r.rows[0].id as number;
}
export async function listarAcoes(oid: number) {
  const r = await pool.query(`SELECT id, area, tipo, resumo, status, criado_por, criado_em, decidido_por, decidido_em FROM meta_acoes WHERE owner_id = $1 ORDER BY id DESC LIMIT 30`, [oid]);
  return r.rows;
}
export async function decidirAcao(oid: number, id: unknown, aprovar: boolean, quem: string) {
  const r = await pool.query(`UPDATE meta_acoes SET status = $3, decidido_por = $4, decidido_em = now() WHERE id = $1 AND owner_id = $2 AND status = 'pendente' RETURNING id, resumo`,
    [Number(id) || 0, oid, aprovar ? "aprovada" : "recusada", quem]);
  if (!r.rowCount) throw new ErroDaMeta(404, "Essa ação não está mais esperando decisão.");
  await auditar(oid, aprovar ? "acao_aprovada" : "acao_recusada", quem, { id: r.rows[0].id, resumo: r.rows[0].resumo });
}
export async function auditoria(oid: number) {
  const r = await pool.query(`SELECT evento, detalhe, quem, em FROM meta_auditoria WHERE owner_id = $1 ORDER BY id DESC LIMIT 20`, [oid]);
  return r.rows;
}

// ── Avisos (webhook) e exclusão de dados ───────────────────────────────────
export async function guardarAviso(objeto: string, entradas: number) {
  await auditar(null, "aviso_recebido", "Meta", { objeto, entradas });
}
export async function situacaoCompleta(oid: number) { return { ...(await situacao(oid)), pagina: await paginaEscolhida(oid) }; }
export async function excluirDadosDoUsuarioMeta(metaUserId: string, motivo: "exclusao" | "desautorizou") {
  const r = await pool.query(`DELETE FROM meta_conexoes WHERE meta_user_id = $1 RETURNING owner_id`, [metaUserId]);
  for (const x of r.rows) await pool.query(`DELETE FROM meta_paginas WHERE owner_id = $1`, [x.owner_id]);
  for (const x of r.rows) await auditar(x.owner_id, motivo === "exclusao" ? "dados_excluidos_pela_meta" : "desautorizado_na_meta", "Meta", {});
  const codigo = randomBytes(9).toString("base64url");
  if (motivo === "exclusao") await pool.query(`INSERT INTO meta_exclusoes (codigo, meta_user_id, status) VALUES ($1, $2, 'concluida')`, [codigo, metaUserId]);
  return { codigo, empresas: r.rowCount ?? 0 };
}
export async function situacaoDaExclusao(codigo: unknown) {
  const r = await pool.query(`SELECT status, em FROM meta_exclusoes WHERE codigo = $1`, [String(codigo ?? "")]);
  return r.rows[0] ?? null;
}

// ── O JOE usa a Meta: a página escolhida, os leads que chegam e os números no briefing ──

async function tokenDoUsuario(oid: number): Promise<string> {
  const c = exigir();
  const r = await pool.query(`SELECT token_cifrado FROM meta_conexoes WHERE owner_id = $1`, [oid]);
  const t = r.rows[0] ? decifrar(c.chaveDoCofre, r.rows[0].token_cifrado, aadDaEmpresa(oid)) : null;
  if (!t) throw new ErroDaMeta(409, "Conecte a conta da Meta primeiro.", "sem_conexao");
  return t;
}
type PaginaDaMeta = { id: string; name: string; access_token?: string; instagram_business_account?: { id?: string; username?: string } };
async function paginasDaConta(oid: number): Promise<PaginaDaMeta[]> {
  const j = await graph("/me/accounts", { fields: "id,name,access_token,instagram_business_account{id,username}", access_token: await tokenDoUsuario(oid) });
  return Array.isArray(j.data) ? (j.data as PaginaDaMeta[]) : [];
}
/** As páginas da conta, sem os tokens (eles nunca vão para a tela). */
export async function listarPaginas(oid: number) {
  return (await paginasDaConta(oid)).map((p) => ({ id: p.id, nome: p.name, instagram: p.instagram_business_account?.username ?? null }));
}
export async function escolherPagina(oid: number, pageId: unknown, quem: string) {
  const c = exigir();
  const p = (await paginasDaConta(oid)).find((x) => x.id === String(pageId ?? ""));
  if (!p || !p.access_token) throw new ErroDaMeta(404, "Não achei essa página na conta conectada.");
  // Uma página (e o Instagram dela) só pode estar em UMA empresa: senão os leads poderiam cair na empresa errada.
  const outra = await pool.query(`SELECT owner_id FROM meta_paginas WHERE owner_id <> $1 AND (page_id = $2 OR ($3::text IS NOT NULL AND ig_id = $3))`, [oid, p.id, p.instagram_business_account?.id ?? null]);
  if (outra.rowCount) { await auditar(oid, "pagina_recusada", quem, { pagina: p.name, motivo: "ligada a outra empresa" }); throw new ErroDaMeta(409, "Essa página já está ligada a outra empresa no JOE. Desconecte lá antes de usar aqui.", "pagina_em_uso"); }
  await pool.query(`INSERT INTO meta_paginas (owner_id, page_id, nome, ig_id, ig_nome, token_cifrado) VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (owner_id) DO UPDATE SET page_id = EXCLUDED.page_id, nome = EXCLUDED.nome, ig_id = EXCLUDED.ig_id, ig_nome = EXCLUDED.ig_nome, token_cifrado = EXCLUDED.token_cifrado, metricas = NULL, metricas_em = NULL`,
    [oid, p.id, p.name, p.instagram_business_account?.id ?? null, p.instagram_business_account?.username ?? null, cifrar(c.chaveDoCofre, p.access_token, aadDaEmpresa(oid))]);
  // Os avisos de mensagens e comentários desta página passam a chegar no webhook do JOE.
  const inscreveu = await graph(`/${p.id}/subscribed_apps`, { subscribed_fields: "messages,feed", access_token: p.access_token }, "POST").then(() => true).catch(() => false);
  await auditar(oid, "pagina_escolhida", quem, { pagina: p.name, instagram: p.instagram_business_account?.username ?? null, avisos: inscreveu });
  return { pagina: p.name, instagram: p.instagram_business_account?.username ?? null, avisos: inscreveu };
}
export async function paginaEscolhida(oid: number) {
  const r = await pool.query(`SELECT nome, ig_nome FROM meta_paginas WHERE owner_id = $1`, [oid]);
  return r.rows[0] ? { nome: r.rows[0].nome, instagram: r.rows[0].ig_nome } : null;
}

/** Um aviso chegou: vai para a fila no banco ANTES de responder à Meta (não se perde num restart). */
export async function enfileirarAviso(corpo: unknown): Promise<number> {
  const r = await pool.query(`INSERT INTO meta_avisos (corpo) VALUES ($1) RETURNING id`, [JSON.stringify(corpo ?? {})]);
  return r.rows[0].id as number;
}
const MAX_TENTATIVAS = 5;
/** Processa a fila: cada aviso uma vez (FOR UPDATE SKIP LOCKED); falhou, tenta de novo; na 5ª falha, avisa a gestão. */
export async function processarFila(limite = 50): Promise<number> {
  const c = config();
  if (!c) return 0;
  let feitos = 0;
  for (let i = 0; i < limite; i++) {
    const cli = await pool.connect();
    let linha: { id: number; corpo: unknown; tentativas: number } | undefined;
    try {
      await cli.query("BEGIN");
      const r = await cli.query(`SELECT id, corpo, tentativas FROM meta_avisos WHERE processado_em IS NULL AND tentativas < $1 ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`, [MAX_TENTATIVAS]);
      linha = r.rows[0];
      if (!linha) { await cli.query("COMMIT"); break; }
      try {
        for (const ev of eventosDoAviso(linha.corpo)) await tratarEvento(c, ev);
        await cli.query(`UPDATE meta_avisos SET processado_em = now(), erro = NULL WHERE id = $1`, [linha.id]);
        feitos++;
      } catch (err) {
        const msg = String((err as Error)?.message ?? err).slice(0, 300);
        await cli.query(`UPDATE meta_avisos SET tentativas = tentativas + 1, erro = $2 WHERE id = $1`, [linha.id, msg]);
        logger.warn({ id: linha.id, err: msg }, "[meta] aviso não tratado (vai tentar de novo)");
        if (linha.tentativas + 1 >= MAX_TENTATIVAS) await avisarFalha(linha.corpo, msg).catch(() => undefined);
      }
      await cli.query("COMMIT");
    } catch (err) { await cli.query("ROLLBACK").catch(() => undefined); throw err; }
    finally { cli.release(); }
  }
  return feitos;
}
async function avisarFalha(corpo: unknown, msg: string) {
  const contas = [...new Set(eventosDoAviso(corpo).map((e) => e.contaId))];
  for (const conta of contas) {
    const r = await pool.query(`SELECT owner_id FROM meta_paginas WHERE page_id = $1 OR ig_id = $1`, [conta]);
    for (const x of r.rows) {
      await notificar({ empresaId: x.owner_id, sellerId: null, paraDiretoria: true, tipo: "meta_falha", titulo: "Um aviso da Meta não foi processado", mensagem: "Uma mensagem ou comentário da página não virou lead depois de 5 tentativas. Confira a conexão em Configurações › Meta." }).catch(() => undefined);
      await auditar(x.owner_id, "aviso_falhou", "JOE (Meta)", { erro: msg.slice(0, 160) });
    }
  }
}
let filaLigada = false;
export function ligarFilaDaMeta() {
  if (filaLigada) return; filaLigada = true;
  const rodar = () => {
    void pool.query(`DELETE FROM meta_eventos_vistos WHERE em < now() - interval '30 days'; DELETE FROM meta_avisos WHERE processado_em < now() - interval '7 days'`).catch(() => undefined);
    void processarFila().catch((err) => logger.warn({ err: String((err as Error)?.message ?? err).slice(0, 200) }, "[meta] fila"));
  };
  setTimeout(rodar, 20_000).unref?.();
  setInterval(rodar, 30_000).unref?.();
}
export const acordarFila = () => { void processarFila().catch(() => undefined); };

async function tratarEvento(c: ConfigMeta, ev: EventoDaMeta): Promise<boolean> {
  // A página precisa ser de UMA empresa só; em duas (não deveria acontecer), não entrega para nenhuma e avisa.
  const r = await pool.query(`SELECT owner_id, token_cifrado FROM meta_paginas WHERE page_id = $1 OR ig_id = $1`, [ev.contaId]);
  if (!r.rowCount) return false;
  if (r.rowCount > 1) {
    for (const x of r.rows) await auditar(x.owner_id, "pagina_em_duas_empresas", "JOE (Meta)", { conta: ev.contaId });
    logger.warn({ conta: ev.contaId, empresas: r.rows.map((x) => x.owner_id) }, "[meta] página ligada a mais de uma empresa: aviso não entregue");
    return false;
  }
  // Cada evento uma vez só (a Meta reenvia; a fila pode reprocessar).
  const visto = await pool.query(`INSERT INTO meta_eventos_vistos (chave) VALUES ($1) ON CONFLICT DO NOTHING RETURNING chave`, [ev.chave]);
  if (!visto.rowCount) return false;
  try { return await entregarEvento(c, ev, r.rows[0]); }
  catch (err) { await pool.query(`DELETE FROM meta_eventos_vistos WHERE chave = $1`, [ev.chave]).catch(() => undefined); throw err; }
}
async function entregarEvento(c: ConfigMeta, ev: EventoDaMeta, pg: { owner_id: number; token_cifrado: string }): Promise<boolean> {
  const oid = pg.owner_id as number;
  const perm = await permissoes(oid);
  if (perm.crm === "nada") return false;
  if (ev.tipo === "comentario" && !ehInteresse(ev.texto)) return false;
  const rede = ev.canal === "instagram" ? "Instagram" : "Facebook";
  const tituloEv = `${ev.tipo === "mensagem" ? "Mensagem" : "Comentário"} no ${rede}`;
  let nome = ev.nome;
  const buscarNome = async () => {
    if (nome) return nome;
    const token = decifrar(c.chaveDoCofre, pg.token_cifrado, aadDaEmpresa(oid));
    if (token) nome = await graph(`/${ev.remetenteId}`, { fields: ev.canal === "instagram" ? "username,name" : "name", access_token: token }).then((j) => String(j.name ?? j.username ?? "") || null).catch(() => null);
    return (nome || `Contato do ${rede}`).slice(0, 120);
  };
  if (perm.crm !== "preparar") {
    const n = await buscarNome();
    await notificar({ empresaId: oid, sellerId: null, tipo: "lead_meta", titulo: `${tituloEv}: ${n}`, mensagem: ev.texto.slice(0, 300) }).catch(() => undefined);
    await auditar(oid, "interesse_avisado", "JOE (Meta)", { rede, nome: n });
    return true;
  }
  // Reivindica o contato antes de criar o lead (dois avisos juntos da mesma pessoa não viram dois leads).
  const claim = await pool.query(`INSERT INTO meta_contatos (owner_id, canal, remetente_id, lead_id) VALUES ($1, $2, $3, 0) ON CONFLICT DO NOTHING RETURNING remetente_id`, [oid, ev.canal, ev.remetenteId]);
  if (!claim.rowCount) {
    let leadId = 0;
    for (let i = 0; i < 10 && !leadId; i++) {
      leadId = Number((await pool.query(`SELECT lead_id FROM meta_contatos WHERE owner_id = $1 AND canal = $2 AND remetente_id = $3`, [oid, ev.canal, ev.remetenteId])).rows[0]?.lead_id ?? 0);
      if (!leadId) await new Promise((x) => setTimeout(x, 300));
    }
    if (!leadId) throw new Error("o lead desse contato ainda está sendo criado");
    await db.insert(leadHistoryTable).values({ ownerId: oid, leadId, tipo: "nota", titulo: tituloEv, descricao: ev.texto, operador: "JOE (Meta)" });
    return true;
  }
  try {
    const n = await buscarNome();
    const [lista] = await db.select({ id: boardListsTable.id }).from(boardListsTable)
      .where(e_(igual(boardListsTable.ownerId, oid), igual(boardListsTable.isWon, false), igual(boardListsTable.isLost, false))).orderBy(asc(boardListsTable.position)).limit(1);
    const [novo] = await db.insert(leadsTable).values({ ownerId: oid, nome: n, empresa: n, origem: rede, listId: lista?.id ?? null, estagio: "prospeccao", obs: `Chegou pelo ${rede} (${ev.tipo === "mensagem" ? "mensagem" : "comentário"}).` }).returning({ id: leadsTable.id });
    await pool.query(`UPDATE meta_contatos SET lead_id = $4 WHERE owner_id = $1 AND canal = $2 AND remetente_id = $3`, [oid, ev.canal, ev.remetenteId, novo.id]);
    await db.insert(leadHistoryTable).values({ ownerId: oid, leadId: novo.id, tipo: "nota", titulo: tituloEv, descricao: ev.texto, operador: "JOE (Meta)" });
    await notificar({ empresaId: oid, sellerId: null, tipo: "lead_meta", titulo: `Lead novo pelo ${rede}: ${n}`, mensagem: ev.texto.slice(0, 300), dados: { aba: "kanban", lead: novo.id } }).catch(() => undefined);
    await auditar(oid, "lead_criado", "JOE (Meta)", { rede, nome: n, lead: novo.id });
    return true;
  } catch (err) {
    await pool.query(`DELETE FROM meta_contatos WHERE owner_id = $1 AND canal = $2 AND remetente_id = $3 AND lead_id = 0`, [oid, ev.canal, ev.remetenteId]).catch(() => undefined);
    throw err;
  }
}

/** A linha da Meta no briefing (marketing em "ler" ou mais): seguidores e leads que chegaram pela Meta nas últimas 24 h. */
export async function linhaDaMetaNoBriefing(oid: number): Promise<string | null> {
  const c = config();
  if (!c || (await permissoes(oid)).marketing === "nada") return null;
  const r = await pool.query(`SELECT page_id, ig_id, nome, ig_nome, token_cifrado, metricas, metricas_em FROM meta_paginas WHERE owner_id = $1`, [oid]);
  const p = r.rows[0];
  if (!p) return null;
  type Met = { fb: number | null; ig: number | null; ontem?: { fb: number | null; ig: number | null } | null; dia?: string };
  let m = p.metricas as Met | null;
  if (!m || !p.metricas_em || Date.now() - new Date(p.metricas_em).getTime() > 6 * 3_600_000) {
    const token = decifrar(c.chaveDoCofre, p.token_cifrado, aadDaEmpresa(oid));
    if (token) {
      const fb = await graph(`/${p.page_id}`, { fields: "fan_count,followers_count", access_token: token }).then((j) => Number(j.followers_count ?? j.fan_count ?? NaN)).catch(() => NaN);
      const ig = p.ig_id ? await graph(`/${p.ig_id}`, { fields: "followers_count", access_token: token }).then((j) => Number(j.followers_count ?? NaN)).catch(() => NaN) : NaN;
      const dia = new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 10);
      const ontem = m && m.dia && m.dia !== dia ? { fb: m.fb, ig: m.ig } : (m?.ontem ?? null);
      m = { fb: Number.isFinite(fb) ? fb : null, ig: Number.isFinite(ig) ? ig : null, ontem, dia };
      await pool.query(`UPDATE meta_paginas SET metricas = $2, metricas_em = now() WHERE owner_id = $1`, [oid, JSON.stringify(m)]);
    }
  }
  const novos = Number((await pool.query(`SELECT count(*)::int AS n FROM meta_contatos WHERE owner_id = $1 AND criado_em > now() - interval '24 hours'`, [oid])).rows[0].n);
  const fmt = (v: number | null | undefined, antes: number | null | undefined) => v == null ? null : `${v.toLocaleString("pt-BR")}${antes != null ? ` (${v - antes >= 0 ? "+" : ""}${v - antes} desde ontem)` : ""}`;
  const partes = [fmt(m?.fb, m?.ontem?.fb) && `Facebook (${p.nome}): ${fmt(m?.fb, m?.ontem?.fb)} seguidores`, p.ig_nome && fmt(m?.ig, m?.ontem?.ig) && `Instagram (@${p.ig_nome}): ${fmt(m?.ig, m?.ontem?.ig)} seguidores`, `leads que chegaram pela Meta nas últimas 24 h: ${novos}`].filter(Boolean);
  return `Meta: ${partes.join("; ")}.`;
}
