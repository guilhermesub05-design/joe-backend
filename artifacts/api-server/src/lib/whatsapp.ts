import path from "node:path";
import { rm, readFile, writeFile, mkdir } from "node:fs/promises";
import { appendFileSync } from "node:fs";
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage,
  jidNormalizedUser,
  type WASocket,
  type proto,
} from "@whiskeysockets/baileys";
import QRCode from "qrcode";
import { logger } from "./logger";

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

const SESSION_DIR = path.join(process.cwd(), ".wpp-session");
const CREDS_FILE = path.join(SESSION_DIR, "creds.json");
const STORE_FILE = path.join(SESSION_DIR, "chats.json");
const MEDIA_DIR = path.join(SESSION_DIR, "media");
const MAX_MSGS_PER_CHAT = 80;
const MAX_CHATS = 300;

let sock: WASocket | null = null;
let starting = false;
let generation = 0; // bumped on every start/disconnect to invalidate stale async events
const state: WppState = { status: "disconnected", qr: null, number: null, name: null, lastError: null };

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

// Baileys expects a pino-like logger; a silent object satisfies it at runtime.
const silentLogger: any = {
  level: "silent",
  trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {},
  child() { return silentLogger; },
};

function reset() {
  sock = null;
  state.status = "disconnected";
  state.qr = null;
  state.number = null;
  state.name = null;
}

export function getWppState(): WppState {
  return { ...state };
}

export function isWppConnected(): boolean {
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

async function persistStore() {
  try {
    await mkdir(SESSION_DIR, { recursive: true });
    const data = {
      chats: Array.from(chats.values()),
      messages: Array.from(messages.entries()),
    };
    await writeFile(STORE_FILE, JSON.stringify(data), "utf8");
  } catch (err) {
    logger.error({ err }, "Falha ao persistir conversas WhatsApp");
  }
}

async function loadStore() {
  try {
    const raw = await readFile(STORE_FILE, "utf8");
    const data = JSON.parse(raw) as { chats: WppChat[]; messages: [string, WppMessage[]][] };
    chats.clear();
    messages.clear();
    for (const c of data.chats ?? []) chats.set(c.jid, c);
    for (const [jid, msgs] of data.messages ?? []) messages.set(jid, msgs);
  } catch {
    // No store yet — fine.
  }
}

function clearStore() {
  chats.clear();
  messages.clear();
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

function displayNameFromJid(jid: string): string {
  if (jid.endsWith("@g.us")) return "Grupo";
  const num = jid.split("@")[0]?.split(":")[0] ?? jid;
  return "+" + num;
}

// A name is a placeholder (not the real contact/group name) if it is empty,
// a raw phone number, or the generic "Grupo" fallback — safe to override.
function isPlaceholderName(name: string | null | undefined): boolean {
  return !name || name.startsWith("+") || name === "Grupo";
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
  const isGroup = jid.endsWith("@g.us");
  let arr = messages.get(jid);
  if (!arr) { arr = []; messages.set(jid, arr); }
  if (arr.some((m) => m.id === msg.id)) return; // dedupe
  arr.push(msg);
  arr.sort((a, b) => a.ts - b.ts);
  if (arr.length > MAX_MSGS_PER_CHAT) arr.splice(0, arr.length - MAX_MSGS_PER_CHAT);

  const existing = chats.get(jid);
  const chat: WppChat = existing ?? {
    jid,
    name: opts.name || displayNameFromJid(jid),
    isGroup,
    lastMessage: "",
    lastTs: 0,
    unread: 0,
  };
  if (opts.name && (!existing || isPlaceholderName(existing.name))) chat.name = opts.name;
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

function ingestWAMessage(waMsg: proto.IWebMessageInfo, opts: { incrementUnread?: boolean } = {}) {
  const jid = waMsg.key?.remoteJid;
  if (!jid || jid === "status@broadcast") return;
  const text = extractText(waMsg.message);
  if (!text) return; // skip protocol/empty messages
  const id = waMsg.key?.id ?? String(Date.now());
  const fromMe = !!waMsg.key?.fromMe;
  const rawTs: any = waMsg.messageTimestamp;
  // messageTimestamp is a number for live events but a Long-like object in history sync.
  const tsSec = typeof rawTs === "object" && rawTs !== null && typeof rawTs.toNumber === "function"
    ? rawTs.toNumber()
    : Number(rawTs ?? 0);
  const ts = tsSec > 0 ? tsSec * 1000 : Date.now();
  const isGroup = jid.endsWith("@g.us");
  // pushName is the chat name only for 1:1 chats. In groups it's the sender's
  // name, so it must NOT be used as the group's name — only as the message sender.
  const name = !fromMe && !isGroup ? (waMsg.pushName ?? undefined) : undefined;
  const sender = isGroup && !fromMe ? senderLabel(waMsg.key?.participant, waMsg.pushName) : undefined;

  // Detect inline media (images / stickers) and download it in the background.
  const um = unwrapMessage(waMsg.message);
  let mediaType: WppMessage["mediaType"];
  let mediaExt: string | undefined;
  let mediaMime: string | undefined;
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
  }

  upsertMessage(jid, { id, fromMe, text, ts, sender, mediaType, mediaExt, mediaMime }, { incrementUnread: opts.incrementUnread, name });

  if (mediaType && mediaExt) void downloadMedia(waMsg, jid, id, mediaExt);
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

// ── Public store accessors ─────────────────────────────────────────
export function getWppChats(): WppChat[] {
  // Lazily fetch real subjects for any group still showing a placeholder name,
  // and profile photos for any chat not yet resolved.
  for (const c of chats.values()) {
    if (c.isGroup && isPlaceholderName(c.name)) void resolveGroupName(c.jid);
    if (c.avatar === undefined) void resolveAvatar(c.jid);
  }
  return Array.from(chats.values()).sort((a, b) => b.lastTs - a.lastTs);
}

export function getWppMessages(jid: string): WppMessage[] {
  return (messages.get(jid) ?? []).slice();
}

export function markWppChatRead(jid: string): void {
  const chat = chats.get(jid);
  if (chat && chat.unread) { chat.unread = 0; scheduleSave(); }
}

// Resolve the on-disk media file for a stored message, so a route can stream it.
export function getWppMediaInfo(jid: string, id: string): { path: string; mime: string } | null {
  const arr = messages.get(jid);
  if (!arr) return null;
  const m = arr.find((x) => x.id === id);
  if (!m || !m.mediaExt) return null;
  return { path: mediaFilePath(jid, id, m.mediaExt), mime: m.mediaMime ?? "application/octet-stream" };
}

// ── Session lifecycle ──────────────────────────────────────────────
export async function startWppSession(): Promise<WppState> {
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
    debugLog("useMultiFileAuthState concluído");

    // A disconnect/newer start may have happened while awaiting auth state.
    if (myGen !== generation) return getWppState();

    const currentSock = makeWASocket({
      auth: authState,
      logger: silentLogger,
      browser: ["B2B APP", "Chrome", "1.0"],
      markOnlineOnConnect: false,
      syncFullHistory: true,
    });
    sock = currentSock;
    debugLog("makeWASocket criado com sucesso, socket atribuído");

    currentSock.ev.on("creds.update", saveCreds);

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
        state.status = "connected";
        state.qr = null;
        state.number = currentSock.user?.id?.split(":")[0]?.split("@")[0] ?? null;
        state.name = currentSock.user?.name ?? null;
        logger.info({ number: state.number }, "WhatsApp Web conectado");
      }

      if (connection === "close") {
        const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;

        if (loggedOut) {
          logger.info("WhatsApp Web deslogado (loggedOut) — limpando sessão");
          rm(SESSION_DIR, { recursive: true, force: true }).catch(() => {});
          clearStore();
          reset();
        } else {
          logger.warn({ statusCode }, "WhatsApp Web caiu — reconectando");
          reset();
          // Attempt reconnect using persisted creds.
          startWppSession().catch((err) => logger.error({ err }, "Falha ao reconectar WhatsApp"));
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
    });

    // Contact names.
    const applyContacts = (contacts: Array<{ id?: string | null; name?: string | null; notify?: string | null }>) => {
      for (const c of contacts) {
        if (!c.id) continue;
        const nm = c.name || c.notify;
        if (!nm) continue;
        const chat = chats.get(c.id);
        if (chat && isPlaceholderName(chat.name)) { chat.name = nm; scheduleSave(); }
      }
    };
    currentSock.ev.on("contacts.upsert", (c) => { if (myGen === generation) applyContacts(c); });
    currentSock.ev.on("contacts.update", (c) => { if (myGen === generation) applyContacts(c as any); });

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
      const { chats: histChats, contacts, messages: histMsgs } = ev as any;
      const nameByJid = new Map<string, string>();
      for (const c of contacts ?? []) {
        if (c?.id && (c.name || c.notify)) nameByJid.set(c.id, c.name || c.notify);
      }
      for (const c of histChats ?? []) {
        if (c?.id && c.name) nameByJid.set(c.id, c.name);
      }
      for (const m of histMsgs ?? []) {
        ingestWAMessage(m, { incrementUnread: false });
      }
      // Apply resolved names.
      for (const [jid, nm] of nameByJid) {
        const chat = chats.get(jid);
        if (chat && isPlaceholderName(chat.name)) chat.name = nm;
      }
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
export async function resumeWppSession(): Promise<void> {
  let creds: { registered?: boolean; me?: unknown } | null = null;
  try {
    const raw = await readFile(CREDS_FILE, "utf8");
    creds = JSON.parse(raw);
  } catch {
    return; // No saved creds — nothing to resume.
  }
  if (!creds || !creds.registered || !creds.me) {
    return; // Creds exist but the session was never paired.
  }
  logger.info("Retomando sessão WhatsApp Web a partir de credenciais salvas");
  try {
    await startWppSession();
  } catch (err) {
    logger.error({ err }, "Falha ao retomar sessão WhatsApp Web no startup");
  }
}

export async function disconnectWppSession(): Promise<void> {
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

// ── Sending ────────────────────────────────────────────────────────
function toJid(to: string): string {
  if (to.includes("@")) return jidNormalizedUser(to);
  let digits = String(to).replace(/\D/g, "");
  // Assume Brazil (+55) when no country code is present.
  if (digits.length <= 11) digits = "55" + digits;
  return digits + "@s.whatsapp.net";
}

export async function sendWppText(to: string, message: string): Promise<string> {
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
export async function sendWppImage(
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
// Mostra "digitando..." ou "gravando áudio..." pro destinatário antes da mensagem
// chegar — chame isso pouco antes de sendWppText/sendWppImage pra um efeito humano.
// Baileys aceita: "composing" (digitando), "recording" (gravando áudio), "paused" (parou).
export async function sendWppPresence(
  to: string,
  presence: "composing" | "recording" | "paused",
): Promise<void> {
  if (!sock || state.status !== "connected") {
    throw new Error("Sessão WhatsApp Web não está conectada");
  }
  const jid = toJid(to);
  await sock.sendPresenceUpdate(presence, jid);
}