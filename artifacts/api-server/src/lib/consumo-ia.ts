// ─────────────────────────────────────────────────────────────────────────────
// O consumo de IA (Command Center › Infraestrutura › Consumo de IA)
//
// Cada chamada a um modelo — Gemini, OpenAI, Anthropic e as reservas
// gratuitas (Groq, OpenRouter) — anota aqui os tokens que a resposta diz ter
// usado. As anotações juntam na memória e vão para o banco (ia_consumo) de
// minuto em minuto, somadas por dia, provedor, modelo e origem:
//
//   · plataforma — a chave é do JOE (variável do servidor ou a da Matriz):
//     é a conta que você paga, e é ela que a cota mensal vigia;
//   · empresa    — a chave é do cliente ("traga a sua assinatura"): aparece
//     para você saber o volume, mas não pesa na sua cota.
//
// Nunca derruba a chamada: anotar é síncrono e só mexe num Map; gravar falha
// em silêncio (fica para o minuto seguinte). Nenhuma chave passa por aqui —
// para saber a origem, compara-se só a impressão (hash) da chave.
// ─────────────────────────────────────────────────────────────────────────────
import { createHash } from "node:crypto";
import { and, gte, sql } from "drizzle-orm";
import { db, pool, isDatabaseConfigured, iaConsumoTable } from "@workspace/db";
import { logger } from "./logger";
import {
  PROVEDORES_DE_IA, NOME_DO_PROVEDOR_DE_IA, diaBr, mesBr, estadoDaCota, projecaoDoMes, limparErro,
  type ProvedorDeIa, type Tokens,
} from "./command-center-regras";
import { bater, falhou } from "./batimentos";
import { ajustesComPrefixo, gravarAjuste, lerAjuste } from "./ajustes-plataforma";
import { auditarPlataforma } from "./auditoria-plataforma";

export type OrigemDaIa = "plataforma" | "empresa";

// ── De quem é a chave ───────────────────────────────────────────────────────
const impressao = (chave: string) => createHash("sha256").update(chave.trim()).digest("hex").slice(0, 24);
const registradas = new Set<string>();
const VARIAVEIS_DE_CHAVE = ["GEMINI_API_KEY", "AI_INTEGRATIONS_GEMINI_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY"];

/** As chaves da plataforma que não estão no ambiente (as que a Matriz salvou). */
export function registrarChavesDaPlataforma(chaves: ReadonlyArray<string | null | undefined>): void {
  for (const c of chaves) if (c && c.trim()) registradas.add(impressao(c));
}

export function origemDaChave(chave: string | null | undefined): OrigemDaIa {
  if (!chave || !chave.trim()) return "plataforma";
  const i = impressao(chave);
  if (registradas.has(i)) return "plataforma";
  for (const v of VARIAVEIS_DE_CHAVE) {
    const e = process.env[v];
    if (e && e.trim() && impressao(e) === i) return "plataforma";
  }
  return "empresa";
}

// ── Os créditos de IA de cada empresa (melhorias-50, lib/ia-carteira.ts) ─────
// A carteira se liga aqui (e não o contrário) para este arquivo continuar sem
// depender do banco das empresas: quem chama a IA não muda nada. Cada chamada
// da plataforma que deu certo desconta os tokens da empresa da requisição, e a
// conferência de saldo roda antes de cada chamada da plataforma.
/** Issue #7: junto do total, a entrada, a saída e o modelo (o custo por empresa sai deles). */
export type DetalheDoConsumo = { entrada: number; saida: number; modelo: string; provedor: string };
type AoConsumir = (tokens: number, detalhe?: DetalheDoConsumo) => void;
/** `chaveFalhou`: a conta de IA da própria empresa acabou de falhar (e a chamada ia cair na da plataforma). */
export type AntesDaIa = (o?: { chaveFalhou?: unknown }) => Promise<void>;
let aoConsumir: AoConsumir | null = null;
let antesDaIa: AntesDaIa | null = null;
let chaveDoContexto: () => string | null = () => null;
let empresaDoContexto: () => number | null = () => null;
export function ligarCarteiraDeIa(o: { aoConsumir: AoConsumir; antes: AntesDaIa; chave?: () => string | null; empresa?: () => number | null }): void {
  aoConsumir = o.aoConsumir;
  antesDaIa = o.antes;
  if (o.chave) chaveDoContexto = o.chave;
  if (o.empresa) empresaDoContexto = o.empresa;
}
/**
 * Antes de cada chamada da IA da PLATAFORMA. Lança IaSemSaldo (lib/ia-carteira.ts) quando a empresa
 * da requisição não tem mais créditos, e IaSemConta (melhorias-101) quando é uma empresa cliente:
 * a IA dos clientes sai só pela conta deles.
 */
export async function conferirSaldoDeIa(o?: { chaveFalhou?: unknown }): Promise<void> {
  if (antesDaIa) await antesDaIa(o);
}
/** melhorias-101: a chave de IA da empresa desta requisição (ou da rotina em segundo plano), se ela tiver. */
export function chaveDaEmpresaNoContexto(): string | null {
  try { return chaveDoContexto(); } catch { return null; }
}

// ── Anotar ──────────────────────────────────────────────────────────────────
type Soma = { dia: string; provedor: ProvedorDeIa; modelo: string; origem: OrigemDaIa; chamadas: number; falhas: number; entrada: number; saida: number };
let pendente = new Map<string, Soma>();
type SomaDaEmpresa = { mes: string; ownerId: number; provedor: string; modelo: string; origem: string; chamadas: number; falhas: number; entrada: number; saida: number };
let pendenteEmpresa = new Map<string, SomaDaEmpresa>();

/** Issue #38: grava o consumo por empresa e provedor (chamado junto com o de minuto em minuto). */
export async function gravarConsumoDasEmpresas(): Promise<void> {
  if (!isDatabaseConfigured || !pendenteEmpresa.size) return;
  const lote = pendenteEmpresa;
  pendenteEmpresa = new Map();
  for (const [k, e] of lote) {
    try {
      await pool.query(`INSERT INTO ia_consumo_provedor (owner_id, mes, provedor, modelo, origem, chamadas, falhas, entrada, saida) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT (owner_id, mes, provedor, modelo, origem) DO UPDATE SET chamadas = ia_consumo_provedor.chamadas + EXCLUDED.chamadas,
          falhas = ia_consumo_provedor.falhas + EXCLUDED.falhas, entrada = ia_consumo_provedor.entrada + EXCLUDED.entrada,
          saida = ia_consumo_provedor.saida + EXCLUDED.saida, atualizado_em = now()`,
        [e.ownerId, e.mes, e.provedor, e.modelo, e.origem, e.chamadas, e.falhas, e.entrada, e.saida]);
    } catch (err) {
      const atual = pendenteEmpresa.get(k);
      if (atual) { atual.chamadas += e.chamadas; atual.falhas += e.falhas; atual.entrada += e.entrada; atual.saida += e.saida; } else pendenteEmpresa.set(k, e);
      logger.warn({ msg: limparErro(err) }, "[consumo de IA] o registro por empresa não gravou agora — tento no próximo minuto");
      break;
    }
  }
}

export function anotarIa(o: { provedor: ProvedorDeIa; modelo?: string | null; origem?: OrigemDaIa; tokens?: Tokens | null; ok: boolean; erro?: unknown }): void {
  try {
    const dia = diaBr(Date.now());
    const modelo = String(o.modelo ?? "").slice(0, 80);
    const origem = o.origem ?? "plataforma";
    const k = `${dia}|${o.provedor}|${modelo}|${origem}`;
    let s = pendente.get(k);
    if (!s) { s = { dia, provedor: o.provedor, modelo, origem, chamadas: 0, falhas: 0, entrada: 0, saida: 0 }; pendente.set(k, s); }
    s.chamadas++;
    if (!o.ok) s.falhas++;
    s.entrada += o.tokens?.entrada ?? 0;
    s.saida += o.tokens?.saida ?? 0;
    // Issue #38: o registro por EMPRESA e provedor (a tela Minha IA mostra o consumo do mês por provedor).
    const empresa = (() => { try { return empresaDoContexto(); } catch { return null; } })();
    if (empresa) {
      const ke = `${dia.slice(0, 7)}|${empresa}|${o.provedor}|${modelo}|${origem}`;
      let e = pendenteEmpresa.get(ke);
      if (!e) { e = { mes: dia.slice(0, 7), ownerId: empresa, provedor: o.provedor, modelo, origem, chamadas: 0, falhas: 0, entrada: 0, saida: 0 }; pendenteEmpresa.set(ke, e); }
      e.chamadas++; if (!o.ok) e.falhas++; e.entrada += o.tokens?.entrada ?? 0; e.saida += o.tokens?.saida ?? 0;
    }
    // A luz "IA da plataforma" acompanha só a conta do JOE: a chave sem
    // crédito de um cliente não é um problema da plataforma.
    if (origem === "plataforma" && o.ok && aoConsumir) {
      const total = (o.tokens?.entrada ?? 0) + (o.tokens?.saida ?? 0);
      if (total > 0) aoConsumir(total, { entrada: o.tokens?.entrada ?? 0, saida: o.tokens?.saida ?? 0, modelo, provedor: o.provedor });
    }
    if (origem === "plataforma") {
      if (o.ok) bater("ia");
      else falhou("ia", o.erro ?? `${NOME_DO_PROVEDOR_DE_IA[o.provedor]} recusou a chamada`);
    }
  } catch { /* anotar nunca derruba a chamada */ }
}

// ── Gravar (de minuto em minuto) ────────────────────────────────────────────
let gravando: Promise<void> | null = null;
export async function gravarConsumoPendente(): Promise<void> {
  if (!isDatabaseConfigured || !pendente.size) return;
  gravando ??= (async () => {
    const lote = pendente;
    pendente = new Map();
    const tocados = new Set<ProvedorDeIa>();
    for (const [k, s] of lote) {
      try {
        await db.insert(iaConsumoTable).values({
          dia: s.dia, provedor: s.provedor, modelo: s.modelo, origem: s.origem,
          chamadas: s.chamadas, falhas: s.falhas, tokensEntrada: s.entrada, tokensSaida: s.saida, atualizadoEm: new Date(),
        }).onConflictDoUpdate({
          target: [iaConsumoTable.dia, iaConsumoTable.provedor, iaConsumoTable.modelo, iaConsumoTable.origem],
          set: {
            chamadas: sql`${iaConsumoTable.chamadas} + ${s.chamadas}`,
            falhas: sql`${iaConsumoTable.falhas} + ${s.falhas}`,
            tokensEntrada: sql`${iaConsumoTable.tokensEntrada} + ${s.entrada}`,
            tokensSaida: sql`${iaConsumoTable.tokensSaida} + ${s.saida}`,
            atualizadoEm: new Date(),
          },
        });
        if (s.origem === "plataforma") tocados.add(s.provedor);
      } catch (err) {
        // Volta para a fila: soma com o que chegou enquanto isso.
        const atual = pendente.get(k);
        if (atual) { atual.chamadas += s.chamadas; atual.falhas += s.falhas; atual.entrada += s.entrada; atual.saida += s.saida; }
        else pendente.set(k, s);
        logger.warn({ msg: limparErro(err) }, "[consumo de IA] não gravou agora — tento no próximo minuto");
        break;
      }
    }
    if (tocados.size) await conferirCotas(tocados).catch(() => undefined);
  })().finally(() => { gravando = null; });
  return gravando;
}

let relogio: NodeJS.Timeout | null = null;
export function iniciarConsumoIa(): void {
  if (relogio) return;
  relogio = setInterval(() => { void gravarConsumoPendente(); void gravarConsumoDasEmpresas(); }, 60_000);
  relogio.unref?.();
}

// ── A cota mensal (só da plataforma) ────────────────────────────────────────
export const PREFIXO_COTA = "cota_ia:";

export async function cotasDeIa(): Promise<Partial<Record<ProvedorDeIa, number>>> {
  const linhas = await ajustesComPrefixo(PREFIXO_COTA);
  const r: Partial<Record<ProvedorDeIa, number>> = {};
  for (const [k, a] of linhas) {
    const p = k.slice(PREFIXO_COTA.length) as ProvedorDeIa;
    const v = Number((a.valor as { tokens?: unknown } | null)?.tokens);
    if ((PROVEDORES_DE_IA as readonly string[]).includes(p) && Number.isFinite(v) && v > 0) r[p] = v;
  }
  return r;
}

async function totalDoMesDaPlataforma(provedor: ProvedorDeIa, agora: Date): Promise<number> {
  const inicio = `${mesBr(agora)}-01`;
  const [r] = await db.select({ t: sql<string>`coalesce(sum(${iaConsumoTable.tokensEntrada} + ${iaConsumoTable.tokensSaida}), 0)` })
    .from(iaConsumoTable)
    .where(and(gte(iaConsumoTable.dia, inicio), sql`${iaConsumoTable.provedor} = ${provedor}`, sql`${iaConsumoTable.origem} = 'plataforma'`));
  return Number(r?.t ?? 0);
}

/** 80% e 100% da cota viram evento na auditoria — uma vez por nível, por mês. */
async function conferirCotas(provedores: Set<ProvedorDeIa>, agora = new Date()): Promise<void> {
  const cotas = await cotasDeIa();
  const mes = mesBr(agora);
  for (const p of provedores) {
    const cota = cotas[p];
    if (!cota) continue;
    const usado = await totalDoMesDaPlataforma(p, agora);
    const { estado, pct } = estadoDaCota(usado, cota);
    const nivel = estado === "critico" ? 100 : estado === "atencao" ? 80 : 0;
    if (!nivel) continue;
    const ja = (await lerAjuste<{ mes?: string; nivel?: number }>(`alerta_cota:${p}`)) ?? {};
    if (ja.mes === mes && (ja.nivel ?? 0) >= nivel) continue;
    await gravarAjuste(`alerta_cota:${p}`, { mes, nivel }, "Sistema");
    await auditarPlataforma({
      evento: nivel === 100 ? "COTA_IA_ESTOURADA" : "COTA_IA_80",
      detalhes: nivel === 100
        ? `${NOME_DO_PROVEDOR_DE_IA[p]}: a cota de ${fmtTokens(cota)} tokens do mês foi atingida (${pct}%). Considere pausar módulos em Ajustes & Chaves ou aumentar a cota.`
        : `${NOME_DO_PROVEDOR_DE_IA[p]}: ${pct}% da cota de ${fmtTokens(cota)} tokens do mês já foi usada.`,
    });
  }
}

export function fmtTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} bi`;
  if (n >= 1e6) return `${(n / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mi`;
  if (n >= 1e3) return `${(n / 1e3).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil`;
  return String(Math.round(n));
}

// ── O retrato do mês, para a tela ───────────────────────────────────────────
type Totais = { chamadas: number; falhas: number; entrada: number; saida: number; total: number };
const zero = (): Totais => ({ chamadas: 0, falhas: 0, entrada: 0, saida: 0, total: 0 });
const somar = (t: Totais, l: { chamadas: number; falhas: number; entrada: number; saida: number }) => {
  t.chamadas += l.chamadas; t.falhas += l.falhas; t.entrada += l.entrada; t.saida += l.saida; t.total += l.entrada + l.saida;
};

export type RetratoDaIa = {
  mes: string;
  dias: string[];
  provedores: Array<{
    provedor: ProvedorDeIa; nome: string;
    plataforma: Totais; empresa: Totais; hoje: Totais;
    porDia: number[]; // tokens da plataforma, dia a dia do mês
    modelos: Array<{ modelo: string; total: number; chamadas: number }>;
    cota: number | null; pct: number | null; estado: string; projecao: number;
  }>;
};

export async function retratoDaIa(agora = new Date()): Promise<RetratoDaIa> {
  await gravarConsumoPendente().catch(() => undefined);
  const mes = mesBr(agora);
  const hoje = diaBr(agora);
  const ultimoDia = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).getUTCDate();
  const dias = Array.from({ length: ultimoDia }, (_, i) => `${mes}-${String(i + 1).padStart(2, "0")}`);
  const linhas = isDatabaseConfigured
    ? await db.select({
        dia: iaConsumoTable.dia, provedor: iaConsumoTable.provedor, modelo: iaConsumoTable.modelo, origem: iaConsumoTable.origem,
        chamadas: iaConsumoTable.chamadas, falhas: iaConsumoTable.falhas, entrada: iaConsumoTable.tokensEntrada, saida: iaConsumoTable.tokensSaida,
      }).from(iaConsumoTable).where(gte(iaConsumoTable.dia, `${mes}-01`))
    : [];
  const cotas = await cotasDeIa().catch(() => ({} as Partial<Record<ProvedorDeIa, number>>));
  const provedores = PROVEDORES_DE_IA.map((p) => {
    const plataforma = zero(), empresa = zero(), hojeT = zero();
    const porDia = dias.map(() => 0);
    const modelos = new Map<string, { total: number; chamadas: number }>();
    for (const l of linhas) {
      if (l.provedor !== p) continue;
      const v = { chamadas: Number(l.chamadas), falhas: Number(l.falhas), entrada: Number(l.entrada), saida: Number(l.saida) };
      somar(l.origem === "empresa" ? empresa : plataforma, v);
      if (l.dia === hoje) somar(hojeT, v);
      if (l.origem !== "empresa") {
        const i = dias.indexOf(l.dia);
        if (i >= 0) porDia[i] += v.entrada + v.saida;
      }
      const m = modelos.get(l.modelo || "—") ?? { total: 0, chamadas: 0 };
      m.total += v.entrada + v.saida; m.chamadas += v.chamadas;
      modelos.set(l.modelo || "—", m);
    }
    const cota = cotas[p] ?? null;
    const { pct, estado } = estadoDaCota(plataforma.total, cota);
    return {
      provedor: p, nome: NOME_DO_PROVEDOR_DE_IA[p], plataforma, empresa, hoje: hojeT, porDia,
      modelos: [...modelos].map(([modelo, m]) => ({ modelo, ...m })).sort((a, b) => b.total - a.total).slice(0, 5),
      cota, pct, estado, projecao: projecaoDoMes(plataforma.total, agora),
    };
  });
  return { mes, dias, provedores };
}

/** Só para os testes. */
export function zerarConsumoPendente(): void {
  pendente = new Map();
}
