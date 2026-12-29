import path from "node:path";
import { rm, readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import ffmpegPath from "ffmpeg-static";
import makeWASocket, {
  useMultiFileAuthState,
  downloadMediaMessage,
  jidNormalizedUser,
  type WASocket,
  type WAVersion,
  type proto,
  Browsers,
  fetchLatestWaWebVersion,
  fetchLatestBaileysVersion,
} from "@whiskeysockets/baileys";
import QRCode from "qrcode";
import { logger } from "./logger";
import { empresaEhDemo, registrarSuprimido } from "./envio-demo";
import { conferirEnvio, qrNoPlano } from "./whatsapp-canal";
import { conversouPeloTelefone } from "./whatsapp-canal-regras";
import { Agenda } from "./agenda-contatos";
import { bater, falhou } from "./batimentos";
import { exigirModuloLigado } from "./pausas";
import { decisaoAoCair, donosNaPasta, pastaDaEmpresa, pastaParaListar, credsPareadas, qrNovoAposDeslogar, AVISO_DESLOGADO, avisoQrRecusado, QUEDAS_ATE_PARAR } from "./whatsapp-pasta";
import { localDasSessoes } from "./whatsapp-pasta-disco";
import { souDono } from "./processos";
import * as oficial from "./whatsapp-oficial";

export type WppStatus = "disconnected" | "connecting" | "qr" | "connected";

interface WppState {
  status: WppStatus;
  qr: string | null; // data URL PNG
  number: string | null;
  name: string | null;
  lastError: string | null;
}

export interface WppMessage {
  id: string;
  fromMe: boolean;
  text: string;
  ts: number; // epoch ms
  sender?: string; // display name of the sender (group messages only)
  mediaType?: "image" | "sticker" | "video"; // downloadable media rendered inline
  mediaExt?: string; // file extension of the downloaded media
  mediaMime?: string; // content-type of the downloaded media
}

export interface WppChat {
  jid: string;
  name: string;
  isGroup: boolean;
  lastMessage: string;
  lastTs: number;
  unread: number;
  // Contact/group profile photo URL. undefined = not resolved yet, "" = none.
  avatar?: string;
}

// ── Onde mora a sessão do WhatsApp ────────────────────────────────────────
//
// Fora da pasta da aplicação: ~/.joe-dados/whatsapp/<banco>/empresa-<id>
// (whatsapp-pasta.ts). Dentro dela, o deploy da Hostinger levava junto as
// credenciais, as conversas e a mídia — e alguém tinha de ler o QR de novo a
// cada publicação. A sessão que ainda estiver na pasta antiga (.wpp-session)
// é trazida no primeiro arranque. WPP_SESSION_DIR continua valendo para quem
// quiser escolher o lugar.
// ── Ponte de mensagens recebidas ────────────────────────────────────
// Callback registry pra quem quiser reagir a uma mensagem de TEXTO recebida
// de verdade (1:1, não grupo) — hoje só o motor do Construtor Visual de Funil
// (flow-engine.ts) se inscreve aqui. Desenhado como registro de callback (e
// não import direto) pra este arquivo nunca precisar conhecer o motor do
// funil — quem quiser reagir a mensagens é quem importa daqui, nunca o
// contrário, evitando import circular.
//
// O PRIMEIRO argumento é o ownerId: de qual empresa é a sessão que recebeu a
// mensagem. Antes não existia, porque só havia uma sessão no processo inteiro
// — e o funil descobria o dono varrendo os leads de TODAS as contas até achar
// o telefone. Com uma sessão por empresa, quem recebeu sabe de quem é, e essa
// adivinhação some.
//
// O pushName é o nome que a pessoa cadastrou no próprio WhatsApp. Chega junto
// com a PRIMEIRA mensagem, de graça. Pode vir vazio (perfil sem nome) ou ser
// lixo (emoji, número, slogan de empresa), então quem consome é que decide se
// serve.
export type InboundTextHandler = (
  ownerId: number,
  telefoneDigitsDoJid: string,
  texto: string,
  pushName?: string,
) => void;
const inboundTextHandlers: InboundTextHandler[] = [];
export function onInboundText(handler: InboundTextHandler): void {
  inboundTextHandlers.push(handler);
}
// O aviso no celular (lib/push.ts): TODA mensagem nova recebida numa conversa
// pessoal — texto ou mídia (o áudio, a foto) —, ao vivo (não o histórico que o
// WhatsApp reenvia ao reconectar). O jid vai junto: é ele que abre a conversa.
export type InboundAvisoHandler = (ownerId: number, telefoneDigits: string, texto: string, midia: string | null, pushName: string | undefined, jid: string) => void;
const inboundAvisoHandlers: InboundAvisoHandler[] = [];
export function onInboundAviso(handler: InboundAvisoHandler): void {
  inboundAvisoHandlers.push(handler);
}

// ── Só o processo dono abre o WhatsApp ───────────────────────────────────────
// A hospedagem roda mais de um processo do JOE; o WhatsApp de cada empresa
// aceita UMA conexão. Quem conecta, reconecta, grava conversas e credenciais é
// só o dono (lib/processos.ts); os outros repassam a ele os pedidos da tela.
// Um processo que não é o dono só atende um pedido do WhatsApp por instantes,
// na troca de dono — e responde isto:
export const AVISO_TROCANDO_DE_PROCESSO = "O JOE está trocando o processo que cuida do WhatsApp. Tente de novo em alguns segundos.";

// Baileys expects a pino-like logger; a silent object satisfies it at runtime.
const silentLogger: any = {
  level: "silent",
  trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {},
  child() { return silentLogger; },
};

// ─────────────────────────────────────────────────────────────────────────────
// UMA SESSÃO POR EMPRESA
//
// Este arquivo inteiro era estado de módulo: uma variável `sock`, um `Map` de
// conversas, uma agenda, uma pasta de credenciais — tudo único no processo. Com
// um cliente só, funcionava. Com dois, a empresa B abria a Caixa de Entrada e
// via as conversas da empresa A, lia as negociações dela e, ao responder, a
// mensagem saía pelo número dela. Era o achado mais grave da auditoria.
//
// A correção é estrutural, não um filtro no fim: o que era estado de módulo
// virou estado de CLOSURE, criado uma vez por empresa dentro de criarSessao().
// Não existe mais um `sock` para vazar — existe o sock da empresa 7, dentro da
// sessão da empresa 7, alcançável só por quem tem o ownerId 7 na mão.
//
// Por isso toda função exportada agora começa com `ownerId`. É chato de
// escrever e é esse o ponto: não dá para esquecer. O TypeScript recusa a
// chamada sem o dono, então nenhuma rota consegue, por descuido, falar com o
// WhatsApp de quem não é.
//
// O corpo abaixo NÃO foi reindentado de propósito: o arquivo tem template
// strings de várias linhas, e reindentar mudaria o texto que sai no WhatsApp.
// ─────────────────────────────────────────────────────────────────────────────

// Issue #6: a versão do WhatsApp Web que o QR anuncia. Sem ela, a biblioteca
// usa a que veio embutida — e quando o WhatsApp deixa de aceitar uma versão
// velha, a conexão cai antes de abrir, sem parar (o que o log de produção
// mostrava). Busca a atual a cada 6 h; sem rede, fica com a embutida.
let versaoDoWeb: { v: WAVersion; em: number } | null = null;
async function versaoAtualDoWeb(): Promise<WAVersion | undefined> {
  if (versaoDoWeb && Date.now() - versaoDoWeb.em < 6 * 3_600_000) return versaoDoWeb.v;
  for (const buscar of [fetchLatestWaWebVersion, fetchLatestBaileysVersion]) {
    try {
      const r = await Promise.race([buscar({}), new Promise<never>((_, rej) => setTimeout(() => rej(new Error("tempo")), 8_000))]);
      if (r?.version && !r.error) {
        versaoDoWeb = { v: r.version, em: Date.now() };
        logger.info({ versao: r.version.join(".") }, `[whatsapp] versão do WhatsApp Web: ${r.version.join(".")}`);
        return r.version;
      }
    } catch { /* tenta a próxima fonte */ }
  }
  logger.warn("[whatsapp] não consegui buscar a versão atual do WhatsApp Web — usando a da biblioteca");
  return versaoDoWeb?.v;
}

function criarSessao(ownerId: number) {
// Cada empresa tem a SUA pasta: credenciais, conversas e mídia separadas.
// Antes era um caminho só para o processo inteiro — o que, com mais de um
// cliente, significava a conta de um pareando por cima da do outro. Onde fica
// essa pasta é decidido em whatsapp-pasta(-disco).ts.
const SESSION_DIR = pastaDaEmpresa(localDasSessoes(), ownerId);
const CREDS_FILE = path.join(SESSION_DIR, "creds.json");
const STORE_FILE = path.join(SESSION_DIR, "chats.json");
const MEDIA_DIR = path.join(SESSION_DIR, "media");
const MAX_MSGS_PER_CHAT = 80;
const MAX_CHATS = 300;

let sock: WASocket | null = null;
let starting = false;
let generation = 0; // bumped on every start/disconnect to invalidate stale async events
const state: WppState = { status: "disconnected", qr: null, number: null, name: null, lastError: null };
// Conectou pelo menos uma vez neste processo (e ninguém desconectou de
// propósito). É o que separa "caiu" de "nunca foi conectado" depois que um
// loggedOut apaga as credenciais.
let jaConectou = false;
// Quantas vezes a conexão caiu desde a última vez que abriu: quedas seguidas
// esperam cada vez mais para reconectar (whatsapp-pasta.ts, decisaoAoCair).
let quedasSeguidas = 0;
// melhorias-95: quando alguém clicou em "Gerar QR" (a tela está aberta). Ver qrNovoAposDeslogar().
let pedidoNaTelaEm = 0;
// As conversas só vão para o disco depois de lidas dele: uma sessão criada só
// para responder "qual o estado?" nunca grava um arquivo vazio por cima do de
// verdade.
let storeCarregado = false;

function debugLog(msg: string) {
  try {
    appendFileSync("debug-wpp.log", `[${new Date().toISOString()}] ${msg}\n`);
  } catch (e) {}
}
let lastAttemptAt = 0;
const STUCK_TIMEOUT_MS = 20_000; // uma tentativa "connecting" travada por mais que isso libera nova chamada

// In-memory conversation store (persisted to disk).
const chats = new Map<string, WppChat>();
const messages = new Map<string, WppMessage[]>();

// ── Agenda de contatos ──────────────────────────────────────────────
// Catálogo de nomes independente das conversas: guarda o nome por telefone e
// por @lid assim que ele chega, exista conversa ou não, e é consultado na
// hora de exibir. Ver agenda-contatos.ts para o porquê de cada uma das três
// buscas. Antes disto, o nome que chegava antes da conversa nascer — que é o
// caso normal na conexão — era simplesmente descartado.
let agenda = new Agenda();
// Guardado só para o ressincronizarAgenda() abaixo conseguir zerar o marcador
// de sincronização da lista de contatos.
let authStateAtual: Awaited<ReturnType<typeof useMultiFileAuthState>>["state"] | null = null;
// Quando a lista de contatos foi puxada por inteiro pela última vez. Vai pro
// disco: é o que impede a ressincronização de rodar a cada restart, e é o que
// permite forçá-la apagando uma linha do chats.json.
let agendaSincronizadaEm: number | null = null;
let jaTenteiRessincronizar = false;



function reset() {
  sock = null;
  state.status = "disconnected";
  state.qr = null;
  state.number = null;
  state.name = null;
}

function getWppState(): WppState {
  return { ...state };
}

function isWppConnected(): boolean {
  return state.status === "connected" && sock !== null;
}

// ── Store persistence ──────────────────────────────────────────────
let saveTimer: NodeJS.Timeout | null = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void persistStore();
  }, 1500);
}

// ── Baileys 7 apresenta o MESMO contato ora como "<num>@s.whatsapp.net" ora
// como "<num>@lid" (migração de privacidade do WhatsApp — o "num" do @lid não
// é o telefone de verdade, é um id interno; por isso não aparece nada quando
// se busca aquele número no WhatsApp de verdade). Sem tratar isso, cada
// espaço de endereço vira uma conversa separada: uma "fantasma" com número
// gigante sem nome (onde o fluxo automático acaba respondendo por engano) e
// outra de verdade, com o nome do contato já resolvido. Sempre que os dois
// já existem pro mesmo número, trata o @lid como identidade única — é o que
// carrega o nome certo — e absorve o histórico da fantasma nele.
function jidCanonico(jid: string): string {
  if (!jid.endsWith("@s.whatsapp.net")) return jid;
  const digits = jid.split("@")[0]?.split(":")[0];
  const lidJid = `${digits}@lid`;
  return chats.has(lidJid) ? lidJid : jid;
}

function mesclarFantasmaNoCanonico(jidFantasma: string, jidCanon: string) {
  const fantasma = chats.get(jidFantasma);
  const canon = chats.get(jidCanon);
  if (!fantasma || !canon) return;
  const msgsFantasma = messages.get(jidFantasma) ?? [];
  const msgsCanon = messages.get(jidCanon) ?? [];
  const merged = [...msgsCanon, ...msgsFantasma]
    .filter((m, i, arr) => arr.findIndex((x) => x.id === m.id) === i)
    .sort((a, b) => a.ts - b.ts)
    .slice(-MAX_MSGS_PER_CHAT);
  messages.set(jidCanon, merged);
  messages.delete(jidFantasma);
  canon.unread = (canon.unread ?? 0) + (fantasma.unread ?? 0);
  if (fantasma.lastTs > canon.lastTs) {
    canon.lastTs = fantasma.lastTs;
    canon.lastMessage = fantasma.lastMessage;
  }
  chats.delete(jidFantasma);
}

async function persistStore() {
  if (!storeCarregado || !souDono()) return;
  try {
    await mkdir(SESSION_DIR, { recursive: true });
    const data = {
      chats: Array.from(chats.values()),
      messages: Array.from(messages.entries()),
      agenda: agenda.paraJSON(),
      agendaSincronizadaEm,
    };
    await writeFile(STORE_FILE, JSON.stringify(data), "utf8");
  } catch (err) {
    logger.error({ err }, "Falha ao persistir conversas WhatsApp");
  }
}

async function loadStore() {
  try {
    const raw = await readFile(STORE_FILE, "utf8");
    const data = JSON.parse(raw) as {
      chats: WppChat[];
      messages: [string, WppMessage[]][];
      agenda?: unknown;
      agendaSincronizadaEm?: number | null;
    };
    chats.clear();
    messages.clear();
    // A agenda é reconstruída do disco ANTES das conversas: assim uma conversa
    // que ficou salva como "+5531..." já volta com o nome certo, sem depender
    // de o WhatsApp reenviar a lista de contatos.
    agenda = Agenda.deJSON(data.agenda);
    agendaSincronizadaEm = typeof data.agendaSincronizadaEm === "number" ? data.agendaSincronizadaEm : null;
    // Reclassifica isGroup de cada conversa já salva com a regra atual — pega
    // as conversas que ficaram gravadas erradas antes dessa correção (grupo/
    // canal registrado com sufixo @s.whatsapp.net) sem esperar a próxima
    // mensagem de cada uma delas pra se corrigir sozinha.
    for (const c of data.chats ?? []) chats.set(c.jid, { ...c, isGroup: ehConversaNaoPessoal(c.jid) });
    for (const [jid, msgs] of data.messages ?? []) messages.set(jid, msgs);

    // Une conversas "fantasma" (@s.whatsapp.net) com a conversa de verdade do
    // mesmo contato em @lid, quando as duas já ficaram salvas separadas —
    // ver jidCanonico/mesclarFantasmaNoCanonico acima.
    for (const jid of Array.from(chats.keys())) {
      if (!jid.endsWith("@s.whatsapp.net")) continue;
      const digits = jid.split("@")[0]?.split(":")[0];
      const lidJid = `${digits}@lid`;
      if (chats.has(lidJid)) mesclarFantasmaNoCanonico(jid, lidJid);
    }

    aplicarAgendaNasConversas();
    storeCarregado = true;
  } catch (err) {
    // Sem arquivo ainda (ou um arquivo estragado): pode gravar. Um erro de
    // disco (sem permissão, arquivos demais abertos) não: gravar agora
    // apagaria as conversas que não deu para ler.
    const code = (err as NodeJS.ErrnoException)?.code;
    if (!code || code === "ENOENT") storeCarregado = true;
  }
}

function clearStore() {
  chats.clear();
  messages.clear();
  // Deslogar troca de conta: a agenda da conta anterior não vale mais.
  agenda.limpar();
}

// ── Message helpers ────────────────────────────────────────────────
// WhatsApp wraps many messages in container types (disappearing messages,
// view-once, documents with caption, multi-device echoes). We must unwrap
// them before extracting text, otherwise these messages are dropped.
function unwrapMessage(m: proto.IMessage | null | undefined): proto.IMessage | null | undefined {
  let cur: any = m;
  for (let i = 0; i < 5 && cur; i++) {
    const inner =
      cur.ephemeralMessage?.message ??
      cur.viewOnceMessage?.message ??
      cur.viewOnceMessageV2?.message ??
      cur.viewOnceMessageV2Extension?.message ??
      cur.documentWithCaptionMessage?.message ??
      cur.deviceSentMessage?.message ??
      cur.editedMessage?.message ??
      cur.protocolMessage?.editedMessage;
    if (!inner) break;
    cur = inner;
  }
  return cur;
}

function extractText(raw: proto.IMessage | null | undefined): string {
  const m = unwrapMessage(raw);
  if (!m) return "";
  if (m.conversation) return m.conversation;
  if (m.extendedTextMessage?.text) return m.extendedTextMessage.text;
  if (m.imageMessage) return m.imageMessage.caption ? `🖼️ ${m.imageMessage.caption}` : "🖼️ Imagem";
  if (m.videoMessage) return m.videoMessage.caption ? `🎬 ${m.videoMessage.caption}` : "🎬 Vídeo";
  if (m.audioMessage) return m.audioMessage.ptt ? "🎤 Mensagem de voz" : "🎧 Áudio";
  if (m.documentMessage) {
    const cap = m.documentMessage.caption;
    return `📎 ${m.documentMessage.fileName ?? "Documento"}${cap ? " — " + cap : ""}`;
  }
  if (m.stickerMessage) return "🌟 Figurinha";
  if (m.locationMessage || m.liveLocationMessage) return "📍 Localização";
  if (m.contactMessage) return `👤 ${m.contactMessage.displayName ?? "Contato"}`;
  if (m.contactsArrayMessage) return "👤 Contatos";
  if (m.pollCreationMessage?.name) return `📊 Enquete: ${m.pollCreationMessage.name}`;
  if ((m as any).pollCreationMessageV3?.name) return `📊 Enquete: ${(m as any).pollCreationMessageV3.name}`;
  // Interactive replies carry their text in nested fields.
  if (m.buttonsResponseMessage?.selectedDisplayText) return m.buttonsResponseMessage.selectedDisplayText;
  if (m.listResponseMessage?.title) return m.listResponseMessage.title;
  if (m.templateButtonReplyMessage?.selectedDisplayText) return m.templateButtonReplyMessage.selectedDisplayText;
  if (m.reactionMessage) return "";
  return "";
}

// ── Classifica um jid como "não é um contato pessoal 1:1" — grupo de verdade
// (@g.us), canal/newsletter do WhatsApp (@lid ou @newsletter), ou — bug real
// visto em produção — um grupo/canal que o Baileys às vezes registra com o
// sufixo @s.whatsapp.net em vez do esperado. Nesse último caso não dá pra
// confiar no sufixo, então usa o tamanho do número: um telefone de verdade
// (padrão E.164) nunca passa de 15 dígitos — o id numérico de grupo/canal do
// WhatsApp tem 18. Sem essa checagem extra, essas conversas apareciam
// misturadas com contatos reais tanto na Caixa de Entrada quanto no painel
// de WhatsApp do Construtor Visual, e ainda disparavam o fluxo automático de
// vendas como se fossem um lead de verdade.
function ehConversaNaoPessoal(jid: string): boolean {
  if (jid.endsWith("@g.us") || jid.endsWith("@newsletter")) return true;
  // @lid NÃO entra aqui: é o endereço de privacidade que o WhatsApp usa pra
  // contato PESSOAL de verdade (o número gigante não é o telefone real, mas
  // a pessoa por trás é real — ver jidCanonico/mesclarFantasmaNoCanonico
  // acima). Tratar @lid como grupo escondia contatos de verdade da Caixa de
  // Entrada — bug já corrigido aqui, não repetir.
  if (jid.endsWith("@s.whatsapp.net")) {
    const digits = jid.split("@")[0]?.split(":")[0] ?? "";
    if (digits.replace(/\D/g, "").length > 15) return true;
  }
  return false;
}

function displayNameFromJid(jid: string): string {
  if (jid.endsWith("@newsletter")) return "Canal";
  if (ehConversaNaoPessoal(jid)) return "Grupo";
  // @lid sem nome resolvido ainda: nunca mostra o número gigante como se
  // fosse um telefone (não é) — só quando o nome de verdade do contato
  // chegar (via pushName) é que isPlaceholderName deixa substituir isso.
  if (jid.endsWith("@lid")) return "Contato";
  const num = jid.split("@")[0]?.split(":")[0] ?? jid;
  return "+" + num;
}

// A name is a placeholder (not the real contact/group name) if it is empty,
// a raw phone number, or the generic "Grupo" fallback — safe to override.
function isPlaceholderName(name: string | null | undefined): boolean {
  return !name || name.startsWith("+") || name === "Grupo" || name === "Canal" || name === "Contato";
}

/**
 * Passa a agenda por todas as conversas que ainda mostram número ou rótulo
 * genérico. É chamada sempre que a agenda cresce — a lista de contatos chega
 * em vários pedaços, e cada pedaço pode batizar conversas que já existiam.
 *
 * Nunca sobrescreve nome de verdade: nome de grupo vem do assunto do grupo, e
 * um nome já resolvido não volta atrás.
 */
function aplicarAgendaNasConversas(): boolean {
  let mudou = false;
  for (const chat of chats.values()) {
    if (chat.isGroup || !isPlaceholderName(chat.name)) continue;
    const nome = agenda.nomeDe(chat.jid);
    if (nome && nome !== chat.name) {
      chat.name = nome;
      mudou = true;
    }
  }
  return mudou;
}

/** Registra contatos e, se algo novo entrou, rebatiza as conversas e salva. */
function absorverContatos(contatos: Array<Parameters<Agenda["registrar"]>[0] | null | undefined>): void {
  let mudou = false;
  for (const c of contatos) {
    if (c && agenda.registrar(c)) mudou = true;
  }
  if (mudou) {
    aplicarAgendaNasConversas();
    scheduleSave();
  }
}

// Human-readable sender label for a group participant.
function senderLabel(participant: string | null | undefined, pushName?: string | null): string {
  if (pushName) return pushName;
  if (!participant) return "Participante";
  return displayNameFromJid(participant);
}

function extFromMime(mime: string | null | undefined, fallback: string): string {
  const map: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "video/mp4": "mp4",
    "video/3gpp": "3gp",
    "video/quicktime": "mov",
    "video/webm": "webm",
  };
  return map[(mime ?? "").split(";")[0].trim().toLowerCase()] ?? fallback;
}

// Strip anything that isn't a safe filename char — prevents path traversal and
// keeps media namespaced per chat so IDs can't collide across conversations.
function safeKey(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, "_");
}
function mediaFilePath(jid: string, id: string, ext: string): string {
  return path.join(MEDIA_DIR, `${safeKey(jid)}__${safeKey(id)}.${safeKey(ext)}`);
}

// Download image/sticker media to disk so it can be served inline. Guarded so
// history sync doesn't fire duplicate downloads for the same message.
const downloadingMedia = new Set<string>();
async function downloadMedia(waMsg: proto.IWebMessageInfo, jid: string, id: string, ext: string): Promise<void> {
  const lockKey = `${jid}:${id}`;
  if (!sock || downloadingMedia.has(lockKey)) return;
  const file = mediaFilePath(jid, id, ext);
  try {
    await readFile(file);
    return; // already downloaded
  } catch { /* not on disk yet */ }
  downloadingMedia.add(lockKey);
  try {
    await mkdir(MEDIA_DIR, { recursive: true });
    const buf = (await downloadMediaMessage(
      waMsg as Parameters<typeof downloadMediaMessage>[0],
      "buffer",
      {},
      { logger: silentLogger, reuploadRequest: sock.updateMediaMessage.bind(sock) },
    )) as Buffer;
    await writeFile(file, buf);
  } catch {
    // Media may be expired/unavailable (common for old history) — ignore.
  } finally {
    downloadingMedia.delete(lockKey);
  }
}

function upsertMessage(jid: string, msg: WppMessage, opts: { incrementUnread?: boolean; name?: string } = {}) {
  const isGroup = ehConversaNaoPessoal(jid);
  let arr = messages.get(jid);
  if (!arr) { arr = []; messages.set(jid, arr); }
  if (arr.some((m) => m.id === msg.id)) return; // dedupe
  arr.push(msg);
  arr.sort((a, b) => a.ts - b.ts);
  if (arr.length > MAX_MSGS_PER_CHAT) arr.splice(0, arr.length - MAX_MSGS_PER_CHAT);

  // Quem manda no nome de conversa pessoal é a agenda: o pushName desta
  // mensagem já foi registrado nela antes de chegar aqui, então ela sabe
  // arbitrar entre "nome que você salvou" e "nome que a pessoa se deu" —
  // coisa que o encadeamento solto que existia aqui não sabia fazer.
  const daAgenda = isGroup ? null : agenda.nomeDe(jid);
  const existing = chats.get(jid);
  const chat: WppChat = existing ?? {
    jid,
    name: daAgenda || opts.name || displayNameFromJid(jid),
    isGroup,
    lastMessage: "",
    lastTs: 0,
    unread: 0,
  };
  chat.isGroup = isGroup; // reclassifica também numa conversa já existente (não só na criação)
  if (opts.name && (!existing || isPlaceholderName(existing.name))) chat.name = opts.name;
  // Conversa que já estava salva mostrando "+5531..." se conserta sozinha
  // assim que a agenda conhecer o número — sem esperar nova sincronização.
  if (daAgenda) chat.name = daAgenda;
  if (msg.ts >= chat.lastTs) {
    chat.lastTs = msg.ts;
    chat.lastMessage = msg.text || (msg.fromMe ? "Você:" : "");
  }
  if (opts.incrementUnread && !msg.fromMe) chat.unread = (chat.unread ?? 0) + 1;
  chats.set(jid, chat);

  // Trim to most recent chats.
  if (chats.size > MAX_CHATS) {
    const sorted = Array.from(chats.values()).sort((a, b) => b.lastTs - a.lastTs);
    for (const c of sorted.slice(MAX_CHATS)) { chats.delete(c.jid); messages.delete(c.jid); }
  }
  scheduleSave();
}

function ingestWAMessage(waMsg: proto.IWebMessageInfo, opts: { incrementUnread?: boolean; historico?: boolean } = {}) {
    const rawJid = waMsg.key?.remoteJid;
    if (!rawJid || rawJid === "status@broadcast") return;
    // Redireciona pra conversa já conhecida em @lid, se existir — evita criar
    // de novo a conversa fantasma (ver jidCanonico acima).
    const jid = jidCanonico(rawJid);

    // 1. Detecta mídia real ou miniatura embutida de links (jpegThumbnail)
    const um = unwrapMessage(waMsg.message);
    let mediaType: "image" | "sticker" | "video" | undefined;
    let mediaMime: string | undefined;
    let mediaExt: string | undefined;

    if (um?.imageMessage) {
        mediaType = "image";
        mediaMime = um.imageMessage.mimetype ?? "image/jpeg";
        mediaExt = extFromMime(mediaMime, "jpg");
    } else if (um?.stickerMessage) {
        mediaType = "sticker";
        mediaMime = um.stickerMessage.mimetype ?? "image/webp";
        mediaExt = extFromMime(mediaMime, "webp");
    } else if (um?.videoMessage) {
        mediaType = "video";
        mediaMime = um.videoMessage.mimetype ?? "video/mp4";
        mediaExt = extFromMime(mediaMime, "mp4");
    } else if (um?.documentMessage && um.documentMessage.mimetype?.startsWith("image/")) {
        mediaType = "image";
        mediaMime = um.documentMessage.mimetype;
        mediaExt = extFromMime(mediaMime, "jpg");
    } else {
        // Se for um link com miniatura embutida (Link Preview)
        const thumbnail = um?.extendedTextMessage?.jpegThumbnail || (um as any)?.jpegThumbnail;
        if (thumbnail) {
            mediaType = "image";
            mediaMime = "image/jpeg";
            mediaExt = "jpg";
        }
    }

    // 2. Extrai o texto da legenda ou mensagem
    const text = extractText(waMsg.message);

    // 3. A REGRA DE OURO: Só descarta se não tiver texto E nem mídia
    if (!text && !mediaType) return;

    // 4. Continua o processamento normal da mensagem
    const id = waMsg.key?.id ?? String(Date.now());
    const fromMe = !!waMsg.key?.fromMe;
    const rawTs: any = waMsg.messageTimestamp;
    const tsSec = typeof rawTs === "object" && rawTs !== null && typeof rawTs.toNumber === "function"
        ? rawTs.toNumber()
        : Number(rawTs ?? 0);
    const ts = tsSec > 0 ? tsSec * 1000 : Date.now();
    const isGroup = ehConversaNaoPessoal(jid);
    const name = !fromMe && !isGroup ? (waMsg.pushName ?? undefined) : undefined;
    // O pushName é o nome que a PESSOA se deu. Vai pra agenda como fonte
    // "perfil": serve enquanto não houver nada melhor, e perde na hora em que
    // o nome salvo na sua agenda chegar.
    if (name) agenda.registrarNome(jid, name, "perfil");
    const sender = isGroup && !fromMe ? senderLabel(waMsg.key?.participant, waMsg.pushName) : undefined;

    upsertMessage(jid, { id, fromMe, text, ts, sender, mediaType, mediaExt, mediaMime }, { incrementUnread: opts.incrementUnread, name });

    if (mediaType && mediaExt) {
        const thumbnail = um?.extendedTextMessage?.jpegThumbnail || (um as any)?.jpegThumbnail;
        if (thumbnail) {
            // Chama a função oficial do sistema para gerar o caminho exato
            const file = mediaFilePath(jid, id, mediaExt);
            const fs = require("fs");
            const path = require("path");
            
            // Cria a pasta se não existir e salva a miniatura
            fs.mkdirSync(path.dirname(file), { recursive: true });
            if (Buffer.isBuffer(thumbnail)) {
                fs.writeFileSync(file, thumbnail);
            } else {
                fs.writeFileSync(file, Buffer.from(thumbnail, "base64"));
            }
        } else {
            // Fotos normais da galeria seguem o fluxo padrão
            void downloadMedia(waMsg, jid, id, mediaExt);
        }
    }

    // 5. Avisa quem estiver inscrito (hoje: o motor do Construtor Visual de
    // Funil) — só mensagem de texto real, recebida (não enviada por nós),
    // fora de grupo. Cada handler roda isolado: um erro num não derruba os
    // outros nem a ingestão normal da mensagem acima.
    if (!opts.historico && !fromMe && !isGroup && text && inboundTextHandlers.length > 0) {
        void dispararHandlersInbound(jid, waMsg, text);
    }
    // 6. O aviso no celular: a mensagem nova ao vivo (incrementUnread), com texto ou mídia.
    if (!opts.historico && opts.incrementUnread && !fromMe && !isGroup && inboundAvisoHandlers.length > 0) {
        void dispararAvisoInbound(jid, waMsg, text ?? "", mediaType ?? null);
    }
}

// Contatos endereçados por @lid (WhatsApp esconde o número real por
// privacidade) trazem o número de telefone verdadeiro em key.remoteJidAlt —
// o próprio Baileys já resolve isso ao decodificar a mensagem, na maioria dos
// casos. Quando esse campo não vem preenchido (acontece — depende do que o
// servidor do WhatsApp mandou junto daquela mensagem específica), caímos pro
// mapeamento persistente que o próprio Baileys mantém internamente
// (signalRepository.lidMapping) como segunda tentativa. Sem nenhum dos dois,
// o "telefone" extraído do @lid é um ID interno do WhatsApp, nunca bate com
// o telefone salvo no lead, e a automação nunca reconhece a resposta de quem
// usa @lid (uma fração grande dos contatos reais).
async function telefoneDaConversa(jid: string, waMsg: proto.IWebMessageInfo): Promise<string> {
    let jidParaTelefone = jid;
    if (jid.endsWith("@lid")) {
        const remoteJidAlt = (waMsg.key as { remoteJidAlt?: string } | undefined)?.remoteJidAlt;
        if (remoteJidAlt) {
            jidParaTelefone = remoteJidAlt;
        } else if (sock) {
            try {
                const pn = await sock.signalRepository.lidMapping.getPNForLID(jid);
                if (pn) jidParaTelefone = pn;
            } catch (err) {
                logger.warn({ err, jid }, "[whatsapp] falha ao resolver telefone real por trás do @lid (fallback via lidMapping)");
            }
        }
    }
    return jidParaTelefone.split("@")[0]?.split(":")[0] ?? "";
}
async function dispararHandlersInbound(jid: string, waMsg: proto.IWebMessageInfo, text: string): Promise<void> {
    const telefoneDigits = await telefoneDaConversa(jid, waMsg);
    if (!telefoneDigits) return;
    for (const handler of inboundTextHandlers) {
        try {
            handler(ownerId, telefoneDigits, text, waMsg.pushName ?? undefined);
        } catch (err) {
            logger.error({ err }, "Falha num handler de mensagem inbound do WhatsApp");
        }
    }
}
async function dispararAvisoInbound(jid: string, waMsg: proto.IWebMessageInfo, text: string, midia: string | null): Promise<void> {
    try {
        const telefoneDigits = await telefoneDaConversa(jid, waMsg);
        if (!telefoneDigits) return;
        for (const handler of inboundAvisoHandlers) handler(ownerId, telefoneDigits, text, midia, waMsg.pushName ?? undefined, jid);
    } catch (err) {
        logger.warn({ msg: (err as Error)?.message }, "[whatsapp] o aviso no celular desta mensagem falhou");
    }
}
// ── Group name resolution ──────────────────────────────────────────
const resolvingGroups = new Set<string>();
async function resolveGroupName(jid: string): Promise<void> {
  if (!sock || !jid.endsWith("@g.us")) return;
  const chat = chats.get(jid);
  if (!chat || !isPlaceholderName(chat.name)) return;
  if (resolvingGroups.has(jid)) return;
  resolvingGroups.add(jid);
  try {
    const meta = await sock.groupMetadata(jid);
    if (meta?.subject) {
      const c = chats.get(jid);
      if (c) { c.name = meta.subject; scheduleSave(); }
    }
  } catch {
    // Group not accessible / not connected — ignore.
  } finally {
    resolvingGroups.delete(jid);
  }
}

// ── Profile photo resolution ───────────────────────────────────────
const resolvingAvatars = new Set<string>();
async function resolveAvatar(jid: string): Promise<void> {
  if (!sock) return;
  const chat = chats.get(jid);
  if (!chat || chat.avatar !== undefined) return; // undefined = not tried yet
  if (resolvingAvatars.has(jid)) return;
  resolvingAvatars.add(jid);
  try {
    const url = await sock.profilePictureUrl(jid, "image");
    const c = chats.get(jid);
    if (c) { c.avatar = url ?? ""; scheduleSave(); }
  } catch {
    // No picture / private / not accessible — mark as resolved-empty so we don't retry endlessly.
    const c = chats.get(jid);
    if (c) { c.avatar = ""; scheduleSave(); }
  } finally {
    resolvingAvatars.delete(jid);
  }
}

// ── Rede de segurança do nome ──────────────────────────────────────
//
// Sobra o caso da conversa antiga que já está salva com número cru e cujo par
// @lid ↔ telefone nunca chegou por evento. O Baileys mantém essa tradução
// internamente; aqui a gente pergunta a ele, de uma vez por conversa, e deixa
// a agenda concluir o resto.
const resolvendoVinculo = new Set<string>();
async function resolverNomePorVinculo(jid: string): Promise<void> {
  if (!sock || resolvendoVinculo.has(jid)) return;
  const mapping = sock.signalRepository?.lidMapping;
  if (!mapping) return;
  resolvendoVinculo.add(jid);
  try {
    if (jid.endsWith("@lid")) {
      const pn = await mapping.getPNForLID(jid);
      if (pn) agenda.vincular(pn, jid);
    } else if (jid.endsWith("@s.whatsapp.net")) {
      const lid = await mapping.getLIDForPN(jid);
      if (lid) agenda.vincular(jid, lid);
    }
    if (aplicarAgendaNasConversas()) scheduleSave();
  } catch (err) {
    logger.warn({ err, jid }, "[whatsapp] falha ao resolver o par @lid ↔ telefone para achar o nome");
  } finally {
    // Não libera: uma conversa sem tradução não vai ganhar uma na próxima
    // chamada, e a Caixa de Entrada recarrega de minuto em minuto.
  }
}

// ── Ressincronizar a lista de contatos ─────────────────────────────
//
// ISTO É O CORAÇÃO DA CORREÇÃO, e vale o comentário longo.
//
// O nome que você salvou na sua agenda NÃO chega junto com as mensagens nem
// com o histórico de conversas. Ele chega uma única vez, no pareamento, pelo
// "app state sync" — o mesmo canal que sincroniza conversa fixada, silenciada
// e arquivada. Cada coleção desse canal tem um marcador de versão gravado em
// .wpp-session; nas conexões seguintes o WhatsApp manda só o que mudou desde
// aquele marcador. Se nada mudou, não vem nada.
//
// Ou seja: a lista de contatos já foi entregue, e o código antigo — que
// procurava a conversa pelo id do contato e desistia se não achasse — jogou
// tudo fora. Reiniciar o servidor não traz de volta, porque do ponto de vista
// do WhatsApp você já recebeu.
//
// A saída é apagar o marcador de versão da coleção que carrega os contatos
// (critical_unblock_low) e pedir a sincronização de novo: sem marcador, o
// WhatsApp devolve o retrato COMPLETO, e a agenda se enche de uma vez.
//
// O que isto NÃO faz: não mexe nas credenciais (creds.json fica intacto, não
// pede QR), não manda mensagem nenhuma e não aciona o funil — a automação só
// reage a "messages.upsert", e aqui não passa mensagem.
const COLECOES_DE_CONTATO = ["critical_unblock_low", "regular_low"] as const;

async function ressincronizarAgenda(): Promise<{ ok: boolean; motivo?: string; contatos: number }> {
  if (!sock || state.status !== "connected") {
    return { ok: false, motivo: "WhatsApp não está conectado", contatos: agenda.tamanho };
  }
  if (!authStateAtual) {
    return { ok: false, motivo: "sessão sem estado de autenticação carregado", contatos: agenda.tamanho };
  }
  const antes = agenda.tamanho;
  try {
    // Apagar o marcador = "nunca sincronizei isto" = manda o retrato inteiro.
    await authStateAtual.keys.set({
      "app-state-sync-version": Object.fromEntries(COLECOES_DE_CONTATO.map((c) => [c, null])) as any,
    });
    await sock.resyncAppState(COLECOES_DE_CONTATO, false);
  } catch (err) {
    logger.error({ err }, "[whatsapp] falha ao ressincronizar a lista de contatos");
    return { ok: false, motivo: err instanceof Error ? err.message : String(err), contatos: agenda.tamanho };
  }
  const daAgenda = agenda.tamanhoPorFonte("agenda");
  if (daAgenda > 0) agendaSincronizadaEm = Date.now();
  aplicarAgendaNasConversas();
  await persistStore();
  logger.info(
    { antes, total: agenda.tamanho, nomesSalvosPorVoce: daAgenda },
    "[whatsapp] RESSINCRONIZAÇÃO DA AGENDA concluída",
  );
  return { ok: daAgenda > 0, motivo: daAgenda > 0 ? undefined : "o WhatsApp não devolveu nenhum nome de agenda", contatos: daAgenda };
}

/**
 * O nome que este número tem na sua agenda do WhatsApp, se houver.
 *
 * Existe para o CRM: o lead criado sozinho por uma mensagem nova nascia com o
 * nome de perfil (pushName) ou com "Novo contato". Se o número já está salvo
 * no seu celular, o nome que VOCÊ deu é melhor que os dois.
 *
 * Aceita só dígitos ("5531998718555") ou um JID completo.
 */
function nomeNaAgendaWpp(telefoneOuJid: string): string | null {
  const bruto = (telefoneOuJid ?? "").trim();
  if (!bruto) return null;
  const jid = bruto.includes("@") ? bruto : `${bruto.replace(/\D/g, "")}@s.whatsapp.net`;
  return agenda.nomeDe(jid);
}

// ── Public store accessors ─────────────────────────────────────────
function getWppChats(): WppChat[] {
  // Lazily fetch real subjects for any group still showing a placeholder name,
  // and profile photos for any chat not yet resolved.
  for (const c of chats.values()) {
    if (c.isGroup && isPlaceholderName(c.name)) void resolveGroupName(c.jid);
    if (!c.isGroup && isPlaceholderName(c.name)) void resolverNomePorVinculo(c.jid);
    if (c.avatar === undefined) void resolveAvatar(c.jid);
  }
  return Array.from(chats.values()).sort((a, b) => b.lastTs - a.lastTs);
}

function getWppMessages(jid: string): WppMessage[] {
  return (messages.get(jid) ?? []).slice();
}

function markWppChatRead(jid: string): void {
  const chat = chats.get(jid);
  if (chat && chat.unread) { chat.unread = 0; scheduleSave(); }
}

// Resolve the on-disk media file for a stored message, so a route can stream it.
function getWppMediaInfo(jid: string, id: string): { path: string; mime: string } | null {
  const arr = messages.get(jid);
  if (!arr) return null;
  const m = arr.find((x) => x.id === id);
  if (!m || !m.mediaExt) return null;
  return { path: mediaFilePath(jid, id, m.mediaExt), mime: m.mediaMime ?? "application/octet-stream" };
}

// ── Session lifecycle ──────────────────────────────────────────────
async function startWppSession(naTela = false): Promise<WppState> {
  if (naTela) pedidoNaTelaEm = Date.now();
  if (!souDono()) {
    state.lastError = AVISO_TROCANDO_DE_PROCESSO;
    return getWppState();
  }
  if (state.status === "connected") return getWppState();
  const travouFazTempo = state.status === "connecting" && Date.now() - lastAttemptAt > STUCK_TIMEOUT_MS;
  if (!travouFazTempo && (starting || state.status === "connecting" || state.status === "qr")) {
    return getWppState();
  }
  starting = true;
  state.status = "connecting";
  state.qr = null;
  lastAttemptAt = Date.now();
  const myGen = ++generation;
  debugLog("startWppSession: iniciando tentativa de conexão, generation=" + myGen);
  state.lastError = null;

  try {
    debugLog("try iniciado, generation=" + myGen);
    await loadStore();
    debugLog("loadStore concluído");
    const { state: authState, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
    authStateAtual = authState;
    debugLog("useMultiFileAuthState concluído");

    // A disconnect/newer start may have happened while awaiting auth state.
    if (myGen !== generation) return getWppState();

    const versao = await versaoAtualDoWeb();
    if (myGen !== generation) return getWppState();
    const currentSock = makeWASocket({
      auth: authState,
      logger: silentLogger,
      ...(versao ? { version: versao } : {}),
      // Um navegador que o WhatsApp reconhece (antes: "B2B APP / Chrome / 1.0").
      browser: Browsers.macOS("Desktop"),
      markOnlineOnConnect: false,
      syncFullHistory: true,
    });
    sock = currentSock;
    debugLog("makeWASocket criado com sucesso, socket atribuído");

    // As credenciais só são gravadas pelo dono: um processo que perdeu a vez
    // não escreve por cima do que o dono novo já gravou.
    currentSock.ev.on("creds.update", () => {
      if (!souDono()) return;
      saveCreds().catch((err: unknown) => logger.error({ err }, "[whatsapp] não consegui gravar as credenciais"));
    });

    currentSock.ev.on("connection.update", (update) => {
      // Ignore events from a socket that has been superseded or torn down.
      if (myGen !== generation || sock !== currentSock) return;

      const { connection, lastDisconnect, qr } = update;
      debugLog(`connection.update: connection=${connection} temQr=${!!qr} erro=${(lastDisconnect?.error as any)?.message ?? "nenhum"}`);

      if (qr) {
        state.status = "qr";
        QRCode.toDataURL(qr, { margin: 1, width: 220 })
          .then((dataUrl) => { if (myGen === generation) state.qr = dataUrl; })
          .catch((err: unknown) => { logger.error({ err }, "Erro ao gerar QR data URL"); });
      }

      if (connection === "open") {
        jaConectou = true;
        quedasSeguidas = 0;
        state.status = "connected";
        state.qr = null;
        state.number = currentSock.user?.id?.split(":")[0]?.split("@")[0] ?? null;
        state.name = currentSock.user?.name ?? null;
        logger.info({ number: state.number }, "WhatsApp Web conectado");

        // Nunca puxamos a lista de contatos por inteiro nesta sessão? Puxa
        // agora, uma vez. Numa sessão pareada antes deste código existir, ela
        // foi entregue e descartada — sem isto, só desparear traria de volta.
        //
        // O que se mede aqui é quantos nomes vieram da SUA agenda, não o
        // tamanho total: o replay do histórico enche a agenda de nome de
        // perfil (pushName) de todo mundo que já te escreveu, e medir o total
        // fazia esta condição ser falsa sempre — foi o que aconteceu.
        const jaTem = agenda.tamanhoPorFonte("agenda");
        logger.info(
          { agendaSincronizadaEm, nomesSalvosPorVoce: jaTem, totalNaAgenda: agenda.tamanho },
          "[whatsapp] AGENDA: avaliando se precisa puxar a lista de contatos",
        );
        if (!agendaSincronizadaEm && jaTem === 0 && !jaTenteiRessincronizar) {
          jaTenteiRessincronizar = true;
          logger.info("[whatsapp] AGENDA: vou puxar a lista de contatos em 4s");
          setTimeout(() => {
            void ressincronizarAgenda().then((r) => {
              if (!r.ok) logger.warn({ motivo: r.motivo }, "[whatsapp] AGENDA: não deu certo");
            });
          }, 4000); // deixa a sincronização normal da conexão terminar antes
        } else {
          logger.info("[whatsapp] AGENDA: não vou puxar (já tenho nomes ou já puxei antes)");
        }
      }

      if (connection === "close") {
        const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        const decisao = decisaoAoCair(statusCode, quedasSeguidas);

        if (decisao.acao === "limpar") {
          logger.info("WhatsApp Web deslogado (loggedOut) — limpando sessão");
          quedasSeguidas = 0;
          const apagando = rm(SESSION_DIR, { recursive: true, force: true }).catch(() => {});
          clearStore();
          reset();
          // melhorias-95: quem acabou de clicar em "Gerar QR" ganha um QR novo sozinho (com a pasta já limpa);
          // na retomada do arranque, a tela avisa quando a pessoa abrir.
          const qrNovo = qrNovoAposDeslogar(pedidoNaTelaEm, Date.now());
          pedidoNaTelaEm = 0;
          state.lastError = qrNovo ? null : AVISO_DESLOGADO;
          const genAgora = generation;
          if (qrNovo) {
            state.status = "connecting";
            void apagando.then(() => {
              if (generation !== genAgora) return;
              state.status = "disconnected";
              logger.info("[whatsapp] o WhatsApp recusou a sessão guardada — gerando um QR novo para quem pediu");
              reconectarSePuder().catch((err) => logger.error({ err }, "Falha ao gerar o QR novo"));
            });
          }
        } else if (statusCode === 440 && decisao.acao === "reconectar") {
          // A mesma sessão abriu em outro processo (o deploy roda a versão
          // nova e a velha juntas por alguns segundos, com a mesma pasta). Em
          // vez de derrubar a outra de volta, espera — ver whatsapp-pasta.ts.
          logger.warn({ statusCode, esperaMs: decisao.esperaMs }, "WhatsApp Web: a sessão foi aberta em outro processo — espero antes de reconectar");
          reset();
          state.lastError = "A conexão foi assumida por outro servidor do JOE com a mesma sessão. Tento de novo em instantes.";
          const genAgora = generation;
          setTimeout(() => {
            if (generation !== genAgora || state.status !== "disconnected") return;
            reconectarSePuder().catch((err) => logger.error({ err }, "Falha ao reconectar WhatsApp"));
          }, decisao.esperaMs).unref?.();
        } else if (decisao.acao === "parar") {
          // Issue #6: parou de tentar. A tela mostra o aviso com o código; "Tentar de novo" recomeça do zero.
          quedasSeguidas = 0;
          reset();
          state.lastError = avisoQrRecusado(statusCode);
          logger.warn({ statusCode, empresa: ownerId }, `WhatsApp Web recusou a conexão ${QUEDAS_ATE_PARAR} vezes seguidas (código ${statusCode ?? "?"}) — parei de tentar`);
        } else {
          quedasSeguidas++;
          reset();
          if (decisao.esperaMs <= 0) {
            logger.warn({ statusCode }, `WhatsApp Web caiu (código ${statusCode ?? "?"}) — reconectando`);
            // Attempt reconnect using persisted creds.
            reconectarSePuder().catch((err) => logger.error({ err }, "Falha ao reconectar WhatsApp"));
          } else {
            // Caiu de novo sem chegar a abrir: espera antes de tentar (a rede ou
            // o WhatsApp fora do ar não viram centenas de tentativas por minuto).
            logger.warn({ statusCode, esperaMs: decisao.esperaMs, quedasSeguidas }, `WhatsApp Web caiu de novo (código ${statusCode ?? "?"}, ${quedasSeguidas}ª seguida) — espero antes de reconectar`);
            const genAgora = generation;
            setTimeout(() => {
              if (generation !== genAgora || state.status !== "disconnected") return;
              reconectarSePuder().catch((err) => logger.error({ err }, "Falha ao reconectar WhatsApp"));
            }, decisao.esperaMs).unref?.();
          }
        }
      }
    });

    // Live incoming/outgoing messages.
    currentSock.ev.on("messages.upsert", (ev) => {
      if (myGen !== generation || sock !== currentSock) return;
      const notify = ev.type === "notify";
      for (const m of ev.messages) {
        ingestWAMessage(m, { incrementUnread: notify });
      }
      // O batimento do recebimento (Command Center): uma mensagem nova de
      // alguém, não o eco das nossas nem a sincronização do histórico.
      if (notify && ev.messages.some((m) => !m.key?.fromMe)) bater("whatsapp_recebe");
    });

    // ── Nomes de contato ────────────────────────────────────────────────
    //
    // Tudo vai pra agenda, e é a agenda que batiza as conversas. A versão
    // anterior procurava a conversa por `contato.id` e desistia se não
    // achasse — e não achava quase nunca, por duas razões:
    //
    //   · esta lista chega na CONEXÃO, antes das conversas existirem;
    //   · o contato vem identificado em @lid e a conversa está salva em
    //     @s.whatsapp.net (ou o contrário).
    //
    // Era esse o motivo de contatos salvos no seu celular aparecerem como
    // número cru na Caixa de Entrada.
    currentSock.ev.on("contacts.upsert", (c) => { if (myGen === generation) absorverContatos(c); });
    currentSock.ev.on("contacts.update", (c) => { if (myGen === generation) absorverContatos(c); });

    // Conversa também carrega nome (principalmente as arquivadas e as que
    // você nunca abriu no celular).
    const absorverConversas = (lista: Array<{ id?: string | null; name?: string | null } | null>) => {
      absorverContatos((lista ?? []).map((c) => (c?.id && c.name ? { id: c.id, name: c.name } : null)));
    };
    currentSock.ev.on("chats.upsert", (c) => { if (myGen === generation) absorverConversas(c); });
    currentSock.ev.on("chats.update", (c) => { if (myGen === generation) absorverConversas(c as any); });

    // O WhatsApp avisa qual @lid corresponde a qual telefone. Guardar esse par
    // é o que faz o nome salvo num espaço de endereço valer no outro.
    currentSock.ev.on("lid-mapping.update", (m) => {
      if (myGen !== generation || !m) return;
      agenda.vincular(m.pn, m.lid);
      if (aplicarAgendaNasConversas()) scheduleSave();
    });

    // Group subjects (names).
    const applyGroups = (groups: Array<{ id?: string | null; subject?: string | null }>) => {
      for (const g of groups) {
        if (!g?.id || !g.subject) continue;
        const chat = chats.get(g.id);
        if (chat) { chat.name = g.subject; scheduleSave(); }
      }
    };
    currentSock.ev.on("groups.upsert", (g) => { if (myGen === generation) applyGroups(g); });
    currentSock.ev.on("groups.update", (g) => { if (myGen === generation) applyGroups(g as any); });

    // Initial history sync (previous chats/messages).
    currentSock.ev.on("messaging-history.set", (ev) => {
      if (myGen !== generation || sock !== currentSock) return;
      const { chats: histChats, contacts, messages: histMsgs, lidPnMappings } = ev as any;

      // Os pares @lid ↔ telefone vêm primeiro: com eles na mão, o nome de um
      // espaço de endereço já vale no outro quando os contatos entrarem.
      for (const m of lidPnMappings ?? []) agenda.vincular(m?.pn, m?.lid);
      // A agenda recebe o lote inteiro ANTES das mensagens serem ingeridas,
      // pra conversa nenhuma nascer com número cru e depender de correção
      // depois.
      absorverContatos(contacts ?? []);
      absorverContatos((histChats ?? []).map((c: any) => (c?.id && c.name ? { id: c.id, name: c.name } : null)));

      for (const m of histMsgs ?? []) {
        // historico:true — mensagens antigas replayadas pelo WhatsApp toda vez
        // que a sessão reconecta. Nunca deve acionar a automação/funil (senão
        // o bot manda mensagem sozinho pra gente de conversas de meses atrás
        // a cada restart do backend).
        ingestWAMessage(m, { incrementUnread: false, historico: true });
      }
      // Os pedaços do histórico chegam fora de ordem: o lote de contatos pode
      // vir antes ou depois do lote de conversas. Varrer de novo ao fim de
      // cada pedaço é o que torna a ordem irrelevante.
      aplicarAgendaNasConversas();
      scheduleSave();
    });
  } catch (err) {
    debugLog(`ERRO no startWppSession: ${err instanceof Error ? err.stack : String(err)}`);
    state.lastError = err instanceof Error ? err.message : String(err);
    logger.error({ err }, "Erro ao iniciar sessão WhatsApp Web");
    if (myGen === generation) reset();
  } finally {
    starting = false;
  }

  return getWppState();
}

// Auto-reconnect on server startup: only when a paired session already exists
// on disk. This avoids spinning up a socket (and QR flow) for a fresh install,
// but ensures scheduled/automated sends work right after a restart without a
// user re-opening the WhatsApp tab.
// Retoma ESTA empresa, se ela tiver credenciais salvas em disco.
async function resumeWppSession(): Promise<void> {
  let creds: unknown = null;
  try {
    const raw = await readFile(CREDS_FILE, "utf8");
    creds = JSON.parse(raw);
  } catch {
    return; // No saved creds — nothing to resume.
  }
  // melhorias-95: pareada = tem `me` (o QR não marca `registered`; ver credsPareadas).
  if (!credsPareadas(creds)) {
    return; // Creds exist but the session was never paired.
  }
  logger.info("Retomando sessão WhatsApp Web a partir de credenciais salvas");
  try {
    await startWppSession();
  } catch (err) {
    logger.error({ err }, "Falha ao retomar sessão WhatsApp Web no startup");
  }
}

// Esta empresa tem WhatsApp de verdade? Conectada agora, conectada antes neste
// processo, ou com credenciais pareadas em disco (a mesma regra da retomada no
// arranque). Uma entrada criada só porque alguém PERGUNTOU o estado — o Painel
// confere se o WhatsApp está ligado, a aba WhatsApp pede o status — não é
// sessão: contá-la fazia o Command Center dizer "0 de 1 empresa conectada,
// precisa ler o QR code de novo" para quem nunca conectou nada.
function estaPareada(): boolean {
  if (state.status === "connected" || jaConectou) return true;
  try {
    return credsPareadas(JSON.parse(readFileSync(CREDS_FILE, "utf8")));
  } catch {
    return false;
  }
}

async function disconnectWppSession(): Promise<void> {
  // Desconectar apaga as credenciais do disco: só o dono, que tem a conexão na mão.
  if (!souDono()) throw new Error(AVISO_TROCANDO_DE_PROCESSO);
  // Desconectar de propósito não é "caiu".
  jaConectou = false;
  // Invalidate any in-flight start and its pending async events.
  generation++;
  const current = sock;
  try {
    if (current) {
      await current.logout().catch(() => {});
    }
  } finally {
    await rm(SESSION_DIR, { recursive: true, force: true }).catch(() => {});
    clearStore();
    reset();
  }
}

// Este processo deixou de ser o dono (lib/processos.ts): fecha a conexão SEM
// deslogar — o aparelho continua pareado, e o dono novo reconecta com as
// mesmas credenciais. `salvar`: ainda com a vez na mão, grava as conversas
// antes de fechar; sem ela, não grava nada (o dono novo já pode ter gravado).
async function largar(salvar: boolean): Promise<void> {
  generation++; // eventos atrasados desta conexão não mexem em mais nada
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (salvar) await persistStore();
  const atual = sock;
  try { atual?.end(undefined); } catch { /* já fechada */ }
  reset();
}

// ── Sending ────────────────────────────────────────────────────────
function toJid(to: string): string {
  if (to.includes("@")) return jidNormalizedUser(to);
  let digits = String(to).replace(/\D/g, "");
  // Assume Brazil (+55) when no country code is present.
  if (digits.length <= 11) digits = "55" + digits;
  return digits + "@s.whatsapp.net";
}

// Issue #6: o contato já mandou mensagem para a empresa por este QR? (o lembrete
// automático pelo QR só vai para quem já conversou). Procura pelo chat do
// número (o JID do telefone) e pelos 8 últimos dígitos de qualquer conversa.
// Revisão do #32: toda reconexão automática confere o plano de novo — quem
// passou para Pro ou Scale não volta a abrir o QR sozinho.
async function reconectarSePuder(): Promise<WppState> {
  if (!(await qrNoPlano(ownerId))) {
    reset();
    state.lastError = "A conexão por QR não está disponível neste plano. Use a API oficial da Meta.";
    logger.info({ empresa: ownerId }, "[whatsapp] reconexão do QR cancelada: o plano usa só a API oficial");
    return getWppState();
  }
  return startWppSession();
}

function conversouCom(to: string): boolean {
  // Revisão do #32: casa pelo telefone canônico inteiro (país + DDD + número), nunca só pelo final.
  return conversouPeloTelefone(to, messages);
}

async function sendWppText(to: string, message: string): Promise<string> {
  if (!sock || state.status !== "connected") {
    throw new Error("Sessão WhatsApp Web não está conectada");
  }
  const jid = toJid(to);
  const result = await sock.sendMessage(jid, { text: message });
  const id = result?.key?.id ?? String(Date.now());
  // Record locally so it shows immediately in the inbox.
  upsertMessage(jid, { id, fromMe: true, text: message, ts: Date.now() });
  return id;
}

// Sends an image (e.g. the app logo) with the text as caption, so the logo
// appears ABOVE the content in the recipient's WhatsApp.
async function sendWppImage(
  to: string,
  imagePath: string,
  caption: string,
): Promise<string> {
  if (!sock || state.status !== "connected") {
    throw new Error("Sessão WhatsApp Web não está conectada");
  }
  const jid = toJid(to);
  const image = await readFile(imagePath);
  const result = await sock.sendMessage(jid, { image, caption });
  const id = result?.key?.id ?? String(Date.now());
  upsertMessage(jid, { id, fromMe: true, text: caption, ts: Date.now() });
  return id;
}
// O WhatsApp só reproduz nota de voz (ptt:true) quando o arquivo é OGG/Opus
// de verdade. O Baileys NÃO faz essa conversão sozinho — ele confia
// cegamente no mimetype informado e manda os bytes crus pro servidor do
// WhatsApp, que aceita sem reclamar. Resultado: um áudio gravado no
// navegador (webm/opus, formato padrão do MediaRecorder do Chrome/Edge)
// "envia" com sucesso (nenhum erro, nenhum log) mas chega mudo/quebrado pro
// destinatário. Aqui convertemos sempre pra OGG/Opus real com o ffmpeg
// (via ffmpeg-static, que já traz o binário embutido — não precisa instalar
// nada na máquina) antes de mandar.
// Qual ffmpeg usar. O ffmpeg-static traz o binário junto com o pacote, mas o
// bundle do esbuild não carrega binário nenhum: em produção o caminho que ele
// devolve aponta pra um node_modules que não existe, e o envio de áudio morre
// com "indisponível nesta plataforma" — sem ninguém entender por quê, já que
// local funciona.
//
// Ordem: FFMPEG_PATH (se alguém quiser mandar), depois o do pacote quando o
// arquivo realmente está lá, depois o ffmpeg do sistema (PATH). O terceiro é
// o que salva em servidor: quase toda imagem Linux tem ffmpeg instalado, e
// spawn("ffmpeg") encontra sozinho.
// Envia um áudio como mensagem de voz de verdade (bolha de voice note do
// WhatsApp, com ptt:true) — usado tanto pra 1ª abordagem do Funil de Vendas em
// canal "voz" quanto pro microfone do Modo Sombra. Aceita tanto uma gravação
// humana (upload/microfone) quanto o áudio sintetizado pelo JOE (TTS); pra
// quem recebe, os dois chegam como uma nota de voz normal.
async function sendWppAudio(
  to: string,
  audio: Buffer,
  mimetype = "audio/ogg; codecs=opus",
): Promise<string> {
  if (!sock || state.status !== "connected") {
    throw new Error("Sessão WhatsApp Web não está conectada");
  }
  const jid = toJid(to);
  let audioFinal = audio;
  let mimetypeFinal = mimetype;
  try {
    audioFinal = await transcodificarParaOggOpus(audio);
    mimetypeFinal = "audio/ogg; codecs=opus";
  } catch (err) {
    logger.warn({ err, mimetype }, "[whatsapp] falha ao transcodificar áudio pra OGG/Opus — enviando original (pode não tocar pro destinatário)");
  }
  const result = await sock.sendMessage(jid, { audio: audioFinal, mimetype: mimetypeFinal, ptt: true });
  const id = result?.key?.id ?? String(Date.now());
  upsertMessage(jid, { id, fromMe: true, text: "🎤 Áudio", ts: Date.now() });
  return id;
}

// Envia uma mensagem de opções (nó "sendButtons" do Construtor Visual de
// Funil). Botões interativos via WhatsApp Web NÃO são um recurso oficial —
// a Meta vem restringindo a renderização deles fora da Cloud API, e em builds
// recentes do app o envio "funciona" do lado do servidor (sock.sendMessage
// não lança erro) mas nada aparece pro lead — ele fica sem saber o que
// responder e o fluxo trava esperando uma escolha que ele nunca viu. Como
// não dá pra detectar essa falha silenciosa (o envio "deu certo" do ponto de
// vista do Baileys), paramos de depender do botão nativo: sempre mandamos o
// texto numerado como mensagem de verdade, que é garantido chegar e é nele
// que o motor confia pra casar a resposta do lead.
async function sendWppButtonsOuFallback(
  to: string,
  _texto: string,
  _opcoes: { id: string; label: string }[],
  textoFallbackNumerado: string,
): Promise<string> {
  return sendWppText(to, textoFallbackNumerado);
}

// Mostra "digitando..." ou "gravando áudio..." pro destinatário antes da mensagem
// chegar — chame isso pouco antes de sendWppText/sendWppImage pra um efeito humano.
// Baileys aceita: "composing" (digitando), "recording" (gravando áudio), "paused" (parou).
async function sendWppPresence(
  to: string,
  presence: "composing" | "recording" | "paused",
): Promise<void> {
  if (!sock || state.status !== "connected") {
    throw new Error("Sessão WhatsApp Web não está conectada");
  }
  const jid = toJid(to);
  await sock.sendPresenceUpdate(presence, jid);
}

  return {
    getWppState,
    conversouCom,
    isWppConnected,
    estaPareada,
    ressincronizarAgenda,
    nomeNaAgendaWpp,
    getWppChats,
    getWppMessages,
    markWppChatRead,
    getWppMediaInfo,
    startWppSession,
    resumeWppSession,
    disconnectWppSession,
    largar,
    sendWppText,
    sendWppImage,
    sendWppAudio,
    sendWppButtonsOuFallback,
    sendWppPresence,
  };
}

// ── O mapa de sessões ───────────────────────────────────────────────
// Uma entrada por empresa, criada na primeira vez que alguém dela mexe no
// WhatsApp. Sessão de empresa que nunca usou o recurso não ocupa nada.
const sessoes = new Map<number, ReturnType<typeof criarSessao>>();

function sessaoDe(ownerId: number): ReturnType<typeof criarSessao> {
  if (!Number.isInteger(ownerId) || ownerId <= 0) {
    // Programação defensiva com dente: um ownerId inválido chegando aqui
    // significa que alguma rota esqueceu de passar o dono, e o pior desfecho
    // possível seria cair numa sessão compartilhada em silêncio — exatamente o
    // bug que este arquivo existe para matar.
    throw new Error(`[whatsapp] ownerId inválido (${ownerId}) — nenhuma sessão pode ser aberta sem saber de qual empresa é.`);
  }
  let s = sessoes.get(ownerId);
  if (!s) { s = criarSessao(ownerId); sessoes.set(ownerId, s); }
  return s;
}

/** O estado de cada sessão deste processo, para a ponte publicar no banco (whatsapp-ponte.ts). */
export function estadosDasSessoes(): Array<{ empresa: number; estado: ReturnType<ReturnType<typeof criarSessao>["getWppState"]>; pareada: boolean }> {
  return Array.from(sessoes.entries()).map(([empresa, s]) => ({ empresa, estado: s.getWppState(), pareada: s.estaPareada() }));
}

// Num processo que não é o dono, o estado vem do banco: a ponte registra aqui
// a cópia dela (whatsapp-ponte.ts). Sem a ponte, o de sempre.
let estadoDeFora: ((ownerId: number) => { status: WppStatus; qr: string | null; number: string | null; name: string | null; lastError: string | null } | null) | null = null;
export function usarEstadoDeFora(f: NonNullable<typeof estadoDeFora>): void { estadoDeFora = f; }

/** Empresas com sessão viva neste processo — usado pelo arranque e pelos testes. */
export function empresasComSessao(): number[] {
  return Array.from(sessoes.keys());
}

/**
 * O WhatsApp das empresas, para o Command Center: só quem de fato pareou
 * (estaPareada), quem está conectado e quem caiu. Não cria sessão nenhuma —
 * percorre só as que já existem neste processo.
 */
export function retratoDoWhatsapp(): { pareadas: number[]; conectadas: number[]; caidas: number[] } {
  const pareadas: number[] = [], conectadas: number[] = [], caidas: number[] = [];
  for (const [id, s] of sessoes) {
    if (!s.estaPareada()) continue;
    pareadas.push(id);
    (s.isWppConnected() ? conectadas : caidas).push(id);
  }
  return { pareadas, conectadas, caidas };
}

/**
 * Este processo deixou de ser o dono do WhatsApp (lib/processos.ts): fecha a
 * conexão de todas as empresas, sem deslogar, e esquece as sessões — o dono
 * novo as retoma do disco. Devolve quantas fechou.
 */
export async function largarTodasAsSessoes(o: { salvar: boolean }): Promise<number> {
  const lista = [...sessoes.values()];
  sessoes.clear();
  await Promise.all(lista.map((s) => s.largar(o.salvar).catch((err: unknown) => {
    logger.warn({ msg: (err as Error)?.message }, "[whatsapp] uma sessão não fechou direito");
  })));
  if (lista.length) logger.info({ sessoes: lista.length, salvar: o.salvar }, "[whatsapp] conexões fechadas: outro processo cuida do WhatsApp agora");
  return lista.length;
}

// ── Retomar todas as empresas no arranque ───────────────────────────
//
// Antes havia uma sessão só, então o arranque era: "tem creds.json? conecta".
// Agora cada empresa tem a sua pasta, e o servidor precisa reconectar todas as
// que já estavam pareadas — senão os disparos agendados e o funil de quem não
// abrir a tela do WhatsApp depois do deploy simplesmente não acontecem, em
// silêncio.
//
// Descobre as empresas pelo DISCO, não pelo banco: quem tem credenciais
// gravadas é exatamente quem estava conectado. Uma pasta sem creds.json (ou
// com credenciais nunca pareadas) é pulada pela própria resumeWppSession.
export async function resumeWppSessions(): Promise<number[]> {
  const local = localDasSessoes();
  const pai = pastaParaListar(local);
  let donos: number[];

  try {
    donos = donosNaPasta(local, await readdir(pai));
  } catch (err) {
    logger.warn({ err, pai }, "[whatsapp] não consegui listar as pastas de sessão — nenhuma empresa será retomada");
    return [];
  }

  const retomadas: number[] = [];
  for (const dono of donos) {
    try {
      // Issue #6: plano sem QR (Pro, Scale) não retoma a sessão do QR; a tela pede a API oficial.
      // Revisão do #32: plano sem QR (Pro, Scale) não retoma em hipótese nenhuma, mesmo com a oficial ligada.
      if (!(await qrNoPlano(dono))) {
        logger.info({ dono }, "[whatsapp] sessão do QR não retomada: o plano usa só a API oficial");
        continue;
      }
      await sessaoDe(dono).resumeWppSession();
      if (sessaoDe(dono).getWppState().status !== "disconnected") retomadas.push(dono);
    } catch (err) {
      // Uma empresa com sessão quebrada não pode impedir as outras de subir.
      logger.error({ err, dono }, "[whatsapp] falha ao retomar a sessão de uma empresa");
    }
  }
  logger.info({ encontradas: donos.length, retomadas }, "[whatsapp] sessões retomadas no arranque");
  return retomadas;
}

// O conversor de áudio (o QR e a API oficial usam o mesmo).
function resolverFfmpeg(): string | null {
  const manual = process.env["FFMPEG_PATH"]?.trim();
  if (manual) return manual;
  if (ffmpegPath && existsSync(ffmpegPath as unknown as string)) return ffmpegPath as unknown as string;
  return "ffmpeg";
}

async function transcodificarParaOggOpus(buffer: Buffer): Promise<Buffer> {
  const binario = resolverFfmpeg();
  if (!binario) throw new Error("Nenhum ffmpeg disponível para converter o áudio.");
  return await new Promise<Buffer>((resolve, reject) => {
    const ff = spawn(binario, [
      "-hide_banner",
      "-loglevel", "error",
      "-i", "pipe:0",
      "-c:a", "libopus",
      "-ac", "1",
      "-ar", "48000",
      "-f", "ogg",
      "pipe:1",
    ]);
    const chunks: Buffer[] = [];
    let stderr = "";
    ff.stdout.on("data", (d: Buffer) => chunks.push(d));
    ff.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });
    // ENOENT aqui significa "não tem ffmpeg nenhum nesta máquina". Deixar o
    // erro cru subir daria "spawn ffmpeg ENOENT" no log do usuário, que não
    // diz o que fazer.
    ff.on("error", (err: NodeJS.ErrnoException) => {
      reject(err?.code === "ENOENT"
        ? new Error(`ffmpeg não encontrado (tentei "${binario}"). Instale o ffmpeg no servidor ou aponte FFMPEG_PATH para o binário.`)
        : err);
    });
    ff.on("close", (code) => {
      if (code === 0 && chunks.length > 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`ffmpeg saiu com código ${code}: ${stderr.slice(0, 500)}`));
    });
    ff.stdin.on("error", () => { /* evita crash se o processo já fechou o stdin */ });
    ff.stdin.write(buffer);
    ff.stdin.end();
  });
}

// ── Superfície pública ──────────────────────────────────────────────
// Cada uma delas é a mesma função de antes, agora endereçada à empresa certa.
//
// A API oficial da Meta (lib/whatsapp-oficial.ts) vem antes: com ela ligada,
// a empresa está conectada, as conversas saem do banco e todo envio vai pela
// Meta — de qualquer processo. Sem ela, tudo como antes (a sessão do QR).
export function getWppState(ownerId: number) {
  if (oficial.oficialAtiva(ownerId)) return { status: "connected" as WppStatus, qr: null, number: null, name: null, lastError: null, oficial: true };
  if (estadoDeFora && !souDono()) return estadoDeFora(ownerId) ?? { status: "disconnected" as WppStatus, qr: null, number: null, name: null, lastError: null };
  return sessaoDe(ownerId).getWppState();
}
export function isWppConnected(ownerId: number): boolean {
  if (oficial.oficialAtiva(ownerId)) return true;
  if (estadoDeFora && !souDono()) return estadoDeFora(ownerId)?.status === "connected";
  return sessaoDe(ownerId).isWppConnected();
}
/**
 * Um texto livre (o follow-up, por exemplo) sai agora pelo WhatsApp do JOE para esse número?
 * Pelo QR: se a sessão está conectada. Pela API oficial: só dentro da janela de 24 h — fora
 * dela a Meta só aceita um modelo aprovado, e o texto não chegaria ao cliente.
 */
export async function wppTextoLivre(ownerId: number, para: string): Promise<{ ok: true } | { ok: false; motivo: string }> {
  if (oficial.oficialAtiva(ownerId)) {
    if (await oficial.textoLivreAgora(ownerId, para)) return { ok: true };
    return { ok: false, motivo: "Pela API oficial, a Meta só deixa mandar esse texto até 24 h depois da última mensagem do cliente. Abra no seu WhatsApp para enviar (o texto vai pronto) e toque em \"Já enviei\"." };
  }
  if (isWppConnected(ownerId)) return { ok: true };
  return { ok: false, motivo: "O WhatsApp do JOE não está conectado agora. Abra no seu WhatsApp para enviar (o texto vai pronto) e toque em \"Já enviei\"." };
}
export function getWppChats(ownerId: number): WppChat[] | Promise<WppChat[]> {
  if (oficial.oficialAtiva(ownerId)) return oficial.conversas(ownerId);
  return sessaoDe(ownerId).getWppChats();
}
export function getWppMessages(ownerId: number, jid: string): WppMessage[] | Promise<WppMessage[]> {
  if (oficial.oficialAtiva(ownerId)) return oficial.mensagensDaConversa(ownerId, jid);
  return sessaoDe(ownerId).getWppMessages(jid);
}
export function markWppChatRead(ownerId: number, jid: string): void {
  if (oficial.oficialAtiva(ownerId)) { void oficial.marcarConversaLida(ownerId, jid).catch(() => undefined); return; }
  sessaoDe(ownerId).markWppChatRead(jid);
}
export function getWppMediaInfo(ownerId: number, jid: string, id: string) { return sessaoDe(ownerId).getWppMediaInfo(jid, id); }
export function nomeNaAgendaWpp(ownerId: number, telefoneOuJid: string): string | null {
  if (oficial.oficialAtiva(ownerId)) return null; // na oficial não há agenda do celular: o nome vem do perfil, no aviso
  return sessaoDe(ownerId).nomeNaAgendaWpp(telefoneOuJid);
}
export function ressincronizarAgenda(ownerId: number) { return sessaoDe(ownerId).ressincronizarAgenda(); }
// Revisão do #32: o QR não abre em plano sem QR (Pro, Scale), por caminho nenhum — nem com a oficial ligada.
export async function startWppSession(ownerId: number, naTela = false) {
  if (!(await qrNoPlano(ownerId))) {
    return { status: "disconnected", qr: null, number: null, name: null, lastError: "A conexão por QR não está disponível neste plano. Use a API oficial da Meta." } as ReturnType<ReturnType<typeof criarSessao>["getWppState"]>;
  }
  return sessaoDe(ownerId).startWppSession(naTela);
}
export function disconnectWppSession(ownerId: number) { return sessaoDe(ownerId).disconnectWppSession(); }
// ── Toda mensagem que sai passa por aqui ────────────────────────────────────
// O interruptor global do Command Center ("Envio pelo WhatsApp", lib/pausas.ts)
// e o batimento do envio. "Sessão não conectada" é da empresa (falta ler o QR),
// não do serviço: não acende a luz vermelha da plataforma.
async function comEnvio<T>(fazer: () => Promise<T>): Promise<T> {
  await exigirModuloLigado("whatsapp_envio");
  try {
    const r = await fazer();
    bater("whatsapp_envio");
    return r;
  } catch (err) {
    if (!/não está conectada/i.test((err as Error)?.message ?? "")) falhou("whatsapp_envio", err);
    throw err;
  }
}
// Pela oficial: o mesmo interruptor do Command Center; a luz vermelha da
// plataforma só acende quando a própria Meta não responde (um token vencido ou
// a janela de 24 h são da empresa, não do serviço).
async function comEnvioOficial<T>(fazer: () => Promise<T>): Promise<T> {
  await exigirModuloLigado("whatsapp_envio");
  try {
    const r = await fazer();
    bater("whatsapp_envio");
    return r;
  } catch (err) {
    if (err instanceof oficial.ErroDaMeta && err.status >= 500 && err.codigo === 0) falhou("whatsapp_envio", err);
    throw err;
  }
}
// Empresa de demonstração não manda WhatsApp para fora (lib/envio-demo.ts): o envio vira registro.
async function barrarDemo(ownerId: number, oque: string): Promise<boolean> {
  if (!(await empresaEhDemo(ownerId))) return false;
  await registrarSuprimido({ canal: "whatsapp", empresa: ownerId, motivo: "empresa_demo", resumo: oque, destinatarios: 1 });
  return true;
}
export async function sendWppText(ownerId: number, to: string, message: string) {
  if (await barrarDemo(ownerId, "mensagem de texto")) return undefined as never;
  await conferirEnvio({ empresa: ownerId, oficial: oficial.oficialAtiva(ownerId), jaConversou: () => sessaoDe(ownerId).conversouCom(String(to)) });
  if (oficial.oficialAtiva(ownerId)) return comEnvioOficial(() => oficial.enviarTexto(ownerId, to, message));
  return comEnvio(() => sessaoDe(ownerId).sendWppText(to, message));
}
export async function sendWppImage(ownerId: number, ...args: Parameters<ReturnType<typeof criarSessao>["sendWppImage"]>) {
  if (await barrarDemo(ownerId, "imagem")) return undefined as never;
  await conferirEnvio({ empresa: ownerId, oficial: oficial.oficialAtiva(ownerId), jaConversou: () => sessaoDe(ownerId).conversouCom(String(args[0])) });
  if (oficial.oficialAtiva(ownerId)) return comEnvioOficial(() => oficial.enviarImagem(ownerId, args[0], args[1], args[2]));
  return comEnvio(() => sessaoDe(ownerId).sendWppImage(...args));
}
export async function sendWppAudio(ownerId: number, ...args: Parameters<ReturnType<typeof criarSessao>["sendWppAudio"]>) {
  if (await barrarDemo(ownerId, "áudio")) return undefined as never;
  await conferirEnvio({ empresa: ownerId, oficial: oficial.oficialAtiva(ownerId), jaConversou: () => sessaoDe(ownerId).conversouCom(String(args[0])) });
  if (oficial.oficialAtiva(ownerId)) return comEnvioOficial(() => oficial.enviarAudio(ownerId, args[0], args[1], args[2]));
  return comEnvio(() => sessaoDe(ownerId).sendWppAudio(...args));
}
export async function sendWppButtonsOuFallback(ownerId: number, ...args: Parameters<ReturnType<typeof criarSessao>["sendWppButtonsOuFallback"]>) {
  if (await barrarDemo(ownerId, "botões")) return undefined as never;
  await conferirEnvio({ empresa: ownerId, oficial: oficial.oficialAtiva(ownerId), jaConversou: () => sessaoDe(ownerId).conversouCom(String(args[0])) });
  if (oficial.oficialAtiva(ownerId)) return comEnvioOficial(() => oficial.enviarBotoes(ownerId, args[0], args[1], args[2], args[3]));
  return comEnvio(() => sessaoDe(ownerId).sendWppButtonsOuFallback(...args));
}
export function sendWppPresence(ownerId: number, ...args: Parameters<ReturnType<typeof criarSessao>["sendWppPresence"]>) {
  if (oficial.oficialAtiva(ownerId)) return args[1] === "paused" ? Promise.resolve() : oficial.digitando(ownerId, args[0]);
  return sessaoDe(ownerId).sendWppPresence(...args);
}

// O que chega pela oficial vai para os mesmos ouvintes das mensagens do QR (o
// funil); o áudio que o navegador grava vira OGG/Opus pelo mesmo ffmpeg.
oficial.ligarOficial({
  entregar: (empresa, telefone, texto, nome) => {
    for (const handler of inboundTextHandlers) {
      try { handler(empresa, telefone, texto, nome); } catch (err) { logger.error({ err }, "Falha num handler de mensagem inbound do WhatsApp (oficial)"); }
    }
  },
  paraOggOpus: transcodificarParaOggOpus,
});
