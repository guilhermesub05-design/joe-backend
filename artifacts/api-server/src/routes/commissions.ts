import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { eq, and, gte, lte, desc } from "drizzle-orm";
import { db, salesTable, auditLogsTable } from "@workspace/db";
import { sendEmailForOwner, isEmailConfiguredForOwner, splitList } from "../lib/email";
import { sendWppText } from "../lib/whatsapp";
import { ownerId } from "../lib/tenant";

const router: IRouter = Router();

// Fechamento de comissões é operação gerencial (admin/gestor).
function requireManager(req: Request, res: Response, next: NextFunction): void {
  const role = req.user?.role;
  if (!role) { res.status(401).json({ error: "Não autenticado. Faça login novamente." }); return; }
  if (role !== "admin" && role !== "gestor") {
    res.status(403).json({ error: "Você não tem permissão para esta ação." });
    return;
  }
  next();
}

router.use("/commissions", requireManager);

interface Range { start: Date; end: Date; startStr: string; endStr: string; }

// Aceita datas no formato YYYY-MM-DD. start = 00:00:00, end = 23:59:59.999.
function parseRange(startRaw: unknown, endRaw: unknown): Range | null {
  const s = String(startRaw ?? "").trim();
  const e = String(endRaw ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !/^\d{4}-\d{2}-\d{2}$/.test(e)) return null;
  const start = new Date(`${s}T00:00:00.000`);
  const end = new Date(`${e}T23:59:59.999`);
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || start > end) return null;
  return { start, end, startStr: s, endStr: e };
}

interface SellerRow { sellerId: number; sellerName: string; qtd: number; totalVendas: number; totalComissao: number; }
interface Closing {
  periodo: { start: string; end: string };
  vendedores: SellerRow[];
  totais: { vendas: number; comissao: number; qtd: number };
}

async function computeClosing(range: Range, oid: number): Promise<Closing> {
  const rows = await db
    .select()
    .from(salesTable)
    .where(and(eq(salesTable.ownerId, oid), gte(salesTable.createdAt, range.start), lte(salesTable.createdAt, range.end)))
    .orderBy(desc(salesTable.createdAt));

  const bySeller = new Map<number, SellerRow>();
  let totVendas = 0, totComissao = 0, totQtd = 0;
  for (const r of rows) {
    const valor = parseFloat(r.value) || 0;
    const com = parseFloat(r.commissionValue) || 0;
    totVendas += valor; totComissao += com; totQtd += 1;
    const cur = bySeller.get(r.sellerId) ?? { sellerId: r.sellerId, sellerName: r.sellerName, qtd: 0, totalVendas: 0, totalComissao: 0 };
    cur.qtd += 1; cur.totalVendas += valor; cur.totalComissao += com;
    bySeller.set(r.sellerId, cur);
  }
  const vendedores = [...bySeller.values()].sort((a, b) => b.totalComissao - a.totalComissao);
  return {
    periodo: { start: range.startStr, end: range.endStr },
    vendedores,
    totais: { vendas: totVendas, comissao: totComissao, qtd: totQtd },
  };
}

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const brDate = (s: string) => { const [y, m, d] = s.split("-"); return `${d}/${m}/${y}`; };

function buildReportText(c: Closing): string {
  const lines: string[] = [];
  lines.push(`FECHAMENTO DE COMISSÕES`);
  lines.push(`Período: ${brDate(c.periodo.start)} a ${brDate(c.periodo.end)}`);
  lines.push("");
  if (c.vendedores.length === 0) {
    lines.push("Nenhuma venda registrada neste período.");
  } else {
    for (const v of c.vendedores) {
      lines.push(`• ${v.sellerName} — ${v.qtd} venda(s) | Vendas: ${brl(v.totalVendas)} | Comissão: ${brl(v.totalComissao)}`);
    }
    lines.push("");
    lines.push(`TOTAL: ${c.totais.qtd} venda(s) | Vendas: ${brl(c.totais.vendas)} | Comissão a pagar: ${brl(c.totais.comissao)}`);
  }
  return lines.join("\n");
}

function buildReportHtml(c: Closing): string {
  const rows = c.vendedores.map(v => `
    <tr>
      <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0">${escHtml(v.sellerName)}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;text-align:center">${v.qtd}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;text-align:right">${brl(v.totalVendas)}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;text-align:right;color:#16a34a;font-weight:600">${brl(v.totalComissao)}</td>
    </tr>`).join("");
  const empty = `<tr><td colspan="4" style="padding:16px;text-align:center;color:#64748b">Nenhuma venda registrada neste período.</td></tr>`;
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;color:#0f172a">
    <h2 style="color:#0f766e;margin:0 0 4px">Fechamento de Comissões</h2>
    <p style="color:#475569;margin:0 0 16px">Período: <strong>${brDate(c.periodo.start)}</strong> a <strong>${brDate(c.periodo.end)}</strong></p>
    <table style="width:100%;border-collapse:collapse;font-size:14px">
      <thead>
        <tr style="background:#f1f5f9">
          <th style="padding:8px 12px;text-align:left">Vendedor</th>
          <th style="padding:8px 12px;text-align:center">Vendas</th>
          <th style="padding:8px 12px;text-align:right">Total Vendido</th>
          <th style="padding:8px 12px;text-align:right">Comissão</th>
        </tr>
      </thead>
      <tbody>${c.vendedores.length ? rows : empty}</tbody>
      ${c.vendedores.length ? `<tfoot><tr style="background:#f0fdf4;font-weight:700">
        <td style="padding:10px 12px">TOTAL</td>
        <td style="padding:10px 12px;text-align:center">${c.totais.qtd}</td>
        <td style="padding:10px 12px;text-align:right">${brl(c.totais.vendas)}</td>
        <td style="padding:10px 12px;text-align:right;color:#16a34a">${brl(c.totais.comissao)}</td>
      </tr></tfoot>` : ""}
    </table>
  </div>`;
}

function escHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

// GET /commissions/closing?start=YYYY-MM-DD&end=YYYY-MM-DD — prévia do fechamento.
router.get("/commissions/closing", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const range = parseRange(req.query.start, req.query.end);
  if (!range) { res.status(400).json({ error: "Informe datas válidas (início e fim) no formato AAAA-MM-DD." }); return; }
  const closing = await computeClosing(range, oid);
  res.json(closing);
});

// POST /commissions/dispatch — calcula o fechamento e dispara por e-mail e/ou WhatsApp.
// body: { start, end, emails, whatsapps, channels:{email,whatsapp}, message? }
router.post("/commissions/dispatch", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const { start, end, emails, whatsapps, channels, message } = req.body ?? {};
  const range = parseRange(start, end);
  if (!range) { res.status(400).json({ error: "Informe datas válidas (início e fim) no formato AAAA-MM-DD." }); return; }

  const wantEmail = channels?.email !== false;
  const wantWpp = channels?.whatsapp !== false;
  const emailList = wantEmail ? splitList(emails) : [];
  const wppList = wantWpp ? splitList(whatsapps) : [];

  if (emailList.length === 0 && wppList.length === 0) {
    res.status(400).json({ error: "Informe ao menos um e-mail ou número de WhatsApp para o disparo." });
    return;
  }

  const closing = await computeClosing(range, oid);
  const text = buildReportText(closing);
  const html = buildReportHtml(closing);
  const intro = typeof message === "string" && message.trim() ? `${message.trim()}\n\n` : "";
  const subject = `Fechamento de Comissões — ${brDate(closing.periodo.start)} a ${brDate(closing.periodo.end)}`;

  const result: {
    email: { sent: string[]; failed: string[]; error?: string };
    whatsapp: { sent: string[]; failed: string[] };
    closing: Closing;
  } = { email: { sent: [], failed: [] }, whatsapp: { sent: [], failed: [] }, closing };

  // E-mail — um único envio com todos os destinatários (setores separados por vírgula).
  if (emailList.length) {
    if (!(await isEmailConfiguredForOwner(oid))) {
      result.email.error = "E-mail não configurado. Conecte uma conta Gmail/Outlook em Configurações.";
      result.email.failed = emailList;
    } else {
      try {
        await sendEmailForOwner(oid, {
          to: emailList,
          subject,
          text: intro + text,
          html: (intro ? `<p style="font-family:Arial,sans-serif;color:#0f172a">${escHtml(intro.trim()).replace(/\n/g, "<br>")}</p>` : "") + html,
        });
        result.email.sent = emailList;
      } catch (err) {
        result.email.error = err instanceof Error ? err.message : "Falha ao enviar e-mail.";
        result.email.failed = emailList;
      }
    }
  }

  // WhatsApp — um envio por número (throttle leve entre eles).
  for (const num of wppList) {
    try {
      await sendWppText(num, intro + text);
      result.whatsapp.sent.push(num);
      await new Promise((r) => setTimeout(r, 800));
    } catch {
      result.whatsapp.failed.push(num);
    }
  }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: req.user?.name ?? "Sistema",
    evento: "COMISSAO_FECHAMENTO_DISPARO",
    detalhes: `Fechamento ${brDate(closing.periodo.start)}–${brDate(closing.periodo.end)}: comissão total ${brl(closing.totais.comissao)}. E-mails: ${result.email.sent.length} ok / ${result.email.failed.length} falha. WhatsApp: ${result.whatsapp.sent.length} ok / ${result.whatsapp.failed.length} falha.`,
  });

  res.json(result);
});

export default router;
