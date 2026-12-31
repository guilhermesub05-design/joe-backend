import { testarChaveDeIa } from "../lib/ia-conta";
import { Router, type IRouter } from "express";
import { db, settingsTable, auditLogsTable, companiesTable } from "@workspace/db";
import { escolhaDaEmpresa, gravarEscolha, nomeDaEscolha } from "../lib/enterprise-regras";
import type { Plano } from "../lib/plano";
import { desc, eq, and, or, isNotNull } from "drizzle-orm";
import { ownerId, isAdmin, empresasDosAdmins } from "../lib/tenant";
import { resolveUser } from "../lib/require-role";
import { ehGestao, ehDiretoria } from "../lib/permissoes";
import { isEmailConfiguredForOwner, sendEmailForOwner } from "../lib/email";
import { configureGeminiKeys } from "../lib/gemini";
import { esquecerChaveDoDono } from "../lib/ia-assinatura";
import { chaveOpenAiParecePlausivel, contaDaChave, descreverOrigemDaIA, MODELO_OPENROUTER_PADRAO } from "../lib/ia-assinatura-regras";
import { exigirElevacao } from "../lib/elevacao";
import { registrarChavesDaPlataforma } from "../lib/consumo-ia";

const router: IRouter = Router();

const DEFAULT_SETTINGS = {
  color: "#2563eb",
  photo: null as string | null,
  pbi_url: null as string | null,
  price_standard: 199,
  price_pro: 499,
  plan: "free",
  meta_mensal: 50000,
  meta_definida: false,
  mrr: 0,
  custo_marketing: 5000,
  custo_definido: false,
  meta_leads: 0,
  meta_reunioes: 0,
  churn_rate: null as number | null,
  wpp_token: null as string | null,
  wpp_phone_id: null as string | null,
  wpp_waba_id: null as string | null,
  hubspot_token: null as string | null,
  meta_ads_token: null as string | null,
  google_ads_token: null as string | null,
  email_provider: null as string | null,
  email_user: null as string | null,
  email_from: null as string | null,
  email_host: null as string | null,
  email_port: null as number | null,
  email_imap_host: null as string | null,
  email_imap_port: null as number | null,
  email_configured: false,
  gemini_configured: false,
  gemini_fallback_configured: false,
  channels_label: "Canais",
  modules: { roleta: true, powerbi: true, disparo: true, automacao: true },
};

// Máscara usada quando o cliente carrega settings — a senha real nunca sai do
// servidor, então uma senha igual à máscara significa "não mudou".
const SECRET_MASK = "••••••••";

// Verdadeiro só quando o valor é uma senha real digitada (não vazia, não máscara).
function isRealSecret(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const t = v.trim();
  return !!t && t !== SECRET_MASK;
}

// Atualiza um campo secreto (chave/token). Ausente = mantém; máscara = mantém;
// vazio/null = limpa; qualquer outro valor = grava o novo segredo.
function secretUpdate(present: boolean, val: unknown, current: string | null): string | null {
  if (!present) return current;
  if (val === null) return null;
  if (typeof val === "string") {
    const t = val.trim();
    if (t === "") return null;
    if (t === SECRET_MASK) return current;
    return t;
  }
  return current;
}

// Devolve a máscara no lugar do segredo — ou null quando não há segredo
// nenhum, para o front saber diferenciar "configurado" de "vazio".
function mascarar(v: string | null | undefined): string | null {
  return v ? SECRET_MASK : null;
}

// Normaliza o provedor de e-mail para um dos valores aceitos.
function normProvider(v: unknown): string | null {
  const p = String(v ?? "").trim().toLowerCase();
  if (p === "gmail" || p === "outlook" || p === "yahoo" || p === "smtp") return p;
  return null;
}

function mapSettings(s: typeof settingsTable.$inferSelect, plataforma = false) {
  return {
    color: s.color,
    photo: s.photo,
    pbi_url: s.pbiUrl,
    price_standard: s.priceStandard,
    price_pro: s.pricePro,
    plan: s.plan,
    meta_mensal: s.metaMensal,
    meta_definida: s.metaDefinida,
    mrr: parseFloat(s.mrr),
    custo_marketing: parseFloat(s.custoMarketing),
    custo_definido: s.custoDefinido,
    meta_leads: s.metaLeads,
    meta_reunioes: s.metaReunioes,
    churn_rate: s.churnRate != null ? parseFloat(s.churnRate) : null,
    // Tokens de integração NUNCA saem em texto, pelo mesmo motivo da senha de
    // e-mail e das chaves Gemini logo abaixo — que já eram mascaradas. Estes
    // quatro tinham ficado de fora do mesmo tratamento, por esquecimento: quem
    // lia esta resposta levava a chave de acesso total ao CRM do HubSpot e ao
    // número oficial do WhatsApp Business, e passava a agir fora da
    // plataforma, sem deixar rastro no log de auditoria.
    //
    // O par disso está no POST: os quatro agora passam por secretUpdate, que
    // trata "recebi a máscara de volta" como "não mudou". Sem essa metade, o
    // primeiro salvamento gravaria "••••••••" por cima do token de verdade.
    wpp_token: mascarar(s.wppToken),
    wpp_phone_id: s.wppPhoneId, // identificador do número, não é segredo
    wpp_waba_id: s.wppWabaId,   // idem
    wpp_configured: !!s.wppToken,
    hubspot_token: mascarar(s.hubspotToken),
    hubspot_configured: !!s.hubspotToken,
    meta_ads_token: mascarar(s.metaAdsToken),
    meta_ads_configured: !!s.metaAdsToken,
    google_ads_token: mascarar(s.googleAdsToken),
    google_ads_configured: !!s.googleAdsToken,
    email_provider: s.emailProvider,
    email_user: s.emailUser,
    email_from: s.emailFrom,
    email_host: s.emailHost,
    email_port: s.emailPort,
    email_imap_host: s.emailImapHost,
    email_imap_port: s.emailImapPort,
    // Nunca devolve a senha em texto — apenas indica se há uma salva.
    email_configured: !!(s.emailProvider && s.emailUser && s.emailPass),
    // "Traga a sua assinatura": a chave da empresa nunca sai do servidor, pelo
    // mesmo motivo de todas as outras. O que a tela precisa é do ESTADO e de
    // uma frase dizendo de onde a IA está saindo — sem isso, "cadastrei e não
    // sei se pegou" vira chamado de suporte.
    openai_configured: !!s.openaiKey,
    anthropic_configured: !!s.anthropicKey,
    openai_valida: chaveOpenAiParecePlausivel(s.openaiKey),
    ia_origem: descreverOrigemDaIA(s.openaiKey, plataforma),
    // Chaves Gemini nunca saem do servidor — apenas indica se estão configuradas.
    gemini_configured: !!s.geminiKey,
    gemini_fallback_configured: !!s.geminiFallbackKey,
    channels_label: s.channelsLabel,
    modules: {
      roleta: s.modulesRoleta,
      powerbi: s.modulesPowerbi,
      disparo: s.modulesDisparo,
      automacao: s.modulesAutomacao,
    },
  };
}

// Busca a linha de settings do portal (owner) atual.
async function getOwnerSettings(oid: number) {
  const rows = await db
    .select()
    .from(settingsTable)
    .where(eq(settingsTable.ownerId, oid))
    .orderBy(desc(settingsTable.id))
    .limit(1);
  return rows[0] ?? null;
}

// ── Quem pode mexer nas configurações do portal ────────────────────
//
// Estas rotas leem e escrevem os segredos da empresa: senha do SMTP, token do
// WhatsApp Business, token do HubSpot, tokens de anúncios, preços dos planos
// e quais módulos ficam ligados. Nada disso é assunto de vendedor — e
// vendedor é o papel com que TODO cadastro nasce (POST /signup).
//
// Sem esta porta, um vendedor apontava o servidor SMTP para uma máquina dele,
// pedia o e-mail de teste, e recebia em texto claro o usuário e a senha reais
// da empresa — porque o salvamento é parcial de propósito e preserva a senha
// guardada quando ela não vem no corpo.
//
// DOIS DEGRAUS
//
//   · LER (GET /settings) é da gestão — diretor, gestor e Master Admin. O
//     gestor precisa das metas e do Power BI no Dashboard, e os segredos já
//     saem mascarados (SECRET_MASK), para qualquer um.
//   · MUDAR (salvar, testar e-mail, testar IA) é da diretoria: diretor e
//     Master Admin. Configuração da empresa é do dono da conta — é exatamente
//     o que separa o gestor do diretor.
//   · O nome dos canais do War Room é operação, não configuração: gestão.
//
// `resolveUser` relê o papel do BANCO antes de decidir, em vez de confiar no
// papel que ficou gravado na sessão no dia do login. Faz diferença de
// verdade: rebaixar alguém passa a valer aqui na hora, sem esperar os 30 dias
// da sessão expirarem.
router.use("/settings", resolveUser, (req, res, next): void => {
  if (!req.authUser) {
    res.status(401).json({ error: "Não autenticado. Faça login novamente." });
    return;
  }
  const papel = req.authUser.role;
  const soLeitura = req.method === "GET" && (req.path === "/" || req.path === "");
  const nomeDosCanais = req.method === "POST" && req.path === "/channels-label";
  if (soLeitura || nomeDosCanais ? ehGestao(papel) : ehDiretoria(papel)) {
    next();
    return;
  }
  res.status(403).json({
    error: papel === "gestor"
      ? "As configurações da empresa são do diretor. Peça a ele para fazer esta mudança."
      : "Você não tem permissão para esta ação.",
  });
});

router.get("/settings", async (req, res): Promise<void> => {
  const e = await getOwnerSettings(ownerId(req));
  if (!e) { res.json(DEFAULT_SETTINGS); return; }
  res.json(mapSettings(e, true)); // Issue #7: a IA da plataforma vale para todas as empresas
});

router.post("/settings", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const admin = isAdmin(req);

  const b = (req.body ?? {}) as Record<string, unknown>;
  const has = (k: string): boolean => Object.prototype.hasOwnProperty.call(b, k);

  const e = await getOwnerSettings(oid);

  // Partial merge: só sobrescreve uma coluna quando a chave está presente no
  // corpo da requisição. Chaves ausentes preservam o valor atual (ou o default
  // quando não há linha ainda). Evita que salvar parcialmente apague os demais
  // campos (ex.: salvar o WhatsApp sem reenviar o token HubSpot).
  const modules = b.modules as { roleta?: boolean; powerbi?: boolean; disparo?: boolean; automacao?: boolean } | undefined;
  const numOr = (v: unknown, fallback: number): string => {
    const n = typeof v === "number" ? v : parseFloat(String(v));
    return String(Number.isFinite(n) ? n : fallback);
  };
  const intOr = (v: unknown, fallback: number): number => {
    const n = typeof v === "number" ? v : parseInt(String(v), 10);
    return Number.isFinite(n) ? n : fallback;
  };

  // Meta e investimento: só mudam quando vêm com um número. Vazio (null, "")
  // é "não mexi" — antes virava 50 mil / 5 mil, e salvar qualquer outra
  // configuração com o campo em branco "definia" uma meta que ninguém escolheu.
  const informado = (k: string): boolean => {
    if (!has(k) || b[k] === null || b[k] === "") return false;
    const n = typeof b[k] === "number" ? (b[k] as number) : parseFloat(String(b[k]));
    return Number.isFinite(n) && n >= 0;
  };

  // O plano: só o Master Admin muda direto daqui (o cliente assina pela cobrança). Todos os planos e o Enterprise
  // (melhorias-69) — a lista parava no Pro e ignorava o Business, o Ultra e o Enterprise sem avisar.
  const escolha = admin && has("plan") ? gravarEscolha(b.plan) : null;

  const updateData = {
    ownerId: oid,
    color: has("color") ? ((b.color as string) || "#2563eb") : (e?.color ?? "#2563eb"),
    photo: has("photo") ? ((b.photo as string) || null) : (e?.photo ?? null),
    pbiUrl: has("pbi_url") ? ((b.pbi_url as string) || null) : (e?.pbiUrl ?? null),
    priceStandard: has("price_standard") ? ((b.price_standard as number) ?? 199) : (e?.priceStandard ?? 199),
    pricePro: has("price_pro") ? ((b.price_pro as number) ?? 499) : (e?.pricePro ?? 499),
    // O plano só pode ser alterado por um administrador (define quem é Pro).
    plan: escolha ? escolha.plano : (e?.plan ?? "free"),
    metaMensal: informado("meta_mensal") ? intOr(b.meta_mensal, 50000) : (e?.metaMensal ?? 50000),
    metaDefinida: informado("meta_mensal") || (e?.metaDefinida ?? false),
    mrr: has("mrr") ? numOr(b.mrr, 0) : (e?.mrr ?? "0"),
    custoMarketing: informado("custo_marketing") ? numOr(b.custo_marketing, 5000) : (e?.custoMarketing ?? "5000"),
    custoDefinido: informado("custo_marketing") || (e?.custoDefinido ?? false),
    metaLeads: has("meta_leads") ? intOr(b.meta_leads, 0) : (e?.metaLeads ?? 0),
    metaReunioes: has("meta_reunioes") ? intOr(b.meta_reunioes, 0) : (e?.metaReunioes ?? 0),
    // Churn é opcional (fica null = "não informado"), diferente do MRR que
    // tem 0 como default — churn 0% é uma afirmação real, não deve ser
    // confundido com "não preenchido ainda".
    churnRate: has("churn_rate") ? ((b.churn_rate === null || b.churn_rate === "") ? null : numOr(b.churn_rate, 0)) : (e?.churnRate ?? null),
    modulesRoleta: has("modules") ? (modules?.roleta ?? e?.modulesRoleta ?? true) : (e?.modulesRoleta ?? true),
    modulesPowerbi: has("modules") ? (modules?.powerbi ?? e?.modulesPowerbi ?? true) : (e?.modulesPowerbi ?? true),
    modulesDisparo: has("modules") ? (modules?.disparo ?? e?.modulesDisparo ?? true) : (e?.modulesDisparo ?? true),
    modulesAutomacao: has("modules") ? (modules?.automacao ?? e?.modulesAutomacao ?? true) : (e?.modulesAutomacao ?? true),
    wppToken: secretUpdate(has("wpp_token"), b.wpp_token, e?.wppToken ?? null),
    wppPhoneId: has("wpp_phone_id") ? ((b.wpp_phone_id as string) || null) : (e?.wppPhoneId ?? null),
    wppWabaId: has("wpp_waba_id") ? ((b.wpp_waba_id as string) || null) : (e?.wppWabaId ?? null),
    hubspotToken: secretUpdate(has("hubspot_token"), b.hubspot_token, e?.hubspotToken ?? null),
    metaAdsToken: secretUpdate(has("meta_ads_token"), b.meta_ads_token, e?.metaAdsToken ?? null),
    googleAdsToken: secretUpdate(has("google_ads_token"), b.google_ads_token, e?.googleAdsToken ?? null),
    // Chaves Gemini — só admin pode alterar (recurso global da plataforma).
    // Diferente das chaves Gemini logo abaixo, esta NÃO é restrita ao admin da
    // plataforma: é a assinatura da própria empresa, e quem administra o portal
    // dela pode cadastrar. A rota inteira já exige admin ou gestor.
    openaiKey: secretUpdate(has("openai_key"), b.openai_key, e?.openaiKey ?? null),
    anthropicKey: secretUpdate(has("anthropic_key"), b.anthropic_key, e?.anthropicKey ?? null),
    geminiKey: admin ? secretUpdate(has("gemini_key"), b.gemini_key, e?.geminiKey ?? null) : (e?.geminiKey ?? null),
    geminiFallbackKey: admin ? secretUpdate(has("gemini_fallback_key"), b.gemini_fallback_key, e?.geminiFallbackKey ?? null) : (e?.geminiFallbackKey ?? null),
    emailProvider: has("email_provider") ? (normProvider(b.email_provider)) : (e?.emailProvider ?? null),
    emailUser: has("email_user") ? (((b.email_user as string) || "").trim() || null) : (e?.emailUser ?? null),
    // Senha: só sobrescreve quando vier um valor real (não vazio e não a máscara).
    emailPass: (has("email_pass") && isRealSecret(b.email_pass))
      ? String(b.email_pass)
      : (e?.emailPass ?? null),
    emailFrom: has("email_from") ? (((b.email_from as string) || "").trim() || null) : (e?.emailFrom ?? null),
    emailHost: has("email_host") ? (((b.email_host as string) || "").trim() || null) : (e?.emailHost ?? null),
    emailPort: has("email_port") ? (b.email_port == null || b.email_port === "" ? null : intOr(b.email_port, 587)) : (e?.emailPort ?? null),
    emailImapHost: has("email_imap_host") ? (((b.email_imap_host as string) || "").trim().toLowerCase() || null) : (e?.emailImapHost ?? null),
    emailImapPort: has("email_imap_port") ? (b.email_imap_port == null || b.email_imap_port === "" ? null : intOr(b.email_imap_port, 993)) : (e?.emailImapPort ?? null),
    channelsLabel: has("channels_label")
      ? ((typeof b.channels_label === "string" && b.channels_label.trim()) ? b.channels_label.trim().slice(0, 40) : "Canais")
      : (e?.channelsLabel ?? "Canais"),
  };

  // ── As chaves da PLATAFORMA (a linha da Matriz) ────────────────────────
  // No portal do Master Admin, estas colunas são as chaves e o e-mail da
  // plataforma inteira. Trocar qualquer uma delas exige a identidade
  // confirmada há pouco (senha + código do app), a mesma regra do Command
  // Center › Ajustes & Chaves — senão a confirmação de lá seria contornada
  // por aqui. Nas empresas (e no Master Admin visitando uma), nada muda.
  if (admin && !req.visitandoPortal) {
    const SENSIVEIS = ["geminiKey", "geminiFallbackKey", "openaiKey", "anthropicKey", "wppToken", "hubspotToken", "metaAdsToken",
      "googleAdsToken", "emailPass", "emailUser", "emailProvider", "emailHost", "emailPort", "emailImapHost", "emailImapPort"] as const;
    const muda = SENSIVEIS.some((c) => (updateData[c] ?? null) !== ((e ? e[c] : null) ?? null));
    if (muda && !exigirElevacao(req, res)) return;
  }

  let row: typeof settingsTable.$inferSelect;

  if (!e) {
    [row] = await db.insert(settingsTable).values(updateData).returning();
  } else {
    [row] = await db.update(settingsTable).set(updateData).where(eq(settingsTable.id, e.id)).returning();
  }

  await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Sistema", evento: "SETTINGS_ATUALIZADOS", detalhes: `Configurações atualizadas` });
  // O Enterprise é o Ultra com a marca na empresa (lib/enterprise-regras.ts); a troca de plano fica na auditoria.
  if (escolha) {
    const [c] = await db.select({ enterprise: companiesTable.enterprise }).from(companiesTable).where(eq(companiesTable.id, oid)).limit(1);
    const antes = escolhaDaEmpresa((e?.plan ?? "free") as Plano, c?.enterprise);
    if (c && c.enterprise !== escolha.enterprise) await db.update(companiesTable).set({ enterprise: escolha.enterprise }).where(eq(companiesTable.id, oid));
    if (antes !== escolha.escolha) {
      await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Sistema", evento: "PLANO_ALTERADO",
        detalhes: `Plano mudado pelo Master Admin na tela de Planos: ${nomeDaEscolha(antes) ?? antes} → ${nomeDaEscolha(escolha.escolha)}.` });
    }
  }

  // As chaves Gemini são globais da plataforma (um único deploy). Qualquer admin
  // que salvar uma chave a ativa imediatamente no runtime — sem exigir que seja
  // o dono da plataforma, o que antes fazia a chave salva nunca entrar em vigor.
  if (admin && (has("gemini_key") || has("gemini_fallback_key"))) {
    configureGeminiKeys({ primary: row.geminiKey, fallback: row.geminiFallbackKey });
  }
  // As chaves da Matriz contam como da plataforma no consumo de IA.
  // Validação do Jarvis 1: a coluna openai_key é a conta de IA da empresa (Minha IA), também na Matriz — o
  // consumo dela é "conta da empresa", não "IA do JOE". Só a Anthropic salva aqui segue como da plataforma.
  if (admin && !req.visitandoPortal) registrarChavesDaPlataforma([row.anthropicKey]);

  // A chave da empresa é lida por dono, com cache de 60s. Avisar aqui faz a
  // troca valer no clique seguinte em vez de daqui a um minuto — e é só uma
  // linha, então não há motivo para o cliente esperar sem entender por quê.
  if (has("openai_key")) esquecerChaveDoDono(oid);

  res.json(mapSettings(row, true));
});

// ── Testar a chave de IA da empresa ───────────────────────────────
//
// O formato a gente confere sozinho; se a chave está ATIVA e com crédito, só a
// OpenAI sabe — e custa uma chamada de rede. Vale o botão: descobrir que a
// chave está sem saldo aqui é muito melhor do que descobrir no meio de uma
// demonstração para o cliente.
//
// Manda o menor pedido possível (uma palavra, 5 tokens de saída) justamente
// para o teste custar praticamente nada a quem está testando.
router.post("/settings/ia/test", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const digitada = typeof req.body?.openai_key === "string" ? req.body.openai_key.trim() : "";
  // Sem chave no corpo = testar a que já está salva. Assim o botão funciona
  // tanto para conferir uma chave nova quanto para checar a de sempre.
  const salva = digitada ? null : (await getOwnerSettings(oid))?.openaiKey ?? null;
  const chave = digitada || (salva ?? "");

  if (!chave) {
    res.json({ funciona: false, mensagem: "Nenhuma chave cadastrada — a IA sai pela IA do JOE, com as conversas do plano." });
    return;
  }
  if (!chaveOpenAiParecePlausivel(chave)) {
    res.json({
      funciona: false,
      mensagem: "Isso não parece uma chave de API. A da Anthropic começa com sk-ant-, a da OpenAI com sk-, a do Google com AIza ou AQ., a da Meta com LLM| e a da OpenRouter com sk-or-. A senha do ChatGPT não serve.",
    });
    return;
  }

  // Validação da 129: Anthropic, Google e Meta são testadas como na Minha IA (o modelo recomendado de cada uma).
  const conta = contaDaChave(chave);
  if (conta === "anthropic" || conta === "google" || conta === "meta") {
    const t = await testarChaveDeIa(chave, conta);
    res.json({ funciona: t.ok, mensagem: t.ok ? `${t.mensagem} A IA do JOE já sai por esta conta.` : t.mensagem });
    return;
  }
  // melhorias-101: a chave da OpenRouter ("sk-or-") é testada na OpenRouter, com o modelo dela.
  if (contaDaChave(chave) === "openrouter") {
    try {
      const r = await fetch(`${(process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1").trim().replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${chave}` },
        body: JSON.stringify({ model: (process.env.OPENROUTER_MODEL_CLIENTE ?? "").trim() || MODELO_OPENROUTER_PADRAO, messages: [{ role: "user", content: "ok" }], max_tokens: 5 }),
      });
      const mensagem = r.ok ? "Conta da OpenRouter conectada e com crédito. A IA do JOE já sai por ela."
        : r.status === 402 ? "A chave é válida, mas a conta da OpenRouter está sem crédito. Adicione crédito na OpenRouter e teste de novo."
        : r.status === 401 || r.status === 403 ? "A OpenRouter recusou a chave (apagada ou desativada). Toque em Conectar com a OpenRouter de novo."
        : r.status === 429 ? "A conta da OpenRouter bateu o limite de uso por agora. Espere alguns segundos e teste de novo."
        : `A OpenRouter respondeu com erro ${r.status}. Tente de novo em instantes.`;
      res.json({ funciona: r.ok, mensagem });
    } catch (err) {
      req.log.error({ err }, "[ia] falha ao testar a chave da OpenRouter");
      res.json({ funciona: false, mensagem: "Não consegui falar com a OpenRouter agora. Tente de novo em instantes." });
    }
    return;
  }

  try {
    const r = await fetch(`${(process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").trim()}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${chave}` },
      body: JSON.stringify({
        model: (process.env.OPENAI_MODEL ?? "gpt-4o-mini").trim(),
        messages: [{ role: "user", content: "ok" }],
        max_tokens: 5,
      }),
    });
    if (r.ok) {
      res.json({ funciona: true, mensagem: "Chave válida e com crédito. Salve para começar a usar a conta de IA da sua empresa." });
      return;
    }
    // Traduz os erros que o usuário realmente encontra. O resto vai cru, com o
    // código HTTP, que é o que o suporte da OpenAI pede.
    const detalhe = await r.text().catch(() => "");
    const mensagem =
      r.status === 401
        ? "A OpenAI recusou a chave. Confira se ela foi copiada inteira e se não foi revogada."
        : r.status === 429 && /quota|billing/i.test(detalhe)
          ? "A chave é válida, mas a conta está sem crédito na OpenAI. Adicione créditos em platform.openai.com/settings/organization/billing."
          : r.status === 429
            ? "Limite de requisições da sua conta OpenAI atingido. Espere alguns segundos e teste de novo."
            : r.status === 404
              ? "A chave funciona, mas a conta não tem acesso ao modelo usado pelo JOE. Confira o plano da sua organização na OpenAI."
              : `A OpenAI respondeu com erro ${r.status}. Tente de novo em instantes.`;
    res.json({ funciona: false, mensagem });
  } catch (err) {
    req.log.error({ err }, "[ia] falha ao testar a chave da empresa");
    res.json({ funciona: false, mensagem: "Não consegui falar com a OpenAI agora. Confira a internet do servidor e tente de novo." });
  }
});

// Envia um e-mail de teste usando a conta configurada do portal. Salva primeiro
// (via POST /settings) e depois chama esta rota para validar a conexão SMTP.
router.post("/settings/email/test", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const to = typeof req.body?.to === "string" && req.body.to.trim()
    ? req.body.to.trim()
    : (req.user?.email ?? "");
  if (!to) {
    res.status(400).json({ error: "Informe um e-mail de destino para o teste." });
    return;
  }
  if (!(await isEmailConfiguredForOwner(oid))) {
    res.status(400).json({ error: "E-mail não configurado. Salve uma conta Gmail/Outlook antes de testar." });
    return;
  }
  try {
    await sendEmailForOwner(oid, {
      to: [to],
      subject: "Teste de e-mail — B2B App",
      text: "Este é um e-mail de teste do B2B App. Se você recebeu esta mensagem, sua integração de e-mail está funcionando. ✅",
      html: `<div style="font-family:Arial,sans-serif;color:#0f172a"><h2 style="color:#0f766e">Integração de e-mail ativa ✅</h2><p>Este é um e-mail de teste do <strong>B2B App</strong>. Se você recebeu esta mensagem, sua integração de e-mail está funcionando.</p></div>`,
    });
    res.json({ ok: true, to });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : "Falha ao enviar e-mail de teste." });
  }
});

// Partial update — only the War Room "Canais" label. Gestão (diretor, gestor,
// Master Admin). Kept separate from POST /settings so it never clobbers the
// other fields.
router.post("/settings/channels-label", async (req, res): Promise<void> => {
  if (!ehGestao(req.user?.role)) {
    res.status(403).json({ error: "Você não tem permissão para alterar este nome." });
    return;
  }

  const raw = typeof req.body?.channels_label === "string" ? req.body.channels_label.trim() : "";
  if (!raw) {
    res.status(400).json({ error: "Informe um nome válido." });
    return;
  }
  const label = raw.slice(0, 40);
  const oid = ownerId(req);

  const e = await getOwnerSettings(oid);
  let row: typeof settingsTable.$inferSelect;
  if (!e) {
    [row] = await db.insert(settingsTable).values({ ownerId: oid, channelsLabel: label }).returning();
  } else {
    [row] = await db.update(settingsTable).set({ channelsLabel: label }).where(and(eq(settingsTable.id, e.id), eq(settingsTable.ownerId, oid))).returning();
  }

  await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "?", evento: "CANAIS_RENOMEADO", detalhes: `Nome dos canais alterado para "${label}"` });
  res.json({ channels_label: row.channelsLabel });
});

// Carrega as chaves Gemini do banco para o runtime. Chamado no boot.
// Prefere a linha do dono da plataforma; se ela não tiver chave, usa a linha
// mais recente que TENHA uma chave salva (qualquer admin). Se nenhuma linha
// tiver chave, mantém a GEMINI_API_KEY do ambiente.
export async function loadGeminiKeysFromDb(): Promise<void> {
  try {
    // As empresas dos Master Admins, na ordem (a conta de fábrica e a Matriz):
    // vale a primeira que tem chave do Gemini — é onde o Command Center e a
    // tela de Configurações do admin gravam. Antes só se olhava a primeira, e
    // a chave salva pela Matriz só valia por acaso (pela busca "qualquer uma").
    let configurou = false;
    for (const oid of await empresasDosAdmins()) {
      const [own] = await db
        .select()
        .from(settingsTable)
        .where(eq(settingsTable.ownerId, oid))
        .orderBy(desc(settingsTable.id))
        .limit(1);
      if (!own) continue;
      // As chaves de IA da Matriz contam como da plataforma no consumo (Command Center).
      registrarChavesDaPlataforma([own.anthropicKey]); // openai_key = a Minha IA da Matriz: conta da empresa
      if (!configurou && (own.geminiKey || own.geminiFallbackKey)) {
        configureGeminiKeys({ primary: own.geminiKey, fallback: own.geminiFallbackKey });
        configurou = true;
      }
    }
    if (configurou) return;
    const [any] = await db
      .select()
      .from(settingsTable)
      .where(or(isNotNull(settingsTable.geminiKey), isNotNull(settingsTable.geminiFallbackKey)))
      .orderBy(desc(settingsTable.id))
      .limit(1);
    if (any) configureGeminiKeys({ primary: any.geminiKey, fallback: any.geminiFallbackKey });
  } catch {
    /* mantém a GEMINI_API_KEY do ambiente */
  }
}

export default router;
