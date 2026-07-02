import { Router, type IRouter } from "express";
import { getModel, isGeminiConfigured } from "../lib/gemini";

// ── Módulo b2b.ai — agente inteligente do Plano Pro ─────────────────
// Rotas agrupadas sob /api/b2b/*

const router: IRouter = Router();

const UNAVAILABLE =
  "b2b.ai indisponível: configure a variável de ambiente GEMINI_API_KEY para habilitar o agente inteligente.";

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function parseJsonResponse(raw: string): unknown | null {
  try {
    return JSON.parse(raw);
  } catch {
    // Alguns modelos envolvem o JSON em cercas de código — tenta extrair.
    const match = raw.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch {
        return null;
      }
    }
    return null;
  }
}

// ── POST /api/b2b/triagem — O Guardião do Funil ─────────────────────
// Recebe dados brutos de um lead e devolve classificação estruturada.
router.post("/b2b/triagem", async (req, res): Promise<void> => {
  if (!isGeminiConfigured()) {
    res.status(503).json({ error: UNAVAILABLE });
    return;
  }

  const nome = str(req.body?.nome);
  const empresa = str(req.body?.empresa);
  const cargo = str(req.body?.cargo);
  const mensagem = str(req.body?.mensagem);
  const contexto = str(req.body?.contexto);

  const contextoLead = (mensagem ?? contexto ?? "").trim();
  if (!nome?.trim() && !empresa?.trim() && !contextoLead) {
    res.status(400).json({
      error:
        "Envie ao menos um destes campos: 'nome', 'empresa', 'mensagem' (ou 'contexto').",
    });
    return;
  }

  try {
    const model = getModel({
      generationConfig: { responseMimeType: "application/json" },
      systemInstruction:
        "Você é um analista de pré-vendas B2B sênior. Avalie leads com rigor e responda SEMPRE e APENAS com JSON válido, em português do Brasil.",
    });
    if (!model) {
      res.status(503).json({ error: UNAVAILABLE });
      return;
    }

    const prompt = `Avalie o lead abaixo e classifique-o. Responda APENAS com um objeto JSON válido, sem texto extra, com exatamente estas chaves:
{
  "lead_score": "Quente" | "Morno" | "Frio",
  "segmento_inferido": string,
  "resumo_do_perfil": string,
  "proxima_acao_recomendada": string
}

Dados do lead:
- Nome: ${nome?.trim() || "não informado"}
- Empresa: ${empresa?.trim() || "não informada"}
- Cargo: ${cargo?.trim() || "não informado"}
- Mensagem inicial / contexto: ${contextoLead || "não informado"}`;

    const result = await model.generateContent(prompt);
    const raw = result.response.text();
    const dados = parseJsonResponse(raw);

    if (!dados || typeof dados !== "object") {
      res.status(502).json({ error: "A IA não retornou um JSON válido.", raw });
      return;
    }

    res.json(dados);
  } catch (err) {
    req.log.error({ err }, "b2b.ai: falha na triagem de lead");
    res.status(500).json({
      error: "Falha ao processar a triagem. Tente novamente em instantes.",
    });
  }
});

// ── POST /api/b2b/analisar-reuniao — O Assistente de CRM ────────────
// Recebe a transcrição de uma reunião e extrai os pontos focais.
router.post("/b2b/analisar-reuniao", async (req, res): Promise<void> => {
  if (!isGeminiConfigured()) {
    res.status(503).json({ error: UNAVAILABLE });
    return;
  }

  const transcricao: unknown =
    req.body?.transcricao ?? req.body?.transcript ?? req.body?.texto;
  if (typeof transcricao !== "string" || !transcricao.trim()) {
    res.status(400).json({
      error: "Campo 'transcricao' é obrigatório (texto da reunião).",
    });
    return;
  }

  try {
    const model = getModel({
      generationConfig: { responseMimeType: "application/json" },
      systemInstruction:
        "Você é um assistente de CRM especializado em reuniões comerciais B2B. Extraia informações com precisão e responda SEMPRE e APENAS com JSON válido, em português do Brasil.",
    });
    if (!model) {
      res.status(503).json({ error: UNAVAILABLE });
      return;
    }

    const prompt = `Leia a transcrição da reunião comercial abaixo e extraia os pontos focais para o CRM. Responda APENAS com um objeto JSON válido, sem texto extra, com exatamente estas chaves:
{
  "dores_identificadas": string[],
  "orcamento_mencionado": "sim" | "nao" | string (se um valor foi citado, coloque o valor, ex.: "R$ 5.000/mês"),
  "proximos_passos": string,
  "resumo_para_crm": string
}

Transcrição da reunião:
"""
${transcricao}
"""`;

    const result = await model.generateContent(prompt);
    const raw = result.response.text();
    const dados = parseJsonResponse(raw);

    if (!dados || typeof dados !== "object") {
      res.status(502).json({ error: "A IA não retornou um JSON válido.", raw });
      return;
    }

    res.json(dados);
  } catch (err) {
    req.log.error({ err }, "b2b.ai: falha ao analisar reunião");
    res.status(500).json({
      error: "Falha ao analisar a reunião. Tente novamente em instantes.",
    });
  }
});

// ── POST /api/b2b/redator-estrategico — O Fechador de Vendas ────────
// Recebe o contexto do negócio e devolve texto persuasivo pronto.
router.post("/b2b/redator-estrategico", async (req, res): Promise<void> => {
  if (!isGeminiConfigured()) {
    res.status(503).json({ error: UNAVAILABLE });
    return;
  }

  const historico = str(req.body?.historico);
  const objecao = str(req.body?.objecao);
  const produto = str(req.body?.produto);
  const canal = str(req.body?.canal);
  const contexto = str(req.body?.contexto);

  if (
    !historico?.trim() &&
    !objecao?.trim() &&
    !produto?.trim() &&
    !contexto?.trim()
  ) {
    res.status(400).json({
      error:
        "Envie ao menos um destes campos: 'historico', 'objecao', 'produto' ou 'contexto'.",
    });
    return;
  }

  const canalSaida =
    canal?.trim().toLowerCase() === "email" ||
    canal?.trim().toLowerCase() === "e-mail"
      ? "e-mail de follow-up"
      : "mensagem de WhatsApp";

  try {
    const model = getModel({
      systemInstruction:
        "Você é um closer de vendas B2B de elite e redator estratégico. Escreva textos altamente persuasivos em português do Brasil, focados em quebrar objeções e conduzir ao fechamento. Entregue APENAS o texto final pronto para copiar e colar — sem comentários, sem explicações, sem markdown de título.",
    });
    if (!model) {
      res.status(503).json({ error: UNAVAILABLE });
      return;
    }

    const prompt = `Redija um(a) ${canalSaida} persuasivo(a) para o vendedor enviar agora.

Contexto do negócio:
- Histórico do cliente: ${historico?.trim() || "não informado"}
- Objeção atual: ${objecao?.trim() || "não informada"}
- Produto/serviço oferecido: ${produto?.trim() || "não informado"}
- Contexto adicional: ${contexto?.trim() || "nenhum"}

Objetivo: quebrar a objeção informada e chamar para o fechamento (próximo passo concreto). Entregue apenas o texto pronto.`;

    const result = await model.generateContent(prompt);
    const texto = result.response.text().trim();

    res.json({ texto });
  } catch (err) {
    req.log.error({ err }, "b2b.ai: falha no redator estratégico");
    res.status(500).json({
      error: "Falha ao redigir o texto. Tente novamente em instantes.",
    });
  }
});

export default router;
