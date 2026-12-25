// ───────────────────────────────────────────────────────────
// melhorias-106 — Barbearia Pro, pacote 3 (o Clube de assinatura), no banco: os planos, os assinantes, a
// mensalidade (pelo Asaas da barbearia, uma assinatura mensal por cliente, ou lançada à mão), a cobertura na
// comanda, as visitas e o fechamento do bolo do mês. As regras estão em barbearia-clube-regras.ts.
//
// A mensalidade que cai entra no caixa na hora (a receita e a taxa), uma vez só (o id do pagamento do Asaas).
// Na comanda, o serviço coberto sai por conta do clube: não entra de novo no caixa; o barbeiro recebe a ficha
// fixa no repasse da comanda, ou a parte dele no bolo, no fechamento do mês (vira repasse a pagar, que a aba
// Comissões paga como os outros).
// ───────────────────────────────────────────────────────────
import type { Request } from "express";
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import {
  db, barbeariaClubePlanosTable, barbeariaClubeAssinantesTable, barbeariaClubeMensalidadesTable, barbeariaClubeVisitasTable,
  barbeariaClubeFechamentosTable, barbeariaComandasTable, barbeariaComandaItensTable, barbeariaServicosTable, finLancamentosTable, type AsaasConta,
} from "@workspace/db";
import { registrarNaTrilha, type Transacao } from "./trilha";
import { reais, decimalDoBanco } from "./precificacao-regras";
import { hojeEmBrasilia } from "./financeiro-regras";
import { servicoGuardado } from "./barbearia-regras";
import { chaveDoTelefone, diaCurto } from "./barbearia-agenda-regras";
import { ErroDaAgenda, CATEGORIA_DO_REPASSE, perfilDe } from "./barbearia-agenda";
import { ErroDoAsaas, contaAtiva, chamarAsaasDaEmpresa } from "./asaas-empresa";
import { celularDoPagador, documentoDoPagador, pagamentoDoAsaas, taxaEmCentavos, type PagamentoDoAsaas } from "./asaas-empresa-regras";
import { FORMAS, ehForma, taxaDoPagamento } from "./barbearia-caixa-regras";
import {
  assinanteDaReferencia, cobertura, comissaoDoClube, diasDoMes, fechamentoDoBolo, lerPlano, mesDe, pagoAteDepois, referenciaDoAssinante,
  resumoDoPlano, situacaoDoAssinante, type PlanoDoClube,
} from "./barbearia-clube-regras";
import { logger } from "./logger";

type Executor = typeof db | Transacao;
const PL = barbeariaClubePlanosTable, AS = barbeariaClubeAssinantesTable, ME = barbeariaClubeMensalidadesTable;
const VI = barbeariaClubeVisitasTable, FE = barbeariaClubeFechamentosTable, C = barbeariaComandasTable, I = barbeariaComandaItensTable;
const TRAVA_DO_ASSINANTE = 0x4252434c; // "BRCL"
const TRAVA_DO_FECHAMENTO = 0x4252434d; // "BRCM": o bolo de um plano
export const CATEGORIA_DO_CLUBE = "Clube da barbearia";
const CATEGORIA_DAS_TAXAS = "Taxas de cartão e Pix";
/** O aviso do Asaas não tem pessoa: a trilha registra "Sistema". */
const SISTEMA = { headers: {}, socket: {} } as unknown as Request;
const PAGOS = new Set(["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"]);
export const chaveDaMensalidade = (id: number): string => `barbearia:clube:mensalidade:${id}`;
export const chaveDaTaxaDaMensalidade = (id: number): string => `barbearia:clube:mensalidade:${id}:taxa`;
export const chaveDoRepasseDoBolo = (plano: number, mes: string, barbeiro: number): string => `barbearia:clube:${plano}:${mes}:repasse:${barbeiro}`;

const planoDaLinha = (l: typeof PL.$inferSelect): PlanoDoClube & { id: number; ativo: boolean } => ({
  id: l.id, nome: l.nome, preco: l.precoCentavos, categorias: (l.categorias as string[]) ?? [], dias: (l.dias as number[]) ?? [],
  limiteMes: l.limiteMes, regra: l.regra === "ficha" ? "ficha" : "bolo", bolo: l.boloPontos, ficha: l.fichaCentavos, ativo: l.ativo,
});

// ── Os planos ─────────────────────────────────────────────────────────
export async function planosDe(dono: number, exec: Executor = db) {
  const linhas = await exec.select().from(PL).where(eq(PL.ownerId, dono)).orderBy(asc(PL.id));
  return linhas.map(planoDaLinha);
}
const valoresDoPlano = (p: PlanoDoClube) => ({
  nome: p.nome, precoCentavos: p.preco, categorias: p.categorias, dias: p.dias, limiteMes: p.limiteMes, regra: p.regra, boloPontos: p.bolo, fichaCentavos: p.ficha,
});
export async function criarPlano(dono: number, corpo: unknown) {
  const lido = lerPlano(corpo);
  if (!lido.ok) throw new ErroDaAgenda(400, lido.erro);
  const [l] = await db.insert(PL).values({ ownerId: dono, ...valoresDoPlano(lido.valor) }).returning();
  return planoDaLinha(l!);
}
/** O plano muda para frente: o preço novo vale para quem entra (as assinaturas do Asaas já criadas seguem o valor delas). */
export async function editarPlano(dono: number, id: number, corpo: unknown) {
  const lido = lerPlano(corpo);
  if (!lido.ok) throw new ErroDaAgenda(400, lido.erro);
  const [l] = await db.update(PL).set({ ...valoresDoPlano(lido.valor), atualizadoEm: new Date() }).where(and(eq(PL.id, id), eq(PL.ownerId, dono))).returning();
  if (!l) throw new ErroDaAgenda(404, "Plano não encontrado.");
  return planoDaLinha(l);
}
/** Tirar o plano: sai da lista para novos assinantes; quem já assina continua até cancelar. */
export async function tirarPlano(dono: number, id: number): Promise<void> {
  const [l] = await db.update(PL).set({ ativo: false, atualizadoEm: new Date() }).where(and(eq(PL.id, id), eq(PL.ownerId, dono))).returning({ id: PL.id });
  if (!l) throw new ErroDaAgenda(404, "Plano não encontrado.");
}

// ── Os assinantes ─────────────────────────────────────────────────────
async function visitasDoMes(exec: Executor, dono: number, assinanteIds: number[], mes: string): Promise<Map<number, number>> {
  const mapa = new Map<number, number>();
  if (!assinanteIds.length) return mapa;
  const linhas = await exec.select({ a: VI.assinanteId, n: sql<number>`coalesce(sum(${VI.quantidade}), 0)::int` }).from(VI)
    .where(and(eq(VI.ownerId, dono), inArray(VI.assinanteId, assinanteIds), eq(VI.mes, mes))).groupBy(VI.assinanteId);
  for (const l of linhas) mapa.set(l.a, l.n);
  return mapa;
}

export type AssinanteParaTela = {
  id: number; cliente: string; telefone: string | null; plano_id: number; plano: string; preco_centavos: number; limite_mes: number | null;
  situacao: string; pago_ate: string | null; inicio: string; visitas_mes: number; asaas: boolean; link: string | null; documento: string | null;
};
export async function assinantesDe(dono: number): Promise<AssinanteParaTela[]> {
  const hoje = hojeEmBrasilia();
  const [linhas, planos] = await Promise.all([
    db.select().from(AS).where(eq(AS.ownerId, dono)).orderBy(asc(AS.clienteNome)),
    planosDe(dono),
  ]);
  const visitas = await visitasDoMes(db, dono, linhas.map((l) => l.id), mesDe(hoje));
  return linhas.map((l) => {
    const p = planos.find((x) => x.id === l.planoId);
    return {
      id: l.id, cliente: l.clienteNome, telefone: l.telefone, plano_id: l.planoId, plano: p?.nome ?? "Plano", preco_centavos: l.precoCentavos,
      limite_mes: p?.limiteMes ?? null, situacao: situacaoDoAssinante({ status: l.status, pagoAte: l.pagoAte }, hoje), pago_ate: l.pagoAte,
      inicio: l.inicio, visitas_mes: visitas.get(l.id) ?? 0, asaas: !!l.asaasAssinatura, link: l.link,
      // O documento só aparece mascarado (o miolo some).
      documento: l.documento ? `${l.documento.slice(0, 3)}.***.***-${l.documento.slice(-2)}` : null,
    };
  });
}

export type PedidoDeAssinante = { cliente: string; telefone: string | null; documento: string | null; planoId: number; vencimento: string | null };
/**
 * Novo assinante. Com o Asaas da barbearia conectado: o cliente no Asaas (pelo CPF) e a assinatura mensal (Pix, boleto
 * ou cartão, o cliente escolhe no link), com o primeiro vencimento escolhido. Sem o Asaas: a mensalidade é lançada à mão.
 */
export async function criarAssinante(dono: number, o: PedidoDeAssinante, quem: string | null): Promise<AssinanteParaTela> {
  const cliente = o.cliente.trim().replace(/\s+/g, " ").slice(0, 80);
  if (cliente.length < 2) throw new ErroDaAgenda(400, "Digite o nome do cliente.");
  const chave = chaveDoTelefone(o.telefone);
  if (!chave) throw new ErroDaAgenda(400, "WhatsApp do cliente: com o DDD (ex.: 31 99999-9999). É por ele que a comanda reconhece o assinante.");
  const [p] = await db.select().from(PL).where(and(eq(PL.id, o.planoId), eq(PL.ownerId, dono), eq(PL.ativo, true))).limit(1);
  if (!p) throw new ErroDaAgenda(404, "Plano não encontrado.");
  const [ja] = await db.select({ id: AS.id }).from(AS).where(and(eq(AS.ownerId, dono), eq(AS.telefoneChave, chave), ne(AS.status, "cancelado"))).limit(1);
  if (ja) throw new ErroDaAgenda(409, "Este WhatsApp já é de um assinante do clube.");
  const hoje = hojeEmBrasilia();
  // Quem cancelou e volta antes de acabar o que pagou: o "pago até" vem junto (a próxima mensalidade soma dali).
  const [antigo] = await db.select({ pagoAte: AS.pagoAte }).from(AS)
    .where(and(eq(AS.ownerId, dono), eq(AS.telefoneChave, chave), eq(AS.status, "cancelado"), gte(AS.pagoAte, hoje))).orderBy(desc(AS.pagoAte)).limit(1);
  const vencimento = o.vencimento && /^\d{4}-\d{2}-\d{2}$/.test(o.vencimento) && o.vencimento >= hoje ? o.vencimento : hoje;
  const conta = await contaAtiva(dono);
  const doc = conta ? documentoDoPagador(o.documento) : null;
  if (conta && !doc) throw new ErroDaAgenda(400, "Com o Asaas conectado, a mensalidade sai pelo Asaas: digite o CPF do cliente (o Asaas pede).");
  const [a] = await db.insert(AS).values({
    ownerId: dono, planoId: p.id, clienteNome: cliente, telefone: o.telefone, telefoneChave: chave, documento: doc?.numero ?? null,
    precoCentavos: p.precoCentavos, inicio: vencimento, pagoAte: antigo?.pagoAte ?? null, criadoPorNome: quem,
  }).returning();
  if (!conta || !doc) return (await assinantesDe(dono)).find((x) => x.id === a!.id)!;
  try {
    const achados = await chamarAsaasDaEmpresa<{ data?: { id?: string; deleted?: boolean }[] }>(conta, "GET", `/customers?cpfCnpj=${encodeURIComponent(doc.numero)}&limit=1`);
    let cli = (achados?.data ?? []).find((c) => c?.id && !c.deleted)?.id ?? null;
    if (!cli) {
      const c = await chamarAsaasDaEmpresa<{ id?: string }>(conta, "POST", "/customers", {
        name: cliente, cpfCnpj: doc.numero, mobilePhone: celularDoPagador(o.telefone) ?? undefined, externalReference: `joe-clube-cliente-${a!.id}`,
      });
      cli = c?.id ?? null;
    }
    if (!cli) throw new ErroDaAgenda(502, "O Asaas não devolveu o cadastro do cliente.");
    const s = await chamarAsaasDaEmpresa<{ id?: string }>(conta, "POST", "/subscriptions", {
      customer: cli, billingType: "UNDEFINED", value: p.precoCentavos / 100, nextDueDate: vencimento, cycle: "MONTHLY",
      description: `${p.nome} — mensalidade do clube`, externalReference: referenciaDoAssinante(a!.id),
    });
    if (!s?.id) throw new ErroDaAgenda(502, "O Asaas não devolveu a assinatura criada.");
    const lista = await chamarAsaasDaEmpresa<{ data?: unknown[] }>(conta, "GET", `/payments?subscription=${encodeURIComponent(s.id)}&limit=10`).catch(() => ({ data: [] }));
    const primeira = (lista?.data ?? []).map(pagamentoDoAsaas).filter((x): x is PagamentoDoAsaas => !!x)
      .sort((x, y) => String(x.vencimento).localeCompare(String(y.vencimento)))[0] ?? null;
    await db.update(AS).set({ asaasCliente: cli, asaasAssinatura: s.id, link: primeira?.link ?? null, atualizadoEm: new Date() }).where(eq(AS.id, a!.id));
  } catch (err) {
    // Sem a assinatura no Asaas, o assinante não fica pela metade: sai, e a pessoa tenta de novo.
    await db.delete(AS).where(eq(AS.id, a!.id));
    if (err instanceof ErroDaAgenda || err instanceof ErroDoAsaas) throw err; // o motivo do Asaas vai para a tela
    logger.warn({ err }, "[clube] o Asaas não criou a assinatura");
    throw new ErroDaAgenda(502, "Não consegui criar a assinatura no Asaas agora. Tente de novo em instantes.");
  }
  return (await assinantesDe(dono)).find((x) => x.id === a!.id)!;
}

/** A mensalidade que entrou: uma vez só (o id do pagamento do Asaas), a receita e a taxa no caixa, e o "pago até" para frente. */
async function registrarMensalidade(o: {
  req: Request; dono: number; assinanteId: number; valor: number; taxa: number; forma: string; comeco: string; asaasId: string | null; vencimento: string | null;
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${TRAVA_DO_ASSINANTE}::int, ${o.assinanteId}::int)`);
    const [a] = await tx.select().from(AS).where(and(eq(AS.id, o.assinanteId), eq(AS.ownerId, o.dono))).limit(1);
    if (!a) throw new ErroDaAgenda(404, "Assinante não encontrado.");
    if (o.asaasId) {
      const [ja] = await tx.select({ id: ME.id }).from(ME).where(and(eq(ME.ownerId, o.dono), eq(ME.asaasPagamentoId, o.asaasId))).limit(1);
      if (ja) return false;
    }
    const hoje = hojeEmBrasilia();
    const [p] = await tx.select().from(PL).where(eq(PL.id, a.planoId)).limit(1);
    const cobreAte = pagoAteDepois(a.pagoAte, o.comeco);
    const [m] = await tx.insert(ME).values({
      ownerId: o.dono, assinanteId: a.id, planoId: a.planoId, valorCentavos: o.valor, taxaCentavos: o.taxa, forma: o.forma,
      asaasPagamentoId: o.asaasId, vencimento: o.vencimento, pagoEm: hoje, cobreAte,
    }).returning({ id: ME.id });
    const titulo = `Clube — ${p?.nome ?? "plano"}: ${a.clienteNome} (até ${diaCurto(cobreAte)})`;
    const quem = o.req.user?.userId ?? null, nome = o.req.user?.name ?? (o.asaasId ? "Asaas" : "Gestão");
    const [receita] = await tx.insert(finLancamentosTable).values({
      ownerId: o.dono, tipo: "receita", origem: "manual", descricao: `${titulo} (${o.forma})`, categoria: CATEGORIA_DO_CLUBE,
      valor: decimalDoBanco(o.valor)!, taxa: "0", vencimento: hoje, status: "liquidado", liquidadoEm: hoje, liquidadoPor: quem, liquidadoPorNome: nome,
      criadoPor: quem, criadoPorNome: nome, chave: chaveDaMensalidade(m!.id),
    }).returning({ id: finLancamentosTable.id });
    await registrarNaTrilha(tx, o.req, o.dono, {
      acao: "RECEBIMENTO_CONTA", descricao: `a mensalidade do clube entrou — ${reais(o.valor)}: ${titulo}`, alvoTipo: "lancamento", alvoId: receita!.id, valorCentavos: o.valor,
    });
    if (o.taxa > 0) {
      const [t] = await tx.insert(finLancamentosTable).values({
        ownerId: o.dono, tipo: "despesa", origem: "manual", descricao: `Taxa — mensalidade do clube de ${a.clienteNome}`, categoria: CATEGORIA_DAS_TAXAS,
        valor: decimalDoBanco(o.taxa)!, taxa: "0", vencimento: hoje, status: "liquidado", liquidadoEm: hoje, liquidadoPor: quem, liquidadoPorNome: nome,
        criadoPor: quem, criadoPorNome: nome, chave: chaveDaTaxaDaMensalidade(m!.id),
      }).returning({ id: finLancamentosTable.id });
      await registrarNaTrilha(tx, o.req, o.dono, {
        acao: "PAGAMENTO_CONTA", descricao: `lançou a taxa da mensalidade do clube de ${a.clienteNome} — ${reais(o.taxa)}`, alvoTipo: "lancamento", alvoId: t!.id, valorCentavos: o.taxa,
      });
    }
    await tx.update(ME).set({ receitaId: receita!.id }).where(eq(ME.id, m!.id));
    await tx.update(AS).set({ pagoAte: cobreAte, atualizadoEm: new Date() }).where(eq(AS.id, a.id));
    return true;
  });
}

/** A mensalidade recebida no balcão (sem o Asaas, ou paga por fora): a forma de pagamento e a taxa dela. */
export async function receberNoBalcao(req: Request, dono: number, id: number, forma: unknown): Promise<AssinanteParaTela> {
  if (!ehForma(forma)) throw new ErroDaAgenda(400, "Escolha a forma: dinheiro, Pix, débito ou crédito.");
  const [a] = await db.select().from(AS).where(and(eq(AS.id, id), eq(AS.ownerId, dono))).limit(1);
  if (!a) throw new ErroDaAgenda(404, "Assinante não encontrado.");
  if (a.status === "cancelado") throw new ErroDaAgenda(409, "Esta assinatura foi cancelada.");
  const { perfil } = await perfilDe(dono);
  const hoje = hojeEmBrasilia();
  await registrarMensalidade({
    req, dono, assinanteId: a.id, valor: a.precoCentavos, taxa: taxaDoPagamento({ forma, valor: a.precoCentavos }, perfil.taxaCartao),
    forma: FORMAS[forma], comeco: hoje, asaasId: null, vencimento: null,
  });
  return (await assinantesDe(dono)).find((x) => x.id === a.id)!;
}

/** Uma cobrança da assinatura no Asaas: paga, entra; em aberto, o link dela fica para a pessoa mandar ao cliente. */
async function conciliarDoAsaas(a: typeof AS.$inferSelect, pag: PagamentoDoAsaas): Promise<void> {
  if (PAGOS.has(pag.status) && !pag.apagado) {
    const valor = Math.round(pag.valor * 100);
    await registrarMensalidade({
      req: SISTEMA, dono: a.ownerId, assinanteId: a.id, valor, taxa: taxaEmCentavos(pag.valor, pag.liquido), forma: `${pag.forma ? (pag.forma === "PIX" ? "Pix" : pag.forma === "BOLETO" ? "boleto" : "cartão") : "Asaas"} pelo Asaas`,
      comeco: pag.vencimento ?? hojeEmBrasilia(), asaasId: pag.id, vencimento: pag.vencimento,
    });
    // O link era desta cobrança, que já foi paga: sai (o da próxima chega quando o Asaas criar).
    if (pag.link) await db.update(AS).set({ link: null, atualizadoEm: new Date() }).where(and(eq(AS.id, a.id), eq(AS.link, pag.link)));
  } else if (pag.link && !pag.apagado && ["PENDING", "OVERDUE", "AWAITING_RISK_ANALYSIS"].includes(pag.status)) {
    await db.update(AS).set({ link: pag.link, atualizadoEm: new Date() }).where(eq(AS.id, a.id));
  }
}

/** Confere no Asaas as cobranças da assinatura (o que caiu entra; o link em aberto fica à mão). */
export async function conferirAssinante(dono: number, id: number): Promise<AssinanteParaTela> {
  const [a] = await db.select().from(AS).where(and(eq(AS.id, id), eq(AS.ownerId, dono))).limit(1);
  if (!a) throw new ErroDaAgenda(404, "Assinante não encontrado.");
  if (!a.asaasAssinatura) throw new ErroDaAgenda(409, "Esta assinatura não é pelo Asaas: lance a mensalidade em “Recebi”.");
  const conta = await contaAtiva(dono);
  if (!conta) throw new ErroDaAgenda(409, "Conecte o Asaas da barbearia (Integrações › Asaas) para conferir.");
  const lista = await chamarAsaasDaEmpresa<{ data?: unknown[] }>(conta, "GET", `/payments?subscription=${encodeURIComponent(a.asaasAssinatura)}&limit=20`);
  const pags = (lista?.data ?? []).map(pagamentoDoAsaas).filter((x): x is PagamentoDoAsaas => !!x)
    .sort((x, y) => String(x.vencimento).localeCompare(String(y.vencimento)));
  for (const pag of pags) {
    const [atual] = await db.select().from(AS).where(eq(AS.id, a.id)).limit(1);
    await conciliarDoAsaas(atual!, pag);
  }
  return (await assinantesDe(dono)).find((x) => x.id === a.id)!;
}

/** O aviso do Asaas (webhook da conta da barbearia): se a cobrança é de uma assinatura do clube, concilia e devolve true. */
export async function clubeDoAviso(conta: AsaasConta, bruto: unknown): Promise<boolean> {
  const doAviso = pagamentoDoAsaas(bruto);
  if (!doAviso) return false;
  const ref = assinanteDaReferencia(doAviso.referencia);
  if (!doAviso.assinatura && ref === null) return false;
  const [a] = await db.select().from(AS).where(and(
    eq(AS.ownerId, conta.ownerId), ref !== null ? eq(AS.id, ref) : eq(AS.asaasAssinatura, doAviso.assinatura!),
  )).limit(1);
  if (!a) return ref !== null;
  // O corpo do aviso não basta: o pagamento é conferido no próprio Asaas.
  const pag = pagamentoDoAsaas(await chamarAsaasDaEmpresa(conta, "GET", `/payments/${encodeURIComponent(doAviso.id)}`));
  if (pag && (pag.assinatura === a.asaasAssinatura || assinanteDaReferencia(pag.referencia) === a.id)) await conciliarDoAsaas(a, pag);
  return true;
}

/** Cancelar: a assinatura do Asaas sai (não cobra mais) e o clube para de cobrir depois do que já foi pago. */
export async function cancelarAssinante(dono: number, id: number): Promise<AssinanteParaTela> {
  const [a] = await db.select().from(AS).where(and(eq(AS.id, id), eq(AS.ownerId, dono))).limit(1);
  if (!a) throw new ErroDaAgenda(404, "Assinante não encontrado.");
  if (a.status !== "cancelado" && a.asaasAssinatura) {
    const conta = await contaAtiva(dono);
    if (!conta) throw new ErroDaAgenda(409, "Conecte o Asaas da barbearia para cancelar a assinatura lá (senão ele continua cobrando).");
    await chamarAsaasDaEmpresa(conta, "DELETE", `/subscriptions/${encodeURIComponent(a.asaasAssinatura)}`);
  }
  await db.update(AS).set({ status: "cancelado", canceladoEm: new Date(), atualizadoEm: new Date() }).where(eq(AS.id, a.id));
  return (await assinantesDe(dono)).find((x) => x.id === a.id)!;
}

// ── A comanda: quem é do clube e o que o clube cobre ─────────────────
/** Quem ainda é do clube: o assinante ativo, ou o cancelado enquanto vale o que ele já pagou. */
const aindaDoClube = () => or(ne(AS.status, "cancelado"), gte(AS.pagoAte, hojeEmBrasilia()));
/** O assinante pelo WhatsApp do cliente (o mais novo, se ele saiu e voltou). */
export async function assinanteDoTelefone(exec: Executor, dono: number, telefone: string | null) {
  const chave = chaveDoTelefone(telefone);
  if (!chave) return null;
  const [a] = await exec.select().from(AS).where(and(eq(AS.ownerId, dono), eq(AS.telefoneChave, chave), aindaDoClube())).orderBy(desc(AS.id)).limit(1);
  return a ?? null;
}

/** Os assinantes em dia de uma lista de telefones, numa data (a agenda mostra "Clube" ao lado do nome; o sinal não vale para eles). */
export async function clubeDosTelefones(dono: number, telefones: (string | null)[]): Promise<Map<string, { plano: string; pagoAte: string | null }>> {
  const chaves = [...new Set(telefones.map((t) => chaveDoTelefone(t)).filter((c): c is string => c !== null))];
  const mapa = new Map<string, { plano: string; pagoAte: string | null }>();
  if (!chaves.length) return mapa;
  const linhas = await db.select({ chave: AS.telefoneChave, pagoAte: AS.pagoAte, plano: PL.nome }).from(AS).innerJoin(PL, eq(PL.id, AS.planoId))
    .where(and(eq(AS.ownerId, dono), inArray(AS.telefoneChave, chaves), aindaDoClube())).orderBy(asc(AS.id));
  for (const l of linhas) if (l.chave) mapa.set(l.chave, { plano: l.plano, pagoAte: l.pagoAte }); // o mais novo fica
  return mapa;
}

/** A categoria do serviço (o clube cobre por categoria). */
export async function categoriaDoServico(exec: Executor, dono: number, servicoId: number): Promise<string> {
  const [s] = await exec.select().from(barbeariaServicosTable).where(and(eq(barbeariaServicosTable.id, servicoId), eq(barbeariaServicosTable.ownerId, dono))).limit(1);
  return s ? servicoGuardado(s.nome, s.dados).categoria : "outro";
}

/**
 * O serviço da comanda sai pelo clube? Conta as visitas do mês (as fechadas e as que estão nas comandas abertas deste
 * assinante) e devolve o que fica de comissão (a ficha fixa, ou nada no bolo).
 */
export async function coberturaNaComanda(exec: Executor, dono: number, assinanteId: number, categoria: string, quantidade: number, data: string, dono_na_cadeira: boolean) {
  const [a] = await exec.select().from(AS).where(and(eq(AS.id, assinanteId), eq(AS.ownerId, dono))).limit(1);
  if (!a) return { coberto: false, motivo: "", comissao: 0 };
  const [p] = await exec.select().from(PL).where(eq(PL.id, a.planoId)).limit(1);
  if (!p) return { coberto: false, motivo: "", comissao: 0 };
  const plano = planoDaLinha(p);
  const mes = mesDe(data);
  const fechadas = (await visitasDoMes(exec, dono, [a.id], mes)).get(a.id) ?? 0;
  const [abertas] = await exec.select({ n: sql<number>`coalesce(sum(${I.quantidade}), 0)::int` }).from(I).innerJoin(C, eq(C.id, I.comandaId))
    .where(and(eq(C.ownerId, dono), eq(C.assinanteId, a.id), eq(C.status, "aberta"), sql`${I.clubeCentavos} > 0`));
  const r = cobertura({ plano, status: a.status, pagoAte: a.pagoAte, data, categoria, visitasNoMes: fechadas + (abertas?.n ?? 0), quantidade });
  return { ...r, comissao: r.coberto ? comissaoDoClube(plano, quantidade, dono_na_cadeira) : 0 };
}

/** O clube na tela da comanda: o plano, a situação e as visitas do mês. */
export async function clubeDaComanda(dono: number, assinanteId: number | null, data: string) {
  if (assinanteId === null) return null;
  const [a] = await db.select().from(AS).where(and(eq(AS.id, assinanteId), eq(AS.ownerId, dono))).limit(1);
  if (!a) return null;
  const [p] = await db.select().from(PL).where(eq(PL.id, a.planoId)).limit(1);
  const visitas = (await visitasDoMes(db, dono, [a.id], mesDe(data))).get(a.id) ?? 0;
  return {
    assinante_id: a.id, plano: p?.nome ?? "Plano", situacao: situacaoDoAssinante({ status: a.status, pagoAte: a.pagoAte }, data), pago_ate: a.pagoAte,
    visitas_mes: visitas, limite_mes: p?.limiteMes ?? null, resumo: p ? resumoDoPlano(planoDaLinha(p)) : "",
  };
}

/** O fechamento da comanda: cada serviço coberto vira uma visita do clube (para o limite do mês e para o bolo). */
export async function registrarVisitas(tx: Transacao, dono: number, c: typeof C.$inferSelect, itens: (typeof I.$inferSelect)[], data: string): Promise<void> {
  if (c.assinanteId === null) return;
  const cobertos = itens.filter((i) => i.clubeCentavos > 0);
  if (!cobertos.length) return;
  const [a] = await tx.select().from(AS).where(eq(AS.id, c.assinanteId)).limit(1);
  if (!a) return;
  const [p] = await tx.select().from(PL).where(eq(PL.id, a.planoId)).limit(1);
  for (const i of cobertos) {
    await tx.insert(VI).values({
      ownerId: dono, assinanteId: a.id, planoId: a.planoId, comandaId: c.id, itemId: i.id, barbeiroId: i.barbeiroId, barbeiroNome: i.barbeiroNome,
      servicoNome: i.nome, valorCentavos: i.clubeCentavos, quantidade: i.quantidade, regra: p?.regra === "ficha" ? "ficha" : "bolo",
      fichaCentavos: p?.regra === "ficha" ? p.fichaCentavos : 0, data, mes: mesDe(data),
    });
  }
}

// ── O fechamento do bolo do mês ───────────────────────────────────────
async function contaDoBolo(exec: Executor, dono: number, plano: ReturnType<typeof planoDaLinha>, mes: string) {
  const { de, ate } = diasDoMes(mes);
  const [r] = await exec.select({ v: sql<number>`coalesce(sum(${ME.valorCentavos} - ${ME.taxaCentavos}), 0)::int`, n: sql<number>`count(*)::int` }).from(ME)
    .where(and(eq(ME.ownerId, dono), eq(ME.planoId, plano.id), gte(ME.pagoEm, de), lte(ME.pagoEm, ate)));
  const visitas = await exec.select().from(VI).where(and(eq(VI.ownerId, dono), eq(VI.planoId, plano.id), eq(VI.mes, mes), eq(VI.regra, "bolo")));
  const conta = fechamentoDoBolo(r?.v ?? 0, plano.bolo, visitas.filter((v) => v.barbeiroId !== null).map((v) => ({ barbeiroId: v.barbeiroId!, barbeiro: v.barbeiroNome ?? "Barbeiro", quantidade: v.quantidade })));
  return { receita_liquida: r?.v ?? 0, mensalidades: r?.n ?? 0, ...conta, visitasIds: visitas.map((v) => v.id) };
}

/** O mês de cada plano do bolo: aberto (a conta de agora) ou fechado (o que foi lançado). */
export async function fechamentoDoMes(dono: number, mes: string) {
  const planos = (await planosDe(dono)).filter((p) => p.regra === "bolo");
  const fechados = await db.select().from(FE).where(and(eq(FE.ownerId, dono), eq(FE.mes, mes)));
  const hoje = hojeEmBrasilia();
  return {
    mes, pode_fechar: mes < mesDe(hoje),
    planos: await Promise.all(planos.map(async (p) => {
      const f = fechados.find((x) => x.planoId === p.id);
      if (f) return { plano_id: p.id, plano: p.nome, bolo_pontos: p.bolo, fechado: true, fechado_em: f.criadoEm, fechado_por: f.fechadoPorNome, ...(f.detalhes as object) };
      const { visitasIds: _ids, ...conta } = await contaDoBolo(db, dono, p, mes);
      return { plano_id: p.id, plano: p.nome, bolo_pontos: p.bolo, fechado: false, ...conta };
    })),
  };
}

/** Fechar o bolo de um plano num mês que já acabou: o repasse de cada barbeiro vai a pagar (a aba Comissões paga). Uma vez só. */
export async function fecharBolo(req: Request, dono: number, planoId: number, mes: string) {
  const hoje = hojeEmBrasilia();
  if (mes >= mesDe(hoje)) throw new ErroDaAgenda(409, "Feche o mês depois que ele acabar: as mensalidades dele ainda podem entrar.");
  const nome = req.user?.name ?? "Gestão", quem = req.user?.userId ?? null;
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${TRAVA_DO_FECHAMENTO}::int, ${planoId}::int)`);
    const [p] = await tx.select().from(PL).where(and(eq(PL.id, planoId), eq(PL.ownerId, dono))).limit(1);
    if (!p) throw new ErroDaAgenda(404, "Plano não encontrado.");
    const plano = planoDaLinha(p);
    if (plano.regra !== "bolo") throw new ErroDaAgenda(409, "Este plano paga a ficha fixa na comanda: não tem bolo para fechar.");
    const [ja] = await tx.select({ id: FE.id }).from(FE).where(and(eq(FE.ownerId, dono), eq(FE.planoId, planoId), eq(FE.mes, mes))).limit(1);
    if (ja) throw new ErroDaAgenda(409, `O bolo do ${plano.nome} de ${mes.slice(5)}/${mes.slice(0, 4)} já foi fechado.`);
    const { visitasIds, ...conta } = await contaDoBolo(tx, dono, plano, mes);
    const [f] = await tx.insert(FE).values({
      ownerId: dono, planoId, mes, receitaLiquidaCentavos: conta.receita_liquida, boloCentavos: conta.bolo, visitas: conta.visitas, fichaCentavos: conta.ficha,
      detalhes: conta, fechadoPorNome: nome,
    }).returning({ id: FE.id });
    for (const b of conta.porBarbeiro) {
      if (b.valor <= 0) continue;
      const [l] = await tx.insert(finLancamentosTable).values({
        ownerId: dono, tipo: "despesa", origem: "manual", descricao: `Repasse — ${b.barbeiro}: bolo do ${plano.nome} de ${mes.slice(5)}/${mes.slice(0, 4)} (${b.visitas} ${b.visitas === 1 ? "visita" : "visitas"} × ${reais(conta.ficha)})`,
        categoria: CATEGORIA_DO_REPASSE, valor: decimalDoBanco(b.valor)!, taxa: "0", vencimento: hoje, status: "pendente",
        criadoPor: quem, criadoPorNome: nome, chave: chaveDoRepasseDoBolo(planoId, mes, b.barbeiroId),
      }).returning({ id: finLancamentosTable.id });
      await registrarNaTrilha(tx, req, dono, {
        acao: "LANCAMENTO_CRIADO", descricao: `fechou o bolo do ${plano.nome} de ${mes} — repasse de ${b.barbeiro}: ${reais(b.valor)} a pagar`,
        alvoTipo: "lancamento", alvoId: l!.id, valorCentavos: b.valor,
      });
    }
    if (visitasIds.length) await tx.update(VI).set({ fechamentoId: f!.id }).where(and(inArray(VI.id, visitasIds), isNull(VI.fechamentoId)));
  });
  return fechamentoDoMes(dono, mes);
}
