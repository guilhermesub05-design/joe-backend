// ─────────────────────────────────────────────────────────────────────────────
// Quem está falando é a SESSÃO, não o corpo da requisição
//
// O chat da equipe e as mensagens privadas identificam as pessoas pelo NOME.
// O nome vinha do navegador (?me=, {me}, {user}) — e o navegador manda o que
// quiser: qualquer pessoa lia a conversa privada de outras duas e mandava
// mensagem como se fosse o diretor. Agora o nome sai do cadastro de quem está
// logado. Do cadastro, e não do token: se a pessoa trocou de nome depois de
// entrar, a tela já mostra o nome novo, e é ele que tem de bater.
// ─────────────────────────────────────────────────────────────────────────────
import type { Request } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";

export async function meuNome(req: Request): Promise<string> {
  // A sessão desta requisição já traz o nome lido do cadastro (getSession junta
  // `users` a cada pedido, ver lib/auth.ts) — sem outra ida ao banco.
  if (req.user?.name && req.user.role !== "media") return req.user.name;
  const id = req.user?.userId;
  if (id !== undefined) {
    try {
      const [u] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, id)).limit(1);
      if (u?.name) return u.name;
    } catch {
      /* banco instável: cai no nome da sessão */
    }
  }
  return req.user?.name ?? "";
}
