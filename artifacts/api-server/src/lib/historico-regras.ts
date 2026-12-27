// ───────────────────────────────────────────────────────────────────────────
// Issue #4 (B2): a importação histórica não contamina as métricas operacionais.
//
// Negócio ABERTO que chega por importação (planilha ou migração) com a data
// original há mais de 180 dias vai para o Histórico: um negócio aberto de 2022
// não é oportunidade, é ruído que infla a projeção e o gargalo. Ganhos e
// perdidos ficam como estão — já contam só no mês deles. Arquivar não apaga:
// o negócio sai das métricas e do Kanban do dia a dia, aparece no filtro
// Histórico e volta com "Desarquivar" (um, o lote inteiro ou os de antes de
// uma data). Tudo auditado.
// ───────────────────────────────────────────────────────────────────────────

export const DIAS_PARA_HISTORICO = 180;
const DIA = 24 * 60 * 60 * 1000;

/** Os motivos gravados em leads.arquivado_motivo. */
export const MOTIVO = {
  importacao: "importacao_180d",
  boot: "b2_boot",
  manual: "manual",
  todos: "arquivar_todos",
  limpeza: "limpeza_testes",
} as const;
export type MotivoDoArquivo = (typeof MOTIVO)[keyof typeof MOTIVO];

export const TEXTO_DO_MOTIVO: Record<string, string> = {
  importacao_180d: `Importado aberto com mais de ${DIAS_PARA_HISTORICO} dias`,
  b2_boot: `Importado antes, aberto com mais de ${DIAS_PARA_HISTORICO} dias (correção B2)`,
  manual: "Arquivado pela gestão",
  arquivar_todos: "Funil arquivado de uma vez (\"Arquivar todos\")",
  limpeza_testes: "Dado de teste (limpeza aprovada no Command Center)",
};

/** Vai para o Histórico? Só o aberto com a data original conhecida e mais velha que 180 dias. */
export function vaiParaHistorico(o: { aberto: boolean; dataOriginal: Date | null | undefined; agora: Date }): boolean {
  if (!o.aberto || !o.dataOriginal) return false;
  const t = o.dataOriginal.getTime();
  if (!Number.isFinite(t)) return false;
  return o.agora.getTime() - t > DIAS_PARA_HISTORICO * DIA;
}

/** Aberto = nem na coluna de ganhos, nem na de perdidos (e, sem colunas, nem estágio "ganho"). */
export function negocioAberto(l: { listId: number | null; estagio?: string | null }, ganhos: ReadonlySet<number>, perdas: ReadonlySet<number>): boolean {
  if (l.listId != null) return !ganhos.has(l.listId) && !perdas.has(l.listId);
  return l.estagio !== "ganho";
}

/** O recado do fim da importação: quantos foram para o Histórico e como trazer de volta. */
export function recadoDoHistorico(arquivados: number): string | null {
  if (arquivados <= 0) return null;
  const n = arquivados === 1 ? "1 negócio aberto" : `${arquivados.toLocaleString("pt-BR")} negócios abertos`;
  return `${n} com a data original de mais de ${DIAS_PARA_HISTORICO} dias ${arquivados === 1 ? "foi" : "foram"} para o Histórico: `
    + "não entram no funil, na projeção nem nas métricas, e nada foi apagado. Para trazer de volta, abra Kanban › Histórico e use \"Desarquivar o lote\".";
}

/** Lê a data "a partir de" para arquivar por data (AAAA-MM-DD), sem aceitar o futuro. */
export function lerDataDeCorte(v: unknown, agora: Date): Date | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  if (!Number.isFinite(d.getTime()) || d.getTime() > agora.getTime()) return null;
  return d;
}
