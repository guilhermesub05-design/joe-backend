// ───────────────────────────────────────────────────────────
// melhorias-108 — Central 360º, pacote 1: a Ficha 360º do cliente. Sem banco, para dar para testar
// (o banco mora em lib/clientes-360.ts).
//
// O cliente de consumo é o WhatsApp dele (o DDD e os 8 últimos números, como nas faltas, no clube e no retorno).
// A ficha junta o que ele consumiu (comandas, horários, mensalidades do clube), o tempo de volta, as faltas, o
// que ele prefere e os dados que a barbearia anota (o aniversário, para os cupons do próximo pacote, e o e-mail).
// A situação, em palavras do dia a dia:
//   - novo: veio uma vez (ou ainda não veio);
//   - fiel: veio 2 vezes ou mais e está no tempo dele (ou já marcou o próximo);
//   - em risco: passou do dia em que costuma voltar;
//   - sumido: passou de 2 ciclos (e de 60 dias) sem vir.
// ───────────────────────────────────────────────────────────
import type { Retorno } from "./barbearia-retorno-regras.ts";

type Lido<T> = { ok: true; valor: T } | { ok: false; erro: string };
const campo = (o: unknown): Record<string, unknown> => (o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : {});

export type Situacao = "novo" | "fiel" | "em_risco" | "sumido";
export const NOME_DA_SITUACAO: Record<Situacao, string> = { novo: "Novo", fiel: "Fiel", em_risco: "Em risco", sumido: "Sumido" };
export const SUMIDO_MINIMO = 60;

/** A situação do cliente pelas visitas (o retorno da 107) e por ter, ou não, um horário marcado. */
export function situacaoDoCliente(r: Retorno | null, marcado: boolean): Situacao {
  if (!r) return "novo";
  if (marcado) return r.visitas >= 2 ? "fiel" : "novo";
  if (r.desde > Math.max(2 * r.ciclo, SUMIDO_MINIMO)) return "sumido";
  if (r.atraso > 0) return "em_risco";
  return r.visitas >= 2 ? "fiel" : "novo";
}

/** VIP: os 10% que mais gastaram (com pelo menos 5 clientes na conta, para não dar VIP a todo mundo). */
export function limiteDoVip(gastos: number[]): number | null {
  const g = gastos.filter((x) => x > 0).sort((a, b) => b - a);
  if (g.length < 5) return null;
  return g[Math.max(1, Math.floor(g.length * 0.1)) - 1]!;
}

/** O aniversário: dia e mês (o ano é opcional). */
export type Aniversario = { dia: number; mes: number; ano: number | null };
const DIAS_DO_MES = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
export const aniversarioNoMes = (a: Aniversario | null, hoje: string): boolean => !!a && a.mes === Number(hoje.slice(5, 7));
/** Quantos dias faltam para o próximo aniversário (0 = hoje). 29/02 vira 28/02 nos anos que não têm. */
export function diasParaOAniversario(a: Aniversario, hoje: string): number {
  const ano = Number(hoje.slice(0, 4));
  const em = (y: number) => {
    const bissexto = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const dia = a.mes === 2 && a.dia === 29 && !bissexto ? 28 : a.dia;
    return Date.UTC(y, a.mes - 1, dia);
  };
  const h = Date.parse(`${hoje}T00:00:00Z`);
  const este = em(ano);
  return Math.round(((este >= h ? este : em(ano + 1)) - h) / 86_400_000);
}

export type DadosDoCliente = { nome: string | null; email: string | null; aniversario: Aniversario | null; preferencia: string | null };
const texto = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");
/** O que a barbearia anota na ficha. Campo que não veio fica como estava (undefined); em branco, apaga (null). */
export function lerDadosDoCliente(corpo: unknown, anoAtual: number): Lido<Partial<DadosDoCliente>> {
  const o = campo(corpo), saida: Partial<DadosDoCliente> = {};
  if (o.nome !== undefined) {
    const nome = texto(o.nome, 80);
    if (nome.length < 2) return { ok: false, erro: "O nome do cliente: pelo menos 2 letras." };
    saida.nome = nome;
  }
  if (o.email !== undefined) {
    const email = texto(o.email, 120).toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, erro: "O e-mail não parece certo (ex.: nome@gmail.com)." };
    saida.email = email || null;
  }
  if (o.dia !== undefined || o.mes !== undefined || o.ano !== undefined) {
    const vazio = (v: unknown) => v === undefined || v === null || String(v).trim() === "";
    if (vazio(o.dia) && vazio(o.mes)) saida.aniversario = null;
    else {
      const dia = Number(String(o.dia ?? "").trim()), mes = Number(String(o.mes ?? "").trim());
      if (!Number.isInteger(mes) || mes < 1 || mes > 12 || !Number.isInteger(dia) || dia < 1 || dia > DIAS_DO_MES[mes - 1]!) {
        return { ok: false, erro: "O aniversário: o dia e o mês (ex.: 15 e 3)." };
      }
      let ano: number | null = null;
      if (!vazio(o.ano)) {
        ano = Number(String(o.ano).trim());
        if (!Number.isInteger(ano) || ano < 1900 || ano > anoAtual) return { ok: false, erro: `O ano do nascimento: de 1900 a ${anoAtual} (ou em branco).` };
      }
      saida.aniversario = { dia, mes, ano };
    }
  }
  if (o.preferencia !== undefined) saida.preferencia = typeof o.preferencia === "string" ? o.preferencia.trim().slice(0, 300) || null : null;
  return { ok: true, valor: saida };
}

/** Os mais frequentes de uma lista (o barbeiro, os serviços, os produtos), com quantas vezes. */
export function maisFrequentes(nomes: string[], n: number): { nome: string; vezes: number }[] {
  const conta = new Map<string, number>();
  for (const x of nomes) if (x) conta.set(x, (conta.get(x) ?? 0) + 1);
  return [...conta.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "pt-BR")).slice(0, n).map(([nome, vezes]) => ({ nome, vezes }));
}

/** A busca da lista: pelo nome (sem acento e sem maiúscula) ou pelos números do WhatsApp. */
const semAcento = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
export function bateNaBusca(busca: string, nome: string, telefone: string | null): boolean {
  const b = busca.trim();
  if (!b) return true;
  const digitos = b.replace(/\D/g, "");
  if (digitos.length >= 4 && (telefone ?? "").replace(/\D/g, "").includes(digitos)) return true;
  return semAcento(nome).includes(semAcento(b));
}
