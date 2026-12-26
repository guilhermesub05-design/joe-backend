// ───────────────────────────────────────────────────────────
// melhorias-110 — Barbearia: o cliente marca sozinho pelo link (joeapp.com.br/agendar/<endereço>).
//
// A barbearia liga o link na Agenda (o endereço é o da empresa — o mesmo da Marca própria, se houver). A página
// mostra os serviços com preço, os barbeiros e só os horários livres (a mesma grade da Agenda, com o encaixe e a
// antecedência escolhida). O horário entra na Agenda com a etiqueta "pelo link"; quem já faltou paga o sinal pelo
// Pix (a regra da Agenda sem faltas, lib/barbearia-sinal.ts). O cliente recebe um endereço só dele para ver o
// horário, pagar o sinal e desmarcar. As regras ficam em barbearia-link-regras.ts.
// ───────────────────────────────────────────────────────────
import { randomBytes } from "node:crypto";
import { and, eq, gte, isNull, ne, sql } from "drizzle-orm";
import { db, barbeariaLinkTable, barbeariaAgendamentosTable, barbeariaSinaisTable, companiesTable, marcaEmpresaTable, meetingsTable } from "@workspace/db";
import {
  CONFIG_PADRAO, MAX_HORARIOS_POR_TELEFONE, barbeiroMenosOcupado, cabeNaAntecedencia, configGuardada, dentroDaJanela, diaNoLimite,
  lerConfigDoLink, lerPedidoDoLink, msgDesmarcouPeloLink, msgNovoPeloLink, podeDesmarcar, type ConfigDoLink,
} from "./barbearia-link-regras";
import { agoraEmBrasilia, chaveDoTelefone, dataValida, diaDaSemana, horaDe, somarDias, statusEfetivo } from "./barbearia-agenda-regras";
import { VAGA_MINIMO_MIN } from "./barbearia-espera-regras"; // melhorias-111
import { ErroDaAgenda, agendaDoDia, barbeirosDe, cancelar, diasComVaga, gradeDoDia, servicosDaAgenda } from "./barbearia-agenda";
import { conferirSinal, marcarComSinal, sinalDoHorario, type SinalParaTela } from "./barbearia-sinal";
import { normalizarSubdominio, problemaDoSubdominio } from "./provisionamento-regras";
import { marcaPublicaDaEmpresa } from "./marca";
import { notificar } from "./push";
import { logger } from "./logger";
import { empresaTemRecurso } from "./plano";

const L = barbeariaLinkTable, A = barbeariaAgendamentosTable, S = barbeariaSinaisTable;
const FECHADA = "Esta agenda online não está aberta. Fale com a barbearia.";

// ── A barbearia configura (Barbearia › Agenda) ────────────────────────
async function linhaDo(dono: number): Promise<ConfigDoLink> {
  const [l] = await db.select().from(L).where(eq(L.ownerId, dono)).limit(1);
  return l ? configGuardada(l.dados, l.ligado) : { ...CONFIG_PADRAO };
}

/** O que o cartão da Agenda mostra: ligado, o endereço (ou a sugestão) e a configuração. */
export async function painelDoLink(dono: number) {
  const [cfg, [c], [m]] = await Promise.all([
    linhaDo(dono),
    db.select({ nome: companiesTable.nome, endereco: companiesTable.subdominio }).from(companiesTable).where(eq(companiesTable.id, dono)).limit(1),
    db.select({ publicada: marcaEmpresaTable.publicada }).from(marcaEmpresaTable).where(eq(marcaEmpresaTable.empresaId, dono)).limit(1),
  ]);
  const sugestao = normalizarSubdominio(c?.nome ?? "");
  return {
    ligado: cfg.ligado && !!c?.endereco, endereco: c?.endereco ?? null, sugestao: problemaDoSubdominio(sugestao) ? "" : sugestao,
    // O endereço da Marca própria publicada não muda por aqui (é o da tela de entrar e do domínio dela).
    endereco_fixo: !!(c?.endereco && m?.publicada),
    antecedencia_min: cfg.antecedenciaMin, dias_frente: cfg.diasFrente, whatsapp: cfg.whatsapp, local: cfg.local,
  };
}

export async function gravarLink(dono: number, corpo: unknown, quem: string | null) {
  const atual = await linhaDo(dono);
  const lido = lerConfigDoLink(corpo, atual);
  if (!lido.ok) throw new ErroDaAgenda(400, lido.erro);
  const o = (corpo && typeof corpo === "object" ? corpo : {}) as Record<string, unknown>;
  const [c] = await db.select({ endereco: companiesTable.subdominio }).from(companiesTable).where(eq(companiesTable.id, dono)).limit(1);
  let endereco = c?.endereco ?? null;
  if ("endereco" in o && normalizarSubdominio(o.endereco) !== (endereco ?? "")) {
    const [m] = await db.select({ publicada: marcaEmpresaTable.publicada }).from(marcaEmpresaTable).where(eq(marcaEmpresaTable.empresaId, dono)).limit(1);
    if (endereco && m?.publicada) throw new ErroDaAgenda(409, "O endereço é o da Marca própria publicada: para trocar, mude lá.");
    const e = normalizarSubdominio(o.endereco);
    if (!e) throw new ErroDaAgenda(400, "Escolha o endereço do link (letras, números e hífen).");
    const prob = problemaDoSubdominio(e);
    if (prob) throw new ErroDaAgenda(400, `Endereço do link: ${prob}`);
    const [outra] = await db.select({ id: companiesTable.id }).from(companiesTable).where(and(eq(companiesTable.subdominio, e), ne(companiesTable.id, dono))).limit(1);
    if (outra) throw new ErroDaAgenda(409, `O endereço "${e}" já é de outra empresa. Escolha outro.`);
    await db.update(companiesTable).set({ subdominio: e }).where(eq(companiesTable.id, dono));
    endereco = e;
  }
  if (lido.valor.ligado && !endereco) throw new ErroDaAgenda(400, "Escolha o endereço do link antes de ligar.");
  const { ligado, ...dados } = lido.valor;
  await db.insert(L).values({ ownerId: dono, ligado, dados, atualizadoPor: quem })
    .onConflictDoUpdate({ target: L.ownerId, set: { ligado, dados, atualizadoPor: quem, atualizadoEm: new Date() } });
  return painelDoLink(dono);
}

// ── A página (sem login) ──────────────────────────────────────────────
export type Barbearia = { dono: number; nome: string; endereco: string; cfg: ConfigDoLink };
/** A barbearia do endereço. Desligada, não abre (`mesmoDesligada`: o cliente ainda vê o horário que já marcou). */
export async function barbeariaDo(endereco: unknown, mesmoDesligada = false): Promise<Barbearia> {
  const e = String(endereco ?? "").toLowerCase();
  if (!/^[a-z0-9-]{3,40}$/.test(e)) throw new ErroDaAgenda(404, FECHADA);
  const [c] = await db.select({ id: companiesTable.id, nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.subdominio, e)).limit(1);
  if (!c) throw new ErroDaAgenda(404, FECHADA);
  const cfg = await linhaDo(c.id);
  if (!cfg.ligado && !mesmoDesligada) throw new ErroDaAgenda(404, FECHADA);
  // Reformulação PME (#17): o link de agendamento é o portal do cliente (Scale, ou o módulo no Personalizado).
  if (!mesmoDesligada && !(await empresaTemRecurso(c.id, "portais").catch(() => false))) throw new ErroDaAgenda(404, FECHADA);
  return { dono: c.id, nome: c.nome, endereco: e, cfg };
}

/** O nome da barbearia (para o título e o card do link). */
export async function nomeDoAgendar(endereco: unknown): Promise<string | null> {
  try {
    const b = await barbeariaDo(endereco);
    return (await marcaPublicaDaEmpresa(b.dono))?.nome || b.nome;
  } catch { return null; }
}

/** O que a página mostra de cara: a barbearia, os serviços com preço e tempo, os barbeiros e a janela de dias. */
export async function vitrineDoLink(endereco: unknown) {
  const b = await barbeariaDo(endereco);
  const [servicos, barbeiros, marca, [oculta]] = await Promise.all([
    servicosDaAgenda(b.dono), barbeirosDe(b.dono), marcaPublicaDaEmpresa(b.dono),
    db.select({ ocultarJoe: marcaEmpresaTable.ocultarJoe }).from(marcaEmpresaTable).where(and(eq(marcaEmpresaTable.empresaId, b.dono), eq(marcaEmpresaTable.publicada, true))).limit(1),
  ]);
  return {
    hoje: agoraEmBrasilia().data,
    barbearia: {
      nome: marca?.nome || b.nome, local: b.cfg.local, whatsapp: b.cfg.whatsapp,
      logo: marca?.imagens.logo_clara ? `/api/publico/marca/${b.endereco}/imagem/logo_clara?v=${marca.versao}` : null,
      cores: marca ? { destaque: marca.cores.destaque, fundo: marca.cores.fundo, cartao: marca.cores.cartao } : null,
      joe: !(oculta?.ocultarJoe),
    },
    servicos: servicos.map((s) => ({ id: s.id, nome: s.nome, preco_centavos: s.preco, minutos: s.minutos })),
    barbeiros: barbeiros.map((x) => ({ id: x.id, nome: x.barbeiro.nome, especialidade: x.barbeiro.especialidade || null })),
    dias_frente: b.cfg.diasFrente, antecedencia_min: b.cfg.antecedenciaMin,
  };
}

const idDe = (v: unknown): number | null => { const n = Number(v); return Number.isSafeInteger(n) && n >= 0 ? n : null; };
/** Os barbeiros da conta: um só (o escolhido) ou todos (tanto faz). */
async function barbeirosDoPedido(dono: number, barbeiroId: number): Promise<number[]> {
  const todos = (await barbeirosDe(dono)).map((x) => x.id);
  if (barbeiroId === 0) return todos;
  if (!todos.includes(barbeiroId)) throw new ErroDaAgenda(404, "Este barbeiro não está na agenda. Escolha outro.");
  return [barbeiroId];
}

/** Os horários livres do dia, com quem pode atender cada um (a grade da Agenda, com a antecedência do link). */
async function livresDoDia(b: Barbearia, servicoId: number, barbeiroId: number, data: string): Promise<Map<number, number[]>> {
  const agora = agoraEmBrasilia();
  const livres = new Map<number, number[]>();
  if (!dataValida(data) || !dentroDaJanela(data, agora.data, b.cfg.diasFrente)) return livres;
  for (const id of await barbeirosDoPedido(b.dono, barbeiroId)) {
    let g;
    try { g = await gradeDoDia(b.dono, id, servicoId, data, agora); } catch (err) { if (err instanceof ErroDaAgenda && err.status === 404) continue; throw err; }
    for (const h of g.horarios) {
      if (!h.livre || !cabeNaAntecedencia(data, h.inicio, agora, b.cfg.antecedenciaMin)) continue;
      livres.set(h.inicio, [...(livres.get(h.inicio) ?? []), id]);
    }
  }
  return livres;
}

export async function horariosDoLink(endereco: unknown, servico: unknown, barbeiro: unknown, data: unknown) {
  const b = await barbeariaDo(endereco);
  const servicoId = idDe(servico), barbeiroId = idDe(barbeiro);
  if (!servicoId || barbeiroId === null) throw new ErroDaAgenda(400, "Escolha o serviço e com quem.");
  if (!dataValida(data)) throw new ErroDaAgenda(400, "Escolha o dia.");
  const livres = await livresDoDia(b, servicoId, barbeiroId, data);
  return { data, horarios: [...livres.keys()].sort((x, y) => x - y).map((m) => ({ inicio: horaDe(m), inicio_min: m })) };
}

/** O código do endereço do cliente (/agendar/<endereço>?h=<código>) de um horário: o que já tem, ou um novo. */
export async function darCodigo(agendamentoId: number): Promise<string> {
  const [a] = await db.select({ t: A.linkToken }).from(A).where(eq(A.id, agendamentoId)).limit(1);
  if (a?.t) return a.t;
  await db.update(A).set({ linkToken: randomBytes(18).toString("base64url") }).where(and(eq(A.id, agendamentoId), isNull(A.linkToken)));
  const [b] = await db.select({ t: A.linkToken }).from(A).where(eq(A.id, agendamentoId)).limit(1);
  return b!.t!;
}

/**
 * Os dias com pelo menos um horário livre (na janela da barbearia e depois da antecedência) e, melhorias-111, os
 * lotados: os dias em que o barbeiro trabalha, mas não há vaga (o cliente entra na lista de espera).
 */
export async function diasDoLink(endereco: unknown, servico: unknown, barbeiro: unknown) {
  const b = await barbeariaDo(endereco);
  const servicoId = idDe(servico), barbeiroId = idDe(barbeiro);
  if (!servicoId || barbeiroId === null) throw new ErroDaAgenda(400, "Escolha o serviço e com quem.");
  const agora = agoraEmBrasilia();
  const dias = new Set<string>();
  for (const id of await barbeirosDoPedido(b.dono, barbeiroId)) {
    try { for (const d of await diasComVaga(b.dono, id, servicoId, b.cfg.diasFrente, agora)) dias.add(d); }
    catch (err) { if (!(err instanceof ErroDaAgenda && err.status === 404)) throw err; }
  }
  const lista: string[] = [];
  for (const d of [...dias].sort()) {
    // Hoje (e amanhã, com antecedência grande), a antecedência pode ter levado todos os horários do dia.
    if (diaNoLimite(d, agora, b.cfg.antecedenciaMin) && !(await livresDoDia(b, servicoId, barbeiroId, d)).size) continue;
    lista.push(d);
  }
  const equipe = (await barbeirosDe(b.dono)).filter((x) => !barbeiroId || x.id === barbeiroId);
  const fimHoje = Math.max(-1, ...equipe.filter((x) => x.barbeiro.dias.includes(diaDaSemana(agora.data))).map((x) => x.barbeiro.fim));
  const lotados: string[] = [];
  for (let i = 0; i < b.cfg.diasFrente; i++) {
    const d = somarDias(agora.data, i);
    if (lista.includes(d) || !equipe.some((x) => x.barbeiro.dias.includes(diaDaSemana(d)))) continue;
    if (d === agora.data && agora.minutos + VAGA_MINIMO_MIN >= fimHoje) continue;
    lotados.push(d);
  }
  return { dias: lista, lotados };
}

/** O cliente marca. "Tanto faz" fica com o barbeiro livre menos ocupado no dia; o horário que acabou de sair tenta o próximo. */
export async function marcarPeloLink(endereco: unknown, corpo: unknown) {
  const b = await barbeariaDo(endereco);
  const lido = lerPedidoDoLink(corpo);
  if (!lido.ok) throw new ErroDaAgenda(400, lido.erro);
  const p = lido.valor;
  const agora = agoraEmBrasilia();
  if (!dentroDaJanela(p.data, agora.data, b.cfg.diasFrente)) throw new ErroDaAgenda(400, "Escolha um dia da lista.");
  const chave = chaveDoTelefone(p.telefone)!;
  const [ja] = await db.select({ n: sql<number>`count(*)::int` }).from(A).where(and(
    eq(A.ownerId, b.dono), eq(A.telefoneChave, chave), eq(A.origem, "link"), eq(A.status, "agendado"), gte(A.data, agora.data)));
  if ((ja?.n ?? 0) >= MAX_HORARIOS_POR_TELEFONE) {
    throw new ErroDaAgenda(409, `Este WhatsApp já tem ${MAX_HORARIOS_POR_TELEFONE} horários marcados por aqui. Para marcar mais, fale com a barbearia.`);
  }
  const livres = await livresDoDia(b, p.servicoId, p.barbeiroId, p.data);
  let candidatos = livres.get(p.inicio) ?? [];
  if (!candidatos.length) throw new ErroDaAgenda(409, "Esse horário acabou de ser preenchido. Escolha outro.");
  if (candidatos.length > 1) {
    const doDia = (await agendaDoDia(b.dono, p.data, null)).filter((x) => x.status === "agendado" || x.status === "concluido");
    const ordem: number[] = [];
    let resto = candidatos.map((id) => ({ id, horariosNoDia: doDia.filter((x) => x.barbeiro_id === id).length }));
    while (resto.length) { const id = barbeiroMenosOcupado(resto)!; ordem.push(id); resto = resto.filter((x) => x.id !== id); }
    candidatos = ordem;
  }
  let feito: Awaited<ReturnType<typeof marcarComSinal>> | null = null;
  for (const barbeiroId of candidatos) {
    try {
      feito = await marcarComSinal(b.dono, { barbeiroId, servicoId: p.servicoId, data: p.data, inicio: p.inicio, cliente: p.nome, telefone: p.telefone, origem: "link", quem: "Link da agenda" });
      break;
    } catch (err) {
      if (err instanceof ErroDaAgenda && err.status === 409 && /preenchido|grade/.test(err.message)) continue;
      throw err;
    }
  }
  if (!feito) throw new ErroDaAgenda(409, "Esse horário acabou de ser preenchido. Escolha outro.");
  const token = await darCodigo(feito.horario.id);
  const h = feito.horario;
  await notificar({
    empresaId: b.dono, paraDiretoria: true, tipo: "reuniao", titulo: "Novo horário pelo link",
    mensagem: msgNovoPeloLink(h.cliente, h.servico, h.barbeiro, h.data, h.inicio_min, !!feito.sinal), dados: { aba: "produtos" },
  }).catch((err) => logger.warn({ err }, "[link] o aviso do horário novo não saiu"));
  return horarioDoLink(b.endereco, token);
}

// ── O horário do cliente (o endereço dele: /agendar/<endereço>?h=<código>) ──
const conferidoEm = new Map<string, number>();
async function horarioDoCodigo(b: Barbearia, token: unknown) {
  const t = String(token ?? "");
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(t)) throw new ErroDaAgenda(404, "Horário não encontrado.");
  const [l] = await db.select({ a: A, compromisso: meetingsTable.status }).from(A).leftJoin(meetingsTable, eq(meetingsTable.id, A.meetingId))
    .where(and(eq(A.ownerId, b.dono), eq(A.linkToken, t))).limit(1);
  if (!l) throw new ErroDaAgenda(404, "Horário não encontrado.");
  return { a: l.a, status: statusEfetivo(l.a.status, l.a.meetingId, l.compromisso ?? null), token: t };
}

export async function horarioDoLink(endereco: unknown, token: unknown) {
  const b = await barbeariaDo(endereco, true);
  const { a, status, token: t } = await horarioDoCodigo(b, token);
  let sinal: SinalParaTela | null = null;
  const [temSinal] = await db.select({ id: S.id }).from(S).where(and(eq(S.ownerId, b.dono), eq(S.agendamentoId, a.id))).limit(1);
  if (temSinal) {
    sinal = await sinalDoHorario(b.dono, a.id);
    // Esperando o Pix: confere no Asaas de vez em quando (o aviso do Asaas também dá a baixa sozinho).
    if (sinal.status === "pendente" && Date.now() - (conferidoEm.get(t) ?? 0) > 10_000) {
      conferidoEm.set(t, Date.now());
      if (conferidoEm.size > 2000) conferidoEm.delete(conferidoEm.keys().next().value!);
      sinal = await conferirSinal(b.dono, a.id).catch(() => sinal);
    }
  }
  const agora = agoraEmBrasilia();
  return {
    codigo: t, status, servico: a.servicoNome, barbeiro: a.barbeiroNome, cliente: a.clienteNome, data: a.data,
    inicio: horaDe(a.inicioMin), fim: horaDe(a.fimMin), preco_centavos: a.precoCentavos,
    sinal: sinal && sinal.status !== "cancelado" ? { status: sinal.status, valor_centavos: sinal.valor_centavos, prazo: sinal.prazo, payload: sinal.payload, imagem: sinal.imagem } : null,
    pode_desmarcar: podeDesmarcar({ status, sinalPago: sinal?.status === "pago", data: a.data, inicio: a.inicioMin, agora, antecedenciaMin: b.cfg.antecedenciaMin }),
    barbearia: { nome: b.nome, whatsapp: b.cfg.whatsapp, local: b.cfg.local },
  };
}

export async function desmarcarPeloLink(endereco: unknown, token: unknown) {
  const b = await barbeariaDo(endereco, true);
  const { a, status } = await horarioDoCodigo(b, token);
  const [pago] = await db.select({ id: S.id }).from(S).where(and(eq(S.ownerId, b.dono), eq(S.agendamentoId, a.id), eq(S.status, "pago"))).limit(1);
  if (status !== "agendado") throw new ErroDaAgenda(409, "Este horário já não está marcado.");
  if (!podeDesmarcar({ status, sinalPago: !!pago, data: a.data, inicio: a.inicioMin, agora: agoraEmBrasilia(), antecedenciaMin: b.cfg.antecedenciaMin })) {
    throw new ErroDaAgenda(409, pago ? "O sinal já foi pago: para desmarcar, fale com a barbearia." : "Está muito perto do horário: para desmarcar, fale com a barbearia.");
  }
  await cancelar(b.dono, a.id);
  await notificar({
    empresaId: b.dono, paraDiretoria: true, tipo: "reuniao", titulo: "Horário desmarcado pelo link",
    mensagem: msgDesmarcouPeloLink(a.clienteNome, a.servicoNome, a.barbeiroNome, a.data, a.inicioMin), dados: { aba: "produtos" },
  }).catch((err) => logger.warn({ err }, "[link] o aviso do horário desmarcado não saiu"));
  return horarioDoLink(b.endereco, token);
}
