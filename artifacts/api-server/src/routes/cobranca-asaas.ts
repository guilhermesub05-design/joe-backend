// ─────────────────────────────────────────────────────────────────────────────
// A cobrança da proposta aceita pelo Asaas DA EMPRESA (lib/asaas-empresa.ts)
//
//   POST /webhooks/asaas/empresa/:chave     o aviso do Asaas (público; o token no cabeçalho)
//   GET  /cobranca/asaas                    a situação da conta (todos: "conectado"; a gestão: o resto)
//   PUT  /cobranca/asaas                    conectar com a chave da API (diretoria e Diretor Financeiro)
//   PUT  /cobranca/asaas/ajustes            gerar no aceite, vencimento, mandar no WhatsApp
//   POST /cobranca/asaas/aviso              criar de novo o aviso de pagamento no Asaas
//   DELETE /cobranca/asaas                  desconectar (a chave é apagada)
//   GET  /proposals/:id/cobranca/pagador    quem paga (do aceite e do negócio), para o formulário
//   POST /proposals/:id/cobranca            gerar a cobrança na mão
//   POST /proposals/:id/cobranca/enviar     mandar o link de novo (WhatsApp e e-mail)
//   DELETE /proposals/:id/cobranca          cancelar a cobrança no Asaas (gestão e financeiro)
//
// A chave da API nunca volta para o navegador.
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { and, eq } from "drizzle-orm";
import { db, pool, proposalsTable, propostaAceitesTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { ehDiretoria, ehFinanceiro, operaFinanceiro, type Papel } from "../lib/permissoes";
import { exigeRecurso } from "../lib/plano";
import { enderecoDoLink } from "../lib/esqueci-senha";
import { condDasPropostas } from "./proposals";
import {
  ErroDoAsaas, statusDaEmpresa, conectar, salvarAjustes, religarAviso, desconectar, gerarCobranca, enviarLinkAoCliente, cancelarCobranca,
  receberAvisoDaEmpresa, cobrancaDaProposta, contaAtiva, autorDoPedido,
} from "../lib/asaas-empresa";
import { cicloValido, documentoDoPagador, somarDias } from "../lib/asaas-empresa-regras";
import { hojeEmSaoPaulo } from "../lib/aceite-regras";

// ── O aviso do Asaas: público; quem prova que veio dele é o token ──────────
export const webhookAsaasEmpresaRouter: IRouter = Router();
webhookAsaasEmpresaRouter.post("/webhooks/asaas/empresa/:chave", async (req, res): Promise<void> => {
  try {
    const r = await receberAvisoDaEmpresa(String(req.params.chave ?? ""), req.headers["asaas-access-token"], req.body);
    res.status(r.status).json({ ok: r.status === 200 });
  } catch (err) {
    // 500: o Asaas manda o aviso de novo (conferir duas vezes não duplica nada).
    req.log?.error?.({ msg: String((err as Error)?.message ?? "").slice(0, 200) }, "[asaas empresa] aviso não processado — o Asaas tenta de novo");
    res.status(500).json({ ok: false });
  }
});

// ── A tela ──────────────────────────────────────────────────────────────────
const router: IRouter = Router();
const papel = (req: Request) => req.user?.role as Papel;
const podeVer = (req: Request) => operaFinanceiro(papel(req)) || ehDiretoria(papel(req));
const podeConfigurar = (req: Request) => ehDiretoria(papel(req)) || ehFinanceiro(papel(req));
const base = (req: Request) => enderecoDoLink({ appUrl: process.env.APP_URL, host: req.get("host"), protocolo: req.protocol });
const idValido = (n: number) => Number.isSafeInteger(n) && n > 0;
function quemConfigura(req: Request, res: Response, credencial = false): boolean {
  if (!podeConfigurar(req)) { res.status(403).json({ error: "Quem conecta o Asaas da empresa é a diretoria ou o Diretor Financeiro." }); return false; }
  if (credencial && req.visitandoPortal) { res.status(403).json({ error: "Visitando o portal de um cliente, não dá para mudar a conta do Asaas dele." }); return false; }
  return true;
}
function responderErro(res: Response, err: unknown): void {
  if (err instanceof ErroDoAsaas) { res.status(err.status >= 500 ? 502 : [400, 404, 409].includes(err.status) ? err.status : 400).json({ error: err.message }); return; }
  throw err;
}

router.get("/cobranca/asaas", exigeRecurso("integracoes"), async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  const s = await statusDaEmpresa(ownerId(req));
  if (!podeVer(req)) { res.json({ conectado: s.conectado, pode_ver: false, pode_configurar: false }); return; }
  res.json({ ...s, pode_ver: true, pode_configurar: podeConfigurar(req) });
});

router.put("/cobranca/asaas", exigeRecurso("integracoes"), async (req, res): Promise<void> => {
  if (!quemConfigura(req, res, true)) return;
  try {
    const s = await conectar({ empresa: ownerId(req), operador: req.user?.name ?? "Gestão", email: req.user?.email ?? null, chave: (req.body as Record<string, unknown>)?.api_key, base: base(req) });
    res.json({ ...s, pode_ver: true, pode_configurar: true });
  } catch (err) { responderErro(res, err); }
});

router.put("/cobranca/asaas/ajustes", exigeRecurso("integracoes"), async (req, res): Promise<void> => {
  if (!quemConfigura(req, res)) return;
  res.json({ ...(await salvarAjustes(ownerId(req), (req.body ?? {}) as Record<string, unknown>)), pode_ver: true, pode_configurar: true });
});

router.post("/cobranca/asaas/aviso", exigeRecurso("integracoes"), async (req, res): Promise<void> => {
  if (!quemConfigura(req, res)) return;
  try { res.json({ ...(await religarAviso({ empresa: ownerId(req), email: req.user?.email ?? null, base: base(req) })), pode_ver: true, pode_configurar: true }); }
  catch (err) { responderErro(res, err); }
});

router.delete("/cobranca/asaas", exigeRecurso("integracoes"), async (req, res): Promise<void> => {
  if (!quemConfigura(req, res, true)) return;
  res.json({ ...(await desconectar({ empresa: ownerId(req), operador: req.user?.name ?? "Gestão" })), pode_ver: true, pode_configurar: true });
});

// ── A cobrança de uma proposta ──────────────────────────────────────────────
async function propostaDoPedido(req: Request, res: Response) {
  const id = parseInt(String(req.params.id));
  const oid = ownerId(req);
  if (!idValido(id)) { res.status(400).json({ error: "ID inválido" }); return null; }
  const [p] = await db.select().from(proposalsTable).where(and(eq(proposalsTable.id, id), eq(proposalsTable.ownerId, oid), condDasPropostas(req, oid))).limit(1);
  if (!p) { res.status(404).json({ error: "Proposta não encontrada." }); return null; }
  return p;
}

router.get("/proposals/:id/cobranca/pagador", exigeRecurso("integracoes"), async (req, res): Promise<void> => {
  const p = await propostaDoPedido(req, res);
  if (!p) return;
  const [a] = await db.select().from(propostaAceitesTable).where(eq(propostaAceitesTable.proposalId, p.id)).limit(1);
  const lead = p.leadId ? (await pool.query(`SELECT nome, email, telefone FROM leads WHERE id = $1 AND owner_id = $2`, [p.leadId, p.ownerId])).rows[0] as { nome?: string; email?: string; telefone?: string } | undefined : undefined;
  const conta = await contaAtiva(ownerId(req));
  res.json({
    nome: a?.nome ?? lead?.nome ?? p.contato ?? p.empresa, documento: a?.cpf ?? "", email: a?.email ?? lead?.email ?? "", telefone: lead?.telefone ?? "",
    empresa: p.empresa, valor: Number(p.valor ?? 0), ciclo: p.cobrancaCiclo === "mensal" ? "mensal" : "unica",
    vencimento: somarDias(hojeEmSaoPaulo(), conta?.vencimentoDias ?? 3), aceita: !!a, cobranca: await cobrancaDaProposta(ownerId(req), p.id),
  });
});

router.post("/proposals/:id/cobranca", exigeRecurso("integracoes"), async (req, res): Promise<void> => {
  const p = await propostaDoPedido(req, res);
  if (!p) return;
  const b = (req.body ?? {}) as Record<string, unknown>;
  const nome = String(b.nome ?? "").trim().slice(0, 160);
  if (nome.length < 3) { res.status(400).json({ error: "Escreva o nome (ou a razão social) de quem paga.", campo: "nome" }); return; }
  if (!documentoDoPagador(b.documento)) { res.status(400).json({ error: "Confira o CPF ou o CNPJ de quem paga.", campo: "documento" }); return; }
  const email = String(b.email ?? "").trim().slice(0, 160);
  if (email && !/^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i.test(email)) { res.status(400).json({ error: "Confira o e-mail de quem paga.", campo: "email" }); return; }
  const enviar = b.enviar === true;
  try {
    const r = await gerarCobranca({
      proposta: p, pagador: { nome, documento: String(b.documento), email: email || null, telefone: String(b.telefone ?? "").trim() || null },
      ciclo: cicloValido(b.ciclo), vencimento: typeof b.vencimento === "string" ? b.vencimento : null, autor: autorDoPedido(req),
      enviar: { whatsapp: enviar, email: enviar },
    });
    if (!r.nova) { res.status(409).json({ error: "Esta proposta já tem uma cobrança em andamento.", cobranca: r.cobranca }); return; }
    res.json({ ok: true, cobranca: r.cobranca });
  } catch (err) { responderErro(res, err); }
});

router.post("/proposals/:id/cobranca/enviar", exigeRecurso("integracoes"), async (req, res): Promise<void> => {
  const p = await propostaDoPedido(req, res);
  if (!p) return;
  const r = await enviarLinkAoCliente(ownerId(req), p.id, { whatsapp: true, email: true });
  if (!r.whatsapp && !r.email) { res.status(409).json({ error: `Não consegui mandar o link: ${r.motivo ?? "sem WhatsApp nem e-mail do cliente"}.`, ...r }); return; }
  res.json({ ok: true, ...r, cobranca: await cobrancaDaProposta(ownerId(req), p.id) });
});

router.delete("/proposals/:id/cobranca", exigeRecurso("integracoes"), async (req, res): Promise<void> => {
  if (!podeVer(req)) { res.status(403).json({ error: "Quem cancela uma cobrança é a gestão ou o financeiro." }); return; }
  const p = await propostaDoPedido(req, res);
  if (!p) return;
  try { res.json({ ok: true, cobranca: await cancelarCobranca(ownerId(req), p.id, req.user?.name ?? "Gestão") }); }
  catch (err) { responderErro(res, err); }
});

export default router;
