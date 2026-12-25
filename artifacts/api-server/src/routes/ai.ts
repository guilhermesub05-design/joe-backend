import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, isDatabaseConfigured, leadsTable, sellersTable, boardListsTable } from "@workspace/db";
import { getModel, isGeminiConfigured, geminiUserError } from "../lib/gemini";
import { ownerId } from "../lib/tenant";

const router: IRouter = Router();

// Quantos negócios fechados entram no detalhe do contexto (data + vendedor +
// valor de cada um). Alto o bastante pra cobrir um mês de fechamentos sem
// estourar o prompt; o total real (contagem/receita/win rate) sempre bate,
// mesmo quando a lista detalhada é truncada.
const MAX_NEGOCIOS_FECHADOS_DETALHADOS = 40;

function fmtData(d: Date | string | null): string {
  if (!d) return "data não registrada";
  const dt = d instanceof Date ? d : new Date(d);
  return Number.isNaN(dt.getTime()) ? "data não registrada" : dt.toLocaleDateString("pt-BR");
}

async function buildCrmContext(oid: number): Promise<string> {
  if (!isDatabaseConfigured) {
    return "O banco de dados não está configurado neste ambiente, então não há dados do CRM disponíveis no momento.";
  }
  try {
    const [leads, sellers, lists] = await Promise.all([
      db.select().from(leadsTable).where(eq(leadsTable.ownerId, oid)),
      db.select().from(sellersTable).where(eq(sellersTable.ownerId, oid)),
      db.select().from(boardListsTable).where(eq(boardListsTable.ownerId, oid)),
    ]);

    const sellerNomeById = new Map(sellers.map((s) => [s.id, s.name]));
    const listaById = new Map(lists.map((l) => [l.id, l]));
    const nomeVendedor = (l: typeof leadsTable.$inferSelect) =>
      l.sellerId != null ? (sellerNomeById.get(l.sellerId) ?? "vendedor removido") : "sem vendedor atribuído";
    const ehFechado = (l: typeof leadsTable.$inferSelect) =>
      l.listId != null ? (listaById.get(l.listId)?.isWon ?? false) : l.estagio === "ganho";

    // As colunas REAIS do Kanban do portal — cada portal pode ter renomeado,
    // criado ou removido colunas, então isso não é mais um enum fixo de 4
    // estágios. Sem isso o JOE respondia com base num funil que não existe mais.
    const listasOrdenadas = [...lists].sort((a, b) => a.position - b.position);
    const porColuna = listasOrdenadas.map((l) => {
      const doColuna = leads.filter((ld) => ld.listId === l.id);
      const valor = doColuna.reduce((acc, ld) => acc + parseFloat(ld.valor), 0);
      return `"${l.title}"${l.isWon ? " [coluna de fechamento]" : ""}: ${doColuna.length} negócios, R$ ${valor.toLocaleString("pt-BR")}`;
    });
    const semColuna = leads.filter((l) => l.listId == null).length;

    const fechados = leads
      .filter(ehFechado)
      .sort((a, b) => {
        const da = (a.closedAt ?? a.updatedAt) as Date | string;
        const db_ = (b.closedAt ?? b.updatedAt) as Date | string;
        return new Date(db_).getTime() - new Date(da).getTime();
      });
    const receitaFechada = fechados.reduce((acc, l) => acc + parseFloat(l.valor), 0);
    const winRate = leads.length > 0 ? (fechados.length / leads.length) * 100 : 0;

    const negociosFechados = fechados.slice(0, MAX_NEGOCIOS_FECHADOS_DETALHADOS).map((l) => {
      const data = fmtData((l.closedAt ?? l.updatedAt) as Date | string | null);
      return `#${l.id} ${l.empresa} (contato: ${l.nome}) — fechado em ${data}, vendedor: ${nomeVendedor(l)}, valor: R$ ${parseFloat(l.valor).toLocaleString("pt-BR")}`;
    });
    const restantesFechados = fechados.length - negociosFechados.length;

    const abertos = leads.filter((l) => !ehFechado(l));
    const topAbertos = [...abertos]
      .sort((a, b) => parseFloat(b.valor) - parseFloat(a.valor))
      .slice(0, 8)
      .map((l) => {
        const coluna = l.listId != null ? (listaById.get(l.listId)?.title ?? "sem coluna") : "sem coluna";
        return `#${l.id} ${l.nome} (${l.empresa}) — coluna "${coluna}", vendedor: ${nomeVendedor(l)}, R$ ${parseFloat(l.valor).toLocaleString("pt-BR")}, score ${l.score}`;
      });

    const equipe = sellers
      .map((s) => `${s.name}: R$ ${parseFloat(s.revenue).toLocaleString("pt-BR")} em vendas registradas`)
      .slice(0, 12);

    return [
      `Quadro Kanban do portal: ${lists.length} colunas, ${leads.length} negócios no total${semColuna ? ` (${semColuna} sem coluna definida)` : ""}.`,
      porColuna.length ? `Negócios por coluna do Kanban → ${porColuna.join(" | ")}.` : "",
      `Negócios FECHADOS (nas colunas marcadas como fechamento): ${fechados.length}. Receita fechada: R$ ${receitaFechada.toLocaleString("pt-BR")}. Win rate: ${winRate.toFixed(1)}%.`,
      negociosFechados.length
        ? `Detalhe de cada negócio fechado (mais recente primeiro — usa data, vendedor e valor exatos daqui, nunca invente):\n- ${negociosFechados.join("\n- ")}${restantesFechados > 0 ? `\n(+ ${restantesFechados} outros negócios fechados, não listados individualmente aqui)` : ""}`
        : "Nenhum negócio fechado ainda.",
      topAbertos.length ? `Principais negócios em aberto por valor:\n- ${topAbertos.join("\n- ")}` : "",
      equipe.length ? `Equipe de vendas (receita total registrada por vendedor):\n- ${equipe.join("\n- ")}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  } catch {
    return "Não foi possível carregar os dados do CRM neste momento.";
  }
}

const SYSTEM_PROMPT = `Você é o JOE, um copiloto comercial de IA que ajuda o usuário — uma empresa que usa esta plataforma de gestão comercial — a vender mais os produtos e serviços DELA.
Ajude o usuário a raciocinar sobre vendas: análise de leads, priorização do funil, estratégia de abordagem, redação de mensagens e e-mails de vendas, interpretação de métricas (CAC, LTV, ROI, win rate) e próximos passos práticos.

O contexto do CRM abaixo reflete o Kanban REAL do portal: as colunas têm nomes escolhidos pelo próprio usuário (não são só "Prospecção/Qualificado/Negociação/Ganho") e uma ou mais colunas podem estar marcadas como coluna de fechamento. Quando o usuário perguntar quais negócios fecharam, em que dia, ou com qual vendedor, responda usando exatamente os dados da lista "Detalhe de cada negócio fechado" (data, vendedor e valor já vêm prontos ali) — nunca estime, arredonde datas ou invente um vendedor que não está listado. Se a pergunta for sobre um negócio específico que não aparece no detalhe (porque a lista foi truncada), diga isso e sugira o usuário consultar o card no Kanban ou filtrar por vendedor/período.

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
      chaveOpenAi: req.iaChaveOpenAi,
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
