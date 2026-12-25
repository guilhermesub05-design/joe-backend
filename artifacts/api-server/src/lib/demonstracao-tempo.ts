// ─────────────────────────────────────────────────────────────────────────────
// O relógio da demonstração (melhorias-49)
//
// As telas do JOE abrem no MÊS CORRENTE (Marketing, Financeiro, a meta do
// Dashboard, as implantações concluídas, o churn do mês). Dado de exemplo
// espalhado "X dias atrás" cai no mês passado quando a demonstração é aberta no
// começo do mês — e o visitante vê R$ 0,00 e "—" justamente nas telas que mais
// vendem. Aqui ficam as contas que põem cada coisa dentro do mês, em qualquer
// dia em que a demonstração for aberta (inclusive no dia 1, de madrugada).
//
// Brasília é UTC−3 o ano inteiro (sem horário de verão desde 2019): é o fuso que
// o servidor usa nas contas de período (AT TIME ZONE 'America/Sao_Paulo').
// ─────────────────────────────────────────────────────────────────────────────
const H = 3_600_000;
const DIA = 24 * H;
const FUSO = 3 * H;

/** O primeiro instante do mês corrente em Brasília. */
export function inicioDoMesBR(agora: Date): Date {
  const br = new Date(agora.getTime() - FUSO);
  return new Date(Date.UTC(br.getUTCFullYear(), br.getUTCMonth(), 1) + FUSO);
}

/** O dia de hoje no mês (1…31) e quantos dias o mês tem, em Brasília. */
export function diaDoMesBR(agora: Date): { dia: number; diasNoMes: number } {
  const br = new Date(agora.getTime() - FUSO);
  const diasNoMes = new Date(Date.UTC(br.getUTCFullYear(), br.getUTCMonth() + 1, 0)).getUTCDate();
  return { dia: br.getUTCDate(), diasNoMes };
}

/** O dia (AAAA-MM-DD) de um instante, em Brasília. */
export function diaBR(d: Date): string {
  return new Date(d.getTime() - FUSO).toISOString().slice(0, 10);
}

/** A hora (HH:MM) de um instante, em Brasília. */
export function horaBR(d: Date): string {
  return new Date(d.getTime() - FUSO).toISOString().slice(11, 16);
}

/** Um instante num dia e numa hora de Brasília: `dias` a partir de hoje (negativo = passado). */
export function emBR(agora: Date, dias: number, hora: number, minuto = 0): Date {
  const br = new Date(agora.getTime() - FUSO);
  return new Date(Date.UTC(br.getUTCFullYear(), br.getUTCMonth(), br.getUTCDate() + dias, hora, minuto) + FUSO);
}

/**
 * Um instante DENTRO do mês corrente, entre o começo do mês e agora:
 * frac 0 = perto do começo, 1 = perto de agora. Sempre no mês e nunca no futuro,
 * mesmo com a demonstração aberta minutos depois da virada.
 */
export function noMes(agora: Date, frac: number): Date {
  const ini = inicioDoMesBR(agora).getTime();
  const fim = agora.getTime();
  const span = Math.max(0, fim - ini);
  const a = ini + Math.min(2 * H, span / 4);
  const b = fim - Math.min(15 * 60_000, span / 4);
  const f = Math.min(1, Math.max(0, frac));
  return new Date(Math.round(a + (b - a) * f));
}

/** `dias` atrás, a partir de agora. */
export function diasAtras(agora: Date, dias: number): Date {
  return new Date(agora.getTime() - dias * DIA);
}

/**
 * A receita ganha no mês que deixa o "ritmo do mês" do Dashboard perto da meta:
 * meta × (dia ÷ dias do mês) × folga. No dia 6 de um mês de 30 dias, com meta de
 * R$ 120 mil, dá uns R$ 25 mil — e não os R$ 56 mil fixos que, num começo de
 * mês, projetavam 700% da meta.
 */
export function receitaNoRitmo(agora: Date, meta: number, folga = 1.06): number {
  const { dia, diasNoMes } = diaDoMesBR(agora);
  return Math.round((meta * dia * folga) / diasNoMes);
}

/** Divide um total pelos pesos, em reais redondos (de 100 em 100), com um piso por parte. */
export function repartir(total: number, pesos: readonly number[], piso: number): number[] {
  const soma = pesos.reduce((s, p) => s + p, 0) || 1;
  return pesos.map((p) => Math.max(piso, Math.round((total * p) / soma / 100) * 100));
}

/**
 * As datas (AAAA-MM-DD) de um gasto recorrente: hoje, e de `cadaDias` em
 * `cadaDias` para trás até `diasParaTras`. Hoje sempre entra — o "Este mês" do
 * Marketing nunca abre sem investimento, nem no dia 1.
 */
export function datasRecorrentes(agora: Date, cadaDias: number, diasParaTras: number): string[] {
  const datas: string[] = [];
  for (let d = 0; d <= diasParaTras; d += cadaDias) datas.push(diaBR(diasAtras(agora, d)));
  return datas;
}

/** O mês (AAAA-MM) `n` meses antes do mês de agora, em Brasília. */
export function mesAntes(agora: Date, n: number): string {
  const br = new Date(agora.getTime() - FUSO);
  const d = new Date(Date.UTC(br.getUTCFullYear(), br.getUTCMonth() - n, 1));
  return d.toISOString().slice(0, 7);
}

/** Um dia de um mês (AAAA-MM), limitado ao último dia dele. */
export function diaDoMes(ym: string, dia: number): string {
  const [a, m] = ym.split("-").map(Number) as [number, number];
  const ultimo = new Date(Date.UTC(a, m, 0)).getUTCDate();
  return `${ym}-${String(Math.min(dia, ultimo)).padStart(2, "0")}`;
}
