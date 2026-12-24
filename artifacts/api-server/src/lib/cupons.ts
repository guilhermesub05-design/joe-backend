// ───────────────────────────────────────────────────────────
// melhorias-109 — Central 360º, pacote 2: os cupons (o banco). As contas moram em lib/cupons-regras.ts.
//
//   - os cupons da barbearia (criar, mudar, desligar/ligar), com quantas vezes foram usados e o desconto dado;
//   - na comanda aberta: os cupons que valem para ela (o aniversário vem da ficha 360º, a 108), aplicar e tirar;
//   - ao fechar a comanda: o desconto conta de novo com os itens daquela hora e o uso fica registrado.
// ───────────────────────────────────────────────────────────
import { and, desc, eq, gte, sql } from "drizzle-orm";
import {
  db, barbeariaCuponsTable, barbeariaCuponsUsosTable, barbeariaComandasTable, barbeariaComandaItensTable, barbeariaServicosTable,
  barbeariaProdutosTable, consumoClientesTable,
} from "@workspace/db";
import type { Transacao } from "./trilha";
import { hojeEmBrasilia } from "./financeiro-regras";
import { chaveDoTelefone } from "./barbearia-agenda-regras";
import { servicoGuardado } from "./barbearia-regras";
import { ErroDaAgenda } from "./barbearia-agenda";
import { cupomVale, lerCupom, resumoDoCupom, type Cupom, type ItemDaConta } from "./cupons-regras";

type Executor = typeof db | Transacao;
const CP = barbeariaCuponsTable, U = barbeariaCuponsUsosTable, C = barbeariaComandasTable, I = barbeariaComandaItensTable;
const S = barbeariaServicosTable, P = barbeariaProdutosTable, K = consumoClientesTable;

export const cupomDaLinha = (l: typeof CP.$inferSelect): Cupom & { id: number; ativo: boolean } => ({
  id: l.id, nome: l.nome, tipo: l.tipo === "valor" ? "valor" : l.tipo === "leve2" ? "leve2" : "percentual", valor: l.valor,
  alvo: (["tudo", "servicos", "categoria", "produtos", "bar", "item"] as const).find((a) => a === l.alvo) ?? "tudo", alvoRef: l.alvoRef, alvoNome: l.alvoNome,
  quando: l.quando === "periodo" ? "periodo" : l.quando === "aniversario" ? "aniversario" : "sempre", de: l.de, ate: l.ate, umaVez: l.umaVez, minimo: l.minimoCentavos,
  ativo: l.ativo,
});
const valoresDoCupom = (c: Cupom) => ({
  nome: c.nome, tipo: c.tipo, valor: c.valor, alvo: c.alvo, alvoRef: c.alvoRef, alvoNome: c.alvoNome, quando: c.quando, de: c.de, ate: c.ate,
  umaVez: c.umaVez, minimoCentavos: c.minimo,
});

/** Os serviços e os produtos que um cupom pode ter como alvo ("servico:<id>" → o nome). */
async function itensDoCatalogo(dono: number): Promise<Map<string, string>> {
  const [servicos, produtos] = await Promise.all([
    db.select({ id: S.id, nome: S.nome }).from(S).where(and(eq(S.ownerId, dono), eq(S.ativo, true))),
    db.select({ id: P.id, nome: P.nome, tipo: P.tipo }).from(P).where(and(eq(P.ownerId, dono), eq(P.ativo, true))),
  ]);
  const m = new Map<string, string>();
  for (const s of servicos) m.set(`servico:${s.id}`, s.nome);
  for (const p of produtos) m.set(`${p.tipo === "bar" ? "bar" : "produto"}:${p.id}`, p.nome);
  return m;
}

// ── Os cupons (Clientes › Cupons) ──────────────────────────────────────
export async function painelDosCupons(dono: number) {
  const hoje = hojeEmBrasilia(), mes = hoje.slice(0, 7);
  const [linhas, usos, itens, aniversariantes] = await Promise.all([
    db.select().from(CP).where(eq(CP.ownerId, dono)).orderBy(desc(CP.ativo), desc(CP.id)),
    db.select({ cupom: U.cupomId, n: sql<number>`count(*)::int`, v: sql<number>`coalesce(sum(${U.valorCentavos}), 0)::int`,
      nMes: sql<number>`count(*) FILTER (WHERE ${U.data} >= ${`${mes}-01`})::int`, vMes: sql<number>`coalesce(sum(${U.valorCentavos}) FILTER (WHERE ${U.data} >= ${`${mes}-01`}), 0)::int` })
      .from(U).where(eq(U.ownerId, dono)).groupBy(U.cupomId),
    itensDoCatalogo(dono),
    db.select({ n: sql<number>`count(*)::int` }).from(K).where(and(eq(K.ownerId, dono), eq(K.nascimentoMes, Number(hoje.slice(5, 7))))),
  ]);
  const porCupom = new Map(usos.map((u) => [u.cupom, u]));
  const cupons = linhas.map((l) => {
    const c = cupomDaLinha(l), u = porCupom.get(l.id);
    return {
      id: c.id, nome: c.nome, tipo: c.tipo, valor: c.valor, alvo: c.alvo, alvo_ref: c.alvoRef, quando: c.quando, de: c.de, ate: c.ate,
      uma_vez: c.umaVez, minimo_centavos: c.minimo, ativo: c.ativo, resumo: resumoDoCupom(c),
      usos: u?.n ?? 0, desconto_centavos: u?.v ?? 0, usos_mes: u?.nMes ?? 0, desconto_mes_centavos: u?.vMes ?? 0,
    };
  });
  return {
    hoje, cupons, itens: [...itens.entries()].map(([ref, nome]) => ({ ref, nome })),
    resumo: {
      ligados: cupons.filter((c) => c.ativo).length, usos_mes: cupons.reduce((t, c) => t + c.usos_mes, 0),
      desconto_mes_centavos: cupons.reduce((t, c) => t + c.desconto_mes_centavos, 0), aniversariantes: aniversariantes[0]?.n ?? 0,
    },
  };
}
export async function criarCupom(dono: number, corpo: unknown) {
  const lido = lerCupom(corpo, await itensDoCatalogo(dono));
  if (!lido.ok) throw new ErroDaAgenda(400, lido.erro);
  await db.insert(CP).values({ ownerId: dono, ...valoresDoCupom(lido.valor) });
}
export async function editarCupom(dono: number, id: number, corpo: unknown) {
  const lido = lerCupom(corpo, await itensDoCatalogo(dono));
  if (!lido.ok) throw new ErroDaAgenda(400, lido.erro);
  const [l] = await db.update(CP).set({ ...valoresDoCupom(lido.valor), atualizadoEm: new Date() }).where(and(eq(CP.id, id), eq(CP.ownerId, dono))).returning({ id: CP.id });
  if (!l) throw new ErroDaAgenda(404, "Cupom não encontrado.");
}
/** Desligar (sai das comandas; o histórico de usos fica) ou ligar de novo. */
export async function ligarCupom(dono: number, id: number, ativo: boolean) {
  const [l] = await db.update(CP).set({ ativo, atualizadoEm: new Date() }).where(and(eq(CP.id, id), eq(CP.ownerId, dono))).returning({ id: CP.id });
  if (!l) throw new ErroDaAgenda(404, "Cupom não encontrado.");
}

// ── O cupom na comanda ────────────────────────────────────────────────
/** Os itens da comanda do jeito que o cupom conta (a categoria do serviço vem do cadastro). */
export async function contaDosItens(exec: Executor, dono: number, comandaId: number): Promise<ItemDaConta[]> {
  const itens = await exec.select().from(I).where(and(eq(I.comandaId, comandaId), eq(I.ownerId, dono)));
  const ids = [...new Set(itens.filter((i) => i.tipo === "servico" && i.refId !== null).map((i) => i.refId!))];
  const servicos = ids.length ? await exec.select().from(S).where(and(eq(S.ownerId, dono), sql`${S.id} IN (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})`)) : [];
  const categoria = new Map(servicos.map((s) => [s.id, servicoGuardado(s.nome, s.dados).categoria]));
  return itens.map((i) => ({
    tipo: i.tipo, ref: i.refId, categoria: i.tipo === "servico" && i.refId !== null ? categoria.get(i.refId) ?? null : null,
    preco: i.precoCentavos, quantidade: i.quantidade, total: i.totalCentavos, clube: i.clubeCentavos,
  }));
}
/** O cliente da comanda para o cupom: o WhatsApp e o aniversário anotado na ficha. */
async function clienteDoCupom(exec: Executor, dono: number, telefone: string | null) {
  const chave = chaveDoTelefone(telefone);
  if (!chave) return { chave: null, aniversario: null };
  const [k] = await exec.select().from(K).where(and(eq(K.ownerId, dono), eq(K.telefoneChave, chave))).limit(1);
  return { chave, aniversario: k?.nascimentoDia && k.nascimentoMes ? { dia: k.nascimentoDia, mes: k.nascimentoMes } : null };
}
/** Quantas vezes o cliente já usou o cupom (no de aniversário, só neste ano). */
async function usosDoCliente(exec: Executor, dono: number, cupom: Cupom & { id: number }, chave: string | null, hoje: string): Promise<number> {
  if (!chave) return 0;
  const [r] = await exec.select({ n: sql<number>`count(*)::int` }).from(U).where(and(eq(U.ownerId, dono), eq(U.cupomId, cupom.id), eq(U.telefoneChave, chave),
    ...(cupom.quando === "aniversario" ? [gte(U.data, `${hoje.slice(0, 4)}-01-01`)] : [])));
  return r?.n ?? 0;
}
type ComandaL = typeof C.$inferSelect;
/** O cupom aplicado numa comanda aberta, contado agora (vale? quanto?). Fechada: o que ficou gravado no fechamento. */
export async function cupomNaComanda(exec: Executor, dono: number, c: ComandaL, hoje = hojeEmBrasilia()) {
  if (c.cupomId === null) return null;
  if (c.status !== "aberta") return { id: c.cupomId, nome: c.cupomNome ?? "Cupom", desconto_centavos: c.descontoCentavos, vale: c.descontoCentavos > 0, motivo: "" };
  const [l] = await exec.select().from(CP).where(and(eq(CP.id, c.cupomId), eq(CP.ownerId, dono))).limit(1);
  if (!l) return null;
  const cupom = cupomDaLinha(l), cli = await clienteDoCupom(exec, dono, c.clienteTelefone);
  const r = cupomVale(cupom, { hoje, temWhatsapp: !!cli.chave, aniversario: cli.aniversario, usosDoCliente: await usosDoCliente(exec, dono, cupom, cli.chave, hoje), itens: await contaDosItens(exec, dono, c.id) });
  return { id: cupom.id, nome: cupom.nome, desconto_centavos: r.desconto, vale: r.vale, motivo: r.motivo };
}
/** Os cupons ligados, contados para a comanda aberta (o que vale aparece para aplicar; o que não vale, com o motivo). */
export async function cuponsDaComanda(dono: number, comandaId: number) {
  const [c] = await db.select().from(C).where(and(eq(C.id, comandaId), eq(C.ownerId, dono))).limit(1);
  if (!c || c.status !== "aberta") return [];
  const hoje = hojeEmBrasilia();
  const ligados = await db.select().from(CP).where(and(eq(CP.ownerId, dono), eq(CP.ativo, true))).orderBy(desc(CP.id));
  if (!ligados.length) return [];
  const [cli, itens] = await Promise.all([clienteDoCupom(db, dono, c.clienteTelefone), contaDosItens(db, dono, c.id)]);
  const saida = [];
  for (const l of ligados) {
    const cupom = cupomDaLinha(l);
    const r = cupomVale(cupom, { hoje, temWhatsapp: !!cli.chave, aniversario: cli.aniversario, usosDoCliente: await usosDoCliente(db, dono, cupom, cli.chave, hoje), itens });
    saida.push({ id: cupom.id, nome: cupom.nome, resumo: resumoDoCupom(cupom), vale: r.vale, motivo: r.motivo, desconto_centavos: r.desconto, aplicado: c.cupomId === cupom.id });
  }
  return saida.sort((a, b) => Number(b.vale) - Number(a.vale));
}
export async function aplicarCupom(dono: number, comandaId: number, cupomId: unknown) {
  const id = Number(cupomId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new ErroDaAgenda(400, "Escolha o cupom.");
  const [c] = await db.select().from(C).where(and(eq(C.id, comandaId), eq(C.ownerId, dono))).limit(1);
  if (!c) throw new ErroDaAgenda(404, "Comanda não encontrada.");
  if (c.status !== "aberta") throw new ErroDaAgenda(409, "A comanda já foi fechada.");
  const [l] = await db.select().from(CP).where(and(eq(CP.id, id), eq(CP.ownerId, dono), eq(CP.ativo, true))).limit(1);
  if (!l) throw new ErroDaAgenda(404, "Cupom não encontrado.");
  const r = await cupomNaComanda(db, dono, { ...c, cupomId: l.id });
  if (!r?.vale) throw new ErroDaAgenda(409, r?.motivo || "Este cupom não vale para esta comanda.");
  await db.update(C).set({ cupomId: l.id, cupomNome: l.nome, atualizadoEm: new Date() }).where(eq(C.id, c.id));
}
export async function tirarCupom(dono: number, comandaId: number) {
  const [c] = await db.select().from(C).where(and(eq(C.id, comandaId), eq(C.ownerId, dono))).limit(1);
  if (!c) throw new ErroDaAgenda(404, "Comanda não encontrada.");
  if (c.status !== "aberta") throw new ErroDaAgenda(409, "A comanda já foi fechada.");
  await db.update(C).set({ cupomId: null, cupomNome: null, atualizadoEm: new Date() }).where(eq(C.id, c.id));
}
/** No fechamento (dentro da transação): o desconto de agora e o uso registrado. Não valendo mais, o cupom sai da comanda. */
export async function descontoNoFechamento(tx: Transacao, dono: number, c: ComandaL, hoje: string) {
  const r = await cupomNaComanda(tx, dono, c, hoje);
  if (!r) return { desconto: 0, nome: null as string | null, id: null as number | null };
  if (!r.vale) return { desconto: 0, nome: null, id: null };
  return { desconto: r.desconto_centavos, nome: r.nome, id: r.id };
}
export async function registrarUsoDoCupom(tx: Transacao, dono: number, c: ComandaL, cupom: { id: number; desconto: number }, data: string) {
  await tx.insert(U).values({
    ownerId: dono, cupomId: cupom.id, comandaId: c.id, telefoneChave: chaveDoTelefone(c.clienteTelefone), clienteNome: c.clienteNome,
    valorCentavos: cupom.desconto, data,
  });
}
