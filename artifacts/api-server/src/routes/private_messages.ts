import { Router, type IRouter } from "express";
import { db, privateMessagesTable } from "@workspace/db";
import { or, and, eq, desc } from "drizzle-orm";

const router: IRouter = Router();

// GET /dm?from=X&to=Y — conversa entre dois usuários
router.get("/dm", async (req, res): Promise<void> => {
  const { from, to } = req.query as { from: string; to: string };
  if (!from || !to) { res.status(400).json({ error: "from e to obrigatórios" }); return; }
  const msgs = await db.select().from(privateMessagesTable).where(
    or(
      and(eq(privateMessagesTable.fromUser, from), eq(privateMessagesTable.toUser, to)),
      and(eq(privateMessagesTable.fromUser, to), eq(privateMessagesTable.toUser, from))
    )
  ).orderBy(desc(privateMessagesTable.createdAt)).limit(100);
  res.json(msgs.reverse());
});

// POST /dm — enviar mensagem privada
router.post("/dm", async (req, res): Promise<void> => {
  const { fromUser, toUser, text } = req.body;
  if (!fromUser || !toUser || !text) { res.status(400).json({ error: "fromUser, toUser, text obrigatórios" }); return; }
  const [row] = await db.insert(privateMessagesTable).values({ fromUser, toUser, text, lida: false }).returning();
  res.json(row);
});

// GET /dm/unread?user=X — contagem de não lidas por remetente
router.get("/dm/unread", async (req, res): Promise<void> => {
  const { user } = req.query as { user: string };
  if (!user) { res.json({}); return; }
  const msgs = await db.select().from(privateMessagesTable).where(and(eq(privateMessagesTable.toUser, user), eq(privateMessagesTable.lida, false)));
  const counts: Record<string, number> = {};
  msgs.forEach(m => { counts[m.fromUser] = (counts[m.fromUser] || 0) + 1; });
  res.json(counts);
});

// PUT /dm/read?from=X&to=Y — marcar como lidas
router.put("/dm/read", async (req, res): Promise<void> => {
  const { from, to } = req.query as { from: string; to: string };
  await db.update(privateMessagesTable).set({ lida: true }).where(and(eq(privateMessagesTable.fromUser, from), eq(privateMessagesTable.toUser, to)));
  res.json({ ok: true });
});

export default router;
