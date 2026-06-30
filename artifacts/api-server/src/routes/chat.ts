import { Router, type IRouter } from "express";
import { desc } from "drizzle-orm";
import { db, chatMessagesTable } from "@workspace/db";

const router: IRouter = Router();

router.get("/chat", async (_req, res): Promise<void> => {
  const messages = await db.select().from(chatMessagesTable).orderBy(desc(chatMessagesTable.createdAt)).limit(100);

  res.json(messages.reverse().map((m) => ({
    ...m,
    created_at: m.createdAt,
  })));
});

router.post("/chat", async (req, res): Promise<void> => {
  const { user, text } = req.body;

  if (!user || !text) {
    res.status(400).json({ error: "user e text são obrigatórios" });
    return;
  }

  const now = new Date();
  const time = now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

  const [message] = await db.insert(chatMessagesTable).values({
    user,
    text,
    time,
  }).returning();

  res.status(201).json({
    ...message,
    created_at: message.createdAt,
  });
});

export default router;
