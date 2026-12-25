// ───────────────────────────────────────────────────────────
// melhorias-98 — Barbearia, etapa 2, no banco: os barbeiros, os horários livres,
// marcar (pela tela ou pelo WhatsApp), concluir lançando no caixa e cancelar.
// As regras (a grade, o preço, o repasse) estão em barbearia-agenda-regras.ts.
//
// Marcar trava a cadeira do barbeiro (pg_advisory_xact_lock) e confere de novo,
// dentro da trava, que o horário está na grade e livre: dois pedidos para o mesmo
// horário (a tela e o WhatsApp, ou dois clientes) nunca marcam os dois.
// Cada horário vira um compromisso na Agenda do JOE, com o lembrete.
// Concluir lança a receita recebida (e o repasse do barbeiro, a pagar) no
// Financeiro, com a linha na trilha, uma vez só (a chave barbearia:<id>:…).
// ───────────────────────────────────────────────────────────
import type { Request } from "express";
import { and, asc, eq, gte, inArray, lt, lte, notInArray, sql } from "drizzle-orm";
import {
  db, barbeariaPerfilTable, barbeariaServicosTable, barbeariaBarbeirosTable, barbeariaAgendamentosTable,
  meetingsTable, notificationsTable, finLancamentosTable, barbeariaComandasTable, barbeariaSinaisTable, barbeariaEsperaTable,
} from "@workspace/db";
import { registrarNaTrilha, type Transacao } from "./trilha";
import { logger } from "./logger";
import { reais, decimalDoBanco } from "./precificacao-regras";
import { dataBr, hojeEmBrasilia } from "./financeiro-regras";
import { PERFIL_PADRAO, calcular, perfilGuardado, servicoGuardado, type PerfilBarbearia, type ServicoBarbearia } from "./barbearia-regras";
import {
  agoraEmBrasilia, barbeiroGuardado, dataValida, diaCurto, horaDe, horariosDoDia, instante, precoDoHorario, repasseDoHorario,
  somarDias, statusEfetivo, chaveDoTelefone, prazoDoSinal, valorDoSinal, type Barbeiro, type Horario, type StatusDoHorario,
} from "./barbearia-agenda-regras";

export class ErroDaAgenda extends Error {
  constructor(readonly status: number, mensagem: string) { super(mensagem); }
}

type Executor = typeof db | Transacao;
const A = barbeariaAgendamentosTable, S = barbeariaSinaisTable;
/** A trava da cadeira (o par: este número, o barbeiro) e a de cada horário (o par: este número, o horário). */
const TRAVA_DA_CADEIRA = 0x42524252; // "BRBR"
const TRAVA_DO_HORARIO = 0x42524248; // "BRBH"
const LEMBRETE_MIN = 30;
export const CATEGORIA_DA_BARBEARIA = "Barbearia";
export const CATEGORIA_DO_REPASSE = "Repasse de barbeiros";
export const chaveDaReceita = (id: number): string => `barbearia:${id}:receita`;
export const chaveDoRepasse = (id: number): string => `barbearia:${id}:repasse`;

export async function perfilDe(dono: number, exec: Executor = db): Promise<{ perfil: PerfilBarbearia; salvo: boolean }> {
  const [l] = await exec.select().from(barbeariaPerfilTable).where(eq(barbeariaPerfilTable.ownerId, dono)).limit(1);
  return l ? { perfil: perfilGuardado(l.dados), salvo: true } : { perfil: PERFIL_PADRAO, salvo: false };
}

export type BarbeiroDaLista = { id: number; barbeiro: Barbeiro };
export async function barbeirosDe(dono: number, exec: Executor = db): Promise<BarbeiroDaLista[]> {
  const linhas = await exec.select().from(barbeariaBarbeirosTable)
    .where(and(eq(barbeariaBarbeirosTable.ownerId, dono), eq(barbeariaBarbeirosTable.ativo, true)))
    .orderBy(asc(barbeariaBarbeirosTable.id));
  return linhas.map((l) => ({ id: l.id, barbeiro: barbeiroGuardado(l.nome, l.dados) }));
}

/** Os serviços que dá para marcar: com preço (o cobrado ou o sugerido) e o tempo de cadeira. */
export type ServicoDaAgenda = { id: number; nome: string; preco: number; minutos: number };
export async function servicosDaAgenda(dono: number): Promise<ServicoDaAgenda[]> {
  const { perfil } = await perfilDe(dono);
  const linhas = await db.select().from(barbeariaServicosTable)
    .where(and(eq(barbeariaServicosTable.ownerId, dono), eq(barbeariaServicosTable.ativo, true)))
    .orderBy(asc(barbeariaServicosTable.id));
  return linhas.map((l) => {
    const servico = servicoGuardado(l.nome, l.dados);
    const c = calcular(perfil, servico);
    return { id: l.id, nome: servico.nome, preco: precoDoHorario(servico, c.sugerido), minutos: c.minutos };
  }).filter((s) => s.preco > 0 && s.minutos > 0);
}

/** Os horários ocupados de um barbeiro, por dia (os cancelados, aqui ou na Agenda do JOE, não ocupam). */
async function ocupadosDoPeriodo(exec: Executor, dono: number, barbeiroId: number, de: string, ate: string): Promise<Map<string, { inicio: number; fim: number }[]>> {
  const linhas = await exec.select({ data: A.data, inicio: A.inicioMin, fim: A.fimMin, status: A.status, meetingId: A.meetingId, compromisso: meetingsTable.status })
    .from(A).leftJoin(meetingsTable, eq(meetingsTable.id, A.meetingId))
    .where(and(eq(A.ownerId, dono), eq(A.barbeiroId, barbeiroId), gte(A.data, de), lte(A.data, ate), notInArray(A.status, ["cancelado", "faltou"])));
  const mapa = new Map<string, { inicio: number; fim: number }[]>();
  for (const l of linhas) {
    if (statusEfetivo(l.status, l.meetingId, l.compromisso ?? null) === "cancelado") continue;
    mapa.set(l.data, [...(mapa.get(l.data) ?? []), { inicio: l.inicio, fim: l.fim }]);
  }
  return mapa;
}

type Contexto = { barbeiro: Barbeiro; servico: ServicoBarbearia; perfil: PerfilBarbearia; duracao: number; preco: number };
async function contextoDoHorario(exec: Executor, dono: number, barbeiroId: number, servicoId: number): Promise<Contexto> {
  const [b] = await exec.select().from(barbeariaBarbeirosTable)
    .where(and(eq(barbeariaBarbeirosTable.id, barbeiroId), eq(barbeariaBarbeirosTable.ownerId, dono), eq(barbeariaBarbeirosTable.ativo, true))).limit(1);
  if (!b) throw new ErroDaAgenda(404, "Barbeiro não encontrado.");
  const [s] = await exec.select().from(barbeariaServicosTable)
    .where(and(eq(barbeariaServicosTable.id, servicoId), eq(barbeariaServicosTable.ownerId, dono), eq(barbeariaServicosTable.ativo, true))).limit(1);
  if (!s) throw new ErroDaAgenda(404, "Serviço não encontrado.");
  const { perfil } = await perfilDe(dono, exec);
  const servico = servicoGuardado(s.nome, s.dados);
  const c = calcular(perfil, servico);
  return { barbeiro: barbeiroGuardado(b.nome, b.dados), servico, perfil, duracao: c.minutos, preco: precoDoHorario(servico, c.sugerido) };
}

/** melhorias-105: o menor serviço da casa — o buraco menor que ele ninguém compra (o encaixe da grade). */
async function menorServicoDe(dono: number): Promise<number> {
  const s = await servicosDaAgenda(dono);
  return s.length ? Math.min(...s.map((x) => x.minutos)) : 0;
}

export type GradeDoDia = { trabalha: boolean; horarios: Horario[]; duracao: number; preco: number; barbeiro: string; servico: string };
export async function gradeDoDia(dono: number, barbeiroId: number, servicoId: number, data: string, agora = agoraEmBrasilia()): Promise<GradeDoDia> {
  if (!dataValida(data)) throw new ErroDaAgenda(400, "Data inválida.");
  await vencerSinais(dono);
  const c = await contextoDoHorario(db, dono, barbeiroId, servicoId);
  const ocupados = (await ocupadosDoPeriodo(db, dono, barbeiroId, data, data)).get(data) ?? [];
  const g = horariosDoDia({ barbeiro: c.barbeiro, data, duracao: c.duracao, ocupados, agora, passo: c.perfil.passoAgenda, menorServico: await menorServicoDe(dono) });
  return { ...g, duracao: c.duracao, preco: c.preco, barbeiro: c.barbeiro.nome, servico: c.servico.nome };
}

/** Os dias, de hoje até `dias` para a frente, em que o barbeiro tem pelo menos um horário livre para o serviço. */
export async function diasComVaga(dono: number, barbeiroId: number, servicoId: number, dias: number, agora = agoraEmBrasilia()): Promise<string[]> {
  await vencerSinais(dono);
  const c = await contextoDoHorario(db, dono, barbeiroId, servicoId);
  const n = Math.min(Math.max(1, Math.trunc(dias) || 7), 31);
  const ocupados = await ocupadosDoPeriodo(db, dono, barbeiroId, agora.data, somarDias(agora.data, n - 1));
  const menor = await menorServicoDe(dono);
  const livres: string[] = [];
  for (let d = 0; d < n; d++) {
    const data = somarDias(agora.data, d);
    const g = horariosDoDia({ barbeiro: c.barbeiro, data, duracao: c.duracao, ocupados: ocupados.get(data) ?? [], agora, passo: c.perfil.passoAgenda, menorServico: menor });
    if (g.horarios.some((h) => h.livre)) livres.push(data);
  }
  return livres;
}

// ── Os horários marcados ──────────────────────────────────────────────
export type AgendamentoParaTela = {
  id: number; barbeiro_id: number; barbeiro: string; servico_id: number; servico: string; cliente: string; telefone: string | null;
  data: string; inicio: string; fim: string; inicio_min: number; fim_min: number; preco_centavos: number; repasse_centavos: number;
  status: StatusDoHorario; origem: string; lead_id: number | null; meeting_id: number | null;
};
const paraTela = (a: typeof A.$inferSelect, compromisso: string | null): AgendamentoParaTela => ({
  id: a.id, barbeiro_id: a.barbeiroId, barbeiro: a.barbeiroNome, servico_id: a.servicoId, servico: a.servicoNome, cliente: a.clienteNome,
  telefone: a.clienteTelefone, data: a.data, inicio: horaDe(a.inicioMin), fim: horaDe(a.fimMin), inicio_min: a.inicioMin, fim_min: a.fimMin,
  preco_centavos: a.precoCentavos, repasse_centavos: a.repasseCentavos, status: statusEfetivo(a.status, a.meetingId, compromisso),
  origem: a.origem, lead_id: a.leadId, meeting_id: a.meetingId,
});

export type PedidoDeHorario = {
  barbeiroId: number; servicoId: number; data: string; inicio: number; cliente: string; telefone: string | null;
  leadId?: number | null; origem: "tela" | "whatsapp" | "link" | "espera"; quem: string | null; // melhorias-110: "link"; melhorias-111: "espera"
};

/** melhorias-105: o sinal do horário (o percentual e o prazo da regra); o Pix sai depois, em lib/barbearia-sinal.ts. */
export type SinalDoPedido = { percentual: number; prazoMin: number };
export async function marcar(dono: number, p: PedidoDeHorario, agora = agoraEmBrasilia(), sinal: SinalDoPedido | null = null): Promise<AgendamentoParaTela & { sinal_id?: number }> {
  const cliente = p.cliente.trim().replace(/\s+/g, " ").slice(0, 80);
  if (!cliente) throw new ErroDaAgenda(400, "Digite o nome do cliente.");
  if (!dataValida(p.data)) throw new ErroDaAgenda(400, "Data inválida.");
  if (p.data > somarDias(agora.data, 366)) throw new ErroDaAgenda(400, "Marque até um ano para a frente.");
  await vencerSinais(dono);
  const menor = await menorServicoDe(dono);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${TRAVA_DA_CADEIRA}::int, ${p.barbeiroId}::int)`);
    const c = await contextoDoHorario(tx, dono, p.barbeiroId, p.servicoId);
    if (c.preco <= 0) throw new ErroDaAgenda(409, `“${c.servico.nome}” ainda não tem preço: preencha o preço cobrado em Preços.`);
    const ocupados = (await ocupadosDoPeriodo(tx, dono, p.barbeiroId, p.data, p.data)).get(p.data) ?? [];
    const g = horariosDoDia({ barbeiro: c.barbeiro, data: p.data, duracao: c.duracao, ocupados, agora, passo: c.perfil.passoAgenda, menorServico: menor });
    if (!g.trabalha) throw new ErroDaAgenda(409, `${c.barbeiro.nome} não trabalha na ${diaCurto(p.data)}.`);
    const h = g.horarios.find((x) => x.inicio === p.inicio);
    if (!h) throw new ErroDaAgenda(409, `Esse horário não está na grade de ${c.barbeiro.nome} (fora do turno, no almoço ou já passou).`);
    if (!h.livre) throw new ErroDaAgenda(409, "Esse horário acabou de ser preenchido. Escolha outro.");

    const repasse = repasseDoHorario(c.perfil, c.barbeiro, c.servico, c.preco);
    const titulo = `✂ ${c.servico.nome} — ${cliente} (com ${c.barbeiro.nome})`;
    const quando = instante(p.data, h.inicio);
    const [m] = await tx.insert(meetingsTable).values({
      ownerId: dono, leadId: p.leadId ?? null, sellerId: null, titulo,
      descricao: `Barbearia · ${reais(c.preco)} · ${c.duracao} min${p.origem === "whatsapp" ? " · marcado pelo WhatsApp" : p.origem === "link" ? " · marcado pelo link" : p.origem === "espera" ? " · da lista de espera" : ""}`,
      scheduledAt: quando, reminderMinutes: LEMBRETE_MIN, duracaoMinutos: c.duracao,
    }).returning({ id: meetingsTable.id });
    await tx.insert(notificationsTable).values({
      ownerId: dono, sellerId: null, tipo: "reuniao", titulo: "Lembrete de horário",
      mensagem: `${titulo} — ${diaCurto(p.data)} às ${horaDe(h.inicio)}`, meetingId: m!.id,
      remindAt: new Date(quando.getTime() - LEMBRETE_MIN * 60_000),
    });
    const [a] = await tx.insert(A).values({
      ownerId: dono, barbeiroId: p.barbeiroId, servicoId: p.servicoId, barbeiroNome: c.barbeiro.nome, servicoNome: c.servico.nome,
      clienteNome: cliente, clienteTelefone: p.telefone, telefoneChave: chaveDoTelefone(p.telefone), data: p.data, inicioMin: h.inicio, fimMin: h.fim,
      precoCentavos: c.preco, repasseCentavos: repasse, origem: p.origem, meetingId: m!.id, leadId: p.leadId ?? null, criadoPorNome: p.quem,
    }).returning();
    // melhorias-111: quem marcou neste dia sai da lista de espera do dia (ficou com um horário).
    const chave = chaveDoTelefone(p.telefone);
    if (chave) {
      const W = barbeariaEsperaTable;
      await tx.update(W).set({ status: "atendido", agendamentoId: a!.id, atualizadoEm: new Date() })
        .where(and(eq(W.ownerId, dono), eq(W.telefoneChave, chave), eq(W.data, p.data), eq(W.status, "esperando")));
    }
    if (!sinal) return paraTela(a!, "agendada");
    // melhorias-105: o horário nasce guardado esperando o sinal (o Pix sai depois, pelo Asaas da barbearia).
    const [s] = await tx.insert(S).values({
      ownerId: dono, agendamentoId: a!.id, valorCentavos: valorDoSinal(c.preco, sinal.percentual), prazo: prazoDoSinal(new Date(), quando, sinal.prazoMin),
    }).returning({ id: S.id });
    return { ...paraTela(a!, "agendada"), sinal_id: s!.id };
  });
}

/** melhorias-102: a comanda aberta do horário (fechar a comanda é que conclui o horário). */
async function comandaAberta(tx: Transacao, dono: number, agendamentoId: number): Promise<number | null> {
  const [c] = await tx.select({ numero: barbeariaComandasTable.numero }).from(barbeariaComandasTable)
    .where(and(eq(barbeariaComandasTable.ownerId, dono), eq(barbeariaComandasTable.agendamentoId, agendamentoId), eq(barbeariaComandasTable.status, "aberta"))).limit(1);
  return c?.numero ?? null;
}

async function horarioTravado(tx: Transacao, dono: number, id: number): Promise<{ a: typeof A.$inferSelect; compromisso: string | null }> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${TRAVA_DO_HORARIO}::int, ${id}::int)`);
  const [a] = await tx.select().from(A).where(and(eq(A.id, id), eq(A.ownerId, dono))).limit(1);
  if (!a) throw new ErroDaAgenda(404, "Horário não encontrado.");
  const compromisso = a.meetingId === null ? null
    : (await tx.select({ s: meetingsTable.status }).from(meetingsTable).where(eq(meetingsTable.id, a.meetingId)).limit(1))[0]?.s ?? null;
  return { a, compromisso };
}

/** Concluir: a receita recebida e o repasse a pagar no Financeiro (com a trilha), e o compromisso concluído. */
export async function concluir(req: Request, dono: number, id: number, hoje = hojeEmBrasilia()): Promise<AgendamentoParaTela> {
  return db.transaction(async (tx) => {
    const { a, compromisso } = await horarioTravado(tx, dono, id);
    const st = statusEfetivo(a.status, a.meetingId, compromisso);
    if (st === "concluido") return paraTela(a, compromisso);
    if (st === "cancelado") throw new ErroDaAgenda(409, "Este horário foi cancelado: não dá para concluir.");
    const comanda = await comandaAberta(tx, dono, a.id);
    if (comanda !== null) throw new ErroDaAgenda(409, `Este horário está na comanda #${comanda}: feche pela comanda.`);
    if (a.data > hoje) throw new ErroDaAgenda(409, `Só dá para concluir no dia do horário (${dataBr(a.data)}) ou depois.`);

    const quem = req.user?.userId ?? null, nome = req.user?.name ?? "Gestão";
    // melhorias-105: o sinal pelo Pix já entrou no caixa quando caiu: aqui entra só o resto.
    const sinal = await sinalPagoDe(tx, dono, a.id);
    const resto = Math.max(0, a.precoCentavos - sinal);
    const descricao = `✂ ${a.servicoNome} — ${a.clienteNome} (com ${a.barbeiroNome})${sinal ? ` — o sinal de ${reais(sinal)} já tinha entrado` : ""}`;
    let receita: { id: number } | undefined;
    if (resto > 0) {
      [receita] = await tx.insert(finLancamentosTable).values({
        ownerId: dono, tipo: "receita", origem: "manual", descricao, categoria: CATEGORIA_DA_BARBEARIA, valor: decimalDoBanco(resto)!, taxa: "0",
        vencimento: a.data, status: "liquidado", liquidadoEm: a.data, liquidadoPor: quem, liquidadoPorNome: nome,
        criadoPor: quem, criadoPorNome: nome, chave: chaveDaReceita(a.id),
      }).returning({ id: finLancamentosTable.id });
      await registrarNaTrilha(tx, req, dono, {
        acao: "RECEBIMENTO_CONTA", descricao: `concluiu o horário ${descricao} — ${reais(resto)} recebido em ${dataBr(a.data)}`,
        alvoTipo: "lancamento", alvoId: receita!.id, valorCentavos: resto,
      });
    }
    let repasseId: number | null = null;
    if (a.repasseCentavos > 0) {
      const [r] = await tx.insert(finLancamentosTable).values({
        ownerId: dono, tipo: "despesa", origem: "manual", descricao: `Repasse — ${a.barbeiroNome}: ${a.servicoNome} de ${a.clienteNome} (${dataBr(a.data)})`,
        categoria: CATEGORIA_DO_REPASSE, valor: decimalDoBanco(a.repasseCentavos)!, taxa: "0", vencimento: a.data, status: "pendente",
        criadoPor: quem, criadoPorNome: nome, chave: chaveDoRepasse(a.id),
      }).returning({ id: finLancamentosTable.id });
      repasseId = r!.id;
      await registrarNaTrilha(tx, req, dono, {
        acao: "LANCAMENTO_CRIADO", descricao: `lançou o repasse de ${a.barbeiroNome} — ${reais(a.repasseCentavos)} a pagar (${a.servicoNome} de ${a.clienteNome})`,
        alvoTipo: "lancamento", alvoId: repasseId, valorCentavos: a.repasseCentavos,
      });
    }
    if (a.meetingId !== null) await tx.update(meetingsTable).set({ status: "concluida" }).where(and(eq(meetingsTable.id, a.meetingId), eq(meetingsTable.ownerId, dono)));
    const [feito] = await tx.update(A).set({ status: "concluido", receitaId: receita?.id ?? null, repasseId, atualizadoEm: new Date() }).where(eq(A.id, a.id)).returning();
    return paraTela(feito!, "concluida");
  });
}

/** Cancelar: a cadeira fica livre, o compromisso cancelado na Agenda do JOE e o lembrete sai. */
// melhorias-111: quem quer saber quando um horário fica livre (a fila de espera, lib/barbearia-espera.ts).
export type HorarioLivre = { data: string; barbeiroId: number; inicio: number; fim: number };
let aoLiberar: ((dono: number, livre: HorarioLivre) => Promise<void>) | null = null;
export function ligarAoLiberar(fn: (dono: number, livre: HorarioLivre) => Promise<void>): void { aoLiberar = fn; }
/** Depois de gravado (fora da transação, sem segurar quem cancelou). */
function avisarQueLiberou(dono: number, livre: HorarioLivre): void {
  if (!aoLiberar) return;
  void aoLiberar(dono, livre).catch((err) => logger.warn({ err }, "[agenda] a lista de espera não recebeu a vaga"));
}

export async function cancelar(dono: number, id: number): Promise<AgendamentoParaTela> {
  const liberado: { v: HorarioLivre | null } = { v: null }; // melhorias-111
  const tela = await db.transaction(async (tx) => {
    const { a } = await horarioTravado(tx, dono, id);
    if (a.status === "concluido") throw new ErroDaAgenda(409, "Este horário já foi concluído e lançado no caixa: não dá para cancelar.");
    const comanda = await comandaAberta(tx, dono, a.id);
    if (comanda !== null) throw new ErroDaAgenda(409, `Este horário tem a comanda #${comanda} aberta: cancele a comanda antes.`);
    if (a.status !== "cancelado") {
      if (a.status === "agendado") liberado.v = { data: a.data, barbeiroId: a.barbeiroId, inicio: a.inicioMin, fim: a.fimMin };
      await tx.update(A).set({ status: "cancelado", atualizadoEm: new Date() }).where(eq(A.id, a.id));
      // melhorias-105: o sinal que não caiu sai junto (se cair depois, entra no caixa com o aviso).
      await tx.update(S).set({ status: "cancelado" }).where(and(eq(S.agendamentoId, a.id), eq(S.status, "pendente")));
      if (a.meetingId !== null) {
        await tx.update(meetingsTable).set({ status: "cancelada" }).where(and(eq(meetingsTable.id, a.meetingId), eq(meetingsTable.ownerId, dono)));
        await tx.delete(notificationsTable).where(and(eq(notificationsTable.meetingId, a.meetingId), eq(notificationsTable.ownerId, dono)));
      }
    }
    return paraTela({ ...a, status: "cancelado" }, "cancelada");
  });
  if (liberado.v) avisarQueLiberou(dono, liberado.v);
  return tela;
}

// ── melhorias-105: as faltas e o sinal ───────────────────────────────
/** As faltas do cliente (pelo telefone) nesta barbearia. */
export async function faltasDe(exec: Executor, dono: number, chave: string): Promise<number> {
  const [r] = await exec.select({ n: sql<number>`count(*)::int` }).from(A)
    .where(and(eq(A.ownerId, dono), eq(A.telefoneChave, chave), eq(A.status, "faltou")));
  return r?.n ?? 0;
}

/** As faltas de cada telefone de uma lista de horários (a agenda mostra ao lado do nome). */
export async function faltasDosHorarios(dono: number, lista: { telefone: string | null }[]): Promise<Map<string, number>> {
  const chaves = [...new Set(lista.map((x) => chaveDoTelefone(x.telefone)).filter((c): c is string => c !== null))];
  const mapa = new Map<string, number>();
  if (!chaves.length) return mapa;
  const linhas = await db.select({ chave: A.telefoneChave, n: sql<number>`count(*)::int` }).from(A)
    .where(and(eq(A.ownerId, dono), inArray(A.telefoneChave, chaves), eq(A.status, "faltou"))).groupBy(A.telefoneChave);
  for (const l of linhas) if (l.chave) mapa.set(l.chave, l.n);
  return mapa;
}

/** O sinal que já caiu deste horário (a comanda e o concluir descontam). */
export async function sinalPagoDe(exec: Executor, dono: number, agendamentoId: number): Promise<number> {
  const [r] = await exec.select({ v: sql<number>`coalesce(sum(${S.valorCentavos}), 0)::int` }).from(S)
    .where(and(eq(S.ownerId, dono), eq(S.agendamentoId, agendamentoId), eq(S.status, "pago")));
  return r?.v ?? 0;
}

/**
 * O sinal que não caiu no prazo: o horário volta para a agenda (cancelado, com o compromisso e o lembrete). Roda antes
 * de mostrar a agenda e antes de marcar — sem relógio à parte. O horário que já tem comanda aberta fica (o cliente veio).
 */
export async function vencerSinais(dono: number): Promise<void> {
  const [algum] = await db.select({ id: S.id }).from(S).where(and(eq(S.ownerId, dono), eq(S.status, "pendente"), lt(S.prazo, new Date()))).limit(1);
  if (!algum) return;
  const liberados: HorarioLivre[] = []; // melhorias-111
  await db.transaction(async (tx) => {
    const vencidos = await tx.update(S).set({ status: "vencido" })
      .where(and(eq(S.ownerId, dono), eq(S.status, "pendente"), lt(S.prazo, new Date()))).returning({ agendamentoId: S.agendamentoId });
    for (const v of vencidos) {
      const [a] = await tx.select().from(A).where(and(eq(A.id, v.agendamentoId), eq(A.ownerId, dono), eq(A.status, "agendado"))).limit(1);
      if (!a || (await comandaAberta(tx, dono, a.id)) !== null) continue;
      await tx.update(A).set({ status: "cancelado", atualizadoEm: new Date() }).where(eq(A.id, a.id));
      liberados.push({ data: a.data, barbeiroId: a.barbeiroId, inicio: a.inicioMin, fim: a.fimMin });
      if (a.meetingId !== null) {
        await tx.update(meetingsTable).set({ status: "cancelada" }).where(and(eq(meetingsTable.id, a.meetingId), eq(meetingsTable.ownerId, dono)));
        await tx.delete(notificationsTable).where(and(eq(notificationsTable.meetingId, a.meetingId), eq(notificationsTable.ownerId, dono)));
      }
    }
  });
  for (const l of liberados) avisarQueLiberou(dono, l);
}

/** O cliente não veio: o horário fica como falta (conta para o sinal da próxima vez). Só depois de o horário começar. */
export async function marcarFalta(dono: number, id: number, agora = agoraEmBrasilia()): Promise<AgendamentoParaTela> {
  return db.transaction(async (tx) => {
    const { a, compromisso } = await horarioTravado(tx, dono, id);
    const st = statusEfetivo(a.status, a.meetingId, compromisso);
    if (st === "faltou") return paraTela(a, compromisso);
    if (st !== "agendado") throw new ErroDaAgenda(409, st === "concluido" ? "Este horário já foi concluído: o cliente veio." : "Este horário foi cancelado.");
    const comanda = await comandaAberta(tx, dono, a.id);
    if (comanda !== null) throw new ErroDaAgenda(409, `Este horário está na comanda #${comanda}: o cliente veio.`);
    if (a.data > agora.data || (a.data === agora.data && a.inicioMin > agora.minutos)) {
      throw new ErroDaAgenda(409, `O horário ainda não começou: dá para marcar a falta a partir das ${horaDe(a.inicioMin)}${a.data === agora.data ? "" : ` de ${diaCurto(a.data)}`}.`);
    }
    // O horário marcado antes da 105 não tem a chave do telefone: ela entra agora, para a falta contar.
    await tx.update(A).set({ status: "faltou", telefoneChave: a.telefoneChave ?? chaveDoTelefone(a.clienteTelefone), atualizadoEm: new Date() }).where(eq(A.id, a.id));
    await tx.update(S).set({ status: "cancelado" }).where(and(eq(S.agendamentoId, a.id), eq(S.status, "pendente")));
    if (a.meetingId !== null) {
      await tx.update(meetingsTable).set({ status: "cancelada" }).where(and(eq(meetingsTable.id, a.meetingId), eq(meetingsTable.ownerId, dono)));
      await tx.delete(notificationsTable).where(and(eq(notificationsTable.meetingId, a.meetingId), eq(notificationsTable.ownerId, dono)));
    }
    return paraTela({ ...a, status: "faltou" }, "cancelada");
  });
}

/** A falta marcada por engano (o cliente chegou atrasado): o horário volta a ser agendado. */
export async function desfazerFalta(dono: number, id: number): Promise<AgendamentoParaTela> {
  return db.transaction(async (tx) => {
    const { a } = await horarioTravado(tx, dono, id);
    if (a.status !== "faltou") throw new ErroDaAgenda(409, "Este horário não está como falta.");
    await tx.update(A).set({ status: "agendado", atualizadoEm: new Date() }).where(eq(A.id, a.id));
    if (a.meetingId !== null) await tx.update(meetingsTable).set({ status: "agendada" }).where(and(eq(meetingsTable.id, a.meetingId), eq(meetingsTable.ownerId, dono)));
    return paraTela({ ...a, status: "agendado" }, "agendada");
  });
}

/** A agenda de um dia (de um barbeiro ou de todos), na ordem do relógio. */
export async function agendaDoDia(dono: number, data: string, barbeiroId: number | null): Promise<AgendamentoParaTela[]> {
  const linhas = await db.select({ a: A, compromisso: meetingsTable.status }).from(A)
    .leftJoin(meetingsTable, eq(meetingsTable.id, A.meetingId))
    .where(and(eq(A.ownerId, dono), eq(A.data, data), barbeiroId === null ? undefined : eq(A.barbeiroId, barbeiroId)))
    .orderBy(asc(A.inicioMin), asc(A.barbeiroNome));
  return linhas.map((l) => paraTela(l.a, l.compromisso ?? null));
}

/** melhorias-103: os horários de um período (de um barbeiro ou de todos), por dia e hora — o calendário. */
export const MAX_DIAS_DO_PERIODO = 45;
export async function agendaDoPeriodo(dono: number, de: string, ate: string, barbeiroId: number | null): Promise<AgendamentoParaTela[]> {
  const linhas = await db.select({ a: A, compromisso: meetingsTable.status }).from(A)
    .leftJoin(meetingsTable, eq(meetingsTable.id, A.meetingId))
    .where(and(eq(A.ownerId, dono), gte(A.data, de), lte(A.data, ate), barbeiroId === null ? undefined : eq(A.barbeiroId, barbeiroId)))
    .orderBy(asc(A.data), asc(A.inicioMin), asc(A.barbeiroNome));
  return linhas.map((l) => paraTela(l.a, l.compromisso ?? null));
}

/** Quantos horários ainda vão acontecer com o barbeiro (para não tirá-lo da equipe com cliente marcado). */
export async function horariosPelaFrente(dono: number, barbeiroId: number, hoje = hojeEmBrasilia()): Promise<number> {
  const linhas = await db.select({ status: A.status, meetingId: A.meetingId, compromisso: meetingsTable.status }).from(A)
    .leftJoin(meetingsTable, eq(meetingsTable.id, A.meetingId))
    .where(and(eq(A.ownerId, dono), eq(A.barbeiroId, barbeiroId), gte(A.data, hoje), eq(A.status, "agendado")));
  return linhas.filter((l) => statusEfetivo(l.status, l.meetingId, l.compromisso ?? null) === "agendado").length;
}
