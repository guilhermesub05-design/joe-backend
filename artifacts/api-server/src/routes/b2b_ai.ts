import { Router, type IRouter, type Request } from "express";
import { db, isDatabaseConfigured, leadsTable, sellersTable, auditLogsTable, settingsTable } from "@workspace/db";
import { desc, inArray, eq, and } from "drizzle-orm";
import { getModel, isGeminiConfigured, geminiUserError } from "../lib/gemini";
import { isWppConnected, sendWppText as sendWppTextBruto } from "../lib/whatsapp";
import { comTipoDeEnvio } from "../lib/whatsapp-canal";
import { MENSAGENS } from "../lib/whatsapp-canal-regras";
import { oficialAtiva } from "../lib/whatsapp-oficial";
import { ownerId } from "../lib/tenant";
import { exigeRecurso } from "../lib/plano";
import { alcance, condDoAlcance } from "../lib/alcance";

// Issue #6: todo envio deste arquivo é do tipo "campanha" (lib/whatsapp-canal.ts).
const sendWppText = (...a: Parameters<typeof sendWppTextBruto>) => comTipoDeEnvio("campanha", () => sendWppTextBruto(...a));

// ── Módulo b2b.ai — agente inteligente do Plano Pro ─────────────────
// Rotas agrupadas sob /api/b2b/*

const router: IRouter = Router();

// Guarda de plano: o módulo JOE AI é exclusivo do Plano Pro. Esta era a ÚNICA
// trava de plano de verdade que o app tinha — todas as outras eram cadeado de
// CSS. A regra saiu daqui e foi pra lib/plano.ts, onde mora uma vez só e é
// usada também pelo cadeado do menu e pela recomendação da tela de Planos.
//
// ANCORADA EM "/b2b", e isso não é detalhe: este router é montado na raiz em
// routes/index.ts, e um `router.use(porta)` sem caminho roda em TODA requisição
// que passa por ele — inclusive as que só estão de passagem para os routers
// montados depois. Sem o caminho, a conta Gratuita e a Standard levavam 403 em
// /funil/leads, /inbox/messages, /feature-flags/effective e /joe/tts, que nada
// têm a ver com o JOE AI (achado da auditoria de outubro/2026).
router.use("/b2b", exigeRecurso("b2bai"));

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
      chaveOpenAi: req.iaChaveOpenAi,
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
    {
      const ge = geminiUserError(err, "Falha ao processar a triagem. Tente novamente em instantes.");
      res.status(ge.status).json({ error: ge.error });
    }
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
      chaveOpenAi: req.iaChaveOpenAi,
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
    {
      const ge = geminiUserError(err, "Falha ao analisar a reunião. Tente novamente em instantes.");
      res.status(ge.status).json({ error: ge.error });
    }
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
      chaveOpenAi: req.iaChaveOpenAi,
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
    {
      const ge = geminiUserError(err, "Falha ao redigir o texto. Tente novamente em instantes.");
      res.status(ge.status).json({ error: ge.error });
    }
  }
});

// ── Helpers de dados do CRM para o consultor ────────────────────────
interface LeadLite {
  id: number;
  nome: string;
  empresa: string;
  segmento: string | null;
  estagio: string;
  valor: number;
  score: number;
  telefone: string | null;
  temTelefone: boolean;
}

// O vendedor só manda a IA ler (e só dispara para) os negócios DELE; a gestão,
// os da empresa inteira — o mesmo alcance do Kanban (lib/alcance.ts).
async function fetchLeadsLite(req: Request): Promise<LeadLite[]> {
  if (!isDatabaseConfigured) return [];
  const rows = await db
    .select()
    .from(leadsTable)
    .where(and(eq(leadsTable.ownerId, ownerId(req)), condDoAlcance(alcance(req), leadsTable.sellerId)));
  return rows.map((l) => ({
    id: l.id,
    nome: l.nome,
    empresa: l.empresa,
    segmento: l.segmento,
    estagio: l.estagio,
    valor: parseFloat(l.valor),
    score: l.score,
    telefone: l.telefone,
    temTelefone: Boolean(l.telefone && l.telefone.replace(/\D/g, "").length >= 10),
  }));
}

function crmStats(leads: LeadLite[]): string {
  const total = leads.length;
  const porEstagio = ["prospeccao", "qualificado", "negociacao", "ganho"].map((e) => {
    const d = leads.filter((l) => l.estagio === e);
    return `${e}: ${d.length}`;
  });
  const comTelefone = leads.filter((l) => l.temTelefone).length;
  const valorTotal = leads.reduce((a, l) => a + l.valor, 0);
  const ticket = total ? valorTotal / total : 0;
  const segmentos = [...new Set(leads.map((l) => l.segmento).filter(Boolean))];
  return [
    `Total de leads: ${total} (${comTelefone} com telefone válido).`,
    `Por estágio → ${porEstagio.join(" | ")}.`,
    `Valor total em pipeline: R$ ${valorTotal.toLocaleString("pt-BR")}. Ticket médio: R$ ${ticket.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}.`,
    segmentos.length ? `Segmentos presentes: ${segmentos.join(", ")}.` : "Sem segmentos cadastrados.",
  ].join("\n");
}

// ── POST /api/b2b/segmentacao — cluster inteligente da base ──────────
router.post("/b2b/segmentacao", async (req, res): Promise<void> => {
  if (!isGeminiConfigured()) {
    res.status(503).json({ error: UNAVAILABLE });
    return;
  }
  const leads = await fetchLeadsLite(req);
  if (leads.length === 0) {
    res.status(400).json({ error: "Não há leads na base para segmentar. Cadastre leads no CRM primeiro." });
    return;
  }

  try {
    const model = getModel({
      chaveOpenAi: req.iaChaveOpenAi,
      generationConfig: { responseMimeType: "application/json" },
      systemInstruction:
        "Você é um estrategista de growth B2B. Analise a base de leads e proponha segmentos acionáveis para campanhas de disparo e tráfego pago. Responda SEMPRE e APENAS com JSON válido, em português do Brasil.",
    });
    if (!model) { res.status(503).json({ error: UNAVAILABLE }); return; }

    const listagem = leads
      .map((l) => `id:${l.id}|empresa:${l.empresa}|segmento:${l.segmento ?? "-"}|estagio:${l.estagio}|valor:${l.valor}|score:${l.score}|tel:${l.temTelefone ? "sim" : "nao"}`)
      .join("\n");

    const prompt = `Analise a base de leads abaixo e agrupe-a em 3 a 5 segmentos estratégicos para campanhas. Responda APENAS com JSON válido no formato:
{
  "segmentos": [
    {
      "nome": string (nome curto do segmento),
      "criterio": string (o que define este grupo),
      "abordagem": string (mensagem/ângulo recomendado para este grupo),
      "canal_ideal": "WhatsApp" | "E-mail" | "Tráfego pago" | string,
      "lead_ids": number[] (ids EXATOS dos leads deste segmento, escolhidos da lista)
    }
  ]
}
Regras: cada lead deve aparecer em no máximo um segmento; use apenas ids existentes na lista.

Resumo da base:
${crmStats(leads)}

Leads (um por linha):
${listagem}`;

    const result = await model.generateContent(prompt);
    const dados = parseJsonResponse(result.response.text()) as { segmentos?: unknown } | null;
    const raw = Array.isArray(dados?.segmentos) ? (dados!.segmentos as unknown[]) : null;
    if (!raw) { res.status(500).json({ error: "A IA não retornou segmentos válidos." }); return; }

    const validId = new Set(leads.map((l) => l.id));
    const byId = new Map(leads.map((l) => [l.id, l]));
    const segmentos = raw.map((s) => {
      const seg = s as Record<string, unknown>;
      const ids = Array.isArray(seg.lead_ids)
        ? (seg.lead_ids as unknown[]).map((n) => Number(n)).filter((n) => validId.has(n))
        : [];
      const comTelefone = ids.filter((id) => byId.get(id)?.temTelefone).length;
      return {
        nome: str(seg.nome) ?? "Segmento",
        criterio: str(seg.criterio) ?? "",
        abordagem: str(seg.abordagem) ?? "",
        canal_ideal: str(seg.canal_ideal) ?? "WhatsApp",
        lead_ids: ids,
        total: ids.length,
        com_telefone: comTelefone,
      };
    }).filter((s) => s.total > 0);

    res.json({ segmentos });
  } catch (err) {
    req.log.error({ err }, "b2b.ai: falha na segmentação");
    { const ge = geminiUserError(err, "Falha ao segmentar a base. Tente novamente em instantes."); res.status(ge.status).json({ error: ge.error }); }
  }
});

// ── POST /api/b2b/copy-disparo — gera variações de mensagem ─────────
// O gerador precisa soar como um vendedor sênior escrevendo pessoalmente pro
// lead, não como um copywriter de e-mail marketing genérico — por isso o
// prompt é bem mais prescritivo que os outros endpoints (técnicas concretas,
// proibições explícitas de frases-clichê e de inventar fatos) em vez de só
// pedir "mensagens persuasivas" e confiar no bom senso do modelo.
router.post("/b2b/copy-disparo", async (req, res): Promise<void> => {
  if (!isGeminiConfigured()) { res.status(503).json({ error: UNAVAILABLE }); return; }

  const objetivo = str(req.body?.objetivo);
  const publico = str(req.body?.publico);
  const produto = str(req.body?.produto);
  const abordagem = str(req.body?.abordagem);
  const canal = str(req.body?.canal)?.toLowerCase() === "email" ? "e-mail" : "WhatsApp";
  if (!objetivo?.trim() && !publico?.trim()) {
    res.status(400).json({ error: "Envie ao menos 'objetivo' ou 'publico'." });
    return;
  }

  try {
    const model = getModel({
      chaveOpenAi: req.iaChaveOpenAi,
      generationConfig: { responseMimeType: "application/json" },
      systemInstruction: `Você é um vendedor B2B sênior — um dos que mais fecham negócio na empresa — escrevendo pessoalmente pro lead, não um redator de marketing genérico. Você sabe exatamente o que faz alguém responder uma mensagem de prospecção/reativação no ${canal === "e-mail" ? "e-mail" : "WhatsApp"} em vez de ignorar:
- Abertura que soa como conversa entre humanos, nunca como disparo em massa ou comunicado de empresa.
- Uma ideia por mensagem, direto ao ponto — sem enrolação, sem "esperamos que esteja bem".
- Um gatilho real por mensagem (curiosidade genuína, reciprocidade/valor entregue antes de pedir algo, urgência que faz sentido pro contexto, prova social) — nunca vários ao mesmo tempo, e NUNCA um gatilho fabricado.
- Termina com UMA pergunta de baixíssimo atrito, fácil de responder em poucas palavras — nunca "clique aqui", "me chame quando puder" ou um link solto.
- Proibido usar clichês de e-mail marketing datado: "Prezado(a)", "Gostaríamos de informar", "Não perca essa oportunidade", "Estamos entrando em contato para...", "Espero que esteja tudo bem", emojis em excesso.
- Regra inegociável: NUNCA invente números, cases, nomes de clientes, depoimentos, prêmios ou qualquer fato que não tenha sido informado no contexto abaixo. Sem prova social real, venda pela relevância e clareza da oferta, não por blefe.
Responda SEMPRE e APENAS com JSON válido, em português do Brasil.`,
    });
    if (!model) { res.status(503).json({ error: UNAVAILABLE }); return; }

    const prompt = `Escreva 3 variações de mensagem para uma campanha de ${objetivo?.trim() ? "" : "prospecção/reativação "}disparo por ${canal}. Cada variação tem que usar uma tática de venda DIFERENTE das outras (ex.: uma abre com pergunta consultiva sobre a dor do lead, outra entrega valor/insight antes de pedir qualquer coisa, outra cria urgência genuína ligada ao objetivo) — não repita a mesma estrutura três vezes com sinônimos.

Responda APENAS com JSON:
{ "variacoes": [ { "titulo": string (nome curto da tática usada, ex: "Pergunta consultiva"), "mensagem": string } ] }

Regras:
- Use os placeholders {nome} e {empresa} pra personalizar — nunca escreva um nome de pessoa genérico como "João" no lugar deles.
- Mensagens curtas (2 a 4 linhas), como um vendedor de verdade digitaria no ${canal === "e-mail" ? "e-mail" : "WhatsApp"} — nunca como um comunicado.
- Termine cada uma com a pergunta de baixo atrito descrita nas instruções.

Objetivo da campanha: ${objetivo?.trim() || "não informado"}
Público/segmento: ${publico?.trim() || "geral"}${abordagem?.trim() ? `\nÂngulo de abordagem recomendado pra esse público (use como direção, não copie literalmente): ${abordagem.trim()}` : ""}${produto?.trim() ? `\nO que a empresa vende / diferencial a explorar: ${produto.trim()}` : ""}
Canal: ${canal}`;

    const result = await model.generateContent(prompt);
    const dados = parseJsonResponse(result.response.text()) as { variacoes?: unknown } | null;
    const arr = Array.isArray(dados?.variacoes) ? (dados!.variacoes as unknown[]) : null;
    if (!arr) { res.status(500).json({ error: "A IA não retornou variações válidas." }); return; }
    const variacoes = arr.map((v) => {
      const o = v as Record<string, unknown>;
      return { titulo: str(o.titulo) ?? "Variação", mensagem: str(o.mensagem) ?? "" };
    }).filter((v) => v.mensagem.trim());
    res.json({ variacoes });
  } catch (err) {
    req.log.error({ err }, "b2b.ai: falha ao gerar copy");
    { const ge = geminiUserError(err, "Falha ao gerar as mensagens. Tente novamente em instantes."); res.status(ge.status).json({ error: ge.error }); }
  }
});

// ── POST /api/b2b/trafego-pago — plano de mídia paga ────────────────
router.post("/b2b/trafego-pago", async (req, res): Promise<void> => {
  if (!isGeminiConfigured()) { res.status(503).json({ error: UNAVAILABLE }); return; }

  const objetivo = str(req.body?.objetivo);
  const verba = str(req.body?.verba);
  const canalPref = str(req.body?.canal);

  try {
    const leads = await fetchLeadsLite(req);
    const model = getModel({
      chaveOpenAi: req.iaChaveOpenAi,
      generationConfig: { responseMimeType: "application/json" },
      systemInstruction:
        "Você é um gestor de tráfego pago sênior (Meta Ads e Google Ads) focado em B2B. Use os dados do CRM para embasar recomendações de segmentação, verba e criativos. Responda SEMPRE e APENAS com JSON válido, em português do Brasil.",
    });
    if (!model) { res.status(503).json({ error: UNAVAILABLE }); return; }

    const prompt = `Monte um plano de tráfego pago B2B com base nos dados do CRM. Responda APENAS com JSON:
{
  "resumo": string,
  "verba_sugerida": string,
  "canais": [ { "nome": "Meta Ads" | "Google Ads" | "LinkedIn Ads" | string, "percentual": number, "objetivo": string } ],
  "publicos": [ { "nome": string, "descricao": string, "canal": string } ],
  "criativos": [ string ],
  "kpis": [ string ],
  "proximos_passos": [ string ]
}

Objetivo: ${objetivo?.trim() || "gerar leads B2B qualificados"}
Verba mensal disponível: ${verba?.trim() || "não informada"}
Canal preferido: ${canalPref?.trim() || "sem preferência"}

Dados do CRM:
${crmStats(leads)}`;

    const result = await model.generateContent(prompt);
    const dados = parseJsonResponse(result.response.text());
    if (!dados || typeof dados !== "object") {
      res.status(500).json({ error: "A IA não retornou um plano válido." });
      return;
    }
    res.json(dados);
  } catch (err) {
    req.log.error({ err }, "b2b.ai: falha no plano de tráfego pago");
    { const ge = geminiUserError(err, "Falha ao gerar o plano. Tente novamente em instantes."); res.status(ge.status).json({ error: ge.error }); }
  }
});

// ── POST /api/b2b/disparo — disparo real em massa via WhatsApp ──────
router.post("/b2b/disparo", async (req, res): Promise<void> => {
  const leadIds = Array.isArray(req.body?.lead_ids)
    ? (req.body.lead_ids as unknown[]).map((n) => Number(n)).filter((n) => Number.isFinite(n))
    : [];
  const mensagem = str(req.body?.mensagem)?.trim();
  // Quem disparou é quem está logado — nunca um nome vindo no corpo do pedido.
  const operador = req.user?.name ?? "Sistema";

  if (leadIds.length === 0) { res.status(400).json({ error: "Selecione ao menos um lead para o disparo." }); return; }
  if (!mensagem) { res.status(400).json({ error: "A mensagem do disparo não pode ser vazia." }); return; }
  // Issue #6: campanha só pela API oficial da Meta, em qualquer plano (o QR não dispara em massa).
  if (!oficialAtiva(ownerId(req))) {
    res.status(409).json({ error: MENSAGENS.precisa_oficial("campanha"), oficialNecessaria: true });
    return;
  }
  if (!isWppConnected(ownerId(req))) {
    res.status(400).json({ error: "WhatsApp não conectado. Conecte a sessão em WhatsApp antes de disparar." });
    return;
  }
  if (!isDatabaseConfigured) { res.status(503).json({ error: "Banco de dados indisponível." }); return; }

  const oid = ownerId(req);
  const leads = await fetchLeadsLite(req);
  const alvo = leads.filter((l) => leadIds.includes(l.id) && l.temTelefone);
  if (alvo.length === 0) {
    res.status(400).json({ error: "Nenhum dos leads selecionados possui telefone válido." });
    return;
  }

  const resultados: { lead_id: number; nome: string; ok: boolean; erro?: string }[] = [];
  for (const lead of alvo) {
    const texto = mensagem
      .replace(/\{nome\}/g, lead.nome)
      .replace(/\{empresa\}/g, lead.empresa);
    const phone = String(lead.telefone).replace(/\D/g, "");
    try {
      await sendWppText(oid, phone, texto);
      resultados.push({ lead_id: lead.id, nome: lead.nome, ok: true });
    } catch (err) {
      resultados.push({ lead_id: lead.id, nome: lead.nome, ok: false, erro: (err as Error).message });
    }
    // Throttle para reduzir risco de bloqueio do WhatsApp.
    await new Promise((r) => setTimeout(r, 1200));
  }

  const enviados = resultados.filter((r) => r.ok).length;
  const falhas = resultados.length - enviados;
  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador,
    evento: "B2B_AI_DISPARO",
    detalhes: `Disparo em massa JOE AI: ${enviados} enviado(s), ${falhas} falha(s) de ${resultados.length} alvo(s).`,
  });

  res.json({ enviados, falhas, total: resultados.length, resultados });
});

// ── Distribuição inteligente de leads por perfil DISC ───────────────
const DISC_NAMES: Record<string, string> = {
  D: "Dominância",
  I: "Influência",
  S: "Estabilidade",
  C: "Conformidade",
};

// Extrai a letra DISC (D/I/S/C) de valores variados: "D", "Dominante (D)", etc.
function discLetter(v: string | null | undefined): "D" | "I" | "S" | "C" | null {
  if (!v) return null;
  const paren = v.toUpperCase().match(/\(([DISC])\)/);
  if (paren) return paren[1] as "D" | "I" | "S" | "C";
  const solo = v.toUpperCase().match(/\b([DISC])\b/);
  if (solo) return solo[1] as "D" | "I" | "S" | "C";
  const first = v.trim().toUpperCase()[0];
  return ["D", "I", "S", "C"].includes(first) ? (first as "D" | "I" | "S" | "C") : null;
}

const DISC_GUIA = `Compatibilidade DISC (perfil do vendedor → tipo de lead que ele melhor conduz):
- D (Dominância): decisores diretos, negócios de alto valor, ciclos rápidos, leads urgentes e competitivos.
- I (Influência): leads que valorizam relacionamento e persuasão, indicações, contatos calorosos, primeira abordagem.
- S (Estabilidade): leads que precisam de acompanhamento paciente, nutrição longa, constância e pós-venda.
- C (Conformidade): leads técnicos e analíticos, processos de compra detalhados, alto escrutínio e compliance.`;

interface DistribAtribuicao {
  seller_id: number;
  seller_nome: string;
  disc: string;
  disc_nome: string;
  lead_ids: number[];
  total: number;
  justificativa: string;
}

// POST /api/b2b/distribuicao-disc — propõe (preview) a distribuição por DISC
router.post("/b2b/distribuicao-disc", async (req, res): Promise<void> => {
  if (!isGeminiConfigured()) {
    res.status(503).json({ error: UNAVAILABLE });
    return;
  }
  if (!isDatabaseConfigured) {
    res.status(503).json({ error: "Banco de dados indisponível." });
    return;
  }

  const filtroIds = Array.isArray(req.body?.lead_ids)
    ? (req.body.lead_ids as unknown[]).map((n) => Number(n)).filter((n) => Number.isFinite(n))
    : null;
  const apenasSemDono = req.body?.apenas_sem_dono === true;
  const oid = ownerId(req);

  const leadRows = await db.select().from(leadsTable).where(eq(leadsTable.ownerId, oid));
  let leads = leadRows.map((l) => ({
    id: l.id,
    empresa: l.empresa,
    segmento: l.segmento,
    estagio: l.estagio,
    valor: parseFloat(l.valor),
    score: l.score,
    sellerId: l.sellerId,
  }));
  if (filtroIds && filtroIds.length) leads = leads.filter((l) => filtroIds.includes(l.id));
  if (apenasSemDono) leads = leads.filter((l) => !l.sellerId);
  if (leads.length === 0) {
    res.status(400).json({
      error: apenasSemDono
        ? "Não há leads sem responsável para distribuir."
        : "Não há leads na base para distribuir. Cadastre leads no CRM primeiro.",
    });
    return;
  }

  const sellerRows = await db.select().from(sellersTable).where(eq(sellersTable.ownerId, oid));
  const cargaAtual = new Map<number, number>();
  for (const l of leadRows) if (l.sellerId != null) cargaAtual.set(l.sellerId, (cargaAtual.get(l.sellerId) ?? 0) + 1);

  const vendedores = sellerRows
    .map((s) => ({ id: s.id, nome: s.name, disc: discLetter(s.discProfile), carga: cargaAtual.get(s.id) ?? 0 }))
    .filter((s) => s.disc) as { id: number; nome: string; disc: "D" | "I" | "S" | "C"; carga: number }[];

  if (vendedores.length === 0) {
    res.status(400).json({
      error: "Nenhum vendedor tem perfil DISC definido. Defina o DISC da equipe em Equipe & Comissões para usar a distribuição inteligente.",
    });
    return;
  }

  try {
    const model = getModel({
      chaveOpenAi: req.iaChaveOpenAi,
      generationConfig: { responseMimeType: "application/json" },
      systemInstruction:
        "Você é um gestor comercial especialista em perfis DISC. Distribua os leads entre os vendedores de modo que cada lead vá para o vendedor cujo perfil DISC melhor conduz aquele tipo de negociação, equilibrando a carga total entre a equipe. Responda SEMPRE e APENAS com JSON válido, em português do Brasil.",
    });
    if (!model) { res.status(503).json({ error: UNAVAILABLE }); return; }

    const listaVend = vendedores
      .map((v) => `seller_id:${v.id}|nome:${v.nome}|DISC:${v.disc} (${DISC_NAMES[v.disc]})|leads_atuais:${v.carga}`)
      .join("\n");
    const listaLeads = leads
      .map((l) => `id:${l.id}|empresa:${l.empresa}|segmento:${l.segmento ?? "-"}|estagio:${l.estagio}|valor:${l.valor}|score:${l.score}`)
      .join("\n");

    const prompt = `${DISC_GUIA}

Vendedores disponíveis (distribua os leads SOMENTE entre estes seller_id):
${listaVend}

Leads a distribuir (um por linha):
${listaLeads}

Distribua TODOS os leads listados. Escolha o vendedor cujo perfil DISC melhor combina com cada lead e equilibre a quantidade por vendedor considerando os leads_atuais (evite sobrecarregar quem já tem muitos). Responda APENAS com JSON válido no formato:
{
  "atribuicoes": [
    { "seller_id": number, "lead_ids": number[], "justificativa": string (por que este perfil DISC combina com estes leads) }
  ],
  "resumo": string (visão geral curta da estratégia de distribuição)
}
Regras: cada lead deve aparecer em no máximo uma atribuição; use apenas seller_id e id de leads existentes nas listas acima.`;

    const result = await model.generateContent(prompt);
    const dados = parseJsonResponse(result.response.text()) as { atribuicoes?: unknown; resumo?: unknown } | null;
    const raw = Array.isArray(dados?.atribuicoes) ? (dados!.atribuicoes as unknown[]) : null;
    if (!raw) { res.status(500).json({ error: "A IA não retornou uma distribuição válida." }); return; }

    const vendById = new Map(vendedores.map((v) => [v.id, v]));
    const validLead = new Set(leads.map((l) => l.id));
    const usados = new Set<number>();
    const atribuicoes: DistribAtribuicao[] = [];
    for (const a of raw) {
      const item = a as Record<string, unknown>;
      const sid = Number(item.seller_id);
      const vend = vendById.get(sid);
      if (!vend) continue;
      const ids = [...new Set((Array.isArray(item.lead_ids) ? (item.lead_ids as unknown[]) : []).map((n) => Number(n)))]
        .filter((n) => validLead.has(n) && !usados.has(n));
      ids.forEach((id) => usados.add(id));
      if (ids.length === 0) continue;
      atribuicoes.push({
        seller_id: sid,
        seller_nome: vend.nome,
        disc: vend.disc,
        disc_nome: DISC_NAMES[vend.disc],
        lead_ids: ids,
        total: ids.length,
        justificativa: str(item.justificativa) ?? "",
      });
    }

    const semAtribuir = leads.filter((l) => !usados.has(l.id)).length;
    res.json({
      atribuicoes,
      resumo: str(dados?.resumo) ?? "",
      total_leads: leads.length,
      sem_atribuir: semAtribuir,
    });
  } catch (err) {
    req.log.error({ err }, "b2b.ai: falha na distribuição por DISC");
    { const ge = geminiUserError(err, "Falha ao distribuir os leads. Tente novamente em instantes."); res.status(ge.status).json({ error: ge.error }); }
  }
});

// POST /api/b2b/distribuicao-disc/aplicar — aplica a distribuição (atribui seller_id)
router.post("/b2b/distribuicao-disc/aplicar", async (req, res): Promise<void> => {
  if (!isDatabaseConfigured) { res.status(503).json({ error: "Banco de dados indisponível." }); return; }
  const atribuicoes = Array.isArray(req.body?.atribuicoes) ? (req.body.atribuicoes as unknown[]) : [];
  if (atribuicoes.length === 0) { res.status(400).json({ error: "Nenhuma atribuição para aplicar." }); return; }
  const operador = req.user?.name ?? "Sistema";
  const oid = ownerId(req);

  const sellerRows = await db.select({ id: sellersTable.id }).from(sellersTable).where(eq(sellersTable.ownerId, oid));
  const sellerIds = new Set(sellerRows.map((s) => s.id));
  const leadRows = await db.select({ id: leadsTable.id }).from(leadsTable).where(eq(leadsTable.ownerId, oid));
  const leadIdSet = new Set(leadRows.map((l) => l.id));

  let atualizados = 0;
  const usados = new Set<number>();
  for (const a of atribuicoes) {
    const item = a as Record<string, unknown>;
    const sid = Number(item.seller_id);
    if (!sellerIds.has(sid)) continue;
    const ids = [...new Set((Array.isArray(item.lead_ids) ? (item.lead_ids as unknown[]) : []).map((n) => Number(n)))]
      .filter((n) => leadIdSet.has(n) && !usados.has(n));
    ids.forEach((id) => usados.add(id));
    if (ids.length === 0) continue;
    await db.update(leadsTable).set({ sellerId: sid }).where(and(inArray(leadsTable.id, ids), eq(leadsTable.ownerId, oid)));
    atualizados += ids.length;
  }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador,
    evento: "B2B_AI_DISTRIBUICAO_DISC",
    detalhes: `Distribuição inteligente por DISC aplicada: ${atualizados} lead(s) atribuído(s) à equipe.`,
  });

  res.json({ atualizados });
});

export default router;
