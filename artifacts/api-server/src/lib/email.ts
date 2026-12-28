import nodemailer, { type Transporter } from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { db, settingsTable } from "@workspace/db";
import { eq, desc } from "drizzle-orm";
import { exigirModuloLigado } from "./pausas";
import { demonstracaoDaEmpresa } from "./demonstracao-marca";
import { filtrarEmail, registrarSuprimido } from "./envio-demo";
import { PORTAS_DE_EMAIL, enderecoDe, hostValido, ipInterno, portaPermitida, type AnexoParaEnviar } from "./email-regras";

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
  yahoo: { host: "smtp.mail.yahoo.com", port: 465 },
};

/**
 * O servidor próprio de e-mail (o do domínio da empresa) antes de o JOE conectar:
 * um nome válido, uma porta de e-mail e um endereço fora da rede interna — senão o
 * campo "servidor" viraria uma porta para o JOE sondar a rede onde ele roda.
 * EMAIL_SERVIDOR_LOCAL_PERMITIDO=1 só nos testes (o servidor de e-mail de mentira).
 */
export async function conferirServidorDeEmail(host: string, porta: number, tipo: "imap" | "smtp"): Promise<void> {
  if (process.env.EMAIL_SERVIDOR_LOCAL_PERMITIDO === "1") return;
  const h = hostValido(host);
  if (!h) throw new Error("Servidor de e-mail inválido: informe só o nome (ex.: imap.suaempresa.com.br).");
  if (!portaPermitida(tipo, porta)) throw new Error(`A porta ${porta} não é de e-mail. Use ${PORTAS_DE_EMAIL[tipo].join(", ")}.`);
  const ends = await lookup(h, { all: true }).catch(() => [] as { address: string }[]);
  if (!ends.length) throw new Error(`Não achei o servidor ${h}. Confira o nome.`);
  if (ends.some((e) => ipInterno(e.address))) throw new Error("Esse servidor de e-mail aponta para uma rede interna: o JOE não conecta nele.");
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
  // O interruptor global do Command Center: "Envio de e-mails" pausado não
  // deixa sair nada, de empresa nenhuma (lib/pausas.ts).
  await exigirModuloLigado("email_envio");
  // A demonstração sem cadastro nunca manda e-mail — nem pela conta da
  // plataforma, que é para onde a empresa sem conta própria cai. Sem esta
  // linha, agendar uma reunião com um "lead" de e-mail qualquer mandaria o
  // convite pelo servidor do JOE: um disparador aberto, sem cadastro.
  if (await demonstracaoDaEmpresa(oid)) {
    await registrarSuprimido({ canal: "email", empresa: oid, motivo: "empresa_demo", resumo: input.subject, destinatarios: input.to.length });
    throw new Error("Na demonstração o JOE não manda e-mail.");
  }
  // Empresa (DEMO) ou destinatário @demo.joe: não sai nada para fora (lib/envio-demo.ts).
  const destinos = await filtrarEmail({ empresa: oid, to: input.to, assunto: input.subject });
  if (!destinos) return;
  const s = await getOwnerSettingsRow(oid);
  const daEmpresa = s ? resolveOwnerAccount(s) : null;
  if (daEmpresa && (s?.emailProvider || "").trim().toLowerCase() === "smtp") await conferirServidorDeEmail(daEmpresa.host, daEmpresa.port, "smtp");
  const acc = daEmpresa || resolveEnvAccount();
  if (!acc) {
    throw new Error(
      "E-mail não configurado. Conecte uma conta Gmail/Outlook em Configurações ou defina as variáveis SMTP no servidor.",
    );
  }
  try {
    await buildTransporter(acc).sendMail({
      from: acc.from,
      to: destinos.to.join(", "),
      subject: input.subject,
      text: input.text,
      html: input.html,
      attachments: input.attachments,
    });
  } catch (err) {
    throw friendlySmtpError(err);
  }
}

// ── A aba E-mail (melhorias-55): enviar com Cc, Cco, anexos e na mesma conversa ──

export interface EmailDaCaixa {
  to: string[]; cc?: string[]; bcc?: string[]; subject: string; text: string;
  attachments?: AnexoParaEnviar[]; inReplyTo?: string | null; references?: string[];
}

/** A conta da empresa para a aba E-mail (sem cair na conta da plataforma: o e-mail sai em nome da empresa). */
async function contaDaCaixa(oid: number): Promise<{ acc: ResolvedAccount; provider: string }> {
  const s = await getOwnerSettingsRow(oid);
  const acc = s ? resolveOwnerAccount(s) : null;
  if (!s || !acc) throw new Error("Conecte o e-mail da empresa em Configurações › Integração de E-mail para enviar pela aba E-mail.");
  const provider = (s.emailProvider || "").trim().toLowerCase();
  if (provider === "smtp") await conferirServidorDeEmail(acc.host, acc.port, "smtp");
  return { acc, provider };
}

function montar(acc: ResolvedAccount, m: EmailDaCaixa, id: string, data: Date, comCco: boolean): Promise<Buffer> {
  const no = new MailComposer({
    from: acc.from, to: m.to, cc: m.cc?.length ? m.cc : undefined, bcc: m.bcc?.length ? m.bcc : undefined,
    subject: m.subject, text: m.text, attachments: m.attachments, messageId: id, date: data,
    inReplyTo: m.inReplyTo || undefined, references: m.references?.length ? m.references : undefined,
  }).compile();
  // O Cco não vai no cabeçalho para quem recebe; na cópia de Enviados e no rascunho, vai.
  no.keepBcc = comCco;
  return no.build();
}

function idNovo(acc: ResolvedAccount): string {
  const dominio = (enderecoDe(acc.from) ?? enderecoDe(acc.user) ?? "joeapp.com.br").split("@")[1];
  return `<${randomUUID()}@${dominio}>`;
}

/**
 * Envia pela conta da empresa e devolve a cópia (com o Cco) para a pasta Enviados.
 * O Gmail e o Outlook guardam sozinhos o que sai pelo SMTP deles; os outros, não.
 */
export async function enviarDaCaixa(oid: number, m: EmailDaCaixa): Promise<{ copia: Buffer; servidorGuarda: boolean; messageId: string }> {
  await exigirModuloLigado("email_envio");
  if (await demonstracaoDaEmpresa(oid)) {
    await registrarSuprimido({ canal: "email", empresa: oid, motivo: "empresa_demo", resumo: m.subject, destinatarios: m.to.length });
    throw new Error("Na demonstração o JOE não manda e-mail.");
  }
  const destinos = await filtrarEmail({ empresa: oid, to: m.to, cc: m.cc, bcc: m.bcc, assunto: m.subject });
  if (!destinos) throw new Error("Na demonstração o JOE não manda e-mail para fora.");
  m = { ...m, to: destinos.to, cc: destinos.cc, bcc: destinos.bcc };
  const { acc, provider } = await contaDaCaixa(oid);
  const id = idNovo(acc), data = new Date();
  const [paraEnviar, copia] = await Promise.all([montar(acc, m, id, data, false), montar(acc, m, id, data, true)]);
  try {
    await buildTransporter(acc).sendMail({
      envelope: { from: enderecoDe(acc.from) ?? acc.user, to: [...m.to, ...(m.cc ?? []), ...(m.bcc ?? [])] },
      raw: paraEnviar,
    });
  } catch (err) {
    throw friendlySmtpError(err);
  }
  return { copia, servidorGuarda: provider === "gmail" || provider === "outlook", messageId: String(id) };
}

/** O rascunho montado (com o Cco), para guardar na pasta Rascunhos. */
export async function montarRascunho(oid: number, m: EmailDaCaixa): Promise<Buffer> {
  const s = await getOwnerSettingsRow(oid);
  const acc = (s && resolveOwnerAccount(s)) || (s?.emailUser ? { host: "", port: 0, user: s.emailUser, pass: "", from: (s.emailFrom || "").trim() || s.emailUser } : null);
  if (!acc) throw new Error("Conecte o e-mail da empresa em Configurações › Integração de E-mail.");
  return montar(acc, m, idNovo(acc), new Date(), true);
}

// Envio global (apenas variáveis de ambiente). Mantido para compatibilidade.
export async function sendEmail(input: SendEmailInput): Promise<void> {
  await exigirModuloLigado("email_envio");
  const acc = resolveEnvAccount();
  if (!acc) {
    throw new Error(
      "E-mail não configurado. Defina SMTP_HOST, SMTP_USER, SMTP_PASS (e SMTP_PORT) nas variáveis de ambiente.",
    );
  }
  const destinos = await filtrarEmail({ empresa: null, to: input.to, assunto: input.subject });
  if (!destinos) return;
  if (!envTransporter) envTransporter = buildTransporter(acc);
  try {
    await envTransporter.sendMail({
      from: acc.from,
      to: destinos.to.join(", "),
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
