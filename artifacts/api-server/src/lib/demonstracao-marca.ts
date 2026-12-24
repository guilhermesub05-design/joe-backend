import { eq } from "drizzle-orm";
import { db, companiesTable } from "@workspace/db";

// ─────────────────────────────────────────────────────────────────────────────
// A empresa é de uma demonstração sem cadastro? E até quando? (lib/demonstracao.ts)
//
// Mora num arquivo à parte, pequeno, porque quem pergunta está espalhado: a
// porta das rotas, o /me, o envio de e-mail. Nenhum deles precisa carregar a
// demonstração inteira para fazer esta pergunta.
//
// A resposta fica guardada, e isso não fere a regra de não guardar o que a
// pessoa PODE: o que fica é o que a EMPRESA É. Uma empresa nasce demonstração
// ou não, e nunca muda de lado — então a resposta guardada nunca fica velha.
// O id que ainda não existe não é guardado (pode estar nascendo agora).
// ─────────────────────────────────────────────────────────────────────────────

const marca = new Map<number, number | null>();

export async function demonstracaoDaEmpresa(empresa: number | null | undefined): Promise<Date | null> {
  if (!empresa || !Number.isInteger(empresa) || empresa <= 0) return null;
  if (marca.has(empresa)) {
    const v = marca.get(empresa)!;
    return v === null ? null : new Date(v);
  }
  const [c] = await db.select({ ate: companiesTable.demonstracaoAte }).from(companiesTable).where(eq(companiesTable.id, empresa)).limit(1);
  if (!c) return null;
  if (marca.size > 20_000) marca.clear();
  marca.set(empresa, c.ate ? c.ate.getTime() : null);
  return c.ate ?? null;
}

/** Quem acabou de criar a demonstração já sabe a resposta. */
export function lembrarDemonstracao(empresa: number, ate: Date): void {
  marca.set(empresa, ate.getTime());
}
