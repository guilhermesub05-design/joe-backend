import { Router, type IRouter } from "express";
import { db, proposalsTable, auditLogsTable, type ProposalAttachment } from "@workspace/db";
import { eq, and, desc } from "drizzle-orm";
import { ownerId } from "../lib/tenant";
import { randomBytes } from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import { sendEmailForOwner, isEmailConfiguredForOwner, splitList } from "../lib/email";

const router: IRouter = Router();

// Diretório persistente para anexos enviados (fora de /public para não poluir o
// código-fonte). Em produção (Hostinger) fica em <raiz-do-app>/uploads.
const workspaceRoot = process.cwd().endsWith(path.join("artifacts", "api-server"))
  ? path.resolve(process.cwd(), "../..")
  : process.cwd();
const uploadsDir = path.resolve(workspaceRoot, "uploads");
try { fs.mkdirSync(uploadsDir, { recursive: true }); } catch { /* ignore */ }

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024; // 8 MB por arquivo

// Nunca confia na `url` enviada pelo cliente (evita XSS via esquema javascript:):
// a URL é sempre derivada do nome do arquivo já armazenado no servidor, e o nome
// precisa bater com o padrão gerado no upload (basename + charset seguro).
function sanitizeAttachments(value: unknown): ProposalAttachment[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((a): a is ProposalAttachment => !!a && typeof a === "object")
    .map((a) => {
      const name = path.basename(String((a as ProposalAttachment).name || ""));
      return {
        name,
        filename: String((a as ProposalAttachment).filename || "arquivo").slice(0, 200),
        url: name ? `/api/uploads/${name}` : "",
        size: Number((a as ProposalAttachment).size) || 0,
        mime: String((a as ProposalAttachment).mime || "application/octet-stream"),
      };
    })
    .filter((a) => a.name && /^[\w.\-]+$/.test(a.name) && a.url);
}

router.get("/proposals", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const rows = await db.select().from(proposalsTable).where(eq(proposalsTable.ownerId, oid)).orderBy(desc(proposalsTable.createdAt));
  res.json(rows.map(r => ({ ...r, valor: parseFloat(r.valor ?? "0"), attachments: r.attachments ?? [] })));
});

router.post("/proposals", async (req, res): Promise<void> => {
  const { leadId, titulo, empresa, contato, tipo, valor, validade, conteudo, observacoes, operador, attachments } = req.body;
  const oid = ownerId(req);
  if (!titulo || !empresa) { res.status(400).json({ error: "titulo e empresa obrigatórios" }); return; }
  const [row] = await db.insert(proposalsTable).values({
    ownerId: oid,
    leadId: leadId || null, titulo, empresa, contato: contato || null,
    tipo: tipo || "proposta", status: "rascunho",
    valor: String(parseFloat(valor) || 0),
    validade: validade || null, conteudo: conteudo || null,
    observacoes: observacoes || null, operador: operador || "Admin",
    attachments: sanitizeAttachments(attachments),
  }).returning();
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: operador || "Admin", evento: "PROPOSTA_CRIADA", detalhes: `${tipo || "Proposta"} criada para ${empresa}: ${titulo}` });
  res.json({ ...row, valor: parseFloat(row.valor ?? "0"), attachments: row.attachments ?? [] });
});

router.put("/proposals/:id", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  const oid = ownerId(req);
  const { status, conteudo, observacoes, valor, validade, titulo, contato, attachments } = req.body;
  const updates: Record<string, unknown> = {};
  if (status    !== undefined) updates.status     = status;
  if (conteudo  !== undefined) updates.conteudo   = conteudo;
  if (observacoes !== undefined) updates.observacoes = observacoes;
  if (valor     !== undefined) updates.valor      = String(parseFloat(valor) || 0);
  if (validade  !== undefined) updates.validade   = validade;
  if (titulo    !== undefined) updates.titulo     = titulo;
  if (contato   !== undefined) updates.contato    = contato;
  if (attachments !== undefined) updates.attachments = sanitizeAttachments(attachments);
  const [row] = await db.update(proposalsTable).set(updates).where(and(eq(proposalsTable.id, id), eq(proposalsTable.ownerId, oid))).returning();
  if (!row) { res.status(404).json({ error: "não encontrado" }); return; }
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.body.operador || "Admin", evento: "PROPOSTA_ATUALIZADA", detalhes: `Proposta #${id} → status: ${status || "editada"}` });
  res.json({ ...row, valor: parseFloat(row.valor ?? "0"), attachments: row.attachments ?? [] });
});

router.delete("/proposals/:id", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  const oid = ownerId(req);
  await db.delete(proposalsTable).where(and(eq(proposalsTable.id, id), eq(proposalsTable.ownerId, oid)));
  res.json({ ok: true });
});

// POST /uploads — recebe um arquivo em base64 { filename, mime, dataBase64 } e o
// grava em disco. Retorna metadados para anexar à proposta.
router.post("/uploads", async (req, res): Promise<void> => {
  const { filename, mime, dataBase64 } = req.body ?? {};
  if (!dataBase64 || typeof dataBase64 !== "string") { res.status(400).json({ error: "Arquivo ausente." }); return; }
  const b64 = dataBase64.includes(",") ? dataBase64.slice(dataBase64.indexOf(",") + 1) : dataBase64;
  let buf: Buffer;
  try { buf = Buffer.from(b64, "base64"); } catch { res.status(400).json({ error: "Arquivo inválido." }); return; }
  if (buf.length === 0) { res.status(400).json({ error: "Arquivo vazio." }); return; }
  if (buf.length > MAX_UPLOAD_BYTES) { res.status(413).json({ error: "Arquivo muito grande (máx. 8 MB)." }); return; }

  const orig = String(filename || "arquivo").replace(/[/\\]/g, "_").slice(0, 120);
  const ext = path.extname(orig);
  const storedName = `${Date.now()}-${randomBytes(6).toString("hex")}${ext}`;
  fs.writeFileSync(path.join(uploadsDir, storedName), buf);

  const attachment: ProposalAttachment = {
    name: storedName,
    filename: orig,
    url: `/api/uploads/${storedName}`,
    size: buf.length,
    mime: String(mime || "application/octet-stream"),
  };
  res.status(201).json(attachment);
});

// GET /uploads/:name — download de um anexo (com proteção contra path traversal).
router.get("/uploads/:name", (req, res): void => {
  const name = path.basename(req.params.name);
  const abs = path.join(uploadsDir, name);
  if (!abs.startsWith(uploadsDir + path.sep) || !fs.existsSync(abs)) { res.status(404).json({ error: "Arquivo não encontrado." }); return; }
  // Força download em vez de renderização inline — impede que um HTML/SVG enviado
  // execute scripts na mesma origem do app.
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
  res.sendFile(abs);
});

// POST /proposals/:id/email — envia a proposta por e-mail (SMTP real) com os anexos.
// body: { to, subject?, message? }
router.post("/proposals/:id/email", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  const oid = ownerId(req);
  const [prop] = await db.select().from(proposalsTable).where(and(eq(proposalsTable.id, id), eq(proposalsTable.ownerId, oid)));
  if (!prop) { res.status(404).json({ error: "Proposta não encontrada." }); return; }

  const to = splitList(req.body?.to ?? prop.contato);
  if (to.length === 0) { res.status(400).json({ error: "Informe ao menos um e-mail de destino." }); return; }
  if (!(await isEmailConfiguredForOwner(oid))) {
    res.status(400).json({ error: "E-mail não configurado. Conecte uma conta Gmail/Outlook em Configurações." });
    return;
  }

  const subject = String(req.body?.subject || prop.titulo || "Proposta comercial");
  const message = typeof req.body?.message === "string" && req.body.message.trim() ? req.body.message.trim() : (prop.conteudo || "");
  const atts = (prop.attachments ?? []) as ProposalAttachment[];
  const attachments = atts
    .map((a) => ({ filename: a.filename, path: path.join(uploadsDir, path.basename(a.name)) }))
    .filter((a) => fs.existsSync(a.path));

  try {
    await sendEmailForOwner(oid, {
      to,
      subject,
      text: message,
      html: `<div style="font-family:Arial,sans-serif;color:#0f172a"><h2 style="color:#0f766e">${escHtml(prop.titulo)}</h2><p style="white-space:pre-wrap">${escHtml(message)}</p></div>`,
      attachments,
    });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : "Falha ao enviar e-mail." });
    return;
  }

  await db.update(proposalsTable).set({ status: "enviado" }).where(and(eq(proposalsTable.id, id), eq(proposalsTable.ownerId, oid)));
  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: req.user?.name ?? "Admin",
    evento: "PROPOSTA_ENVIADA_EMAIL",
    detalhes: `Proposta #${id} (${prop.empresa}) enviada por e-mail para ${to.join(", ")} com ${attachments.length} anexo(s).`,
  });

  res.json({ success: true, to, attachments: attachments.length });
});

function escHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

export default router;
