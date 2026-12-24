import { Router, type IRouter } from "express";
import { db, privateMessagesTable } from "@workspace/db";
import { or, and, eq, desc } from "drizzle-orm";
import { ownerId } from "../lib/tenant";
import { meuNome } from "../lib/quem-sou";

const router: IRouter = Router();

// GET /dm?me=X&with=Y — conversa entre dois usuários (também aceita from/to)
router.get("/dm", async (req, res): Promise<void> => {
  // "me" é quem está logado (lib/quem-sou.ts); o ?me= do navegador é ignorado.
  const me = await meuNome(req);
  const other = String(req.query.with ?? req.query.to ?? "");
  const oid = ownerId(req);
  if (!me || !other) { res.status(400).json({ error: "me e with obrigatórios" }); return; }
  const msgs = await db.select().from(privateMessagesTable).where(
    and(
      eq(privateMessagesTable.ownerId, oid),
      or(
        and(eq(privateMessagesTable.fromUser, me), eq(privateMessagesTable.toUser, other)),
        and(eq(privateMessagesTable.fromUser, other), eq(privateMessagesTable.toUser, me))
      )
    )
  ).orderBy(desc(privateMessagesTable.createdAt)).limit(100);
  // Mark the other party's messages to me as read when the conversation is opened.
  await db.update(privateMessagesTable).set({ lida: true }).where(
    and(eq(privateMessagesTable.ownerId, oid), eq(privateMessagesTable.fromUser, other), eq(privateMessagesTable.toUser, me), eq(privateMessagesTable.lida, false))
  );
  res.json(msgs.reverse().map((m) => ({ ...m, created_at: m.createdAt, author: m.fromUser, content: m.text })));
});

// POST /dm — enviar mensagem privada. Aceita {me,with,content} ou {fromUser,toUser,text}
router.post("/dm", async (req, res): Promise<void> => {
  const fromUser = await meuNome(req);
  const toUser = req.body.with ?? req.body.toUser ?? req.body.to;
  const text = req.body.content ?? req.body.text;
  const oid = ownerId(req);
  if (!fromUser || !toUser || !text) { res.status(400).json({ error: "me, with e content obrigatórios" }); return; }
  const [row] = await db.insert(privateMessagesTable).values({ ownerId: oid, fromUser: String(fromUser), toUser: String(toUser), text, lida: false }).returning();
  res.json({ ...row, created_at: row.createdAt, author: row.fromUser, content: row.text });
});

// GET /dm/unread?me=X — total de não lidas (e detalhamento por remetente)
router.get("/dm/unread", async (req, res): Promise<void> => {
  const me = await meuNome(req);
  const oid = ownerId(req);
  if (!me) { res.json({ count: 0, byUser: {} }); return; }
  const msgs = await db.select().from(privateMessagesTable).where(and(eq(privateMessagesTable.ownerId, oid), eq(privateMessagesTable.toUser, me), eq(privateMessagesTable.lida, false)));
  const byUser: Record<string, number> = {};
  msgs.forEach(m => { byUser[m.fromUser] = (byUser[m.fromUser] || 0) + 1; });
  res.json({ count: msgs.length, byUser });
});

// PUT /dm/read?from=X&to=Y — marcar como lidas
router.put("/dm/read", async (req, res): Promise<void> => {
  // Só marca como lidas as mensagens que chegaram para quem está logado.
  const from = String((req.query as Record<string, unknown>).from ?? "");
  const to = await meuNome(req);
  const oid = ownerId(req);
  await db.update(privateMessagesTable).set({ lida: true }).where(and(eq(privateMessagesTable.ownerId, oid), eq(privateMessagesTable.fromUser, from), eq(privateMessagesTable.toUser, to)));
  res.json({ ok: true });
});

export default router;
