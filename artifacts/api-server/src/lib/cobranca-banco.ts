// ─────────────────────────────────────────────────────────────────────────────
// Cobrança automática: o banco, o Asaas e a licença (as regras em cobranca-regras.ts)
//
// Os avisos do Asaas (webhooks) e a varredura de meia em meia hora chegam ao
// mesmo lugar: conferirNoAsaas, que busca as cobranças da assinatura lá e
// recalcula o estado aqui. O aviso só diz "olhe agora"; a resposta vem da fonte.
// ─────────────────────────────────────────────────────────────────────────────
import { and, eq, inArray, or, sql } from "drizzle-orm";
import {
  db, assinaturasTable, cobrancaEventosTable, companiesTable, settingsTable, auditLogsTable, type Assinatura,
} from "@workspace/db";
import { logger } from "./logger";
import { esquecerLicenca as esquecerSoALicenca, STATUS_ATIVA, STATUS_SUSPENSA } from "./licenca";
import { esquecerSobMedida } from "./licenca-sob-medida";

/**
 * A cobrança mudou a licença da empresa: o plano (lib/licenca.ts) e os lugares
 * da Equipe, que levam os vendedores avulsos da assinatura
 * (lib/licenca-sob-medida.ts). Os dois caches esquecem juntos.
 */
function esquecerLicenca(empresaId: number): void {
  esquecerSoALicenca(empresaId);
  esquecerSobMedida(empresaId);
}
import {
  CARENCIA_DIAS_PADRAO, DESISTENCIA_DIAS, MOTIVO_DO_ATRASO, NOME_DO_PLANO, assinaturaDoEvento, avulsosDoPacote, avulsosMinimos,
  confereMinimoDeAvulsos, dataBr, datasDaTrocaDeCiclo, descricaoDaAssinatura, efeitoDoEvento, estadoPelasCobrancas, faturasDaTroca,
  fimDoPeriodoPago, hojeEmBrasilia, mensalEquivalente, mesclarCobranca, mudancaDaAssinatura, situacaoDaCobranca, textoDoPacote,
  valorDoPacote, vendeAvulsos, MESES_PAGOS_NO_ANUAL, type Ciclo, type Pacote, type PlanoPago,
  lerModulos, modulosDoPacote, planoDaLicenca, precoNovoDaAssinatura, type Modulos,
  ehPlanoPago, tabelaEmVigor, valorNaTabela,
} from "./cobranca-regras";
import { configDosPlanos, semearHistoricoDePrecos, tabelasAnteriores } from "./planos-config";
import { notificar } from "./push";
import { trocaDePacote, pendenteFoiPago, lerPendente, type Pendente } from "./gating-regras";
import { matrizDePlanos } from "./plano-banco";
import { implantacaoDoPacote, implantacaoJaFeita, precoMensalComTrava, type ImplantacaoNegociada, type PrecoTravado } from "./precos-2027-regras";
import * as asaas from "./asaas";
import { bater, falhou } from "./batimentos";
import { soNoDono } from "./processos";
import { creditarRecarga } from "./ia-carteira";
import { lancarRecargaPaga, lancarMensalidadesPagas } from "./negocio-financeiro";
import { recargaDaReferencia, EVENTOS_DE_PAGAMENTO } from "./ia-carteira-regras";

type Transacao = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Banco = typeof db | Transacao;

// Duas pessoas (ou dois cliques) assinando ao mesmo tempo criariam duas
// assinaturas no Asaas — e duas cobranças para o cliente. A trava por empresa
// põe uma atrás da outra.
export const TRAVA_ASSINATURA = 7345;
const TRAVA_VARREDURA = 7346;
const TRAVA_PRECO_NOVO = 7347;
const TRAVA_TROCA_DE_PRECO = 7348;

export function carenciaDias(): number {
  const n = Number(process.env.COBRANCA_CARENCIA_DIAS);
  return Number.isInteger(n) && n >= 1 && n <= 60 ? n : CARENCIA_DIAS_PADRAO;
}

export async function assinaturaDaEmpresa(empresaId: number, banco: Banco = db): Promise<Assinatura | null> {
  const [a] = await banco.select().from(assinaturasTable).where(eq(assinaturasTable.empresaId, empresaId)).limit(1);
  return a ?? null;
}

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

/** O que a tela mostra da assinatura. */
export function assinaturaJSON(a: Assinatura | null, agora = new Date()) {
  if (!a) return null;
  const s = situacaoDaCobranca({ status: a.status, vencidaDesde: a.vencidaDesde, planoAte: a.planoAte, suspendeuEmpresa: a.suspendeuEmpresa }, agora, carenciaDias());
  const ciclo = a.ciclo === "anual" ? "anual" : "mensal";
  return {
    // De onde vem: "asaas" (o site), "google_play" ou "app_store" (o app da loja, gerenciado lá).
    origem: a.gateway, teste: a.teste,
    // Issue #9: a subida pedida que espera o pagamento da fatura com o valor novo.
    pendente: lerPendente(a.pendente),
    plano: a.plano, plano_nome: NOME_DO_PLANO[a.plano as PlanoPago] ?? a.plano, valor: Number(a.valor), status: a.status,
    // O anual cobra o ano: a tela escreve "/ano" e o equivalente por mês.
    ciclo, valor_mensal: mensalEquivalente(Number(a.valor), ciclo),
    vendedores_avulsos: vendeAvulsos(a.plano) ? a.vendedoresExtras : 0,
    // Os módulos do Personalizado (melhorias-51); null nos outros planos.
    modulos: a.plano === "personalizado" ? (lerModulos(a.modulos, false) ?? {}) : null,
    proximo_vencimento: a.proximoVencimento, link_pagamento: a.linkPagamento,
    vencida_desde: iso(a.vencidaDesde), suspende_em: iso(s.aviso?.suspendeEm), dias_para_suspender: s.aviso?.diasParaSuspender ?? null,
    plano_ate: iso(a.planoAte), ultimo_pagamento_em: iso(a.ultimoPagamentoEm), suspendeu_empresa: a.suspendeuEmpresa,
  };
}

// Toda linha da cobrança é da empresa (o diretor vê) E da plataforma (o
// Command Center › Auditoria mostra "Acme: mensalidade vencida").
export async function auditar(banco: Banco, empresaId: number, operador: string, evento: string, detalhes: string) {
  await banco.insert(auditLogsTable).values({ ownerId: empresaId, operador, evento, detalhes, plataforma: true, empresaId });
}

/** O plano contratado da empresa (settings.plan) — o que as travas consultam. */
export async function definirPlano(banco: Banco, empresaId: number, plano: string): Promise<void> {
  // O Personalizado é o Gratuito na licença; os módulos vêm da assinatura (planoDaLicenca).
  const lic = planoDaLicenca(plano);
  const r = await banco.update(settingsTable).set({ plan: lic }).where(eq(settingsTable.ownerId, empresaId)).returning({ id: settingsTable.id });
  if (!r.length) await banco.insert(settingsTable).values({ ownerId: empresaId, plan: lic });
  // melhorias-54: trocou de plano, a herança do plano de antes acaba (vale a regra nova).
  await banco.update(companiesTable).set({ herdado: null })
    .where(and(eq(companiesTable.id, empresaId), sql`${companiesTable.herdado} IS NOT NULL AND ${companiesTable.herdado}->>'plano' <> ${lic}`));
}

// ── Assinar, trocar de plano e cancelar (a tela de Planos) ──────────────────
export class ErroCobranca extends Error {
  status: number;
  constructor(status: number, mensagem: string) { super(mensagem); this.status = status; }
}
// A assinatura comprada no app do Google Play é da loja: muda e cancela por lá.
export const MUDA_NA_LOJA = "A assinatura desta empresa foi feita pelo Google Play. Para trocar de plano, use o app do JOE no celular (Planos); para cancelar, o Google Play › Pagamentos e assinaturas.";
export const CANCELA_NA_LOJA = "A assinatura desta empresa foi feita pelo Google Play: o cancelamento é no Google Play › Pagamentos e assinaturas, no celular.";
// A feita no app do iPhone é da Apple: troca no app, cancela nos Ajustes do iPhone.
export const MUDA_NA_APPLE = "A assinatura desta empresa foi feita pela App Store. Para trocar de plano, use o app do JOE no iPhone (Planos); para cancelar, os Ajustes do iPhone › seu nome › Assinaturas.";
export const CANCELA_NA_APPLE = "A assinatura desta empresa foi feita pela App Store: o cancelamento é nos Ajustes do iPhone › seu nome › Assinaturas.";

export async function assinar(o: {
  empresaId: number; userId: number; operador: string; empresaNome: string; plano: PlanoPago;
  /** mensal (o padrão) ou anual. */
  ciclo?: Ciclo;
  /** Vendedores avulsos (só no plano que vende; nos outros, ignorado). */
  avulsos?: number;
  /** A Equipe hoje e os lugares que o plano pedido dá — para o mínimo de avulsos. */
  equipe?: { emUso: number; lugares: number | null };
  nome: string; documento: string; email: string; telefone: string | null; agora?: Date;
  /** Mudar quem paga: cria outro cliente no Asaas em vez de reaproveitar o da assinatura anterior. */
  novoCliente?: boolean;
  /** Os módulos do Personalizado (nos outros planos, ignorados). */
  modulos?: Modulos;
}): Promise<{ assinatura: Assinatura; novo: boolean; aPartirDe: string | null }> {
  const agora = o.agora ?? new Date();
  const pedido: Pacote = { plano: o.plano, ciclo: o.ciclo ?? "mensal", avulsos: o.avulsos ?? 0, modulos: o.modulos };
  pedido.avulsos = avulsosDoPacote(pedido);
  pedido.modulos = modulosDoPacote(pedido);
  const modulosGravados = o.plano === "personalizado" ? pedido.modulos : null;
  const descricao = descricaoDaAssinatura(o.plano, o.empresaNome, pedido.ciclo, pedido.avulsos, pedido.modulos);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${TRAVA_ASSINATURA}, ${o.empresaId})`);
    // Issue #17: o preço de fundador travado no Command Center (não mexe na tabela pública) e a implantação
    // negociada do Personalizado.
    const [emp] = await tx.select({ trava: companiesTable.precoTravado, negociada: companiesTable.implantacaoNegociada })
      .from(companiesTable).where(eq(companiesTable.id, o.empresaId)).limit(1);
    const daTabela = valorDoPacote(pedido);
    const mensalTabela = pedido.ciclo === "anual" ? daTabela / MESES_PAGOS_NO_ANUAL : daTabela;
    const trava = precoMensalComTrava(o.plano, mensalTabela, (emp?.trava ?? null) as PrecoTravado | null, agora);
    const valor = trava.travado ? Math.round((pedido.ciclo === "anual" ? trava.mensal * MESES_PAGOS_NO_ANUAL : trava.mensal) * 100) / 100 : daTabela;
    const negociada = (emp?.negociada ?? null) as ImplantacaoNegociada | null;
    const atual = await assinaturaParaAlterar(tx, o.empresaId);
    if (atual && atual.gateway !== "asaas" && atual.status !== "cancelada") throw new ErroCobranca(409, atual.gateway === "app_store" ? MUDA_NA_APPLE : MUDA_NA_LOJA);
    const viva = atual && atual.assinaturaGateway && atual.status !== "cancelada" ? atual : null;
    // A implantação é uma vez por empresa: não volta ao trocar módulos/ciclo nem ao reassinar.
    const jaFeita = implantacaoJaFeita({ assinaturaViva: !!viva, registroAnterior: atual?.implantacao ?? null });
    const impl = implantacaoDoPacote({ plano: o.plano, ciclo: pedido.ciclo, negociada, jaFeita });
    const mudanca = mudancaDaAssinatura(viva ? { plano: viva.plano, ciclo: viva.ciclo, avulsos: viva.vendedoresExtras, status: viva.status, viva: true, modulos: viva.modulos } : null, pedido);
    if (mudanca.tipo === "igual") {
      // Issue #9: voltar ao pacote que está valendo desfaz a subida que esperava o pagamento.
      if (viva?.pendente) {
        await asaas.atualizarAssinatura(viva.assinaturaGateway!, {
          valor: Number(viva.valor),
          descricao: descricaoDaAssinatura(viva.plano as PlanoPago, o.empresaNome, viva.ciclo === "anual" ? "anual" : "mensal", viva.vendedoresExtras, lerModulos(viva.modulos, false) ?? {}),
        });
        const [sem] = await tx.update(assinaturasTable).set({ pendente: null, atualizadoEm: agora }).where(eq(assinaturasTable.id, viva.id)).returning();
        await auditar(tx, o.empresaId, o.operador, "ASSINATURA_SUBIDA_DESFEITA", "A mudança que esperava o pagamento foi desfeita: segue o pacote de antes.");
        return { assinatura: sem!, novo: false, aPartirDe: null };
      }
      return { assinatura: viva!, novo: false, aPartirDe: null };
    }
    if (mudanca.tipo === "suporte" || mudanca.tipo === "recusa") throw new ErroCobranca(409, mudanca.motivo);
    // A Equipe que já existe cabe no que se paga (lib/cobranca-regras.ts).
    if (o.equipe && vendeAvulsos(o.plano) && confereMinimoDeAvulsos(mudanca, viva?.vendedoresExtras ?? 0, pedido.avulsos)) {
      const minimo = avulsosMinimos(o.equipe.emUso, o.equipe.lugares);
      if (pedido.avulsos < minimo) {
        throw new ErroCobranca(400, `A Equipe tem ${o.equipe.emUso} vendedores e o ${NOME_DO_PLANO[o.plano]} inclui ${o.equipe.lugares}: `
          + `são pelo menos ${minimo} ${minimo === 1 ? "vendedor avulso" : "vendedores avulsos"} — ou o Pro, sem limite de vendedores.`);
      }
    }

    // Já assina: no mensal, plano e avulsos mudam na hora (o valor novo vem na
    // fatura em aberto); o ciclo muda do próximo vencimento.
    if (viva) {
      let trocaDeCiclo: { primeira: string; nextDueDate: string } | null = null;
      if (mudanca.tipo === "alterar" && mudanca.ciclo) {
        const f = faturasDaTroca(await asaas.cobrancasDaAssinatura(viva.assinaturaGateway!));
        if (f.vencida) throw new ErroCobranca(409, MOTIVO_DO_ATRASO);
        trocaDeCiclo = datasDaTrocaDeCiclo({ faturaEmAberto: f.emAberto, fimDoPago: viva.proximoVencimento, hoje: hojeEmBrasilia(agora), novo: pedido.ciclo });
      }
      await asaas.atualizarAssinatura(viva.assinaturaGateway!, {
        valor, descricao, ...(trocaDeCiclo ? { ciclo: pedido.ciclo, proximoVencimento: trocaDeCiclo.nextDueDate } : {}),
      });
      // Issue #9: numa assinatura em dia, a SUBIDA (funcionalidade, usuários ou conversas a mais) só vale
      // quando a fatura com o valor novo for paga — até lá, o acesso segue o pacote de antes. Descer é na hora.
      const troca = trocaDePacote(
        { plano: viva.plano, modulos: lerModulos(viva.modulos, false) ?? {}, avulsos: viva.vendedoresExtras },
        { plano: o.plano, modulos: pedido.modulos ?? {}, avulsos: pedido.avulsos }, await matrizDePlanos());
      if (troca.sobe && (viva.status === "ativa" || viva.status === "atrasada")) {
        const pendente: Pendente = { plano: o.plano, ciclo: pedido.ciclo, avulsos: pedido.avulsos, modulos: modulosGravados, valor, em: agora.toISOString() };
        const [nova] = await tx.update(assinaturasTable)
          .set({ pendente, atualizadoEm: agora, ...(trocaDeCiclo ? { ciclo: pedido.ciclo, proximoVencimento: trocaDeCiclo.primeira } : {}) })
          .where(eq(assinaturasTable.id, viva.id)).returning();
        await auditar(tx, o.empresaId, o.operador, "ASSINATURA_SUBIDA_PENDENTE",
          `Pedido: ${textoDoPacote(pedido)}. Vale quando a fatura com o valor novo (R$ ${valor.toLocaleString("pt-BR")}) for paga; até lá, segue o pacote de antes.`);
        return { assinatura: nova!, novo: false, aPartirDe: trocaDeCiclo?.primeira ?? null };
      }
      const [nova] = await tx.update(assinaturasTable)
        .set({
          plano: o.plano, ciclo: pedido.ciclo, vendedoresExtras: pedido.avulsos, valor: String(valor), atualizadoEm: agora, modulos: modulosGravados,
          pendente: null,
          ...(trocaDeCiclo ? { proximoVencimento: trocaDeCiclo.primeira } : {}),
        })
        .where(eq(assinaturasTable.id, viva.id)).returning();
      const trocouPlano = mudanca.tipo === "alterar" && mudanca.plano;
      if (viva.status === "ativa" && trocouPlano) await definirPlano(tx, o.empresaId, o.plano);
      const antes = textoDoPacote({ plano: viva.plano as PlanoPago, ciclo: viva.ciclo === "anual" ? "anual" : "mensal", avulsos: viva.vendedoresExtras, modulos: lerModulos(viva.modulos, false) ?? {} });
      await auditar(tx, o.empresaId, o.operador, trocouPlano ? "ASSINATURA_PLANO_ALTERADO" : "ASSINATURA_ALTERADA",
        `Assinatura: ${antes} → ${textoDoPacote(pedido)}.`
        + (trocaDeCiclo ? ` A cobrança ${pedido.ciclo} começa na fatura de ${dataBr(trocaDeCiclo.primeira)}.` : ""));
      return { assinatura: nova!, novo: false, aPartirDe: trocaDeCiclo?.primeira ?? null };
    }

    // Primeira assinatura (ou de novo, depois de cancelar).
    const cliente = (!o.novoCliente && atual?.clienteGateway) || await asaas.criarCliente({
      nome: o.nome, documento: o.documento, email: o.email, telefone: o.telefone, referencia: `empresa-${o.empresaId}`,
    });
    const hoje = hojeEmBrasilia(agora);
    const sub = await asaas.criarAssinatura({ cliente, valor, vencimento: hoje, descricao, referencia: `empresa-${o.empresaId}`, ciclo: pedido.ciclo });
    // Issue #17: a implantação do Personalizado vai junto da primeira mensalidade (no anual, sai abatida).
    let cobrancaDaImplantacao: string | null = null;
    if (impl.tem && impl.cobrar > 0) {
      const c = await asaas.criarCobrancaUnica({ cliente, valor: impl.cobrar, vencimento: hoje, descricao: `JOE — implantação do Personalizado (${o.empresaNome})`, referencia: `implantacao-${o.empresaId}` })
        .catch(async (e) => { await asaas.cancelarAssinatura(sub.id).catch(() => undefined); throw e; });
      cobrancaDaImplantacao = c.id;
    }
    try {
      // A primeira fatura (o link para pagar) já vem da fonte. Se o Asaas
      // demorar a gerá-la, o aviso PAYMENT_CREATED ou a varredura completam.
      const cobrancas = await asaas.cobrancasDaAssinatura(sub.id).catch(() => []);
      const inicio = estadoPelasCobrancas(cobrancas, { status: "pendente", vencidaDesde: null, proximoVencimento: hoje }, agora, pedido.ciclo);
      const valores = {
        empresaId: o.empresaId, gateway: "asaas", clienteGateway: cliente, assinaturaGateway: sub.id, plano: o.plano,
        ciclo: pedido.ciclo, vendedoresExtras: pedido.avulsos, modulos: modulosGravados,
        valor: String(valor), status: "pendente", proximoVencimento: inicio.proximoVencimento ?? hoje, linkPagamento: inicio.linkPagamento,
        vencidaDesde: null, planoAte: null, suspendeuEmpresa: false, teste: false, contratadoPor: o.userId, atualizadoEm: agora,
        implantacao: jaFeita ? (atual?.implantacao ?? null)
          : impl.tem ? { ...impl, motivo: negociada?.motivo ?? null, aprovadoPor: negociada?.aprovadoPor ?? null, cobranca: cobrancaDaImplantacao } : null,
      };
      const [linha] = atual
        ? await tx.update(assinaturasTable).set(valores).where(eq(assinaturasTable.id, atual.id)).returning()
        : await tx.insert(assinaturasTable).values(valores).returning();
      await auditar(tx, o.empresaId, o.operador, "ASSINATURA_CRIADA",
        `Assinatura ${textoDoPacote(pedido)} criada no Asaas; o plano ativa quando o primeiro pagamento for confirmado.`
        + (trava.travado ? ` Preço de fundador: R$ ${trava.mensal.toLocaleString("pt-BR")}/mês.` : "")
        + (impl.tem ? (impl.abatida ? ` Implantação de R$ ${impl.valor.toLocaleString("pt-BR")} abatida no anual.` : ` Implantação: R$ ${impl.cobrar.toLocaleString("pt-BR")} junto da primeira mensalidade${impl.desconto ? ` (desconto de R$ ${impl.desconto.toLocaleString("pt-BR")} aprovado por ${negociada?.aprovadoPor ?? "—"})` : ""}.`) : ""));
      return { assinatura: linha!, novo: true, aPartirDe: null };
    } catch (err) {
      // Criou no Asaas e não conseguiu guardar aqui: desfaz lá, senão o cliente
      // seria cobrado por uma assinatura que o JOE não conhece.
      await asaas.cancelarAssinatura(sub.id).catch((e) => logger.error({ msg: (e as Error)?.message, sub: sub.id }, "[cobrança] assinatura órfã no Asaas — cancelar à mão"));
      throw err;
    }
  });
}

/** A assinatura da empresa, com a linha travada até o fim da transação (avisos e varredura esperam). */
async function assinaturaParaAlterar(tx: Transacao, empresaId: number): Promise<Assinatura | null> {
  const [a] = await tx.select().from(assinaturasTable).where(eq(assinaturasTable.empresaId, empresaId)).limit(1).for("update");
  return a ?? null;
}

export async function cancelar(o: { empresaId: number; operador: string; agora?: Date }): Promise<Assinatura> {
  const agora = o.agora ?? new Date();
  const feita = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${TRAVA_ASSINATURA}, ${o.empresaId})`);
    const a = await assinaturaParaAlterar(tx, o.empresaId);
    if (!a || !a.assinaturaGateway || a.status === "cancelada") throw new ErroCobranca(409, "Não há assinatura ativa para cancelar.");
    if (a.gateway !== "asaas") throw new ErroCobranca(409, a.gateway === "app_store" ? CANCELA_NA_APPLE : CANCELA_NA_LOJA);
    await asaas.cancelarAssinatura(a.assinaturaGateway);
    return encerrar(tx, a, agora, o.operador, "diretor");
  });
  esquecerLicenca(o.empresaId);
  return feita;
}

/**
 * A assinatura acabou (o diretor cancelou, o Asaas avisou ou ninguém pagou a
 * primeira fatura). Em dia, o plano pago vale até o vencimento já pago; em
 * atraso, acaba agora; nunca paga, o plano da empresa não muda — ele não veio
 * da cobrança (pode ter sido dado à mão pelo Master Admin).
 */
async function encerrar(tx: Banco, a: Assinatura, agora: Date, operador: string, origem: "diretor" | "asaas" | "desistencia"): Promise<Assinatura> {
  const fim = fimDoPeriodoPago(a.status, a.proximoVencimento, agora);
  const acabouAgora = fim !== null && fim.getTime() <= agora.getTime();
  const [nova] = await tx.update(assinaturasTable)
    .set({ status: "cancelada", planoAte: acabouAgora ? null : fim, linkPagamento: null, vencidaDesde: null, suspendeuEmpresa: false, atualizadoEm: agora })
    .where(eq(assinaturasTable.id, a.id)).returning();
  // Suspensa por falta de pagamento e cancelou: volta a trabalhar, no Gratuito.
  if (a.suspendeuEmpresa) await reativarEmpresa(tx, a.empresaId, "cancelamento");
  if (acabouAgora) await definirPlano(tx, a.empresaId, "free");
  const planoNome = NOME_DO_PLANO[a.plano as PlanoPago] ?? a.plano;
  const oQue = origem === "asaas" ? "Assinatura encerrada no Asaas."
    : origem === "desistencia" ? `Assinatura cancelada automaticamente: o primeiro pagamento não veio em ${DESISTENCIA_DIAS} dias.`
    : "Assinatura cancelada.";
  const depois = fim === null ? " Ela nunca foi paga, então o plano da empresa não muda."
    : acabouAgora ? " A empresa volta ao plano Gratuito."
    : ` O plano ${planoNome} vale até ${dataBr(fim)}; depois, o Gratuito.`;
  await auditar(tx, a.empresaId, operador, "ASSINATURA_CANCELADA", oQue + depois);
  return nova!;
}

/** Desfaz a suspensão que a cobrança fez. Devolve se havia o que desfazer. */
async function reativarEmpresa(tx: Banco, empresaId: number, motivo: "pagamento" | "cancelamento"): Promise<boolean> {
  const r = await tx.update(companiesTable)
    .set({ status: STATUS_ATIVA, obs: motivo === "pagamento" ? "Reativada automaticamente: pagamento confirmado." : "Reativada: assinatura cancelada, a empresa segue no plano Gratuito." })
    .where(and(eq(companiesTable.id, empresaId), eq(companiesTable.status, STATUS_SUSPENSA))).returning({ id: companiesTable.id });
  return r.length > 0;
}

// ── Conferir no Asaas: o estado pela fonte ──────────────────────────────────
/**
 * Busca a assinatura e as cobranças dela no Asaas e recalcula o estado aqui.
 * Quem chama já travou a linha da assinatura. Devolve o que aconteceu, em
 * palavras, para o registro do aviso e o log da varredura.
 */
async function conferirNoAsaas(tx: Banco, a: Assinatura, agora: Date, cobrancaDoAviso?: unknown): Promise<string> {
  const sub = await asaas.buscarAssinatura(a.assinaturaGateway!);
  if (sub.deleted || sub.status === "INACTIVE" || sub.status === "EXPIRED") {
    await encerrar(tx, a, agora, "Asaas", "asaas");
    return "cancelada (encerrada no Asaas)";
  }
  const doAviso = asaas.cobrancaDoAsaas(cobrancaDoAviso);
  const cobrancas = mesclarCobranca(await asaas.cobrancasDaAssinatura(a.assinaturaGateway!), doAviso);
  // Uma assinatura de verdade tem ao menos a primeira cobrança. Lista vazia é
  // sinal de engano (outra conta, outro ambiente): melhor não mexer em nada.
  if (!cobrancas.length) return "sem cobranças no Asaas: nada mudou";
  const e = estadoPelasCobrancas(cobrancas, { status: a.status, vencidaDesde: a.vencidaDesde, proximoVencimento: a.proximoVencimento }, agora,
    a.ciclo === "anual" ? "anual" : "mensal");
  const planoNome = NOME_DO_PLANO[a.plano as PlanoPago] ?? a.plano;
  // melhorias-72: a mensalidade paga vira receita na empresa da plataforma — só a do aviso (de agora em diante: os
  // pagamentos antigos, que podem já ter sido lançados à mão, não entram), uma vez por pagamento, num savepoint.
  const doPagamentoAvisado = doAviso ? cobrancas.filter((c) => c.id === doAviso.id) : [];
  try { if (doPagamentoAvisado.length) await tx.transaction((sp) => lancarMensalidadesPagas(sp, a, planoNome, doPagamentoAvisado)); }
  catch (err) { logger.warn({ assinatura: a.id, msg: (err as Error)?.message }, "[financeiro] as mensalidades pagas não entraram no Financeiro agora"); }

  if (e.desistir) {
    await asaas.cancelarAssinatura(a.assinaturaGateway!);
    await encerrar(tx, a, agora, "Cobrança automática", "desistencia");
    return "desistência: cancelada sem o primeiro pagamento";
  }
  await tx.update(assinaturasTable).set({
    status: e.status, vencidaDesde: e.vencidaDesde, linkPagamento: e.linkPagamento, proximoVencimento: e.proximoVencimento,
    ultimoPagamentoEm: e.ultimoPagamentoEm ?? a.ultimoPagamentoEm,
    // Fora do atraso, a próxima vez começa do zero (ver suspendeuEmpresa no schema).
    ...(e.status !== "atrasada" ? { suspendeuEmpresa: false } : {}),
    atualizadoEm: agora,
  }).where(eq(assinaturasTable.id, a.id));

  // Issue #9: a subida que esperava o pagamento vale agora que a fatura com o valor novo foi paga.
  const pendente = lerPendente(a.pendente);
  if (pendente && pendenteFoiPago(pendente, cobrancas)) {
    await tx.update(assinaturasTable).set({
      plano: pendente.plano, vendedoresExtras: pendente.avulsos, modulos: pendente.modulos, valor: String(pendente.valor), pendente: null, atualizadoEm: agora,
    }).where(eq(assinaturasTable.id, a.id));
    if (e.status === "ativa" || e.status === "atrasada") await definirPlano(tx, a.empresaId, pendente.plano);
    await auditar(tx, a.empresaId, "Asaas", "ASSINATURA_SUBIDA_PAGA",
      `Pagamento confirmado: vale agora ${textoDoPacote({ plano: pendente.plano as PlanoPago, ciclo: pendente.ciclo, avulsos: pendente.avulsos, modulos: pendente.modulos ?? {} })}.`);
    if (a.status === "ativa") return "pago (a subida pedida passou a valer)";
    a = { ...a, plano: pendente.plano };
  }
  if (e.status === "ativa" && a.status !== "ativa") {
    await definirPlano(tx, a.empresaId, a.plano);
    const reativou = a.suspendeuEmpresa ? await reativarEmpresa(tx, a.empresaId, "pagamento") : false;
    await auditar(tx, a.empresaId, "Asaas", "ASSINATURA_PAGA",
      `Pagamento confirmado: plano ${planoNome} em dia${reativou ? " — o acesso, suspenso por falta de pagamento, foi reativado" : ""}.`);
    return reativou ? "pago (acesso reativado)" : "pago";
  }
  if (e.status === "atrasada" && a.status !== "atrasada") {
    if (e.motivo === "contestada") {
      await auditar(tx, a.empresaId, "Asaas", "ASSINATURA_CONTESTADA",
        `Um pagamento do plano ${planoNome} foi contestado no banco (chargeback). Sem pagamento em ${carenciaDias()} dias, o acesso é suspenso.`);
      return "contestada";
    }
    await auditar(tx, a.empresaId, "Asaas", "ASSINATURA_VENCIDA", `A ${a.ciclo === "anual" ? "anuidade" : "mensalidade"} do plano ${planoNome} venceu em ${dataBr(e.vencidaDesde)} sem pagamento.`);
    return "vencida";
  }
  if (a.status === "pendente" && e.status === "pendente" && e.linkPagamento && e.linkPagamento !== a.linkPagamento) return "pendente (fatura atualizada)";
  return `sem mudança (${e.status})`;
}

// ── Os avisos do Asaas (webhook) ────────────────────────────────────────────
/**
 * Registra o aviso e aplica o efeito, tudo numa transação. O id do evento é
 * único: o aviso repetido (o Asaas entrega "pelo menos uma vez") não faz nada
 * de novo. Devolve 500 quando o efeito falha — e o Asaas tenta de novo.
 */
/**
 * O que fica guardado de cada aviso: o essencial para entender o que houve.
 * O Asaas manda junto, nos pagamentos com cartão, o token do cartão — que
 * serve para cobrar de novo e não tem por que morar no banco do JOE.
 */
export function avisoParaGuardar(e: Record<string, any>): Record<string, unknown> {
  const so = (o: unknown, campos: string[]) => {
    if (!o || typeof o !== "object") return undefined;
    const r = o as Record<string, unknown>;
    return Object.fromEntries(campos.filter((c) => r[c] !== undefined).map((c) => [c, r[c]]));
  };
  return {
    id: e.id, event: e.event, dateCreated: e.dateCreated,
    payment: so(e.payment, ["id", "subscription", "customer", "status", "value", "netValue", "dueDate", "paymentDate", "clientPaymentDate", "billingType", "invoiceUrl", "externalReference", "deleted"]),
    subscription: so(e.subscription, ["id", "status", "deleted", "externalReference"]),
  };
}

export async function receberAviso(corpo: unknown, agora = new Date()): Promise<{ status: number; efeito: string }> {
  const e = (corpo && typeof corpo === "object" ? corpo : {}) as Record<string, any>;
  const eventoId = String(e.id ?? "").slice(0, 200);
  const tipo = String(e.event ?? "").slice(0, 100);
  if (!eventoId || !tipo) return { status: 400, efeito: "aviso sem id ou tipo" };
  const subId = assinaturaDoEvento(e);
  let empresa: number | null = null;
  try {
    // O aviso fica registrado antes de tudo: se o resto falhar (o Asaas fora do
    // ar na conferência, por exemplo), o erro aparece ao lado dele — e o Asaas,
    // que recebe 500, manda de novo.
    await db.insert(cobrancaEventosTable).values({
      eventoId, tipo, assinaturaGateway: subId, pagamentoGateway: e.payment?.id ? String(e.payment.id).slice(0, 200) : null, payload: avisoParaGuardar(e),
    }).onConflictDoNothing();
    const efeito = await db.transaction(async (tx) => {
      const [ev] = await tx.select().from(cobrancaEventosTable).where(eq(cobrancaEventosTable.eventoId, eventoId)).for("update");
      if (!ev) throw new Error("o aviso não ficou registrado");
      if (ev.processado) return "repetido: já processado";
      const r = await aplicarEvento(tx, e, subId, agora);
      empresa = r.empresaId;
      await tx.update(cobrancaEventosTable).set({ processado: true, efeito: r.texto.slice(0, 300), empresaId: r.empresaId, erro: null })
        .where(eq(cobrancaEventosTable.id, ev.id));
      return r.texto;
    });
    if (empresa) esquecerLicenca(empresa);
    return { status: 200, efeito };
  } catch (err) {
    const msg = (err as Error)?.message ?? String(err);
    logger.error({ eventoId, tipo, msg }, "[cobrança] aviso do Asaas não processado — ele tenta de novo");
    await db.update(cobrancaEventosTable).set({ erro: msg.slice(0, 500) }).where(eq(cobrancaEventosTable.eventoId, eventoId)).catch(() => {});
    return { status: 500, efeito: "falhou" };
  }
}

async function aplicarEvento(tx: Transacao, e: Record<string, any>, subId: string | null, agora: Date): Promise<{ texto: string; empresaId: number | null }> {
  // A recarga de créditos de IA (melhorias-50): um Pix avulso, sem assinatura.
  // Credita uma vez só (creditarRecarga vira a linha de pendente para paga).
  const recarga = recargaDaReferencia(e.payment?.externalReference);
  if (recarga) {
    if (!EVENTOS_DE_PAGAMENTO.has(String(e.event ?? ""))) return { texto: `recarga de IA ${recarga}: ${String(e.event ?? "")} sem efeito`, empresaId: null };
    const valor = Number(e.payment?.value);
    const r = await creditarRecarga(tx as unknown as Parameters<typeof creditarRecarga>[0], {
      recargaId: recarga, pagamento: e.payment?.id ? String(e.payment.id).slice(0, 200) : null, valor: Number.isFinite(valor) ? valor : null, agora,
    });
    // melhorias-72: a despesa da empresa e a receita da plataforma (uma vez só; falhar aqui não desfaz o crédito).
    try { r.texto += ` · ${await tx.transaction((sp) => lancarRecargaPaga(sp, recarga))}`; }
    catch (err) { logger.warn({ recarga, msg: (err as Error)?.message }, "[financeiro] a recarga paga não entrou no Financeiro agora"); }
    return r;
  }
  const efeito = efeitoDoEvento(e);
  if (efeito.acao === "ignorar") return { texto: `ignorado: ${efeito.motivo}`, empresaId: null };
  if (!subId) return { texto: "ignorado: sem assinatura", empresaId: null };
  const [a] = await tx.select().from(assinaturasTable).where(eq(assinaturasTable.assinaturaGateway, subId)).limit(1).for("update");
  // Uma cobrança do Asaas que não é de uma assinatura do JOE (a mesma conta do
  // Asaas pode cobrar outras coisas): registra e segue.
  if (!a) return { texto: "ignorado: assinatura desconhecida", empresaId: null };
  if (a.status === "cancelada") return { texto: `ignorado: assinatura cancelada (${efeito.acao})`, empresaId: a.empresaId };
  if (efeito.acao === "cancelada") {
    await encerrar(tx, a, agora, "Asaas", "asaas");
    return { texto: "cancelada", empresaId: a.empresaId };
  }
  // Pago, vencido, estornado, fatura nova...: o estado vem das cobranças no Asaas.
  return { texto: `${efeito.acao} → ${await conferirNoAsaas(tx, a, agora, e.payment)}`, empresaId: a.empresaId };
}

// ── A varredura: suspender quem passou da carência; rebaixar quem cancelou ──
export type ResultadoDaVarredura = {
  /** Assinaturas que mudaram depois de conferidas no Asaas (pagamento sem aviso, por exemplo). */
  conferidas: { empresa: number; efeito: string }[];
  suspensas: number[];
  gratuito: number[];
  /** Outra instância estava suspendendo/rebaixando agora: esta só conferiu. */
  outraVarredura?: true;
};

// As lojas de aplicativo (lib/loja-google.ts) registram aqui a conferência delas:
// a mesma varredura, o mesmo processo dono, sem import circular.
type Conferencia = (agora: Date) => Promise<ResultadoDaVarredura["conferidas"]>;
const conferenciasDasLojas: Conferencia[] = [];
export function aoVarrerCobranca(f: Conferencia): void { if (!conferenciasDasLojas.includes(f)) conferenciasDasLojas.push(f); }

export async function varrerCobranca(agora = new Date()): Promise<ResultadoDaVarredura> {
  // Os assinantes do preço antigo passam ao novo (melhorias-51). Falhar aqui não para a varredura.
  await passarAoPrecoNovo(agora).catch((err) => logger.warn({ msg: (err as Error)?.message }, "[cobrança] o preço novo não passou agora — tento na próxima varredura"));
  // melhorias-101: o preço que o Master Admin trocou no Command Center (e o Pacote de IA, que saiu).
  await passarAosPrecosDeAgora(agora).catch((err) => logger.warn({ msg: (err as Error)?.message }, "[cobrança] a troca de preço não passou agora — tento na próxima varredura"));
  const conferidas = await conferirQuemEsperaNoticia(agora);
  for (const f of conferenciasDasLojas) {
    try { conferidas.push(...await f(agora)); } catch (err) { logger.warn({ msg: (err as Error)?.message }, "[cobrança] a conferência de uma loja falhou — tento na próxima varredura"); }
  }
  const feito = await db.transaction(async (tx) => {
    const [trava] = (await tx.execute(sql`select pg_try_advisory_xact_lock(${TRAVA_VARREDURA}) as ok`)).rows as { ok: boolean }[];
    if (!trava?.ok) return null; // outra instância está varrendo
    const suspensas: number[] = [], gratuito: number[] = [];
    const linhas = await tx.select().from(assinaturasTable).where(inArray(assinaturasTable.status, ["atrasada", "cancelada"]));
    for (const a of linhas) {
      const s = situacaoDaCobranca({ status: a.status, vencidaDesde: a.vencidaDesde, planoAte: a.planoAte, suspendeuEmpresa: a.suspendeuEmpresa }, agora, carenciaDias());
      if (s.suspender) {
        const r = await tx.update(companiesTable)
          .set({ status: STATUS_SUSPENSA, obs: `Suspensa automaticamente: a ${a.ciclo === "anual" ? "anuidade" : "mensalidade"} vencida em ${dataBr(a.vencidaDesde)} não foi paga em ${carenciaDias()} dias.` })
          .where(and(eq(companiesTable.id, a.empresaId), eq(companiesTable.status, STATUS_ATIVA))).returning({ id: companiesTable.id });
        // Já estava suspensa (à mão, por outro motivo): não é a cobrança que suspendeu — e um pagamento não deve reativar.
        if (r.length) {
          await tx.update(assinaturasTable).set({ suspendeuEmpresa: true, atualizadoEm: agora }).where(eq(assinaturasTable.id, a.id));
          await auditar(tx, a.empresaId, "Cobrança automática", "LICENCA_SUSPENSA_COBRANCA",
            `Acesso suspenso: ${a.ciclo === "anual" ? "anuidade" : "mensalidade"} vencida em ${dataBr(a.vencidaDesde)} sem pagamento após ${carenciaDias()} dias. Os dados estão guardados; o pagamento reativa na hora.`);
          suspensas.push(a.empresaId);
        }
      }
      if (s.voltarAoGratuito) {
        await definirPlano(tx, a.empresaId, "free");
        await tx.update(assinaturasTable).set({ planoAte: null, atualizadoEm: agora }).where(eq(assinaturasTable.id, a.id));
        await auditar(tx, a.empresaId, "Cobrança automática", "ASSINATURA_ENCERRADA", "O período pago terminou: a empresa voltou ao plano Gratuito.");
        gratuito.push(a.empresaId);
      }
    }
    return { suspensas, gratuito };
  });
  if (feito) for (const id of [...feito.suspensas, ...feito.gratuito]) esquecerLicenca(id);
  const r: ResultadoDaVarredura = feito ? { conferidas, ...feito } : { conferidas, suspensas: [], gratuito: [], outraVarredura: true };
  if (r.conferidas.length || r.suspensas.length || r.gratuito.length) logger.info(r, "[cobrança] varredura");
  return r;
}

/**
 * A rede de segurança dos avisos: confere no Asaas as assinaturas que esperam
 * notícia — o primeiro pagamento, a fatura atrasada, o vencimento que passou.
 * Com o webhook mal configurado (ou um aviso perdido), o pagamento ainda é
 * reconhecido em até meia hora.
 */
async function conferirQuemEsperaNoticia(agora: Date): Promise<ResultadoDaVarredura["conferidas"]> {
  const conferidas: ResultadoDaVarredura["conferidas"] = [];
  if (!asaas.asaasConfigurado()) return conferidas;
  const hoje = hojeEmBrasilia(agora);
  const esperando = await db.select({ id: assinaturasTable.id, empresaId: assinaturasTable.empresaId }).from(assinaturasTable).where(and(
    sql`${assinaturasTable.assinaturaGateway} is not null`,
    eq(assinaturasTable.gateway, "asaas"),
    or(
      inArray(assinaturasTable.status, ["pendente", "atrasada"]),
      and(eq(assinaturasTable.status, "ativa"), sql`${assinaturasTable.proximoVencimento}::date < ${hoje}::date`),
    ),
  ));
  for (const { id, empresaId } of esperando) {
    try {
      const efeito = await db.transaction(async (tx) => {
        const [a] = await tx.select().from(assinaturasTable).where(eq(assinaturasTable.id, id)).limit(1).for("update");
        if (!a || a.status === "cancelada" || !a.assinaturaGateway || a.gateway !== "asaas") return null;
        return conferirNoAsaas(tx, a, agora);
      });
      if (efeito && !efeito.startsWith("sem ")) {
        conferidas.push({ empresa: empresaId, efeito });
        esquecerLicenca(empresaId);
      }
    } catch (err) {
      logger.warn({ empresa: empresaId, msg: (err as Error)?.message }, "[cobrança] não consegui conferir a assinatura no Asaas — tento na próxima varredura");
      // O Asaas fora do ar (ou a chave recusada): as outras falhariam igual.
      if (err instanceof asaas.ErroAsaas && (err.status >= 500 || err.status === 401)) break;
    }
  }
  return conferidas;
}

let relogio: NodeJS.Timeout | null = null;
export function startCobrancaScheduler(): void {
  if (relogio) return;
  const rodar = () => {
    if (!soNoDono("cobranca")) return; // só no processo dono (lib/processos.ts)
    varrerCobranca()
      .then(() => bater("cobranca"))
      .catch((err) => { falhou("cobranca", err); logger.warn({ msg: (err as Error)?.message }, "[cobrança] a varredura falhou — tento na próxima"); });
  };
  setTimeout(rodar, 90_000).unref?.();
  relogio = setInterval(rodar, 30 * 60_000);
  relogio.unref?.();
}


// ── O preço novo (melhorias-51) ─────────────────────────────────────────────
// Quem assinava pelo preço de tabela antigo (Standard R$ 199, Pro R$ 499, com os
// avulsos de então) passa ao novo na próxima cobrança: primeiro o Asaas (o PUT
// é idempotente — repetir não faz mal; com updatePendingPayments, a fatura já
// gerada e ainda não paga também muda), depois a linha daqui. Um valor fora da
// tabela antiga (desconto combinado, ajuste à mão) fica como está. Só o que
// ainda vai cobrar: pendente, ativa e atrasada. Uma instância por vez (a trava),
// e cada empresa com a trava da assinatura dela (ninguém troca de plano no meio).
export type PrecoNovoAplicado = { empresa: number; plano: string; ciclo: Ciclo; antes: number; depois: number };
export async function passarAoPrecoNovo(agora = new Date()): Promise<PrecoNovoAplicado[]> {
  if (!asaas.asaasConfigurado()) return [];
  const feitas: PrecoNovoAplicado[] = [];
  await db.transaction(async (tx) => {
    const [trava] = (await tx.execute(sql`select pg_try_advisory_xact_lock(${TRAVA_PRECO_NOVO}) as ok`)).rows as { ok: boolean }[];
    if (!trava?.ok) return;
    const linhas = await tx.select({ id: assinaturasTable.id, empresaId: assinaturasTable.empresaId })
      .from(assinaturasTable)
      .where(and(eq(assinaturasTable.gateway, "asaas"), inArray(assinaturasTable.status, ["pendente", "ativa", "atrasada"]), inArray(assinaturasTable.plano, ["standard", "pro"])));
    for (const l of linhas) {
      await tx.execute(sql`select pg_advisory_xact_lock(${TRAVA_ASSINATURA}, ${l.empresaId})`);
      const [a] = await tx.select().from(assinaturasTable).where(eq(assinaturasTable.id, l.id)).limit(1);
      if (!a || !a.assinaturaGateway || a.gateway !== "asaas" || !["pendente", "ativa", "atrasada"].includes(a.status)) continue;
      const p = precoNovoDaAssinatura({ plano: a.plano, ciclo: a.ciclo, avulsos: a.vendedoresExtras, valor: Number(a.valor) });
      if (!p) continue;
      const ciclo: Ciclo = a.ciclo === "anual" ? "anual" : "mensal";
      const [e] = await tx.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, a.empresaId)).limit(1);
      try {
        await asaas.atualizarAssinatura(a.assinaturaGateway, { valor: p.depois, descricao: descricaoDaAssinatura(a.plano as PlanoPago, e?.nome ?? "", ciclo, a.vendedoresExtras) });
      } catch (err) {
        logger.warn({ msg: (err as Error)?.message, empresa: a.empresaId }, "[cobrança] o Asaas não aceitou o preço novo desta assinatura — tento na próxima varredura");
        continue;
      }
      await tx.update(assinaturasTable).set({ valor: String(p.depois), atualizadoEm: agora }).where(eq(assinaturasTable.id, a.id));
      const por = ciclo === "anual" ? "ano" : "mês";
      const nome = NOME_DO_PLANO[a.plano as PlanoPago] ?? a.plano;
      await auditar(tx, a.empresaId, "Cobrança automática", "ASSINATURA_PRECO_NOVO",
        `Preço novo do plano ${nome}: ${reaisBR(p.antes)} → ${reaisBR(p.depois)} por ${por}, a partir da próxima cobrança.`);
      feitas.push({ empresa: a.empresaId, plano: a.plano, ciclo, antes: p.antes, depois: p.depois });
    }
  });
  for (const f of feitas) {
    const nome = NOME_DO_PLANO[f.plano as PlanoPago] ?? f.plano, por = f.ciclo === "anual" ? "ano" : "mês";
    void notificar({
      empresaId: f.empresa, paraDiretoria: true, tipo: "plano", titulo: "O preço do seu plano baixou",
      mensagem: `O plano ${nome} passou de ${reaisBR(f.antes)} para ${reaisBR(f.depois)} por ${por}. A próxima cobrança já vem com o valor novo — nada muda no que você usa.`,
    }).catch(() => undefined);
  }
  if (feitas.length) logger.info({ assinaturas: feitas.length }, "[cobrança] assinaturas passaram ao preço novo");
  return feitas;
}
const reaisBR = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

// ── A troca de preço no Command Center (melhorias-101) ──────────────────────
// O Master Admin muda o preço de um plano, do vendedor a mais, do anual ou de um
// item do Personalizado: quem assina pelo preço de uma tabela de antes (lib/
// planos-config.ts, tabelasAnteriores) passa ao preço de agora na próxima
// cobrança — para cima ou para baixo, com o aviso para a diretoria. O valor que
// não bate com nenhuma tabela (desconto combinado, ajuste à mão, Enterprise)
// fica como está. O Pacote de IA saiu da venda: no Personalizado, quem pagava
// por ele deixa de pagar. Só o Asaas (as lojas têm o preço delas); só o que
// ainda vai cobrar; uma instância por vez, e cada empresa com a trava dela.
export type TrocaDePreco = { empresa: number; plano: string; ciclo: Ciclo; antes: number; depois: number };
export async function passarAosPrecosDeAgora(agora = new Date()): Promise<TrocaDePreco[]> {
  if (!asaas.asaasConfigurado()) return [];
  await semearHistoricoDePrecos();
  const historico = await tabelasAnteriores();
  if (!historico.length) return [];
  await configDosPlanos();
  const atual = tabelaEmVigor();
  const feitas: TrocaDePreco[] = [];
  await db.transaction(async (tx) => {
    const [trava] = (await tx.execute(sql`select pg_try_advisory_xact_lock(${TRAVA_TROCA_DE_PRECO}) as ok`)).rows as { ok: boolean }[];
    if (!trava?.ok) return;
    const linhas = await tx.select({ id: assinaturasTable.id, empresaId: assinaturasTable.empresaId })
      .from(assinaturasTable)
      .where(and(eq(assinaturasTable.gateway, "asaas"), inArray(assinaturasTable.status, ["pendente", "ativa", "atrasada"])));
    for (const l of linhas) {
      await tx.execute(sql`select pg_advisory_xact_lock(${TRAVA_ASSINATURA}, ${l.empresaId})`);
      const [a] = await tx.select().from(assinaturasTable).where(eq(assinaturasTable.id, l.id)).limit(1);
      if (!a || !a.assinaturaGateway || a.gateway !== "asaas" || !["pendente", "ativa", "atrasada"].includes(a.status) || !ehPlanoPago(a.plano)) continue;
      const ciclo: Ciclo = a.ciclo === "anual" ? "anual" : "mensal";
      const modulos = (lerModulos(a.modulos, false) ?? {}) as Modulos;
      const pacote: Pacote = { plano: a.plano, ciclo, avulsos: a.vendedoresExtras, modulos };
      const valor = Number(a.valor);
      const depois = valorNaTabela(pacote, atual);
      if (!(depois > 0) || Math.abs(valor - depois) < 0.005) continue;
      if (!historico.some((t) => Math.abs(valorNaTabela(pacote, t) - valor) < 0.005)) continue; // preço combinado: fica
      const semIa: Modulos = { ...modulos };
      delete semIa.ia;
      const [e] = await tx.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, a.empresaId)).limit(1);
      try {
        await asaas.atualizarAssinatura(a.assinaturaGateway, { valor: depois, descricao: descricaoDaAssinatura(a.plano, e?.nome ?? "", ciclo, a.vendedoresExtras, semIa) });
      } catch (err) {
        logger.warn({ msg: (err as Error)?.message, empresa: a.empresaId }, "[cobrança] o Asaas não aceitou o preço novo desta assinatura — tento na próxima varredura");
        continue;
      }
      await tx.update(assinaturasTable).set({
        valor: String(depois), atualizadoEm: agora, ...("ia" in modulos ? { modulos: semIa as never } : {}),
      }).where(eq(assinaturasTable.id, a.id));
      const por = ciclo === "anual" ? "ano" : "mês";
      const nome = NOME_DO_PLANO[a.plano] ?? a.plano;
      await auditar(tx, a.empresaId, "Cobrança automática", "ASSINATURA_TROCA_DE_PRECO",
        `Preço do plano ${nome} trocado no Command Center: ${reaisBR(valor)} → ${reaisBR(depois)} por ${por}, a partir da próxima cobrança.${"ia" in modulos ? " O Pacote de IA saiu (a IA agora é pela conta de IA da empresa)." : ""}`);
      feitas.push({ empresa: a.empresaId, plano: a.plano, ciclo, antes: valor, depois });
    }
  });
  for (const f of feitas) {
    const nome = NOME_DO_PLANO[f.plano as PlanoPago] ?? f.plano, por = f.ciclo === "anual" ? "ano" : "mês";
    void notificar({
      empresaId: f.empresa, paraDiretoria: true, tipo: "plano", titulo: f.depois < f.antes ? "O preço do seu plano baixou" : "O preço do seu plano mudou",
      mensagem: `O plano ${nome} passou de ${reaisBR(f.antes)} para ${reaisBR(f.depois)} por ${por}. A mudança vale a partir da próxima cobrança.`,
    }).catch(() => undefined);
  }
  if (feitas.length) logger.info({ assinaturas: feitas.length }, "[cobrança] assinaturas passaram ao preço de agora");
  return feitas;
}
