// ─────────────────────────────────────────────────────────────────────────────
// A assinatura pelo Google Play: o banco e a API do Google (as regras em
// lib/loja-regras.ts)
//
// O app da loja compra pelo Google e manda o token da compra; aqui o JOE
// confere NA FONTE (purchases.subscriptionsv2), liga a compra à empresa, dá o
// plano e reconhece a compra (sem reconhecer em 3 dias, o Google devolve o
// dinheiro). Os avisos do Google (Pub/Sub) e a varredura de 30 em 30 min
// chegam ao mesmo lugar: conferir o token e aplicar o estado.
//
// A conta de serviço (o arquivo .json do Google Cloud) mora nos ajustes da
// plataforma e nunca volta para a tela — só o e-mail dela.
// ─────────────────────────────────────────────────────────────────────────────
import { readFile } from "node:fs/promises";
import { and, eq, gt, inArray, lt, ne, or, sql } from "drizzle-orm";
import { db, assinaturasTable, cobrancaEventosTable, type Assinatura } from "@workspace/db";
import { logger } from "./logger";
import { lerAjuste, gravarAjuste, apagarAjuste } from "./ajustes-plataforma";
import { esquecerLicenca } from "./licenca";
import { esquecerSobMedida } from "./licenca-sob-medida";
import { TRAVA_ASSINATURA, aoVarrerCobranca, auditar, definirPlano, type ResultadoDaVarredura } from "./cobranca-banco";
import { NOME_DO_PLANO, dataBr, hojeEmBrasilia } from "./cobranca-regras";
import {
  PACOTE_PADRAO, PRODUTOS_GOOGLE, TAXA_DA_LOJA_PADRAO, assetLinks, chaveConfere, estadoDaAssinaturaGoogle, jwtDaContaDeServico,
  lerAvisoDoGoogle, lerProdutosDaLoja, mensagemDoErroDoGoogle, novaChaveDoAviso, produtoGoogle, tabelaDaLoja,
  type ContaDeServico, type EstadoGoogle,
} from "./loja-regras";

type Transacao = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class ErroDaLoja extends Error {
  status: number;
  constructor(status: number, mensagem: string) { super(mensagem); this.status = status; }
}

// ── A configuração (Command Center › Ajustes & Chaves › Lojas de aplicativo) ─
const AJUSTE = "loja_google";
const AJUSTE_CONTA = "loja_google_conta";
const AJUSTE_AVISO = "loja_google_ultimo_aviso";

export type ConfigGoogle = { pacote: string; taxa: number; avisoChave: string | null; digitais: string[] };
export async function configGoogle(): Promise<ConfigGoogle> {
  const c = (await lerAjuste<Partial<ConfigGoogle>>(AJUSTE)) ?? {};
  return {
    pacote: typeof c.pacote === "string" && c.pacote ? c.pacote : PACOTE_PADRAO,
    taxa: typeof c.taxa === "number" ? c.taxa : TAXA_DA_LOJA_PADRAO,
    avisoChave: typeof c.avisoChave === "string" ? c.avisoChave : null,
    digitais: Array.isArray(c.digitais) ? c.digitais.filter((d): d is string => typeof d === "string") : [],
  };
}
export async function gravarConfigGoogle(mudar: Partial<ConfigGoogle>, porQuem: string): Promise<ConfigGoogle> {
  const nova = { ...(await configGoogle()), ...mudar };
  await gravarAjuste(AJUSTE, nova, porQuem);
  return nova;
}
/** A chave do endereço do aviso: sorteada na primeira vez que o Command Center abre. */
export async function chaveDoAviso(porQuem: string): Promise<string> {
  const c = await configGoogle();
  if (c.avisoChave) return c.avisoChave;
  return (await gravarConfigGoogle({ avisoChave: novaChaveDoAviso() }, porQuem)).avisoChave!;
}

async function contaGuardada(): Promise<ContaDeServico | null> {
  const c = await lerAjuste<Partial<ContaDeServico>>(AJUSTE_CONTA);
  return c && typeof c.email === "string" && typeof c.chave === "string"
    ? { email: c.email, chave: c.chave, projeto: typeof c.projeto === "string" ? c.projeto : null, tokenUri: typeof c.tokenUri === "string" ? c.tokenUri : "https://oauth2.googleapis.com/token" }
    : null;
}
/** Só o que a tela pode ver da conta: o e-mail e o projeto. */
export async function contaParaATela(): Promise<{ email: string; projeto: string | null } | null> {
  const c = await contaGuardada();
  return c ? { email: c.email, projeto: c.projeto } : null;
}
export async function googleConfigurado(): Promise<boolean> { return !!(await contaGuardada()); }

/** Confere a conta no Google (pede um token) antes de guardar. */
export async function guardarConta(conta: ContaDeServico, porQuem: string): Promise<void> {
  esquecerToken();
  await tokenDeAcesso(conta);
  await gravarAjuste(AJUSTE_CONTA, conta, porQuem);
}
export async function apagarConta(): Promise<boolean> { esquecerToken(); return apagarAjuste(AJUSTE_CONTA); }

export async function ultimoAviso(): Promise<{ em: string; tipo: string } | null> {
  return (await lerAjuste<{ em: string; tipo: string }>(AJUSTE_AVISO)) ?? null;
}

// ── A API do Google ─────────────────────────────────────────────────────────
const baseDaApi = () => (process.env.GOOGLE_PLAY_API_URL?.replace(/\/+$/, "") || "https://androidpublisher.googleapis.com");
let tokenEmUso: { email: string; token: string; ate: number } | null = null;
function esquecerToken(): void { tokenEmUso = null; }

async function tokenDeAcesso(conta: ContaDeServico): Promise<string> {
  if (tokenEmUso && tokenEmUso.email === conta.email && tokenEmUso.ate > Date.now() + 60_000) return tokenEmUso.token;
  const url = process.env.GOOGLE_OAUTH_URL || conta.tokenUri;
  const corpo = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwtDaContaDeServico(conta, new Date(), conta.tokenUri) });
  let r: Response;
  try {
    r = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: corpo, signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new ErroDaLoja(502, "O Google não respondeu ao pedido de acesso. Tente de novo em alguns minutos.");
  }
  const j = await r.json().catch(() => null) as { access_token?: string; expires_in?: number; error_description?: string } | null;
  if (!r.ok || !j?.access_token) {
    throw new ErroDaLoja(r.status >= 500 ? 502 : 400, "O Google recusou a conta de serviço: confira se o arquivo .json é o da chave atual (uma chave apagada no Google Cloud para de valer).");
  }
  tokenEmUso = { email: conta.email, token: j.access_token, ate: Date.now() + Math.max(60, Number(j.expires_in ?? 3600)) * 1000 };
  return j.access_token;
}

async function chamar<T = Record<string, any>>(metodo: "GET" | "POST", caminho: string, corpo?: unknown): Promise<T> {
  const conta = await contaGuardada();
  if (!conta) throw new ErroDaLoja(503, "A compra pelo Google Play ainda não está ligada no Command Center (falta a conta de serviço).");
  const { pacote } = await configGoogle();
  const token = await tokenDeAcesso(conta);
  const url = `${baseDaApi()}/androidpublisher/v3/applications/${encodeURIComponent(pacote)}${caminho}`;
  let r: Response;
  try {
    r = await fetch(url, {
      method: metodo,
      headers: { authorization: `Bearer ${token}`, ...(corpo !== undefined ? { "content-type": "application/json" } : {}) },
      body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ErroDaLoja(502, mensagemDoErroDoGoogle(502, ""));
  }
  const texto = await r.text();
  let j: unknown = null;
  try { j = texto ? JSON.parse(texto) : {}; } catch { /* não é JSON */ }
  if (!r.ok) {
    if (r.status === 401) esquecerToken();
    const motivo = String((j as { error?: { message?: unknown } } | null)?.error?.message ?? "").slice(0, 200);
    throw new ErroDaLoja(r.status, mensagemDoErroDoGoogle(r.status, motivo));
  }
  return (j ?? {}) as T;
}

const caminhoDoToken = (token: string) => `/purchases/subscriptionsv2/tokens/${encodeURIComponent(token)}`;
export async function assinaturaNoGoogle(token: string, agora = new Date()): Promise<EstadoGoogle> {
  return estadoDaAssinaturaGoogle(await chamar("GET", caminhoDoToken(token)), agora);
}
async function reconhecer(produtoId: string, token: string): Promise<void> {
  await chamar("POST", `/purchases/subscriptions/${encodeURIComponent(produtoId)}/tokens/${encodeURIComponent(token)}:acknowledge`, {});
}
/** Encerra a assinatura agora, devolvendo o dinheiro (o tempo que falta, ou tudo). */
export async function revogar(token: string, reembolso: "prorata" | "total"): Promise<void> {
  await chamar("POST", `${caminhoDoToken(token)}:revoke`, { revocationContext: reembolso === "total" ? { fullRefund: {} } : { proratedRefund: {} } });
}
/** Os quatro produtos no Play Console: existem, estão ativos, e o preço no Brasil. */
export async function produtosNoGoogle() {
  return lerProdutosDaLoja(await chamar("GET", "/subscriptions"));
}

// ── Aplicar o estado do Google na assinatura da empresa ─────────────────────
function esquecer(empresaId: number): void { esquecerLicenca(empresaId); esquecerSobMedida(empresaId); }
const vivaNoAsaas = (a: Assinatura | null | undefined) => !!a && a.gateway === "asaas" && !!a.assinaturaGateway && ["pendente", "ativa", "atrasada"].includes(a.status);
/** A assinatura do Google que ainda vale (ou espera o pagamento) — a que uma compra nova substitui. */
const vivaNaLoja = (a: Assinatura | null | undefined, agora: Date) => !!a && a.gateway === "google_play" && !!a.assinaturaGateway
  && (a.status === "ativa" || a.status === "pendente" || (a.status === "cancelada" && !!a.planoAte && a.planoAte.getTime() > agora.getTime()));

async function aplicar(tx: Transacao, o: {
  empresaId: number; atual: Assinatura | null; token: string; e: EstadoGoogle; agora: Date; operador: string; contratadoPor?: number;
  /** A taxa da loja (lida antes da transação: dentro dela, só o banco da transação). */
  taxa: number;
}): Promise<{ linha: Assinatura; texto: string }> {
  const { e, atual, agora } = o;
  const produto = e.produto!;
  const planoNome = NOME_DO_PLANO[produto.plano];
  const valor = e.valor ?? tabelaDaLoja(o.taxa).find((l) => l.produto === produto.id)!.preco_loja;
  const mesmaCompra = atual?.gateway === "google_play" && atual.assinaturaGateway === o.token;
  const antes = mesmaCompra ? atual!.status : null;
  // Renovou (o vencimento andou) ou passou a valer agora: um pagamento.
  const pagou = e.status === "ativa" && (antes !== "ativa" || (atual?.proximoVencimento ?? "") < (e.proximoVencimento ?? ""));
  const valores = {
    empresaId: o.empresaId, gateway: "google_play", clienteGateway: e.pedido, assinaturaGateway: o.token,
    plano: produto.plano, ciclo: produto.ciclo, vendedoresExtras: 0, valor: String(valor), status: e.status,
    proximoVencimento: e.proximoVencimento, linkPagamento: null, vencidaDesde: null, planoAte: e.planoAte, suspendeuEmpresa: false, teste: e.teste,
    ...(pagou ? { ultimoPagamentoEm: agora } : {}),
    ...(o.contratadoPor ? { contratadoPor: o.contratadoPor } : {}),
    atualizadoEm: agora,
  };
  const [linha] = atual
    ? await tx.update(assinaturasTable).set(valores).where(eq(assinaturasTable.id, atual.id)).returning()
    : await tx.insert(assinaturasTable).values(valores).returning();

  // O plano da empresa: vale enquanto a assinatura vale (ativa, ou cancelada e paga até o fim do período).
  const vale = e.status === "ativa" || (e.status === "cancelada" && !!e.planoAte);
  const valiaAntes = mesmaCompra && (antes === "ativa" || (antes === "cancelada" && !!atual!.planoAte));
  let texto: string;
  if (vale && (!valiaAntes || atual!.plano !== produto.plano)) {
    await definirPlano(tx, o.empresaId, produto.plano);
    texto = `pago: plano ${planoNome}`;
    await auditar(tx, o.empresaId, o.operador, "ASSINATURA_PAGA", `Assinatura do plano ${planoNome} (${produto.ciclo}) pelo Google Play${e.teste ? " — compra de teste" : ""}: em dia até ${dataBr(e.proximoVencimento)}.`);
  } else if (!vale && valiaAntes) {
    await definirPlano(tx, o.empresaId, "free");
    texto = `encerrada (${e.texto})`;
    await auditar(tx, o.empresaId, o.operador, "ASSINATURA_CANCELADA", `A assinatura do plano ${planoNome} pelo Google Play está ${e.texto}: a empresa volta ao plano Gratuito.`);
  } else if (pagou && valiaAntes) {
    texto = "renovada";
    await auditar(tx, o.empresaId, o.operador, "ASSINATURA_PAGA", `Assinatura do plano ${planoNome} renovada pelo Google Play: em dia até ${dataBr(e.proximoVencimento)}.`);
  } else if (e.status === "cancelada" && e.planoAte && antes === "ativa") {
    texto = "cancelada (vale até o fim do período)";
    await auditar(tx, o.empresaId, o.operador, "ASSINATURA_CANCELADA", `Assinatura cancelada no Google Play. O plano ${planoNome} vale até ${dataBr(e.planoAte)}; depois, o Gratuito.`);
  } else {
    texto = `sem mudança (${e.texto})`;
  }
  return { linha: linha!, texto };
}

// ── A compra feita no app ───────────────────────────────────────────────────
export async function registrarCompra(o: { empresaId: number; userId: number; operador: string; produtoId: string; token: string; agora?: Date }): Promise<{
  assinatura: Assinatura; novo: boolean; texto: string; aviso: string | null;
}> {
  const agora = o.agora ?? new Date();
  if (!produtoGoogle(o.produtoId)) throw new ErroDaLoja(400, "Esse produto não é uma assinatura do JOE.");
  const e = await assinaturaNoGoogle(o.token, agora);
  if (!e.produto) throw new ErroDaLoja(400, "Essa compra não é de uma assinatura do JOE.");
  if (e.estado === "SUBSCRIPTION_STATE_UNSPECIFIED") throw new ErroDaLoja(400, "O Google não reconheceu essa compra.");
  const { taxa } = await configGoogle();

  const r = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${TRAVA_ASSINATURA}, ${o.empresaId})`);
    const [deOutra] = await tx.select({ empresaId: assinaturasTable.empresaId }).from(assinaturasTable)
      .where(and(eq(assinaturasTable.gateway, "google_play"), eq(assinaturasTable.assinaturaGateway, o.token), ne(assinaturasTable.empresaId, o.empresaId))).limit(1);
    if (deOutra) return { conflito: "outra" as const };
    const [atual] = await tx.select().from(assinaturasTable).where(eq(assinaturasTable.empresaId, o.empresaId)).limit(1).for("update");
    if (vivaNoAsaas(atual)) return { conflito: "asaas" as const };
    const substitui = vivaNaLoja(atual, agora) && atual!.assinaturaGateway !== o.token && atual!.assinaturaGateway !== e.tokenAnterior ? atual!.assinaturaGateway! : null;
    const novo = !atual || atual.assinaturaGateway !== o.token;
    const feito = await aplicar(tx, { empresaId: o.empresaId, atual: atual ?? null, token: o.token, e, agora, operador: o.operador, contratadoPor: o.userId, taxa });
    return { conflito: null, novo, substitui, ...feito };
  });

  if (r.conflito === "outra") throw new ErroDaLoja(409, "Essa compra já está ligada a outra empresa.");
  if (r.conflito === "asaas") {
    // A empresa já paga pelo site: duas cobranças pela mesma coisa, não. A
    // compra da loja é desfeita, com o dinheiro de volta.
    await revogar(o.token, "total").catch((err) => logger.error({ empresa: o.empresaId, msg: (err as Error)?.message }, "[loja] compra repetida no Google Play não foi estornada — estornar à mão no Play Console"));
    throw new ErroDaLoja(409, "A empresa já tem uma assinatura ativa pelo site. A compra no Google Play foi desfeita e o valor volta para quem pagou.");
  }
  let aviso: string | null = null;
  if (r.substitui) {
    // Trocou de plano pela loja: a assinatura antiga sai, com o que sobrou devolvido.
    try {
      await revogar(r.substitui, "prorata");
      await auditar(db, o.empresaId, o.operador, "ASSINATURA_PLANO_ALTERADO", `Plano trocado pelo Google Play: a assinatura anterior foi encerrada, com o valor do tempo que faltava devolvido.`);
    } catch (err) {
      aviso = "A assinatura antiga ainda aparece no Google Play: cancele-a em Google Play › Pagamentos e assinaturas para não pagar as duas.";
      logger.warn({ empresa: o.empresaId, msg: (err as Error)?.message }, "[loja] a assinatura antiga do Google Play não foi encerrada");
      await auditar(db, o.empresaId, "Google Play", "ASSINATURA_ALTERADA", "Plano trocado pelo Google Play, mas a assinatura anterior não foi encerrada sozinha: cancelar no Google Play.");
    }
  }
  if ((e.status === "ativa" || (e.status === "cancelada" && e.planoAte)) && !e.reconhecida) {
    await reconhecer(e.produto.id, o.token).catch((err) => logger.warn({ empresa: o.empresaId, msg: (err as Error)?.message }, "[loja] compra não reconhecida agora — a varredura tenta de novo"));
  }
  esquecer(o.empresaId);
  return { assinatura: r.linha, novo: r.novo, texto: r.texto, aviso };
}

// ── Conferir um token no Google e aplicar (o aviso, a varredura) ────────────
async function conferirToken(token: string, agora: Date, operador: string): Promise<{ empresaId: number | null; texto: string }> {
  const e = await assinaturaNoGoogle(token, agora);
  let [a] = await db.select().from(assinaturasTable).where(and(eq(assinaturasTable.gateway, "google_play"), eq(assinaturasTable.assinaturaGateway, token))).limit(1);
  // Assinou de novo (ou trocou) pelo próprio Google Play: o token novo aponta o antigo.
  if (!a && e.tokenAnterior) {
    [a] = await db.select().from(assinaturasTable).where(and(eq(assinaturasTable.gateway, "google_play"), eq(assinaturasTable.assinaturaGateway, e.tokenAnterior))).limit(1);
  }
  if (!a) return { empresaId: null, texto: "compra ainda não ligada a uma empresa (o app liga quando abrir)" };
  if (!e.produto) return { empresaId: a.empresaId, texto: "ignorado: não é uma assinatura do JOE" };
  const { taxa } = await configGoogle();
  const r = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${TRAVA_ASSINATURA}, ${a!.empresaId})`);
    const [atual] = await tx.select().from(assinaturasTable).where(eq(assinaturasTable.id, a!.id)).limit(1).for("update");
    if (!atual) return null;
    // Uma assinatura do Google mais antiga não volta por cima da de agora (ou de uma do site).
    if (atual.assinaturaGateway !== token && atual.assinaturaGateway !== e.tokenAnterior) return { texto: "ignorado: a empresa já tem outra assinatura" };
    if (atual.gateway !== "google_play") return { texto: "ignorado: a empresa assina pelo site agora" };
    return aplicar(tx, { empresaId: atual.empresaId, atual, token, e, agora, operador, taxa });
  });
  if ((e.status === "ativa" || (e.status === "cancelada" && e.planoAte)) && !e.reconhecida) {
    await reconhecer(e.produto.id, token).catch((err) => logger.warn({ msg: (err as Error)?.message }, "[loja] compra ainda não reconhecida — tento na próxima"));
  }
  esquecer(a.empresaId);
  return { empresaId: a.empresaId, texto: r?.texto ?? "assinatura não encontrada" };
}

// ── O aviso do Google (Pub/Sub push) ────────────────────────────────────────
export async function receberAvisoDoGoogle(chave: string, corpo: unknown, agora = new Date()): Promise<{ status: number; efeito: string }> {
  const cfg = await configGoogle();
  if (!chaveConfere(chave, cfg.avisoChave)) return { status: 403, efeito: "endereço do aviso inválido" };
  const aviso = lerAvisoDoGoogle(corpo);
  if (!aviso) return { status: 200, efeito: "ignorado: aviso sem conteúdo" };
  await gravarAjuste(AJUSTE_AVISO, { em: agora.toISOString(), tipo: aviso.tipo }, "Google Play").catch(() => {});
  if (aviso.pacote && aviso.pacote !== cfg.pacote) return { status: 200, efeito: `ignorado: outro app (${aviso.pacote.slice(0, 80)})` };
  if (aviso.tipo === "teste") return { status: 200, efeito: "teste recebido" };
  const eventoId = `google:${aviso.id}`;
  try {
    await db.insert(cobrancaEventosTable).values({
      eventoId, tipo: `GOOGLE_${aviso.evento}`, assinaturaGateway: aviso.token, payload: { evento: aviso.evento, produto: aviso.produto },
    }).onConflictDoNothing();
    const [ev] = await db.select().from(cobrancaEventosTable).where(eq(cobrancaEventosTable.eventoId, eventoId)).limit(1);
    if (ev?.processado) return { status: 200, efeito: "repetido: já processado" };
    const r = await conferirToken(aviso.token, agora, "Google Play");
    await db.update(cobrancaEventosTable).set({ processado: true, efeito: `${aviso.evento.toLowerCase()} → ${r.texto}`.slice(0, 300), empresaId: r.empresaId, erro: null })
      .where(eq(cobrancaEventosTable.eventoId, eventoId));
    return { status: 200, efeito: r.texto };
  } catch (err) {
    const msg = (err as Error)?.message ?? String(err);
    logger.error({ eventoId, msg }, "[loja] aviso do Google Play não processado — o Google tenta de novo");
    await db.update(cobrancaEventosTable).set({ erro: msg.slice(0, 500) }).where(eq(cobrancaEventosTable.eventoId, eventoId)).catch(() => {});
    return { status: 500, efeito: "falhou" };
  }
}

// ── A varredura: as que esperam notícia do Google ───────────────────────────
async function varrerGoogle(agora: Date): Promise<ResultadoDaVarredura["conferidas"]> {
  const conferidas: ResultadoDaVarredura["conferidas"] = [];
  if (!(await googleConfigurado())) return conferidas;
  const hoje = hojeEmBrasilia(agora);
  // A renovação que passou do dia sem aviso, o pagamento pendente e as
  // compras recentes (o reconhecimento que falhou ainda dá tempo: 3 dias).
  const linhas = await db.select({ token: assinaturasTable.assinaturaGateway, empresaId: assinaturasTable.empresaId }).from(assinaturasTable).where(and(
    eq(assinaturasTable.gateway, "google_play"),
    sql`${assinaturasTable.assinaturaGateway} is not null`,
    or(
      and(eq(assinaturasTable.status, "ativa"), lt(assinaturasTable.proximoVencimento, hoje)),
      eq(assinaturasTable.status, "pendente"),
      and(inArray(assinaturasTable.status, ["ativa", "cancelada"]), gt(assinaturasTable.atualizadoEm, new Date(agora.getTime() - 4 * 86_400_000))),
    ),
  ));
  for (const l of linhas) {
    try {
      const r = await conferirToken(l.token!, agora, "Cobrança automática");
      if (!r.texto.startsWith("sem ") && !r.texto.startsWith("ignorado")) conferidas.push({ empresa: l.empresaId, efeito: `Google Play: ${r.texto}` });
    } catch (err) {
      logger.warn({ empresa: l.empresaId, msg: (err as Error)?.message }, "[loja] não consegui conferir a assinatura no Google — tento na próxima varredura");
      if (err instanceof ErroDaLoja && (err.status >= 500 || err.status === 401 || err.status === 403)) break;
    }
  }
  return conferidas;
}
aoVarrerCobranca(varrerGoogle);

// ── O assetlinks.json: o que está no arquivo + as impressões do Command Center ─
let doArquivo: { pacote: string; digitais: string[] } | null | undefined;
async function digitaisDoArquivo(caminho: string): Promise<{ pacote: string; digitais: string[] } | null> {
  if (doArquivo !== undefined) return doArquivo;
  try {
    const j = JSON.parse(await readFile(caminho, "utf8")) as { target?: { package_name?: string; sha256_cert_fingerprints?: string[] } }[];
    const t = j.find((x) => x?.target?.package_name)?.target;
    doArquivo = t?.package_name ? { pacote: t.package_name, digitais: (t.sha256_cert_fingerprints ?? []).map(String) } : null;
  } catch { doArquivo = null; }
  return doArquivo;
}
/** Sem impressões no Command Center: null (vale o arquivo como está). */
export async function assetLinksDaPlataforma(caminhoDoArquivo: string): Promise<unknown[] | null> {
  const cfg = await configGoogle();
  if (!cfg.digitais.length) return null;
  const arq = await digitaisDoArquivo(caminhoDoArquivo);
  const digitais = [...(arq && arq.pacote === cfg.pacote ? arq.digitais : []), ...cfg.digitais].filter((d, i, l) => l.indexOf(d) === i);
  return assetLinks(cfg.pacote, digitais);
}

export { PRODUTOS_GOOGLE };
