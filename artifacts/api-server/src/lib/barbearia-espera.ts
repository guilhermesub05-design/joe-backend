// ───────────────────────────────────────────────────────────
// melhorias-111 — Barbearia: a fila de espera relâmpago.
//
// Quem não achou horário entra na lista do dia: pela página do link (o dia lotado, ou "nenhum horário bom") ou pela
// barbearia, na Agenda. Quando um horário fica livre (cancelado na Agenda, desmarcado pelo link, o sinal que não
// caiu — lib/barbearia-agenda.ts › ligarAoLiberar), os 3 primeiros da lista que cabem nele (o barbeiro ou tanto faz,
// o período, o tempo do serviço) recebem a vaga pelo WhatsApp da barbearia, com um link só deles. O primeiro que
// confirmar fica com o horário (pelo mesmo caminho de marcar: a trava da cadeira e o sinal de quem falta); para os
// outros, a vaga aparece preenchida e eles continuam na lista. Sem o WhatsApp conectado, a barbearia é avisada e
// manda pelo botão da lista. As regras ficam em barbearia-espera-regras.ts.
// ───────────────────────────────────────────────────────────
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db, barbeariaEsperaTable, barbeariaEsperaOfertasTable, companiesTable } from "@workspace/db";
import {
  MAX_ESPERAS_POR_TELEFONE, NOME_DO_PERIODO, VAGA_MINIMO_MIN, VAGA_PARA_QUANTOS, lerEntradaNaEspera, msgDaVaga, msgVagaOferecida, msgVagaPreenchida,
  quemRecebeAVaga, type EntradaNaEspera, type Periodo,
} from "./barbearia-espera-regras";
import { agoraEmBrasilia, chaveDoTelefone, dataValida, horaDe, instante } from "./barbearia-agenda-regras";
import { ErroDaAgenda, barbeirosDe, gradeDoDia, ligarAoLiberar, servicosDaAgenda } from "./barbearia-agenda";
import { marcarComSinal } from "./barbearia-sinal";
import { barbeariaDo, darCodigo, horarioDoLink, type Barbearia } from "./barbearia-link";
import { dentroDaJanela, minutosAte } from "./barbearia-link-regras";
import { enderecoDoLink } from "./esqueci-senha";
import { notificar } from "./push";
import { logger } from "./logger";

const E = barbeariaEsperaTable, O = barbeariaEsperaOfertasTable;
const codigo = (): string => randomBytes(18).toString("base64url");
type Linha = typeof E.$inferSelect;
type Oferta = typeof O.$inferSelect;

// ── Entrar na lista ───────────────────────────────────────────────────
async function entrar(dono: number, e: EntradaNaEspera, origem: "tela" | "link", quem: string | null): Promise<Linha> {
  const hoje = agoraEmBrasilia().data;
  if (e.data < hoje) throw new ErroDaAgenda(400, "Escolha um dia de hoje em diante.");
  const s = (await servicosDaAgenda(dono)).find((x) => x.id === e.servicoId);
  if (!s) throw new ErroDaAgenda(404, "Serviço não encontrado.");
  let barbeiroNome: string | null = null;
  if (e.barbeiroId) {
    const b = (await barbeirosDe(dono)).find((x) => x.id === e.barbeiroId);
    if (!b) throw new ErroDaAgenda(404, "Barbeiro não encontrado.");
    barbeiroNome = b.barbeiro.nome;
  }
  const chave = chaveDoTelefone(e.telefone)!;
  const dados = { servicoId: s.id, servicoNome: s.nome, barbeiroId: e.barbeiroId || null, barbeiroNome, periodo: e.periodo, clienteNome: e.nome, clienteTelefone: e.telefone };
  // Já está na lista desse dia: muda o que pediu, sem entrar de novo (não perde o lugar).
  const [ja] = await db.select().from(E).where(and(eq(E.ownerId, dono), eq(E.telefoneChave, chave), eq(E.data, e.data), eq(E.status, "esperando"))).limit(1);
  if (ja) return (await db.update(E).set({ ...dados, atualizadoEm: new Date() }).where(eq(E.id, ja.id)).returning())[0]!;
  const [n] = await db.select({ n: sql<number>`count(*)::int` }).from(E)
    .where(and(eq(E.ownerId, dono), eq(E.telefoneChave, chave), eq(E.status, "esperando"), gte(E.data, hoje)));
  if ((n?.n ?? 0) >= MAX_ESPERAS_POR_TELEFONE) throw new ErroDaAgenda(409, `Este WhatsApp já está em ${MAX_ESPERAS_POR_TELEFONE} listas de espera. Saia de uma para entrar em outra.`);
  return (await db.insert(E).values({ ownerId: dono, ...dados, data: e.data, telefoneChave: chave, origem, token: codigo(), criadoPorNome: quem }).returning())[0]!;
}

// ── A lista do dia (o cartão da Agenda) ───────────────────────────────
async function vencerOfertas(dono: number): Promise<void> {
  await db.update(O).set({ status: "vencida" }).where(and(eq(O.ownerId, dono), eq(O.status, "aberta"), lt(O.expiraEm, new Date())));
}
const zapDe = (telefone: string, msg: string | null): string | null => (msg ? `https://wa.me/55${telefone}?text=${encodeURIComponent(msg)}` : null);
export async function esperaDoDia(dono: number, data: string) {
  if (!dataValida(data)) return [];
  await vencerOfertas(dono);
  const linhas = await db.select().from(E).where(and(eq(E.ownerId, dono), eq(E.data, data), inArray(E.status, ["esperando", "atendido"]))).orderBy(asc(E.criadoEm), asc(E.id));
  const ofertas = linhas.length ? await db.select().from(O).where(and(eq(O.ownerId, dono), inArray(O.esperaId, linhas.map((l) => l.id)))).orderBy(desc(O.id)) : [];
  const ultima = new Map<number, Oferta>();
  for (const o of ofertas) if (!ultima.has(o.esperaId)) ultima.set(o.esperaId, o);
  return linhas.map((l) => {
    const o = ultima.get(l.id);
    return {
      id: l.id, cliente: l.clienteNome, telefone: l.clienteTelefone, servico: l.servicoNome, barbeiro: l.barbeiroNome, periodo: l.periodo,
      periodo_nome: NOME_DO_PERIODO[l.periodo as Periodo] ?? l.periodo, origem: l.origem, status: l.status, criado_em: l.criadoEm,
      oferta: o ? { status: o.status, inicio: horaDe(o.inicioMin), barbeiro: o.barbeiroNome, envio: o.envio, zap: o.status === "aberta" ? zapDe(l.clienteTelefone, o.mensagem) : null } : null,
    };
  });
}
export async function entrarPelaTela(dono: number, corpo: unknown, quem: string | null) {
  const lido = lerEntradaNaEspera(corpo);
  if (!lido.ok) throw new ErroDaAgenda(400, lido.erro);
  await entrar(dono, lido.valor, "tela", quem);
  return { data: lido.valor.data, entradas: await esperaDoDia(dono, lido.valor.data) };
}
export async function tirarDaEspera(dono: number, id: number) {
  const [l] = await db.update(E).set({ status: "saiu", atualizadoEm: new Date() }).where(and(eq(E.id, id), eq(E.ownerId, dono), eq(E.status, "esperando"))).returning();
  if (!l) throw new ErroDaAgenda(404, "Esta pessoa já não está na lista.");
  return { data: l.data, entradas: await esperaDoDia(dono, l.data) };
}

// ── A página: entrar, ver e sair (o endereço do cliente: ?espera=<código>) ──
async function esperaDoCodigo(b: Barbearia, token: unknown): Promise<Linha> {
  const t = String(token ?? "");
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(t)) throw new ErroDaAgenda(404, "Não achei você na lista de espera.");
  const [l] = await db.select().from(E).where(and(eq(E.ownerId, b.dono), eq(E.token, t))).limit(1);
  if (!l) throw new ErroDaAgenda(404, "Não achei você na lista de espera.");
  return l;
}
function esperaParaACliente(b: Barbearia, l: Linha) {
  const status = l.status === "esperando" && l.data < agoraEmBrasilia().data ? "venceu" : l.status;
  return {
    codigo: l.token, status, data: l.data, periodo: l.periodo, periodo_nome: NOME_DO_PERIODO[l.periodo as Periodo] ?? l.periodo,
    servico: l.servicoNome, barbeiro: l.barbeiroNome, cliente: l.clienteNome, barbearia: { nome: b.nome, whatsapp: b.cfg.whatsapp },
  };
}
export async function entrarPeloLink(endereco: unknown, corpo: unknown) {
  const b = await barbeariaDo(endereco);
  const lido = lerEntradaNaEspera(corpo);
  if (!lido.ok) throw new ErroDaAgenda(400, lido.erro);
  if (!dentroDaJanela(lido.valor.data, agoraEmBrasilia().data, b.cfg.diasFrente)) throw new ErroDaAgenda(400, "Escolha um dia da lista.");
  return esperaParaACliente(b, await entrar(b.dono, lido.valor, "link", "Link da agenda"));
}
export async function esperaDoLink(endereco: unknown, token: unknown) {
  const b = await barbeariaDo(endereco, true);
  return esperaParaACliente(b, await esperaDoCodigo(b, token));
}
export async function sairPeloLink(endereco: unknown, token: unknown) {
  const b = await barbeariaDo(endereco, true);
  const l = await esperaDoCodigo(b, token);
  if (l.status !== "esperando") throw new ErroDaAgenda(409, "Você já não está na lista de espera.");
  const [feito] = await db.update(E).set({ status: "saiu", atualizadoEm: new Date() }).where(eq(E.id, l.id)).returning();
  return esperaParaACliente(b, feito!);
}

// ── A vaga: um horário ficou livre ────────────────────────────────────
type Livre = { data: string; barbeiroId: number; inicio: number; fim: number };
async function livreParaOServico(dono: number, barbeiroId: number, servicoId: number, data: string, inicio: number): Promise<boolean> {
  try {
    const g = await gradeDoDia(dono, barbeiroId, servicoId, data);
    return g.horarios.some((h) => h.inicio === inicio && h.livre);
  } catch (err) {
    if (err instanceof ErroDaAgenda) return false;
    throw err;
  }
}
/** Oferece o horário que ficou livre aos primeiros da lista do dia (chamado depois de cancelar, sem segurar quem cancelou). */
export async function oferecerVaga(dono: number, livre: Livre): Promise<void> {
  const agora = agoraEmBrasilia();
  if (livre.data < agora.data || minutosAte(livre.data, livre.inicio, agora) < VAGA_MINIMO_MIN) return;
  await vencerOfertas(dono);
  const lista = await db.select().from(E).where(and(eq(E.ownerId, dono), eq(E.data, livre.data), eq(E.status, "esperando")));
  if (!lista.length) return;
  const abertas = new Set((await db.select({ id: O.esperaId }).from(O).where(and(eq(O.ownerId, dono), eq(O.status, "aberta"), inArray(O.esperaId, lista.map((l) => l.id))))).map((x) => x.id));
  const ordem = quemRecebeAVaga(lista.map((l) => ({ ...l, periodo: l.periodo as Periodo, criadoEm: l.criadoEm.getTime(), ofertaAberta: abertas.has(l.id) })), livre, lista.length);
  const escolhidos: typeof ordem = [];
  for (const l of ordem) {
    if (escolhidos.length >= VAGA_PARA_QUANTOS) break;
    if (await livreParaOServico(dono, livre.barbeiroId, l.servicoId, livre.data, livre.inicio)) escolhidos.push(l);
  }
  if (!escolhidos.length) return;
  const [c] = await db.select({ nome: companiesTable.nome, endereco: companiesTable.subdominio }).from(companiesTable).where(eq(companiesTable.id, dono)).limit(1);
  const barbeiro = (await barbeirosDe(dono)).find((x) => x.id === livre.barbeiroId)?.barbeiro.nome ?? "o barbeiro";
  const base = enderecoDoLink({ appUrl: process.env.APP_URL });
  const expira = new Date(instante(livre.data, livre.inicio).getTime() - 15 * 60_000);
  let semZap = 0;
  for (const l of escolhidos) {
    const t = codigo();
    // Sem o endereço da agenda (o link nunca foi ligado), a mensagem vai sem o link e a pessoa responde no WhatsApp.
    const link = c?.endereco ? `${base}/agendar/${c.endereco}?vaga=${t}` : null;
    const msg = msgDaVaga({ nome: l.clienteNome, barbearia: c?.nome ?? "barbearia", data: livre.data, inicio: livre.inicio, barbeiro, servico: l.servicoNome, link });
    let envio = "whatsapp";
    try { const { sendWppText } = await import("./whatsapp"); const { comTipoDeEnvio } = await import("./whatsapp-canal"); await comTipoDeEnvio("lembrete", () => sendWppText(dono, l.clienteTelefone, msg)); }
    catch (err) { envio = "falhou"; semZap++; logger.info({ motivo: (err as Error)?.message }, "[espera] a vaga não foi pelo WhatsApp"); }
    await db.insert(O).values({
      ownerId: dono, esperaId: l.id, data: livre.data, barbeiroId: livre.barbeiroId, barbeiroNome: barbeiro, inicioMin: livre.inicio,
      token: t, status: "aberta", envio, mensagem: msg, expiraEm: expira,
    });
  }
  await notificar({
    empresaId: dono, paraDiretoria: true, tipo: "reuniao", titulo: "Vaga oferecida à lista de espera",
    mensagem: msgVagaOferecida(livre.data, livre.inicio, barbeiro, escolhidos.map((l) => l.clienteNome), semZap), dados: { aba: "produtos" },
  }).catch(() => undefined);
}
ligarAoLiberar((dono, livre) => oferecerVaga(dono, livre));

// ── A vaga na página (?vaga=<código>): ver e ficar com ela ────────────
async function ofertaDoCodigo(b: Barbearia, token: unknown): Promise<Oferta> {
  const t = String(token ?? "");
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(t)) throw new ErroDaAgenda(404, "Vaga não encontrada.");
  const [o] = await db.select().from(O).where(and(eq(O.ownerId, b.dono), eq(O.token, t))).limit(1);
  if (!o) throw new ErroDaAgenda(404, "Vaga não encontrada.");
  return o;
}
async function codigoDoHorario(o: Oferta): Promise<string | null> {
  return o.agendamentoId ? darCodigo(o.agendamentoId) : null;
}
export async function vagaDoLink(endereco: unknown, token: unknown) {
  const b = await barbeariaDo(endereco, true);
  await vencerOfertas(b.dono);
  let o = await ofertaDoCodigo(b, token);
  const [l] = await db.select().from(E).where(eq(E.id, o.esperaId)).limit(1);
  if (o.status === "aberta" && !(await livreParaOServico(b.dono, o.barbeiroId, l!.servicoId, o.data, o.inicioMin))) {
    o = (await db.update(O).set({ status: "preenchida" }).where(eq(O.id, o.id)).returning())[0]!;
  }
  const preco = (await servicosDaAgenda(b.dono)).find((s) => s.id === l!.servicoId)?.preco ?? null;
  return {
    codigo: o.token, status: o.status, data: o.data, inicio: horaDe(o.inicioMin), barbeiro: o.barbeiroNome, servico: l!.servicoNome,
    cliente: l!.clienteNome, preco_centavos: preco, horario: o.status === "aceita" ? await codigoDoHorario(o) : null,
    barbearia: { nome: b.nome, whatsapp: b.cfg.whatsapp },
  };
}
export async function aceitarVaga(endereco: unknown, token: unknown) {
  const b = await barbeariaDo(endereco, true);
  await vencerOfertas(b.dono);
  const o = await ofertaDoCodigo(b, token);
  if (o.status === "aceita" && o.agendamentoId) return horarioDoLink(b.endereco, await darCodigo(o.agendamentoId));
  if (o.status !== "aberta") throw new ErroDaAgenda(409, o.status === "vencida" ? "Essa vaga já passou." : "Essa vaga já foi preenchida por outra pessoa da lista.");
  const [l] = await db.select().from(E).where(eq(E.id, o.esperaId)).limit(1);
  if (!l || l.status === "saiu") throw new ErroDaAgenda(409, "Você saiu da lista de espera.");
  if (l.status === "atendido") throw new ErroDaAgenda(409, "Você já tem um horário nesse dia: a vaga fica para outra pessoa da lista.");
  let feito: Awaited<ReturnType<typeof marcarComSinal>>;
  try {
    feito = await marcarComSinal(b.dono, {
      barbeiroId: o.barbeiroId, servicoId: l.servicoId, data: o.data, inicio: o.inicioMin, cliente: l.clienteNome, telefone: l.clienteTelefone,
      origem: "espera", quem: "Lista de espera",
    });
  } catch (err) {
    if (err instanceof ErroDaAgenda && err.status === 409 && /preenchido|grade/.test(err.message)) {
      await db.update(O).set({ status: "preenchida" }).where(eq(O.id, o.id));
      throw new ErroDaAgenda(409, "Essa vaga já foi preenchida por outra pessoa da lista.");
    }
    throw err;
  }
  const h = feito.horario;
  const cod = await darCodigo(h.id);
  await db.update(O).set({ status: "aceita", agendamentoId: h.id }).where(eq(O.id, o.id));
  await db.update(O).set({ status: "preenchida" })
    .where(and(eq(O.ownerId, b.dono), eq(O.status, "aberta"), eq(O.data, o.data), eq(O.barbeiroId, o.barbeiroId), eq(O.inicioMin, o.inicioMin)));
  await db.update(E).set({ status: "atendido", agendamentoId: h.id, atualizadoEm: new Date() }).where(eq(E.id, l.id));
  await notificar({
    empresaId: b.dono, paraDiretoria: true, tipo: "reuniao", titulo: "Vaga da lista de espera preenchida",
    mensagem: msgVagaPreenchida(h.cliente, h.data, h.inicio_min, h.barbeiro), dados: { aba: "produtos" },
  }).catch(() => undefined);
  return horarioDoLink(b.endereco, cod);
}
