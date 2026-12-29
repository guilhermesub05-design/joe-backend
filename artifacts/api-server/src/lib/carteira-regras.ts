// ─────────────────────────────────────────────────────────────────────────────
// Carteira (Farming) — as regras, sem banco: a renovação (o aniversário do
// ganho, ou a data combinada), o engajamento, os sinais de churn e de upsell
// de cada conta (com a frase de cada ponto), o resumo do topo, a leitura do
// que a tela manda e o pedido/leitura do Radar de Upsell & Churn da IA.
// ─────────────────────────────────────────────────────────────────────────────
import { ehSentimento, lerContato } from "./cs-regras.ts";
import { centavosDoTexto } from "./marketing-regras.ts";

export { lerContato };

type Lido<T> = { ok: true; valor: T } | { ok: false; erro: string };
const DATA = /^(\d{4})-(\d{2})-(\d{2})$/;
const DIA = 86_400_000;
const utc = (iso: string) => { const m = DATA.exec(iso)!; return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])); };
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;
export const dataBr = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

export function dataValida(s: string): boolean {
  const m = DATA.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** AAAA-MM-DD mais n meses; o dia que não existe no mês cai no último (31/01 + 1 = 28 ou 29/02). */
export function somarMeses(d: string, n: number): string {
  const [a, m, x] = d.split("-").map(Number) as [number, number, number];
  const alvo = new Date(Date.UTC(a, m - 1 + n, 1));
  const ultimo = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
  return iso(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth(), Math.min(x, ultimo)));
}

/** Dias de `de` até `ate` (negativo quando `ate` já passou). */
export const diasEntreDatas = (de: string, ate: string) => Math.round((utc(ate) - utc(de)) / DIA);

/** Meses completos de casa. */
export function mesesDeCasa(ganhoDia: string, hoje: string): number {
  let n = 0;
  while (somarMeses(ganhoDia, n + 1) <= hoje && n < 1200) n++;
  return n;
}

/** A próxima renovação: a data combinada (mesmo que já tenha passado), ou o próximo aniversário do ganho. */
export function proximaRenovacao(ganhoDia: string, renovacaoEm: string | null, hoje: string): { data: string; automatica: boolean } {
  if (renovacaoEm) return { data: renovacaoEm, automatica: false };
  let k = 1;
  while (somarMeses(ganhoDia, 12 * k) < hoje && k < 100) k++;
  return { data: somarMeses(ganhoDia, 12 * k), automatica: true };
}

export type Engajamento = { nivel: "ativo" | "morno" | "frio"; dias: number | null };
export function engajamento(ultimoContato: Date | null, agora: Date): Engajamento {
  if (!ultimoContato) return { nivel: "frio", dias: null };
  const dias = Math.max(0, Math.floor((agora.getTime() - ultimoContato.getTime()) / DIA));
  return { nivel: dias <= 30 ? "ativo" : dias <= 60 ? "morno" : "frio", dias };
}

export type Sinal = { texto: string; pontos: number };
export type Leitura = {
  risco: { pontos: number; nivel: "alto" | "medio" | "baixo"; sinais: Sinal[] };
  upsell: { pontos: number; nivel: "alta" | "media" | "baixa"; sinais: Sinal[] };
};
export type ContaParaSinais = {
  status: string; sentimento: string | null; mrrCentavos: number; ganhoDia: string;
  renovacao: { data: string; automatica: boolean }; engaj: Engajamento;
  csFase: string | null; csNivel: string | null; csScore: number | null;
};

/** Os sinais de churn e de upsell de uma conta — a conta certa, sem caixa-preta: cada ponto tem a sua frase. */
export function lerSinais(c: ContaParaSinais, hoje: string, medianaMrr: number): Leitura {
  const nada: Leitura = { risco: { pontos: 0, nivel: "baixo", sinais: [] }, upsell: { pontos: 0, nivel: "baixa", sinais: [] } };
  if (c.status !== "ativo") return nada;
  const r: Sinal[] = [];
  if (c.sentimento === "negativo") r.push({ texto: "O cliente está insatisfeito (sentimento negativo).", pontos: 40 });
  else if (c.sentimento === "neutro") r.push({ texto: "O cliente está morno (sentimento neutro).", pontos: 10 });
  if (c.engaj.dias === null) r.push({ texto: "Nenhum contato registrado com o cliente.", pontos: 25 });
  else if (c.engaj.dias > 60) r.push({ texto: `${plural(c.engaj.dias, "dia", "dias")} sem contato.`, pontos: 25 });
  const dr = diasEntreDatas(hoje, c.renovacao.data);
  if (dr < 0) r.push({ texto: `A renovação de ${dataBr(c.renovacao.data)} passou e não foi atualizada.`, pontos: 20 });
  else if (dr <= 45 && (c.engaj.dias === null || c.engaj.dias > 30)) r.push({ texto: `Renova em ${plural(dr, "dia", "dias")} e ninguém falou com ele no último mês.`, pontos: 25 });
  if (c.csNivel === "risco" && c.csFase !== "adocao") r.push({ texto: `Implantação em risco (health ${c.csScore ?? 0}).`, pontos: 20 });
  const rp = Math.min(100, r.reduce((s, x) => s + x.pontos, 0));
  const risco = { pontos: rp, nivel: (rp >= 50 ? "alto" : rp >= 25 ? "medio" : "baixo") as Leitura["risco"]["nivel"], sinais: r };
  // Issue #35: uma régua só — conta em risco ou em atenção não é oportunidade de upsell (nunca churn e upsell juntos).
  if (risco.nivel !== "baixo") return { risco, upsell: nada.upsell };
  const u: Sinal[] = [];
  if (c.sentimento === "positivo") u.push({ texto: "Cliente satisfeito (sentimento positivo).", pontos: 30 });
  const meses = mesesDeCasa(c.ganhoDia, hoje);
  if (meses >= 6) u.push({ texto: `Cliente há ${plural(meses, "mês", "meses")}.`, pontos: 20 });
  if (c.engaj.dias !== null && c.engaj.dias <= 30) u.push({ texto: c.engaj.dias === 0 ? "Contato em dia (hoje)." : `Contato em dia (há ${plural(c.engaj.dias, "dia", "dias")}).`, pontos: 20 });
  if (medianaMrr > 0 && c.mrrCentavos < medianaMrr) u.push({ texto: "MRR abaixo da mediana da carteira: espaço para crescer.", pontos: 20 });
  if (c.csFase === "adocao") u.push({ texto: "Implantação concluída: o cliente já usa sozinho.", pontos: 10 });
  const up = Math.min(100, u.reduce((s, x) => s + x.pontos, 0));
  return { risco, upsell: { pontos: up, nivel: up >= 60 ? "alta" : up >= 40 ? "media" : "baixa", sinais: u } };
}

/**
 * Issue #35: a régua única de risco (a mesma da Implantação, lib/cs-regras.ts): Saudável, Atenção, Em risco.
 * A Carteira mede por pontos de risco (mais é pior); a Implantação, por health score (mais é melhor) — a tela
 * mostra as duas com as mesmas três palavras.
 */
export type NivelDaRegua = "saudavel" | "atencao" | "risco";
export function reguaDoRisco(nivel: Leitura["risco"]["nivel"]): NivelDaRegua {
  return nivel === "alto" ? "risco" : nivel === "medio" ? "atencao" : "saudavel";
}

/**
 * Issue #37: o cliente ainda em implantação tem UMA leitura de risco — a da Implantação (o health score).
 * Antes, a Carteira somava os próprios sinais e o mesmo cliente aparecia "em risco" lá e "em atenção" no quadro.
 */
export function alinharComImplantacao(l: Leitura, nivelDaImplantacao: NivelDaRegua | string | null): Leitura {
  if (!nivelDaImplantacao) return l;
  const nivel: Leitura["risco"]["nivel"] = nivelDaImplantacao === "risco" ? "alto" : nivelDaImplantacao === "atencao" ? "medio" : "baixo";
  const sinais = nivel === "baixo" ? l.risco.sinais : [...l.risco.sinais, { texto: `Em implantação: a saúde do quadro de Implantação manda (${nivelDaImplantacao === "risco" ? "em risco" : "em atenção"}).`, pontos: 0 }];
  return { risco: { ...l.risco, nivel, sinais }, upsell: nivel === "baixo" ? l.upsell : { pontos: 0, nivel: "baixa", sinais: [] } };
}

export function mediana(valores: number[]): number {
  if (!valores.length) return 0;
  const v = [...valores].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m]! : Math.round((v[m - 1]! + v[m]!) / 2);
}

export type AtualizacaoConta = Partial<{
  mrrCentavos: number; responsavelId: number | null; renovacaoEm: string | null; sentimento: "positivo" | "neutro" | "negativo" | null;
  notas: string | null; status: "ativo" | "cancelado"; motivoCancelamento: string | null;
}>;
const vazio = (v: unknown) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

/** O que a tela manda para mudar uma conta: só os campos que vieram. */
export function lerAtualizacaoConta(b: Record<string, unknown>, hoje: string): Lido<AtualizacaoConta> {
  const v: AtualizacaoConta = {};
  if ("mrr" in b) {
    const c = centavosDoTexto(b.mrr);
    if (c === null || c < 0 || c > 1e11) return { ok: false, erro: "MRR inválido." };
    v.mrrCentavos = c;
  }
  if ("responsavel_id" in b) {
    if (vazio(b.responsavel_id) || b.responsavel_id === 0) v.responsavelId = null;
    else {
      const n = Number(b.responsavel_id);
      if (!Number.isInteger(n) || n <= 0) return { ok: false, erro: "Responsável inválido." };
      v.responsavelId = n;
    }
  }
  if ("renovacao_em" in b) {
    if (vazio(b.renovacao_em)) v.renovacaoEm = null;
    else {
      const s = String(b.renovacao_em).trim();
      if (!dataValida(s)) return { ok: false, erro: "Data de renovação inválida." };
      if (Math.abs(Number(s.slice(0, 4)) - Number(hoje.slice(0, 4))) > 10) return { ok: false, erro: "A data de renovação está longe demais de hoje." };
      v.renovacaoEm = s;
    }
  }
  if ("sentimento" in b) {
    if (vazio(b.sentimento)) v.sentimento = null;
    else if (!ehSentimento(b.sentimento)) return { ok: false, erro: "Sentimento desconhecido." };
    else v.sentimento = b.sentimento;
  }
  if ("notas" in b) {
    if (vazio(b.notas)) v.notas = null;
    else {
      const t = String(b.notas).trim();
      if (t.length > 4000) return { ok: false, erro: "As notas passam de 4.000 caracteres." };
      v.notas = t;
    }
  }
  if ("status" in b) {
    if (b.status !== "ativo" && b.status !== "cancelado") return { ok: false, erro: "Status desconhecido." };
    v.status = b.status;
    if (b.status === "cancelado") {
      const m = vazio(b.motivo_cancelamento) ? null : String(b.motivo_cancelamento).trim();
      if (m && m.length > 500) return { ok: false, erro: "O motivo passa de 500 caracteres." };
      v.motivoCancelamento = m;
    }
  }
  if (!Object.keys(v).length) return { ok: false, erro: "Nada para salvar." };
  return { ok: true, valor: v };
}

export type ContaParaResumo = { status: string; mrrCentavos: number; canceladoDia: string | null; renovacao: { data: string }; leitura: Leitura };
/** Os números do topo. `canceladoDia` em AAAA-MM-DD (horário de Brasília). */
export function resumoDaCarteira(contas: ContaParaResumo[], hoje: string) {
  const ativas = contas.filter((c) => c.status === "ativo");
  const renovam = ativas.filter((c) => { const d = diasEntreDatas(hoje, c.renovacao.data); return d >= 0 && d <= 30; });
  const churn = contas.filter((c) => c.status === "cancelado" && c.canceladoDia?.slice(0, 7) === hoje.slice(0, 7));
  const soma = (l: ContaParaResumo[]) => l.reduce((s, c) => s + c.mrrCentavos, 0);
  return {
    mrr_ativo: soma(ativas), clientes_ativos: ativas.length,
    renovacoes_30: { n: renovam.length, mrr: soma(renovam) },
    risco_alto: ativas.filter((c) => c.leitura.risco.nivel === "alto").length,
    risco_medio: ativas.filter((c) => c.leitura.risco.nivel === "medio").length,
    upsell_alta: ativas.filter((c) => c.leitura.upsell.nivel === "alta").length,
    churn_mes: { n: churn.length, mrr: soma(churn) },
  };
}

// ── O Radar de Upsell & Churn (IA) ──────────────────────────────────────────
export const RADAR_SISTEMA = `Você é o JOE Copilot, analista de receita recorrente (Customer Success / Account Management) de uma empresa B2B brasileira.
Recebe a carteira de clientes ativos com fatos e sinais já calculados pelo sistema. Sua tarefa:
1. Escolher os clientes com MAIOR RISCO DE CANCELAMENTO (churn) e dizer, para cada um, o motivo em uma frase e a próxima ação concreta (quem fala, por qual canal, o que propor).
2. Escolher os clientes com MELHOR OPORTUNIDADE DE UPSELL/EXPANSÃO e dizer o motivo e a abordagem.
3. Escrever um resumo de até 3 frases sobre a saúde da carteira.
Regras: use só os fatos recebidos — não invente números, nomes ou produtos; cite o conta_id exato; no máximo 6 clientes em cada lista; um cliente não aparece nas duas listas; português do Brasil, direto, sem jargão.
Responda só com o JSON pedido.`;

export const ESQUEMA_DO_RADAR = {
  type: "object",
  properties: {
    resumo: { type: "string" },
    churn: { type: "array", items: { type: "object", properties: { conta_id: { type: "integer" }, motivo: { type: "string" }, acao: { type: "string" } }, required: ["conta_id", "motivo", "acao"] } },
    upsell: { type: "array", items: { type: "object", properties: { conta_id: { type: "integer" }, motivo: { type: "string" }, acao: { type: "string" } }, required: ["conta_id", "motivo", "acao"] } },
  },
  required: ["resumo", "churn", "upsell"],
} as const;

export type ContaParaIa = {
  conta_id: number; cliente: string; mrr_reais: number; meses_de_casa: number; dias_sem_contato: number | null;
  renova_em_dias: number; sentimento: string | null; implantacao: string | null; notas: string | null;
  sinais_churn: string[]; sinais_upsell: string[];
};
export function textoDoRadar(contas: ContaParaIa[], hoje: string): string {
  return `Hoje: ${hoje}. Clientes ativos analisados: ${contas.length}.\nCarteira (JSON, um cliente por linha):\n${contas.map((c) => JSON.stringify({ ...c, notas: c.notas ? c.notas.slice(0, 300) : null })).join("\n")}`;
}

export type ItemDoRadar = { conta_id: number; motivo: string; acao: string };
export type Radar = { resumo: string; churn: ItemDoRadar[]; upsell: ItemDoRadar[] };
/** A resposta da IA, conferida: JSON, só contas que existem, sem repetir, textos curtos. */
export function lerRadarDaIa(texto: string, ids: ReadonlySet<number>): Lido<Radar> {
  let j: unknown;
  try {
    const limpo = texto.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
    j = JSON.parse(limpo);
  } catch { return { ok: false, erro: "A IA não devolveu um JSON válido." }; }
  if (!j || typeof j !== "object") return { ok: false, erro: "A IA não devolveu um JSON válido." };
  const o = j as Record<string, unknown>;
  const usados = new Set<number>();
  const lista = (v: unknown): ItemDoRadar[] => (Array.isArray(v) ? v : []).flatMap((x) => {
    const it = x as Record<string, unknown>;
    const id = Number(it?.conta_id);
    const motivo = typeof it?.motivo === "string" ? it.motivo.trim().slice(0, 400) : "";
    const acao = typeof it?.acao === "string" ? it.acao.trim().slice(0, 400) : "";
    if (!ids.has(id) || usados.has(id) || !motivo) return [];
    usados.add(id);
    return [{ conta_id: id, motivo, acao }];
  }).slice(0, 6);
  const churn = lista(o.churn), upsell = lista(o.upsell);
  const resumo = typeof o.resumo === "string" ? o.resumo.trim().slice(0, 800) : "";
  if (!resumo && !churn.length && !upsell.length) return { ok: false, erro: "A IA não trouxe nenhuma análise." };
  return { ok: true, valor: { resumo, churn, upsell } };
}
