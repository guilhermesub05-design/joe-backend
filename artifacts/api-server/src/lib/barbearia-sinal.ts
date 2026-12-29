// ───────────────────────────────────────────────────────────
// melhorias-105 — Barbearia Pro, pacote 2 (Agenda sem faltas), no banco: a regra do sinal de cada barbearia,
// o Pix do sinal pelo Asaas dela, o pagamento (o aviso do Asaas ou o "Conferir") e o que cai no Financeiro.
//
// Quem já faltou (a partir do número de faltas da regra) e marca num dos dias da regra paga um pedaço do
// serviço pelo Pix para garantir o horário. O horário fica guardado pelo prazo da regra; se o Pix não cai, ele
// volta para a agenda (lib/barbearia-agenda.ts › vencerSinais). O sinal que cai entra no caixa na hora (a
// receita e a taxa do Pix) e, na comanda, já conta como pago. Sem o Asaas conectado não há sinal: o horário é
// marcado e a tela avisa das faltas. As regras ficam em barbearia-agenda-regras.ts.
// ───────────────────────────────────────────────────────────
import type { Request } from "express";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import QRCode from "qrcode";
import {
  db, barbeariaSinaisTable, barbeariaAgendamentosTable, barbeariaAgendaRegrasTable, finLancamentosTable, type AsaasConta,
} from "@workspace/db";
import { registrarNaTrilha } from "./trilha";
import { reais, decimalDoBanco } from "./precificacao-regras";
import { hojeEmBrasilia } from "./financeiro-regras";
import {
  REGRA_DO_SINAL_PADRAO, agoraEmBrasilia, ateQuando, chaveDoTelefone, diaCurto, exigeSinal, horaDe, msgSinalPago, regraDoSinalGuardada,
  type RegraDoSinal,
} from "./barbearia-agenda-regras";
import {
  ErroDaAgenda, CATEGORIA_DA_BARBEARIA, cancelar, faltasDe, marcar, perfilDe, type AgendamentoParaTela, type PedidoDeHorario,
} from "./barbearia-agenda";
import { contaAtiva, chamarAsaasDaEmpresa } from "./asaas-empresa";
import { pagamentoDoAsaas } from "./asaas-empresa-regras";
import { pagaOPix, taxaDoPagamento } from "./barbearia-caixa-regras";
import { notificar } from "./push";
import { logger } from "./logger";
import { clubeDosTelefones } from "./barbearia-clube"; // melhorias-106

const S = barbeariaSinaisTable, A = barbeariaAgendamentosTable;
/** A mesma categoria das taxas da comanda (lib/barbearia-caixa.ts). */
const CATEGORIA_DAS_TAXAS = "Taxas de cartão e Pix";
/** O aviso do Asaas não tem pessoa: a trilha registra "Sistema". */
const SISTEMA = { headers: {}, socket: {} } as unknown as Request;
export const chaveDaReceitaDoSinal = (id: number): string => `barbearia:sinal:${id}:receita`;
export const chaveDaTaxaDoSinal = (id: number): string => `barbearia:sinal:${id}:taxa`;
export const referenciaDoSinal = (id: number): string => `joe-sinal-${id}`;
export function sinalDaReferencia(v: unknown): number | null {
  const m = typeof v === "string" ? /^joe-sinal-(\d{1,10})$/.exec(v) : null;
  return m ? Number(m[1]) : null;
}

// ── A regra ───────────────────────────────────────────────────────────
export async function regraDoSinal(dono: number): Promise<RegraDoSinal> {
  const [l] = await db.select().from(barbeariaAgendaRegrasTable).where(eq(barbeariaAgendaRegrasTable.ownerId, dono)).limit(1);
  return l ? regraDoSinalGuardada(l.dados) : { ...REGRA_DO_SINAL_PADRAO };
}
export async function gravarRegraDoSinal(dono: number, regra: RegraDoSinal, quem: string | null): Promise<void> {
  await db.insert(barbeariaAgendaRegrasTable).values({ ownerId: dono, dados: regra, atualizadoPor: quem })
    .onConflictDoUpdate({ target: barbeariaAgendaRegrasTable.ownerId, set: { dados: regra, atualizadoPor: quem, atualizadoEm: new Date() } });
}

// ── O sinal na tela ───────────────────────────────────────────────────
export type SinalParaTela = {
  id: number; valor_centavos: number; status: string; prazo: Date; pago_em: Date | null; payload: string | null; imagem: string | null;
};
async function sinalParaTela(s: typeof S.$inferSelect, comImagem: boolean): Promise<SinalParaTela> {
  const imagem = comImagem && s.payload && s.status === "pendente" ? await QRCode.toDataURL(s.payload, { margin: 1, width: 240 }).catch(() => null) : null;
  return { id: s.id, valor_centavos: s.valorCentavos, status: s.status, prazo: s.prazo, pago_em: s.pagoEm, payload: s.status === "pendente" ? s.payload : null, imagem };
}

/** O sinal do horário (o mais novo), com o QR Code para a pessoa mostrar ou mandar ao cliente. */
export async function sinalDoHorario(dono: number, agendamentoId: number): Promise<SinalParaTela> {
  const [s] = await db.select().from(S).where(and(eq(S.ownerId, dono), eq(S.agendamentoId, agendamentoId))).orderBy(desc(S.id)).limit(1);
  if (!s) throw new ErroDaAgenda(404, "Este horário não tem sinal.");
  return sinalParaTela(s, true);
}

// ── Marcar com o sinal ────────────────────────────────────────────────
export type Marcado = { horario: AgendamentoParaTela; sinal: SinalParaTela | null; faltas: number; aviso: string | null };

/**
 * Marca o horário e, se a regra pede, o sinal: o horário nasce guardado e o Pix sai pelo Asaas da barbearia, com o
 * prazo da regra. Sem o Asaas, marca sem o sinal e devolve o aviso. Se o Asaas não gerar o Pix, o horário não fica.
 */
export async function marcarComSinal(dono: number, p: PedidoDeHorario, dispensar = false): Promise<Marcado> {
  const chave = chaveDoTelefone(p.telefone);
  const faltas = chave ? await faltasDe(db, dono, chave) : 0;
  const regra = await regraDoSinal(dono);
  // melhorias-106: o assinante do clube em dia na data não paga sinal (a mensalidade já garante a cadeira).
  const doClube = chave ? (await clubeDosTelefones(dono, [p.telefone])).get(chave) : undefined;
  const emDiaNoClube = !!doClube?.pagoAte && doClube.pagoAte >= p.data;
  const pede = !dispensar && !emDiaNoClube && exigeSinal(regra, faltas, p.data);
  const conta = pede ? await contaAtiva(dono) : null;
  const horario = await marcar(dono, p, agoraEmBrasilia(), conta ? { percentual: regra.percentual, prazoMin: regra.prazoMin } : null);
  if (!pede) return { horario, sinal: null, faltas, aviso: null };
  if (!conta || !horario.sinal_id) {
    return { horario, sinal: null, faltas, aviso: `Este cliente já faltou ${faltas} ${faltas === 1 ? "vez" : "vezes"}. Conecte o Asaas da barbearia (Integrações › Asaas) para pedir o sinal pelo Pix.` };
  }
  const [s] = await db.select().from(S).where(eq(S.id, horario.sinal_id)).limit(1);
  try {
    const chaves = await chamarAsaasDaEmpresa<{ data?: { key?: string; status?: string }[] }>(conta, "GET", "/pix/addressKeys?status=ACTIVE&limit=10");
    const chavePix = (chaves?.data ?? []).find((k) => k?.key && (!k.status || k.status === "ACTIVE"))?.key;
    if (!chavePix) throw new ErroDaAgenda(409, "A conta do Asaas da barbearia não tem chave Pix ativa: cadastre uma chave Pix no Asaas (ou dispense o sinal).");
    const segundos = Math.max(300, Math.ceil((s!.prazo.getTime() - Date.now()) / 1000) + 600);
    const qr = await chamarAsaasDaEmpresa<{ id?: string; payload?: string }>(conta, "POST", "/pix/qrCodes/static", {
      addressKey: chavePix, description: `Sinal — ${horario.servico} ${diaCurto(horario.data)} ${horario.inicio}`, value: s!.valorCentavos / 100,
      format: "PAYLOAD", expirationSeconds: segundos, allowsMultiplePayments: false, externalReference: referenciaDoSinal(s!.id),
    });
    if (!qr?.id || !qr.payload) throw new ErroDaAgenda(502, "O Asaas não devolveu o QR Code do sinal.");
    const [feito] = await db.update(S).set({ qrId: qr.id, payload: qr.payload }).where(eq(S.id, s!.id)).returning();
    return { horario, sinal: await sinalParaTela(feito!, true), faltas, aviso: null };
  } catch (err) {
    // Sem o Pix, o horário não fica guardado à toa: sai da agenda e a pessoa tenta de novo.
    await cancelar(dono, horario.id).catch(() => undefined);
    if (err instanceof ErroDaAgenda) throw err;
    logger.warn({ err }, "[sinal] o Asaas não gerou o Pix do sinal");
    throw new ErroDaAgenda(502, "Não consegui gerar o Pix do sinal no Asaas agora. O horário não foi marcado: tente de novo em instantes.");
  }
}

// ── O pagamento ───────────────────────────────────────────────────────
/** O sinal caiu: vira pago uma vez só, a receita e a taxa do Pix entram no caixa, e quem precisa fica sabendo. */
async function baixarSinal(s: typeof S.$inferSelect, pagamentoId: string): Promise<typeof S.$inferSelect> {
  const r = await db.transaction(async (tx) => {
    const [feito] = await tx.update(S).set({ status: "pago", asaasPagamentoId: pagamentoId, pagoEm: new Date() })
      .where(and(eq(S.id, s.id), ne(S.status, "pago"))).returning();
    if (!feito) return { sinal: (await tx.select().from(S).where(eq(S.id, s.id)).limit(1))[0] ?? s, novo: false, a: null };
    const [a] = await tx.select().from(A).where(eq(A.id, s.agendamentoId)).limit(1);
    const hoje = hojeEmBrasilia();
    const titulo = `✂ Sinal — ${a?.clienteNome ?? "cliente"}: ${a?.servicoNome ?? "serviço"}${a ? ` com ${a.barbeiroNome} (${diaCurto(a.data)} às ${horaDe(a.inicioMin)})` : ""}`;
    const [receita] = await tx.insert(finLancamentosTable).values({
      ownerId: s.ownerId, tipo: "receita", origem: "manual", descricao: `${titulo} (Pix pelo Asaas)`, categoria: CATEGORIA_DA_BARBEARIA,
      valor: decimalDoBanco(s.valorCentavos)!, taxa: "0", vencimento: hoje, status: "liquidado", liquidadoEm: hoje, liquidadoPorNome: "Asaas",
      criadoPorNome: "Asaas", chave: chaveDaReceitaDoSinal(s.id),
    }).returning({ id: finLancamentosTable.id });
    await registrarNaTrilha(tx, SISTEMA, s.ownerId, {
      acao: "RECEBIMENTO_CONTA", descricao: `o Pix do sinal caiu (Asaas) — ${reais(s.valorCentavos)}: ${titulo}`,
      alvoTipo: "lancamento", alvoId: receita!.id, valorCentavos: s.valorCentavos,
    });
    const { perfil } = await perfilDe(s.ownerId, tx);
    const taxa = taxaDoPagamento({ forma: "pix", valor: s.valorCentavos }, perfil.taxaCartao);
    if (taxa > 0) {
      const [l] = await tx.insert(finLancamentosTable).values({
        ownerId: s.ownerId, tipo: "despesa", origem: "manual", descricao: `Taxa do Pix — sinal de ${a?.clienteNome ?? "cliente"}`, categoria: CATEGORIA_DAS_TAXAS,
        valor: decimalDoBanco(taxa)!, taxa: "0", vencimento: hoje, status: "liquidado", liquidadoEm: hoje, liquidadoPorNome: "Asaas",
        criadoPorNome: "Asaas", chave: chaveDaTaxaDoSinal(s.id),
      }).returning({ id: finLancamentosTable.id });
      await registrarNaTrilha(tx, SISTEMA, s.ownerId, {
        acao: "PAGAMENTO_CONTA", descricao: `lançou a taxa do Pix do sinal de ${a?.clienteNome ?? "cliente"} — ${reais(taxa)}`,
        alvoTipo: "lancamento", alvoId: l!.id, valorCentavos: taxa,
      });
    }
    const [comReceita] = await tx.update(S).set({ receitaId: receita!.id }).where(eq(S.id, s.id)).returning();
    return { sinal: comReceita!, novo: true, a: a ?? null };
  });
  if (r.novo && r.a) {
    const a = r.a;
    if (a.status !== "agendado") {
      // Caiu depois que o horário saiu da agenda (venceu, foi cancelado ou o cliente faltou): o dinheiro entrou.
      await notificar({
        empresaId: s.ownerId, paraDiretoria: true, tipo: "financeiro", titulo: "Sinal pago fora do prazo",
        mensagem: `Caiu o sinal de ${reais(s.valorCentavos)} de ${a.clienteNome} (${a.servicoNome}, ${diaCurto(a.data)} às ${horaDe(a.inicioMin)}), mas o horário já tinha saído da agenda. O valor entrou no caixa: remarque o cliente ou devolva pelo Asaas.`,
      }).catch(() => undefined);
    } else if (a.origem === "whatsapp" && a.clienteTelefone) {
      try {
        const { sendWppText } = await import("./whatsapp");
        { const { comTipoDeEnvio } = await import("./whatsapp-canal"); await comTipoDeEnvio("lembrete", () => sendWppText(s.ownerId, a.clienteTelefone!, msgSinalPago(a.servicoNome, a.barbeiroNome, a.data, a.inicioMin))); }
      } catch (err) { logger.warn({ err }, "[sinal] não consegui avisar o cliente do sinal recebido"); }
    }
  }
  return r.sinal;
}

/** Confere no Asaas se o Pix do sinal caiu. */
export async function conferirSinal(dono: number, agendamentoId: number): Promise<SinalParaTela> {
  const [s] = await db.select().from(S).where(and(eq(S.ownerId, dono), eq(S.agendamentoId, agendamentoId))).orderBy(desc(S.id)).limit(1);
  if (!s) throw new ErroDaAgenda(404, "Este horário não tem sinal.");
  if (s.status === "pago" || !s.qrId) return sinalParaTela(s, true);
  const conta = await contaAtiva(dono);
  if (!conta) throw new ErroDaAgenda(409, "Conecte o Asaas da barbearia (Integrações › Asaas) para conferir o sinal.");
  const lista = await chamarAsaasDaEmpresa<{ data?: unknown[] }>(conta, "GET", `/payments?pixQrCodeId=${encodeURIComponent(s.qrId)}&limit=10`);
  const pago = (lista?.data ?? []).map(pagamentoDoAsaas).find((x) => x && pagaOPix(x, s.valorCentavos));
  return sinalParaTela(pago ? await baixarSinal(s, pago.id) : s, true);
}

/** O aviso do Asaas (webhook da conta da barbearia): se o Pix era de um sinal, dá a baixa e devolve true. */
export async function sinalDoAviso(conta: AsaasConta, bruto: unknown): Promise<boolean> {
  const o = (bruto && typeof bruto === "object" ? bruto : {}) as Record<string, unknown>;
  const qrId = typeof o.pixQrCodeId === "string" && o.pixQrCodeId ? o.pixQrCodeId : null;
  const ref = sinalDaReferencia(o.externalReference);
  if (qrId === null && ref === null) return false;
  const [s] = await db.select().from(S).where(and(
    eq(S.ownerId, conta.ownerId), ne(S.status, "pago"), ref !== null ? eq(S.id, ref) : eq(S.qrId, qrId!),
  )).limit(1);
  if (!s) return ref !== null;
  const doAviso = pagamentoDoAsaas(bruto);
  if (!doAviso) return true;
  // O corpo do aviso não basta: o pagamento é conferido no próprio Asaas.
  const pag = pagamentoDoAsaas(await chamarAsaasDaEmpresa(conta, "GET", `/payments/${encodeURIComponent(doAviso.id)}`));
  if (pag && pagaOPix(pag, s.valorCentavos)) await baixarSinal(s, pag.id);
  return true;
}

/** Os sinais de uma lista de horários (o mais novo de cada), para a agenda mostrar. */
export async function sinaisDosHorarios(dono: number, ids: number[]): Promise<Map<number, { valor_centavos: number; status: string; prazo: Date; ate: string }>> {
  const mapa = new Map<number, { valor_centavos: number; status: string; prazo: Date; ate: string }>();
  if (!ids.length) return mapa;
  const linhas = await db.select().from(S).where(and(eq(S.ownerId, dono), inArray(S.agendamentoId, ids))).orderBy(desc(S.id));
  const hoje = agoraEmBrasilia().data;
  for (const s of linhas) {
    if (!mapa.has(s.agendamentoId)) mapa.set(s.agendamentoId, { valor_centavos: s.valorCentavos, status: s.status, prazo: s.prazo, ate: ateQuando(s.prazo, hoje) });
  }
  return mapa;
}
