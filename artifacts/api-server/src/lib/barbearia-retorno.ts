// ───────────────────────────────────────────────────────────
// melhorias-107 — Barbearia Pro, pacote 4: Retenção e vendas (o banco). As contas moram em
// lib/barbearia-retorno-regras.ts.
//
// O cliente é o WhatsApp dele (o DDD e os 8 últimos números, como nas faltas da 105 e no clube da 106). As
// visitas são as comandas fechadas e os horários concluídos; quem não deixou o WhatsApp não entra.
//   - painelDoRetorno: a lista "Hora de voltar" e a lista "Recompra", com a mensagem pronta do WhatsApp;
//   - registrarContato: "chamei" (o cliente sai das duas listas por uns dias; conta para "voltaram depois do chamado");
//   - clienteDaComanda: a memória do corte (a preferência fixa e as notas das últimas vezes), o tempo de volta e
//     as sugestões de venda da comanda aberta;
//   - gravarMemoria / gravarPreferencia: o que o barbeiro anota.
// ───────────────────────────────────────────────────────────
import type { Request } from "express";
import { and, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import {
  db, barbeariaMemoriasTable, barbeariaRetornoContatosTable, barbeariaComandasTable, barbeariaComandaItensTable, barbeariaProdutosTable,
  companiesTable,
} from "@workspace/db";
import { hojeEmBrasilia } from "./financeiro-regras";
import { chaveDoTelefone, somarDias } from "./barbearia-agenda-regras";
import { ErroDaAgenda, servicosDaAgenda } from "./barbearia-agenda";
import { clubeDosTelefones } from "./barbearia-clube";
import {
  combinaCom, juntarSugestoes, lembrarRecompra, msgDeRecompra, msgDeVolta, naHoraDeVoltar, oDeSempre, recompraDoProduto, retornoDoCliente,
  textoDaNota, chaveDoItem, type ItemDaComanda,
} from "./barbearia-retorno-regras";

const M = barbeariaMemoriasTable, K = barbeariaRetornoContatosTable, C = barbeariaComandasTable, I = barbeariaComandaItensTable, P = barbeariaProdutosTable;
/** Quanto do histórico conta: as visitas (o ciclo), as compras (a recompra) e a casa (o que combina). */
const JANELA_DAS_VISITAS = 240, JANELA_DAS_COMPRAS = 180, JANELA_DA_CASA = 90;
/** Os 8 últimos números do telefone, em SQL: o filtro grosso; a chave inteira é conferida aqui (chaveDoTelefone). */
const fimDoTelefone = (coluna: unknown) => sql`right(regexp_replace(${coluna}, '[^0-9]', '', 'g'), 8)`;
const texto = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");

async function nomeDaCasa(dono: number): Promise<string> {
  const [e] = await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, dono)).limit(1);
  return e?.nome?.trim() || "a barbearia";
}

type Visitante = { chave: string; nome: string; telefone: string; datas: Set<string>; ultimaData: string; barbeiro: string | null };
/** As visitas (comanda fechada ou horário concluído) por WhatsApp. Com `fim8`, só as daquele cliente. */
async function visitas(dono: number, desde: string, fim8?: string): Promise<Map<string, Visitante>> {
  const filtroC = fim8 ? sql`AND ${fimDoTelefone(sql.raw("cliente_telefone"))} = ${fim8}` : sql``;
  const r = await db.execute(sql`
    SELECT cliente_telefone AS tel, cliente_nome AS nome, data::text AS data, barbeiro_nome AS barbeiro FROM barbearia_comandas
      WHERE owner_id = ${dono} AND status = 'fechada' AND cliente_telefone IS NOT NULL AND data >= ${desde} ${filtroC}
    UNION ALL
    SELECT cliente_telefone, cliente_nome, data::text, barbeiro_nome FROM barbearia_agendamentos
      WHERE owner_id = ${dono} AND status = 'concluido' AND cliente_telefone IS NOT NULL AND data >= ${desde} ${filtroC}
    ORDER BY 3`);
  const mapa = new Map<string, Visitante>();
  for (const l of r.rows as { tel: string; nome: string; data: string; barbeiro: string | null }[]) {
    const chave = chaveDoTelefone(l.tel);
    if (!chave) continue;
    const v = mapa.get(chave) ?? { chave, nome: l.nome, telefone: l.tel, datas: new Set<string>(), ultimaData: l.data, barbeiro: l.barbeiro };
    v.datas.add(l.data);
    if (l.data >= v.ultimaData) { v.ultimaData = l.data; v.nome = l.nome || v.nome; v.telefone = l.tel; v.barbeiro = l.barbeiro ?? v.barbeiro; }
    mapa.set(chave, v);
  }
  return mapa;
}

/** Os produtos de revenda comprados (a última compra de cada um, por cliente), dos que têm a duração. */
type Compra = { chave: string; nome: string; telefone: string; produto: number; data: string; quantidade: number };
async function compras(dono: number, desde: string, fim8?: string): Promise<Compra[]> {
  const linhas = await db.select({ tel: C.clienteTelefone, nome: C.clienteNome, data: C.data, produto: I.refId, quantidade: I.quantidade })
    .from(I).innerJoin(C, eq(C.id, I.comandaId))
    .where(and(eq(C.ownerId, dono), eq(C.status, "fechada"), isNotNull(C.clienteTelefone), eq(I.tipo, "produto"), isNotNull(I.refId), gte(C.data, desde),
      ...(fim8 ? [sql`${fimDoTelefone(C.clienteTelefone)} = ${fim8}`] : [])));
  const ultima = new Map<string, Compra>();
  for (const l of linhas) {
    const chave = chaveDoTelefone(l.tel);
    if (!chave || l.produto === null) continue;
    const k = `${chave}:${l.produto}`, ja = ultima.get(k);
    if (!ja || l.data > ja.data) ultima.set(k, { chave, nome: l.nome, telefone: l.tel!, produto: l.produto, data: l.data, quantidade: l.quantidade });
    else if (l.data === ja.data) ja.quantidade += l.quantidade;
  }
  return [...ultima.values()];
}

/** O último "chamei" de cada cliente (e de cada produto, na recompra). */
async function contatosDesde(dono: number, desde: string) {
  return db.select().from(K).where(and(eq(K.ownerId, dono), gte(K.data, desde))).orderBy(desc(K.data), desc(K.id));
}

// ── A aba Retorno ─────────────────────────────────────────────────────
export async function painelDoRetorno(dono: number) {
  const hoje = hojeEmBrasilia();
  const [clientes, compradas, contatos, casa, produtos, marcadosR] = await Promise.all([
    visitas(dono, somarDias(hoje, -JANELA_DAS_VISITAS)), compras(dono, somarDias(hoje, -JANELA_DAS_COMPRAS)),
    contatosDesde(dono, somarDias(hoje, -JANELA_DAS_VISITAS)), nomeDaCasa(dono),
    db.select().from(P).where(and(eq(P.ownerId, dono), eq(P.ativo, true), isNotNull(P.duracaoDias))),
    db.execute(sql`SELECT cliente_telefone AS tel, min(data)::text AS data FROM barbearia_agendamentos
      WHERE owner_id = ${dono} AND status = 'agendado' AND data >= ${hoje} AND cliente_telefone IS NOT NULL GROUP BY cliente_telefone`),
  ]);
  const marcados = new Map<string, string>();
  for (const l of marcadosR.rows as { tel: string; data: string }[]) {
    const k = chaveDoTelefone(l.tel);
    if (k && (!marcados.has(k) || l.data < marcados.get(k)!)) marcados.set(k, l.data);
  }
  // Quem foi chamado (por qualquer motivo) sai das duas listas por uns dias: uma mensagem por vez.
  const chamado = (chave: string): string | null => contatos.find((x) => x.telefoneChave === chave)?.data ?? null;
  const clube = await clubeDosTelefones(dono, [...clientes.values()].map((v) => v.telefone));

  const voltar = [];
  for (const v of clientes.values()) {
    const r = retornoDoCliente([...v.datas], hoje);
    if (!r || !naHoraDeVoltar(r, { marcado: marcados.has(v.chave), chamadoEm: chamado(v.chave), hoje })) continue;
    voltar.push({
      telefone: v.telefone, cliente: v.nome, ultima: r.ultima, desde: r.desde, ciclo: r.ciclo, base: r.base, atraso: r.atraso, visitas: r.visitas,
      barbeiro: v.barbeiro, clube: clube.get(v.chave)?.plano ?? null, msg: msgDeVolta(v.nome, r.desde, casa),
    });
  }
  voltar.sort((a, b) => a.atraso - b.atraso || b.visitas - a.visitas);

  const porProduto = new Map(produtos.map((p) => [p.id, p]));
  const recompra = [];
  for (const c of compradas) {
    const p = porProduto.get(c.produto);
    if (!p || !p.duracaoDias) continue;
    const r = recompraDoProduto({ compra: c.data, quantidade: c.quantidade, duracao: p.duracaoDias, hoje });
    if (!lembrarRecompra({ faltam: r.faltam, compra: c.data, chamadoEm: chamado(c.chave), hoje })) continue;
    recompra.push({
      telefone: c.telefone, cliente: c.nome, produto_id: p.id, produto: p.nome, compra: c.data, quantidade: c.quantidade, duracao: p.duracaoDias,
      acaba: r.acaba, faltam: r.faltam, msg: msgDeRecompra(c.nome, p.nome, casa),
    });
  }
  recompra.sort((a, b) => a.faltam - b.faltam);

  // Voltaram depois do chamado (no mês): quem foi chamado e veio (no mesmo dia ou depois) do primeiro chamado do mês.
  const comeco = `${hoje.slice(0, 7)}-01`;
  const primeiro = new Map<string, string>();
  for (const x of contatos) if (x.data >= comeco && (!primeiro.has(x.telefoneChave) || x.data < primeiro.get(x.telefoneChave)!)) primeiro.set(x.telefoneChave, x.data);
  let voltaram = 0;
  for (const [chave, data] of primeiro) if ([...(clientes.get(chave)?.datas ?? [])].some((d) => d >= data)) voltaram++;
  return { hoje, casa, voltar, recompra, resumo: { voltar: voltar.length, recompra: recompra.length, chamados_mes: primeiro.size, voltaram_mes: voltaram } };
}

/** "Chamei": o cliente sai da lista por uns dias (e conta para "voltaram depois do chamado"). */
export async function registrarContato(req: Request, dono: number, corpo: Record<string, unknown>): Promise<void> {
  const chave = chaveDoTelefone(corpo.telefone);
  if (!chave) throw new ErroDaAgenda(400, "WhatsApp do cliente inválido.");
  const tipo = corpo.tipo === "recompra" ? "recompra" : "voltar";
  let produto: { id: number; nome: string } | null = null;
  if (tipo === "recompra") {
    const id = Number(corpo.produto_id);
    const [p] = Number.isSafeInteger(id) && id > 0 ? await db.select({ id: P.id, nome: P.nome }).from(P).where(and(eq(P.id, id), eq(P.ownerId, dono))).limit(1) : [];
    if (!p) throw new ErroDaAgenda(404, "Produto não encontrado.");
    produto = p;
  }
  await db.insert(K).values({
    ownerId: dono, telefoneChave: chave, clienteNome: texto(corpo.cliente, 80) || "Cliente", tipo, produtoId: produto?.id ?? null, produtoNome: produto?.nome ?? null,
    data: hojeEmBrasilia(), criadoPorNome: req.user?.name ?? null,
  });
}

// ── A comanda: a memória do corte, o tempo de volta e as sugestões ─────
async function comandaDoDono(dono: number, id: number) {
  const [c] = await db.select().from(C).where(and(eq(C.id, id), eq(C.ownerId, dono))).limit(1);
  if (!c) throw new ErroDaAgenda(404, "Comanda não encontrada.");
  return c;
}
const notaParaTela = (m: typeof M.$inferSelect) => ({ id: m.id, data: m.data, barbeiro: m.barbeiroNome, servicos: m.servicos, nota: m.nota, por: m.criadoPorNome });

export async function clienteDaComanda(dono: number, comandaId: number) {
  const c = await comandaDoDono(dono, comandaId);
  const chave = chaveDoTelefone(c.clienteTelefone);
  if (!chave) return { tem_whatsapp: false, retorno: null, memoria: null, sugestoes: [] };
  const fim8 = chave.slice(-8), hoje = hojeEmBrasilia();
  const [doCliente, memorias] = await Promise.all([
    visitas(dono, somarDias(hoje, -JANELA_DAS_VISITAS), fim8),
    db.select().from(M).where(and(eq(M.ownerId, dono), eq(M.telefoneChave, chave))).orderBy(desc(M.fixa), desc(M.data), desc(M.id)).limit(12),
  ]);
  const antes = [...(doCliente.get(chave)?.datas ?? [])].filter((d) => d < c.data);
  const r = retornoDoCliente(antes, c.data);
  const fixa = memorias.find((m) => m.fixa) ?? null, desta = memorias.find((m) => m.comandaId === c.id) ?? null;
  const memoria = {
    fixa: fixa ? notaParaTela(fixa) : null, desta: desta ? notaParaTela(desta) : null,
    anteriores: memorias.filter((m) => !m.fixa && m.comandaId !== c.id && m.data <= c.data).slice(0, 2).map(notaParaTela),
  };
  return {
    tem_whatsapp: true, retorno: r && { ultima: r.ultima, desde: r.desde, ciclo: r.ciclo, base: r.base, visitas: r.visitas },
    memoria, sugestoes: c.status === "aberta" ? await sugestoesDaComanda(dono, c, chave, hoje) : [],
  };
}

async function sugestoesDaComanda(dono: number, c: typeof C.$inferSelect, chave: string, hoje: string) {
  const fim8 = chave.slice(-8);
  const [atuaisL, minhasL, casaL, servicos, produtos, compradas] = await Promise.all([
    db.select({ tipo: I.tipo, ref: I.refId, nome: I.nome }).from(I).where(eq(I.comandaId, c.id)),
    db.select({ id: C.id, tel: C.clienteTelefone }).from(C)
      .where(and(eq(C.ownerId, dono), eq(C.status, "fechada"), sql`${fimDoTelefone(C.clienteTelefone)} = ${fim8}`)).orderBy(desc(C.data), desc(C.id)).limit(12),
    db.select({ comanda: I.comandaId, tipo: I.tipo, ref: I.refId, nome: I.nome }).from(I).innerJoin(C, eq(C.id, I.comandaId))
      .where(and(eq(C.ownerId, dono), eq(C.status, "fechada"), gte(C.data, somarDias(hoje, -JANELA_DA_CASA)), isNotNull(I.refId))).limit(30_000),
    servicosDaAgenda(dono),
    db.select().from(P).where(and(eq(P.ownerId, dono), eq(P.ativo, true))),
    compras(dono, somarDias(hoje, -JANELA_DAS_COMPRAS), fim8),
  ]);
  const comoItem = (l: { tipo: string; ref: number | null; nome: string }): ItemDaComanda | null => (l.ref === null ? null : { tipo: l.tipo, ref: l.ref, nome: l.nome });
  const atuais = atuaisL.map(comoItem).filter((x): x is ItemDaComanda => !!x);
  const chavesAtuais = new Set(atuais.map(chaveDoItem));
  // As últimas comandas deste cliente (a chave inteira conferida), com os itens.
  const minhas = minhasL.filter((x) => chaveDoTelefone(x.tel) === chave).slice(0, 6).map((x) => x.id);
  const itensMinhas = minhas.length ? await db.select({ comanda: I.comandaId, tipo: I.tipo, ref: I.refId, nome: I.nome }).from(I).where(inArray(I.comandaId, minhas)) : [];
  const agrupar = (ls: { comanda: number; tipo: string; ref: number | null; nome: string }[], ordem?: number[]) => {
    const g = new Map<number, ItemDaComanda[]>();
    for (const l of ls) { const i = comoItem(l); if (i) g.set(l.comanda, [...(g.get(l.comanda) ?? []), i]); }
    return ordem ? ordem.map((id) => g.get(id) ?? []) : [...g.values()];
  };
  // Só o que dá para vender agora: o serviço com preço, o produto ativo com estoque (o nome e o preço de hoje).
  const vendaveis = new Map<string, { nome: string; preco: number }>();
  for (const s of servicos) vendaveis.set(chaveDoItem({ tipo: "servico", ref: s.id }), { nome: s.nome, preco: s.preco });
  for (const p of produtos) if (p.estoque === null || p.estoque > 0) vendaveis.set(chaveDoItem({ tipo: p.tipo === "bar" ? "bar" : "produto", ref: p.id }), { nome: p.nome, preco: p.precoCentavos });
  const pode = (i: ItemDaComanda) => vendaveis.has(chaveDoItem(i)) && !chavesAtuais.has(chaveDoItem(i));
  const porProduto = new Map(produtos.map((p) => [p.id, p]));
  const recompra = compradas.filter((x) => x.chave === chave).map((x) => {
    const p = porProduto.get(x.produto);
    if (!p?.duracaoDias) return null;
    const r = recompraDoProduto({ compra: x.data, quantidade: x.quantidade, duracao: p.duracaoDias, hoje });
    return r.faltam <= 7 && r.faltam >= -30 ? { item: { tipo: "produto", ref: p.id, nome: p.nome }, faltam: r.faltam } : null;
  }).filter((x): x is { item: ItemDaComanda; faltam: number } => !!x && pode(x.item)).sort((a, b) => a.faltam - b.faltam);
  const sempre = oDeSempre(agrupar(itensMinhas, minhas), chavesAtuais).filter(pode);
  const combina = combinaCom(agrupar(casaL).map((cs) => cs.filter((i) => vendaveis.has(chaveDoItem(i)))), atuais);
  return juntarSugestoes({ recompra, sempre, combina: combina && pode(combina.item) ? combina : null }).map((s) => {
    const v = vendaveis.get(chaveDoItem(s))!;
    return { ...s, nome: v.nome, preco_centavos: v.preco };
  });
}

/** A nota desta comanda ("como foi feito hoje"): uma por comanda; em branco, apaga. */
export async function gravarMemoria(req: Request, dono: number, comandaId: number, nota: unknown) {
  const c = await comandaDoDono(dono, comandaId);
  const chave = chaveDoTelefone(c.clienteTelefone);
  if (!chave) throw new ErroDaAgenda(409, "Sem o WhatsApp do cliente, a memória do corte não tem onde ficar.");
  const t = textoDaNota(nota);
  const [ja] = await db.select({ id: M.id }).from(M).where(and(eq(M.ownerId, dono), eq(M.comandaId, c.id))).limit(1);
  if (!t) {
    if (ja) await db.delete(M).where(eq(M.id, ja.id));
  } else {
    const itens = await db.select({ tipo: I.tipo, nome: I.nome, barbeiro: I.barbeiroNome }).from(I).where(eq(I.comandaId, c.id));
    const servicos = itens.filter((i) => i.tipo === "servico");
    const valores = {
      telefoneChave: chave, clienteNome: c.clienteNome, nota: t, data: c.data, barbeiroNome: servicos[0]?.barbeiro ?? c.barbeiroNome,
      servicos: servicos.map((i) => i.nome).join(", ").slice(0, 200) || null, criadoPorNome: req.user?.name ?? null, atualizadoEm: new Date(),
    };
    if (ja) await db.update(M).set(valores).where(eq(M.id, ja.id));
    else await db.insert(M).values({ ownerId: dono, comandaId: c.id, fixa: false, ...valores });
  }
  return clienteDaComanda(dono, c.id);
}

/** A preferência fixa do cliente (vale para todas as vezes): uma por cliente; em branco, apaga. */
export async function gravarPreferencia(req: Request, dono: number, comandaId: number, valor: unknown) {
  const c = await comandaDoDono(dono, comandaId);
  const chave = chaveDoTelefone(c.clienteTelefone);
  if (!chave) throw new ErroDaAgenda(409, "Sem o WhatsApp do cliente, a preferência não tem onde ficar.");
  const t = textoDaNota(valor, 300);
  const [ja] = await db.select({ id: M.id }).from(M).where(and(eq(M.ownerId, dono), eq(M.telefoneChave, chave), eq(M.fixa, true))).limit(1);
  if (!t) {
    if (ja) await db.delete(M).where(eq(M.id, ja.id));
  } else if (ja) {
    await db.update(M).set({ nota: t, clienteNome: c.clienteNome, data: hojeEmBrasilia(), criadoPorNome: req.user?.name ?? null, atualizadoEm: new Date() }).where(eq(M.id, ja.id));
  } else {
    await db.insert(M).values({ ownerId: dono, telefoneChave: chave, clienteNome: c.clienteNome, comandaId: null, fixa: true, nota: t, data: hojeEmBrasilia(), criadoPorNome: req.user?.name ?? null });
  }
  return clienteDaComanda(dono, c.id);
}
