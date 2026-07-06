import nodemailer, { type Transporter } from "nodemailer";

// Envio real de e-mail via SMTP. As credenciais vêm de variáveis de ambiente
// (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM) — em produção (Hostinger)
// elas precisam estar configuradas no painel do host, não só no Replit.
let transporter: Transporter | null = null;

export function isEmailConfigured(): boolean {
  return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function getTransporter(): Transporter {
  if (transporter) return transporter;
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!host || !user || !pass) {
    throw new Error(
      "E-mail não configurado. Defina SMTP_HOST, SMTP_USER, SMTP_PASS (e SMTP_PORT) nas variáveis de ambiente.",
    );
  }
  const port = parseInt(process.env.SMTP_PORT || "587", 10);
  transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465, // 465 = SSL implícito; 587/25 = STARTTLS
    auth: { user, pass },
  });
  return transporter;
}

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

export async function sendEmail(input: SendEmailInput): Promise<void> {
  const from = process.env.SMTP_FROM || process.env.SMTP_USER!;
  await getTransporter().sendMail({
    from,
    to: input.to.join(", "),
    subject: input.subject,
    text: input.text,
    html: input.html,
    attachments: input.attachments,
  });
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
