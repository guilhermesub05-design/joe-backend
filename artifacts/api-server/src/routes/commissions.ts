import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { eq, and, gte, lte, desc } from "drizzle-orm";
import { db, salesTable, auditLogsTable, settingsTable, companiesTable, comissaoEnviosTable, type ComissaoEnvio } from "@workspace/db";
import { sendEmailForOwner, isEmailConfiguredForOwner, splitList } from "../lib/email";
import { sendWppText } from "../lib/whatsapp";
import { ownerId } from "../lib/tenant";
import { ehGestao } from "../lib/permissoes";
import {
  periodoValido, instantesDoPeriodo, mesPassado, esteMes, montarFechamento, csvDoFechamento,
  separarEmails, emailDoFechamento, nomeDoArquivo, dataBr, MAX_DESTINATARIOS,
  type Periodo, type VendaDoFechamento, type Fechamento,
} from "../lib/comissao-fechamento";

const router: IRouter = Router();

// Fechamento de comissões é operação gerencial (gestor, diretor, Master Admin).
function requireManager(req: Request, res: Response, next: NextFunction): void {
  const role = req.user?.role;
  if (!role) { res.status(401).json({ error: "Não autenticado. Faça login novamente." }); return; }
  if (!ehGestao(role)) {
    res.status(403).json({ error: "Você não tem permissão para esta ação." });
    return;
  }
  next();
}

router.use("/commissions", requireManager);

// ── O período e os dados do fechamento ─────────────────────────────────────
// As regras (período em Brasília, somas, planilha, e-mail) ficam puras em
// lib/comissao-fechamento.ts; aqui, só o banco e o envio.

/** O período pedido; sem datas, o mês passado (no calendário de Brasília). */
function periodoDoPedido(start: unknown, end: unknown): Periodo | null {
  const vazio = (v: unknown) => v === undefined || v === null || String(v).trim() === "";
  if (vazio(start) && vazio(end)) return mesPassado(new Date());
  return periodoValido(start, end);
}
const ERRO_DE_PERIODO = "Informe datas válidas (início e fim, no máximo um ano) no formato AAAA-MM-DD.";

async function vendasDoPeriodo(p: Periodo, oid: number): Promise<VendaDoFechamento[]> {
  const { de, ate } = instantesDoPeriodo(p);
  const rows = await db
    .select()
    .from(salesTable)
    .where(and(eq(salesTable.ownerId, oid), gte(salesTable.createdAt, de), lte(salesTable.createdAt, ate)))
    .orderBy(desc(salesTable.createdAt));
  return rows.map((r) => ({
    id: r.id, quando: r.createdAt, vendedorId: r.sellerId, vendedor: r.sellerName, produto: r.productName,
    quantidade: r.quantity, valor: r.value, taxa: r.commissionRate, comissao: r.commissionValue,
  }));
}

async function emailDoFinanceiro(oid: number): Promise<string | null> {
  const [s] = await db.select({ e: settingsTable.comissaoEmailFinanceiro }).from(settingsTable).where(eq(settingsTable.ownerId, oid)).limit(1);
  return s?.e ?? null;
}
async function guardarEmailDoFinanceiro(oid: number, email: string): Promise<void> {
  const r = await db.update(settingsTable).set({ comissaoEmailFinanceiro: email }).where(eq(settingsTable.ownerId, oid)).returning({ id: settingsTable.id });
  if (!r.length) await db.insert(settingsTable).values({ ownerId: oid, comissaoEmailFinanceiro: email });
}

async function enviosDoPeriodo(oid: number, p: Periodo): Promise<ComissaoEnvio[]> {
  return db.select().from(comissaoEnviosTable)
    .where(and(eq(comissaoEnviosTable.ownerId, oid), eq(comissaoEnviosTable.inicio, p.inicio), eq(comissaoEnviosTable.fim, p.fim)))
    .orderBy(desc(comissaoEnviosTable.enviadoEm))
    .limit(3);
}
const envioParaTela = (e: ComissaoEnvio) => ({
  enviado_em: e.enviadoEm.toISOString(), para: e.para, enviado_por: e.enviadoPor,
  total_comissao: Number(e.totalComissao), qtd_vendas: e.qtdVendas,
});
const paraTela = (p: Periodo) => ({ start: p.inicio, end: p.fim });


// GET /commissions/closing?start=AAAA-MM-DD&end=AAAA-MM-DD — o fechamento
// pronto para enviar. Sem datas, o mês passado. Junto: o e-mail do financeiro
// guardado, se o e-mail da empresa está configurado e os envios já feitos
// deste mesmo período (para ninguém mandar duas vezes sem saber).
router.get("/commissions/closing", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const p = periodoDoPedido(req.query.start, req.query.end);
  if (!p) { res.status(400).json({ error: ERRO_DE_PERIODO }); return; }
  const agora = new Date();
  const [vendas, financeiro, pronto, envios] = await Promise.all([
    vendasDoPeriodo(p, oid), emailDoFinanceiro(oid), isEmailConfiguredForOwner(oid), enviosDoPeriodo(oid, p),
  ]);
  res.json({
    ...montarFechamento(p, vendas),
    email_financeiro: financeiro,
    email_pronto: pronto,
    envios: envios.map(envioParaTela),
    periodos: { mes_passado: paraTela(mesPassado(agora)), este_mes: paraTela(esteMes(agora)) },
    arquivo: nomeDoArquivo(p),
  });
});

// GET /commissions/closing.csv — a planilha do fechamento (a mesma do anexo).
router.get("/commissions/closing.csv", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const p = periodoDoPedido(req.query.start, req.query.end);
  if (!p) { res.status(400).json({ error: ERRO_DE_PERIODO }); return; }
  const vendas = await vendasDoPeriodo(p, oid);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${nomeDoArquivo(p)}"`);
  res.setHeader("Cache-Control", "no-store");
  res.send(csvDoFechamento(vendas, montarFechamento(p, vendas)));
});

// POST /commissions/dispatch — envia o fechamento.
// body: { start, end, financeiro?, emails?, whatsapps?, channels?:{email,whatsapp}, message? }
//   · financeiro: o e-mail do financeiro — fica guardado para o próximo fechamento;
//   · emails: outros e-mails (separados por vírgula); whatsapps: números.
// O e-mail leva a tabela por vendedor e a planilha com cada venda em anexo; o
// WhatsApp leva só o texto. Cada envio que chegou a alguém fica registrado.
router.post("/commissions/dispatch", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const { start, end, financeiro, emails, whatsapps, channels, message } = req.body ?? {};
  const p = periodoValido(start, end);
  if (!p) { res.status(400).json({ error: ERRO_DE_PERIODO }); return; }

  const wantEmail = channels?.email !== false;
  const wantWpp = channels?.whatsapp !== false;
  const fin = typeof financeiro === "string" ? financeiro.trim() : "";
  const { validos: emailList, invalidos } = wantEmail ? separarEmails(fin, emails) : { validos: [] as string[], invalidos: [] as string[] };
  if (invalidos.length) {
    res.status(400).json({ error: `Confira ${invalidos.length === 1 ? "este e-mail" : "estes e-mails"}: ${invalidos.join(", ")}.` });
    return;
  }
  const wppList = wantWpp ? splitList(whatsapps) : [];
  if (emailList.length === 0 && wppList.length === 0) {
    res.status(400).json({ error: "Informe o e-mail do financeiro (ou outro destinatário) para enviar o fechamento." });
    return;
  }
  if (emailList.length + wppList.length > MAX_DESTINATARIOS) {
    res.status(400).json({ error: `No máximo ${MAX_DESTINATARIOS} destinatários por envio.` });
    return;
  }
  // O e-mail do financeiro fica guardado já: se o envio falhar porque o e-mail
  // da empresa ainda não está configurado, ninguém precisa digitá-lo de novo.
  const finValido = fin && emailList.some((e) => e.toLowerCase() === fin.toLowerCase());
  if (finValido) await guardarEmailDoFinanceiro(oid, fin);

  const vendas = await vendasDoPeriodo(p, oid);
  const closing: Fechamento = montarFechamento(p, vendas);
  const agora = new Date();
  const [empresa] = await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, oid)).limit(1);
  const anexo = nomeDoArquivo(p);
  const base = { empresa: empresa?.nome ?? "", enviadoPor: req.user?.name ?? "", mensagem: typeof message === "string" ? message : "", agora };
  const email = emailDoFechamento(closing, { ...base, anexo });

  const result: {
    email: { sent: string[]; failed: string[]; error?: string };
    whatsapp: { sent: string[]; failed: string[] };
    closing: Fechamento;
    envio: ReturnType<typeof envioParaTela> | null;
  } = { email: { sent: [], failed: [] }, whatsapp: { sent: [], failed: [] }, closing, envio: null };

  // E-mail — um envio só, com todos os destinatários.
  if (emailList.length) {
    if (!(await isEmailConfiguredForOwner(oid))) {
      result.email.error = "O e-mail da empresa ainda não está configurado: conecte uma conta (Gmail, Outlook ou outro) em Configurações para enviar daqui.";
      result.email.failed = emailList;
    } else {
      try {
        await sendEmailForOwner(oid, {
          to: emailList, subject: email.subject, text: email.text, html: email.html,
          attachments: [{ filename: anexo, content: Buffer.from(csvDoFechamento(vendas, closing), "utf8"), contentType: "text/csv; charset=utf-8" }],
        });
        result.email.sent = emailList;
      } catch (err) {
        result.email.error = err instanceof Error ? err.message : "Falha ao enviar e-mail.";
        result.email.failed = emailList;
      }
    }
  }

  // WhatsApp — um envio por número (com uma pausa curta entre eles), só o texto.
  if (wppList.length) {
    const texto = emailDoFechamento(closing, { ...base, anexo: null }).text;
    for (const num of wppList) {
      try {
        await sendWppText(oid, num, texto);
        result.whatsapp.sent.push(num);
        await new Promise((r) => setTimeout(r, 800));
      } catch {
        result.whatsapp.failed.push(num);
      }
    }
  }

  const recebeu = [...result.email.sent, ...result.whatsapp.sent];
  if (recebeu.length) {
    const [linha] = await db.insert(comissaoEnviosTable).values({
      ownerId: oid, inicio: p.inicio, fim: p.fim, para: recebeu.join(", "),
      totalComissao: closing.totais.comissao.toFixed(2), qtdVendas: closing.totais.qtd,
      enviadoPor: req.user?.name ?? "", enviadoPorId: req.user?.userId ?? null,
    }).returning();
    if (linha) result.envio = envioParaTela(linha);
  }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: req.user?.name ?? "Sistema",
    evento: "COMISSAO_FECHAMENTO_DISPARO",
    detalhes: `Fechamento ${dataBr(p.inicio)}–${dataBr(p.fim)}: comissão total ${closing.totais.comissao.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}. E-mails: ${result.email.sent.length} ok / ${result.email.failed.length} falha${result.email.sent.length ? ` (${result.email.sent.join(", ")})` : ""}. WhatsApp: ${result.whatsapp.sent.length} ok / ${result.whatsapp.failed.length} falha.`,
  });

  res.json(result);
});

export default router;
