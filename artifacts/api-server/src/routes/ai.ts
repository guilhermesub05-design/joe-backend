import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, isDatabaseConfigured, leadsTable, sellersTable } from "@workspace/db";
import { getModel, isGeminiConfigured, geminiUserError } from "../lib/gemini";
import { ownerId } from "../lib/tenant";

const router: IRouter = Router();

async function buildCrmContext(oid: number): Promise<string> {
  if (!isDatabaseConfigured) {
    return "O banco de dados não está configurado neste ambiente, então não há dados do CRM disponíveis no momento.";
  }
  try {
    const [leads, sellers] = await Promise.all([
      db.select().from(leadsTable).where(eq(leadsTable.ownerId, oid)),
      db.select().from(sellersTable).where(eq(sellersTable.ownerId, oid)),
    ]);

    const estagios = ["prospeccao", "qualificado", "negociacao", "ganho"] as const;
    const porEstagio = estagios.map((e) => {
      const doEstagio = leads.filter((l) => l.estagio === e);
      const valor = doEstagio.reduce((acc, l) => acc + parseFloat(l.valor), 0);
      return `${e}: ${doEstagio.length} leads, R$ ${valor.toLocaleString("pt-BR")}`;
    });

    const ganhos = leads.filter((l) => l.estagio === "ganho");
    const receitaLeads = ganhos.reduce((acc, l) => acc + parseFloat(l.valor), 0);
    const winRate = leads.length > 0 ? (ganhos.length / leads.length) * 100 : 0;

    const topLeads = [...leads]
      .sort((a, b) => parseFloat(b.valor) - parseFloat(a.valor))
      .slice(0, 8)
      .map((l) => `#${l.id} ${l.nome} (${l.empresa}) — ${l.estagio}, R$ ${parseFloat(l.valor).toLocaleString("pt-BR")}, score ${l.score}`);

    const equipe = sellers
      .map((s) => `${s.name}: R$ ${parseFloat(s.revenue).toLocaleString("pt-BR")} em vendas`)
      .slice(0, 12);

    return [
      `Resumo do funil (Kanban): ${leads.length} leads no total.`,
      `Por estágio → ${porEstagio.join(" | ")}.`,
      `Leads ganhos: ${ganhos.length}. Receita de leads ganhos: R$ ${receitaLeads.toLocaleString("pt-BR")}. Win rate: ${winRate.toFixed(1)}%.`,
      topLeads.length ? `Principais leads por valor:\n- ${topLeads.join("\n- ")}` : "",
      equipe.length ? `Equipe de vendas:\n- ${equipe.join("\n- ")}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  } catch {
    return "Não foi possível carregar os dados do CRM neste momento.";
  }
}

const SYSTEM_PROMPT = `Você é o JOE, um copiloto comercial de IA que ajuda o usuário — uma empresa que usa esta plataforma de gestão comercial — a vender mais os produtos e serviços DELA.
Ajude o usuário a raciocinar sobre vendas: análise de leads, priorização do funil, estratégia de abordagem, redação de mensagens e e-mails de vendas, interpretação de métricas (CAC, LTV, ROI, win rate) e próximos passos práticos.
Responda sempre em português do Brasil, de forma objetiva e acionável. Use os dados do CRM fornecidos no contexto quando forem relevantes. Se não houver dados, ajude mesmo assim com base em boas práticas comerciais. Use formatação em markdown quando ajudar na leitura (listas, negrito).`;

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

router.post("/ai/chat", async (req, res): Promise<void> => {
  if (!isGeminiConfigured()) {
    res.status(503).json({
      error: "Assistente de IA indisponível: configure a variável GEMINI_API_KEY.",
    });
    return;
  }

  const rawMessages = req.body?.messages;
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    res.status(400).json({ error: "messages é obrigatório (array de {role, content})" });
    return;
  }

  const messages: ChatMessage[] = rawMessages
    .filter((m) => m && typeof m.content === "string" && m.content.trim())
    .map((m) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: String(m.content),
    }));

  if (messages.length === 0) {
    res.status(400).json({ error: "Nenhuma mensagem válida em messages" });
    return;
  }

  const crmContext = await buildCrmContext(ownerId(req));

  const model = getModel({
    systemInstruction: `${SYSTEM_PROMPT}\n\n### Contexto atual do CRM\n${crmContext}`,
  });
  if (!model) {
    res.status(503).json({ error: "Assistente de IA indisponível." });
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");

  try {
    const history = messages.slice(0, -1).map((m) => ({
      role: m.role === "assistant" ? ("model" as const) : ("user" as const),
      parts: [{ text: m.content }],
    }));
    const last = messages[messages.length - 1];

    const chat = model.startChat({ history });
    const result = await chat.sendMessageStream(last.content);

    for await (const chunk of result.stream) {
      const text = chunk.text();
      if (text) {
        res.write(`data: ${JSON.stringify({ content: text })}\n\n`);
      }
    }

    res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
    res.end();
  } catch (err) {
    req.log.error({ err }, "Falha ao gerar resposta do assistente de IA");
    if (!res.headersSent) {
      { const ge = geminiUserError(err, "Falha ao gerar resposta da IA"); res.status(ge.status).json({ error: ge.error }); }
      return;
    }
    const ge = geminiUserError(err, "Falha ao gerar resposta da IA");
    res.write(`data: ${JSON.stringify({ error: ge.error })}\n\n`);
    res.end();
  }
});

router.get("/ai/status", (_req, res): void => {
  res.json({ available: isGeminiConfigured() });
});

export default router;
