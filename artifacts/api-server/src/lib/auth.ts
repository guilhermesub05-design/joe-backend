import { randomBytes } from "crypto";
import { eq, lt } from "drizzle-orm";
import { db, sessionsTable, usersTable } from "@workspace/db";

export interface AuthSession {
  userId: number;
  name: string;
  email: string;
  role: string;
  /**
   * Até quando esta sessão pode fazer as ações sensíveis do Command Center
   * (lib/elevacao.ts). Vem na mesma consulta da sessão: conferir não custa
   * nada a mais por pedido.
   */
  elevadoAte?: Date | null;
}

// Sessions live for 30 days. Persisted in Postgres so they survive server
// restarts and page refreshes without forcing a re-login.
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export async function issueToken(session: AuthSession, expiraEm?: Date): Promise<string> {
  const token = randomBytes(32).toString("hex");
  // A demonstração sem cadastro passa o próprio vencimento: a sessão acaba junto
  // com a empresa de exemplo (lib/demonstracao.ts).
  const expiresAt = expiraEm ?? new Date(Date.now() + SESSION_TTL_MS);
  await db.insert(sessionsTable).values({
    token,
    userId: session.userId,
    name: session.name,
    email: session.email,
    role: session.role,
    expiresAt,
  });
  return token;
}

// ── Por que esta consulta junta `users` ────────────────────────────
//
// A linha de sessão guarda name/email/role COPIADOS no dia do login, e a
// sessão vale 30 dias. Enquanto o papel vinha dessa cópia, rebaixar um admin
// não tirava o acesso dele: a tela de Usuários confirmava a mudança, o banco
// gravava "vendedor", e o token que já estava no navegador da pessoa
// continuava dizendo "admin" para o servidor. Como é o papel que libera o
// cabeçalho x-portal-id (ver isAdmin/attachOwner em tenant.ts), um
// ex-funcionário seguia lendo e apagando a base de QUALQUER cliente por até um
// mês.
//
// Lendo de `users`, o papel vale a partir do clique. O innerJoin dá de graça
// uma segunda garantia: usuário excluído deixa de ter sessão válida na hora,
// porque a junção simplesmente não encontra a linha.
//
// Custo: nenhum na prática. `sessions.token` é chave primária e `users.id`
// também — são duas buscas por índice único na mesma ida ao banco, no lugar de
// uma. Revogar sessão a cada mudança de papel resolveria menos e incomodaria
// mais: derrubaria também quem foi promovido.
export async function getSession(token: string): Promise<AuthSession | undefined> {
  const [row] = await db
    .select({
      userId: sessionsTable.userId,
      expiresAt: sessionsTable.expiresAt,
      elevadoAte: sessionsTable.elevadoAte,
      // name/email/role vêm de users, não da cópia guardada na sessão: assim
      // renomear alguém também passa a valer sem exigir novo login.
      name: usersTable.name,
      email: usersTable.email,
      role: usersTable.role,
    })
    .from(sessionsTable)
    .innerJoin(usersTable, eq(usersTable.id, sessionsTable.userId))
    .where(eq(sessionsTable.token, token));
  if (!row) return undefined;

  if (row.expiresAt.getTime() <= Date.now()) {
    // Expired: clean up and treat as invalid.
    await db.delete(sessionsTable).where(eq(sessionsTable.token, token));
    return undefined;
  }

  return {
    userId: row.userId,
    name: row.name,
    email: row.email,
    role: row.role,
    elevadoAte: row.elevadoAte ?? null,
  };
}

export async function revokeToken(token: string): Promise<void> {
  await db.delete(sessionsTable).where(eq(sessionsTable.token, token));
}

export async function purgeExpiredSessions(): Promise<void> {
  await db.delete(sessionsTable).where(lt(sessionsTable.expiresAt, new Date()));
}
