import { Router, type IRouter } from "express";
import { eq, desc } from "drizzle-orm";
import { db, chatMessagesTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { meuNome } from "../lib/quem-sou";

const router: IRouter = Router();

router.get("/chat", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const messages = await db.select().from(chatMessagesTable).where(eq(chatMessagesTable.ownerId, oid)).orderBy(desc(chatMessagesTable.createdAt)).limit(100);

  res.json(messages.reverse().map((m) => ({
    ...m,
    created_at: m.createdAt,
    // Aliases consumed by the War Room frontend.
    author: m.user,
    content: m.text,
  })));
});

router.post("/chat", async (req, res): Promise<void> => {
  // Accept both the DB-native names (user/text) and the frontend names (author/content).
  // O autor é quem está logado (lib/quem-sou.ts), não o que vier no corpo.
  const user = await meuNome(req);
  const text = req.body.text ?? req.body.content;
  const oid = ownerId(req);

  if (!user || !text) {
    res.status(400).json({ error: "author e content são obrigatórios" });
    return;
  }

  const now = new Date();
  const time = now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

  const [message] = await db.insert(chatMessagesTable).values({
    ownerId: oid,
    user,
    text,
    time,
  }).returning();

  res.status(201).json({
    ...message,
    created_at: message.createdAt,
    author: message.user,
    content: message.text,
  });
});

export default router;
