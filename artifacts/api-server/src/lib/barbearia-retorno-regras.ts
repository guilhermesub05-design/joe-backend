// ───────────────────────────────────────────────────────────
// melhorias-107 — Barbearia Pro, pacote 4: Retenção e vendas. Sem banco, para dar para testar
// (o banco mora em lib/barbearia-retorno.ts).
//
//   - O tempo de volta: cada cliente tem o ciclo dele, a mediana dos intervalos entre as últimas visitas (sem
//     histórico, 30 dias). Passou do previsto e não tem horário marcado: é hora de chamar de volta.
//   - A recompra: o produto de revenda que "dura N dias" acaba na data da compra + N × a quantidade.
//   - As sugestões na comanda: a recompra do cliente, o que ele leva quase sempre e o que mais sai junto com o
//     que já está na comanda (na barbearia, nos últimos 90 dias).
// ───────────────────────────────────────────────────────────
import { somarDias } from "./barbearia-agenda-regras.ts";

export const CICLO_PADRAO = 30;
export const CICLO_MINIMO = 7;
export const CICLO_MAXIMO = 120;
/** Volta em menos dias que isso é retoque (o pezinho, a sobrancelha): não conta para o ciclo. */
export const RETOQUE = 5;
/** Depois de chamar, o cliente sai da lista por uns dias. */
export const PAUSA_DEPOIS_DE_CHAMAR = 7;
/** Atrasado demais já não é "hora de voltar": sai da lista. */
export const ATRASO_MAXIMO = 120;
/** A recompra aparece alguns dias antes de acabar e vale até um mês depois. */
export const AVISO_DA_RECOMPRA = 3;
export const RECOMPRA_ATE = 30;

export const diasEntre = (de: string, ate: string): number =>
  Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / 86_400_000);

/** O ciclo do cliente: a mediana dos intervalos entre as últimas visitas (até 7), sem os retoques. */
export function cicloDoCliente(datas: string[]): { dias: number; base: "historico" | "padrao" } {
  const ds = [...new Set(datas)].sort().slice(-7);
  const intervalos = ds.slice(1).map((d, i) => diasEntre(ds[i]!, d)).filter((n) => n >= RETOQUE).sort((a, b) => a - b);
  if (!intervalos.length) return { dias: CICLO_PADRAO, base: "padrao" };
  const m = Math.floor(intervalos.length / 2);
  const mediana = intervalos.length % 2 ? intervalos[m]! : Math.round((intervalos[m - 1]! + intervalos[m]!) / 2);
  return { dias: Math.min(CICLO_MAXIMO, Math.max(CICLO_MINIMO, mediana)), base: "historico" };
}

export type Retorno = { ultima: string; visitas: number; ciclo: number; base: "historico" | "padrao"; previsto: string; atraso: number; desde: number };
/** Das visitas até hoje: a última, o ciclo, quando devia voltar e quantos dias passou disso (negativo: ainda não). */
export function retornoDoCliente(datas: string[], hoje: string): Retorno | null {
  const ds = [...new Set(datas)].filter((d) => d <= hoje).sort();
  if (!ds.length) return null;
  const ultima = ds[ds.length - 1]!;
  const ciclo = cicloDoCliente(ds);
  const previsto = somarDias(ultima, ciclo.dias);
  return { ultima, visitas: ds.length, ciclo: ciclo.dias, base: ciclo.base, previsto, atraso: diasEntre(previsto, hoje), desde: diasEntre(ultima, hoje) };
}

/** Entra na lista "Hora de voltar": passou do previsto (até o máximo), sem horário marcado e sem ter sido chamado há pouco. */
export function naHoraDeVoltar(r: Retorno, o: { marcado: boolean; chamadoEm: string | null; hoje: string }): boolean {
  if (r.atraso < 0 || r.atraso > ATRASO_MAXIMO || o.marcado) return false;
  return !(o.chamadoEm && o.chamadoEm >= r.ultima && diasEntre(o.chamadoEm, o.hoje) < PAUSA_DEPOIS_DE_CHAMAR);
}

/** Quando o produto acaba: a compra + a duração × a quantidade. */
export function recompraDoProduto(o: { compra: string; quantidade: number; duracao: number; hoje: string }): { acaba: string; faltam: number } {
  const acaba = somarDias(o.compra, o.duracao * Math.max(1, o.quantidade));
  return { acaba, faltam: diasEntre(o.hoje, acaba) };
}
export const naHoraDeRecomprar = (faltam: number): boolean => faltam <= AVISO_DA_RECOMPRA && faltam >= -RECOMPRA_ATE;
/** O lembrete da recompra some depois de chamar (pela pausa), e de vez quando o cliente compra de novo. */
export function lembrarRecompra(o: { faltam: number; compra: string; chamadoEm: string | null; hoje: string }): boolean {
  if (!naHoraDeRecomprar(o.faltam)) return false;
  return !(o.chamadoEm && o.chamadoEm >= o.compra && diasEntre(o.chamadoEm, o.hoje) < PAUSA_DEPOIS_DE_CHAMAR);
}

// ── As sugestões na comanda ───────────────────────────────────────────
export type ItemDaComanda = { tipo: string; ref: number; nome: string };
export const chaveDoItem = (i: { tipo: string; ref: number }): string => `${i.tipo}:${i.ref}`;
const unicos = (c: ItemDaComanda[]): ItemDaComanda[] => [...new Map(c.map((i) => [chaveDoItem(i), i])).values()];

/** O que o cliente leva quase sempre: o que está em metade ou mais das últimas comandas dele (pelo menos 2 vezes). */
export function oDeSempre(ultimas: ItemDaComanda[][], atuais: Set<string>): ItemDaComanda[] {
  const cs = ultimas.slice(0, 6);
  if (cs.length < 2) return [];
  const conta = new Map<string, { item: ItemDaComanda; n: number }>();
  for (const c of cs) for (const i of unicos(c)) { const x = conta.get(chaveDoItem(i)) ?? { item: i, n: 0 }; x.n++; conta.set(chaveDoItem(i), x); }
  return [...conta.entries()].filter(([k, x]) => !atuais.has(k) && x.n >= 2 && x.n * 2 >= cs.length)
    .sort((a, b) => b[1].n - a[1].n).map(([, x]) => x.item);
}

export type Combina = { item: ItemDaComanda; com: ItemDaComanda; vezes: number; parte: number };
/** O que mais sai junto com algum item da comanda: em pelo menos 3 comandas e em 20% das que têm aquele item. */
export function combinaCom(comandas: ItemDaComanda[][], atuais: ItemDaComanda[]): Combina | null {
  const chavesAtuais = new Set(atuais.map(chaveDoItem));
  let melhor: Combina | null = null;
  for (const a of unicos(atuais)) {
    const ka = chaveDoItem(a);
    const comA = comandas.filter((c) => c.some((i) => chaveDoItem(i) === ka));
    if (comA.length < 3) continue;
    const conta = new Map<string, { item: ItemDaComanda; n: number }>();
    for (const c of comA) {
      for (const i of unicos(c)) {
        const k = chaveDoItem(i);
        if (chavesAtuais.has(k)) continue;
        const x = conta.get(k) ?? { item: i, n: 0 }; x.n++; conta.set(k, x);
      }
    }
    for (const x of conta.values()) {
      const parte = x.n / comA.length;
      if (x.n >= 3 && parte >= 0.2 && (!melhor || parte > melhor.parte || (parte === melhor.parte && x.n > melhor.vezes))) melhor = { item: x.item, com: a, vezes: x.n, parte };
    }
  }
  return melhor;
}

export type Sugestao = { tipo: string; ref: number; nome: string; motivo: string };
/** Até 3 sugestões, sem repetir: primeiro a recompra, depois o de sempre, depois o que combina. */
export function juntarSugestoes(o: { recompra: { item: ItemDaComanda; faltam: number }[]; sempre: ItemDaComanda[]; combina: Combina | null }, max = 3): Sugestao[] {
  const saida: Sugestao[] = [], vistos = new Set<string>();
  const por = (i: ItemDaComanda, motivo: string) => {
    if (saida.length >= max || vistos.has(chaveDoItem(i))) return;
    vistos.add(chaveDoItem(i)); saida.push({ tipo: i.tipo, ref: i.ref, nome: i.nome, motivo });
  };
  for (const r of o.recompra) por(r.item, r.faltam > 1 ? `acaba em ${r.faltam} dias` : r.faltam === 1 ? "acaba amanhã" : r.faltam === 0 ? "acaba hoje" : "já deve ter acabado");
  for (const i of o.sempre) por(i, "leva quase sempre");
  if (o.combina) por(o.combina.item, `${Math.round(o.combina.parte * 100)}% levam junto com ${o.combina.com.nome}`);
  return saida;
}

// ── A memória do corte e as mensagens ─────────────────────────────────
/** A nota: sem espaços sobrando, até 500 letras (as quebras de linha ficam). */
export function textoDaNota(v: unknown, max = 500): string {
  if (typeof v !== "string") return "";
  return v.replace(/\r/g, "").split("\n").map((l) => l.trim().replace(/\s+/g, " ")).join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
}
const saudacao = (nome: string): string => {
  const p = nome.trim().split(/\s+/)[0] ?? "";
  return p && !/^cliente$/i.test(p) ? `Olá, ${p}!` : "Olá!";
};
export const msgDeVolta = (nome: string, dias: number, casa: string): string =>
  `${saudacao(nome)} Já faz ${dias} dias do seu último atendimento. Bora marcar o próximo? É só responder esta mensagem. — ${casa}`;
export const msgDeRecompra = (nome: string, produto: string, casa: string): string =>
  `${saudacao(nome)} Pelo tempo, o produto que você levou (${produto}) deve estar acabando. Quer que a gente separe outro para você? — ${casa}`;
