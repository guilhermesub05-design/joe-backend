import path from "node:path";
import { rm } from "node:fs/promises";
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  type WASocket,
} from "@whiskeysockets/baileys";
import QRCode from "qrcode";
import { logger } from "./logger";

export type WppStatus = "disconnected" | "connecting" | "qr" | "connected";

interface WppState {
  status: WppStatus;
  qr: string | null; // data URL PNG
  number: string | null;
  name: string | null;
}

const SESSION_DIR = path.join(process.cwd(), ".wpp-session");

let sock: WASocket | null = null;
let starting = false;
let generation = 0; // bumped on every start/disconnect to invalidate stale async events
const state: WppState = { status: "disconnected", qr: null, number: null, name: null };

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

export async function startWppSession(): Promise<WppState> {
  if (state.status === "connected") return getWppState();
  if (starting || state.status === "connecting" || state.status === "qr") return getWppState();

  starting = true;
  state.status = "connecting";
  state.qr = null;

  const myGen = ++generation;

  try {
    const { state: authState, saveCreds } = await useMultiFileAuthState(SESSION_DIR);

    // A disconnect/newer start may have happened while awaiting auth state.
    if (myGen !== generation) return getWppState();

    const currentSock = makeWASocket({
      auth: authState,
      logger: silentLogger,
      browser: ["B2B APP", "Chrome", "1.0"],
      markOnlineOnConnect: false,
    });
    sock = currentSock;

    currentSock.ev.on("creds.update", saveCreds);

    currentSock.ev.on("connection.update", (update) => {
      // Ignore events from a socket that has been superseded or torn down.
      if (myGen !== generation || sock !== currentSock) return;

      const { connection, lastDisconnect, qr } = update;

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
          reset();
        } else {
          logger.warn({ statusCode }, "WhatsApp Web caiu — reconectando");
          reset();
          // Attempt reconnect using persisted creds.
          startWppSession().catch((err) => logger.error({ err }, "Falha ao reconectar WhatsApp"));
        }
      }
    });
  } catch (err) {
    logger.error({ err }, "Erro ao iniciar sessão WhatsApp Web");
    if (myGen === generation) reset();
  } finally {
    starting = false;
  }

  return getWppState();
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
    reset();
  }
}

function normalizeJid(to: string): string {
  let digits = String(to).replace(/\D/g, "");
  // Assume Brazil (+55) when no country code is present.
  if (digits.length <= 11) digits = "55" + digits;
  return digits + "@s.whatsapp.net";
}

export async function sendWppText(to: string, message: string): Promise<string> {
  if (!sock || state.status !== "connected") {
    throw new Error("Sessão WhatsApp Web não está conectada");
  }
  const jid = normalizeJid(to);
  const result = await sock.sendMessage(jid, { text: message });
  return result?.key?.id ?? "";
}
