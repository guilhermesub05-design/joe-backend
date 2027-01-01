// Rodada 4 do Jarvis: a memória do JOE no banco (ia_memoria). Lembrança da empresa (user_id nulo, só a gestão cria
// e apaga) ou só da pessoa (user_id dela). Volta ao prompt em toda conversa, no briefing e na voz.
import { pool } from "@workspace/db";
import { MAX_POR_DONO, textoParaGuardar, textoDaMemoria, type ItemDeMemoria } from "./memoria-regras";

export type Lembranca = ItemDeMemoria & { criadoPor: string | null; criadoEm: string; dono: number | null };

export async function lerMemorias(oid: number, uid: number | null): Promise<Lembranca[]> {
  const r = await pool.query(`SELECT id, texto, user_id, criado_por, criado_em FROM ia_memoria
    WHERE owner_id = $1 AND (user_id IS NULL OR user_id = $2) ORDER BY id LIMIT 120`, [oid, uid ?? -1]);
  return r.rows.map((x) => ({ id: x.id, texto: x.texto, empresa: x.user_id == null, dono: x.user_id, criadoPor: x.criado_por, criadoEm: new Date(x.criado_em).toISOString() }));
}

export async function blocoDaMemoria(oid: number, uid: number | null): Promise<string> {
  return textoDaMemoria(await lerMemorias(oid, uid).catch(() => []));
}

export async function guardarMemoria(o: { oid: number; uid: number | null; gestao: boolean; empresa: boolean; texto: unknown; operador: string }):
  Promise<{ ok: true; item: ItemDeMemoria } | { ok: false; erro: string }> {
  const t = textoParaGuardar(o.texto);
  if (!t.ok) return t;
  if (o.empresa && !o.gestao) return { ok: false, erro: "Lembrança para a empresa toda é da gestão. Guardo só para você?" };
  if (!o.empresa && !o.uid) return { ok: false, erro: "Entre de novo para eu guardar só para você." };
  const dono = o.empresa ? null : o.uid;
  const igual = await pool.query(`SELECT id FROM ia_memoria WHERE owner_id = $1 AND user_id IS NOT DISTINCT FROM $2 AND lower(texto) = lower($3) LIMIT 1`, [o.oid, dono, t.texto]);
  if (igual.rowCount) return { ok: true, item: { id: igual.rows[0].id, texto: t.texto, empresa: o.empresa } };
  const n = await pool.query(`SELECT count(*)::int AS n FROM ia_memoria WHERE owner_id = $1 AND user_id IS NOT DISTINCT FROM $2`, [o.oid, dono]);
  if (n.rows[0].n >= MAX_POR_DONO) return { ok: false, erro: `Já guardei ${MAX_POR_DONO} lembranças aqui. Apague alguma em Minha IA › O que o JOE lembra.` };
  const r = await pool.query(`INSERT INTO ia_memoria (owner_id, user_id, texto, criado_por) VALUES ($1, $2, $3, $4) RETURNING id`, [o.oid, dono, t.texto, o.operador.slice(0, 120)]);
  return { ok: true, item: { id: r.rows[0].id, texto: t.texto, empresa: o.empresa } };
}

export async function apagarMemoria(o: { oid: number; uid: number | null; gestao: boolean; id: unknown }): Promise<{ ok: true; texto: string } | { ok: false; erro: string }> {
  const id = Number(o.id);
  if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, erro: "Qual lembrança? Diga o número." };
  const r = await pool.query(`SELECT texto, user_id FROM ia_memoria WHERE id = $1 AND owner_id = $2`, [id, o.oid]);
  const x = r.rows[0];
  if (!x || (x.user_id != null && x.user_id !== o.uid)) return { ok: false, erro: "Não achei essa lembrança." };
  if (x.user_id == null && !o.gestao) return { ok: false, erro: "Essa lembrança é da empresa: só a gestão apaga." };
  await pool.query(`DELETE FROM ia_memoria WHERE id = $1 AND owner_id = $2`, [id, o.oid]);
  return { ok: true, texto: x.texto };
}
