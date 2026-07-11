import nodemailer, { type Transporter } from "nodemailer";
import { db, settingsTable } from "@workspace/db";
import { eq, desc } from "drizzle-orm";

// Envio de e-mail via SMTP. Duas fontes de credenciais, nesta ordem:
//  1) Configuração por portal (tenant) salva em `settings` — o usuário conecta
//     sua conta Gmail / Outlook / SMTP próprio pela tela de Configurações.
//  2) Variáveis de ambiente globais (SMTP_HOST/PORT/USER/PASS/FROM) como fallback.
// Assim cada cliente envia e-mails a partir da própria conta, sem depender de
// uma configuração global no host (Hostinger).

// Presets de provedores populares. Para "smtp" o usuário informa host/porta.
export const EMAIL_PROVIDERS: Record<string, { host: string; port: number }> = {
  gmail: { host: "smtp.gmail.com", port: 465 },
  outlook: { host: "smtp-mail.outlook.com", port: 587 },
};

export interface MailAttachment {
  filename: string;
  path?: string;
  content?: Buffer | string;
  contentType?: string;
}

export interface SendEmailInput {
  to: string[];
  subject: string;
  text?: string;
  html?: string;
  attachments?: MailAttachment[];
}

interface ResolvedAccount {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
}

// ── Fallback global (variáveis de ambiente) ───────────────────────────
let envTransporter: Transporter | null = null;

export function isEmailConfigured(): boolean {
  return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function resolveEnvAccount(): ResolvedAccount | null {
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!host || !user || !pass) return null;
  const port = parseInt(process.env.SMTP_PORT || "587", 10);
  return { host, port, user, pass, from: process.env.SMTP_FROM || user };
}

// ── Configuração por portal (settings) ────────────────────────────────
function resolveOwnerAccount(s: typeof settingsTable.$inferSelect): ResolvedAccount | null {
  const provider = (s.emailProvider || "").trim().toLowerCase();
  const user = (s.emailUser || "").trim();
  const pass = s.emailPass || "";
  if (!provider || provider === "none" || !user || !pass) return null;

  let host: string | undefined;
  let port: number | undefined;
  const preset = EMAIL_PROVIDERS[provider];
  if (preset) {
    host = preset.host;
    port = preset.port;
  } else {
    // provider "smtp" (personalizado)
    host = (s.emailHost || "").trim() || undefined;
    port = s.emailPort ?? undefined;
  }
  if (!host || !port) return null;

  const from = (s.emailFrom || "").trim() || user;
  return { host, port, user, pass, from };
}

async function getOwnerSettingsRow(oid: number): Promise<typeof settingsTable.$inferSelect | null> {
  const rows = await db
    .select()
    .from(settingsTable)
    .where(eq(settingsTable.ownerId, oid))
    .orderBy(desc(settingsTable.id))
    .limit(1);
  return rows[0] ?? null;
}

// Indica se há envio de e-mail disponível para o portal (própria conta ou env).
export async function isEmailConfiguredForOwner(oid: number): Promise<boolean> {
  const s = await getOwnerSettingsRow(oid);
  if (s && resolveOwnerAccount(s)) return true;
  return isEmailConfigured();
}

// Traduz erros comuns de SMTP para mensagens claras em PT-BR.
function friendlySmtpError(err: unknown): Error {
  const msg = err instanceof Error ? err.message : String(err);
  const low = msg.toLowerCase();
  const code = (err as { code?: string } | null)?.code;
  if (low.includes("basic authentication is disabled")) {
    return new Error(
      "A Microsoft desativou o login por senha para contas Outlook/Hotmail (mudança global da Microsoft). " +
        "Alternativas: use uma conta Gmail com senha de app, ou um SMTP personalizado (ex.: e-mail da Hostinger). " +
        "Se for Microsoft 365 empresarial, o administrador precisa ativar o 'SMTP autenticado' (Authenticated SMTP) no painel da Microsoft.",
    );
  }
  if (code === "EAUTH" || low.includes("invalid login") || low.includes("535")) {
    return new Error(
      "O provedor de e-mail recusou o login. Confira o e-mail e a senha — no Gmail é preciso usar uma 'senha de app' (não a senha normal da conta).",
    );
  }
  if (code === "ETIMEDOUT" || code === "ESOCKET" || code === "ECONNECTION" || code === "EDNS") {
    return new Error("Não foi possível conectar ao servidor de e-mail. Confira o host e a porta do SMTP.");
  }
  return err instanceof Error ? err : new Error(msg);
}

function buildTransporter(acc: ResolvedAccount): Transporter {
  return nodemailer.createTransport({
    host: acc.host,
    port: acc.port,
    secure: acc.port === 465, // 465 = SSL implícito; 587/25 = STARTTLS
    auth: { user: acc.user, pass: acc.pass },
  });
}

// Envio usando a conta do portal quando configurada; senão cai no env global.
export async function sendEmailForOwner(oid: number, input: SendEmailInput): Promise<void> {
  const s = await getOwnerSettingsRow(oid);
  const acc = (s && resolveOwnerAccount(s)) || resolveEnvAccount();
  if (!acc) {
    throw new Error(
      "E-mail não configurado. Conecte uma conta Gmail/Outlook em Configurações ou defina as variáveis SMTP no servidor.",
    );
  }
  try {
    await buildTransporter(acc).sendMail({
      from: acc.from,
      to: input.to.join(", "),
      subject: input.subject,
      text: input.text,
      html: input.html,
      attachments: input.attachments,
    });
  } catch (err) {
    throw friendlySmtpError(err);
  }
}

// Envio global (apenas variáveis de ambiente). Mantido para compatibilidade.
export async function sendEmail(input: SendEmailInput): Promise<void> {
  const acc = resolveEnvAccount();
  if (!acc) {
    throw new Error(
      "E-mail não configurado. Defina SMTP_HOST, SMTP_USER, SMTP_PASS (e SMTP_PORT) nas variáveis de ambiente.",
    );
  }
  if (!envTransporter) envTransporter = buildTransporter(acc);
  try {
    await envTransporter.sendMail({
      from: acc.from,
      to: input.to.join(", "),
      subject: input.subject,
      text: input.text,
      html: input.html,
      attachments: input.attachments,
    });
  } catch (err) {
    throw friendlySmtpError(err);
  }
}

// Divide uma lista informada como string ("a@x.com, b@y.com; c@z.com") ou array
// em itens limpos e sem duplicatas.
export function splitList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return [...new Set(value.map((v) => String(v).trim()).filter(Boolean))];
  }
  if (typeof value === "string") {
    return [...new Set(value.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean))];
  }
  return [];
}
