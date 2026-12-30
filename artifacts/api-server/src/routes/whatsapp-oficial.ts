// ─────────────────────────────────────────────────────────────────────────────
// O WhatsApp pela API oficial da Meta (lib/whatsapp-oficial.ts)
//
//   GET  /webhooks/whatsapp/:chave   a Meta confere o endereço (hub.challenge) — público
//   POST /webhooks/whatsapp/:chave   os avisos da Meta (assinados) — público
//   GET  /whatsapp/oficial           a situação, o endereço do aviso e os modelos (gestão)
//   PUT  /whatsapp/oficial           conferir as credenciais na Meta e ligar (gestão)
//   PUT  /whatsapp/oficial/modelo    o modelo de abertura (fora da janela de 24 h)
//   POST /whatsapp/oficial/teste     uma mensagem de teste para um número
//   DELETE /whatsapp/oficial         desligar e apagar o token e a chave secreta
//
// O token e a chave secreta do app nunca voltam para o navegador.
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { ownerId } from "../lib/tenant";
import { ehGestao, type Papel } from "../lib/permissoes";
import { exigeRecurso } from "../lib/plano";
import { enderecoDoLink } from "../lib/esqueci-senha";
import { empresaEhDemo, registrarSuprimido } from "../lib/envio-demo";
import {
  ErroDaMeta, configurar, desligar, enviarTeste, escolherModelo, receberAvisoOficial, statusDaEmpresa, tokenDeVerificacao, verificarEndereco,
  criarModelo, embeddedSignup, concluirEmbedded,
} from "../lib/whatsapp-oficial";

// ── O aviso da Meta: público; quem prova que veio dela é a assinatura ───────
export const webhookWhatsappRouter: IRouter = Router();

webhookWhatsappRouter.get("/webhooks/whatsapp/:chave", async (req, res): Promise<void> => {
  const desafio = await verificarEndereco(String(req.params.chave ?? ""), req.query as Record<string, unknown>).catch(() => null);
  if (desafio === null) { res.status(403).type("text/plain").send("O token de verificação não confere."); return; }
  res.status(200).type("text/plain").send(desafio);
});

webhookWhatsappRouter.post("/webhooks/whatsapp/:chave", async (req, res): Promise<void> => {
  try {
    const cru = (req as Request & { corpoCru?: Buffer }).corpoCru;
    const r = await receberAvisoOficial(String(req.params.chave ?? ""), cru, req.headers["x-hub-signature-256"], req.body);
    res.status(r.status).json({ ok: r.status === 200 });
  } catch (err) {
    // 500: a Meta manda o aviso de novo (e a mensagem repetida não duplica).
    req.log?.error?.({ err }, "[whatsapp oficial] aviso da Meta não processado — ela tenta de novo");
    res.status(500).json({ ok: false });
  }
});

// ── A tela: WhatsApp › API oficial ──────────────────────────────────────────
const router: IRouter = Router();

const base = (req: Request) => enderecoDoLink({ appUrl: process.env.APP_URL, host: req.get("host"), protocolo: req.protocol });
function daGestao(req: Request, res: Response): boolean {
  if (ehGestao(req.user?.role as Papel)) return true;
  res.status(403).json({ error: "Quem conecta o WhatsApp da empresa é a gestão (diretor ou gestor)." });
  return false;
}
function quemMuda(req: Request, res: Response): boolean {
  if (!daGestao(req, res)) return false;
  if (!req.visitandoPortal) return true;
  res.status(403).json({ error: "Visitando o portal de um cliente, não dá para mudar as credenciais do WhatsApp dele." });
  return false;
}
function responderErro(res: Response, err: unknown): void {
  if (err instanceof ErroDaMeta) { res.status(err.status >= 500 ? 502 : err.status === 409 ? 409 : 400).json({ error: err.message }); return; }
  throw err;
}
const operador = (req: Request) => req.user?.name ?? "Gestão";

// Revisão do #32: demonstração não testa a API oficial, não cria modelo na Meta
// nem faz o Embedded Signup — nada sai para fora; fica como ENVIO_SUPRIMIDO_DEMO.
async function barradoNaDemo(req: Request, res: Response, oque: string): Promise<boolean> {
  const oid = ownerId(req);
  if (!(await empresaEhDemo(oid))) return false;
  await registrarSuprimido({ canal: "whatsapp", empresa: oid, motivo: "empresa_demo", resumo: oque, destinatarios: 1 });
  res.status(403).json({ error: "Na demonstração o JOE não fala com a Meta: o teste, os modelos e a conexão com a Meta ficam desligados.", demo: true });
  return true;
}

router.get("/whatsapp/oficial", exigeRecurso("whatsapp"), async (req, res): Promise<void> => {
  if (!daGestao(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  res.json(await statusDaEmpresa(ownerId(req), base(req)));
});

// Issue #1: o token de verificação só sai aqui (a tela mostra mascarado e copia por esta rota).
router.get("/whatsapp/oficial/aviso/token", exigeRecurso("whatsapp"), async (req, res): Promise<void> => {
  if (!daGestao(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  res.json({ verify_token: await tokenDeVerificacao(ownerId(req), operador(req)) });
});

router.put("/whatsapp/oficial", exigeRecurso("whatsapp"), async (req, res): Promise<void> => {
  if (!quemMuda(req, res)) return;
  try { res.json(await configurar({ empresa: ownerId(req), operador: operador(req), dados: (req.body ?? {}) as Record<string, unknown>, base: base(req) })); }
  catch (err) { responderErro(res, err); }
});

router.put("/whatsapp/oficial/modelo", exigeRecurso("whatsapp"), async (req, res): Promise<void> => {
  if (!quemMuda(req, res)) return;
  const b = (req.body ?? {}) as Record<string, unknown>;
  const nome = typeof b.nome === "string" && b.nome.trim() ? b.nome.trim().slice(0, 512) : null;
  const idioma = typeof b.idioma === "string" && b.idioma.trim() ? b.idioma.trim().slice(0, 20) : null;
  try { res.json(await escolherModelo({ empresa: ownerId(req), operador: operador(req), nome, idioma, base: base(req) })); }
  catch (err) { responderErro(res, err); }
});

// Issue #6: criar um modelo de texto (vai para aprovação da Meta).
router.post("/whatsapp/oficial/modelos", exigeRecurso("whatsapp"), async (req, res): Promise<void> => {
  if (!quemMuda(req, res)) return;
  if (await barradoNaDemo(req, res, "criar modelo na API oficial")) return;
  try { res.json(await criarModelo({ empresa: ownerId(req), operador: operador(req), dados: (req.body ?? {}) as Record<string, unknown>, base: base(req) })); }
  catch (err) { responderErro(res, err); }
});

// Issue #6: a conexão com um clique (Embedded Signup), atrás de chave: só com o app da Meta aprovado.
router.get("/whatsapp/oficial/embedded", exigeRecurso("whatsapp"), (req, res): void => {
  if (!daGestao(req, res)) return;
  const c = embeddedSignup();
  res.json({ ligado: c.ligado, appId: c.ligado ? c.appId : null, configId: c.ligado ? c.configId : null });
});
router.post("/whatsapp/oficial/embedded", exigeRecurso("whatsapp"), async (req, res): Promise<void> => {
  if (!quemMuda(req, res)) return;
  if (await barradoNaDemo(req, res, "conexão com a Meta (Embedded Signup)")) return;
  const b = (req.body ?? {}) as Record<string, unknown>;
  const code = String(b.code ?? "").trim(), wabaId = String(b.waba_id ?? "").replace(/\D/g, ""), phoneNumberId = String(b.phone_number_id ?? "").replace(/\D/g, "");
  if (!code || !wabaId || !phoneNumberId) { res.status(400).json({ error: "A Meta não devolveu os dados da conta. Tente de novo." }); return; }
  try { res.json(await concluirEmbedded({ empresa: ownerId(req), operador: operador(req), code, wabaId, phoneNumberId, base: base(req) })); }
  catch (err) { responderErro(res, err); }
});

router.post("/whatsapp/oficial/teste", exigeRecurso("whatsapp"), async (req, res): Promise<void> => {
  if (!quemMuda(req, res)) return;
  if (await barradoNaDemo(req, res, "mensagem de teste da API oficial")) return;
  try { res.json({ ok: true, id: await enviarTeste(ownerId(req), String((req.body as Record<string, unknown>)?.para ?? "")) }); }
  catch (err) { responderErro(res, err); }
});

router.delete("/whatsapp/oficial", exigeRecurso("whatsapp"), async (req, res): Promise<void> => {
  if (!quemMuda(req, res)) return;
  res.json(await desligar({ empresa: ownerId(req), operador: operador(req), base: base(req) }));
});

export default router;
