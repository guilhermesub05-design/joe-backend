// ─────────────────────────────────────────────────────────────────────────────
// O Hub Financeiro: as REGRAS, sem banco
//
// Caixa, recebedores (fornecedores e parceiros), o split de um recebimento e
// as contas a pagar e a receber. Este arquivo não fala com o banco nem com o
// Express — pelo mesmo motivo de precificacao-regras.ts: a conta de dinheiro é
// a peça que não pode errar em silêncio, e o navegador (fin.js) faz a MESMA
// conta enquanto a pessoa digita. Duas cópias de uma regra só são aceitáveis
// quando um teste compara as duas em milhares de casos
// (matriz/financeiro-paridade.mjs).
//
// DINHEIRO EM CENTAVOS, PERCENTUAL EM PONTOS-BASE
//
// R$ 5.000,00 é 500000; 40% é 4000. Nenhum float passa perto de um valor: a
// fatia de um percentual é arredondada UMA vez, ao centavo (metade para cima),
// e o que a empresa retém é o que sobra — por subtração. É isso que faz o
// "retém + parceiros + banco = valor bruto" fechar em todo caso, inclusive com
// três parceiros de 33,33%. E o arredondamento nunca inventa dinheiro: se as
// fatias arredondadas somam um centavo a mais que os percentuais somados
// (50% + 50% de R$ 100,01), o centavo sai de uma delas (R$ 50,01 + R$ 50,00).
//
// O SPLIT, NAS PALAVRAS DE QUEM USA
//
//   fatia      o que cabe ao parceiro (40% de R$ 5.000 = R$ 2.000)
//   taxa       o que o banco cobra para transferir (TED, PIX, gateway)
//   quem       quem absorve a taxa: "parceiro" (sai da fatia dele) ou
//              "empresa" (o parceiro recebe a fatia inteira)
//   líquido    o que o parceiro recebe de fato
//   retido     valor bruto − líquidos − taxas: o que fica com a empresa
//
// O exemplo do pedido: R$ 5.000, Fábrica 40%, TED de R$ 5 descontado do
// parceiro → a empresa retém R$ 3.000,00, a Fábrica recebe R$ 1.995,00, o
// banco leva R$ 5,00.
//
// DATAS SEM HORA, NO CALENDÁRIO DE BRASÍLIA
//
// Vencimento e pagamento são dias ("2026-10-17"), não instantes. O "hoje" é o
// de Brasília — o servidor roda em UTC e, das 21h à meia-noite, o dia dele já
// é amanhã.
//
// O CNPJ ALFANUMÉRICO
//
// Desde julho de 2026 a Receita atribui CNPJs com letras nas 12 primeiras
// posições (os dois dígitos verificadores continuam números). O cálculo do
// dígito é o mesmo de sempre, com o valor de cada caractere = código ASCII − 48
// (0–9 valem 0–9; A–Z valem 17–42). Os CNPJs só de números continuam válidos.
// ─────────────────────────────────────────────────────────────────────────────
import { lerDecimal, lerCentavos, lerPontos, reais, porcento, MAX_CENTAVOS, CEM } from "./precificacao-regras.ts";

export { reais, porcento, MAX_CENTAVOS, CEM };

/** Resultado de uma leitura: o valor, ou a frase que explica o que corrigir. */
export type Lido<T> = { ok: true; valor: T } | { ok: false; erro: string };
const ok = <T>(valor: T): Lido<T> => ({ ok: true, valor });
const erro = <T = never>(mensagem: string): Lido<T> => ({ ok: false, erro: mensagem });

export const MAX_LINHAS_SPLIT = 20;
export const MAX_DESCRICAO = 140;
export const MAX_CATEGORIA = 40;
export const MAX_NOME = 80;
export const MAX_RAZAO = 120;

const texto = (v: unknown): string => (v === undefined || v === null ? "" : String(v)).replace(/\s+/g, " ").trim();

// ── Datas ───────────────────────────────────────────────────────────────────
const FUSO = "America/Sao_Paulo";

/** O dia de hoje em Brasília, "AAAA-MM-DD". */
export function hojeEmBrasilia(agora: Date = new Date()): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(agora);
  const v = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${v("year")}-${v("month")}-${v("day")}`;
}

function dataReal(a: number, m: number, d: number): string | null {
  if (a < 2000 || a > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const x = new Date(Date.UTC(a, m - 1, d));
  if (x.getUTCFullYear() !== a || x.getUTCMonth() !== m - 1 || x.getUTCDate() !== d) return null;
  return `${a}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** "2026-10-17" ou "17/10/2026" → "2026-10-17". Vazio → null. Data que não existe → erro. */
export function lerData(v: unknown, rotulo = "Data"): Lido<string | null> {
  const s = texto(v);
  if (s === "") return ok(null);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const br = iso ? null : /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  const d = iso ? dataReal(+iso[1]!, +iso[2]!, +iso[3]!) : br ? dataReal(+br[3]!, +br[2]!, +br[1]!) : null;
  return d ? ok(d) : erro(`${rotulo} inválida: use o formato DD/MM/AAAA.`);
}

/** Soma dias a uma data "AAAA-MM-DD". */
export function somarDias(data: string, dias: number): string {
  const [a, m, d] = data.split("-").map(Number) as [number, number, number];
  const x = new Date(Date.UTC(a, m - 1, d + dias));
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, "0")}-${String(x.getUTCDate()).padStart(2, "0")}`;
}

/** Diferença em dias (b − a) entre duas datas "AAAA-MM-DD". */
export function diasEntre(a: string, b: string): number {
  const t = (s: string) => { const [x, y, z] = s.split("-").map(Number) as [number, number, number]; return Date.UTC(x, y - 1, z); };
  return Math.round((t(b) - t(a)) / 86_400_000);
}

export const mesDe = (data: string): string => data.slice(0, 7);
export const primeiroDia = (ym: string): string => `${ym}-01`;
export function ultimoDia(ym: string): string {
  const [a, m] = ym.split("-").map(Number) as [number, number];
  return `${ym}-${String(new Date(Date.UTC(a, m, 0)).getUTCDate()).padStart(2, "0")}`;
}
export function somarMeses(ym: string, n: number): string {
  const [a, m] = ym.split("-").map(Number) as [number, number];
  const t = a * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}
/** Os `n` meses que terminam em `ym` (inclusive), do mais antigo ao mais novo. */
export function mesesAte(ym: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => somarMeses(ym, i - n + 1));
}
/** "AAAA-MM" válido entre 2000 e 2100; vazio → o padrão. */
export function lerMes(v: unknown, padrao: string): Lido<string> {
  const s = texto(v);
  if (s === "") return ok(padrao);
  const m = /^(\d{4})-(\d{2})$/.exec(s);
  if (!m || +m[1]! < 2000 || +m[1]! > 2100 || +m[2]! < 1 || +m[2]! > 12) return erro("Mês inválido: use AAAA-MM.");
  return ok(s);
}

const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
/** "outubro de 2026". */
export function nomeDoMes(ym: string): string {
  const [a, m] = ym.split("-").map(Number) as [number, number];
  return `${MESES[m - 1]} de ${a}`;
}
/** O rótulo curto do eixo: "out"; com o ano quando é outro que o da referência: "dez/25". */
export function rotuloDoMes(ym: string, referencia: string = ym): string {
  const [a, m] = ym.split("-").map(Number) as [number, number];
  const curto = MESES[m - 1]!.slice(0, 3);
  return ym.slice(0, 4) === referencia.slice(0, 4) ? curto : `${curto}/${String(a).slice(2)}`;
}
/** "2026-10-17" → "17/10/2026". */
export function dataBr(data: string | null | undefined): string {
  if (!data) return "—";
  const [a, m, d] = data.split("-");
  return `${d}/${m}/${a}`;
}

// ── CNPJ (numérico e alfanumérico) e CPF ────────────────────────────────────
export type TipoDocumento = "cpf" | "cnpj";

/** Só letras maiúsculas e números: "12.abc.345/01de-35" → "12ABC34501DE35". */
export function limparDocumento(v: unknown): string {
  return (v === undefined || v === null ? "" : String(v)).toUpperCase().replace(/[^0-9A-Z]/g, "");
}

const PESOS_CNPJ_1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
const PESOS_CNPJ_2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
function digitoCnpj(base: string, pesos: readonly number[]): number {
  let soma = 0;
  for (let i = 0; i < pesos.length; i++) soma += (base.charCodeAt(i) - 48) * pesos[i]!;
  const resto = soma % 11;
  return resto < 2 ? 0 : 11 - resto;
}
/** Os dois dígitos verificadores de uma base de 12 caracteres. */
export function dvCnpj(base12: string): string {
  const d1 = digitoCnpj(base12, PESOS_CNPJ_1);
  const d2 = digitoCnpj(base12 + d1, PESOS_CNPJ_2);
  return `${d1}${d2}`;
}
export function cnpjValido(d: string): boolean {
  if (!/^[0-9A-Z]{12}\d{2}$/.test(d)) return false;
  if (/^(.)\1{13}$/.test(d)) return false;
  return dvCnpj(d.slice(0, 12)) === d.slice(12);
}
export function cpfValido(d: string): boolean {
  if (!/^\d{11}$/.test(d) || /^(\d)\1{10}$/.test(d)) return false;
  const dv = (n: number) => {
    let soma = 0;
    for (let i = 0; i < n; i++) soma += Number(d[i]) * (n + 1 - i);
    const r = (soma * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return dv(9) === Number(d[9]) && dv(10) === Number(d[10]);
}

/** O CNPJ (14) ou o CPF (11) de um recebedor. Vazio → null. */
export function lerDocumento(v: unknown): Lido<{ tipo: TipoDocumento; numero: string } | null> {
  const d = limparDocumento(v);
  if (d === "") return ok(null);
  if (/^\d{11}$/.test(d)) return cpfValido(d) ? ok({ tipo: "cpf", numero: d }) : erro("CPF inválido: confira os números — os dois últimos não batem com os primeiros.");
  if (d.length === 14) {
    if (!/^[0-9A-Z]{12}\d{2}$/.test(d)) return erro("CNPJ inválido: os dois últimos caracteres (os dígitos verificadores) são sempre números.");
    return cnpjValido(d) ? ok({ tipo: "cnpj", numero: d }) : erro("CNPJ inválido: confira os caracteres — os dois últimos não batem com os primeiros.");
  }
  return erro("Documento incompleto: o CNPJ tem 14 caracteres e o CPF, 11 números.");
}

/** "12345678000195" → "12.345.678/0001-95"; "12345678909" → "123.456.789-09". */
export function formatarDocumento(numero: string): string {
  const d = limparDocumento(numero);
  if (d.length === 11) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
  if (d.length === 14) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
  return d;
}

// ── A chave PIX ─────────────────────────────────────────────────────────────
export type TipoPix = "cnpj" | "cpf" | "email" | "telefone" | "aleatoria";
export const TIPOS_PIX: Readonly<Record<TipoPix, string>> = {
  cnpj: "CNPJ", cpf: "CPF", email: "E-mail", telefone: "Celular", aleatoria: "Chave aleatória",
};
export function ehTipoPix(v: unknown): v is TipoPix {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(TIPOS_PIX, v);
}
/** Os DDDs que a Anatel atribui. */
export const DDDS: ReadonlySet<number> = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38,
  41, 42, 43, 44, 45, 46, 47, 48, 49, 51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69,
  71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92, 93, 94, 95, 96, 97, 98, 99,
]);
const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/;
const RE_EVP = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** O celular como chave PIX: "+55" + DDD + 9 + oito números. */
function celularDaChave(bruto: string): string | null {
  let n = bruto.replace(/\D/g, "");
  if (n.length === 13 && n.startsWith("55")) n = n.slice(2);
  if (n.length !== 11 || !DDDS.has(Number(n.slice(0, 2))) || n[2] !== "9") return null;
  return `+55${n}`;
}
function aleatoriaDaChave(bruto: string): string | null {
  let s = bruto.trim().toLowerCase();
  if (/^[0-9a-f]{32}$/.test(s)) s = `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
  return RE_EVP.test(s) ? s : null;
}

/** O tipo provável de uma chave colada (para preencher o seletor). */
export function tipoProvavelDaChave(v: unknown): TipoPix | null {
  const s = texto(v);
  if (s === "") return null;
  if (s.includes("@")) return "email";
  if (aleatoriaDaChave(s)) return "aleatoria";
  if (s.startsWith("+")) return "telefone";
  const d = limparDocumento(s);
  if (d.length === 14) return "cnpj";
  if (/^\d{11}$/.test(d)) return cpfValido(d) ? "cpf" : celularDaChave(d) ? "telefone" : "cpf";
  if (/^\d{10,13}$/.test(d)) return "telefone";
  return null;
}

/** A chave PIX normalizada (a forma que se cola no app do banco). Sem chave → null. */
export function lerPix(tipo: unknown, chave: unknown): Lido<{ tipo: TipoPix; chave: string } | null> {
  const s = texto(chave);
  if (s === "") return ok(null);
  const t = ehTipoPix(tipo) ? tipo : tipoProvavelDaChave(s);
  if (!t) return erro("Escolha o tipo da chave PIX: CNPJ, CPF, e-mail, celular ou chave aleatória.");
  switch (t) {
    case "cnpj": {
      const d = limparDocumento(s);
      return cnpjValido(d) ? ok({ tipo: t, chave: d }) : erro("Chave PIX: o CNPJ não é válido.");
    }
    case "cpf": {
      const d = limparDocumento(s);
      return cpfValido(d) ? ok({ tipo: t, chave: d }) : erro("Chave PIX: o CPF não é válido.");
    }
    case "email": {
      const e = s.toLowerCase();
      if (e.length > 77) return erro("Chave PIX: o e-mail passa de 77 caracteres, o limite do PIX.");
      return RE_EMAIL.test(e) ? ok({ tipo: t, chave: e }) : erro("Chave PIX: o e-mail não está completo (ex.: financeiro@fabrica.com.br).");
    }
    case "telefone": {
      const c = celularDaChave(s);
      return c ? ok({ tipo: t, chave: c }) : erro("Chave PIX: informe o celular com DDD (ex.: (11) 98765-4321).");
    }
    case "aleatoria": {
      const a = aleatoriaDaChave(s);
      return a ? ok({ tipo: t, chave: a }) : erro("Chave PIX: a chave aleatória tem 32 letras e números, no formato 8-4-4-4-12.");
    }
  }
}

/** Como a chave aparece na tela. */
export function formatarPix(tipo: TipoPix, chave: string): string {
  if (tipo === "cnpj" || tipo === "cpf") return formatarDocumento(chave);
  if (tipo === "telefone" && /^\+55\d{11}$/.test(chave)) return `+55 (${chave.slice(3, 5)}) ${chave.slice(5, 10)}-${chave.slice(10)}`;
  return chave;
}

// ── Dados bancários (para TED) ──────────────────────────────────────────────
export type TipoConta = "corrente" | "poupanca" | "pagamento";
export const TIPOS_CONTA: Readonly<Record<TipoConta, string>> = { corrente: "Conta corrente", poupanca: "Poupança", pagamento: "Conta de pagamento" };
const SIGLA_CONTA: Readonly<Record<TipoConta, string>> = { corrente: "CC", poupanca: "Poup.", pagamento: "CP" };
export type DadosBancarios = { banco: string; agencia: string; conta: string; tipo: TipoConta };

export function lerBanco(b: { banco?: unknown; agencia?: unknown; conta?: unknown; conta_tipo?: unknown }): Lido<DadosBancarios | null> {
  const banco = texto(b.banco), agencia = texto(b.agencia).replace(/[\s.]/g, "").toUpperCase(), conta = texto(b.conta).replace(/[\s.]/g, "").toUpperCase();
  if (!banco && !agencia && !conta) return ok(null);
  if (banco.length < 2 || banco.length > 60) return erro("Dados bancários: informe o banco (ex.: 341 — Itaú).");
  if (!/^\d{1,5}(-?[0-9X])?$/.test(agencia)) return erro("Dados bancários: a agência tem até 5 números (com o dígito, se houver).");
  if (!/^\d{1,13}(-?[0-9X])?$/.test(conta)) return erro("Dados bancários: a conta tem até 13 números e o dígito (ex.: 12345-6).");
  const tipo: TipoConta = b.conta_tipo === "poupanca" || b.conta_tipo === "pagamento" ? b.conta_tipo : "corrente";
  return ok({ banco, agencia, conta, tipo });
}
/** "341 — Itaú · Ag 1234 · CC 12345-6". */
export function formatarBanco(d: DadosBancarios): string {
  return `${d.banco} · Ag ${d.agencia} · ${SIGLA_CONTA[d.tipo]} ${d.conta}`;
}

// ── O recebedor ─────────────────────────────────────────────────────────────
export type RecebedorLido = {
  nome: string; razaoSocial: string | null;
  documento: { tipo: TipoDocumento; numero: string };
  pix: { tipo: TipoPix; chave: string } | null;
  banco: DadosBancarios | null;
  repassePadrao: number | null;
};

export function lerRecebedor(b: Record<string, unknown>): Lido<RecebedorLido> {
  const nome = texto(b.nome);
  if (!nome) return erro("Informe o nome fantasia do recebedor.");
  if (nome.length > MAX_NOME) return erro(`O nome fantasia passa de ${MAX_NOME} caracteres.`);
  const razao = texto(b.razao_social);
  if (razao.length > MAX_RAZAO) return erro(`A razão social passa de ${MAX_RAZAO} caracteres.`);
  const doc = lerDocumento(b.documento);
  if (!doc.ok) return doc;
  if (!doc.valor) return erro("Informe o CNPJ (ou o CPF) do recebedor: é ele que identifica o parceiro e evita cadastro repetido.");
  const pix = lerPix(b.pix_tipo, b.pix_chave);
  if (!pix.ok) return pix;
  const banco = lerBanco(b);
  if (!banco.ok) return banco;
  let repasse: number | null = null;
  if (b.repasse_padrao !== undefined && b.repasse_padrao !== null && texto(b.repasse_padrao) !== "") {
    const p = lerPontos(b.repasse_padrao);
    if (p === null || Number.isNaN(p) || p <= 0) return erro("O % padrão de repasse fica entre 0,01% e 100% (ou em branco).");
    repasse = p;
  }
  return ok({ nome, razaoSocial: razao || null, documento: doc.valor, pix: pix.valor, banco: banco.valor, repassePadrao: repasse });
}

// ── O split de um recebimento ───────────────────────────────────────────────
export type ModoSplit = "pct" | "fixo";
export type QuemAbsorve = "parceiro" | "empresa";
/** Uma linha como chega da tela: a parte já lida (pontos-base ou centavos), null = vazia, NaN = ilegível. */
export type LinhaDoSplit = { recebedor: number | null; modo: ModoSplit; parte: number | null; taxa: number | null; quem: QuemAbsorve };
export type ProblemaDaLinha = "sem_recebedor" | "sem_parte" | "parte_invalida" | "parte_zero" | "pct_acima" | "taxa_invalida" | "fatia_zero" | "taxa_cobre_fatia";
export type ProblemaDoSplit = "sem_total" | "total_invalido" | "total_zero" | "linhas_demais" | "passou";
export type LinhaCalculada = {
  /** A fatia do parceiro (null quando a linha tem problema). */
  fatia: number | null;
  /** A taxa da transferência (vazia = 0). */
  taxa: number;
  /** O que o parceiro recebe de fato. */
  liquido: number | null;
  /** O que sai do caixa por esta linha: líquido + taxa. */
  saida: number | null;
  problema: ProblemaDaLinha | null;
};
export type Split = {
  total: number | null;
  linhas: LinhaCalculada[];
  somaFatias: number;
  somaLiquido: number;
  somaTaxas: number;
  /** As taxas que a empresa assume (as do parceiro saem da fatia dele). */
  taxasEmpresa: number;
  /** Valor bruto − líquidos − taxas (null sem um total válido). */
  retido: number | null;
  /** Quanto as fatias e taxas passam do valor bruto (0 quando não passam). */
  excesso: number;
  /** As linhas (índices) que perderam o centavo do arredondamento para a soma fechar. */
  ajustadas: number[];
  problema: ProblemaDoSplit | null;
  ok: boolean;
};

/** A parte digitada numa linha: percentual (pontos-base; acima de 100% passa para ser apontado) ou valor fixo (centavos). */
export function lerParte(modo: ModoSplit, v: unknown): number | null {
  if (modo === "pct") {
    const n = lerDecimal(v, 2);
    if (n === null) return null;
    return Number.isNaN(n) || n < 0 ? NaN : n;
  }
  return lerCentavos(v);
}
export const lerTaxa = (v: unknown): number | null => lerCentavos(v);

const meio = (a: bigint, b: bigint): bigint => (2n * a + b) / (2n * b); // a ÷ b, metade para cima (a ≥ 0)

/** Uma linha antes da conta das taxas: a fatia (com o arredondamento) ou o problema. */
type PreLinha = { problema: ProblemaDaLinha | null; taxa: number; fatia: bigint | null; num: bigint | null; resto: bigint; subiu: boolean };

export function calcularSplit(total: number | null, linhas: readonly LinhaDoSplit[]): Split {
  const totalOk = total !== null && !Number.isNaN(total) && total > 0 && total <= MAX_CENTAVOS;
  const T = totalOk ? BigInt(total!) : 0n;
  const C = BigInt(CEM);
  // 1. A fatia de cada linha: o percentual arredondado ao centavo (metade para cima), ou o valor fixo.
  const pre: PreLinha[] = linhas.map((l) => {
    const taxaLida = l.taxa === null ? 0 : l.taxa;
    const vazia = (problema: ProblemaDaLinha | null): PreLinha => ({ problema, taxa: Number.isNaN(taxaLida) ? 0 : taxaLida, fatia: null, num: null, resto: 0n, subiu: false });
    if (l.recebedor === null) return vazia("sem_recebedor");
    if (l.parte === null) return vazia("sem_parte");
    if (Number.isNaN(l.parte)) return vazia("parte_invalida");
    if (l.parte === 0) return vazia("parte_zero");
    if (l.modo === "pct" && l.parte > CEM) return vazia("pct_acima");
    if (Number.isNaN(taxaLida) || taxaLida < 0) return vazia("taxa_invalida");
    if (l.modo === "fixo") return { ...vazia(null), fatia: BigInt(l.parte) };
    if (!totalOk) return vazia(null);
    const num = T * BigInt(l.parte);
    const fatia = meio(num, C);
    return { ...vazia(null), fatia, num, resto: num % C, subiu: fatia * C > num };
  });
  // 2. O centavo que o arredondamento inventa. Arredondar cada fatia sozinha pode
  // somar um centavo a mais que o percentual somado (50% + 50% de R$ 100,01 dariam
  // R$ 50,01 + R$ 50,01 = R$ 100,02). Quando a soma das fatias passa da soma dos
  // percentuais arredondada, o centavo sai de quem foi arredondado para cima com a
  // menor fração (no empate, da linha mais de baixo): R$ 50,01 + R$ 50,00.
  const ajustadas: number[] = [];
  const pcts = pre.map((x, i) => ({ x, i })).filter(({ x }) => x.num !== null);
  if (pcts.length > 1) {
    const teto = meio(pcts.reduce((s, { x }) => s + x.num!, 0n), C);
    let sobra = pcts.reduce((s, { x }) => s + x.fatia!, 0n) - teto;
    if (sobra > 0n) {
      const candidatas = pcts.filter(({ x }) => x.subiu).sort((a, b) => (a.x.resto === b.x.resto ? b.i - a.i : a.x.resto < b.x.resto ? -1 : 1));
      for (const { x, i } of candidatas) {
        if (sobra === 0n) break;
        x.fatia = x.fatia! - 1n; sobra--; ajustadas.push(i);
      }
      ajustadas.sort((a, b) => a - b);
    }
  }
  // 3. A taxa, o que o parceiro recebe e o que sai do caixa.
  let fatias = 0n, liquidos = 0n, taxas = 0n, taxasEmpresa = 0n;
  const calculadas: LinhaCalculada[] = linhas.map((l, i) => {
    const x = pre[i]!;
    const base = { fatia: null, taxa: x.taxa, liquido: null, saida: null };
    if (x.problema !== null) return { ...base, problema: x.problema };
    if (x.fatia === null) return { ...base, problema: null };
    const fatia = x.fatia;
    if (fatia === 0n) return { ...base, problema: "fatia_zero" as const };
    const taxa = BigInt(x.taxa);
    const liquido = l.quem === "parceiro" ? fatia - taxa : fatia;
    if (liquido <= 0n) return { ...base, fatia: Number(fatia), problema: "taxa_cobre_fatia" as const };
    fatias += fatia; liquidos += liquido; taxas += taxa;
    if (l.quem === "empresa") taxasEmpresa += taxa;
    return { fatia: Number(fatia), taxa: x.taxa, liquido: Number(liquido), saida: Number(liquido + taxa), problema: null };
  });

  let problema: ProblemaDoSplit | null = null;
  if (total === null) problema = "sem_total";
  else if (Number.isNaN(total) || total < 0 || total > MAX_CENTAVOS) problema = "total_invalido";
  else if (total === 0) problema = "total_zero";
  else if (linhas.length > MAX_LINHAS_SPLIT) problema = "linhas_demais";
  const retido = totalOk ? T - liquidos - taxas : null;
  const excesso = retido !== null && retido < 0n ? Number(-retido) : 0;
  if (!problema && excesso > 0) problema = "passou";
  const semProblemaNasLinhas = calculadas.every((c) => c.problema === null);
  return {
    total: totalOk ? total : null,
    linhas: calculadas,
    somaFatias: Number(fatias), somaLiquido: Number(liquidos), somaTaxas: Number(taxas), taxasEmpresa: Number(taxasEmpresa),
    retido: retido === null ? null : Number(retido),
    excesso,
    ajustadas,
    problema,
    ok: problema === null && semProblemaNasLinhas,
  };
}

/** A primeira coisa a corrigir, numa frase. `nome(i)` dá o nome do recebedor da linha i. */
export function mensagemDoSplit(s: Split, nome: (i: number) => string): string | null {
  switch (s.problema) {
    case "sem_total": return "Informe o valor total recebido.";
    case "total_invalido": return "O valor total não é um valor válido: informe reais (até R$ 9.999.999.999.999,99).";
    case "total_zero": return "O valor total precisa ser maior que zero.";
    case "linhas_demais": return `Até ${MAX_LINHAS_SPLIT} recebedores por recebimento.`;
    default: break;
  }
  for (let i = 0; i < s.linhas.length; i++) {
    const l = s.linhas[i]!, n = nome(i);
    switch (l.problema) {
      case "sem_recebedor": return `Escolha o recebedor da linha ${i + 1}.`;
      case "sem_parte": return `Informe quanto vai para ${n}.`;
      case "parte_invalida": return `A parte de ${n} não é um valor válido.`;
      case "parte_zero": return `A parte de ${n} precisa ser maior que zero.`;
      case "pct_acima": return `A parte de ${n} passa de 100%.`;
      case "taxa_invalida": return `A taxa de ${n} não é um valor válido.`;
      case "fatia_zero": return `A parte de ${n} dá R$ 0,00 deste valor.`;
      case "taxa_cobre_fatia": return `A taxa de ${n} (${reais(l.taxa)}) cobre a fatia inteira (${reais(l.fatia ?? 0)}): não sobra nada para o parceiro.`;
      default: break;
    }
  }
  if (s.problema === "passou") return `As fatias e as taxas passam do valor recebido em ${reais(s.excesso)}. Reduza as partes ou deixe a taxa com o parceiro.`;
  return null;
}

// ── Lançamentos (contas a pagar e a receber) ────────────────────────────────
export type TipoLancamento = "receita" | "despesa";
export type LancamentoLido = {
  tipo: TipoLancamento; descricao: string; categoria: string | null; valor: number;
  vencimento: string; liquidadoEm: string | null; recebedorId: number | null;
};

/** Um id de registro (inteiro positivo) ou null. */
export function lerId(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = typeof v === "number" ? v : /^\d+$/.test(String(v).trim()) ? Number(String(v).trim()) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : NaN;
}

/** Até quando se aceita um vencimento: dez anos à frente. */
export const limiteDoVencimento = (hoje: string): string => somarDias(hoje, 3653);

/**
 * A chave de envio de um cadastro (idempotência, como o Idempotency-Key de um
 * gateway): a tela sorteia uma ao abrir o formulário e manda a mesma em toda
 * tentativa. Se a resposta se perdeu e a pessoa clica de novo, o servidor
 * devolve o que já gravou em vez de gravar duas vezes — um repasse em dobro é
 * um parceiro pago duas vezes. Sem chave, grava normalmente.
 */
export function lerChaveDeEnvio(v: unknown): Lido<string | null> {
  if (v === undefined || v === null || v === "") return ok(null);
  const s = String(v);
  return /^[A-Za-z0-9-]{8,64}$/.test(s) ? ok(s) : erro("Chave de envio inválida.");
}

export function lerLancamento(b: Record<string, unknown>, hoje: string): Lido<LancamentoLido> {
  const tipo = b.tipo === "receita" || b.tipo === "despesa" ? b.tipo : null;
  if (!tipo) return erro("Escolha se é uma saída (despesa) ou uma entrada (receita).");
  const descricao = texto(b.descricao);
  if (!descricao) return erro("Descreva o lançamento (ex.: Conta de luz de outubro).");
  if (descricao.length > MAX_DESCRICAO) return erro(`A descrição passa de ${MAX_DESCRICAO} caracteres.`);
  const categoria = texto(b.categoria);
  if (categoria.length > MAX_CATEGORIA) return erro(`A categoria passa de ${MAX_CATEGORIA} caracteres.`);
  const valor = lerCentavos(b.valor);
  if (valor === null || Number.isNaN(valor) || valor <= 0) return erro("Informe o valor (maior que zero, até R$ 9.999.999.999.999,99).");
  const venc = lerData(b.vencimento, "Data de vencimento");
  if (!venc.ok) return venc;
  if (!venc.valor) return erro("Informe o vencimento.");
  if (venc.valor > limiteDoVencimento(hoje)) return erro("O vencimento fica no máximo dez anos à frente.");
  const liq = lerData(b.liquidado_em, tipo === "despesa" ? "Data do pagamento" : "Data do recebimento");
  if (!liq.ok) return liq;
  if (liq.valor && liq.valor > hoje) return erro(`${tipo === "despesa" ? "A data do pagamento" : "A data do recebimento"} não pode ser depois de hoje.`);
  const rec = lerId(b.recebedor_id);
  if (Number.isNaN(rec)) return erro("Recebedor inválido.");
  return ok({ tipo, descricao, categoria: categoria || null, valor, vencimento: venc.valor, liquidadoEm: liq.valor, recebedorId: rec });
}

/** A data de um pagamento ou recebimento: vazia = hoje; nunca no futuro. */
export function lerDataDaLiquidacao(v: unknown, hoje: string, tipo: TipoLancamento): Lido<string> {
  const d = lerData(v, tipo === "despesa" ? "Data do pagamento" : "Data do recebimento");
  if (!d.ok) return d;
  if (!d.valor) return ok(hoje);
  if (d.valor > hoje) return erro(`${tipo === "despesa" ? "A data do pagamento" : "A data do recebimento"} não pode ser depois de hoje.`);
  return ok(d.valor);
}

/**
 * A taxa de um repasse conferida na hora de pagar. O banco cobrou outra coisa
 * do que se previu no split? A taxa muda aqui — e, se é o parceiro quem a
 * absorve, o que ele recebe muda junto (a fatia dele não muda).
 */
export function liquidacaoDoRepasse(fatia: number, quem: QuemAbsorve, taxa: number | null): Lido<{ valor: number; taxa: number }> {
  const t = taxa === null ? 0 : taxa;
  if (Number.isNaN(t) || t < 0) return erro("A taxa não é um valor válido.");
  const valor = quem === "parceiro" ? fatia - t : fatia;
  if (valor <= 0) return erro(`A taxa (${reais(t)}) cobre a fatia inteira do parceiro (${reais(fatia)}).`);
  return ok({ valor, taxa: t });
}

/** O saldo da conta num dia (o ponto de partida do caixa). Pode ser negativo (cheque especial). */
export function lerSaldoInicial(valor: unknown, data: unknown, hoje: string): Lido<{ valor: number; data: string } | null> {
  const n = lerDecimal(valor, 2);
  if (n === null) return ok(null);
  if (Number.isNaN(n) || Math.abs(n) > MAX_CENTAVOS) return erro("Saldo inválido: informe reais (até R$ 9.999.999.999.999,99; negativo se a conta estava no vermelho).");
  const d = lerData(data, "Data do saldo");
  if (!d.ok) return d;
  if (!d.valor) return erro("Informe o dia desse saldo.");
  if (d.valor > hoje) return erro("A data do saldo não pode ser depois de hoje.");
  return ok({ valor: n, data: d.valor });
}

// ── A situação de um lançamento ─────────────────────────────────────────────
export type Situacao = "pago" | "recebido" | "vencido" | "vence_hoje" | "pendente";
export function situacao(l: { tipo: TipoLancamento; status: string; vencimento: string }, hoje: string): Situacao {
  if (l.status === "liquidado") return l.tipo === "despesa" ? "pago" : "recebido";
  if (l.vencimento < hoje) return "vencido";
  if (l.vencimento === hoje) return "vence_hoje";
  return "pendente";
}

// ── O texto da auditoria ────────────────────────────────────────────────────
/** "Fábrica XYZ 40% → recebe R$ 1.995,00 (taxa R$ 5,00 descontada do parceiro)". */
export function linhaDaAuditoria(nome: string, l: LinhaDoSplit, c: LinhaCalculada): string {
  const parte = l.modo === "pct" ? porcento(l.parte ?? 0) : reais(l.parte ?? 0);
  const taxa = c.taxa > 0 ? ` (taxa ${reais(c.taxa)} ${l.quem === "parceiro" ? "descontada do parceiro" : "assumida pela empresa"})` : "";
  return `${nome} ${parte} → recebe ${reais(c.liquido ?? 0)}${taxa}`;
}
