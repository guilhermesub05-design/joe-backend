// ─────────────────────────────────────────────────────────────────────────────
// A assinatura pela App Store: o banco e a App Store Server API (as regras em
// lib/loja-apple-regras.ts)
//
// O app do iPhone compra pela Apple (StoreKit 2) e manda o id da transação;
// aqui o JOE pergunta à Apple, confere a assinatura do que ela devolve (a cadeia
// até a raiz da Apple), confere que a compra é DESTA empresa (o appAccountToken)
// e dá o plano. Os avisos da Apple (Notifications V2) e a varredura de 30 em
// 30 min chegam ao mesmo lugar: conferir o status da assinatura e aplicar.
//
// A chave .p8 mora nos ajustes da plataforma e nunca volta para a tela. A Apple
// não deixa o servidor cancelar nem estornar: isso é sempre da pessoa (Ajustes
// do iPhone › Assinaturas; reportaproblem.apple.com).
// ─────────────────────────────────────────────────────────────────────────────
import { and, eq, gt, inArray, lt, ne, or, sql } from "drizzle-orm";
import { db, assinaturasTable, cobrancaEventosTable, type Assinatura } from "@workspace/db";
import { logger } from "./logger";
import { lerAjuste, gravarAjuste, apagarAjuste } from "./ajustes-plataforma";
import { esquecerLicenca } from "./licenca";
import { esquecerSobMedida } from "./licenca-sob-medida";
import { TRAVA_ASSINATURA, aoVarrerCobranca, auditar, definirPlano, type ResultadoDaVarredura } from "./cobranca-banco";
import { NOME_DO_PLANO, dataBr, hojeEmBrasilia } from "./cobranca-regras";
import { chaveConfere, novaChaveDoAviso, tabelaDaLoja } from "./loja-regras";
import {
  BUNDLE_PADRAO, TAXA_APPLE_PADRAO, URL_APPLE_PRODUCAO, URL_APPLE_SANDBOX, conferirJwsDaApple, estadoDaAssinaturaApple, itemDoStatus,
  jwtDaApple, lerAvisoDaApple, mensagemDoErroDaApple, mesmoToken, novoSegredo, produtoApple, tokenDaEmpresa, type EstadoApple,
} from "./loja-apple-regras";

type Transacao = Parameters<Parameters<typeof db.transaction>[0]>[0];
export class ErroDaApple extends Error {
  status: number;
  constructor(status: number, mensagem: string) { super(mensagem); this.status = status; }
}

// ── A configuração (Command Center › Ajustes & Chaves › Lojas de aplicativo) ─
const AJUSTE = "loja_apple";
const AJUSTE_CHAVE = "loja_apple_chave";
const AJUSTE_AVISO = "loja_apple_ultimo_aviso";
export type ConfigApple = { bundleId: string; issuerId: string | null; keyId: string | null; taxa: number; avisoChave: string | null; segredo: string | null };
export async function configApple(): Promise<ConfigApple> {
  const c = (await lerAjuste<Partial<ConfigApple>>(AJUSTE)) ?? {};
  return {
    bundleId: typeof c.bundleId === "string" && c.bundleId ? c.bundleId : BUNDLE_PADRAO,
    issuerId: typeof c.issuerId === "string" ? c.issuerId : null,
    keyId: typeof c.keyId === "string" ? c.keyId : null,
    taxa: typeof c.taxa === "number" ? c.taxa : TAXA_APPLE_PADRAO,
    avisoChave: typeof c.avisoChave === "string" ? c.avisoChave : null,
    segredo: typeof c.segredo === "string" ? c.segredo : null,
  };
}
export async function gravarConfigApple(mudar: Partial<ConfigApple>, porQuem: string): Promise<ConfigApple> {
  const nova = { ...(await configApple()), ...mudar };
  await gravarAjuste(AJUSTE, nova, porQuem);
  return nova;
}
/** A chave do endereço do aviso e o segredo do appAccountToken: sorteados na primeira vez. */
async function garantirSorteados(porQuem: string): Promise<ConfigApple> {
  const c = await configApple();
  if (c.avisoChave && c.segredo) return c;
  return gravarConfigApple({ avisoChave: c.avisoChave ?? novaChaveDoAviso(), segredo: c.segredo ?? novoSegredo() }, porQuem);
}
export async function chaveDoAvisoApple(porQuem: string): Promise<string> { return (await garantirSorteados(porQuem)).avisoChave!; }
/** O UUID que o app manda na compra (só para quem pode comprar). */
export async function tokenDaCompra(empresaId: number): Promise<string> {
  const c = await garantirSorteados("JOE");
  return tokenDaEmpresa(empresaId, c.segredo!);
}

async function chaveGuardada(): Promise<string | null> {
  const c = await lerAjuste<{ chave?: string }>(AJUSTE_CHAVE);
  return typeof c?.chave === "string" ? c.chave : null;
}
/** A chave .p8 está guardada? (Só o sim ou o não vai para a tela.) */
export async function temChaveApple(): Promise<boolean> { return !!(await chaveGuardada()); }
export async function appleConfigurada(): Promise<boolean> {
  const c = await configApple();
  return !!(c.issuerId && c.keyId && (await chaveGuardada()));
}
export async function guardarChaveApple(chave: string, porQuem: string): Promise<void> {
  await gravarAjuste(AJUSTE_CHAVE, { chave }, porQuem);
}
export async function apagarChaveApple(): Promise<boolean> { return apagarAjuste(AJUSTE_CHAVE); }
export async function ultimoAvisoApple(): Promise<{ em: string; tipo: string; ambiente: string | null } | null> {
  return (await lerAjuste<{ em: string; tipo: string; ambiente: string | null }>(AJUSTE_AVISO)) ?? null;
}
const raizDeTeste = () => process.env.APPLE_RAIZ_SHA256_TESTE || undefined;

// ── A App Store Server API ──────────────────────────────────────────────────
async function chamar<T = Record<string, any>>(metodo: "GET" | "POST", caminho: string, o: { sandbox?: boolean } = {}): Promise<T> {
  const cfg = await configApple();
  const chave = await chaveGuardada();
  if (!cfg.issuerId || !cfg.keyId || !chave) throw new ErroDaApple(503, "A compra pela App Store ainda não está ligada no Command Center (faltam o Issuer ID, o Key ID ou a chave .p8).");
  // APPLE_API_URL (os testes): a produção nela e a sandbox em <ela>/sandbox.
  const teste = process.env.APPLE_API_URL?.replace(/\/+$/, "");
  const base = teste ? (o.sandbox ? `${teste}/sandbox` : teste) : (o.sandbox ? URL_APPLE_SANDBOX : URL_APPLE_PRODUCAO);
  let r: Response;
  try {
    r = await fetch(`${base}${caminho}`, {
      method: metodo,
      headers: { authorization: `Bearer ${jwtDaApple({ issuerId: cfg.issuerId, keyId: cfg.keyId, bundleId: cfg.bundleId, chave }, new Date())}` },
      signal: AbortSignal.timeout(20_000),
    });
  } catch { throw new ErroDaApple(502, mensagemDoErroDaApple(502, null)); }
  const texto = await r.text();
  let j: unknown = null; try { j = texto ? JSON.parse(texto) : {}; } catch { /* não é JSON */ }
  if (!r.ok) {
    const codigo = Number((j as { errorCode?: unknown } | null)?.errorCode) || null;
    throw new ErroDaApple(r.status, mensagemDoErroDaApple(r.status, codigo));
  }
  return (j ?? {}) as T;
}
/** Produção primeiro; não achou, a sandbox (as compras de teste e da revisão da Apple). */
async function chamarNasDuas<T = Record<string, any>>(caminho: string): Promise<{ r: T; sandbox: boolean }> {
  try { return { r: await chamar<T>("GET", caminho), sandbox: false }; }
  catch (err) {
    if (err instanceof ErroDaApple && err.status === 404) return { r: await chamar<T>("GET", caminho, { sandbox: true }), sandbox: true };
    throw err;
  }
}
function conferido(jws: string | null): Record<string, any> | null {
  if (!jws) return null;
  const c = conferirJwsDaApple(jws, { raizSha256: raizDeTeste() });
  if (!c.ok) throw new ErroDaApple(502, `A resposta da Apple não passou na conferência da assinatura (${c.erro}).`);
  return c.carga;
}

/** O estado de agora de uma assinatura: pela transação (qualquer uma dela) ou pelo original. */
export async function assinaturaNaApple(transacaoOuOriginal: string, agora = new Date()): Promise<EstadoApple> {
  const { r: info } = await chamarNasDuas<{ signedTransactionInfo?: string }>(`/inApps/v1/transactions/${encodeURIComponent(transacaoOuOriginal)}`);
  const tx = conferido(info.signedTransactionInfo ?? null);
  if (!tx) throw new ErroDaApple(400, "A Apple não reconheceu essa compra.");
  const original = typeof tx.originalTransactionId === "string" ? tx.originalTransactionId : transacaoOuOriginal;
  const { r: st } = await chamarNasDuas(`/inApps/v1/subscriptions/${encodeURIComponent(original)}`);
  const item = itemDoStatus(st, original);
  if (!item) throw new ErroDaApple(400, "A Apple não tem uma assinatura para essa compra.");
  const atual = conferido(item.transacaoJws) ?? tx;
  const renovacao = conferido(item.renovacaoJws);
  return estadoDaAssinaturaApple(item.status, atual, renovacao, agora);
}

// ── Aplicar o estado da Apple na assinatura da empresa ──────────────────────
function esquecer(empresaId: number): void { esquecerLicenca(empresaId); esquecerSobMedida(empresaId); }
const viva = (a: Assinatura | null | undefined) => !!a && !!a.assinaturaGateway && ["pendente", "ativa", "atrasada"].includes(a.status);

async function aplicar(tx: Transacao, o: { empresaId: number; atual: Assinatura | null; e: EstadoApple; agora: Date; operador: string; contratadoPor?: number; taxa: number }): Promise<{ linha: Assinatura; texto: string }> {
  const { e, atual, agora } = o;
  const produto = e.produto!;
  const planoNome = NOME_DO_PLANO[produto.plano];
  const valor = e.valor ?? tabelaDaLoja(o.taxa).find((l) => l.produto === produto.id)!.preco_loja;
  const mesma = atual?.gateway === "app_store" && atual.assinaturaGateway === e.original;
  const antes = mesma ? atual!.status : null;
  const pagou = e.status === "ativa" && (antes !== "ativa" || (atual?.proximoVencimento ?? "") < (e.proximoVencimento ?? ""));
  const valores = {
    empresaId: o.empresaId, gateway: "app_store", clienteGateway: e.transacao, assinaturaGateway: e.original,
    plano: produto.plano, ciclo: produto.ciclo, vendedoresExtras: 0, valor: String(valor), status: e.status,
    proximoVencimento: e.proximoVencimento, linkPagamento: null, vencidaDesde: null, planoAte: e.planoAte, suspendeuEmpresa: false, teste: e.teste,
    ...(pagou ? { ultimoPagamentoEm: agora } : {}), ...(o.contratadoPor ? { contratadoPor: o.contratadoPor } : {}), atualizadoEm: agora,
  };
  const [linha] = atual
    ? await tx.update(assinaturasTable).set(valores).where(eq(assinaturasTable.id, atual.id)).returning()
    : await tx.insert(assinaturasTable).values(valores).returning();
  const vale = e.status === "ativa" || (e.status === "cancelada" && !!e.planoAte);
  const valiaAntes = mesma && (antes === "ativa" || (antes === "cancelada" && !!atual!.planoAte));
  let texto: string;
  if (vale && (!valiaAntes || atual!.plano !== produto.plano)) {
    await definirPlano(tx, o.empresaId, produto.plano);
    texto = `pago: plano ${planoNome}`;
    await auditar(tx, o.empresaId, o.operador, "ASSINATURA_PAGA", `Assinatura do plano ${planoNome} (${produto.ciclo}) pela App Store${e.teste ? " — compra de teste (sandbox)" : ""}: em dia até ${dataBr(e.proximoVencimento)}.`);
  } else if (!vale && valiaAntes) {
    await definirPlano(tx, o.empresaId, "free");
    texto = e.texto === "encerrada" ? "encerrada" : `encerrada (${e.texto})`;
    await auditar(tx, o.empresaId, o.operador, "ASSINATURA_CANCELADA", `A assinatura do plano ${planoNome} pela App Store está ${e.texto}: a empresa volta ao plano Gratuito.`);
  } else if (pagou && valiaAntes) {
    texto = "renovada";
    await auditar(tx, o.empresaId, o.operador, "ASSINATURA_PAGA", `Assinatura do plano ${planoNome} renovada pela App Store: em dia até ${dataBr(e.proximoVencimento)}.`);
  } else if (e.status === "cancelada" && e.planoAte && antes === "ativa") {
    texto = "cancelada (vale até o fim do período)";
    await auditar(tx, o.empresaId, o.operador, "ASSINATURA_CANCELADA", `Assinatura cancelada na App Store. O plano ${planoNome} vale até ${dataBr(e.planoAte)}; depois, o Gratuito.`);
  } else {
    texto = `sem mudança (${e.texto})`;
  }
  return { linha: linha!, texto };
}

// ── A compra feita no app ───────────────────────────────────────────────────
export async function registrarCompraApple(o: { empresaId: number; userId: number; operador: string; transactionId: string; agora?: Date }): Promise<{ assinatura: Assinatura; novo: boolean; texto: string }> {
  const agora = o.agora ?? new Date();
  const cfg = await garantirSorteados(o.operador);
  const e = await assinaturaNaApple(o.transactionId, agora);
  if (e.bundleId && e.bundleId !== cfg.bundleId) throw new ErroDaApple(400, "Essa compra é de outro app.");
  if (!e.produto || !e.original) throw new ErroDaApple(400, "Essa compra não é de uma assinatura do JOE.");
  if (!mesmoToken(e.appAccountToken, tokenDaEmpresa(o.empresaId, cfg.segredo!))) throw new ErroDaApple(409, "Essa compra foi feita para outra empresa (ou fora do app do JOE).");
  const r = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${TRAVA_ASSINATURA}, ${o.empresaId})`);
    const [deOutra] = await tx.select({ empresaId: assinaturasTable.empresaId }).from(assinaturasTable)
      .where(and(eq(assinaturasTable.gateway, "app_store"), eq(assinaturasTable.assinaturaGateway, e.original!), ne(assinaturasTable.empresaId, o.empresaId))).limit(1);
    if (deOutra) return { conflito: "outra" as const };
    const [atual] = await tx.select().from(assinaturasTable).where(eq(assinaturasTable.empresaId, o.empresaId)).limit(1).for("update");
    if (viva(atual) && atual!.gateway !== "app_store") return { conflito: atual!.gateway === "google_play" ? "google" as const : "site" as const };
    const novo = !atual || atual.gateway !== "app_store" || atual.assinaturaGateway !== e.original;
    const feito = await aplicar(tx, { empresaId: o.empresaId, atual: atual ?? null, e, agora, operador: o.operador, contratadoPor: o.userId, taxa: cfg.taxa });
    return { conflito: null, novo, ...feito };
  });
  if (r.conflito === "outra") throw new ErroDaApple(409, "Essa compra já está ligada a outra empresa.");
  if (r.conflito) {
    // A Apple não deixa o servidor estornar: a pessoa pede o reembolso a ela.
    logger.warn({ empresa: o.empresaId, conflito: r.conflito }, "[loja apple] compra na App Store por cima de outra assinatura viva");
    await auditar(db, o.empresaId, "App Store", "ASSINATURA_ALTERADA", `Compra na App Store recusada: a empresa já tem uma assinatura viva ${r.conflito === "google" ? "pelo Google Play" : "pelo site"}. Peça o reembolso à Apple em reportaproblem.apple.com.`);
    throw new ErroDaApple(409, `A empresa já tem uma assinatura ativa ${r.conflito === "google" ? "pelo Google Play" : "pelo site"}: esta compra não foi usada. Peça o reembolso à Apple em reportaproblem.apple.com (ou cancele nos Ajustes do iPhone › Assinaturas).`);
  }
  esquecer(o.empresaId);
  return { assinatura: r.linha, novo: r.novo, texto: r.texto };
}

// ── Conferir um original na Apple e aplicar (o aviso, a varredura) ──────────
async function conferirOriginal(original: string, agora: Date, operador: string): Promise<{ empresaId: number | null; texto: string }> {
  const [a] = await db.select().from(assinaturasTable).where(and(eq(assinaturasTable.gateway, "app_store"), eq(assinaturasTable.assinaturaGateway, original))).limit(1);
  if (!a) return { empresaId: null, texto: "compra ainda não ligada a uma empresa (o app liga quando abrir)" };
  const e = await assinaturaNaApple(original, agora);
  if (!e.produto) return { empresaId: a.empresaId, texto: "ignorado: não é uma assinatura do JOE" };
  const { taxa } = await configApple();
  const r = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${TRAVA_ASSINATURA}, ${a.empresaId})`);
    const [atual] = await tx.select().from(assinaturasTable).where(eq(assinaturasTable.id, a.id)).limit(1).for("update");
    if (!atual || atual.gateway !== "app_store" || atual.assinaturaGateway !== original) return { texto: "ignorado: a empresa já tem outra assinatura" };
    return aplicar(tx, { empresaId: atual.empresaId, atual, e, agora, operador, taxa });
  });
  esquecer(a.empresaId);
  return { empresaId: a.empresaId, texto: r.texto };
}

// ── O aviso da Apple (App Store Server Notifications V2) ────────────────────
export async function receberAvisoDaApple(chave: string, corpo: unknown, agora = new Date()): Promise<{ status: number; efeito: string }> {
  const cfg = await configApple();
  if (!chaveConfere(chave, cfg.avisoChave)) return { status: 403, efeito: "endereço do aviso inválido" };
  const conferencia = conferirJwsDaApple((corpo as { signedPayload?: unknown } | null)?.signedPayload, { raizSha256: raizDeTeste(), agora });
  if (!conferencia.ok) return { status: 401, efeito: `aviso recusado: ${conferencia.erro}` };
  const aviso = lerAvisoDaApple(conferencia.carga);
  if (!aviso) return { status: 200, efeito: "ignorado: aviso sem conteúdo" };
  await gravarAjuste(AJUSTE_AVISO, { em: agora.toISOString(), tipo: aviso.tipo, ambiente: aviso.ambiente }, "App Store").catch(() => {});
  if (aviso.bundleId && aviso.bundleId !== cfg.bundleId) return { status: 200, efeito: `ignorado: outro app (${aviso.bundleId.slice(0, 80)})` };
  if (aviso.tipo === "TEST") return { status: 200, efeito: "teste recebido" };
  let original: string | null = null;
  try {
    const tx = conferido(aviso.transacaoJws);
    original = typeof tx?.originalTransactionId === "string" ? tx.originalTransactionId : null;
  } catch (err) { return { status: 401, efeito: (err as Error).message }; }
  if (!original) return { status: 200, efeito: "ignorado: aviso sem a transação" };
  const eventoId = `apple:${aviso.id}`;
  try {
    await db.insert(cobrancaEventosTable).values({ eventoId, tipo: `APPLE_${aviso.tipo}`, assinaturaGateway: original, payload: { tipo: aviso.tipo, subtipo: aviso.subtipo, ambiente: aviso.ambiente } }).onConflictDoNothing();
    const [ev] = await db.select().from(cobrancaEventosTable).where(eq(cobrancaEventosTable.eventoId, eventoId)).limit(1);
    if (ev?.processado) return { status: 200, efeito: "repetido: já processado" };
    const r = await conferirOriginal(original, agora, "App Store");
    await db.update(cobrancaEventosTable).set({ processado: true, efeito: `${aviso.tipo.toLowerCase()} → ${r.texto}`.slice(0, 300), empresaId: r.empresaId, erro: null }).where(eq(cobrancaEventosTable.eventoId, eventoId));
    return { status: 200, efeito: r.texto };
  } catch (err) {
    const msg = (err as Error)?.message ?? String(err);
    logger.error({ eventoId, msg }, "[loja apple] aviso da App Store não processado — a Apple tenta de novo");
    await db.update(cobrancaEventosTable).set({ erro: msg.slice(0, 500) }).where(eq(cobrancaEventosTable.eventoId, eventoId)).catch(() => {});
    return { status: 500, efeito: "falhou" };
  }
}

/** Pede à Apple um aviso de teste (chega no endereço do aviso, se ele estiver na App Store Connect). */
export async function pedirAvisoDeTeste(): Promise<string | null> {
  const r = await chamar<{ testNotificationToken?: string }>("POST", "/inApps/v1/notifications/test");
  return r.testNotificationToken ?? null;
}

/** A assinatura da App Store ainda vai cobrar (renovação ligada)? Antes de apagar uma empresa. */
export async function appleAindaRenova(original: string): Promise<boolean> {
  const e = await assinaturaNaApple(original);
  return e.status === "ativa" && e.renovaSozinha;
}

// ── A varredura: as que esperam notícia da Apple ────────────────────────────
async function varrerApple(agora: Date): Promise<ResultadoDaVarredura["conferidas"]> {
  const conferidas: ResultadoDaVarredura["conferidas"] = [];
  if (!(await appleConfigurada())) return conferidas;
  const hoje = hojeEmBrasilia(agora);
  const linhas = await db.select({ original: assinaturasTable.assinaturaGateway, empresaId: assinaturasTable.empresaId }).from(assinaturasTable).where(and(
    eq(assinaturasTable.gateway, "app_store"),
    sql`${assinaturasTable.assinaturaGateway} is not null`,
    or(
      and(eq(assinaturasTable.status, "ativa"), lt(assinaturasTable.proximoVencimento, hoje)),
      and(inArray(assinaturasTable.status, ["ativa", "cancelada"]), gt(assinaturasTable.atualizadoEm, new Date(agora.getTime() - 4 * 86_400_000))),
    ),
  ));
  for (const l of linhas) {
    try {
      const r = await conferirOriginal(l.original!, agora, "Cobrança automática");
      if (!r.texto.startsWith("sem ") && !r.texto.startsWith("ignorado")) conferidas.push({ empresa: l.empresaId, efeito: `App Store: ${r.texto}` });
    } catch (err) {
      logger.warn({ empresa: l.empresaId, msg: (err as Error)?.message }, "[loja apple] não consegui conferir a assinatura na Apple — tento na próxima varredura");
      if (err instanceof ErroDaApple && (err.status >= 500 || err.status === 401)) break;
    }
  }
  return conferidas;
}
aoVarrerCobranca(varrerApple);

export { produtoApple };
