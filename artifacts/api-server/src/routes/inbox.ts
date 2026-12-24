import { Router, type IRouter, type Request, type Response } from "express";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db, leadsTable, contactsTable, proposalsTable, leadHistoryTable, boardListsTable, companiesTable } from "@workspace/db";
import { alcance, condDoAlcance } from "../lib/alcance";
import {
  isInboxConfiguredForOwner,
  pastasDaConta,
  listInboxMessages,
  getInboxMessage,
  anexoDaMensagem,
  anexosParaReenviar,
  guardarNaPasta,
  apagarDeVez,
  marcarMensagem,
  mensagensDoContato,
  archiveMessage,
  deleteMessage,
} from "../lib/inbox";
import { enviarDaCaixa, montarRascunho, splitList, type EmailDaCaixa } from "../lib/email";
import {
  ANEXOS_MAX_BYTES, cabecalhoDoAnexo, comoEntregar, empresaDoEndereco, enderecosDoParametro, idDeMensagem, lerAnexosParaEnviar, lerManterAnexos, paginaDoParametro,
  pastaDoParametro, referencias, textoDaBusca,
} from "../lib/email-regras";
import { ownerId } from "../lib/tenant";
import { getModel, geminiUserError } from "../lib/gemini";
import {
  SISTEMA_RESPOSTA, contraparte, etapaLegivel, lerRespostaDaIa, montarPedidoDaResposta, pedidoDoVendedor, respostaAtual, textoParaIa,
  type FatosDaResposta, type NegocioParaIa,
} from "../lib/email-ia-regras";
import { anotarNoHistorico } from "../lib/email-historico";
import { crmPorEmail } from "../lib/crm-contexto";
import { criarLembretes, dispensarLembrete, listarLembretes, mensagemDoLembrete, resolverLembretes } from "../lib/email-lembretes";
import { lerDiasDoLembrete } from "../lib/lembrete-regras";
import { agendarEmail, cancelarAgendado, listarAgendados } from "../lib/emails-agendados";
import { CAMPOS, lerAgendamento, lerModelo, preencherModelo, valoresDosCampos } from "../lib/email-modelos-regras";
import { isEmailConfiguredForOwner } from "../lib/email";
import { pool } from "@workspace/db";
import { comecarSequencia, enderecoDoNegocio, passosPreenchidos, problemaDoPasso, valoresDoNegocio } from "../lib/email-sequencias";
import { SEQUENCIAS_MAX, horaDoPasso, lerSequencia, type Passo } from "../lib/sequencia-regras";

const router: IRouter = Router();

const NOT_CONFIGURED_MSG =
  "Caixa de entrada não configurada. Salve um e-mail Gmail, Yahoo ou o do domínio da empresa (com o servidor IMAP) em Configurações > Integração de E-mail.";

const pastaDe = (req: Request) => pastaDoParametro((req.query as Record<string, unknown> | undefined)?.folder);
const falha = (res: Response, err: unknown, padrao: string) => res.status(502).json({ error: err instanceof Error ? err.message : padrao });

/** A conta da empresa está pronta para ler a caixa? Senão, 400 com o caminho. */
async function pronta(req: Request, res: Response): Promise<number | null> {
  const oid = ownerId(req);
  if (!(await isInboxConfiguredForOwner(oid))) { res.status(400).json({ error: NOT_CONFIGURED_MSG }); return null; }
  return oid;
}
function uidDe(req: Request, res: Response): number | null {
  const uid = Number(req.params.uid);
  if (!Number.isInteger(uid) || uid <= 0) { res.status(400).json({ error: "UID inválido." }); return null; }
  return uid;
}

// ── As pastas da conta (as que existem nesse provedor) e as não lidas ───────
router.get("/inbox/pastas", async (req, res): Promise<void> => {
  const oid = await pronta(req, res); if (oid === null) return;
  try {
    res.json(await pastasDaConta(oid));
  } catch (err) {
    req.log.error({ err }, "Falha ao listar as pastas do e-mail (IMAP)");
    falha(res, err, "Falha ao acessar o e-mail.");
  }
});

// ── A lista: uma página da pasta, ou a busca no servidor ────────────────────
router.get("/inbox/messages", async (req, res): Promise<void> => {
  const oid = await pronta(req, res); if (oid === null) return;
  const q = req.query as Record<string, unknown>;
  const pasta = pastaDe(req);
  try {
    const r = await listInboxMessages(oid, { pasta, q: textoDaBusca(q.q), pagina: paginaDoParametro(q.pagina) });
    res.json({ ...r, folder: r.pasta });
  } catch (err) {
    req.log.error({ err, pasta }, "Falha ao listar caixa de entrada (IMAP)");
    falha(res, err, "Falha ao acessar a caixa de entrada.");
  }
});

// ── O e-mail na ficha do cliente (melhorias-56) ─────────────────────────────

// Os e-mails trocados com o contato (o endereço do negócio e o do cliente vinculado).
router.get("/inbox/do-contato", async (req, res): Promise<void> => {
  const q = req.query as Record<string, unknown>;
  const enderecos = enderecosDoParametro(q.emails);
  if (!enderecos.length) { res.status(400).json({ error: "Este contato não tem e-mail válido." }); return; }
  const oid = await pronta(req, res); if (oid === null) return;
  try {
    res.json(await mensagensDoContato(oid, enderecos, paginaDoParametro(q.pagina)));
  } catch (err) {
    req.log.error({ err }, "Falha ao buscar os e-mails do contato (IMAP)");
    falha(res, err, "Falha ao buscar os e-mails deste contato.");
  }
});

// Quem é esse endereço no CRM: o negócio (o vendedor só vê o dele; o dos outros
// vira só um aviso) e o cliente. Não precisa da caixa ligada: é só o banco.
router.get("/inbox/quem", async (req, res): Promise<void> => {
  const [endereco] = enderecosDoParametro((req.query as Record<string, unknown>).email);
  if (!endereco) { res.status(400).json({ error: "E-mail inválido." }); return; }
  const oid = ownerId(req);
  const a = alcance(req);
  const doEndereco = sql`lower(trim(${leadsTable.email})) = ${endereco}`;
  const negocios = await db.select({ id: leadsTable.id, nome: leadsTable.nome, empresa: leadsTable.empresa, estagio: leadsTable.estagio, listId: leadsTable.listId, valor: leadsTable.valor, sellerId: leadsTable.sellerId })
    .from(leadsTable).where(and(eq(leadsTable.ownerId, oid), doEndereco)).orderBy(desc(leadsTable.id)).limit(10);
  const visivel = negocios.find((l) => a.tipo === "todos" || (a.tipo === "meus" && l.sellerId === a.sellerId));
  const [cliente] = await db.select({ id: contactsTable.id, nome: contactsTable.nome, empresa: contactsTable.empresa })
    .from(contactsTable).where(and(eq(contactsTable.ownerId, oid), sql`lower(trim(${contactsTable.email})) = ${endereco}`)).limit(1);
  res.json({
    email: endereco,
    lead: visivel ? { id: visivel.id, nome: visivel.nome, empresa: visivel.empresa, estagio: visivel.estagio, list_id: visivel.listId, valor: Number(visivel.valor) } : null,
    outro: !visivel && negocios.length > 0,
    contato: cliente ?? null,
    empresa_sugerida: empresaDoEndereco(endereco),
  });
});

// ── Uma mensagem (o corpo, os destinatários e a lista de anexos) ────────────
router.get("/inbox/messages/:uid", async (req, res): Promise<void> => {
  const uid = uidDe(req, res); if (uid === null) return;
  const oid = await pronta(req, res); if (oid === null) return;
  const pasta = pastaDe(req);
  try {
    res.json(await getInboxMessage(oid, uid, pasta));
  } catch (err) {
    req.log.error({ err, uid, pasta }, "Falha ao abrir mensagem da caixa de entrada (IMAP)");
    falha(res, err, "Falha ao abrir a mensagem.");
  }
});

// ── Um anexo: foto e PDF abrem no navegador; o resto só baixa, sem rodar nada ──
router.get("/inbox/messages/:uid/anexos/:n", async (req, res): Promise<void> => {
  const uid = uidDe(req, res); if (uid === null) return;
  const n = Number(req.params.n);
  if (!Number.isInteger(n) || n < 0 || n > 200) { res.status(400).json({ error: "Anexo inválido." }); return; }
  const oid = await pronta(req, res); if (oid === null) return;
  try {
    const a = await anexoDaMensagem(oid, uid, pastaDe(req), n);
    const { tipo, disposicao } = comoEntregar(a.tipo);
    res.set({
      "Content-Type": tipo,
      "Content-Disposition": cabecalhoDoAnexo(a.nome, disposicao),
      "Content-Length": String(a.conteudo.length),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'; img-src data:; object-src 'self'",
      "Cache-Control": "private, no-store",
    });
    res.end(a.conteudo);
  } catch (err) {
    req.log.error({ err, uid, n }, "Falha ao baixar anexo (IMAP)");
    falha(res, err, "Falha ao baixar o anexo.");
  }
});

// ── Lida / com estrela ───────────────────────────────────────────────────────
router.post("/inbox/messages/:uid/flags", async (req, res): Promise<void> => {
  const uid = uidDe(req, res); if (uid === null) return;
  const oid = await pronta(req, res); if (oid === null) return;
  const seen = typeof req.body?.seen === "boolean" ? req.body.seen : undefined;
  const flagged = typeof req.body?.flagged === "boolean" ? req.body.flagged : undefined;
  try {
    await marcarMensagem(oid, uid, pastaDe(req), { seen, flagged });
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err, uid }, "Falha ao atualizar flag da mensagem (IMAP)");
    falha(res, err, "Falha ao atualizar a mensagem.");
  }
});

// ── Arquivar ─────────────────────────────────────────────────────────────────
router.post("/inbox/messages/:uid/archive", async (req, res): Promise<void> => {
  const uid = uidDe(req, res); if (uid === null) return;
  const oid = await pronta(req, res); if (oid === null) return;
  try {
    await archiveMessage(oid, uid, pastaDe(req));
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err, uid }, "Falha ao arquivar mensagem (IMAP)");
    falha(res, err, "Falha ao arquivar a mensagem.");
  }
});

// ── Excluir (vai para a Lixeira; da Lixeira e dos Rascunhos, sai de vez) ─────
router.delete("/inbox/messages/:uid", async (req, res): Promise<void> => {
  const uid = uidDe(req, res); if (uid === null) return;
  const oid = await pronta(req, res); if (oid === null) return;
  try {
    await deleteMessage(oid, uid, pastaDe(req));
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err, uid }, "Falha ao excluir mensagem (IMAP)");
    falha(res, err, "Falha ao excluir a mensagem.");
  }
});

/**
 * O e-mail que chega do navegador (o enviar e o rascunho): destinatários, assunto,
 * texto, os anexos novos (base64) e os que vêm de outra mensagem (Encaminhar ou o
 * rascunho reaberto), a conversa (In-Reply-To/References) e o rascunho de origem.
 */
async function lerEmail(oid: number, b: Record<string, unknown>, exigeDestino: boolean): Promise<{ email: EmailDaCaixa; rascunho: number | null } | { erro: string }> {
  const to = splitList(b.to), cc = splitList(b.cc), bcc = splitList(b.bcc);
  const subject = String(b.subject ?? "").trim().slice(0, 500);
  const text = String(b.text ?? "").slice(0, 200_000);
  if (exigeDestino && (!to.length || !subject)) return { erro: "Preencha destinatário e assunto." };
  if (to.length + cc.length + bcc.length > 100) return { erro: "No máximo 100 destinatários por e-mail." };
  const manter = lerManterAnexos(b.manter_anexos);
  const deOutra = manter ? await anexosParaReenviar(oid, manter.uid, manter.pasta, manter.indices) : [];
  const usados = deOutra.reduce((s, a) => s + a.content.length, 0);
  if (usados > ANEXOS_MAX_BYTES) return { erro: "Os anexos passam de 18 MB. Mande os arquivos maiores por um link (Google Drive, por exemplo)." };
  const novos = lerAnexosParaEnviar(b.anexos, usados);
  if ("erro" in novos) return { erro: novos.erro };
  const r = Number(b.rascunho_uid);
  return {
    email: {
      to, cc, bcc, subject, text, attachments: [...deOutra, ...novos.anexos],
      inReplyTo: idDeMensagem(b.in_reply_to), references: referencias(b.references),
    },
    rascunho: Number.isInteger(r) && r > 0 ? r : null,
  };
}

// ── Enviar (escrever, responder, responder a todos, encaminhar, o rascunho) ──
router.post("/inbox/send", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const lido = await lerEmail(oid, (req.body ?? {}) as Record<string, unknown>, true).catch((err: unknown) => ({ erro: err instanceof Error ? err.message : "Falha ao ler os anexos." }));
  if ("erro" in lido) { res.status(400).json({ error: lido.erro }); return; }
  let enviado: Awaited<ReturnType<typeof enviarDaCaixa>>;
  try {
    enviado = await enviarDaCaixa(oid, lido.email);
  } catch (err) {
    req.log.error({ err }, "Falha ao enviar e-mail pela Caixa de Entrada");
    falha(res, err, "Falha ao enviar o e-mail.");
    return;
  }
  // Saiu. Agora, a cópia em Enviados (onde o servidor não guarda sozinho) e o rascunho que virou e-mail.
  const leitura = await isInboxConfiguredForOwner(oid).catch(() => false);
  let enviados: "servidor" | "joe" | "nao" = enviado.servidorGuarda ? "servidor" : "nao";
  if (leitura && !enviado.servidorGuarda) {
    enviados = await guardarNaPasta(oid, "sent", enviado.copia, ["\\Seen"]).then(() => "joe" as const)
      .catch((err) => { req.log.warn({ err }, "E-mail enviado, mas a cópia não entrou em Enviados"); return "nao" as const; });
  }
  if (leitura && lido.rascunho) await apagarDeVez(oid, "drafts", lido.rascunho).catch((err) => req.log.warn({ err }, "E-mail enviado, mas o rascunho ficou"));
  // O registro no histórico não segura o envio: se falhar, fica no log e o e-mail já saiu.
  const anotado = await anotarNoHistorico(oid, lido.email, req.user?.name ?? "Sistema", alcance(req))
    .catch((err) => { req.log.warn({ msg: err instanceof Error ? err.message : String(err) }, "[historico] e-mail enviado, mas o registro no negócio falhou"); return { negocios: [], outros: 0, pares: [] }; });
  // O lembrete de resposta (melhorias-64): só para os contatos com negócio, nos dias que a pessoa escolheu.
  const dias = lerDiasDoLembrete((req.body ?? {}).lembrete_dias);
  await resolverLembretes(oid, anotado.pares.map((p) => p.leadId)).catch(() => undefined);
  const lembretes = await criarLembretes({ oid, userId: req.user?.userId ?? null, pares: anotado.pares, assunto: lido.email.subject, messageId: enviado.messageId, dias })
    .catch((err) => { req.log.warn({ msg: err instanceof Error ? err.message : String(err) }, "[lembretes] e-mail enviado, mas o lembrete não foi criado"); return 0; });
  res.json({ ok: true, enviados, historico: { negocios: anotado.negocios, outros: anotado.outros }, lembretes });
});

// ── O rascunho: guarda em Rascunhos (substituindo o anterior, se veio de um) ──
router.post("/inbox/rascunhos", async (req, res): Promise<void> => {
  const oid = await pronta(req, res); if (oid === null) return;
  const lido = await lerEmail(oid, (req.body ?? {}) as Record<string, unknown>, false).catch((err: unknown) => ({ erro: err instanceof Error ? err.message : "Falha ao ler os anexos." }));
  if ("erro" in lido) { res.status(400).json({ error: lido.erro }); return; }
  try {
    const raw = await montarRascunho(oid, lido.email);
    const uid = await guardarNaPasta(oid, "drafts", raw, ["\\Draft", "\\Seen"]);
    // O antigo sai só quando o novo tem UID conhecido (sem ele, o navegador ainda aponta para o antigo).
    if (lido.rascunho && uid) await apagarDeVez(oid, "drafts", lido.rascunho).catch((err) => req.log.warn({ err }, "O rascunho novo entrou, mas o antigo ficou"));
    // Os anexos agora moram no rascunho: o navegador passa a apontar para eles (sem mandar os arquivos de novo).
    res.json({ ok: true, uid, anexos: (lido.email.attachments ?? []).map((a, n) => ({ n, nome: a.filename, tamanho: a.content.length })) });
  } catch (err) {
    req.log.error({ err }, "Falha ao guardar o rascunho (IMAP)");
    falha(res, err, "Falha ao guardar o rascunho.");
  }
});

// ── O JOE responde (melhorias-58): o resumo da conversa e a resposta, com o que o CRM sabe ──
// O e-mail aberto, o negócio do contato (só o que o vendedor pode ver: o mesmo alcance do Kanban),
// as propostas, o histórico e os outros e-mails com ele vão para a IA da plataforma (ou a chave da
// empresa); o vendedor revisa no compositor e envia. Gasta os créditos de IA da empresa (402 sem saldo).
const prazo = <T>(p: Promise<T>, ms: number): Promise<T> => new Promise<T>((ok, nao) => {
  const r = setTimeout(() => nao(new Error("prazo")), ms); r.unref?.();
  p.then((v) => { clearTimeout(r); ok(v); }, (e) => { clearTimeout(r); nao(e); });
});

router.post("/inbox/joe-responde", async (req, res): Promise<void> => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const uid = Number(b.uid);
  if (!Number.isInteger(uid) || uid <= 0) { res.status(400).json({ error: "Mensagem inválida." }); return; }
  const pasta = pastaDoParametro(b.folder);
  const oid = await pronta(req, res); if (oid === null) return;
  const model = getModel({ chaveOpenAi: req.iaChaveOpenAi, generationConfig: { responseMimeType: "application/json", temperature: 0.5 }, systemInstruction: SISTEMA_RESPOSTA });
  if (!model) { res.status(503).json({ error: "A IA do JOE não está configurada no servidor." }); return; }
  let m: Awaited<ReturnType<typeof getInboxMessage>>;
  try {
    m = await getInboxMessage(oid, uid, pasta);
  } catch (err) {
    req.log.error({ err, uid, pasta }, "[joe-responde] não consegui abrir a mensagem (IMAP)");
    falha(res, err, "Falha ao abrir a mensagem.");
    return;
  }
  const quem = contraparte(m);
  const [crm, conversa, empresa] = await Promise.all([
    crmPorEmail(oid, alcance(req), quem.enderecos),
    quem.enderecos.length ? prazo(mensagensDoContato(oid, quem.enderecos, 0), 8000).catch(() => null) : Promise.resolve(null),
    db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, oid)).limit(1).then((r) => r[0]?.nome ?? "").catch(() => ""),
  ]);
  const conta = String(m.conta ?? "").toLowerCase();
  const outros = (conversa?.messages ?? []).filter((x) => !(x.uid === uid && x.pasta === pasta) && !(m.message_id && x.subject === m.subject && x.date === m.date)).slice(0, 8);
  const vendedor = req.user?.name ?? "";
  const pedido = pedidoDoVendedor(b.pedido);
  const fatos: FatosDaResposta = {
    hoje: new Date(), vendedor, empresa,
    email: { de: m.from, para: m.to, cc: m.cc, data: m.date, assunto: m.subject, texto: textoParaIa(m.text, m.html), doVendedor: quem.doVendedor },
    negocio: crm.negocio, outroVendedor: crm.outro, cliente: crm.cliente ? { nome: crm.cliente.nome ?? "", empresa: crm.cliente.empresa } : null,
    propostas: crm.propostas, historico: crm.historico,
    emails: outros.map((x) => ({ quando: x.date, enviado: !!x.de_email && x.de_email === conta, assunto: x.subject })),
    pedido, atual: pedido ? respostaAtual(b.atual) : "",
  };
  try {
    const result = await model.generateContent(montarPedidoDaResposta(fatos));
    const r = lerRespostaDaIa(result.response.text(), vendedor);
    if (!r) { res.status(502).json({ error: "O JOE não conseguiu escrever a resposta agora. Tente de novo." }); return; }
    const n = crm.negocio;
    res.json({
      ...r,
      contexto: {
        negocio: n ? { id: n.id, nome: n.nome, empresa: n.empresa, etapa: n.etapa, valor: n.valor } : null,
        outro: crm.outro, cliente: crm.cliente ? { id: crm.cliente.id, nome: crm.cliente.nome } : null,
        propostas: crm.propostas.length, historico: crm.historico.length, emails: outros.length,
      },
    });
  } catch (err) {
    req.log.warn({ msg: err instanceof Error ? err.message : String(err) }, "[joe-responde] a IA falhou");
    const ge = geminiUserError(err, "O JOE não conseguiu escrever a resposta agora. Tente de novo.");
    res.status(ge.status).json({ error: ge.error });
  }
});

// ── Modelos de e-mail da equipe (melhorias-62) ───────────────────────────────
// Qualquer pessoa com o E-mail usa e cria; apagar e trocar um modelo, quem criou ou a gestão.
const daGestao = (req: Request) => ["admin", "diretor", "gestor"].includes(String(req.user?.role ?? ""));
const MODELOS_MAX = 200;

router.get("/inbox/modelos", async (req, res): Promise<void> => {
  const oid = ownerId(req), eu = req.user?.userId ?? null;
  const { rows } = await pool.query(
    `SELECT id, nome, assunto, corpo, criado_por, criado_por_nome, atualizado_em FROM email_modelos WHERE owner_id = $1 ORDER BY lower(nome) LIMIT $2`, [oid, MODELOS_MAX]);
  res.json({ modelos: rows.map((m) => ({ id: m.id, nome: m.nome, assunto: m.assunto, corpo: m.corpo, de: m.criado_por_nome, atualizado_em: m.atualizado_em, pode_mudar: daGestao(req) || m.criado_por === eu })) });
});

router.post("/inbox/modelos", async (req, res): Promise<void> => {
  const oid = ownerId(req), eu = req.user?.userId ?? null;
  const m = lerModelo((req.body ?? {}) as Record<string, unknown>);
  if ("erro" in m) { res.status(400).json({ error: m.erro }); return; }
  const { rows: [ja] } = await pool.query(`SELECT id, criado_por FROM email_modelos WHERE owner_id = $1 AND lower(nome) = lower($2)`, [oid, m.nome]);
  if (ja) {
    if (!(daGestao(req) || ja.criado_por === eu)) { res.status(403).json({ error: "Já existe um modelo com esse nome, de outra pessoa da equipe. Escolha outro nome." }); return; }
    await pool.query(`UPDATE email_modelos SET assunto = $2, corpo = $3, atualizado_em = now() WHERE id = $1`, [ja.id, m.assunto, m.corpo]);
    res.json({ ok: true, id: ja.id, atualizado: true });
    return;
  }
  const { rows: [c] } = await pool.query(`SELECT count(*)::int AS n FROM email_modelos WHERE owner_id = $1`, [oid]);
  if ((c?.n ?? 0) >= MODELOS_MAX) { res.status(400).json({ error: `A empresa já tem ${MODELOS_MAX} modelos. Apague algum para criar outro.` }); return; }
  const { rows: [novo] } = await pool.query(
    `INSERT INTO email_modelos (owner_id, nome, assunto, corpo, criado_por, criado_por_nome) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [oid, m.nome, m.assunto, m.corpo, eu, req.user?.name ?? null]);
  res.json({ ok: true, id: novo.id });
});

router.delete("/inbox/modelos/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "Modelo inválido." }); return; }
  const { rowCount } = await pool.query(`DELETE FROM email_modelos WHERE id = $1 AND owner_id = $2 AND ($3::boolean OR criado_por = $4)`,
    [id, ownerId(req), daGestao(req), req.user?.userId ?? null]);
  if (!rowCount) { res.status(404).json({ error: "Modelo não encontrado (ou é de outra pessoa da equipe)." }); return; }
  res.json({ ok: true });
});

// O modelo preenchido para quem vai receber: o contato e o negócio que quem escreve enxerga no Kanban.
router.post("/inbox/modelos/:id/preencher", async (req, res): Promise<void> => {
  const id = Number(req.params.id), oid = ownerId(req);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "Modelo inválido." }); return; }
  const { rows: [m] } = await pool.query(`SELECT assunto, corpo FROM email_modelos WHERE id = $1 AND owner_id = $2`, [id, oid]);
  if (!m) { res.status(404).json({ error: "Modelo não encontrado." }); return; }
  const [endereco] = splitList((req.body ?? {}).para).map((s) => (/[^\s<>"',;]+@[^\s<>"',;]+/.exec(s)?.[0] ?? "").toLowerCase()).filter(Boolean);
  let contato: string | null = null, empresa: string | null = null, proposta: string | null = null, valor: number | null = null;
  if (endereco) {
    const [cli] = await db.select({ id: contactsTable.id, nome: contactsTable.nome, empresa: contactsTable.empresa })
      .from(contactsTable).where(and(eq(contactsTable.ownerId, oid), sql`lower(trim(${contactsTable.email})) = ${endereco}`)).limit(1);
    const doEndereco = sql`lower(trim(${leadsTable.email})) = ${endereco}`;
    const negocios = await db.select({ id: leadsTable.id, nome: leadsTable.nome, empresa: leadsTable.empresa, valor: leadsTable.valor, sellerId: leadsTable.sellerId })
      .from(leadsTable).where(and(eq(leadsTable.ownerId, oid), cli ? or(doEndereco, eq(leadsTable.contactId, cli.id)) : doEndereco))
      .orderBy(sql`(${leadsTable.closedAt} is null) desc`, desc(leadsTable.updatedAt)).limit(10);
    const a = alcance(req);
    const l = negocios.find((x) => a.tipo === "todos" || (a.tipo === "meus" && x.sellerId === a.sellerId));
    if (l) {
      contato = l.nome; empresa = l.empresa; valor = Number(l.valor) || null;
      const [p] = await db.select({ titulo: proposalsTable.titulo }).from(proposalsTable)
        .where(and(eq(proposalsTable.ownerId, oid), eq(proposalsTable.leadId, l.id))).orderBy(desc(proposalsTable.createdAt)).limit(1);
      proposta = p?.titulo ?? null;
    } else if (cli) { contato = cli.nome; empresa = cli.empresa; }
  }
  const [minha] = await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, oid)).limit(1);
  const v = valoresDosCampos({ contato, empresa, proposta, valor, vendedor: req.user?.name ?? "", minhaEmpresa: minha?.nome ?? "" });
  const a1 = preencherModelo(m.assunto, v), c1 = preencherModelo(m.corpo, v);
  const falta = new Set([...a1.faltando, ...c1.faltando]);
  res.json({ assunto: a1.texto, corpo: c1.texto, faltando: CAMPOS.filter((c) => falta.has(c)) });
});

// ── Enviar mais tarde (melhorias-62): a fila em lib/emails-agendados.ts ───────
router.post("/inbox/agendados", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const b = (req.body ?? {}) as Record<string, unknown>;
  const quando = lerAgendamento(b.enviar_em);
  if ("erro" in quando) { res.status(400).json({ error: quando.erro }); return; }
  if (!(await isEmailConfiguredForOwner(oid).catch(() => false))) {
    res.status(400).json({ error: "Conecte o e-mail da empresa em Configurações › Integração de E-mail para agendar envios." });
    return;
  }
  const lido = await lerEmail(oid, b, true).catch((err: unknown) => ({ erro: err instanceof Error ? err.message : "Falha ao ler os anexos." }));
  if ("erro" in lido) { res.status(400).json({ error: lido.erro }); return; }
  const a = alcance(req);
  const id = await agendarEmail({ oid, userId: req.user?.userId ?? null, sellerId: a.tipo === "meus" ? a.sellerId : null, operador: req.user?.name ?? "", enviarEm: quando.enviarEm, email: lido.email, lembreteDias: lerDiasDoLembrete(b.lembrete_dias) });
  // O rascunho que virou agendado sai de Rascunhos (o e-mail está guardado na fila).
  if (lido.rascunho && (await isInboxConfiguredForOwner(oid).catch(() => false))) {
    await apagarDeVez(oid, "drafts", lido.rascunho).catch((err) => req.log.warn({ err }, "E-mail agendado, mas o rascunho ficou"));
  }
  res.json({ ok: true, id, enviar_em: quando.enviarEm.toISOString() });
});

router.get("/inbox/agendados", async (req, res): Promise<void> => {
  res.json({ agendados: await listarAgendados(ownerId(req), req.user?.userId ?? null, daGestao(req)) });
});

router.delete("/inbox/agendados/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "Agendamento inválido." }); return; }
  if (!(await cancelarAgendado(ownerId(req), id, req.user?.userId ?? null, daGestao(req)))) {
    res.status(404).json({ error: "Esse e-mail já saiu, já foi cancelado ou é de outra pessoa." });
    return;
  }
  res.json({ ok: true });
});

// ── O lembrete de resposta (melhorias-64): os "Sem resposta" da aba E-mail ───
router.get("/inbox/lembretes", async (req, res): Promise<void> => {
  res.json(await listarLembretes(ownerId(req), alcance(req)));
});
router.post("/inbox/lembretes/:id/dispensar", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "Lembrete inválido." }); return; }
  if (!(await dispensarLembrete(ownerId(req), id, alcance(req)))) { res.status(404).json({ error: "Lembrete não encontrado." }); return; }
  res.json({ ok: true });
});
router.get("/inbox/lembretes/:id/mensagem", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "Lembrete inválido." }); return; }
  const oid = await pronta(req, res); if (oid === null) return;
  const r = await mensagemDoLembrete(oid, id, alcance(req));
  if ("erro" in r) { res.status(r.status).json({ error: r.erro }); return; }
  res.json(r);
});

// ── A sequência de e-mails (melhorias-66): a fila em lib/email-sequencias.ts ──
// As sequências são da equipe (como os modelos): muda quem criou ou a gestão. Começa num negócio quem o vê no Kanban.
async function idsDosModelos(oid: number): Promise<Set<number>> {
  const { rows } = await pool.query(`SELECT id FROM email_modelos WHERE owner_id = $1`, [oid]);
  return new Set(rows.map((r) => Number(r.id)));
}
router.get("/inbox/sequencias", async (req, res): Promise<void> => {
  const oid = ownerId(req), eu = req.user?.userId ?? null;
  const { rows } = await pool.query(
    `SELECT s.id, s.nome, s.passos, s.criado_por, s.criado_por_nome, s.atualizado_em,
            (SELECT count(*)::int FROM email_sequencia_leads i WHERE i.sequencia_id = s.id AND i.status IN ('ativa', 'enviando')) AS ativas
       FROM email_sequencias s WHERE s.owner_id = $1 AND s.ativa ORDER BY lower(s.nome) LIMIT $2`, [oid, SEQUENCIAS_MAX]);
  const { rows: modelos } = await pool.query(`SELECT id, nome FROM email_modelos WHERE owner_id = $1`, [oid]);
  const nomeDo = new Map(modelos.map((m) => [Number(m.id), String(m.nome)]));
  res.json({ sequencias: rows.map((s) => ({
    id: s.id, nome: s.nome, ativas: s.ativas, de: s.criado_por_nome, pode_mudar: daGestao(req) || s.criado_por === eu,
    passos: (s.passos as Passo[]).map((p) => ({ dia: p.dia, modelo_id: p.modelo_id, modelo: nomeDo.get(p.modelo_id) ?? null })),
  })) });
});
router.post("/inbox/sequencias", async (req, res): Promise<void> => {
  const oid = ownerId(req), eu = req.user?.userId ?? null, b = (req.body ?? {}) as Record<string, unknown>;
  const s = lerSequencia(b, await idsDosModelos(oid));
  if ("erro" in s) { res.status(400).json({ error: s.erro }); return; }
  const id = Number(b.id);
  if (Number.isInteger(id) && id > 0) {
    const { rowCount } = await pool.query(`UPDATE email_sequencias SET nome = $3, passos = $4, atualizado_em = now() WHERE id = $1 AND owner_id = $2 AND ativa AND ($5::boolean OR criado_por = $6)`,
      [id, oid, s.nome, JSON.stringify(s.passos), daGestao(req), eu]);
    if (!rowCount) { res.status(404).json({ error: "Sequência não encontrada (ou é de outra pessoa da equipe)." }); return; }
    res.json({ ok: true, id });
    return;
  }
  const { rows: [c] } = await pool.query(`SELECT count(*)::int AS n FROM email_sequencias WHERE owner_id = $1 AND ativa`, [oid]);
  if ((c?.n ?? 0) >= SEQUENCIAS_MAX) { res.status(400).json({ error: `A empresa já tem ${SEQUENCIAS_MAX} sequências. Apague alguma para criar outra.` }); return; }
  const { rows: [novo] } = await pool.query(`INSERT INTO email_sequencias (owner_id, nome, passos, criado_por, criado_por_nome) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [oid, s.nome, JSON.stringify(s.passos), eu, req.user?.name ?? null]);
  res.json({ ok: true, id: novo.id });
});
router.delete("/inbox/sequencias/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id), oid = ownerId(req);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "Sequência inválida." }); return; }
  const { rowCount } = await pool.query(`UPDATE email_sequencias SET ativa = false WHERE id = $1 AND owner_id = $2 AND ativa AND ($3::boolean OR criado_por = $4)`,
    [id, oid, daGestao(req), req.user?.userId ?? null]);
  if (!rowCount) { res.status(404).json({ error: "Sequência não encontrada (ou é de outra pessoa da equipe)." }); return; }
  const parou = await pool.query(`UPDATE email_sequencia_leads SET status = 'parada', motivo = 'A sequência foi apagada.', proximo_em = NULL WHERE sequencia_id = $1 AND owner_id = $2 AND status = 'ativa'`, [id, oid]);
  res.json({ ok: true, paradas: parou.rowCount ?? 0 });
});

/** O negócio que quem pede vê no Kanban. */
async function negocioVisivel(req: Request, id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const [l] = await db.select({ id: leadsTable.id, nome: leadsTable.nome, empresa: leadsTable.empresa, valor: leadsTable.valor, email: leadsTable.email,
    contactId: leadsTable.contactId, sellerId: leadsTable.sellerId, closedAt: leadsTable.closedAt })
    .from(leadsTable).where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, ownerId(req)), condDoAlcance(alcance(req), leadsTable.sellerId))).limit(1);
  return l ?? null;
}
router.get("/inbox/sequencias/negocio/:leadId", async (req, res): Promise<void> => {
  const l = await negocioVisivel(req, Number(req.params.leadId));
  if (!l) { res.status(404).json({ error: "Negócio não encontrado." }); return; }
  const { rows } = await pool.query(
    `SELECT id, nome, passos, passo, status, motivo, proximo_em, iniciado_em, ultimo_envio_em, para FROM email_sequencia_leads
      WHERE owner_id = $1 AND lead_id = $2 ORDER BY iniciado_em DESC LIMIT 5`, [ownerId(req), l.id]);
  res.json({ inscricoes: rows.map((r) => {
    const passos = r.passos as Passo[], inicio = new Date(r.iniciado_em);
    return { id: r.id, nome: r.nome, status: r.status, motivo: r.motivo, passo: r.passo, total: passos.length, proximo_em: r.proximo_em, iniciado_em: r.iniciado_em,
      ultimo_envio_em: r.ultimo_envio_em, para: r.para, plano: passos.map((p) => ({ dia: p.dia, quando: horaDoPasso(inicio, p.dia, inicio) })) };
  }) });
});
// Começar (ou só ver o plano, com "previa"): o e-mail do contato, a caixa lida pelo JOE e os modelos preenchidos.
router.post("/inbox/sequencias/:id/iniciar", async (req, res): Promise<void> => {
  const id = Number(req.params.id), oid = ownerId(req), b = (req.body ?? {}) as Record<string, unknown>;
  const { rows: [s] } = await pool.query(`SELECT id, nome, passos FROM email_sequencias WHERE id = $1 AND owner_id = $2 AND ativa`, [Number.isInteger(id) ? id : 0, oid]);
  if (!s) { res.status(404).json({ error: "Sequência não encontrada." }); return; }
  const l = await negocioVisivel(req, Number(b.lead_id));
  if (!l) { res.status(404).json({ error: "Negócio não encontrado." }); return; }
  if (l.closedAt) { res.status(400).json({ error: "Este negócio já foi fechado." }); return; }
  const para = await enderecoDoNegocio(oid, l);
  if (!para) { res.status(400).json({ error: "O negócio não tem e-mail (nem o cliente vinculado a ele). Ponha o e-mail no negócio para começar." }); return; }
  if (!(await isInboxConfiguredForOwner(oid).catch(() => false))) {
    res.status(400).json({ error: "Para a sequência parar sozinha quando o cliente responder, o JOE precisa ler a caixa: conecte o e-mail da empresa com a leitura em Configurações › Integração de E-mail." });
    return;
  }
  const passos = s.passos as Passo[], operador = req.user?.name ?? "";
  const cheios = await passosPreenchidos(oid, passos, await valoresDoNegocio(oid, l, operador));
  const problema = cheios.map((p, k) => problemaDoPasso(p, k + 1)).find(Boolean);
  if (problema) { res.status(400).json({ error: problema }); return; }
  const agora = new Date();
  const plano = cheios.map((p) => ({ dia: p.dia, quando: horaDoPasso(agora, p.dia, agora), modelo: p.modelo, assunto: p.assunto }));
  const { rows: [ativa] } = await pool.query(`SELECT nome FROM email_sequencia_leads WHERE owner_id = $1 AND lead_id = $2 AND status IN ('ativa', 'enviando') LIMIT 1`, [oid, l.id]);
  if (b.previa === true) { res.json({ previa: true, para, plano, ativa: ativa?.nome ?? null }); return; }
  const novo = await comecarSequencia({ oid, sequenciaId: s.id, nome: s.nome, passos, leadId: l.id, sellerId: l.sellerId, userId: req.user?.userId ?? null, operador, para, agora });
  res.json({ ok: true, id: novo, para, plano, trocou: ativa?.nome ?? null });
});
router.post("/inbox/sequencias/inscricoes/:id/parar", async (req, res): Promise<void> => {
  const id = Number(req.params.id), oid = ownerId(req), a = alcance(req);
  if (!Number.isInteger(id) || id <= 0 || a.tipo === "nada") { res.status(404).json({ error: "Sequência não encontrada." }); return; }
  const { rowCount } = await pool.query(
    `UPDATE email_sequencia_leads i SET status = 'parada', motivo = $3, proximo_em = NULL FROM leads n
      WHERE i.id = $1 AND i.owner_id = $2 AND n.id = i.lead_id AND n.owner_id = i.owner_id AND ($4::int IS NULL OR n.seller_id = $4) AND i.status IN ('ativa', 'enviando')`,
    [id, oid, `Parada por ${req.user?.name ?? "alguém da equipe"}.`, a.tipo === "meus" ? a.sellerId : null]);
  if (!rowCount) { res.status(404).json({ error: "Sequência não encontrada (ou já tinha parado)." }); return; }
  res.json({ ok: true });
});

export default router;
