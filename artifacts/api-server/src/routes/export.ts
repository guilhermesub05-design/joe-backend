import { Router, type IRouter } from "express";
import nodemailer from "nodemailer";
import { db, auditLogsTable } from "@workspace/db";

const router: IRouter = Router();

function getTransport() {
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!host || !user || !pass) return null;
  const port = parseInt(process.env.SMTP_PORT ?? "465", 10) || 465;
  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });
}

// POST /export/email — envia um relatório (gerado no cliente) por e-mail com anexo.
router.post("/export/email", async (req, res): Promise<void> => {
  const role = req.user?.role;
  if (role !== "admin" && role !== "gestor") {
    res.status(403).json({ error: "Apenas administradores e gestores podem enviar relatórios." });
    return;
  }

  const { to, subject, message, filename, contentBase64, mime } = req.body ?? {};

  if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(to))) {
    res.status(400).json({ error: "E-mail do destinatário inválido." });
    return;
  }
  if (!filename || !contentBase64) {
    res.status(400).json({ error: "Anexo ausente. Tente gerar o relatório novamente." });
    return;
  }

  const ALLOWED_MIME: Record<string, string> = {
    "text/csv": "csv",
    "application/pdf": "pdf",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  };
  const ext = ALLOWED_MIME[String(mime)];
  if (!ext) {
    res.status(400).json({ error: "Formato de anexo não permitido." });
    return;
  }

  const safeName =
    String(filename).replace(/[^\w.\- ]+/g, "_").replace(/\.+/g, ".").slice(0, 120) || `relatorio.${ext}`;
  const finalName = safeName.toLowerCase().endsWith("." + ext) ? safeName : `${safeName}.${ext}`;

  const attachment = Buffer.from(String(contentBase64), "base64");
  const MAX_BYTES = 10 * 1024 * 1024;
  if (attachment.length === 0 || attachment.length > MAX_BYTES) {
    res.status(400).json({ error: "Anexo inválido ou maior que 10 MB." });
    return;
  }

  const transport = getTransport();
  if (!transport) {
    res.status(503).json({
      error:
        "Envio de e-mail não configurado. Defina SMTP_HOST, SMTP_USER e SMTP_PASS no servidor para habilitar.",
    });
    return;
  }

  const from = process.env.MAIL_FROM || process.env.SMTP_USER!;
  const text = String(message ?? "Segue em anexo o relatório do IALEAD CRM.");

  try {
    await transport.sendMail({
      from,
      to: String(to),
      subject: String(subject ?? "Relatório IALEAD CRM"),
      text,
      attachments: [
        {
          filename: finalName,
          content: attachment,
          contentType: String(mime),
        },
      ],
    });
  } catch (err) {
    req.log.error({ err }, "Falha ao enviar e-mail de exportação");
    res.status(502).json({ error: "Falha ao enviar o e-mail. Verifique as credenciais SMTP." });
    return;
  }

  await db.insert(auditLogsTable).values({
    operador: req.user?.name ?? "Sistema",
    evento: "EXPORT_EMAIL",
    detalhes: `Relatório "${filename}" enviado por e-mail para ${to}`,
  });

  res.json({ success: true });
});

export default router;
