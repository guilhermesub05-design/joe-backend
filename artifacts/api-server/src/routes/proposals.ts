import { Router, type IRouter } from "express";
import { db, pool, proposalsTable, propostaAceitesTable, auditLogsTable, leadsTable, leadHistoryTable, usersTable, companiesTable, type Proposal, type ProposalAttachment, type PropostaAceite } from "@workspace/db";
import { eq, and, desc, or, inArray, sql, type SQL } from "drizzle-orm";
import type { Request, Response } from "express";
import { ownerId } from "../lib/tenant";
import { alcance, condDoAlcance } from "../lib/alcance";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import { sendEmailForOwner, isEmailConfiguredForOwner, splitList } from "../lib/email";
import { NOME_PLANO, RECURSOS, diasAteRenovar, matrizDePlanos, planoParaLiberar, planoDaRequisicao, usoDoDono } from "../lib/plano";
import { cotasComSobMedida, recursoComLicenca, sobMedidaDoPedido } from "../lib/licenca-sob-medida";
import { getSession } from "../lib/auth";
import { enderecoDoLink } from "../lib/esqueci-senha";
import { ipDoPedido } from "../lib/trilha-regras";
import { notificar } from "../lib/push";
import { rotuloDoAparelho } from "../lib/push-regras";
import { logger } from "../lib/logger";
import {
  codigoCurto, codigoDoDocumento, codigoHexValido, cpfValido, dataHoraDeBrasilia, documentoDaProposta, emailValido, hojeEmSaoPaulo,
  mascararCpf, nomeDoComprovante, nomeValido, reais, situacaoDoAceite, type AnexoAceito, type DocumentoAceito,
} from "../lib/aceite-regras";
import { comprovanteDoAceite } from "../lib/aceite-comprovante";
import { cobrarNoAceite, cobrancaPublica, cobrancasDasPropostas, contaAtiva, type CobrancaParaTela } from "../lib/asaas-empresa";
import { documentoDoPagador } from "../lib/asaas-empresa-regras";
import { ofertaDeCota, caminhoDaCota, ofertaDeUpgrade, fraseDoBloqueio } from "../lib/gating-regras";
import { empresaTemRecurso } from "../lib/plano";

// Propostas seguem o negócio: o vendedor alcança as dos negócios dele e as
// que ele mesmo criou; a gestão, todas. ("operador" agora é sempre a sessão,
// então dá para confiar nele aqui.)
export function condDasPropostas(req: Request, oid: number): SQL | undefined {
  const a = alcance(req);
  if (a.tipo === "todos") return undefined;
  if (a.tipo === "nada") return sql`false`;
  const meusNegocios = db.select({ id: leadsTable.id }).from(leadsTable).where(and(eq(leadsTable.ownerId, oid), eq(leadsTable.sellerId, a.sellerId)));
  return or(inArray(proposalsTable.leadId, meusNegocios), eq(proposalsTable.operador, req.user?.name ?? ""));
}
const idValido = (n: number) => Number.isSafeInteger(n) && n > 0;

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

// ── O aceite pelo cliente: o documento, o código e a prova ──────────────────
// O arquivo guardado não muda (o nome é sorteado no upload): o SHA-256 de cada um
// fica na memória depois da primeira leitura.
const hashDosArquivos = new Map<string, { sha256: string; tamanho: number }>();
async function hashDoArquivo(nome: string): Promise<{ sha256: string; tamanho: number } | null> {
  const n = path.basename(nome);
  const c = hashDosArquivos.get(n);
  if (c) return c;
  try {
    const buf = await fs.promises.readFile(path.join(uploadsDir, n));
    const r = { sha256: createHash("sha256").update(buf).digest("hex"), tamanho: buf.length };
    if (hashDosArquivos.size > 5000) hashDosArquivos.clear();
    hashDosArquivos.set(n, r);
    return r;
  } catch { return null; }
}
async function anexosDoDocumento(p: { attachments: unknown }): Promise<AnexoAceito[]> {
  return Promise.all(sanitizeAttachments(p.attachments).map(async (a) => {
    const h = await hashDoArquivo(a.name);
    return { nome: a.filename, tamanho: h?.tamanho ?? a.size, sha256: h?.sha256 ?? null };
  }));
}
async function nomeDaEmpresa(oid: number | null): Promise<string | null> {
  if (!oid) return null;
  const [e] = await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, oid)).limit(1);
  return e?.nome ?? null;
}
async function aceiteDa(id: number): Promise<PropostaAceite | null> {
  const [a] = await db.select().from(propostaAceitesTable).where(eq(propostaAceitesTable.proposalId, id)).limit(1);
  return a ?? null;
}
const resumoDoAceite = (a: PropostaAceite) => ({ nome: a.nome, cpf: mascararCpf(a.cpf), em: a.aceitoEm, codigo: a.codigo, codigo_curto: codigoCurto(a.codigo) });
function pdfDoAceite(p: Proposal, a: PropostaAceite, link: string | null): Buffer {
  return comprovanteDoAceite({
    propostaId: p.id, doc: a.documento as DocumentoAceito, codigo: a.codigo, link,
    aceite: { nome: a.nome, email: a.email, cpf: a.cpf, ip: a.ip, navegador: a.navegador ? rotuloDoAparelho(a.navegador) : null, em: a.aceitoEm },
  });
}
function mandarPdf(res: Response, p: Proposal, pdf: Buffer): void {
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Content-Disposition", `attachment; filename="${nomeDoComprovante(p)}"`);
  res.send(pdf);
}

router.get("/proposals", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const rows = await db.select().from(proposalsTable).where(and(eq(proposalsTable.ownerId, oid), condDasPropostas(req, oid))).orderBy(desc(proposalsTable.createdAt));
  // O aceite do cliente (quem e quando) vem junto; o CPF e o comprovante, à parte.
  const aceites = rows.length
    ? await db.select({ proposalId: propostaAceitesTable.proposalId, nome: propostaAceitesTable.nome, aceitoEm: propostaAceitesTable.aceitoEm, codigo: propostaAceitesTable.codigo })
      .from(propostaAceitesTable).where(and(eq(propostaAceitesTable.ownerId, oid), inArray(propostaAceitesTable.proposalId, rows.map((r) => r.id))))
    : [];
  const aceitePor = new Map(aceites.map((a) => [a.proposalId, a]));
  const cobrancaPor = await cobrancasDasPropostas(oid, rows.map((r) => r.id)).catch(() => new Map<number, CobrancaParaTela>());
  // O token do link (/proposta/<token>) não sai na lista: o link é pedido à parte (POST /proposals/:id/link).
  res.json(rows.map(({ linkToken, avisoAberturaEm, ...r }) => {
    const a = aceitePor.get(r.id);
    return { ...r, valor: parseFloat(r.valor ?? "0"), attachments: r.attachments ?? [], link: !!linkToken, aceite: a ? { nome: a.nome, em: a.aceitoEm, codigo_curto: codigoCurto(a.codigo) } : null, cobranca: cobrancaPor.get(r.id) ?? null };
  }));
});

router.post("/proposals", async (req, res): Promise<void> => {
  const { leadId, titulo, empresa, contato, tipo, valor, validade, conteudo, observacoes, attachments, cobranca_ciclo } = req.body;
  const oid = ownerId(req);
  // Quem assina é a sessão, não o corpo.
  const operador = req.user?.name ?? "Sistema";
  if (!titulo || !empresa) { res.status(400).json({ error: "titulo e empresa obrigatórios" }); return; }
  const a = alcance(req);
  if (a.tipo === "nada") { res.status(403).json({ error: a.motivo }); return; }
  // O negócio da proposta tem de ser desta empresa (e, para o vendedor, dele).
  if (leadId) {
    const [l] = await db.select({ id: leadsTable.id }).from(leadsTable)
      .where(and(eq(leadsTable.id, Number(leadId) || 0), eq(leadsTable.ownerId, oid), condDoAlcance(a, leadsTable.sellerId))).limit(1);
    if (!l) { res.status(400).json({ error: "Negócio não encontrado nesta empresa." }); return; }
  }

  // ── Plano ────────────────────────────────────────────────────────────
  // Contrato e proposta moram na mesma tabela e na mesma rota (só muda o
  // campo `tipo`), então a trava tem que ficar aqui dentro e não no router:
  // bloquear a rota inteira levaria as propostas junto.
  const [plano, matriz, sob] = await Promise.all([planoDaRequisicao(req), matrizDePlanos(), sobMedidaDoPedido(req)]);
  const ehContrato = (tipo || "proposta") === "contrato";
  // O mínimo de Contratos vem da MATRIZ EM VIGOR, não do código. Continuando
  // lendo RECURSOS.contratos.minimo aqui, mudar Contratos de plano pelo painel
  // mudaria o cadeado da tela e deixaria esta rota decidindo pela regra velha.
  const minContrato = planoParaLiberar(plano, "contratos", matriz);
  if (ehContrato && !recursoComLicenca("contratos", plano, matriz, sob)) {
    res.status(403).json(sob.recursos.contratos === false
      ? { error: `${RECURSOS.contratos.nome} não está liberado na licença da sua empresa. Fale com o suporte do JOE.`, recurso: "contratos", plano_atual: plano, bloqueado_na_licenca: true }
      : (() => { const upgrade = ofertaDeUpgrade({ plano, recurso: "contratos", matriz, personalizado: !!sob.personalizado }); return { error: fraseDoBloqueio("contratos", upgrade), recurso: "contratos", plano_atual: plano, plano_minimo: minContrato, upgrade }; })());
    return;
  }
  // A cota acompanha o acesso (cotasEfetivas): zera onde Propostas está
  // fechada e dá a medida certa onde o painel acabou de abrir.
  const limitePropostas = cotasComSobMedida(plano, matriz, sob).propostas;
  if (!ehContrato && limitePropostas !== null) {
    const { propostas } = await usoDoDono(oid);
    if (propostas >= limitePropostas) {
      const upgrade = ofertaDeCota({ plano, cota: "propostas", matriz, personalizado: !!sob.personalizado });
      res.status(402).json({
        error: `Você já criou ${propostas} propostas este mês — o limite do plano ${NOME_PLANO[plano]} é ${limitePropostas}. Renova em ${diasAteRenovar()} dia(s).` + caminhoDaCota(upgrade),
        recurso: "propostas", plano_atual: plano,
        cota: { usado: propostas, limite: limitePropostas, renova_em_dias: diasAteRenovar() }, upgrade,
      });
      return;
    }
  }

  const [row] = await db.insert(proposalsTable).values({
    ownerId: oid,
    leadId: leadId || null, titulo, empresa, contato: contato || null,
    tipo: tipo || "proposta", status: "rascunho",
    valor: String(parseFloat(valor) || 0),
    validade: validade || null, conteudo: conteudo || null,
    observacoes: observacoes || null, operador,
    attachments: sanitizeAttachments(attachments),
    cobrancaCiclo: cobranca_ciclo === "mensal" ? "mensal" : null,
  }).returning();
  await db.insert(auditLogsTable).values({ ownerId: oid, operador, evento: "PROPOSTA_CRIADA", detalhes: `${tipo || "Proposta"} criada para ${empresa}: ${titulo}` });
  res.json({ ...row, valor: parseFloat(row.valor ?? "0"), attachments: row.attachments ?? [] });
});

router.put("/proposals/:id", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  const oid = ownerId(req);
  if (!idValido(id)) { res.status(400).json({ error: "ID inválido" }); return; }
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
  if (req.body?.cobranca_ciclo !== undefined) updates.cobrancaCiclo = req.body.cobranca_ciclo === "mensal" ? "mensal" : null;
  const alvo = and(eq(proposalsTable.id, id), eq(proposalsTable.ownerId, oid), condDasPropostas(req, oid));
  // Depois do aceite do cliente, o que ele aceitou não muda: o código do documento mudaria.
  // O status, as observações e o contato continuam livres.
  const aceite = await aceiteDa(id);
  if (aceite && aceite.ownerId === oid) {
    const [atual] = await db.select().from(proposalsTable).where(alvo).limit(1);
    if (atual) {
      const depois = { ...atual, ...updates } as Proposal;
      const doc = documentoDaProposta(depois, (aceite.documento as DocumentoAceito).de, await anexosDoDocumento(depois));
      if (codigoDoDocumento(doc) !== aceite.codigo) {
        const contrato = atual.tipo === "contrato";
        res.status(409).json({
          error: `${contrato ? "Este contrato foi aceito" : "Esta proposta foi aceita"} pelo cliente em ${dataHoraDeBrasilia(aceite.aceitoEm).slice(0, 10)}: o texto, o valor, a validade e os arquivos aceitos não mudam. Para mudar, crie ${contrato ? "um novo contrato" : "uma nova proposta"}.`,
          aceita: true,
        });
        return;
      }
    }
  }
  const [row] = Object.keys(updates).length === 0
    ? await db.select().from(proposalsTable).where(alvo)
    : await db.update(proposalsTable).set(updates).where(alvo).returning();
  if (!row) { res.status(404).json({ error: "não encontrado" }); return; }
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Sistema", evento: "PROPOSTA_ATUALIZADA", detalhes: `Proposta #${id} → status: ${status || "editada"}` });
  res.json({ ...row, valor: parseFloat(row.valor ?? "0"), attachments: row.attachments ?? [] });
});

router.delete("/proposals/:id", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  const oid = ownerId(req);
  if (!idValido(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  // A proposta aceita pelo cliente é a prova do negócio: só a gestão apaga (e o comprovante vai junto).
  const aceite = await aceiteDa(id);
  if (aceite && aceite.ownerId === oid && alcance(req).tipo !== "todos") {
    res.status(403).json({ error: "Só a gestão (diretor ou gestor) apaga uma proposta aceita pelo cliente: o aceite é a prova do negócio." });
    return;
  }
  const apagadas = await db.delete(proposalsTable).where(and(eq(proposalsTable.id, id), eq(proposalsTable.ownerId, oid), condDasPropostas(req, oid))).returning({ id: proposalsTable.id });
  if (apagadas.length === 0) { res.status(404).json({ error: "Proposta não encontrada." }); return; }
  if (aceite && aceite.ownerId === oid) {
    await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Sistema", evento: "PROPOSTA_ACEITA_APAGADA", detalhes: `Proposta #${id} aceita por ${aceite.nome} (código ${codigoCurto(aceite.codigo)}) apagada, com o comprovante.` });
  }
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

// ── O link da proposta para o cliente: joeapp.com.br/proposta/<token> ───────
// Quem abre não precisa de conta. O JOE conta as aberturas e avisa o vendedor
// (o sino e o celular) na primeira e de novo depois de 6 h — o cliente que volta
// à proposta é um sinal de compra.
const tokenDoLink = () => randomBytes(24).toString("base64url");
async function garantirLink(oid: number, id: number): Promise<string | null> {
  const [p] = await db.select({ linkToken: proposalsTable.linkToken }).from(proposalsTable).where(and(eq(proposalsTable.id, id), eq(proposalsTable.ownerId, oid))).limit(1);
  if (!p) return null;
  if (p.linkToken) return p.linkToken;
  const novo = tokenDoLink();
  await db.update(proposalsTable).set({ linkToken: novo }).where(and(eq(proposalsTable.id, id), eq(proposalsTable.ownerId, oid), sql`${proposalsTable.linkToken} IS NULL`));
  const [depois] = await db.select({ linkToken: proposalsTable.linkToken }).from(proposalsTable).where(eq(proposalsTable.id, id)).limit(1);
  return depois?.linkToken ?? null;
}
const baseDoPedido = (req: Request) => enderecoDoLink({ appUrl: process.env.APP_URL, host: req.get("host"), protocolo: req.protocol });

router.post("/proposals/:id/link", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  const oid = ownerId(req);
  if (!idValido(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const [prop] = await db.select({ id: proposalsTable.id }).from(proposalsTable).where(and(eq(proposalsTable.id, id), eq(proposalsTable.ownerId, oid), condDasPropostas(req, oid)));
  if (!prop) { res.status(404).json({ error: "Proposta não encontrada." }); return; }
  const token = await garantirLink(oid, id);
  res.json({ url: `${baseDoPedido(req)}/proposta/${token}` });
});

// O comprovante do aceite (PDF) para quem é da empresa e alcança a proposta.
router.get("/proposals/:id/comprovante", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  const oid = ownerId(req);
  if (!idValido(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const [p] = await db.select().from(proposalsTable).where(and(eq(proposalsTable.id, id), eq(proposalsTable.ownerId, oid), condDasPropostas(req, oid))).limit(1);
  if (!p) { res.status(404).json({ error: "Proposta não encontrada." }); return; }
  const a = await aceiteDa(id);
  if (!a) { res.status(404).json({ error: "Esta proposta ainda não foi aceita pelo cliente." }); return; }
  mandarPdf(res, p, pdfDoAceite(p, a, p.linkToken ? `${baseDoPedido(req)}/proposta/${p.linkToken}` : null));
});

// POST /proposals/:id/email — envia a proposta por e-mail (SMTP real) com os anexos.
// body: { to, subject?, message? }
router.post("/proposals/:id/email", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  const oid = ownerId(req);
  if (!idValido(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const [prop] = await db.select().from(proposalsTable).where(and(eq(proposalsTable.id, id), eq(proposalsTable.ownerId, oid), condDasPropostas(req, oid)));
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

  // O link da proposta vai junto: é por ele que o JOE sabe quando o cliente abriu.
  const token = await garantirLink(oid, id);
  const link = token ? `${baseDoPedido(req)}/proposta/${token}` : null;
  const nomeDoDoc = prop.tipo === "contrato" ? "o contrato" : "a proposta";
  try {
    await sendEmailForOwner(oid, {
      to,
      subject,
      text: link ? `${message}\n\nVer ${nomeDoDoc} online: ${link}` : message,
      html: `<div style="font-family:Arial,sans-serif;color:#0f172a"><h2 style="color:#0f766e">${escHtml(prop.titulo)}</h2><p style="white-space:pre-wrap">${escHtml(message)}</p>${link ? `<p style="margin:24px 0"><a href="${escHtml(link)}" style="display:inline-block;background:#0f766e;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">Ver ${nomeDoDoc} online</a></p>` : ""}</div>`,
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

// ── A página pública da proposta (sem login) ────────────────────────────────
export const propostaPublicaRouter: IRouter = Router();
const vistas = new Map<string, { n: number; ate: number }>();
function demais(ip: string): boolean {
  const agora = Date.now();
  const j = vistas.get(ip);
  if (!j || j.ate < agora) { vistas.set(ip, { n: 1, ate: agora + 10 * 60_000 }); if (vistas.size > 20_000) vistas.clear(); return false; }
  return ++j.n > 120;
}
const tokenValido = (t: unknown): string | null => { const s = String(t ?? ""); return /^[A-Za-z0-9_-]{20,64}$/.test(s) ? s : null; };
async function propostaDoLink(req: Request): Promise<Proposal | null> {
  const token = tokenValido(req.params.token);
  if (!token) return null;
  const [p] = await db.select().from(proposalsTable).where(eq(proposalsTable.linkToken, token)).limit(1);
  // Reformulação PME (#17): o aceite online é o portal do cliente (Scale, ou o módulo no Personalizado).
  if (p && !(await empresaTemRecurso(p.ownerId ?? 0, "portais").catch(() => false))) return null;
  return p ?? null;
}
/** Quem abriu é da própria empresa (o vendedor conferindo o link): não conta. */
async function visitaInterna(req: Request, empresa: number | null): Promise<boolean> {
  const t = String(req.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!t || t.length > 200) return false;
  const s = await getSession(t).catch(() => undefined);
  if (!s) return false;
  if (s.role === "admin") return true;
  const [u] = await db.select({ companyId: usersTable.companyId }).from(usersTable).where(eq(usersTable.id, s.userId)).limit(1);
  return !!u && u.companyId === empresa;
}
export async function vendedorDaProposta(p: Proposal): Promise<number | null> {
  if (p.leadId) {
    const [l] = await db.select({ sellerId: leadsTable.sellerId }).from(leadsTable).where(and(eq(leadsTable.id, p.leadId), eq(leadsTable.ownerId, p.ownerId ?? 0))).limit(1);
    if (l?.sellerId) return l.sellerId;
  }
  // Sem negócio: o cadastro da Equipe de quem criou (o login com o mesmo nome e o e-mail do cadastro).
  const { rows } = await pool.query(
    `SELECT s.id FROM sellers s JOIN users u ON u.company_id = s.owner_id AND lower(trim(u.email)) = lower(trim(s.email))
      WHERE s.owner_id = $1 AND u.name = $2 LIMIT 1`, [p.ownerId, p.operador]);
  return (rows[0] as { id: number } | undefined)?.id ?? null;
}
propostaPublicaRouter.get("/publico/proposta/:token", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  const ip = ipDoPedido({ remoto: req.socket?.remoteAddress ?? null, encaminhado: req.headers["x-forwarded-for"] }) ?? "?";
  if (demais(ip)) { res.status(429).json({ error: "Muitas aberturas seguidas. Tente de novo em alguns minutos." }); return; }
  const p = await propostaDoLink(req);
  if (!p) { res.status(404).json({ error: "Este link não existe mais. Peça um novo a quem mandou." }); return; }
  const [emp] = await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, p.ownerId ?? 0)).limit(1);
  const interna = await visitaInterna(req, p.ownerId);
  if (!interna) {
    const [v] = await db.update(proposalsTable)
      .set({ aberturas: sql`${proposalsTable.aberturas} + 1`, abertaEm: sql`coalesce(${proposalsTable.abertaEm}, now())`, ultimaAberturaEm: new Date() })
      .where(eq(proposalsTable.id, p.id)).returning({ aberturas: proposalsTable.aberturas });
    // Um aviso na primeira abertura e de novo depois de 6 h (duas abas juntas não viram dois avisos).
    const { rows } = await pool.query(
      `UPDATE proposals SET aviso_abertura_em = now() WHERE id = $1 AND (aviso_abertura_em IS NULL OR aviso_abertura_em < now() - interval '6 hours') RETURNING id`, [p.id]);
    if (rows.length && p.ownerId) {
      const contrato = p.tipo === "contrato";
      const vezes = v?.aberturas ?? 1;
      void notificar({
        empresaId: p.ownerId, sellerId: await vendedorDaProposta(p), tipo: "proposta_aberta",
        titulo: `${contrato ? "Contrato aberto" : "Proposta aberta"}: ${p.empresa}`,
        mensagem: `"${p.titulo}" ${contrato ? "foi aberto" : "foi aberta"} agora${vezes > 1 ? ` (${vezes}ª vez)` : ""}.`,
        dados: { aba: contrato ? "contratos" : "propostas", proposta: p.id },
      }).catch(() => undefined);
    }
  }
  const anexos = ((p.attachments ?? []) as ProposalAttachment[]).filter((a) => a.name && /^[\w.\-]+$/.test(a.name));
  // Depois do aceite, a página mostra o documento aceito (o mesmo do comprovante).
  const aceite = await aceiteDa(p.id);
  const doc = aceite ? (aceite.documento as DocumentoAceito) : documentoDaProposta(p, emp?.nome ?? null, await anexosDoDocumento(p));
  const codigo = aceite ? aceite.codigo : codigoDoDocumento(doc);
  const sit = situacaoDoAceite({ tipo: p.tipo, status: p.status, validade: p.validade, aceita: !!aceite, hoje: hojeEmSaoPaulo() });
  const tk = encodeURIComponent(String(req.params.token));
  const cobranca = aceite && p.ownerId ? await cobrancaPublica(p.ownerId, p.id).catch(() => null) : null;
  const contaAsaas = !aceite && p.ownerId ? await contaAtiva(p.ownerId).catch(() => null) : null;
  res.json({
    tipo: doc.tipo, titulo: doc.titulo, cliente: doc.para, de: doc.de, valor: parseFloat(doc.valor), validade: doc.validade, conteudo: doc.conteudo,
    anexos: anexos.map((a) => ({ nome: a.filename, tamanho: a.size, url: `/api/publico/proposta/${tk}/anexo/${encodeURIComponent(a.name)}` })),
    interna,
    codigo, codigo_curto: codigoCurto(codigo),
    aceite: aceite ? { ...resumoDoAceite(aceite), comprovante: `/api/publico/proposta/${tk}/comprovante` } : null,
    pode_aceitar: sit.pode, motivo: sit.pode ? null : sit.texto,
    cobranca, cobranca_no_aceite: !!(contaAsaas && contaAsaas.auto),
  });
});
propostaPublicaRouter.get("/publico/proposta/:token/anexo/:nome", async (req, res): Promise<void> => {
  const p = await propostaDoLink(req);
  const nome = path.basename(String(req.params.nome ?? ""));
  const a = p ? ((p.attachments ?? []) as ProposalAttachment[]).find((x) => x.name === nome) : null;
  const abs = a ? path.join(uploadsDir, nome) : "";
  if (!a || !abs.startsWith(uploadsDir + path.sep) || !fs.existsSync(abs)) { res.status(404).json({ error: "Arquivo não encontrado." }); return; }
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(a.filename || nome)}"; filename*=UTF-8''${encodeURIComponent(a.filename || nome)}`);
  res.sendFile(abs);
});

// O aceite: o cliente confere e aceita com o nome, o e-mail e o CPF. O "codigo" que a
// página mostrou vem junto: se a proposta mudou enquanto ele lia, o aceite não vale.
const tentativasDeAceite = new Map<string, { n: number; ate: number }>();
function tentativasDemais(chave: string, max: number, janelaMs: number): boolean {
  const agora = Date.now();
  const j = tentativasDeAceite.get(chave);
  if (!j || j.ate < agora) { tentativasDeAceite.set(chave, { n: 1, ate: agora + janelaMs }); if (tentativasDeAceite.size > 20_000) tentativasDeAceite.clear(); return false; }
  return ++j.n > max;
}
propostaPublicaRouter.post("/publico/proposta/:token/aceite", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  const ip = ipDoPedido({ remoto: req.socket?.remoteAddress ?? null, encaminhado: req.headers["x-forwarded-for"] }) ?? null;
  if (tentativasDemais(`ip:${ip ?? "?"}`, 10, 10 * 60_000)) { res.status(429).json({ error: "Muitas tentativas seguidas. Espere alguns minutos e tente de novo." }); return; }
  const p = await propostaDoLink(req);
  if (!p || !p.ownerId) { res.status(404).json({ error: "Este link não existe mais. Peça um novo a quem mandou." }); return; }
  if (tentativasDemais(`p:${p.id}`, 20, 60 * 60_000)) { res.status(429).json({ error: "Muitas tentativas seguidas. Espere alguns minutos e tente de novo." }); return; }
  if (await visitaInterna(req, p.ownerId)) {
    res.status(403).json({ error: "Você está logado no JOE desta empresa: o aceite é do cliente. Para ver como ele vê, abra o link numa janela anônima." });
    return;
  }
  const b = (req.body ?? {}) as Record<string, unknown>;
  const nome = nomeValido(b.nome);
  if (!nome) { res.status(400).json({ error: "Escreva o nome completo (nome e sobrenome).", campo: "nome" }); return; }
  const email = emailValido(b.email);
  if (!email) { res.status(400).json({ error: "Confira o e-mail: é para ele que vai o comprovante.", campo: "email" }); return; }
  const cpf = cpfValido(b.cpf);
  if (!cpf) { res.status(400).json({ error: "Confira o CPF: os números não batem.", campo: "cpf" }); return; }
  if (b.concordo !== true) { res.status(400).json({ error: "Marque que leu e aceita.", campo: "concordo" }); return; }
  // O CNPJ é opcional: com ele, a cobrança sai no nome da empresa (e não no CPF de quem aceitou).
  const cnpjTexto = String(b.cnpj ?? "").trim();
  const cnpjDoc = cnpjTexto ? documentoDoPagador(cnpjTexto) : null;
  if (cnpjTexto && cnpjDoc?.tipo !== "cnpj") { res.status(400).json({ error: "Confira o CNPJ (ou deixe em branco para usar o CPF).", campo: "cnpj" }); return; }
  const visto = codigoHexValido(b.codigo);
  if (!visto) { res.status(400).json({ error: "Recarregue a página e tente de novo." }); return; }
  const sit = situacaoDoAceite({ tipo: p.tipo, status: p.status, validade: p.validade, aceita: !!(await aceiteDa(p.id)), hoje: hojeEmSaoPaulo() });
  if (!sit.pode) { res.status(409).json({ error: sit.texto, motivo: sit.motivo }); return; }
  const doc = documentoDaProposta(p, await nomeDaEmpresa(p.ownerId), await anexosDoDocumento(p));
  const codigo = codigoDoDocumento(doc);
  if (codigo !== visto) {
    res.status(409).json({ error: "A proposta mudou enquanto você lia. Recarregue a página para ver a versão nova antes de aceitar.", mudou: true });
    return;
  }
  const [a] = await db.insert(propostaAceitesTable).values({
    proposalId: p.id, ownerId: p.ownerId, nome, email, cpf, ip, navegador: String(req.get("user-agent") ?? "").slice(0, 400) || null, codigo, documento: doc,
  }).onConflictDoNothing({ target: propostaAceitesTable.proposalId }).returning();
  if (!a) { res.status(409).json({ error: `${p.tipo === "contrato" ? "Este contrato já foi aceito" : "Esta proposta já foi aceita"}.`, motivo: "aceita" }); return; }
  await db.update(proposalsTable).set({ status: "aprovado" }).where(eq(proposalsTable.id, p.id));
  const contrato = p.tipo === "contrato";
  const quando = dataHoraDeBrasilia(a.aceitoEm);
  await db.insert(auditLogsTable).values({
    ownerId: p.ownerId, operador: "Cliente (pelo link)", evento: "PROPOSTA_ACEITA",
    detalhes: `${nome} (${email}, CPF ${mascararCpf(cpf)}) aceitou ${contrato ? "o contrato" : "a proposta"} #${p.id} "${p.titulo}" (${p.empresa}) em ${quando}, IP ${ip ?? "?"} — código ${codigoCurto(codigo)}.`,
  });
  if (p.leadId) {
    await db.insert(leadHistoryTable).values({
      ownerId: p.ownerId, leadId: p.leadId, tipo: contrato ? "contrato" : "proposta", operador: "Cliente (pelo link)",
      titulo: `${contrato ? "Contrato aceito" : "Proposta aceita"} pelo cliente`,
      descricao: `"${p.titulo}" — aceito por ${nome} em ${quando}. Código do documento ${codigoCurto(codigo)}.`,
    }).catch(() => undefined);
  }
  const valor = parseFloat(p.valor ?? "0");
  void notificar({
    empresaId: p.ownerId, sellerId: await vendedorDaProposta(p), tambemGestao: true, tipo: "proposta_aceita",
    titulo: `${contrato ? "Contrato aceito" : "Proposta aceita"}: ${p.empresa}`,
    mensagem: `${nome} aceitou "${p.titulo}"${valor > 0 ? ` (${reais(valor)})` : ""}.`,
    dados: { aba: contrato ? "contratos" : "propostas", proposta: p.id },
  }).catch(() => undefined);
  const link = `${baseDoPedido(req)}/proposta/${p.linkToken}`;
  // A cobrança pelo Asaas da empresa (se conectado e ligado): a página espera até 9 s
  // para mostrar "Pagar agora"; passando disso, ela continua e o link vai no e-mail.
  const geracao = cobrarNoAceite({ ...p, status: "aprovado" }, { nome, email, cpf }, cnpjDoc?.numero ?? null)
    .catch((err) => { logger.warn({ proposta: p.id, msg: String((err as Error)?.message ?? "").slice(0, 200) }, "[aceite] a cobrança não foi gerada"); return null; });
  const naHora = await Promise.race([geracao, new Promise<"demorou">((ok) => setTimeout(() => ok("demorou"), 9_000))]);
  const vaiEmail = await isEmailConfiguredForOwner(p.ownerId).catch(() => false);
  if (vaiEmail) {
    void (async () => {
      const c = await geracao;
      await enviarComprovantes(p, a, link, c && c.link ? c : null);
    })().catch((err) => logger.warn({ proposta: p.id, msg: String((err as Error)?.message ?? "").slice(0, 200) }, "[aceite] o comprovante não saiu por e-mail"));
  }
  const tk = encodeURIComponent(String(req.params.token));
  const pagar = naHora !== "demorou" && naHora && naHora.link && ["aguardando", "vencida"].includes(naHora.status)
    ? { link: naHora.link, status: naHora.status, valor: naHora.valor, vencimento: naHora.vencimento, mensal: naHora.ciclo === "mensal", pago_em: null }
    : null;
  res.json({
    ok: true, aceite: { ...resumoDoAceite(a), comprovante: `/api/publico/proposta/${tk}/comprovante` }, email: vaiEmail,
    cobranca: pagar, cobranca_gerando: naHora === "demorou",
  });
});
propostaPublicaRouter.get("/publico/proposta/:token/comprovante", async (req, res): Promise<void> => {
  const ip = ipDoPedido({ remoto: req.socket?.remoteAddress ?? null, encaminhado: req.headers["x-forwarded-for"] }) ?? "?";
  if (demais(ip)) { res.status(429).json({ error: "Muitas aberturas seguidas. Tente de novo em alguns minutos." }); return; }
  const p = await propostaDoLink(req);
  if (!p) { res.status(404).json({ error: "Este link não existe mais. Peça um novo a quem mandou." }); return; }
  const a = await aceiteDa(p.id);
  if (!a) { res.status(404).json({ error: "Esta proposta ainda não foi aceita." }); return; }
  mandarPdf(res, p, pdfDoAceite(p, a, `${baseDoPedido(req)}/proposta/${p.linkToken}`));
});

// O comprovante por e-mail: para o cliente (o e-mail que ele escreveu) e para o vendedor
// (ou quem criou a proposta), pela conta de e-mail da empresa (ou a do JOE).
async function emailDoVendedor(p: Proposal): Promise<string | null> {
  const sid = await vendedorDaProposta(p);
  if (sid) {
    const { rows } = await pool.query(`SELECT email FROM sellers WHERE id = $1 AND owner_id = $2`, [sid, p.ownerId]);
    const e = emailValido((rows[0] as { email?: string } | undefined)?.email);
    if (e) return e;
  }
  const { rows } = await pool.query(`SELECT email FROM users WHERE company_id = $1 AND name = $2 LIMIT 1`, [p.ownerId, p.operador]);
  return emailValido((rows[0] as { email?: string } | undefined)?.email);
}
async function enviarComprovantes(p: Proposal, a: PropostaAceite, link: string, pagamento: CobrancaParaTela | null = null): Promise<void> {
  if (!p.ownerId) return;
  const doc = a.documento as DocumentoAceito;
  const nomeDoc = doc.tipo === "contrato" ? "o contrato" : "a proposta";
  const anexo = [{ filename: nomeDoComprovante(p), content: pdfDoAceite(p, a, link), contentType: "application/pdf" }];
  const quando = dataHoraDeBrasilia(a.aceitoEm);
  const codigo = codigoCurto(a.codigo);
  const de = doc.de ? ` de ${doc.de}` : "";
  const caixa = (titulo: string, linhas: string[]) => `<div style="font-family:Arial,sans-serif;color:#0f172a;max-width:560px"><h2 style="color:#0f766e;margin:0 0 12px">${escHtml(titulo)}</h2>${linhas.map((l) => `<p style="margin:0 0 10px;line-height:1.5">${l}</p>`).join("")}<p style="margin:18px 0"><a href="${escHtml(link)}" style="display:inline-block;background:#0f766e;color:#fff;text-decoration:none;font-weight:700;padding:11px 18px;border-radius:8px">Ver ${nomeDoc} online</a></p><p style="color:#64748b;font-size:12px">O comprovante em PDF vai anexo. Código do documento: <b>${escHtml(codigo)}</b></p></div>`;
  // Com a cobrança gerada, o e-mail do cliente leva o link de pagamento.
  const vence = pagamento?.vencimento ? ` (vence em ${pagamento.vencimento.slice(8, 10)}/${pagamento.vencimento.slice(5, 7)}/${pagamento.vencimento.slice(0, 4)})` : "";
  const pagarTexto = pagamento?.link ? `\n\nPagamento${pagamento.ciclo === "mensal" ? " (assinatura mensal)" : ""}: ${reais(pagamento.valor)}${vence} — Pix, boleto ou cartão: ${pagamento.link}` : "";
  const pagarHtml = pagamento?.link ? `<p style="margin:0 0 10px;line-height:1.5">Pagamento${pagamento.ciclo === "mensal" ? " (assinatura mensal)" : ""}: <b>${escHtml(reais(pagamento.valor))}</b>${escHtml(vence)} — Pix, boleto ou cartão.</p><p style="margin:14px 0 4px"><a href="${escHtml(pagamento.link)}" style="display:inline-block;background:#16a34a;color:#fff;text-decoration:none;font-weight:700;padding:11px 18px;border-radius:8px">Pagar agora</a></p>` : "";
  try {
    await sendEmailForOwner(p.ownerId, {
      to: [a.email],
      subject: `Comprovante: você aceitou ${nomeDoc} "${doc.titulo}"${de}`,
      text: `Olá, ${a.nome.split(" ")[0]}!\n\nVocê aceitou ${nomeDoc} "${doc.titulo}"${de} em ${quando}.\nCódigo do documento: ${codigo}${pagarTexto}\n\nO comprovante em PDF vai anexo. Ver ${nomeDoc} online: ${link}`,
      html: caixa(`Você aceitou ${nomeDoc} "${doc.titulo}"`, [`Olá, ${escHtml(a.nome.split(" ")[0] ?? "")}!`, `Você aceitou ${escHtml(nomeDoc)} <b>${escHtml(doc.titulo)}</b>${escHtml(de)} em ${escHtml(quando)}.`, ...(pagarHtml ? [pagarHtml] : [])]),
      attachments: anexo,
    });
    await db.update(propostaAceitesTable).set({ emailClienteEm: new Date() }).where(eq(propostaAceitesTable.id, a.id));
  } catch (err) {
    logger.warn({ proposta: p.id, msg: String((err as Error)?.message ?? "").slice(0, 200) }, "[aceite] o comprovante não foi para o cliente");
  }
  const vendedor = await emailDoVendedor(p);
  if (!vendedor || vendedor === a.email) return;
  try {
    await sendEmailForOwner(p.ownerId, {
      to: [vendedor],
      subject: `${a.nome} aceitou ${nomeDoc} "${doc.titulo}"`,
      text: `${a.nome} (${a.email}) aceitou ${nomeDoc} "${doc.titulo}" para ${doc.para} em ${quando}, pelo link.\nCódigo do documento: ${codigo}\n\nO comprovante em PDF vai anexo.`,
      html: caixa(`${a.nome} aceitou ${nomeDoc}`, [`<b>${escHtml(a.nome)}</b> (${escHtml(a.email)}) aceitou ${escHtml(nomeDoc)} <b>${escHtml(doc.titulo)}</b> para ${escHtml(doc.para)} em ${escHtml(quando)}, pelo link.`]),
      attachments: anexo,
    });
    await db.update(propostaAceitesTable).set({ emailVendedorEm: new Date() }).where(eq(propostaAceitesTable.id, a.id));
  } catch (err) {
    logger.warn({ proposta: p.id, msg: String((err as Error)?.message ?? "").slice(0, 200) }, "[aceite] o comprovante não foi para o vendedor");
  }
}

function escHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

export default router;
