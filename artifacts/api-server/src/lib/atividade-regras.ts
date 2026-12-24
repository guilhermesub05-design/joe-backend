// A atividade da equipe (melhorias-67): as regras puras do painel — o período, quem fez cada registro do Histórico (o
// nome antes do " · ", sem o "Sistema" e o "JOE"), as colunas por tipo de registro, o painel por pessoa (com quem está
// parado) e os negócios abertos sem contato com o cliente há dias.
export type Periodo = "semana" | "7d" | "30d";
const DIA_MS = 24 * 3600_000;
const BRT = -3 * 3600_000;   // o Brasil não tem horário de verão desde 2019

/** Esta semana (desde segunda, 0h de Brasília), os últimos 7 ou 30 dias. */
export function inicioDaAtividade(p: unknown, agora = new Date()): { periodo: Periodo; desde: Date } {
  if (p === "7d" || p === "30d") return { periodo: p, desde: new Date(agora.getTime() - (p === "7d" ? 7 : 30) * DIA_MS) };
  const local = new Date(agora.getTime() + BRT);
  const diaDaSemana = (local.getUTCDay() + 6) % 7;   // segunda = 0
  const segunda = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - diaDaSemana * DIA_MS;
  return { periodo: "semana", desde: new Date(segunda - BRT) };
}

/** Quem fez: "Rita Mail · sequência X" é a Rita; o "Sistema" e o "JOE" não são ninguém da equipe. */
export function quemFez(operador: string | null | undefined): string | null {
  const n = String(operador ?? "").split(" · ")[0].replace(/\s+/g, " ").trim();
  return !n || /^(sistema|joe|admin)$/i.test(n) ? null : n;
}

export const COLUNAS = ["visitas", "emails", "whatsapp", "ligacoes", "reunioes", "notas", "propostas", "movidos", "sequencias"] as const;
export type Coluna = (typeof COLUNAS)[number];
const DO_TIPO: Record<string, Coluna> = {
  visita: "visitas", email: "emails", whatsapp: "whatsapp", ligacao: "ligacoes", reuniao: "reunioes", nota: "notas",
  proposta: "propostas", contrato: "propostas", estagio: "movidos",
};
export const colunaDoTipo = (tipo: string): Coluna | null => DO_TIPO[String(tipo ?? "")] ?? null;
/** Os tipos que contam como contato com o cliente (mover de etapa não é contato). */
export const TIPOS_DE_CONTATO = ["email", "whatsapp", "ligacao", "reuniao", "visita", "nota", "proposta", "contrato"];

export type LinhaDoPainel = { nome: string; papel: string | null; total: number; parado: boolean; ultima: string | null } & Record<Coluna, number>;

/** O painel: uma linha por pessoa da equipe (e por quem aparece no Histórico), do mais ativo ao parado. */
export function montarPainel(o: {
  pessoas: { nome: string; papel: string | null }[];
  contagens: { quem: string | null; tipo: string; n: number }[];
  sequencias: { quem: string | null; n: number }[];
  ultimas: { quem: string | null; ultima: Date | string | null }[];
}): { linhas: LinhaDoPainel[]; equipe: Record<Coluna, number> & { total: number } } {
  const chave = (s: string) => s.toLocaleLowerCase("pt-BR");
  const porNome = new Map<string, LinhaDoPainel>();
  const linha = (nome: string, papel: string | null = null): LinhaDoPainel => {
    const k = chave(nome);
    let l = porNome.get(k);
    if (!l) {
      l = { nome, papel, total: 0, parado: true, ultima: null, ...Object.fromEntries(COLUNAS.map((c) => [c, 0])) } as LinhaDoPainel;
      porNome.set(k, l);
    }
    if (papel && !l.papel) l.papel = papel;
    return l;
  };
  for (const p of o.pessoas) if (quemFez(p.nome)) linha(quemFez(p.nome)!, p.papel);
  for (const c of o.contagens) {
    const q = quemFez(c.quem), col = colunaDoTipo(c.tipo);
    if (q && col) linha(q)[col] += Number(c.n) || 0;
  }
  for (const s of o.sequencias) { const q = quemFez(s.quem); if (q) linha(q).sequencias += Number(s.n) || 0; }
  // A última atividade só completa quem já tem linha: quem saiu da equipe e não fez nada no período não aparece.
  for (const u of o.ultimas) {
    const q = quemFez(u.quem), l = q ? porNome.get(chave(q)) : undefined;
    if (!l || !u.ultima) continue;
    const d = new Date(u.ultima).toISOString();
    if (!l.ultima || d > l.ultima) l.ultima = d;
  }
  const linhas = [...porNome.values()].map((l) => {
    const total = COLUNAS.reduce((s, c) => s + l[c], 0);
    return { ...l, total, parado: total === 0 };
  }).sort((a, b) => b.total - a.total || a.nome.localeCompare(b.nome, "pt-BR"));
  const equipe = { total: 0, ...Object.fromEntries(COLUNAS.map((c) => [c, 0])) } as Record<Coluna, number> & { total: number };
  for (const l of linhas) { for (const c of COLUNAS) equipe[c] += l[c]; equipe.total += l.total; }
  return { linhas, equipe };
}

/** Dias sem contato: desde o último contato ou, sem nenhum, desde a criação do negócio. */
export function diasSemContato(ultimo: Date | string | null | undefined, criado: Date | string | null | undefined, agora = new Date()): number | null {
  const base = ultimo ?? criado;
  if (!base) return null;
  const t = new Date(base).getTime();
  return Number.isFinite(t) ? Math.max(0, Math.floor((agora.getTime() - t) / DIA_MS)) : null;
}

export type NegocioParado = { id: number; nome: string; empresa: string; valor: number; vendedor: string | null; etapa: string | null; dias: number; nunca: boolean };
/** Os negócios abertos sem contato há pelo menos `minimo` dias: do mais esquecido para o menos, o maior valor primeiro. */
export function semContato(
  negocios: { id: number; nome: string; empresa: string; valor: unknown; vendedor: string | null; etapa: string | null; ultimo: Date | string | null; criado: Date | string | null }[],
  minimo: number, agora = new Date(), limite = 30,
): { total: number; negocios: NegocioParado[] } {
  const lista = negocios.map((n) => ({ n, dias: diasSemContato(n.ultimo, n.criado, agora) }))
    .filter((x) => x.dias != null && x.dias >= minimo)
    .map(({ n, dias }) => ({ id: n.id, nome: n.nome, empresa: n.empresa, valor: Number(n.valor) || 0, vendedor: n.vendedor, etapa: n.etapa, dias: dias as number, nunca: !n.ultimo }))
    .sort((a, b) => b.dias - a.dias || b.valor - a.valor || a.id - b.id);
  return { total: lista.length, negocios: lista.slice(0, limite) };
}

export const lerMinimoDeDias = (v: unknown): number => ([3, 7, 14, 30].includes(Number(v)) ? Number(v) : 7);
