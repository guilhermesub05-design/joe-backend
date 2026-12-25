// ─────────────────────────────────────────────────────────────────────────────
// Marketing & Tráfego: as regras (puras, testáveis sem banco)
//
// A conta do portal de Marketing é simples e não pode errar:
//   Investimento  o que foi gasto nas campanhas no período (lançado ou importado)
//   CPL           investimento ÷ leads que vieram de campanha (utm_campaign)
//   CAC           investimento ÷ clientes ganhos que vieram de campanha
//   ROAS          receita desses clientes ÷ investimento
// O lead é da campanha cuja utm_campaign é igual à dele (sem diferença de
// maiúsculas). Lead sem UTM é orgânico: entra no total, não no CPL.
//
// O CSV vem do Google Ads ou do Meta Ads, em português ou em inglês, com
// vírgula ou ponto decimal, com linhas de título antes do cabeçalho e linhas
// de total no fim: tudo isso é lido aqui.
// ─────────────────────────────────────────────────────────────────────────────
import { lerData, somarDias, type Lido } from "./financeiro-regras.ts";

export const CANAIS = {
  google_ads: { nome: "Google Ads", source: "google" },
  meta_ads: { nome: "Meta Ads", source: "facebook" },
  linkedin_ads: { nome: "LinkedIn Ads", source: "linkedin" },
  tiktok_ads: { nome: "TikTok Ads", source: "tiktok" },
  outro: { nome: "Outro", source: "" },
} as const;
export type Canal = keyof typeof CANAIS;
export const ehCanal = (v: unknown): v is Canal => typeof v === "string" && Object.prototype.hasOwnProperty.call(CANAIS, v);

const ok = <T>(valor: T): Lido<T> => ({ ok: true, valor });
const erro = <T = never>(m: string): Lido<T> => ({ ok: false, erro: m });
const limpo = (v: unknown) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();

export const MAX_NOME_CAMPANHA = 120;
export const MAX_UTM = 120;

/** "Black Friday — Leads 2026" → "black-friday-leads-2026": a utm_campaign sugerida a partir do nome. */
export function slugUtm(texto: unknown): string {
  return limpo(texto).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
}

/** Uma UTM como fica guardada: minúsculas, sem espaço sobrando; vazia = null. */
export function lerUtm(v: unknown): string | null {
  const s = limpo(v).toLowerCase().slice(0, MAX_UTM);
  return s ? s : null;
}

export type CampanhaLida = { nome: string; canal: Canal; utmCampaign: string; ativa: boolean };
export function lerCampanha(b: Record<string, unknown>, atual?: CampanhaLida): Lido<CampanhaLida> {
  const nome = b.nome !== undefined ? limpo(b.nome) : atual?.nome ?? "";
  if (!nome) return erro("Dê um nome para a campanha (ex.: Black Friday — Google).");
  if (nome.length > MAX_NOME_CAMPANHA) return erro(`O nome passa de ${MAX_NOME_CAMPANHA} caracteres.`);
  const canal = b.canal !== undefined ? b.canal : atual?.canal ?? "outro";
  if (!ehCanal(canal)) return erro("Canal desconhecido: use Google Ads, Meta Ads, LinkedIn Ads, TikTok Ads ou Outro.");
  const bruto = b.utm_campaign !== undefined ? b.utm_campaign : atual?.utmCampaign;
  const utm = bruto !== undefined && limpo(bruto) !== "" ? lerUtm(bruto)! : slugUtm(nome);
  if (!utm) return erro("A utm_campaign ficou vazia: use letras ou números.");
  const ativa = b.ativa !== undefined ? b.ativa !== false && b.ativa !== "false" : atual?.ativa ?? true;
  return ok({ nome, canal, utmCampaign: utm, ativa });
}

/** "1.234,56", "1,234.56", "R$ 1234.5", "12,5" → centavos; null se não der para ler. */
export function centavosDoTexto(v: unknown): number | null {
  let s = String(v ?? "").replace(/[^\d.,-]/g, "");
  if (!s || !/\d/.test(s)) return null;
  const neg = s.startsWith("-");
  s = s.replace(/-/g, "");
  const ultPonto = s.lastIndexOf("."), ultVirg = s.lastIndexOf(",");
  let inteiro = s, frac = "";
  const separaEm = (i: number) => { inteiro = s.slice(0, i); frac = s.slice(i + 1); };
  if (ultPonto >= 0 && ultVirg >= 0) separaEm(Math.max(ultPonto, ultVirg));
  else if (ultVirg >= 0 || ultPonto >= 0) {
    const i = Math.max(ultPonto, ultVirg), sep = s[i]!;
    const depois = s.slice(i + 1);
    const vezes = s.split(sep).length - 1;
    // Um separador com 1 ou 2 dígitos depois é decimal ("12,5", "99.90"); com 3, ou repetido, é milhar.
    if (vezes === 1 && depois.length > 0 && depois.length <= 2) separaEm(i);
  }
  inteiro = inteiro.replace(/[.,]/g, "");
  if (!/^\d*$/.test(inteiro) || !/^\d*$/.test(frac) || (!inteiro && !frac)) return null;
  const c = Number(inteiro || "0") * 100 + Number((frac + "00").slice(0, 2)) + (frac.length > 2 && Number(frac[2]) >= 5 ? 1 : 0);
  if (!Number.isSafeInteger(c)) return null;
  return neg ? -c : c;
}

const MESES_PT: Record<string, number> = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };
const MESES_EN: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function dataReal(a: number, m: number, d: number): string | null {
  if (a < 2000 || a > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(a, m - 1, d));
  return t.getUTCMonth() === m - 1 ? `${a}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null;
}
/** "2026-10-01", "01/10/2026", "1 de out. de 2026", "Oct 1, 2026" → "2026-10-01". */
export function dataDoCsv(v: unknown, ingles = false): string | null {
  const s = limpo(v).toLowerCase();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return dataReal(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) {
    const [a, b, ano] = [+m[1]!, +m[2]!, +m[3]!];
    return (ingles && a <= 12 ? dataReal(ano, a, b) : null) ?? dataReal(ano, b, a) ?? dataReal(ano, a, b);
  }
  m = /^(\d{1,2})\s+de\s+([a-zç]{3})[a-zç.]*\s+de\s+(\d{4})$/.exec(s);
  if (m && MESES_PT[m[2]!]) return dataReal(+m[3]!, MESES_PT[m[2]!]!, +m[1]!);
  m = /^([a-z]{3})[a-z.]*\s+(\d{1,2}),?\s+(\d{4})$/.exec(s);
  if (m && MESES_EN[m[1]!]) return dataReal(+m[3]!, MESES_EN[m[1]!]!, +m[2]!);
  return null;
}

/** As linhas de um CSV (aspas, aspas dobradas, quebra de linha dentro de aspas), com o separador mais provável. */
export function linhasDoCsv(texto: string): string[][] {
  const t = texto.replace(/^﻿/, "");
  const amostra = t.split(/\r?\n/).slice(0, 12).join("\n");
  const conta = (c: string) => (amostra.match(new RegExp(c === "\t" ? "\t" : `\\${c}`, "g")) ?? []).length;
  const sep = [",", ";", "\t"].sort((a, b) => conta(b) - conta(a))[0]!;
  const linhas: string[][] = [];
  let linha: string[] = [], campo = "", aspas = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (aspas) {
      if (c === '"') { if (t[i + 1] === '"') { campo += '"'; i++; } else aspas = false; }
      else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === sep) { linha.push(campo); campo = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      linha.push(campo); campo = "";
      if (linha.some((x) => x.trim() !== "")) linhas.push(linha);
      linha = [];
    } else campo += c;
  }
  linha.push(campo);
  if (linha.some((x) => x.trim() !== "")) linhas.push(linha);
  return linhas;
}

const sem = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const ALIAS = {
  campanha: ["campanha", "campaign", "nome da campanha", "campaign name", "campaign_name"],
  data: ["dia", "day", "data", "date", "inicio dos relatorios", "reporting starts", "inicio do relatorio"],
  custo: ["custo", "cost", "valor usado (brl)", "amount spent (brl)", "valor usado", "amount spent", "gasto", "spend", "investimento"],
} as const;
const INGLES = new Set(["campaign", "campaign name", "day", "date", "cost", "amount spent (brl)", "amount spent", "spend", "reporting starts"]);

export type LinhaDeGasto = { campanha: string; data: string; centavos: number };
export type CsvLido = { linhas: LinhaDeGasto[]; ignoradas: number; colunas: { campanha: string; data: string | null; custo: string }; canalProvavel: Canal | null };

/**
 * Lê o CSV de gastos. `dataPadrao` é o dia para quando o arquivo não tem a
 * coluna de dia (o Meta exporta assim quando não se escolhe "por dia").
 * Linhas de total, sem campanha ou sem valor são puladas (e contadas).
 */
export function lerCsvDeAnuncios(texto: string, dataPadrao: string | null): Lido<CsvLido> {
  if (!texto || !texto.trim()) return erro("O arquivo está vazio.");
  if (texto.length > 5_000_000) return erro("O arquivo passa de 5 MB: exporte um período menor.");
  const linhas = linhasDoCsv(texto);
  let cab = -1, iC = -1, iD = -1, iV = -1;
  for (let i = 0; i < Math.min(linhas.length, 15) && cab < 0; i++) {
    const n = linhas[i]!.map((x) => sem(x));
    const acha = (lista: readonly string[]) => n.findIndex((x) => lista.includes(x));
    const c = acha(ALIAS.campanha), v = acha(ALIAS.custo);
    if (c >= 0 && v >= 0) { cab = i; iC = c; iV = v; iD = acha(ALIAS.data); }
  }
  if (cab < 0) return erro("Não achei as colunas de campanha e de custo. Exporte o relatório de campanhas com as colunas Campanha, Dia e Custo (Google Ads) ou Nome da campanha, Dia e Valor usado (Meta Ads).");
  if (iD < 0 && !dataPadrao) return erro("O arquivo não tem a coluna de dia: escolha em que dia lançar o gasto.");
  const nomes = linhas[cab]!;
  const ingles = nomes.some((x) => INGLES.has(sem(x)));
  const somado = new Map<string, LinhaDeGasto>();
  let ignoradas = 0;
  for (const l of linhas.slice(cab + 1)) {
    const campanha = limpo(l[iC]);
    const centavos = centavosDoTexto(l[iV]);
    const data = iD >= 0 ? dataDoCsv(l[iD], ingles) : dataPadrao;
    if (!campanha || /^total\b/i.test(sem(campanha)) || /^--$/.test(campanha) || centavos === null || centavos < 0 || !data) { ignoradas++; continue; }
    if (campanha.length > MAX_NOME_CAMPANHA) { ignoradas++; continue; }
    // A mesma campanha no mesmo dia em duas linhas (anúncios, conjuntos): soma.
    const k = `${campanha}\u0000${data}`;
    const x = somado.get(k);
    if (x) x.centavos += centavos; else somado.set(k, { campanha, data, centavos });
  }
  const textoCab = nomes.map(sem).join(" ");
  const canalProvavel: Canal | null = /valor usado|amount spent|inicio dos relatorios|reporting starts/.test(textoCab) ? "meta_ads" : /custo|cost/.test(textoCab) ? "google_ads" : null;
  return ok({
    linhas: [...somado.values()].sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : a.campanha.localeCompare(b.campanha, "pt-BR"))),
    ignoradas,
    colunas: { campanha: nomes[iC]!, data: iD >= 0 ? nomes[iD]! : null, custo: nomes[iV]! },
    canalProvavel,
  });
}

// ── O gasto lançado à mão ───────────────────────────────────────────────────
export function lerGasto(b: Record<string, unknown>, hoje: string): Lido<{ campanhaId: number; data: string; centavos: number }> {
  const id = Number(b.campanha_id);
  if (!Number.isSafeInteger(id) || id <= 0) return erro("Escolha a campanha.");
  const d = lerData(b.data, "Data do gasto");
  if (!d.ok) return d;
  const data = d.valor ?? hoje;
  if (data > hoje) return erro("O gasto não pode ser de um dia que ainda não chegou.");
  if (data < "2000-01-01") return erro("Data do gasto inválida.");
  const c = centavosDoTexto(b.valor);
  if (c === null || c <= 0) return erro("Informe quanto foi gasto (ex.: 350,00).");
  if (c > 99_999_999_999) return erro("Valor alto demais para um dia de campanha.");
  return ok({ campanhaId: id, data, centavos: c });
}

// ── O período do painel ─────────────────────────────────────────────────────
export function lerPeriodo(q: Record<string, unknown>, hoje: string): Lido<{ de: string; ate: string }> {
  const de = lerData(q.de, "Data inicial"); if (!de.ok) return de;
  const ate = lerData(q.ate, "Data final"); if (!ate.ok) return ate;
  const fim = ate.valor ?? hoje;
  const ini = de.valor ?? `${fim.slice(0, 7)}-01`;
  if (ini > fim) return erro("A data inicial é depois da final.");
  if (somarDias(ini, 366) < fim) return erro("Escolha um período de até um ano.");
  return ok({ de: ini, ate: fim });
}

// ── O resumo (os quatro números e a tabela de campanhas) ────────────────────
export type NumerosDaCampanha = { investimento: number; leads: number; ganhos: number; receita: number };
const div = (a: number, b: number) => (b > 0 ? Math.round(a / b) : null);
/** CPL, CAC e ROAS de um conjunto de números (ROAS em centésimos: 350 = 3,50×). */
export function indicadores(n: NumerosDaCampanha) {
  return {
    ...n,
    cpl: div(n.investimento, n.leads),
    cac: div(n.investimento, n.ganhos),
    roas_centesimos: n.investimento > 0 ? Math.round((n.receita * 100) / n.investimento) : null,
  };
}

// ── A captura do site ───────────────────────────────────────────────────────
export type LeadDaCaptura = {
  nome: string; empresa: string; email: string | null; telefone: string | null; mensagem: string | null;
  utmSource: string | null; utmMedium: string | null; utmCampaign: string | null; utmContent: string | null; utmTerm: string | null;
};
const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/;
export function lerLeadDaCaptura(b: Record<string, unknown>): Lido<LeadDaCaptura> {
  const nome = limpo(b.nome).slice(0, 120);
  if (!nome) return erro("Informe o nome.");
  const email = limpo(b.email).toLowerCase().slice(0, 160) || null;
  if (email && !RE_EMAIL.test(email)) return erro("E-mail inválido.");
  const tel = limpo(b.telefone).replace(/[^\d+()\s-]/g, "").slice(0, 30) || null;
  if (!email && !tel) return erro("Informe um e-mail ou um telefone para o contato.");
  const empresa = limpo(b.empresa).slice(0, 160) || nome;
  const mensagem = limpo(b.mensagem).slice(0, 2000) || null;
  return ok({
    nome, empresa, email, telefone: tel, mensagem,
    utmSource: lerUtm(b.utm_source), utmMedium: lerUtm(b.utm_medium), utmCampaign: lerUtm(b.utm_campaign),
    utmContent: lerUtm(b.utm_content), utmTerm: lerUtm(b.utm_term),
  });
}

/** O link com UTM (o gerador do portal): a página + source, medium, campaign. */
export function linkComUtm(url: string, utm: { source: string; medium: string; campaign: string; content?: string; term?: string }): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const pares: [string, string | undefined][] = [["utm_source", utm.source], ["utm_medium", utm.medium], ["utm_campaign", utm.campaign], ["utm_content", utm.content], ["utm_term", utm.term]];
  for (const [k, v] of pares) { const x = lerUtm(v); if (x) u.searchParams.set(k, x); }
  return u.toString();
}
