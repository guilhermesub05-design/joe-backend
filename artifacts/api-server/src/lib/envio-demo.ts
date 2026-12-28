// Demonstração não fala com o mundo (furo de isolamento pós-B9): nenhum envio
// externo — e-mail, WhatsApp e push — para uma empresa de demonstração (a
// (DEMO) do Command Center ou a demonstração sem cadastro) nem para um
// destinatário @demo.joe. A trava fica na camada central de envio
// (lib/email.ts, lib/whatsapp.ts, lib/push.ts), então vale para todo disparo:
// resumo semanal, alertas, follow-ups, campanhas, lembretes, reset de senha.
// Cada envio barrado fica registrado na auditoria (ENVIO_SUPRIMIDO_DEMO).

import { inArray, sql } from "drizzle-orm";
import { db, pool, usersTable, auditLogsTable } from "@workspace/db";
import { logger } from "./logger";
import { ehLoginDeDemo } from "./demo";
import { ehEmpresaDemo, semDestinosDeDemo } from "./envio-demo-regras";

export { ehLoginDeDemo as destinoDeDemo, ehEmpresaDemo, semDestinosDeDemo };

const VALIDADE_MS = 60_000;
const lembradas = new Map<number, { demo: boolean; em: number }>();
/** Esquece o que foi lembrado (a demo foi criada ou apagada agora). */
export function esquecerEmpresasDemo(): void { lembradas.clear(); }

export async function empresaEhDemo(empresa: number | null | undefined): Promise<boolean> {
  if (!empresa) return false;
  const c = lembradas.get(empresa);
  if (c && Date.now() - c.em < VALIDADE_MS) return c.demo;
  let demo = false;
  try {
    const r = await pool.query(`SELECT nome, demonstracao_ate FROM companies WHERE id = $1`, [empresa]);
    const row = r.rows[0] as { nome: string; demonstracao_ate: Date | null } | undefined;
    demo = ehEmpresaDemo(row ? { nome: row.nome, demonstracaoAte: row.demonstracao_ate } : null);
  } catch (err) {
    // Sem banco, não dá para saber: segue o envio (o lado da demo é o raro).
    logger.warn({ msg: err instanceof Error ? err.message : String(err) }, "[demo] não consegui conferir a empresa antes do envio");
  }
  lembradas.set(empresa, { demo, em: Date.now() });
  if (lembradas.size > 5000) lembradas.clear();
  return demo;
}

export type Canal = "email" | "whatsapp" | "push";

/** Registra o envio barrado: na auditoria da empresa (ou da plataforma, sem empresa). Nunca lança. */
export async function registrarSuprimido(o: { canal: Canal; empresa: number | null; motivo: "empresa_demo" | "destinatario_demo"; resumo: string; destinatarios?: number }): Promise<void> {
  const detalhes = `${o.canal}: ${o.resumo.slice(0, 160)}${o.destinatarios ? ` (${o.destinatarios} destinatário(s))` : ""} — ${o.motivo === "empresa_demo" ? "empresa de demonstração" : "destinatário @demo.joe"}`;
  logger.info({ canal: o.canal, empresa: o.empresa, motivo: o.motivo }, "[demo] envio externo suprimido");
  await db.insert(auditLogsTable).values({ ownerId: o.empresa, operador: "Sistema", evento: "ENVIO_SUPRIMIDO_DEMO", detalhes }).catch(() => undefined);
}

/**
 * O filtro do e-mail: com empresa demo, nada sai; senão os @demo.joe saem da
 * lista. Devolve os destinos que ficam (null = suprimir o envio inteiro).
 */
export async function filtrarEmail(o: { empresa: number | null; to?: string | string[] | null; cc?: string | string[] | null; bcc?: string | string[] | null; assunto: string }):
  Promise<{ to: string[]; cc: string[]; bcc: string[] } | null> {
  const total = [o.to, o.cc, o.bcc].map((x) => semDestinosDeDemo(x));
  const qtd = total.reduce((s, x) => s + x.ficam.length + x.tirados, 0);
  if (await empresaEhDemo(o.empresa)) {
    await registrarSuprimido({ canal: "email", empresa: o.empresa, motivo: "empresa_demo", resumo: o.assunto, destinatarios: qtd });
    return null;
  }
  const tirados = total.reduce((s, x) => s + x.tirados, 0);
  if (tirados) await registrarSuprimido({ canal: "email", empresa: o.empresa, motivo: "destinatario_demo", resumo: o.assunto, destinatarios: tirados });
  const [to, cc, bcc] = total.map((x) => x.ficam);
  if (!to.length && !cc.length && !bcc.length) return null;
  return { to, cc, bcc };
}

/** O filtro do push: tira as pessoas de empresa demo ou com login @demo.joe. */
export async function pessoasSemDemo(pessoas: number[], resumo: string): Promise<number[]> {
  if (!pessoas.length) return pessoas;
  const rows = await db.select({ id: usersTable.id, email: usersTable.email, empresa: usersTable.companyId })
    .from(usersTable).where(inArray(usersTable.id, pessoas)).catch(() => [] as { id: number; email: string; empresa: number | null }[]);
  const fora = new Map<number | null, { n: number; motivo: "empresa_demo" | "destinatario_demo" }>();
  const ficam: number[] = [];
  const achados = new Set(rows.map((r) => r.id));
  for (const id of pessoas) if (!achados.has(id)) ficam.push(id);
  for (const r of rows) {
    const empDemo = await empresaEhDemo(r.empresa);
    if (empDemo || ehLoginDeDemo(r.email)) {
      const f = fora.get(r.empresa) ?? { n: 0, motivo: empDemo ? "empresa_demo" as const : "destinatario_demo" as const };
      f.n++; fora.set(r.empresa, f);
    } else ficam.push(r.id);
  }
  for (const [empresa, f] of fora) await registrarSuprimido({ canal: "push", empresa, motivo: f.motivo, resumo, destinatarios: f.n });
  return ficam;
}

/** Quantos envios foram suprimidos (para o teste e para a auditoria). */
export async function contarSuprimidos(empresa: number): Promise<number> {
  const r = await db.select({ n: sql<number>`count(*)::int` }).from(auditLogsTable)
    .where(sql`${auditLogsTable.ownerId} = ${empresa} AND ${auditLogsTable.evento} = 'ENVIO_SUPRIMIDO_DEMO'`);
  return r[0]?.n ?? 0;
}
