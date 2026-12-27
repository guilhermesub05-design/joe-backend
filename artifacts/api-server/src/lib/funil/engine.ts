// Motor do Funil de Vendas — recebe a mensagem do lead (texto, venha ela de
// texto ou transcrita de voz) e decide: como classificar o interesse, quanto o
// score de aquecimento sobe, se o Smart Handoff dispara agora, o que o JOE
// responde, e (na camada de tempo real) o dossiê pro vendedor, o sussurro do
// copiloto e a memória temporal ("volto às 14h"). routes/funil.ts chama isto;
// ele não sabe nada de HTTP.
import { eq, and, lte, isNotNull } from "drizzle-orm";
import {
  db,
  funilLeadsTable,
  funilMensagensTable,
  leadsTable,
  sellersTable,
  notificationsTable,
  leadHistoryTable,
  type FunilLead,
} from "@workspace/db";
import { getModel } from "../gemini";
import { ehSemSaldo } from "../ia-carteira";
import { bater, falhou } from "../batimentos";
import { estaPausado } from "../pausas";
import { soNoDono } from "../processos";

// A IA do Funil pausada pelo Command Center (lib/pausas.ts): sem modelo, cada
// passo cai no caminho sem IA que já existia — a classificação por palavra-
// chave, a mensagem de contingência, nada de dossiê nem de sussurro.
async function modeloDoFunil(params: Parameters<typeof getModel>[0]): Promise<ReturnType<typeof getModel>> {
  if (await estaPausado("funil_ia")) return null;
  return getModel(params);
}
import { type FunilStage, nextStage, isHandedOff, SCORE_DELTA, URGENCIA_BONUS } from "./state-machine";
import {
  buildContext,
  primeiraAbordagem,
  mensagemHandoff,
  respostaDeContingencia,
  respostaFallbackAudio,
  respostaAdiada,
  type ScriptContext,
} from "./scripts";
import { emitFunilEvent, emitToFunil } from "./realtime";

interface Classificacao {
  /** Issue #7: a IA não respondeu porque as conversas do mês acabaram. */
  semIa?: boolean;
  interesse: "baixo" | "medio" | "alto";
  urgencia: boolean;
  resumo: string;
  // ISO 8601 se o lead deu um horário claro pra voltar a falar ("volto às 14h",
  // "me chama amanhã de manhã"); null quando não há nenhuma pista temporal.
  retomarEm: string | null;
}

type Canal = "texto" | "voz";
type Remetente = "lead" | "bot" | "vendedor" | "sistema";

// ── Persistência da transcrição + push em tempo real ─────────────────────────
// Exportada: routes/funil.ts reusa pra gravar mensagens que não passam pelo
// motor de classificação — a mensagem manual do vendedor no Modo Sombra
// (texto ou áudio, com o microfone) é um caso desses.
export async function registrarMensagem(
  ownerId: number,
  funilLeadId: number,
  remetente: Remetente,
  canal: Canal,
  texto: string,
  audioUrl?: string | null,
): Promise<void> {
  await db.insert(funilMensagensTable).values({ ownerId, funilLeadId, remetente, canal, texto, audioUrl: audioUrl ?? null });
  await db.update(funilLeadsTable).set({ lastMessageAt: new Date() }).where(eq(funilLeadsTable.id, funilLeadId));
  emitFunilEvent(ownerId, funilLeadId, "funil:mensagem", {
    funil_lead_id: funilLeadId,
    remetente,
    canal,
    texto,
    audio_url: audioUrl ?? null,
    criado_em: new Date().toISOString(),
  });
}

// Heurística por palavra-chave — só entra em cena se a IA (Gemini + Groq +
// OpenRouter) falhar por completo. Propositalmente conservadora: o objetivo
// aqui não é precisão, é nunca deixar o lead sem uma resposta.
function classificarPorPalavraChave(texto: string): Classificacao {
  const t = texto.toLowerCase();
  const altaIntencao = /\bpre[çc]o|or[çc]amento|proposta|quando (podemos|pode|conseguimos)|fechar|contratar|quanto custa\b/.test(t);
  const semInteresse = /\b(n[aã]o (tenho|quero|preciso)|sem interesse|agora n[aã]o|talvez depois)\b/.test(t);
  if (altaIntencao) return { interesse: "alto", urgencia: true, resumo: "Lead demonstrou intenção de compra explícita (preço/orçamento/fechamento).", retomarEm: null };
  if (semInteresse) return { interesse: "baixo", urgencia: false, resumo: "Lead sinalizou pouco interesse no momento.", retomarEm: null };
  return { interesse: "medio", urgencia: false, resumo: texto.slice(0, 160), retomarEm: null };
}

async function classificar(texto: string): Promise<Classificacao> {
  const agora = new Date().toISOString();
  const model = await modeloDoFunil({
    systemInstruction:
      `Você é um classificador de intenção de compra para um time comercial B2B. Agora é ${agora} (UTC). Leia a mensagem do lead e responda SOMENTE em JSON válido, sem comentários nem markdown, no formato exato: {"interesse":"baixo|medio|alto","urgencia":true|false,"resumo":"uma frase curta, para o vendedor humano entender o contexto rapidamente","retomar_em":"ISO 8601 ou null"}. "urgencia" é true quando o lead pede preço, orçamento, prazo apertado, ou pergunta direto sobre fechar negócio. "retomar_em" só é preenchido quando o lead disser explicitamente um horário/dia pra continuar a conversa (ex.: "volto às 14h", "me chama amanhã de manhã") — nesse caso calcule o horário absoluto a partir de agora; em qualquer outro caso é null.`,
    generationConfig: { responseMimeType: "application/json", temperature: 0.2, maxOutputTokens: 220 },
  });
  if (!model) return classificarPorPalavraChave(texto);
  try {
    const result = await model.generateContent(texto);
    const raw = result.response.text();
    const parsed = JSON.parse(raw) as Partial<{ interesse: string; urgencia: boolean; resumo: string; retomar_em: string | null }>;
    if (parsed.interesse === "baixo" || parsed.interesse === "medio" || parsed.interesse === "alto") {
      const retomarEm = typeof parsed.retomar_em === "string" && !Number.isNaN(Date.parse(parsed.retomar_em)) ? parsed.retomar_em : null;
      return { interesse: parsed.interesse, urgencia: Boolean(parsed.urgencia), resumo: parsed.resumo || texto.slice(0, 160), retomarEm };
    }
    return classificarPorPalavraChave(texto);
  } catch (err) {
    // Issue #7: as conversas de IA da empresa acabaram — o atendimento não para: a conversa passa para um humano.
    if (ehSemSaldo(err)) return { ...classificarPorPalavraChave(texto), semIa: true };
    console.error("[funil] classificação por IA falhou, usando heurística:", err instanceof Error ? err.message : err);
    return classificarPorPalavraChave(texto);
  }
}

// Gera a réplica humanizada nos estágios de aquecimento (ToFu/MoFu, antes do
// handoff). Fora desses estágios quem responde é sempre um script fixo — ver
// scripts.ts — porque são pontos onde consistência importa mais que fluidez.
async function gerarRespostaConsultiva(ctx: ScriptContext, texto: string, contextoAcumulado: string | null): Promise<string> {
  const model = await modeloDoFunil({
    systemInstruction:
      "Você é o JOE, assistente comercial humanizado. Tom consultivo, empático, natural — nunca robótico ou genérico. Uma pergunta por vez, respostas de no máximo 3 frases curtas, sem jargão de vendas.",
    generationConfig: { temperature: 0.7, maxOutputTokens: 220 },
  });
  if (!model) return respostaDeContingencia(ctx);
  try {
    const prompt = `Empresa do lead: ${ctx.empresaVendedora}. Segmento: ${ctx.segmento ?? "não informado"}.
Resumo da conversa até agora: ${contextoAcumulado ?? "primeira interação"}.
Mensagem mais recente do lead: "${texto}"
Responda de forma natural e consultiva, aprofundando a dor dele e levando a conversa adiante.`;
    const result = await model.generateContent(prompt);
    const out = result.response.text().trim();
    return out || respostaDeContingencia(ctx);
  } catch (err) {
    console.error("[funil] geração de resposta falhou, usando contingência:", err instanceof Error ? err.message : err);
    return respostaDeContingencia(ctx);
  }
}

// 2-3 atalhos coerentes com o momento da conversa. Regra fixa (não IA): é
// barato, previsível, e não faz sentido gastar uma chamada de modelo só pra
// escolher entre um punhado de frases fixas.
function gerarQuickReplies(estagio: FunilStage, classificacao: Classificacao): string[] {
  if (estagio === "mofu_handoff" || isHandedOff(estagio)) return [];
  if (classificacao.interesse === "alto") return ["Quero saber o preço", "Dá pra marcar uma call?"];
  if (classificacao.interesse === "baixo") return ["Prefiro não continuar agora", "Me manda informação por escrito"];
  return ["Quero saber mais", "Prefiro falar com alguém", "Ainda não é prioridade"];
}

const DOSSIE_PROMPT = `Você lê o histórico completo de uma conversa comercial B2B e devolve SOMENTE JSON válido, sem markdown, no formato exato:
{"resumo":"2-3 frases do estado atual da negociação","dores":["dor 1","dor 2"],"orcamento_mencionado":"string ou null","decisor":"string ou null","objecoes":["objeção 1"],"nivel_urgencia":"baixo|medio|alto","proxima_acao_sugerida":"uma frase, acionável"}
Nunca invente informação que não está na conversa — campo vazio é melhor que campo inventado.`;

// Disparado 1x, no exato instante em que o stage vira mofu_handoff — antes da
// notificação sair. Lê a transcrição inteira; sem ela (funil recém-criado sem
// nenhuma troca ainda) devolve null e a notificação segue sem dossiê.
async function gerarDossie(funilLeadId: number): Promise<Record<string, unknown> | null> {
  const mensagens = await db.select().from(funilMensagensTable).where(eq(funilMensagensTable.funilLeadId, funilLeadId)).orderBy(funilMensagensTable.criadoEm);
  if (mensagens.length === 0) return null;
  const transcript = mensagens
    .map((m) => `${m.remetente === "lead" ? "LEAD" : m.remetente === "bot" ? "JOE" : "VENDEDOR"}: ${m.texto}`)
    .join("\n");
  const model = await modeloDoFunil({
    systemInstruction: DOSSIE_PROMPT,
    generationConfig: { responseMimeType: "application/json", temperature: 0.2, maxOutputTokens: 500 },
  });
  if (!model) return null;
  try {
    const result = await model.generateContent(transcript);
    return JSON.parse(result.response.text()) as Record<string, unknown>;
  } catch (err) {
    console.error("[funil] falha ao gerar dossiê:", err instanceof Error ? err.message : err);
    return null;
  }
}

// Sugestão privada pro vendedor — nunca é enviada ao lead. Roda a cada
// mensagem nova do lead enquanto stage='mofu_handoff' e copiloto_ativo=true.
async function gerarSussurro(ctx: ScriptContext, contextoAcumulado: string | null, ultimaMsg: string): Promise<string | null> {
  const model = await modeloDoFunil({
    systemInstruction:
      "Você é um copiloto de vendas B2B, falando diretamente com o VENDEDOR HUMANO (nunca com o lead). Leia a última mensagem do lead e sugira, em 1-2 frases, a estratégia pra responder — quebrar a objeção, avançar o fechamento. Dê a estratégia, não um texto pronto pra copiar sem pensar.",
    generationConfig: { temperature: 0.5, maxOutputTokens: 150 },
  });
  if (!model) return null;
  try {
    const prompt = `Segmento do lead: ${ctx.segmento ?? "não informado"}.\nResumo até agora: ${contextoAcumulado ?? "sem resumo"}.\nÚltima mensagem do lead: "${ultimaMsg}"`;
    const result = await model.generateContent(prompt);
    return result.response.text().trim() || null;
  } catch (err) {
    console.error("[funil] falha ao gerar sussurro do copiloto:", err instanceof Error ? err.message : err);
    return null;
  }
}

// Escolhe o vendedor pro handoff: prioriza quem já está vinculado ao lead no
// board; sem isso, pega o primeiro vendedor do portal. Round-robin/least-busy
// fica como melhoria futura — hoje o importante é NUNCA deixar sem responsável.
async function escolherVendedor(oid: number, sellerIdDoLead: number | null): Promise<{ id: number; nome: string } | null> {
  if (sellerIdDoLead) {
    const [s] = await db.select().from(sellersTable).where(and(eq(sellersTable.id, sellerIdDoLead), eq(sellersTable.ownerId, oid)));
    if (s) return { id: s.id, nome: s.name };
  }
  const [s] = await db.select().from(sellersTable).where(eq(sellersTable.ownerId, oid)).orderBy(sellersTable.id).limit(1);
  return s ? { id: s.id, nome: s.name } : null;
}

export interface ProcessarResultado {
  funilLead: FunilLead;
  textoResposta: string | null; // null = bot está em silêncio (handoff já assumido pelo humano)
  handoffDisparadoAgora: boolean;
  quickReplies: string[];
}

export interface ProcessarOpcoes {
  // true quando a transcrição de voz veio com baixa confiança / vazia — o motor
  // pede pra repetir ou digitar em vez de classificar um texto ininteligível.
  baixaConfianca?: boolean;
}

// Ponto de entrada único do motor: recebe o estado atual do lead no funil +
// a mensagem que ele acabou de mandar, e devolve o novo estado + o que responder.
export async function processarMensagem(oid: number, funilLead: FunilLead, texto: string, opts: ProcessarOpcoes = {}): Promise<ProcessarResultado> {
  const canal = funilLead.channel as Canal;

  if (funilLead.automacaoPausada || isHandedOff(funilLead.stage as FunilStage)) {
    // Automação pausada — seja porque o humano já assumiu/está a caminho
    // (stage), seja porque o vendedor desligou manualmente pra esta conversa
    // (automacaoPausada, botão do Modo Sombra). O bot não fala, mas a mensagem
    // do lead ainda é registrada (o vendedor precisa vê-la).
    await registrarMensagem(oid, funilLead.id, "lead", canal, texto);
    return { funilLead, textoResposta: null, handoffDisparadoAgora: false, quickReplies: [] };
  }

  const [lead] = await db.select().from(leadsTable).where(and(eq(leadsTable.id, funilLead.leadId), eq(leadsTable.ownerId, oid)));
  const ctx = buildContext(lead?.nome ?? "tudo bem", "nossa equipe", null, lead?.segmento ?? null);

  await registrarMensagem(oid, funilLead.id, "lead", canal, texto);

  // ── Fallback de áudio: transcrição ruim nunca vira uma resposta "no escuro" ──
  if (opts.baixaConfianca) {
    const textoResposta = respostaFallbackAudio(ctx);
    await registrarMensagem(oid, funilLead.id, "bot", canal, textoResposta);
    await db.update(funilLeadsTable).set({ lastMessageAt: new Date() }).where(eq(funilLeadsTable.id, funilLead.id));
    return { funilLead, textoResposta, handoffDisparadoAgora: false, quickReplies: [] };
  }

  const classificacao = await classificar(texto);

  // ── Memória temporal: "volto às 14h" pausa o funil, não conta como sumiço ──
  if (classificacao.retomarEm) {
    const pausedUntil = new Date(classificacao.retomarEm);
    const textoResposta = respostaAdiada(ctx);
    const [atualizado] = await db
      .update(funilLeadsTable)
      .set({ pausedUntil, pauseMotivo: classificacao.resumo, lastMessageAt: new Date() })
      .where(eq(funilLeadsTable.id, funilLead.id))
      .returning();
    await registrarMensagem(oid, funilLead.id, "bot", canal, textoResposta);
    await db.insert(leadHistoryTable).values({
      ownerId: oid,
      leadId: funilLead.leadId,
      tipo: "funil",
      titulo: "Funil pausado (memória temporal)",
      descricao: `Retoma em ${pausedUntil.toLocaleString("pt-BR")} — ${classificacao.resumo}`,
      operador: "JOE (automação)",
    });
    return { funilLead: atualizado, textoResposta, handoffDisparadoAgora: false, quickReplies: [] };
  }

  const delta = SCORE_DELTA[classificacao.interesse] + (classificacao.urgencia ? URGENCIA_BONUS : 0);
  const novoScore = Math.min(100, funilLead.warmthScore + delta);
  const estagioAnterior = funilLead.stage as FunilStage;
  // Issue #7: sem IA (as conversas do mês acabaram), o lead vai para um vendedor em vez de ficar sem resposta.
  const novoEstagio: FunilStage = classificacao.semIa && !isHandedOff(estagioAnterior) ? "mofu_handoff" : nextStage(estagioAnterior, novoScore, classificacao.urgencia);
  const handoffDisparadoAgora = novoEstagio === "mofu_handoff" && estagioAnterior !== "mofu_handoff";

  let textoResposta: string;
  let vendedor: { id: number; nome: string } | null = null;
  let dossie: Record<string, unknown> | null = null;

  if (handoffDisparadoAgora) {
    vendedor = await escolherVendedor(oid, lead?.sellerId ?? null);
    textoResposta = mensagemHandoff(ctx, vendedor?.nome ?? "nosso time");
    dossie = await gerarDossie(funilLead.id);
  } else {
    textoResposta = await gerarRespostaConsultiva(ctx, texto, classificacao.resumo);
  }

  const [atualizado] = await db
    .update(funilLeadsTable)
    .set({
      stage: novoEstagio,
      warmthScore: novoScore,
      contextSummary: classificacao.resumo,
      lastMessageAt: new Date(),
      ...(handoffDisparadoAgora ? { assignedSellerId: vendedor?.id ?? null, handoffAt: new Date(), dossie } : {}),
    })
    .where(eq(funilLeadsTable.id, funilLead.id))
    .returning();

  await registrarMensagem(oid, funilLead.id, "bot", canal, textoResposta);

  await db.insert(leadHistoryTable).values({
    ownerId: oid,
    leadId: funilLead.leadId,
    tipo: "funil",
    titulo: handoffDisparadoAgora ? "Smart Handoff disparado" : `Funil: ${estagioAnterior} → ${novoEstagio}`,
    descricao: classificacao.resumo,
    operador: "JOE (automação)",
  });

  if (handoffDisparadoAgora) {
    await db.insert(notificationsTable).values({
      ownerId: oid,
      sellerId: vendedor?.id ?? null,
      tipo: "funil_handoff",
      titulo: `Lead quente: ${lead?.empresa ?? "novo lead"}`,
      mensagem: `${classificacao.resumo} (score ${novoScore}/100). Assuma a conversa antes que esfrie.`,
    });
    emitFunilEvent(oid, funilLead.id, "funil:handoff", {
      funil_lead_id: funilLead.id,
      lead_id: funilLead.leadId,
      empresa: lead?.empresa ?? null,
      nome: lead?.nome ?? null,
      telefone: lead?.telefone ?? null,
      warmth_score: novoScore,
      dossie,
      assigned_seller_id: vendedor?.id ?? null,
    });
  }

  return { funilLead: atualizado, textoResposta, handoffDisparadoAgora, quickReplies: gerarQuickReplies(novoEstagio, classificacao) };
}

// Sussurro do copiloto pós-handoff: chamado separadamente pela rota, DEPOIS de
// registrar a mensagem do lead num turno onde o bot já está em silêncio —
// mantém o motor de classificação fora do caminho crítico da resposta ao lead.
export async function gerarSussurroSeElegivel(oid: number, funilLead: FunilLead, texto: string): Promise<void> {
  if (!isHandedOff(funilLead.stage as FunilStage) || !funilLead.copilotoAtivo) return;
  const [lead] = await db.select().from(leadsTable).where(and(eq(leadsTable.id, funilLead.leadId), eq(leadsTable.ownerId, oid)));
  const ctx = buildContext(lead?.nome ?? "tudo bem", "nossa equipe", null, lead?.segmento ?? null);
  const sugestao = await gerarSussurro(ctx, funilLead.contextSummary, texto);
  if (!sugestao) return;
  emitToFunil(funilLead.id, "funil:sussurro", { funil_lead_id: funilLead.id, sugestao, gerado_em: new Date().toISOString() });
}

// Cria (ou reaproveita) o registro de funil pra um lead e devolve a primeira
// mensagem — chamado uma única vez, quando o lead entra na Prospecção.
export async function iniciarFunil(
  oid: number,
  leadId: number,
  channel: Canal,
  empresaVendedora: string,
  origemLead?: string | null,
): Promise<{ funilLead: FunilLead; mensagemInicial: string }> {
  const [existente] = await db.select().from(funilLeadsTable).where(and(eq(funilLeadsTable.leadId, leadId), eq(funilLeadsTable.ownerId, oid)));
  if (existente) {
    const [lead] = await db.select().from(leadsTable).where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, oid)));
    const ctx = buildContext(lead?.nome ?? "tudo bem", empresaVendedora, origemLead, lead?.segmento ?? null);
    return { funilLead: existente, mensagemInicial: primeiraAbordagem(ctx) };
  }

  // O negócio tem de ser DESTA empresa: um funil apontando para o lead de outro
  // cliente mostraria nome e telefone dele na lista (auditoria de outubro/2026).
  const [lead] = await db.select().from(leadsTable).where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, oid)));
  if (!lead) throw new Error("Lead não encontrado nesta empresa.");
  const [funilLead] = await db
    .insert(funilLeadsTable)
    .values({ ownerId: oid, leadId, channel, stage: "tofu_novo", warmthScore: 0, lastMessageAt: new Date(), origem: origemLead || null })
    .returning();

  const ctx = buildContext(lead?.nome ?? "tudo bem", empresaVendedora, origemLead, lead?.segmento ?? null);
  const mensagemInicial = primeiraAbordagem(ctx);
  await registrarMensagem(oid, funilLead.id, "bot", channel, mensagemInicial);

  await db.insert(leadHistoryTable).values({
    ownerId: oid,
    leadId,
    tipo: "funil",
    titulo: "Lead entrou no Funil de Vendas",
    descricao: mensagemInicial,
    operador: "JOE (automação)",
  });

  return { funilLead, mensagemInicial };
}

// ── Memória temporal: varredura periódica que retoma leads pausados ──────────
// Sem infraestrutura de fila — um setInterval de baixa frequência é suficiente
// pra escala de um único processo Node; migra pra um job scheduler de verdade
// só se o volume justificar.
const SCHEDULER_INTERVAL_MS = 60_000;

export function startFunilScheduler(): ReturnType<typeof setInterval> {
  return setInterval(() => {
    void varrerLeadsPausados();
  }, SCHEDULER_INTERVAL_MS);
}

async function varrerLeadsPausados(): Promise<void> {
  // Só o processo dono (lib/processos.ts): com dois varrendo, o mesmo lead era
  // retomado duas vezes — e recebia a mensagem em dobro.
  if (!soNoDono("funil")) return;
  try {
    const pendentes = await db
      .select()
      .from(funilLeadsTable)
      .where(and(isNotNull(funilLeadsTable.pausedUntil), lte(funilLeadsTable.pausedUntil, new Date())));
    for (const funilLead of pendentes) {
      await retomarDePausa(funilLead);
    }
    bater("funil");
  } catch (err) {
    falhou("funil", err);
    console.error("[funil] falha na varredura de retomada agendada:", err instanceof Error ? err.message : err);
  }
}

async function retomarDePausa(funilLead: FunilLead): Promise<void> {
  const oid = funilLead.ownerId ?? 0;
  const [lead] = await db.select().from(leadsTable).where(and(eq(leadsTable.id, funilLead.leadId), eq(leadsTable.ownerId, oid)));
  const ctx = buildContext(lead?.nome ?? "tudo bem", "nossa equipe", null, lead?.segmento ?? null);
  const textoResposta = respostaDeContingencia(ctx); // reengaja de forma neutra — não repete a pergunta original
  await db.update(funilLeadsTable).set({ pausedUntil: null, pauseMotivo: null, lastMessageAt: new Date() }).where(eq(funilLeadsTable.id, funilLead.id));
  await registrarMensagem(oid, funilLead.id, "bot", funilLead.channel as Canal, textoResposta);
}
