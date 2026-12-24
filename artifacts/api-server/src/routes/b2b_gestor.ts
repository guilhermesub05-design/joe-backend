import { Router, type IRouter } from "express";
import { getModel, isGeminiConfigured, geminiUserError } from "../lib/gemini";
import { exigeRecurso } from "../lib/plano";

// ── Módulo b2b.ai / Gestor — Planejamento e Gestão Comercial ────────
// Rotas agrupadas sob /api/b2b/gestor/*

const router: IRouter = Router();

// Guarda de plano — a MESMA de b2b_ai.ts, e pelo mesmo motivo.
//
// Este arquivo é um router IRMÃO daquele, montado ao lado em routes/index.ts.
// A porta de lá até cobre estas rotas, mas só enquanto aquele router for
// montado antes deste; com a porta aqui, as três rotas (previsão, auditoria de
// vendedor, planejamento de sprint) não dependem da ordem dos routers para não
// servir o módulo Pro a qualquer conta — e gastar Gemini nisso.
//
// Fica no topo, antes de qualquer rota, de propósito: rota nova acrescentada
// abaixo já nasce protegida, sem ninguém precisar lembrar.
//
// Ancorada em "/b2b" (ver b2b_ai.ts): sem o caminho, a porta rodava também nas
// requisições de passagem para os routers montados depois deste, e fechava
// rotas que não são do JOE AI para quem não é Pro.
router.use("/b2b", exigeRecurso("b2bai"));

const UNAVAILABLE =
  "b2b.ai indisponível: configure a variável de ambiente GEMINI_API_KEY para habilitar o agente inteligente.";

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function num(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && !Number.isNaN(Number(v))) {
    return Number(v);
  }
  return undefined;
}

function parseJsonResponse(raw: string): unknown | null {
  try {
    return JSON.parse(raw);
  } catch {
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

type ShapeSpec = Record<string, "string" | "string[]">;

// Garante que o JSON da IA tem exatamente as chaves/tipos esperados pelos
// dashboards do front-end; qualquer desvio vira 502 em vez de 200 quebrado.
function validateShape(
  dados: unknown,
  shape: ShapeSpec,
): Record<string, unknown> | null {
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) return null;
  const obj = dados as Record<string, unknown>;
  const clean: Record<string, unknown> = {};
  for (const [key, kind] of Object.entries(shape)) {
    const v = obj[key];
    if (kind === "string") {
      if (typeof v !== "string" || !v.trim()) return null;
      clean[key] = v;
    } else {
      if (!Array.isArray(v) || !v.every((i) => typeof i === "string")) {
        return null;
      }
      clean[key] = v;
    }
  }
  return clean;
}

// ── POST /api/b2b/gestor/forecast — Previsão de Metas e Riscos ──────
router.post("/b2b/gestor/forecast", async (req, res): Promise<void> => {
  if (!isGeminiConfigured()) {
    res.status(503).json({ error: UNAVAILABLE });
    return;
  }

  const meta = num(req.body?.meta ?? req.body?.meta_mes ?? req.body?.meta_financeira);
  const rawNegocios: unknown = req.body?.negocios ?? req.body?.deals ?? req.body?.pipeline;

  if (meta === undefined || !Array.isArray(rawNegocios) || rawNegocios.length === 0) {
    res.status(400).json({
      error:
        "Campos obrigatórios: 'meta' (número, meta financeira do mês) e 'negocios' (array com valor, dias_na_etapa e temperatura).",
    });
    return;
  }

  const negocios = rawNegocios
    .filter((n): n is Record<string, unknown> => Boolean(n) && typeof n === "object")
    .map((n, i) => ({
      nome: str(n["nome"]) ?? str(n["cliente"]) ?? `Negócio ${i + 1}`,
      valor: num(n["valor"]) ?? 0,
      dias_na_etapa: num(n["dias_na_etapa"]) ?? num(n["dias_na_mesma_etapa"]) ?? num(n["dias"]) ?? 0,
      temperatura: str(n["temperatura"]) ?? "não informada",
      etapa: str(n["etapa"]) ?? str(n["estagio"]) ?? "não informada",
    }))
    .filter((n) => n.valor > 0 || n.temperatura !== "não informada" || n.etapa !== "não informada");

  if (negocios.length === 0) {
    res.status(400).json({
      error:
        "Nenhum negócio válido encontrado em 'negocios'. Cada item deve ter ao menos 'valor', 'temperatura' ou 'etapa'.",
    });
    return;
  }

  try {
    const model = getModel({
      chaveOpenAi: req.iaChaveOpenAi,
      generationConfig: { responseMimeType: "application/json" },
      systemInstruction:
        "Você é um Diretor de Vendas B2B experiente. Analise pipelines com rigor analítico e responda SEMPRE e APENAS com JSON válido, em português do Brasil, com valores monetários no formato 'R$ X.XXX,XX'.",
    });
    if (!model) {
      res.status(503).json({ error: UNAVAILABLE });
      return;
    }

    const prompt = `Analise a viabilidade da meta do mês com base no pipeline abaixo. Identifique gargalos (negócios parados há muitos dias, temperatura fria com valor alto, concentração de risco) e calcule o faturamento projetado de forma realista (ponderando valor pela temperatura e tempo parado). Responda APENAS com um objeto JSON válido, sem texto extra, com exatamente estas chaves:
{
  "status_da_meta": "Em risco" | "No caminho",
  "faturamento_projetado": string (ex.: "R$ 45.000,00"),
  "alertas_de_risco": string[] (cada alerta cita o negócio e o problema, ex.: "Negócio X parado há 20 dias na negociação"),
  "acao_imediata_sugerida": string
}

Meta financeira do mês: R$ ${meta.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}

Negócios em andamento:
${JSON.stringify(negocios, null, 2)}`;

    const result = await model.generateContent(prompt);
    const raw = result.response.text();
    const dados = validateShape(parseJsonResponse(raw), {
      status_da_meta: "string",
      faturamento_projetado: "string",
      alertas_de_risco: "string[]",
      acao_imediata_sugerida: "string",
    });

    if (!dados) {
      req.log.error({ raw }, "b2b.ai gestor: forecast com JSON fora do contrato");
      res.status(500).json({ error: "A IA não retornou um JSON válido no formato esperado. Tente novamente." });
      return;
    }

    res.json(dados);
  } catch (err) {
    req.log.error({ err }, "b2b.ai gestor: falha no forecast");
    {
      const ge = geminiUserError(err, "Falha ao gerar o forecast. Tente novamente em instantes.");
      res.status(ge.status).json({ error: ge.error });
    }
  }
});

// ── POST /api/b2b/gestor/auditoria-vendedor — Coach de Vendas ───────
router.post("/b2b/gestor/auditoria-vendedor", async (req, res): Promise<void> => {
  if (!isGeminiConfigured()) {
    res.status(503).json({ error: UNAVAILABLE });
    return;
  }

  const vendedor = str(req.body?.vendedor) ?? str(req.body?.nome);
  const historico =
    str(req.body?.historico) ??
    str(req.body?.mensagens) ??
    str(req.body?.transcricoes) ??
    (Array.isArray(req.body?.mensagens)
      ? (req.body.mensagens as unknown[])
          .filter((m): m is string => typeof m === "string")
          .join("\n")
      : undefined);

  if (!vendedor?.trim() || !historico?.trim()) {
    res.status(400).json({
      error:
        "Campos obrigatórios: 'vendedor' (nome) e 'historico' (mensagens/transcrições recentes — string ou array de strings em 'mensagens').",
    });
    return;
  }

  try {
    const model = getModel({
      chaveOpenAi: req.iaChaveOpenAi,
      generationConfig: { responseMimeType: "application/json" },
      systemInstruction:
        "Você é um coach de vendas B2B sênior. Avalie a performance de vendedores com honestidade construtiva e responda SEMPRE e APENAS com JSON válido, em português do Brasil.",
    });
    if (!model) {
      res.status(503).json({ error: UNAVAILABLE });
      return;
    }

    const prompt = `Avalie a performance do vendedor "${vendedor.trim()}" na condução do fechamento, tratamento de objeções e persuasão, com base no histórico abaixo (conversas/transcrições de negócios, incluindo perdidos). Responda APENAS com um objeto JSON válido, sem texto extra, com exatamente estas chaves:
{
  "pontos_fortes": string[],
  "pontos_fracos_identificados": string[],
  "motivo_principal_das_perdas": string,
  "feedback_para_o_gestor_passar": string (texto pronto, construtivo e específico, para o gestor repassar ao vendedor)
}

Histórico recente de mensagens/transcrições:
"""
${historico}
"""`;

    const result = await model.generateContent(prompt);
    const raw = result.response.text();
    const dados = validateShape(parseJsonResponse(raw), {
      pontos_fortes: "string[]",
      pontos_fracos_identificados: "string[]",
      motivo_principal_das_perdas: "string",
      feedback_para_o_gestor_passar: "string",
    });

    if (!dados) {
      req.log.error({ raw }, "b2b.ai gestor: auditoria com JSON fora do contrato");
      res.status(500).json({ error: "A IA não retornou um JSON válido no formato esperado. Tente novamente." });
      return;
    }

    res.json(dados);
  } catch (err) {
    req.log.error({ err }, "b2b.ai gestor: falha na auditoria de vendedor");
    {
      const ge = geminiUserError(err, "Falha ao auditar o vendedor. Tente novamente em instantes.");
      res.status(ge.status).json({ error: ge.error });
    }
  }
});

// ── POST /api/b2b/gestor/planejamento-sprint — Estrategista Tático ──
router.post("/b2b/gestor/planejamento-sprint", async (req, res): Promise<void> => {
  if (!isGeminiConfigured()) {
    res.status(503).json({ error: UNAVAILABLE });
    return;
  }

  const objetivo =
    str(req.body?.objetivo) ?? str(req.body?.objetivo_do_mes) ?? str(req.body?.meta);
  const contexto = str(req.body?.contexto) ?? str(req.body?.detalhes);

  if (!objetivo?.trim()) {
    res.status(400).json({
      error: "Campo 'objetivo' é obrigatório (ex.: 'Aumentar vendas no setor X').",
    });
    return;
  }

  try {
    const model = getModel({
      chaveOpenAi: req.iaChaveOpenAi,
      generationConfig: { responseMimeType: "application/json" },
      systemInstruction:
        "Você é um estrategista comercial B2B tático. Crie planos de ataque executáveis para equipes de vendas e responda SEMPRE e APENAS com JSON válido, em português do Brasil.",
    });
    if (!model) {
      res.status(503).json({ error: UNAVAILABLE });
      return;
    }

    const prompt = `Crie um plano de ataque estruturado para a equipe comercial executar durante o mês, com base no objetivo abaixo. Responda APENAS com um objeto JSON válido, sem texto extra, com exatamente estas chaves:
{
  "argumento_principal_de_venda": string,
  "top_3_objecoes_esperadas": string[] (exatamente 3 itens, cada um com a objeção e como contorná-la),
  "kpis_para_acompanhar_semanalmente": string[],
  "roteiro_de_kickoff_da_equipe": string (roteiro pronto para o gestor abrir a reunião de kickoff com a equipe)
}

Objetivo do mês: ${objetivo.trim()}
Contexto adicional: ${contexto?.trim() || "nenhum"}`;

    const result = await model.generateContent(prompt);
    const raw = result.response.text();
    const dados = validateShape(parseJsonResponse(raw), {
      argumento_principal_de_venda: "string",
      top_3_objecoes_esperadas: "string[]",
      kpis_para_acompanhar_semanalmente: "string[]",
      roteiro_de_kickoff_da_equipe: "string",
    });

    if (!dados) {
      req.log.error({ raw }, "b2b.ai gestor: sprint com JSON fora do contrato");
      res.status(500).json({ error: "A IA não retornou um JSON válido no formato esperado. Tente novamente." });
      return;
    }

    res.json(dados);
  } catch (err) {
    req.log.error({ err }, "b2b.ai gestor: falha no planejamento de sprint");
    {
      const ge = geminiUserError(err, "Falha ao gerar o planejamento. Tente novamente em instantes.");
      res.status(ge.status).json({ error: ge.error });
    }
  }
});

export default router;
