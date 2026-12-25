// ───────────────────────────────────────────────────────────
// melhorias-108 — Central 360º, pacote 1: a Ficha 360º do cliente (o banco). As contas moram em
// lib/clientes-360-regras.ts e lib/barbearia-retorno-regras.ts.
//
// O cliente é o WhatsApp dele. Junta, sem tabela nova de visitas:
//   - as comandas fechadas (o que pagou: o total menos o que o clube cobriu) e os horários concluídos sem comanda;
//   - as faltas e o próximo horário marcado; o clube (o plano e as mensalidades); a memória do corte (107);
//   - o que a barbearia anota na ficha (consumo_clientes): o nome, o e-mail e o aniversário.
// ───────────────────────────────────────────────────────────
import type { Request } from "express";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, consumoClientesTable, barbeariaMemoriasTable, barbeariaCuponsTable } from "@workspace/db";
import { hojeEmBrasilia } from "./financeiro-regras";
import { reais } from "./precificacao-regras";
import { msgDeAniversario, presenteDoCupom } from "./cupons-regras"; // melhorias-109
import { cupomDaLinha } from "./cupons";
import { chaveDoTelefone, horaDe } from "./barbearia-agenda-regras";
import { ErroDaAgenda } from "./barbearia-agenda";
import { retornoDoCliente, recompraDoProduto } from "./barbearia-retorno-regras";
import { situacaoDoAssinante } from "./barbearia-clube-regras";
import {
  aniversarioNoMes, bateNaBusca, diasParaOAniversario, lerDadosDoCliente, limiteDoVip, maisFrequentes, situacaoDoCliente,
  type Aniversario, type Situacao,
} from "./clientes-360-regras";

const K = consumoClientesTable, M = barbeariaMemoriasTable;
const fim8Sql = (coluna: string) => sql`right(regexp_replace(${sql.raw(coluna)}, '[^0-9]', '', 'g'), 8)`;
const linhas = <T>(r: { rows: unknown[] }): T[] => r.rows as T[];

type Acumulado = {
  chave: string; nome: string; nomeData: string; telefone: string | null; datas: Set<string>; gasto: number; mensalidades: number; faltas: number;
  marcado: string | null; clube: { plano: string; pagoAte: string | null; status: string } | null; dados: typeof K.$inferSelect | null; naComanda: boolean;
};
/** Tudo o que o cliente consumiu, por WhatsApp. Com `fim8`, só um cliente (o filtro grosso; a chave é conferida aqui). */
async function acumulados(dono: number, fim8?: string): Promise<Map<string, Acumulado>> {
  const hoje = hojeEmBrasilia();
  const so = (coluna: string) => (fim8 ? sql`AND ${fim8Sql(coluna)} = ${fim8}` : sql``);
  const soChave = (coluna: string) => (fim8 ? sql`AND right(${sql.raw(coluna)}, 8) = ${fim8}` : sql``);
  const [comandas, horarios, faltas, futuros, clube, mensal, dados, abertas] = await Promise.all([
    db.execute(sql`
      SELECT c.cliente_telefone AS tel, array_agg(DISTINCT c.data::text) AS datas,
        coalesce(sum(c.total_centavos - coalesce(cl.clube, 0) - c.desconto_centavos), 0)::bigint AS gasto,
        (array_agg(c.cliente_nome ORDER BY c.data DESC, c.id DESC))[1] AS nome, max(c.data)::text AS ultima
      FROM barbearia_comandas c
      LEFT JOIN (SELECT comanda_id, sum(clube_centavos) AS clube FROM barbearia_comanda_itens WHERE owner_id = ${dono} GROUP BY comanda_id) cl ON cl.comanda_id = c.id
      WHERE c.owner_id = ${dono} AND c.status = 'fechada' AND c.cliente_telefone IS NOT NULL ${so("c.cliente_telefone")}
      GROUP BY c.cliente_telefone`),
    db.execute(sql`
      SELECT a.cliente_telefone AS tel, array_agg(DISTINCT a.data::text) AS datas, coalesce(sum(a.preco_centavos), 0)::bigint AS gasto,
        (array_agg(a.cliente_nome ORDER BY a.data DESC, a.id DESC))[1] AS nome, max(a.data)::text AS ultima
      FROM barbearia_agendamentos a
      WHERE a.owner_id = ${dono} AND a.status = 'concluido' AND a.cliente_telefone IS NOT NULL ${so("a.cliente_telefone")}
        AND NOT EXISTS (SELECT 1 FROM barbearia_comandas c WHERE c.owner_id = ${dono} AND c.agendamento_id = a.id)
      GROUP BY a.cliente_telefone`),
    db.execute(sql`SELECT a.cliente_telefone AS tel, count(*)::int AS n, (array_agg(a.cliente_nome ORDER BY a.data DESC))[1] AS nome, max(a.data)::text AS ultima
      FROM barbearia_agendamentos a WHERE a.owner_id = ${dono} AND a.status = 'faltou' AND a.cliente_telefone IS NOT NULL ${so("a.cliente_telefone")}
      GROUP BY a.cliente_telefone`),
    db.execute(sql`SELECT a.cliente_telefone AS tel, min(a.data)::text AS data, (array_agg(a.cliente_nome ORDER BY a.data))[1] AS nome
      FROM barbearia_agendamentos a WHERE a.owner_id = ${dono} AND a.status = 'agendado' AND a.data >= ${hoje} AND a.cliente_telefone IS NOT NULL ${so("a.cliente_telefone")}
      GROUP BY a.cliente_telefone`),
    db.execute(sql`SELECT s.telefone_chave AS chave, s.telefone AS tel, s.cliente_nome AS nome, s.status, s.pago_ate::text AS pago_ate, p.nome AS plano
      FROM barbearia_clube_assinantes s JOIN barbearia_clube_planos p ON p.id = s.plano_id
      WHERE s.owner_id = ${dono} AND s.telefone_chave IS NOT NULL ${soChave("s.telefone_chave")} ORDER BY s.id`),
    db.execute(sql`SELECT s.telefone_chave AS chave, coalesce(sum(m.valor_centavos), 0)::bigint AS v
      FROM barbearia_clube_mensalidades m JOIN barbearia_clube_assinantes s ON s.id = m.assinante_id
      WHERE m.owner_id = ${dono} AND s.telefone_chave IS NOT NULL ${soChave("s.telefone_chave")} GROUP BY s.telefone_chave`),
    db.select().from(K).where(and(eq(K.ownerId, dono), ...(fim8 ? [sql`right(${K.telefoneChave}, 8) = ${fim8}`] : []))),
    // melhorias-109: quem está com a comanda aberta já tem ficha (o aniversário dá para anotar na primeira visita).
    db.execute(sql`SELECT c.cliente_telefone AS tel, (array_agg(c.cliente_nome ORDER BY c.id DESC))[1] AS nome
      FROM barbearia_comandas c WHERE c.owner_id = ${dono} AND c.status = 'aberta' AND c.cliente_telefone IS NOT NULL ${so("c.cliente_telefone")}
      GROUP BY c.cliente_telefone`),
  ]);
  const mapa = new Map<string, Acumulado>();
  const pegar = (chave: string, nome: string | null, tel: string | null, data: string): Acumulado => {
    let x = mapa.get(chave);
    if (!x) { x = { chave, nome: nome || "Cliente", nomeData: "", telefone: tel, datas: new Set(), gasto: 0, mensalidades: 0, faltas: 0, marcado: null, clube: null, dados: null, naComanda: false }; mapa.set(chave, x); }
    if (nome && data >= x.nomeData) { x.nome = nome; x.nomeData = data; if (tel) x.telefone = tel; }
    return x;
  };
  type Consumo = { tel: string; datas: string[]; gasto: string | number; nome: string; ultima: string };
  for (const l of [...linhas<Consumo>(comandas), ...linhas<Consumo>(horarios)]) {
    const k = chaveDoTelefone(l.tel);
    if (!k) continue;
    const x = pegar(k, l.nome, l.tel, l.ultima);
    for (const d of l.datas ?? []) x.datas.add(d);
    x.gasto += Number(l.gasto) || 0;
  }
  for (const l of linhas<{ tel: string; n: number; nome: string; ultima: string }>(faltas)) {
    const k = chaveDoTelefone(l.tel);
    if (k) pegar(k, l.nome, l.tel, "").faltas += Number(l.n) || 0;
  }
  for (const l of linhas<{ tel: string; data: string; nome: string }>(futuros)) {
    const k = chaveDoTelefone(l.tel);
    if (!k) continue;
    const x = pegar(k, l.nome, l.tel, "");
    if (!x.marcado || l.data < x.marcado) x.marcado = l.data;
  }
  for (const l of linhas<{ chave: string; tel: string | null; nome: string; status: string; pago_ate: string | null; plano: string }>(clube)) {
    if (l.status === "cancelado" && !(l.pago_ate && l.pago_ate >= hoje)) continue;
    pegar(l.chave, l.nome, l.tel, "").clube = { plano: l.plano, pagoAte: l.pago_ate, status: l.status }; // o mais novo fica
  }
  for (const l of linhas<{ chave: string; v: string | number }>(mensal)) {
    const x = mapa.get(l.chave);
    if (x) x.mensalidades += Number(l.v) || 0;
  }
  for (const l of linhas<{ tel: string; nome: string }>(abertas)) {
    const k = chaveDoTelefone(l.tel);
    if (k) pegar(k, l.nome, l.tel, "").naComanda = true;
  }
  for (const d of dados) {
    const x = mapa.get(d.telefoneChave);
    if (!x) continue;
    x.dados = d;
    if (d.nome) x.nome = d.nome;
  }
  return mapa;
}
const aniversarioDe = (d: typeof K.$inferSelect | null): Aniversario | null =>
  d && d.nascimentoDia && d.nascimentoMes ? { dia: d.nascimentoDia, mes: d.nascimentoMes, ano: d.nascimentoAno } : null;

// ── A lista (a aba Clientes) ──────────────────────────────────────────
const FILTROS = new Set(["todos", "fiel", "em_risco", "sumido", "novo", "aniversario", "clube", "vip"]);
const LIMITE_DA_LISTA = 500;
export async function listaDeClientes(dono: number, o: { busca: unknown; filtro: unknown; ordem: unknown }) {
  const hoje = hojeEmBrasilia();
  const todos = [...(await acumulados(dono)).values()].map((x) => {
    const r = retornoDoCliente([...x.datas], hoje);
    const aniversario = aniversarioDe(x.dados);
    return {
      chave: x.chave, telefone: x.telefone, nome: x.nome, visitas: r?.visitas ?? 0, gasto_centavos: x.gasto + x.mensalidades,
      ticket_centavos: r ? Math.round(x.gasto / r.visitas) : 0, ultima: r?.ultima ?? null, desde: r?.desde ?? null,
      ciclo: r?.base === "historico" ? r.ciclo : null, situacao: situacaoDoCliente(r, !!x.marcado) as Situacao, marcado: x.marcado,
      clube: x.clube?.plano ?? null, faltas: x.faltas, aniversario: aniversario && { dia: aniversario.dia, mes: aniversario.mes },
      aniversario_no_mes: aniversarioNoMes(aniversario, hoje), vip: false, na_comanda: x.naComanda,
    };
  });
  const vip = limiteDoVip(todos.map((c) => c.gasto_centavos));
  for (const c of todos) c.vip = vip !== null && c.gasto_centavos >= vip;
  const conta = (s: Situacao) => todos.filter((c) => c.situacao === s).length;
  const resumo = {
    clientes: todos.length, fiel: conta("fiel"), em_risco: conta("em_risco"), sumido: conta("sumido"), novo: conta("novo"),
    aniversario: todos.filter((c) => c.aniversario_no_mes).length, clube: todos.filter((c) => c.clube).length, vip: todos.filter((c) => c.vip).length, vip_a_partir: vip,
  };
  const filtro = typeof o.filtro === "string" && FILTROS.has(o.filtro) ? o.filtro : "todos";
  const busca = typeof o.busca === "string" ? o.busca.slice(0, 60) : "";
  const filtrados = todos.filter((c) => bateNaBusca(busca, c.nome, c.telefone) && (
    filtro === "todos" || c.situacao === filtro || (filtro === "aniversario" && c.aniversario_no_mes) || (filtro === "clube" && !!c.clube) || (filtro === "vip" && c.vip)));
  const ordem = o.ordem === "gasto" || o.ordem === "visitas" || o.ordem === "nome" || o.ordem === "aniversario" ? o.ordem : "recentes";
  const nome = (a: { nome: string }, b: { nome: string }) => a.nome.localeCompare(b.nome, "pt-BR");
  filtrados.sort((a, b) =>
    ordem === "gasto" ? b.gasto_centavos - a.gasto_centavos || nome(a, b)
    : ordem === "visitas" ? b.visitas - a.visitas || nome(a, b)
    : ordem === "nome" ? nome(a, b)
    : ordem === "aniversario" ? (a.aniversario ? diasParaOAniversario({ ...a.aniversario, ano: null }, hoje) : 999) - (b.aniversario ? diasParaOAniversario({ ...b.aniversario, ano: null }, hoje) : 999) || nome(a, b)
    : (b.ultima ?? b.marcado ?? "").localeCompare(a.ultima ?? a.marcado ?? "") || nome(a, b));
  return { hoje, filtro, ordem, resumo, total: filtrados.length, clientes: filtrados.slice(0, LIMITE_DA_LISTA) };
}

// ── A ficha ────────────────────────────────────────────────────────────
const chaveValida = (v: unknown): string | null => (typeof v === "string" && /^\d{10}$/.test(v) ? v : null);
export async function fichaDoCliente(dono: number, chaveBruta: unknown) {
  const chave = chaveValida(chaveBruta) ?? chaveDoTelefone(chaveBruta);
  if (!chave) throw new ErroDaAgenda(404, "Cliente não encontrado.");
  const fim8 = chave.slice(-8), hoje = hojeEmBrasilia();
  const x = (await acumulados(dono, fim8)).get(chave);
  if (!x) throw new ErroDaAgenda(404, "Cliente não encontrado.");
  type ComandaL = { id: number; numero: number; data: string; total: number; barbeiro: string | null; tel: string; cupom: string | null; desconto: number };
  type HorarioL = { id: number; data: string; inicio: number; servico: string; barbeiro: string; status: string; preco: number; tel: string };
  const [comandasR, horariosR, memorias, contatosR, assinantesR, mensalR, produtosR] = await Promise.all([
    db.execute(sql`SELECT id, numero, data::text AS data, total_centavos - desconto_centavos AS total, barbeiro_nome AS barbeiro, cliente_telefone AS tel, cupom_nome AS cupom, desconto_centavos AS desconto FROM barbearia_comandas
      WHERE owner_id = ${dono} AND status = 'fechada' AND ${fim8Sql("cliente_telefone")} = ${fim8} ORDER BY data DESC, id DESC LIMIT 80`),
    db.execute(sql`SELECT a.id, a.data::text AS data, a.inicio_min AS inicio, a.servico_nome AS servico, a.barbeiro_nome AS barbeiro, a.status, a.preco_centavos AS preco,
        a.cliente_telefone AS tel, EXISTS (SELECT 1 FROM barbearia_comandas c WHERE c.owner_id = ${dono} AND c.agendamento_id = a.id) AS tem_comanda
      FROM barbearia_agendamentos a WHERE a.owner_id = ${dono} AND a.status IN ('faltou', 'agendado', 'concluido') AND ${fim8Sql("a.cliente_telefone")} = ${fim8}
      ORDER BY a.data DESC, a.inicio_min DESC LIMIT 120`),
    db.select().from(M).where(and(eq(M.ownerId, dono), eq(M.telefoneChave, chave))).orderBy(desc(M.fixa), desc(M.data), desc(M.id)).limit(6),
    db.execute(sql`SELECT data::text AS data, tipo, produto_nome AS produto FROM barbearia_retorno_contatos WHERE owner_id = ${dono} AND telefone_chave = ${chave} ORDER BY data DESC, id DESC LIMIT 10`),
    db.execute(sql`SELECT s.id, s.status, s.pago_ate::text AS pago_ate, s.preco_centavos AS preco, s.asaas_assinatura IS NOT NULL AS asaas, p.nome AS plano, p.limite_mes AS limite,
        (SELECT coalesce(sum(v.quantidade), 0)::int FROM barbearia_clube_visitas v WHERE v.assinante_id = s.id AND v.mes = ${hoje.slice(0, 7)}) AS visitas_mes
      FROM barbearia_clube_assinantes s JOIN barbearia_clube_planos p ON p.id = s.plano_id WHERE s.owner_id = ${dono} AND s.telefone_chave = ${chave} ORDER BY s.id DESC LIMIT 1`),
    db.execute(sql`SELECT m.pago_em::text AS data, m.valor_centavos AS valor FROM barbearia_clube_mensalidades m JOIN barbearia_clube_assinantes s ON s.id = m.assinante_id
      WHERE m.owner_id = ${dono} AND s.telefone_chave = ${chave} ORDER BY m.pago_em DESC LIMIT 24`),
    db.execute(sql`SELECT id, nome, duracao_dias AS duracao FROM barbearia_produtos WHERE owner_id = ${dono}`),
  ]);
  const comandas = linhas<ComandaL>(comandasR).filter((c) => chaveDoTelefone(c.tel) === chave);
  const horarios = linhas<HorarioL & { tem_comanda: boolean }>(horariosR).filter((h) => chaveDoTelefone(h.tel) === chave);
  type ItemL = { comanda: number; tipo: string; ref: number | null; nome: string; quantidade: number; total: number; clube: number; barbeiro: string | null };
  const itens = comandas.length ? await db.execute(sql`SELECT comanda_id AS comanda, tipo, ref_id AS ref, nome, quantidade, total_centavos AS total, clube_centavos AS clube, barbeiro_nome AS barbeiro
    FROM barbearia_comanda_itens WHERE owner_id = ${dono} AND comanda_id IN (${sql.join(comandas.map((c) => sql`${c.id}`), sql`, `)}) ORDER BY id`).then((r) => linhas<ItemL>(r)) : [];
  const porComanda = new Map<number, ItemL[]>();
  for (const i of itens) porComanda.set(i.comanda, [...(porComanda.get(i.comanda) ?? []), i]);

  const r = retornoDoCliente([...x.datas], hoje);
  const semComanda = horarios.filter((h) => h.status === "concluido" && !h.tem_comanda);
  const servicos = [...itens.filter((i) => i.tipo === "servico").flatMap((i) => Array(Math.max(1, i.quantidade)).fill(i.nome) as string[]), ...semComanda.map((h) => h.servico)];
  const barbeiros = [...itens.filter((i) => i.tipo === "servico").map((i) => i.barbeiro ?? ""), ...semComanda.map((h) => h.barbeiro)];
  // Os produtos: quantas vezes levou, a última compra e, se tem a duração, quando acaba.
  const duracao = new Map(linhas<{ id: number; nome: string; duracao: number | null }>(produtosR).map((p) => [p.id, p.duracao]));
  const produtos = new Map<string, { nome: string; vezes: number; ultima: string; ref: number | null; qtdUltima: number }>();
  for (const c of comandas) {
    for (const i of porComanda.get(c.id) ?? []) {
      if (i.tipo === "servico") continue;
      const p = produtos.get(i.nome) ?? { nome: i.nome, vezes: 0, ultima: "", ref: i.ref, qtdUltima: 0 };
      p.vezes += Math.max(1, i.quantidade);
      if (c.data > p.ultima) { p.ultima = c.data; p.qtdUltima = i.quantidade; } else if (c.data === p.ultima) p.qtdUltima += i.quantidade;
      produtos.set(i.nome, p);
    }
  }
  const listaDeProdutos = [...produtos.values()].sort((a, b) => b.vezes - a.vezes || b.ultima.localeCompare(a.ultima)).slice(0, 5).map((p) => {
    const d = p.ref !== null ? duracao.get(p.ref) : null;
    const rec = d ? recompraDoProduto({ compra: p.ultima, quantidade: p.qtdUltima, duracao: d, hoje }) : null;
    return { nome: p.nome, vezes: p.vezes, ultima: p.ultima, acaba: rec?.acaba ?? null, faltam: rec?.faltam ?? null };
  });

  // A linha do tempo: o que aconteceu, do mais novo para o mais velho.
  const linha: { data: string; tipo: string; titulo: string; detalhe: string; valor_centavos: number | null }[] = [];
  for (const c of comandas.slice(0, 20)) {
    const is = porComanda.get(c.id) ?? [];
    const clube = is.reduce((t, i) => t + Number(i.clube || 0), 0);
    linha.push({
      data: c.data, tipo: "comanda", titulo: `Comanda #${c.numero}${c.barbeiro ? ` · ${c.barbeiro}` : ""}`,
      detalhe: is.map((i) => `${i.quantidade > 1 ? `${i.quantidade}× ` : ""}${i.nome}${i.clube ? " (clube)" : ""}`).join(", ")
        + (c.cupom && Number(c.desconto) > 0 ? ` · cupom ${c.cupom} (−${reais(Number(c.desconto))})` : ""), valor_centavos: Number(c.total) - clube,
    });
  }
  for (const h of horarios.slice(0, 40)) {
    if (h.status === "faltou") linha.push({ data: h.data, tipo: "falta", titulo: "Faltou", detalhe: `${h.servico} às ${horaDe(h.inicio)} com ${h.barbeiro}`, valor_centavos: null });
    else if (h.status === "agendado" && h.data >= hoje) linha.push({ data: h.data, tipo: "marcado", titulo: "Horário marcado", detalhe: `${h.servico} às ${horaDe(h.inicio)} com ${h.barbeiro}`, valor_centavos: null });
    else if (h.status === "concluido" && !h.tem_comanda) linha.push({ data: h.data, tipo: "horario", titulo: `${h.servico} · ${h.barbeiro}`, detalhe: "concluído sem comanda", valor_centavos: Number(h.preco) });
  }
  for (const m of linhas<{ data: string; valor: number }>(mensalR)) linha.push({ data: m.data, tipo: "mensalidade", titulo: "Mensalidade do clube", detalhe: "", valor_centavos: Number(m.valor) });
  for (const k of linhas<{ data: string; tipo: string; produto: string | null }>(contatosR)) {
    linha.push({ data: k.data, tipo: "chamado", titulo: k.tipo === "recompra" ? "Lembrete de recompra" : "Chamado de volta", detalhe: k.produto ?? "", valor_centavos: null });
  }
  const ordemDoTipo: Record<string, number> = { marcado: 0, comanda: 1, horario: 1, falta: 2, mensalidade: 3, chamado: 4 };
  linha.sort((a, b) => b.data.localeCompare(a.data) || (ordemDoTipo[a.tipo] ?? 9) - (ordemDoTipo[b.tipo] ?? 9));

  // melhorias-109: no mês do aniversário, os parabéns com o cupom de aniversário (se o cliente ainda não usou neste ano).
  let parabens: { cupom: string; msg: string } | null = null;
  const aniversarioAgora = aniversarioDe(x.dados);
  if (aniversarioAgora && aniversarioAgora.mes === Number(hoje.slice(5, 7))) {
    const CP = barbeariaCuponsTable;
    const [cp] = await db.select().from(CP).where(and(eq(CP.ownerId, dono), eq(CP.ativo, true), eq(CP.quando, "aniversario"))).orderBy(desc(CP.id)).limit(1);
    if (cp) {
      const [usou] = linhas<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM barbearia_cupons_usos WHERE owner_id = ${dono} AND cupom_id = ${cp.id} AND telefone_chave = ${chave} AND data >= ${`${hoje.slice(0, 4)}-01-01`}`));
      if (!usou?.n) {
        const cupom = cupomDaLinha(cp);
        const [empresa] = linhas<{ nome: string }>(await db.execute(sql`SELECT nome FROM companies WHERE id = ${dono}`));
        parabens = { cupom: cupom.nome, msg: msgDeAniversario(x.nome, presenteDoCupom(cupom), empresa?.nome?.trim() || "a barbearia") };
      }
    }
  }
  const proximo = horarios.filter((h) => h.status === "agendado" && h.data >= hoje).sort((a, b) => a.data.localeCompare(b.data) || a.inicio - b.inicio)[0];
  const assinante = linhas<{ id: number; status: string; pago_ate: string | null; preco: number; asaas: boolean; plano: string; limite: number | null; visitas_mes: number }>(assinantesR)[0];
  const fixa = memorias.find((m) => m.fixa) ?? null;
  const aniversario = aniversarioDe(x.dados);
  const datas = [...x.datas].sort();
  return {
    chave, telefone: x.telefone, nome: x.nome, email: x.dados?.email ?? null, aniversario,
    dias_para_aniversario: aniversario ? diasParaOAniversario(aniversario, hoje) : null, idade: aniversario?.ano ? idadeEm(aniversario, hoje) : null,
    preferencia: fixa?.nota ?? null, situacao: situacaoDoCliente(r, !!proximo), cliente_desde: datas[0] ?? null,
    visitas: r?.visitas ?? 0, gasto_centavos: x.gasto + x.mensalidades, gasto_visitas_centavos: x.gasto, mensalidades_centavos: x.mensalidades,
    ticket_centavos: r ? Math.round(x.gasto / r.visitas) : 0,
    retorno: r && { ultima: r.ultima, desde: r.desde, ciclo: r.ciclo, base: r.base, previsto: r.previsto, atraso: r.atraso },
    marcado: proximo ? { data: proximo.data, inicio: horaDe(proximo.inicio), servico: proximo.servico, barbeiro: proximo.barbeiro } : null,
    faltas: x.faltas, na_comanda: x.naComanda,
    clube: assinante && (assinante.status !== "cancelado" || (assinante.pago_ate && assinante.pago_ate >= hoje)) ? {
      plano: assinante.plano, situacao: situacaoDoAssinante({ status: assinante.status, pagoAte: assinante.pago_ate }, hoje), pago_ate: assinante.pago_ate,
      preco_centavos: Number(assinante.preco), limite_mes: assinante.limite, visitas_mes: Number(assinante.visitas_mes), asaas: assinante.asaas,
    } : null,
    barbeiro: maisFrequentes(barbeiros, 1)[0] ?? null, servicos: maisFrequentes(servicos, 3), produtos: listaDeProdutos,
    notas: memorias.filter((m) => !m.fixa).slice(0, 3).map((m) => ({ data: m.data, barbeiro: m.barbeiroNome, servicos: m.servicos, nota: m.nota })),
    linha: linha.slice(0, 25), parabens,
  };
}
function idadeEm(a: Aniversario, hoje: string): number {
  const [y, m, d] = hoje.split("-").map(Number) as [number, number, number];
  return y - a.ano! - (m < a.mes || (m === a.mes && d < a.dia) ? 1 : 0);
}

/** O que a barbearia anota na ficha: o nome, o e-mail, o aniversário e a preferência fixa (a mesma da memória do corte). */
export async function gravarDadosDoCliente(req: Request, dono: number, chaveBruta: unknown, corpo: unknown) {
  const chave = chaveValida(chaveBruta);
  if (!chave) throw new ErroDaAgenda(404, "Cliente não encontrado.");
  const hoje = hojeEmBrasilia();
  const lido = lerDadosDoCliente(corpo, Number(hoje.slice(0, 4)));
  if (!lido.ok) throw new ErroDaAgenda(400, lido.erro);
  const x = (await acumulados(dono, chave.slice(-8))).get(chave);
  if (!x) throw new ErroDaAgenda(404, "Cliente não encontrado.");
  const d = lido.valor, quem = req.user?.name ?? null;
  const valores = {
    ...(d.nome !== undefined ? { nome: d.nome } : {}), ...(d.email !== undefined ? { email: d.email } : {}),
    ...(d.aniversario !== undefined ? { nascimentoDia: d.aniversario?.dia ?? null, nascimentoMes: d.aniversario?.mes ?? null, nascimentoAno: d.aniversario?.ano ?? null } : {}),
    telefone: x.telefone, atualizadoPorNome: quem, atualizadoEm: new Date(),
  };
  const [ja] = await db.select({ id: K.id }).from(K).where(and(eq(K.ownerId, dono), eq(K.telefoneChave, chave))).limit(1);
  if (ja) await db.update(K).set(valores).where(eq(K.id, ja.id));
  else await db.insert(K).values({ ownerId: dono, telefoneChave: chave, ...valores });
  if (d.preferencia !== undefined) {
    const [fixa] = await db.select({ id: M.id }).from(M).where(and(eq(M.ownerId, dono), eq(M.telefoneChave, chave), eq(M.fixa, true))).limit(1);
    if (!d.preferencia) { if (fixa) await db.delete(M).where(eq(M.id, fixa.id)); }
    else if (fixa) await db.update(M).set({ nota: d.preferencia, clienteNome: d.nome ?? x.nome, data: hoje, criadoPorNome: quem, atualizadoEm: new Date() }).where(eq(M.id, fixa.id));
    else await db.insert(M).values({ ownerId: dono, telefoneChave: chave, clienteNome: d.nome ?? x.nome, comandaId: null, fixa: true, nota: d.preferencia, data: hoje, criadoPorNome: quem });
  }
  return fichaDoCliente(dono, chave);
}

