// ─────────────────────────────────────────────────────────────────────────────
// Os créditos de IA de cada empresa (melhorias-50): a carteira, o débito, o
// bloqueio e a recarga por Pix. As regras puras estão em ia-carteira-regras.ts.
//
// QUEM PAGA CADA CHAMADA
// A requisição carrega a empresa (contextoIa, um AsyncLocalStorage aberto em
// app.ts logo depois do attachOwner). Cada chamada da IA da PLATAFORMA que deu
// certo anota os tokens em consumo-ia.ts, que avisa aqui: o débito sai da cota
// do plano e depois do avulso, numa conta só no banco (atômica). A chave da
// própria empresa não passa por aqui (origem "empresa"). Rotina em segundo
// plano sem empresa no contexto não desconta de ninguém.
//
// O BLOQUEIO
// Antes de cada chamada da plataforma, conferirSaldo(): carteira esgotada,
// a chamada nem sai (IaSemSaldo). O app.ts devolve 402 com { iaSemSaldo: true }
// e a tela abre a recarga. O CRM não depende disto: só a IA para.
//
// A RECARGA
// Cobrança Pix no Asaas da plataforma (ASAAS_API_KEY), com externalReference
// "recarga_ia:<id>". O aviso PAYMENT_RECEIVED/CONFIRMED credita o avulso uma vez
// só: a linha da recarga passa de "pendente" para "paga" num UPDATE condicional,
// e só quem virou a linha credita (o segundo aviso do mesmo pagamento não acha
// nada para virar). O valor creditado é o da NOSSA linha, nunca o do aviso.
// ─────────────────────────────────────────────────────────────────────────────
import { AsyncLocalStorage } from "node:async_hooks";
import type { Request, Response, NextFunction } from "express";
import { sql, type SQL } from "drizzle-orm";
import { pool } from "@workspace/db";
import { planoDoDono } from "./plano";
import { planoEfetivo } from "./plano-banco";
import { enviarPelaPlataforma } from "./email-plataforma";
import { custoUsd } from "./ia-custo-regras";
import { tabelaLembrada } from "./ia-custo";
import { sobMedidaDaEmpresa } from "./licenca-sob-medida";
import { getPlatformOwnerId } from "./tenant";
import { notificar } from "./push";
import { logger } from "./logger";
import { ligarCarteiraDeIa, type DetalheDoConsumo } from "./consumo-ia";
import { chaveOpenAiDoDono } from "./ia-assinatura";
import { recadoDaContaQueFalhou, recadoSemConta } from "./ia-assinatura-regras";
import { criarCliente, criarCobrancaPix, qrCodePix, ErroAsaas } from "./asaas";
import type { Plano } from "./plano-regras";
import {
  cicloDe, renovaEm, tokensPorPlano, situacao, TOKENS_POR_CONVERSA, CONVERSAS_DO_PERSONALIZADO,
  cotaComTeste, bateuTetoDaGestao, recadoDoTeto, conversasDeTokens, conversasRestantes, conversasParaTexto, REGRA_DA_CONVERSA, MAX_PACOTES_NO_MES, recadoSemSaldo, recadoDoAlerta, pacoteDeRecarga, referenciaDaRecarga,
  tokensParaTexto, reaisDe, composicaoDaCota, composicaoEmConversas, type Composicao, MAX_PACOTES, type Situacao, textoDaRecargaConfirmada, TITULO_DO_AVISO_ANTIGO,
} from "./ia-carteira-regras";

/**
 * melhorias-101: `chave` é a chave de IA da própria empresa (a conta dela na OpenRouter ou na OpenAI), que
 * toda chamada de IA usa primeiro; `semConta` é a frase quando uma empresa CLIENTE ficou sem IA (sem conta
 * conectada, ou a conta dela falhou) — a IA dos clientes nunca sai pela conta da plataforma.
 */
export type ContextoDaIa = { ownerId: number | null; semSaldo: boolean; chave?: string | null; semConta?: string | null };
export const contextoIa = new AsyncLocalStorage<ContextoDaIa>();

/**
 * O middleware (routes/index.ts, logo depois do attachOwner): a requisição passa
 * a carregar a empresa que paga a IA. Se a carteira dela estiver vazia, a
 * resposta de erro da rota vira 402 { iaSemSaldo: true }, com a frase pronta —
 * qualquer rota, sem cada uma precisar saber disso. O Master Admin dentro do
 * portal de um cliente (suporte) não gasta os créditos do cliente.
 */
export function abrirContextoDaIa(req: Request, res: Response, next: NextFunction): void {
  const suporte = req.visitandoPortal === true && req.user?.role === "admin";
  const ctx: ContextoDaIa = { ownerId: suporte ? null : req.ownerId ?? null, semSaldo: false };
  const json = res.json.bind(res);
  res.json = ((corpo: unknown) => {
    if (ctx.semConta && res.statusCode >= 400 && corpo && typeof corpo === "object" && !Array.isArray(corpo)) {
      res.status(402);
      return json({ ...(corpo as Record<string, unknown>), error: ctx.semConta, iaSemConta: true });
    }
    if (ctx.semSaldo && res.statusCode >= 400 && corpo && typeof corpo === "object" && !Array.isArray(corpo)) {
      res.status(402);
      return json({ ...(corpo as Record<string, unknown>), iaSemSaldo: true });
    }
    return json(corpo);
  }) as typeof res.json;
  contextoIa.run(ctx, () => next());
}

/**
 * Roda `fn` com a IA da empresa (para rotinas em segundo plano que sabem de quem é a chamada): a chave
 * dela vai junto (melhorias-101), e a empresa cliente sem conta conectada fica sem IA, como na tela.
 */
export async function comEmpresa<T>(ownerId: number, fn: () => Promise<T>): Promise<T> {
  const chave = await chaveOpenAiDoDono(ownerId).catch(() => null);
  return contextoIa.run({ ownerId, semSaldo: false, chave }, fn);
}

/** melhorias-101: a empresa sem a IA da plataforma (toda empresa menos a do Master Admin). Sem saber qual é a da plataforma (o banco tropeçou), não bloqueia. */
export async function ehEmpresaCliente(ownerId: number): Promise<boolean> {
  const matriz = await getPlatformOwnerId();
  return matriz !== null && matriz !== ownerId;
}

export class IaSemConta extends Error {
  readonly iaSemConta = true;
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "IaSemConta";
  }
}
export const ehSemConta = (e: unknown): e is IaSemConta => !!e && typeof e === "object" && (e as { iaSemConta?: unknown }).iaSemConta === true;

export class IaSemSaldo extends Error {
  readonly iaSemSaldo = true;
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "IaSemSaldo";
  }
}
export const ehSemSaldo = (e: unknown): e is IaSemSaldo => !!e && typeof e === "object" && (e as { iaSemSaldo?: unknown }).iaSemSaldo === true;

export type Carteira = Situacao & {
  plano: Plano; ciclo: string; renovaEm: string; consumidoCiclo: number; isenta: boolean;
  /** Paga alguma coisa (um plano pago, ou o Custom por cima do Gratuito): pode recarregar. */
  pago: boolean;
  /** O Custom (melhorias-51): a cota do mês vem do Pacote de IA. */
  personalizado: boolean;
  /** Issue #7: no teste de 14 dias do Pro (a franquia é de 100 conversas). */
  emTeste: boolean;
  /** Issue #7: o teto de conversas por mês que a gestão definiu (null: sem teto) e se ele foi atingido. */
  teto: number | null;
  tetoBatido: boolean;
  /** Validação da 129: de onde vem a franquia (plano, herança, Custom, teste). */
  composicao: Composicao;
};
/** A parte da cota que vem da assinatura (o Pacote de IA do Custom). */
type Extra = { tokens: number; personalizado: boolean; herdado?: { plano: string; tokens: number; personalizado?: boolean } | null; emTeste?: boolean; teto?: number | null };
async function extraDaEmpresa(ownerId: number): Promise<Extra> {
  const [s, vigor, teto] = await Promise.all([
    sobMedidaDaEmpresa(ownerId).catch(() => null),
    planoEfetivo(ownerId).catch(() => null),
    pool.query(`SELECT ia_teto_conversas FROM settings WHERE owner_id = $1 ORDER BY id DESC LIMIT 1`, [ownerId]).then((r) => r.rows[0]?.ia_teto_conversas ?? null).catch(() => null),
  ]);
  return {
    tokens: Math.max(0, Math.floor(s?.tokens ?? 0)), personalizado: !!s?.personalizado, herdado: s?.herdado ?? null,
    emTeste: !!vigor?.emTeste, teto: teto === null || teto === undefined ? null : Number(teto),
  };
}
/**
 * A cota do mês: a do plano (ou, para quem já assinava antes da melhorias-54, a
 * do plano de antes, se for maior — lib/licenca-sob-medida.ts: herdado) mais o
 * Pacote de IA do Custom.
 */
function composicaoDoMes(plano: Plano, extra: Extra): Composicao {
  const h = extra.herdado;
  const herdou = h && h.plano === plano && (!h.personalizado || extra.personalizado) ? Math.max(0, Math.floor(h.tokens || 0)) : 0;
  // Issue #9: o Custom tem a franquia própria (500 conversas), além do que os módulos dão.
  return composicaoDaCota({
    plano: tokensPorPlano()[plano] ?? 0, heranca: herdou,
    personalizado: extra.personalizado ? CONVERSAS_DO_PERSONALIZADO * TOKENS_POR_CONVERSA : 0,
    pacoteCustom: extra.tokens, emTeste: !!extra.emTeste,
  });
}
function cotaDoMes(plano: Plano, extra: Extra): number {
  // Issue #7: no teste de 14 dias, no máximo 100 conversas (composicaoDaCota aplica).
  return composicaoDoMes(plano, extra).total;
}

const diaBR = (d: Date) => new Date(d.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
const VALIDADE_MS = 15_000;
const lembrada = new Map<number, { c: Carteira; em: number }>();
/** Esquece a carteira lembrada: o plano mudou (a liberação do teste do Pro, por exemplo) e a IA tem de valer na hora. */
export function esquecerCarteira(ownerId: number): void { lembrada.delete(ownerId); }

type Linha = { usado_plano: string; consumido_ciclo: string; saldo_avulso: string; alerta90_em: Date | null; alerta100_em?: Date | null; cliente_gateway: string | null };

/** A linha da empresa no ciclo de agora: cria na primeira vez e zera a cota usada quando o mês vira (o avulso fica). */
async function linhaDoCiclo(ownerId: number, agora: Date): Promise<Linha> {
  const ciclo = cicloDe(agora);
  const { rows } = await pool.query(
    `INSERT INTO ia_carteiras (owner_id, ciclo) VALUES ($1, $2)
     ON CONFLICT (owner_id) DO UPDATE SET ciclo = EXCLUDED.ciclo, usado_plano = 0, consumido_ciclo = 0, alerta90_em = NULL, alerta100_em = NULL, atualizado_em = now()
       WHERE ia_carteiras.ciclo <> EXCLUDED.ciclo
     RETURNING usado_plano, consumido_ciclo, saldo_avulso, alerta90_em, cliente_gateway`, [ownerId, ciclo]);
  if (rows[0]) return rows[0] as Linha;
  const r = await pool.query(`SELECT usado_plano, consumido_ciclo, saldo_avulso, alerta90_em, cliente_gateway FROM ia_carteiras WHERE owner_id = $1`, [ownerId]);
  return r.rows[0] as Linha;
}

function montar(ownerId: number, plano: Plano, linha: Pick<Linha, "usado_plano" | "consumido_ciclo" | "saldo_avulso">, matriz: number | null, agora: Date, extra: Extra): Carteira {
  const cota = cotaDoMes(plano, extra);
  const s = situacao(cota, Number(linha.usado_plano), Number(linha.saldo_avulso));
  // Issue #7: o teto da gestão segura o mês inteiro (avulso incluso): batido, a IA para como se tivesse acabado.
  const tetoBatido = bateuTetoDaGestao(Number(linha.consumido_ciclo), extra.teto);
  const c: Carteira = {
    ...s, ...(tetoBatido ? { nivel: "esgotado" as const } : {}),
    plano, ciclo: cicloDe(agora), renovaEm: renovaEm(agora), consumidoCiclo: Number(linha.consumido_ciclo), isenta: matriz === ownerId,
    pago: plano !== "free" || extra.personalizado, personalizado: extra.personalizado,
    emTeste: !!extra.emTeste, teto: extra.teto ?? null, tetoBatido, composicao: composicaoDoMes(plano, extra),
  };
  lembrada.set(ownerId, { c, em: Date.now() });
  return c;
}

/** A carteira da empresa agora (e lembrada por 15 s para a conferência antes de cada chamada). */
export async function carteiraDaEmpresa(ownerId: number, agora = new Date()): Promise<Carteira> {
  const [plano, linha, matriz, extra] = await Promise.all([planoDoDono(ownerId), linhaDoCiclo(ownerId, agora), getPlatformOwnerId(), extraDaEmpresa(ownerId)]);
  return montar(ownerId, plano, linha, matriz, agora, extra);
}

export function recadoDaCarteira(c: Pick<Carteira, "plano" | "pago" | "personalizado" | "cota"> & Partial<Pick<Carteira, "tetoBatido" | "teto" | "emTeste">>): string {
  if (c.tetoBatido && c.teto != null) return recadoDoTeto(c.teto);
  if (c.emTeste) return "As 100 conversas de IA do teste grátis acabaram. Assine um plano para continuar com a IA (o Pro inclui 1.000 por mês); o resto do JOE continua funcionando.";
  if (c.personalizado && c.cota <= 0) {
    return "O seu Custom não tem o Pacote de IA. Inclua o pacote em Planos (+1 mi de tokens por R$ 30 por mês), compre créditos avulsos ou conecte a IA da sua empresa em Minha IA (menu Inteligência).";
  }
  if (!c.pago) return "O plano Gratuito não inclui a IA do JOE. Assine um plano com IA (a partir do Pro) ou conecte a IA da sua empresa em Minha IA (menu Inteligência).";
  // melhorias-54: o Standard não traz tokens; os créditos avulsos por Pix valem nele também.
  if (c.cota <= 0) return "O seu plano não inclui a IA do JOE. Compre créditos avulsos de IA, assine um plano com IA (a partir do Pro) ou conecte a IA da sua empresa em Minha IA (menu Inteligência).";
  return recadoSemSaldo();
}

/** A carteira como a tela lê (a linha na aba do JOE, o painel de créditos e a recarga). */
export function carteiraParaTela(c: Carteira) {
  const p = pacoteDeRecarga();
  return {
    plano: c.plano, ciclo: c.ciclo, renova_em: c.renovaEm, cota: c.cota, usado_plano: c.usadoPlano, restante_plano: c.restantePlano,
    saldo_avulso: c.saldoAvulso, disponivel: c.disponivel, consumido_ciclo: c.consumidoCiclo, percentual_plano: c.percentualPlano,
    nivel: c.nivel, isenta: c.isenta, recado: c.nivel === "esgotado" ? recadoDaCarteira(c) : c.nivel === "alerta" ? recadoDoAlerta(c) : null,
    pacote: { tokens: p.tokens, centavos: p.centavos, maximo: MAX_PACOTES, conversas: conversasRestantes(p.tokens), maximo_no_mes: MAX_PACOTES_NO_MES }, pode_recarregar: c.pago, personalizado: c.personalizado,
    // Issue #7: o consumo em conversas (usado arredondado para cima; o que resta, para baixo) e a regra escrita.
    conversas: {
      usadas: conversasDeTokens(c.consumidoCiclo), franquia: conversasRestantes(c.cota), disponiveis: conversasRestantes(c.disponivel),
      avulsas: conversasRestantes(c.saldoAvulso), composicao: c.composicao ? composicaoEmConversas(c.composicao) : null, teto: c.teto, teto_batido: c.tetoBatido, em_teste: c.emTeste, regra: REGRA_DA_CONVERSA,
    },
  };
}

/**
 * Antes de cada chamada da IA da plataforma: sem créditos, a chamada nem sai. Falha do banco não bloqueia.
 * melhorias-101: a empresa cliente não usa a IA da plataforma — sem conta conectada (ou com a conta dela
 * falhando), a chamada para aqui com a frase do que fazer (402 { iaSemConta }).
 */
export async function conferirSaldo(o?: { chaveFalhou?: unknown }): Promise<void> {
  const ctx = contextoIa.getStore();
  if (!ctx?.ownerId) return;
  // Issue #7: a IA da plataforma vale para toda empresa, com a franquia do plano (a melhorias-101 exigia a
  // conta de IA da empresa cliente). A chave própria continua: com ela, a chamada nem passa por aqui.
  void o;
  const l = lembrada.get(ctx.ownerId);
  const c = l && Date.now() - l.em < VALIDADE_MS ? l.c : await carteiraDaEmpresa(ctx.ownerId).catch(() => null);
  if (!c || c.isenta || c.nivel !== "esgotado") return;
  ctx.semSaldo = true;
  throw new IaSemSaldo(recadoDaCarteira(c));
}

/** Desconta os tokens de uma chamada: da cota do plano, depois do avulso. Aos 90%, um aviso por ciclo. */
export async function debitar(ownerId: number, tokens: number, agora = new Date(), detalhe?: DetalheDoConsumo): Promise<Carteira | null> {
  const t = Math.floor(tokens);
  if (!(t > 0)) return null;
  const [plano, matriz, , extra] = await Promise.all([planoDoDono(ownerId), getPlatformOwnerId(), linhaDoCiclo(ownerId, agora), extraDaEmpresa(ownerId)]);
  const cota = cotaDoMes(plano, extra);
  const { rows } = await pool.query(
    `UPDATE ia_carteiras SET
       usado_plano = usado_plano + LEAST($2::bigint, GREATEST($3::bigint - usado_plano, 0)),
       saldo_avulso = GREATEST(saldo_avulso - GREATEST($2::bigint - GREATEST($3::bigint - usado_plano, 0), 0), 0),
       consumido_ciclo = consumido_ciclo + $2::bigint,
       atualizado_em = now()
     WHERE owner_id = $1
     RETURNING usado_plano, consumido_ciclo, saldo_avulso, alerta90_em, alerta100_em`, [ownerId, t, cota]);
  await pool.query(
    `INSERT INTO ia_consumo_empresa (owner_id, dia, chamadas, tokens, entrada, saida, custo_usd) VALUES ($1, $2, 1, $3, $4, $5, $6)
     ON CONFLICT (owner_id, dia) DO UPDATE SET chamadas = ia_consumo_empresa.chamadas + 1, tokens = ia_consumo_empresa.tokens + EXCLUDED.tokens,
       entrada = ia_consumo_empresa.entrada + EXCLUDED.entrada, saida = ia_consumo_empresa.saida + EXCLUDED.saida,
       custo_usd = ia_consumo_empresa.custo_usd + EXCLUDED.custo_usd`,
    [ownerId, diaBR(agora), t, detalhe?.entrada ?? 0, detalhe?.saida ?? 0,
      detalhe ? custoUsd({ modelo: detalhe.modelo, entrada: detalhe.entrada, saida: detalhe.saida }, tabelaLembrada()) : 0]);
  const r = rows[0] as Linha | undefined;
  if (!r) return null;
  const c = montar(ownerId, plano, r, matriz, agora, extra);
  // Issue #7: os avisos para a gestão — aos 80% e aos 100% —, uma vez cada por mês (no app, no celular e por e-mail).
  if (c.cota > 0 && !c.isenta) {
    const aviso = avisoDoConsumo(c, { a80: !!r.alerta90_em, a100: !!r.alerta100_em });
    if (aviso) {
      const coluna = aviso.nivel === 100 ? "alerta100_em" : "alerta90_em";
      const marcou = await pool.query(`UPDATE ia_carteiras SET ${coluna} = now() WHERE owner_id = $1 AND ${coluna} IS NULL RETURNING owner_id`, [ownerId]);
      if (marcou.rows.length) void avisarGestao(ownerId, aviso.titulo, aviso.mensagem);
    }
  }
  return c;
}

/** Qual aviso sai agora (o de 100% passa na frente; cada um só uma vez no mês). */
export function avisoDoConsumo(c: Pick<Carteira, "nivel" | "disponivel" | "tetoBatido" | "teto" | "emTeste" | "plano" | "pago" | "personalizado" | "cota"> & Partial<Carteira>, ja: { a80: boolean; a100: boolean }):
  { nivel: 80 | 100; titulo: string; mensagem: string } | null {
  if (c.nivel === "esgotado" && !ja.a100) return { nivel: 100, titulo: "As conversas de IA do mês acabaram", mensagem: recadoDaCarteira(c) };
  if (c.nivel === "alerta" && !ja.a80) return { nivel: 80, titulo: "80% das conversas de IA do mês usadas", mensagem: recadoDoAlerta(c as Carteira) };
  return null;
}

/** O aviso para a diretoria e a gestão: no app e no celular (notificar) e por e-mail. Falhar não para a IA. */
async function avisarGestao(ownerId: number, titulo: string, mensagem: string): Promise<void> {
  // Issue #38: o aviso leva direto à Minha IA (menu Inteligência), já no pacote extra.
  await notificar({ empresaId: ownerId, paraDiretoria: true, tipo: "ia_creditos", titulo, mensagem, dados: { aba: "minha-ia", pacote: 1 } })
    .catch((err) => logger.warn({ msg: (err as Error)?.message }, "[IA inclusa] o aviso no app não saiu"));
  try {
    const { rows } = await pool.query(`SELECT email FROM users WHERE company_id = $1 AND role IN ('diretor', 'gestor', 'diretor_financeiro') AND coalesce(email, '') <> ''`, [ownerId]);
    const para = (rows as Array<{ email: string }>).map((x) => x.email).slice(0, 10);
    if (para.length) {
      const link = `${(process.env.APP_URL ?? "https://joeapp.com.br").replace(/\/+$/, "")}/app?aba=minha-ia&pacote=1`;
      await enviarPelaPlataforma({ to: para, subject: `JOE — ${titulo}`, text: `${mensagem}\n\nComprar o pacote extra (+250 conversas): ${link}`,
        html: `<p>${mensagem.replace(/[<>&]/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[ch]!)}</p><p><a href="${link}">Comprar o pacote extra (+250 conversas)</a> — em Minha IA, no menu Inteligência.</p>` });
    }
  } catch (err) { logger.warn({ msg: (err as Error)?.message }, "[IA inclusa] o e-mail do aviso não saiu"); }
}

// A carteira se liga ao consumo de IA: cada chamada da plataforma que deu certo desconta.
ligarCarteiraDeIa({
  aoConsumir: (tokens, detalhe) => {
    const ctx = contextoIa.getStore();
    if (!ctx?.ownerId) return;
    void debitar(ctx.ownerId, tokens, new Date(), detalhe).catch((err) => logger.warn({ msg: (err as Error)?.message, empresa: ctx.ownerId }, "[créditos de IA] não descontei esta chamada"));
  },
  antes: conferirSaldo,
  chave: () => contextoIa.getStore()?.chave ?? null,
  // Issue #38: a empresa da requisição, para o registro de consumo por empresa e provedor.
  empresa: () => contextoIa.getStore()?.ownerId ?? null,
});

// ── A recarga por Pix ───────────────────────────────────────────────────────
export class ErroRecarga extends Error {
  constructor(readonly status: number, mensagem: string, readonly precisaDados = false) { super(mensagem); }
}
export type Pagador = { nome: string; documento: string; email: string };
export type RecargaCriada = { id: number; tokens: number; valor_centavos: number; qr_code: string; copia_e_cola: string; expira_em: string | null };

/** O cliente no Asaas: o da recarga anterior, o da assinatura, ou um novo com os dados de quem paga. */
async function clienteDaEmpresa(ownerId: number, pagador: Pagador | null): Promise<string> {
  const { rows } = await pool.query(
    `SELECT COALESCE((SELECT cliente_gateway FROM ia_carteiras WHERE owner_id = $1),
                     (SELECT cliente_gateway FROM assinaturas WHERE empresa_id = $1 AND cliente_gateway IS NOT NULL LIMIT 1)) AS cliente`, [ownerId]);
  const ja = (rows[0] as { cliente?: string | null } | undefined)?.cliente;
  if (ja) return ja;
  if (!pagador) throw new ErroRecarga(400, "Para o primeiro Pix, informe o nome, o CPF ou CNPJ e o e-mail de quem paga.", true);
  const id = await criarCliente({ nome: pagador.nome, documento: pagador.documento, email: pagador.email, referencia: `empresa:${ownerId}` });
  await pool.query(`UPDATE ia_carteiras SET cliente_gateway = $2 WHERE owner_id = $1`, [ownerId, id]);
  return id;
}

export async function criarRecarga(o: { ownerId: number; pacotes: number; quem: { id: number | null; nome: string }; pagador: Pagador | null; agora?: Date }): Promise<RecargaCriada> {
  const agora = o.agora ?? new Date();
  const pacotes = Math.floor(o.pacotes);
  if (!(pacotes >= 1 && pacotes <= MAX_PACOTES)) throw new ErroRecarga(400, `Escolha de 1 a ${MAX_PACOTES} pacotes.`);
  const [plano, extra] = await Promise.all([planoDoDono(o.ownerId), extraDaEmpresa(o.ownerId)]);
  if (plano === "free" && !extra.personalizado) throw new ErroRecarga(403, "O pacote extra de conversas é para os planos pagos. Assine o Essential para usar a IA do JOE.");
  await linhaDoCiclo(o.ownerId, agora);
  const p = pacoteDeRecarga();
  // Issue #7: no máximo 10 pacotes por mês (os pagos no mês e os Pix gerados nas últimas 24 h).
  const { rows: ja } = await pool.query(
    `SELECT COALESCE(SUM(tokens), 0)::bigint AS t FROM ia_recargas WHERE owner_id = $1 AND (
       (status = 'paga' AND to_char(pago_em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') = to_char($2::timestamptz AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM'))
       OR (status = 'pendente' AND criado_em > $2::timestamptz - interval '24 hours'))`, [o.ownerId, agora.toISOString()]);
  const jaNoMes = Math.round(Number(ja[0]?.t ?? 0) / p.tokens);
  if (jaNoMes + pacotes > MAX_PACOTES_NO_MES) {
    throw new ErroRecarga(400, `São no máximo ${MAX_PACOTES_NO_MES} pacotes extras por mês e a empresa já tem ${jaNoMes}${jaNoMes ? " (pagos ou com o Pix em aberto)" : ""}. Para usar mais, faça upgrade do plano.`);
  }
  const tokens = p.tokens * pacotes, centavos = p.centavos * pacotes;
  const cliente = await clienteDaEmpresa(o.ownerId, o.pagador);
  const { rows } = await pool.query(
    `INSERT INTO ia_recargas (owner_id, tokens, valor_centavos, criado_por, criado_por_nome) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [o.ownerId, tokens, centavos, o.quem.id, o.quem.nome.slice(0, 120)]);
  const id = Number((rows[0] as { id: number }).id);
  try {
    const cobranca = await criarCobrancaPix({
      cliente, valor: centavos / 100, vencimento: diaBR(agora),
      descricao: `JOE — +${tokensParaTexto(tokens)} de tokens de IA (${reaisDe(centavos)})`, referencia: referenciaDaRecarga(id),
    });
    const pix = await qrCodePix(cobranca.id);
    await pool.query(`UPDATE ia_recargas SET pagamento_gateway = $2, pix_payload = $3, pix_expira_em = $4 WHERE id = $1`, [id, cobranca.id, pix.copiaECola, pix.expiraEm]);
    return { id, tokens, valor_centavos: centavos, qr_code: pix.imagem, copia_e_cola: pix.copiaECola, expira_em: pix.expiraEm };
  } catch (err) {
    await pool.query(`UPDATE ia_recargas SET status = 'cancelada' WHERE id = $1 AND status = 'pendente'`, [id]).catch(() => undefined);
    if (err instanceof ErroAsaas) throw new ErroRecarga(err.status >= 500 ? 502 : 400, err.message);
    throw err;
  }
}

export async function recargaDaEmpresa(ownerId: number, id: number): Promise<{ id: number; status: string; tokens: number; valor_centavos: number; pago_em: Date | null } | null> {
  const { rows } = await pool.query(`SELECT id, status, tokens, valor_centavos, pago_em FROM ia_recargas WHERE id = $1 AND owner_id = $2`, [id, ownerId]);
  const r = rows[0] as { id: number; status: string; tokens: string; valor_centavos: number; pago_em: Date | null } | undefined;
  return r ? { id: Number(r.id), status: r.status, tokens: Number(r.tokens), valor_centavos: Number(r.valor_centavos), pago_em: r.pago_em } : null;
}

export async function recargasDaEmpresa(ownerId: number, limite = 10) {
  const { rows } = await pool.query(
    `SELECT id, status, tokens, valor_centavos, criado_em, pago_em, criado_por_nome FROM ia_recargas WHERE owner_id = $1 AND status <> 'cancelada' ORDER BY id DESC LIMIT $2`, [ownerId, limite]);
  return (rows as Array<Record<string, unknown>>).map((r) => ({
    id: Number(r.id), status: String(r.status), tokens: Number(r.tokens), valor_centavos: Number(r.valor_centavos),
    criado_em: r.criado_em, pago_em: r.pago_em, quem: r.criado_por_nome ?? null,
  }));
}

/**
 * O aviso do Asaas de uma recarga paga, dentro da transação do aviso
 * (cobranca-banco.ts). Uma consulta só, atômica: vira a recarga de "pendente"
 * para "paga" e soma os tokens DA NOSSA LINHA no avulso. Só a primeira
 * confirmação acha a linha pendente — o segundo aviso do mesmo pagamento
 * (CONFIRMED e depois RECEIVED, ou o Asaas tentando de novo) não credita nada.
 */
export async function creditarRecarga(
  tx: { execute: (q: SQL) => Promise<{ rows: unknown[] }> },
  o: { recargaId: number; pagamento: string | null; valor: number | null; agora?: Date },
): Promise<{ texto: string; empresaId: number | null }> {
  const ciclo = cicloDe(o.agora ?? new Date());
  const valor = o.valor === null || !Number.isFinite(o.valor) ? null : String(o.valor);
  const { rows } = await tx.execute(sql`
    WITH paga AS (
      UPDATE ia_recargas SET status = 'paga', pago_em = now(), pagamento_gateway = COALESCE(pagamento_gateway, ${o.pagamento})
       WHERE id = ${o.recargaId} AND status = 'pendente'
         AND (pagamento_gateway IS NULL OR pagamento_gateway = ${o.pagamento})
         AND (${valor}::numeric IS NULL OR valor_centavos <= round(${valor}::numeric * 100))
      RETURNING owner_id, tokens
    ), carteira AS (
      INSERT INTO ia_carteiras (owner_id, ciclo, saldo_avulso) SELECT owner_id, ${ciclo}, tokens FROM paga
      ON CONFLICT (owner_id) DO UPDATE SET saldo_avulso = ia_carteiras.saldo_avulso + EXCLUDED.saldo_avulso, alerta90_em = NULL, atualizado_em = now()
      RETURNING owner_id
    )
    SELECT paga.owner_id, paga.tokens FROM paga JOIN carteira ON carteira.owner_id = paga.owner_id`);
  const r = rows[0] as { owner_id: number; tokens: string } | undefined;
  if (!r) {
    const ja = await tx.execute(sql`SELECT owner_id, status FROM ia_recargas WHERE id = ${o.recargaId}`);
    const l = ja.rows[0] as { owner_id: number; status: string } | undefined;
    return {
      texto: l ? `recarga de IA ${o.recargaId}: ${l.status === "paga" ? "já creditada" : "não conferiu (pagamento ou valor)"}` : "recarga de IA desconhecida",
      empresaId: l ? Number(l.owner_id) : null,
    };
  }
  const empresa = Number(r.owner_id), tokens = Number(r.tokens);
  lembrada.delete(empresa);
  void notificar({
    empresaId: empresa, paraDiretoria: true, tipo: "ia_creditos",
    titulo: "Pacote de IA confirmado", mensagem: textoDaRecargaConfirmada(tokens),
  }).catch(() => undefined);
  return { texto: `recarga de IA ${o.recargaId} creditada (+${tokens} tokens)`, empresaId: empresa };
}

/**
 * Issue #33: o aviso antigo "Conecte a IA da sua empresa" (de antes da IA
 * inclusa no plano) dizia que a IA estava desligada. Os que ainda estão sem
 * ler saem do sino como lidos — nada é apagado. Roda no boot; repetir não muda nada.
 */
export async function aposentarAvisoAntigoDaIa(): Promise<number> {
  const r = await pool.query(`UPDATE notifications SET lida = true WHERE tipo = 'ia_creditos' AND titulo = $1 AND lida = false`, [TITULO_DO_AVISO_ANTIGO]);
  return r.rowCount ?? 0;
}
