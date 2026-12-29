// ─────────────────────────────────────────────────────────────────────────────
// O WhatsApp pela API oficial da Meta (Cloud API) — as regras, puras
// (venda de licenças, item 7).
//
// Cada cliente conecta o PRÓPRIO número do WhatsApp Business: cola no JOE o ID
// do número, o ID da conta (WABA), o token permanente (usuário do sistema) e a
// chave secreta do app dele; e cola no app dele, na Meta, o endereço do aviso
// (webhook) e o token de verificação que o JOE mostra. A conexão por QR
// continua existindo para quem não quiser a oficial.
//
// O QUE MUDA NA OFICIAL
//   · A janela de 24 h: texto livre só até 24 h depois da última mensagem da
//     pessoa. Fora dela, a Meta só aceita um MODELO aprovado — o JOE manda o
//     "modelo de abertura" que a empresa escolheu, e a conversa segue quando a
//     pessoa responder.
//   · O aviso (webhook) é assinado: X-Hub-Signature-256 = HMAC-SHA256 do corpo
//     com a chave secreta do app. Aviso sem assinatura certa não entra.
//   · As mensagens não moram num celular: o JOE guarda as conversas
//     (whatsapp_mensagens) para a Caixa de Entrada.
//
// Documentação: developers.facebook.com › WhatsApp Cloud API (Graph v23.0).
// ─────────────────────────────────────────────────────────────────────────────
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const GRAPH_VERSAO_PADRAO = "v23.0";
export const JANELA_HORAS = 24;

// ── Telefone ────────────────────────────────────────────────────────────────
/**
 * O número que o JOE guarda e compara: só dígitos, com o nono dígito do
 * celular brasileiro. A Meta manda o wa_id de alguns celulares antigos sem ele
 * (5531 87185555); o lead está salvo com ele (5531 987185555).
 */
export function telefoneCanonico(v: unknown): string {
  const d = String(v ?? "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("55") && /[6-9]/.test(d[4] ?? "")) return `${d.slice(0, 4)}9${d.slice(4)}`;
  return d;
}
/** Para quem vai a mensagem: com o 55 quando o número veio só com DDD. */
export function telefoneParaEnvio(v: unknown): string {
  const d = String(v ?? "").replace(/@.*$/, "").replace(/\D/g, "");
  const comPais = d.length === 10 || d.length === 11 ? `55${d}` : d;
  return telefoneCanonico(comPais);
}
/** As formas do mesmo número (com e sem o nono dígito), para achar a conversa. */
export function formasDoTelefone(v: unknown): string[] {
  const c = telefoneCanonico(v);
  if (c.length === 13 && c.startsWith("55") && c[4] === "9") return [c, `${c.slice(0, 4)}${c.slice(5)}`];
  return [c];
}

// ── Credenciais ─────────────────────────────────────────────────────────────
export type Credenciais = { phoneNumberId: string; wabaId: string; token: string | null; appSecret: string | null };

/** O que o formulário mandou, conferido. Token e chave vazios = manter os que já estão guardados. */
export function lerCredenciais(b: Record<string, unknown>, guardadas: { token: boolean; appSecret: boolean }): { ok: true; c: Credenciais } | { ok: false; erro: string } {
  const phoneNumberId = String(b.phone_number_id ?? "").replace(/\D/g, "");
  const wabaId = String(b.waba_id ?? "").replace(/\D/g, "");
  const token = String(b.token ?? "").trim();
  const appSecret = String(b.app_secret ?? "").trim().toLowerCase();
  if (phoneNumberId.length < 8 || phoneNumberId.length > 25) return { ok: false, erro: "O ID do número de telefone tem só números (em WhatsApp › Configuração da API, no app da Meta)." };
  if (wabaId.length < 8 || wabaId.length > 25) return { ok: false, erro: "O ID da conta do WhatsApp Business (WABA) tem só números (no mesmo lugar do ID do número)." };
  if (token && (token.length < 30 || /\s/.test(token))) return { ok: false, erro: "O token não parece completo: copie o token permanente do usuário do sistema inteiro, sem espaços." };
  if (!token && !guardadas.token) return { ok: false, erro: "Cole o token de acesso permanente (usuário do sistema, no Gerenciador de Negócios)." };
  if (appSecret && !/^[0-9a-f]{32}$/.test(appSecret)) return { ok: false, erro: "A chave secreta do app tem 32 letras e números (Configurações do app › Básico › Chave secreta do app)." };
  if (!appSecret && !guardadas.appSecret) return { ok: false, erro: "Cole a chave secreta do app: é com ela que o JOE confere que o aviso veio mesmo da Meta." };
  return { ok: true, c: { phoneNumberId, wabaId, token: token || null, appSecret: appSecret || null } };
}

export function novaChaveDoAviso(): string { return randomBytes(18).toString("base64url"); }
export function novoTokenDeVerificacao(): string { return randomBytes(16).toString("hex"); }

// ── O aviso (webhook) ───────────────────────────────────────────────────────
/** A assinatura do aviso: "sha256=" + HMAC-SHA256 do corpo cru com a chave secreta do app. */
export function assinaturaConfere(corpoCru: Buffer | null | undefined, cabecalho: unknown, appSecret: string | null | undefined): boolean {
  if (!corpoCru || !appSecret || typeof cabecalho !== "string" || !cabecalho.startsWith("sha256=")) return false;
  const esperada = createHmac("sha256", appSecret).update(corpoCru).digest("hex");
  const veio = cabecalho.slice(7).trim().toLowerCase();
  if (veio.length !== esperada.length || !/^[0-9a-f]+$/.test(veio)) return false;
  return timingSafeEqual(Buffer.from(veio, "hex"), Buffer.from(esperada, "hex"));
}
/** A verificação do endereço (GET): hub.mode=subscribe e o token certo → devolve o hub.challenge. */
export function desafioDaVerificacao(q: Record<string, unknown>, verifyToken: string | null | undefined): string | null {
  const modo = q["hub.mode"], token = q["hub.verify_token"], desafio = q["hub.challenge"];
  if (modo !== "subscribe" || typeof token !== "string" || !verifyToken || typeof desafio !== "string") return null;
  const a = Buffer.from(token), b = Buffer.from(verifyToken);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return desafio.slice(0, 200);
}

export type Entrada = { telefone: string; nome: string | null; wamid: string; tipo: string; texto: string; em: Date };
export type Situacao = { wamid: string; status: string; telefone: string | null; erro: string | null };
export type Aviso = { phoneNumberId: string | null; entradas: Entrada[]; situacoes: Situacao[] };

const STATUS_DA_META: Record<string, string> = { sent: "enviada", delivered: "entregue", read: "lida", failed: "falhou" };

/** O que a pessoa mandou, em texto: o que o funil e a Caixa de Entrada entendem. */
function textoDaEntrada(m: Record<string, any>): { tipo: string; texto: string } | null {
  switch (m.type) {
    case "text": return { tipo: "texto", texto: String(m.text?.body ?? "") };
    case "interactive": {
      const r = m.interactive?.button_reply ?? m.interactive?.list_reply;
      return r ? { tipo: "botao", texto: String(r.title ?? r.id ?? "") } : null;
    }
    case "button": return { tipo: "botao", texto: String(m.button?.text ?? m.button?.payload ?? "") };
    case "audio": return { tipo: "audio", texto: "🎤 Áudio" };
    case "image": return { tipo: "imagem", texto: m.image?.caption ? `📷 ${String(m.image.caption)}` : "📷 Imagem" };
    case "video": return { tipo: "video", texto: m.video?.caption ? `🎬 ${String(m.video.caption)}` : "🎬 Vídeo" };
    case "document": return { tipo: "documento", texto: `📄 ${String(m.document?.filename ?? "Documento")}` };
    case "sticker": return { tipo: "figurinha", texto: "Figurinha" };
    case "location": return { tipo: "localizacao", texto: "📍 Localização" };
    case "contacts": return { tipo: "contato", texto: "👤 Contato" };
    case "reaction": return null; // uma reação a outra mensagem não é mensagem nova
    default: return { tipo: "outro", texto: "Mensagem que o JOE ainda não mostra" };
  }
}

/** O corpo do aviso, normalizado: as mensagens recebidas e as situações das enviadas. */
export function lerAviso(corpo: unknown): Aviso[] {
  const c = (corpo && typeof corpo === "object" ? corpo : {}) as Record<string, any>;
  if (c.object !== "whatsapp_business_account" || !Array.isArray(c.entry)) return [];
  const saida: Aviso[] = [];
  for (const entrada of c.entry) {
    for (const mudanca of Array.isArray(entrada?.changes) ? entrada.changes : []) {
      if (mudanca?.field !== "messages") continue;
      const v = (mudanca.value ?? {}) as Record<string, any>;
      const nomes = new Map<string, string>();
      for (const ct of Array.isArray(v.contacts) ? v.contacts : []) {
        if (ct?.wa_id && ct?.profile?.name) nomes.set(String(ct.wa_id), String(ct.profile.name).slice(0, 120));
      }
      const entradas: Entrada[] = [];
      for (const m of Array.isArray(v.messages) ? v.messages : []) {
        if (!m?.id || !m?.from) continue;
        const t = textoDaEntrada(m);
        if (!t) continue;
        const seg = Number(m.timestamp);
        entradas.push({
          telefone: telefoneCanonico(m.from), nome: nomes.get(String(m.from)) ?? null, wamid: String(m.id).slice(0, 200),
          tipo: t.tipo, texto: t.texto.slice(0, 4096), em: Number.isFinite(seg) && seg > 0 ? new Date(seg * 1000) : new Date(),
        });
      }
      const situacoes: Situacao[] = [];
      for (const s of Array.isArray(v.statuses) ? v.statuses : []) {
        if (!s?.id || !STATUS_DA_META[s.status]) continue;
        const e = Array.isArray(s.errors) && s.errors[0] ? s.errors[0] : null;
        situacoes.push({
          wamid: String(s.id).slice(0, 200), status: STATUS_DA_META[s.status]!, telefone: s.recipient_id ? telefoneCanonico(s.recipient_id) : null,
          erro: e ? mensagemDoErroDaMeta(Number(e.code), String(e.title ?? e.message ?? "")) : null,
        });
      }
      saida.push({ phoneNumberId: v.metadata?.phone_number_id ? String(v.metadata.phone_number_id) : null, entradas, situacoes });
    }
  }
  return saida;
}

// ── A janela de 24 h ────────────────────────────────────────────────────────
export function dentroDaJanela(ultimaEntrada: Date | null | undefined, agora: Date): boolean {
  return !!ultimaEntrada && agora.getTime() - ultimaEntrada.getTime() < JANELA_HORAS * 3_600_000;
}

// ── O que vai para a Meta ───────────────────────────────────────────────────
const base = (para: string) => ({ messaging_product: "whatsapp", recipient_type: "individual", to: para });
export function corpoDeTexto(para: string, texto: string) {
  return { ...base(para), type: "text", text: { preview_url: false, body: texto.slice(0, 4096) } };
}
export function corpoDeModelo(para: string, nome: string, idioma: string, variaveis: string[]) {
  const comp = variaveis.length ? [{ type: "body", parameters: variaveis.map((t) => ({ type: "text", text: t.slice(0, 1000) })) }] : [];
  return { ...base(para), type: "template", template: { name: nome, language: { code: idioma }, ...(comp.length ? { components: comp } : {}) } };
}
/** Até 3 botões de resposta, com até 20 letras cada; fora disso, null (vai como texto com a lista). */
export function corpoDeBotoes(para: string, texto: string, opcoes: { id: string; label: string }[]) {
  if (!opcoes.length || opcoes.length > 3 || opcoes.some((o) => !o.label || o.label.length > 20)) return null;
  return {
    ...base(para), type: "interactive",
    interactive: { type: "button", body: { text: texto.slice(0, 1024) }, action: { buttons: opcoes.map((o) => ({ type: "reply", reply: { id: String(o.id).slice(0, 256), title: o.label } })) } },
  };
}
export function corpoDeMidia(para: string, tipo: "audio" | "image", mediaId: string, legenda?: string) {
  return { ...base(para), type: tipo, [tipo]: { id: mediaId, ...(tipo === "image" && legenda ? { caption: legenda.slice(0, 1024) } : {}) } };
}
/** "Digitando…": marcar a última mensagem da pessoa como lida, com o indicador. */
export function corpoDeDigitando(wamid: string) {
  return { messaging_product: "whatsapp", status: "read", message_id: wamid, typing_indicator: { type: "text" } };
}

// ── Os modelos (templates) ──────────────────────────────────────────────────
export type Modelo = { nome: string; idioma: string; status: string; categoria: string | null; variaveis: number; texto: string };
/** Quantas variáveis ({{1}}, {{2}}…) o corpo do modelo pede. */
export function variaveisDoCorpo(texto: string): number {
  const nums = new Set([...String(texto ?? "").matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => m[1]));
  return nums.size;
}
/** A lista da Meta (GET /{waba}/message_templates), só com o que o JOE usa. */
export function lerModelos(j: unknown): Modelo[] {
  const dados = Array.isArray((j as { data?: unknown[] })?.data) ? (j as { data: Record<string, any>[] }).data : [];
  return dados.map((t) => {
    const corpo = (Array.isArray(t.components) ? t.components : []).find((c: Record<string, any>) => c?.type === "BODY");
    const texto = String(corpo?.text ?? "");
    return { nome: String(t.name ?? ""), idioma: String(t.language ?? ""), status: String(t.status ?? ""), categoria: t.category ? String(t.category) : null, variaveis: variaveisDoCorpo(texto), texto: texto.slice(0, 600) };
  }).filter((m) => m.nome && m.idioma);
}
/** Serve de modelo de abertura: aprovado e com no máximo uma variável (o primeiro nome da pessoa). */
export function serveDeAbertura(m: Modelo): boolean {
  return m.status === "APPROVED" && m.variaveis <= 1;
}
/** As variáveis do modelo de abertura: o primeiro nome (ou "tudo bem") quando ele pede uma. */
export function variaveisDaAbertura(variaveis: number, nome: string | null | undefined): string[] {
  if (variaveis < 1) return [];
  const primeiro = String(nome ?? "").trim().split(/\s+/)[0];
  return [primeiro && !/^\+?\d/.test(primeiro) ? primeiro.slice(0, 60) : "tudo bem"];
}

// ── Os erros da Meta, em português ──────────────────────────────────────────
export function mensagemDoErroDaMeta(codigo: number, titulo: string): string {
  switch (codigo) {
    case 131047: return "Passaram mais de 24 h desde a última mensagem dessa pessoa: a Meta só deixa mandar um modelo aprovado.";
    case 131026: return "A mensagem não pôde ser entregue: o número pode não ter WhatsApp ou não aceitar mensagens de empresas.";
    case 131030: return "Este número ainda não está liberado para receber (o app da Meta está em modo de teste: cadastre o número na lista de destinatários).";
    case 131051: return "Esse tipo de mensagem não é aceito pela Meta.";
    case 131056: return "Muitas mensagens seguidas para a mesma pessoa: espere um pouco e tente de novo.";
    case 130429: case 80007: case 4: return "A Meta pediu para ir mais devagar (limite de envio). Tente de novo em instantes.";
    case 132000: case 132001: case 132012: return "O modelo não confere com o aprovado na Meta (nome, idioma ou variáveis). Escolha o modelo de novo.";
    case 133010: return "O número ainda não foi registrado na Cloud API (faça o registro do número no app da Meta).";
    case 190: return "O token da Meta venceu ou foi revogado: gere um token permanente (usuário do sistema) e cole de novo.";
    case 10: case 200: return "O token não tem permissão para este número: dê ao usuário do sistema acesso ao app e à conta do WhatsApp.";
    case 100: return `A Meta recusou um dado do pedido${titulo ? `: ${titulo}` : ""}. Confira o ID do número e o da conta.`;
    case 368: return "A conta do WhatsApp está bloqueada pela Meta por violação de política.";
    default: return `A Meta recusou${titulo ? `: ${titulo}` : " o pedido"}${codigo ? ` (código ${codigo})` : ""}.`.slice(0, 300);
  }
}

// ── Issue #6: criar um modelo de texto pelo JOE ─────────────────────────────
export type NovoModelo = { name: string; category: "MARKETING" | "UTILITY"; language: string; components: { type: "BODY"; text: string; example?: { body_text: string[][] } }[] };
/**
 * O modelo de texto simples que a gestão cria pelo JOE (fica "em análise" na
 * Meta). Nome: minúsculas, números e "_" (o JOE converte o que der). Corpo com
 * {{1}}, {{2}}... em ordem; cada variável precisa de um exemplo para a Meta aprovar.
 */
export function lerNovoModelo(b: Record<string, unknown>): { ok: true; m: NovoModelo } | { ok: false; erro: string } {
  const name = String(b.nome ?? "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 512);
  const categoria = String(b.categoria ?? "").toUpperCase();
  const language = String(b.idioma ?? "pt_BR").trim() || "pt_BR";
  const text = String(b.texto ?? "").trim();
  if (name.length < 3) return { ok: false, erro: "Dê um nome ao modelo (letras, números e _; ex.: abertura_contato)." };
  if (categoria !== "MARKETING" && categoria !== "UTILITY") return { ok: false, erro: "Escolha a categoria: Marketing (ofertas, campanhas) ou Utilidade (confirmações, lembretes)." };
  if (!/^[a-z]{2}(_[A-Z]{2})?$/.test(language)) return { ok: false, erro: "Idioma inválido (use pt_BR, en_US...)." };
  if (text.length < 5 || text.length > 1024) return { ok: false, erro: "O texto do modelo precisa ter de 5 a 1.024 caracteres." };
  const vars = [...text.matchAll(/\{\{(\d+)\}\}/g)].map((x) => Number(x[1]));
  const n = vars.length ? Math.max(...vars) : 0;
  for (let i = 1; i <= n; i++) if (!vars.includes(i)) return { ok: false, erro: `As variáveis vão em ordem: falta a {{${i}}}.` };
  if (/^\s*\{\{\d+\}\}|\{\{\d+\}\}\s*$/.test(text)) return { ok: false, erro: "A Meta não aceita o texto começando ou terminando com uma variável." };
  const exemplos = Array.isArray(b.exemplos) ? (b.exemplos as unknown[]).map((x) => String(x ?? "").trim()) : [];
  if (n && exemplos.filter(Boolean).length < n) return { ok: false, erro: `Dê um exemplo para cada variável (${n}), para a Meta conseguir aprovar.` };
  const body: NovoModelo["components"][number] = { type: "BODY", text, ...(n ? { example: { body_text: [exemplos.slice(0, n)] } } : {}) };
  return { ok: true, m: { name, category: categoria, language, components: [body] } };
}

// ── Issue #6: Embedded Signup (atrás de chave) ──────────────────────────────
export type ConfigEmbedded = { ligado: boolean; appId: string | null; configId: string | null };
/** Ligado só com o app da Meta aprovado: META_APP_ID, META_ES_CONFIG_ID e META_APP_SECRET no servidor. */
export function configDoEmbedded(env: Record<string, string | undefined>): ConfigEmbedded {
  const appId = env.META_APP_ID?.trim() || null, configId = env.META_ES_CONFIG_ID?.trim() || null, segredo = env.META_APP_SECRET?.trim() || null;
  return { ligado: !!(appId && configId && segredo), appId, configId };
}
