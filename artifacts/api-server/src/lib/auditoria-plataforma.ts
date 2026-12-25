// ─────────────────────────────────────────────────────────────────────────────
// A auditoria da PLATAFORMA (Command Center › Auditoria)
//
// O que interessa ao dono do JOE: o que o Master Admin fez (e de onde), a
// cobrança de cada empresa, os limites de plano batidos, os serviços que
// falharam. Mora na mesma tabela audit_logs, marcada com plataforma = true —
// o feed lê só as marcadas, e o dia a dia das empresas (negócios, contatos,
// mensagens) nunca aparece nele.
//
// Duas formas de gravar:
//   · auditarPlataforma: o evento é SÓ da plataforma (fica na Matriz, nenhum
//     cliente vê). `empresaId` diz de que empresa ele trata, se for o caso.
//   · auditarEmpresaEPlataforma: o evento é da empresa (o diretor vê na
//     auditoria dele) E da plataforma (o limite do plano que ele bateu).
//
// Nunca lançam: a auditoria que falha não pode desfazer nem esconder a ação
// que já aconteceu — fica no log.
// ─────────────────────────────────────────────────────────────────────────────
import { db, auditLogsTable } from "@workspace/db";
import { getPlatformOwnerId } from "./tenant";
import { logger } from "./logger";

type Gravador = Pick<typeof db, "insert">;

export type EventoDaPlataforma = {
  evento: string;
  detalhes: string;
  operador?: string;
  empresaId?: number | null;
};

const curto = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export async function auditarPlataforma(e: EventoDaPlataforma, banco: Gravador = db): Promise<void> {
  try {
    await banco.insert(auditLogsTable).values({
      ownerId: (await getPlatformOwnerId()) ?? null,
      operador: curto(e.operador || "Sistema", 120),
      evento: curto(e.evento, 60),
      detalhes: curto(e.detalhes, 1000),
      plataforma: true,
      empresaId: e.empresaId ?? null,
    });
  } catch (err) {
    logger.error({ msg: (err as Error)?.message, evento: e.evento }, "[auditoria] o evento da plataforma não gravou");
  }
}

export async function auditarEmpresaEPlataforma(empresaId: number, e: Omit<EventoDaPlataforma, "empresaId">, banco: Gravador = db): Promise<void> {
  try {
    await banco.insert(auditLogsTable).values({
      ownerId: empresaId,
      operador: curto(e.operador || "Sistema", 120),
      evento: curto(e.evento, 60),
      detalhes: curto(e.detalhes, 1000),
      plataforma: true,
      empresaId,
    });
  } catch (err) {
    logger.error({ msg: (err as Error)?.message, evento: e.evento }, "[auditoria] o evento da empresa não gravou");
  }
}

// ── O limite do plano batido ────────────────────────────────────────────────
// Um por empresa, recurso e dia: a pessoa que tenta cadastrar o 4º vendedor
// cinco vezes seguidas não vira cinco linhas na auditoria.
const limitesAnotados = new Map<string, number>();
export function anotarLimiteDoPlano(o: { empresaId: number; recurso: string; plano: string; usado?: number | null; limite?: number | null; operador?: string }): void {
  const dia = new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 10);
  const chave = `${o.empresaId}:${o.recurso}:${dia}`;
  if (limitesAnotados.has(chave)) return;
  limitesAnotados.set(chave, Date.now());
  if (limitesAnotados.size > 5_000) limitesAnotados.clear();
  const conta = o.limite != null ? ` (${o.usado ?? o.limite} de ${o.limite})` : "";
  void auditarEmpresaEPlataforma(o.empresaId, {
    evento: "LIMITE_DO_PLANO",
    operador: o.operador,
    detalhes: `Limite do plano ${o.plano} atingido em ${NOME_DO_LIMITE[o.recurso] ?? o.recurso}${conta}. O pedido foi recusado; o diretor pode mudar de plano em Planos.`,
  });
}
const NOME_DO_LIMITE: Record<string, string> = {
  vendedores: "pessoas na Equipe",
  propostas: "propostas no mês",
  copilot: "análises do Copilot no mês",
  reunioes_copilot: "análises do Copilot no mês",
};
