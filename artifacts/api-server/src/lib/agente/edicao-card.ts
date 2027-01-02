// O JOE edita o card do Kanban (valor, empresa, etapa, dono, prioridade, etiquetas, contato) com registro do antes
// e do depois (ia_edicoes_card) e o Desfazer. Regras: só dentro do alcance de quem fala; não fecha nem reabre negócio
// (ganho/perdido é na tela do Kanban); trocar um dono existente pede a confirmação explícita; dar dono é da gestão.
import { and, eq } from "drizzle-orm";
import { db, pool, leadsTable, boardListsTable, sellersTable, leadHistoryTable } from "@workspace/db";
import { condDoAlcance, type Alcance } from "../alcance";
import { moverLeadParaLista } from "../kanban";
import { emitToPortal } from "../funil/realtime";
import { PRIORIDADES, diferenca, mexidosDepois, novasEtiquetas, textoDaMudanca, type Campo, type Estado } from "./edicao-card-regras";

export type Quem = { operador: string; alcance: Alcance; usuarioId?: number | null };
export type PedidoDeEdicao = {
  empresa?: unknown; nome?: unknown; valor?: unknown; coluna?: unknown; vendedor?: unknown; trocarDono?: boolean;
  prioridade?: unknown; etiquetasAdd?: unknown; etiquetasRemove?: unknown;
  telefone?: unknown; email?: unknown; decisor?: unknown; segmento?: unknown; origem?: unknown; obs?: unknown; nota?: unknown;
};
export type Resultado = { ok: true; edicao: number | null; texto: string } | { ok: false; erro: string; status?: number };

const txt = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
const semAcento = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

async function leadNoAlcance(oid: number, id: number, alc: Alcance) {
  const [l] = await db.select().from(leadsTable).where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, oid), condDoAlcance(alc, leadsTable.sellerId)));
  return l ?? null;
}
const estadoDe = (l: typeof leadsTable.$inferSelect): Estado => ({
  empresa: l.empresa, nome: l.nome, valor: l.valor, listId: l.listId, sellerId: l.sellerId, prioridade: l.prioridade, etiquetas: l.etiquetas,
  telefone: l.telefone, email: l.email, decisor: l.decisor, segmento: l.segmento, origem: l.origem, obs: l.obs,
});
async function nomes(oid: number) {
  const ls = await db.select({ id: boardListsTable.id, t: boardListsTable.title, g: boardListsTable.isWon, p: boardListsTable.isLost }).from(boardListsTable).where(eq(boardListsTable.ownerId, oid));
  const vs = await db.select({ id: sellersTable.id, n: sellersTable.name }).from(sellersTable).where(eq(sellersTable.ownerId, oid));
  return { ls, vs, listas: Object.fromEntries(ls.map((x) => [x.id, x.t])), vendedores: Object.fromEntries(vs.map((x) => [x.id, x.n])) };
}

/** Grava os campos (a etapa pelo mesmo caminho do Kanban, que cuida do estágio). */
async function gravar(oid: number, id: number, depois: Estado) {
  const { listId, ...resto } = depois;
  const set: Record<string, unknown> = {};
  for (const [c, v] of Object.entries(resto)) set[c] = c === "valor" ? String(v ?? 0) : v;
  if (Object.keys(set).length) await db.update(leadsTable).set(set).where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, oid)));
  if (listId !== undefined && listId !== null) await moverLeadParaLista(oid, id, Number(listId));
}

export async function aplicarEdicao(oid: number, leadId: unknown, p: PedidoDeEdicao, quem: Quem): Promise<Resultado> {
  const id = Number(leadId);
  if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, erro: "lead_id precisa ser um número." };
  const lead = await leadNoAlcance(oid, id, quem.alcance);
  if (!lead) return { ok: false, erro: `Não existe negócio com id ${leadId} ao alcance de quem está conversando.`, status: 404 };
  const n = await nomes(oid);
  const atual = estadoDe(lead);
  const listaAtual = n.ls.find((x) => x.id === lead.listId);
  const desejado: Estado = {};

  if (p.empresa !== undefined) { const v = txt(p.empresa, 120); if (!v) return { ok: false, erro: "A empresa não pode ficar vazia." }; desejado.empresa = v; }
  if (p.nome !== undefined) { const v = txt(p.nome, 120); if (!v) return { ok: false, erro: "O contato não pode ficar vazio." }; desejado.nome = v; }
  if (p.valor !== undefined) {
    const v = Number(String(p.valor).replace(/[^\d,.-]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
    if (!Number.isFinite(v) || v < 0) return { ok: false, erro: "O valor precisa ser um número (ex.: 4800)." };
    desejado.valor = v;
  }
  if (p.coluna !== undefined && txt(p.coluna)) {
    const alvo = semAcento(txt(p.coluna, 80));
    const dest = n.ls.find((x) => semAcento(x.t) === alvo);
    if (!dest) return { ok: false, erro: `Não existe a etapa "${txt(p.coluna, 80)}". As etapas são: ${n.ls.filter((x) => !x.g && !x.p).map((x) => x.t).join(", ")}.` };
    if (dest.g || dest.p) return { ok: false, erro: "Fechar como ganho ou perdido é pela tela do Kanban. Eu só movo entre as etapas abertas." };
    if (listaAtual && (listaAtual.g || listaAtual.p) && dest.id !== listaAtual.id) return { ok: false, erro: "Este negócio já está fechado. Reabrir é pela tela do Kanban." };
    desejado.listId = dest.id;
  }
  if (p.vendedor !== undefined && txt(p.vendedor)) {
    if (quem.alcance.tipo !== "todos") return { ok: false, erro: "Só a gestão passa um negócio para outro vendedor.", status: 403 };
    const alvo = semAcento(txt(p.vendedor, 80));
    const achados = n.vs.filter((v) => semAcento(v.n) === alvo || semAcento(v.n).startsWith(alvo));
    if (achados.length !== 1) return { ok: false, erro: achados.length ? `Há mais de um vendedor com "${txt(p.vendedor)}": ${achados.map((v) => v.n).join(", ")}. Qual deles?` : `Não achei o vendedor "${txt(p.vendedor)}". A equipe: ${n.vs.map((v) => v.n).join(", ")}.` };
    const novo = achados[0]!.id;
    if (lead.sellerId && lead.sellerId !== novo && p.trocarDono !== true) {
      return { ok: false, erro: `Este negócio já é de ${n.vendedores[lead.sellerId] ?? "outro vendedor"}. Pergunte se é para TROCAR para ${achados[0]!.n}; com o sim, chame de novo com trocar_dono=true.`, status: 409 };
    }
    desejado.sellerId = novo;
  }
  if (p.prioridade !== undefined && txt(p.prioridade)) {
    const v = semAcento(txt(p.prioridade, 20));
    if (!(PRIORIDADES as readonly string[]).includes(v)) return { ok: false, erro: "A prioridade é baixa, media ou alta." };
    desejado.prioridade = v;
  }
  if (p.etiquetasAdd !== undefined || p.etiquetasRemove !== undefined) desejado.etiquetas = novasEtiquetas(lead.etiquetas, p.etiquetasAdd, p.etiquetasRemove);
  for (const c of ["telefone", "email", "decisor", "segmento", "origem", "obs"] as const) if (p[c] !== undefined) desejado[c] = txt(p[c], 500) || null;

  const { antes, depois } = diferenca(atual, desejado);
  const nota = txt(p.nota, 1000);
  if (!Object.keys(depois).length && !nota) return { ok: false, erro: "Nada muda: o negócio já está assim." };

  let edicao: number | null = null, texto = "";
  const operador = `Agente JOE (${quem.operador})`;
  if (Object.keys(depois).length) {
    await gravar(oid, id, depois);
    texto = textoDaMudanca(antes, depois, n);
    const soEtapa = Object.keys(depois).length === 1 && "listId" in depois;
    await db.insert(leadHistoryTable).values({ ownerId: oid, leadId: id, tipo: soEtapa ? "estagio" : "nota",
      titulo: soEtapa ? `Movido para "${n.listas[Number(depois.listId)] ?? "?"}"` : "Editado pelo JOE", descricao: texto, operador });
    const r = await pool.query(`INSERT INTO ia_edicoes_card (owner_id, lead_id, antes, depois, operador, usuario_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [oid, id, JSON.stringify(antes), JSON.stringify(depois), quem.operador.slice(0, 120), quem.usuarioId ?? null]);
    edicao = r.rows[0].id as number;
  }
  if (nota) await db.insert(leadHistoryTable).values({ ownerId: oid, leadId: id, tipo: "nota", titulo: "Anotação do JOE", descricao: nota, operador });
  emitToPortal(oid, "kanban:card_atualizado", { leadId: id });
  const quemNeg = lead.empresa || lead.nome || `#${id}`;
  return { ok: true, edicao, texto: [texto && `${quemNeg}: ${texto}`, nota && `Anotado em ${quemNeg}.`].filter(Boolean).join(" ") };
}

/** Desfaz uma edição do JOE, se ninguém mexeu depois nesses campos. */
export async function desfazerEdicao(oid: number, edicaoId: unknown, quem: Quem): Promise<Resultado> {
  const eid = Number(edicaoId);
  if (!Number.isSafeInteger(eid) || eid <= 0) return { ok: false, erro: "Edição inválida.", status: 400 };
  const r = await pool.query(`SELECT lead_id, antes, depois, desfeito_em FROM ia_edicoes_card WHERE id = $1 AND owner_id = $2`, [eid, oid]);
  const e = r.rows[0];
  if (!e) return { ok: false, erro: "Não achei essa alteração.", status: 404 };
  if (e.desfeito_em) return { ok: false, erro: "Essa alteração já foi desfeita.", status: 409 };
  const lead = await leadNoAlcance(oid, e.lead_id, quem.alcance);
  if (!lead) return { ok: false, erro: "Este negócio não está ao seu alcance.", status: 404 };
  const depois = e.depois as Estado, antes = e.antes as Estado;
  const mexidos = mexidosDepois(estadoDe(lead), depois);
  if (mexidos.length) return { ok: false, erro: `Não dá para desfazer: ${mexidos.map((c: Campo) => c === "listId" ? "a etapa" : c === "sellerId" ? "o dono" : c).join(", ")} mudou depois. Ajuste à mão no card.`, status: 409 };
  const marcou = await pool.query(`UPDATE ia_edicoes_card SET desfeito_em = now(), desfeito_por = $3 WHERE id = $1 AND owner_id = $2 AND desfeito_em IS NULL RETURNING id`, [eid, oid, quem.operador.slice(0, 120)]);
  if (!marcou.rowCount) return { ok: false, erro: "Essa alteração já foi desfeita.", status: 409 };
  await gravar(oid, e.lead_id, antes);
  const n = await nomes(oid);
  const texto = textoDaMudanca(depois, antes, n);
  await db.insert(leadHistoryTable).values({ ownerId: oid, leadId: e.lead_id, tipo: "nota", titulo: "Alteração do JOE desfeita", descricao: texto, operador: quem.operador });
  emitToPortal(oid, "kanban:card_atualizado", { leadId: e.lead_id });
  return { ok: true, edicao: eid, texto: `Desfeito. ${texto}` };
}
