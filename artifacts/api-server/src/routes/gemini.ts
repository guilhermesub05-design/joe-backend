import { Router, type IRouter } from "express";
import { getModel, isGeminiConfigured, geminiUserError } from "../lib/gemini";

const router: IRouter = Router();

const UNAVAILABLE =
  "IA indisponível: configure a variável de ambiente GEMINI_API_KEY para habilitar os recursos do Gemini.";

interface HistoryTurn {
  role: "user" | "assistant" | "model";
  content: string;
}

// ── POST /api/analisar-lead ─────────────────────────────────────────
// Recebe texto livre e extrai dados estruturados do lead em JSON.
router.post("/analisar-lead", async (req, res): Promise<void> => {
  if (!isGeminiConfigured()) {
    res.status(503).json({ error: UNAVAILABLE });
    return;
  }

  const texto: unknown = req.body?.texto ?? req.body?.text ?? req.body?.conteudo;
  if (typeof texto !== "string" || !texto.trim()) {
    res.status(400).json({ error: "Campo 'texto' é obrigatório (string)." });
    return;
  }

  try {
    const model = getModel({
      generationConfig: { responseMimeType: "application/json" },
    });
    if (!model) {
      res.status(503).json({ error: UNAVAILABLE });
      return;
    }

    const prompt = `Você é um analista de vendas B2B. Extraia os dados do lead a partir do texto abaixo
(pode ser uma conversa de WhatsApp, anotação ou formulário) e responda APENAS com um objeto JSON válido,
sem texto extra, com exatamente estas chaves:
{
  "nome": string | null,
  "telefone": string | null,
  "empresa": string | null,
  "interesse_principal": string | null,
  "temperatura": "quente" | "morno" | "frio"
}
Regras: use null quando a informação não estiver presente. "temperatura" reflete o nível de interesse/urgência do lead.

Texto do lead:
"""
${texto}
"""`;

    const result = await model.generateContent(prompt);
    const raw = result.response.text();

    let dados: unknown;
    try {
      dados = JSON.parse(raw);
    } catch {
      res.status(502).json({ error: "A IA não retornou um JSON válido.", raw });
      return;
    }

    res.json({ dados });
  } catch (err) {
    req.log.error({ err }, "Falha ao analisar lead com Gemini");
    { const ge = geminiUserError(err, "Falha ao analisar o lead."); res.status(ge.status).json({ error: ge.error }); }
  }
});

// ── POST /api/chat-comercial ────────────────────────────────────────
// Assistente de atendimento persuasivo, com histórico opcional.
router.post("/chat-comercial", async (req, res): Promise<void> => {
  if (!isGeminiConfigured()) {
    res.status(503).json({ error: UNAVAILABLE });
    return;
  }

  const mensagem: unknown = req.body?.mensagem ?? req.body?.message ?? req.body?.texto;
  if (typeof mensagem !== "string" || !mensagem.trim()) {
    res.status(400).json({ error: "Campo 'mensagem' é obrigatório (string)." });
    return;
  }

  const rawHistory: unknown = req.body?.historico ?? req.body?.history;
  const history = Array.isArray(rawHistory)
    ? (rawHistory as HistoryTurn[])
        .filter((h) => h && typeof h.content === "string" && h.content.trim())
        .map((h) => ({
          role: h.role === "assistant" || h.role === "model" ? ("model" as const) : ("user" as const),
          parts: [{ text: String(h.content) }],
        }))
    : [];

  try {
    const model = getModel({
      systemInstruction:
        "Você é um assistente comercial B2B especialista em vendas e conversão. Responda em português do Brasil, de forma persuasiva, empática e consultiva, sempre conduzindo o cliente ao próximo passo (agendar, cotar, fechar). Seja objetivo e evite promessas irreais.",
    });
    if (!model) {
      res.status(503).json({ error: UNAVAILABLE });
      return;
    }

    const chat = model.startChat({ history });
    const result = await chat.sendMessage(mensagem);
    const resposta = result.response.text();

    res.json({ resposta });
  } catch (err) {
    req.log.error({ err }, "Falha no chat comercial com Gemini");
    { const ge = geminiUserError(err, "Falha ao gerar a resposta comercial."); res.status(ge.status).json({ error: ge.error }); }
  }
});

// ── POST /api/gerar-copy ────────────────────────────────────────────
// Gera textos persuasivos (prospecção, e-mail, anúncio) a partir de parâmetros.
router.post("/gerar-copy", async (req, res): Promise<void> => {
  if (!isGeminiConfigured()) {
    res.status(503).json({ error: UNAVAILABLE });
    return;
  }

  const {
    produto,
    publico,
    tipo,
    tom,
    detalhes,
  }: {
    produto?: string;
    publico?: string;
    tipo?: string;
    tom?: string;
    detalhes?: string;
  } = req.body ?? {};

  if (typeof produto !== "string" || !produto.trim()) {
    res.status(400).json({
      error: "Campo 'produto' é obrigatório (nome do produto, serviço ou evento).",
    });
    return;
  }

  const tipoCopy = (typeof tipo === "string" && tipo.trim()) || "roteiro de prospecção";

  try {
    const model = getModel({
      systemInstruction:
        "Você é um copywriter sênior de marketing e vendas B2B. Escreva textos persuasivos, claros e prontos para uso, em português do Brasil, aplicando boas práticas de copywriting (gatilho, benefício, prova, chamada para ação).",
    });
    if (!model) {
      res.status(503).json({ error: UNAVAILABLE });
      return;
    }

    const prompt = `Crie um(a) "${tipoCopy}" persuasivo(a).
Produto/Serviço/Evento: ${produto}
Público-alvo: ${publico?.trim() || "não especificado"}
Tom de voz: ${tom?.trim() || "profissional e envolvente"}
Detalhes adicionais: ${detalhes?.trim() || "nenhum"}

Entregue o texto final formatado e pronto para publicar.`;

    const result = await model.generateContent(prompt);
    const copy = result.response.text();

    res.json({ copy });
  } catch (err) {
    req.log.error({ err }, "Falha ao gerar copy com Gemini");
    { const ge = geminiUserError(err, "Falha ao gerar o texto."); res.status(ge.status).json({ error: ge.error }); }
  }
});

export default router;
