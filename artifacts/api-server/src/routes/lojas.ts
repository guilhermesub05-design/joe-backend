// ─────────────────────────────────────────────────────────────────────────────
// A assinatura pelas lojas de aplicativo (lib/loja-google.ts)
//
//   POST /webhooks/google-play/:chave     os avisos do Google (Pub/Sub push) — público, com a chave
//   POST /plano/loja/google/compra        o app da loja manda a compra (o diretor)
//   GET  /admin/lojas                     a configuração, o endereço do aviso e a tabela de preços
//   PUT  /admin/lojas/google              pacote, taxa da loja e as impressões do app
//   PUT  /admin/lojas/google/conta        a conta de serviço (o .json) — com a identidade confirmada
//   DELETE /admin/lojas/google/conta      tirar a conta de serviço — idem
//   POST /admin/lojas/google/testar       conferir no Google: a conta e os quatro produtos
//   POST /webhooks/app-store/:chave       os avisos da Apple (Notifications V2, assinados) — público, com a chave
//   POST /plano/loja/apple/compra         o app do iPhone manda a compra (o diretor)
//   PUT  /admin/lojas/apple               bundle, Issuer ID, Key ID e a taxa da Apple
//   PUT  /admin/lojas/apple/chave         a chave .p8 — com a identidade confirmada
//   DELETE /admin/lojas/apple/chave       tirar a chave — idem
//   POST /admin/lojas/apple/testar        pedir à Apple um aviso de teste
//
// A chave privada da conta de serviço nunca volta para a tela: só o e-mail.
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { db, auditLogsTable } from "@workspace/db";
import { ownerId, exigePlataforma } from "../lib/tenant";
import { exigirElevacao } from "../lib/elevacao";
import { enderecoDoLink } from "../lib/esqueci-senha";
import { assinaturaJSON } from "../lib/cobranca-banco";
import {
  ErroDaLoja, apagarConta, chaveDoAviso, configGoogle, contaParaATela, gravarConfigGoogle, guardarConta, produtosNoGoogle,
  receberAvisoDoGoogle, registrarCompra, ultimoAviso,
} from "../lib/loja-google";
import { PRODUTOS_GOOGLE, lerContaDeServico, lerDigitais, lerTaxa, tabelaDaLoja, tokenValido } from "../lib/loja-regras";
import {
  ErroDaApple, apagarChaveApple, chaveDoAvisoApple, configApple, gravarConfigApple, guardarChaveApple, pedirAvisoDeTeste, receberAvisoDaApple,
  registrarCompraApple, ultimoAvisoApple, appleConfigurada, temChaveApple,
} from "../lib/loja-apple";
import { lerBundle, lerChaveP8, lerIssuer, lerKeyId, transacaoValida } from "../lib/loja-apple-regras";

// ── O aviso do Google: público; quem prova que veio de lá é a chave do endereço ─
export const webhookLojasRouter: IRouter = Router();

webhookLojasRouter.post("/webhooks/google-play/:chave", async (req, res): Promise<void> => {
  const r = await receberAvisoDoGoogle(String(req.params.chave ?? ""), req.body);
  // 2xx: o Pub/Sub dá o aviso por entregue; 500: ele manda de novo.
  res.status(r.status).json({ ok: r.status === 200, efeito: r.efeito });
});
webhookLojasRouter.post("/webhooks/app-store/:chave", async (req, res): Promise<void> => {
  const r = await receberAvisoDaApple(String(req.params.chave ?? ""), req.body);
  // 2xx: a Apple dá o aviso por entregue; outro código: ela tenta de novo (até 5 vezes).
  res.status(r.status).json({ ok: r.status === 200, efeito: r.efeito });
});

const router: IRouter = Router();

function responderErro(res: Response, err: unknown): void {
  if (err instanceof ErroDaLoja || err instanceof ErroDaApple) { res.status(err.status === 409 ? 409 : err.status === 503 ? 503 : err.status >= 500 ? 502 : 400).json({ error: err.message }); return; }
  throw err;
}

// ── O app da loja: a compra feita ───────────────────────────────────────────
router.post("/plano/loja/google/compra", async (req, res): Promise<void> => {
  if (req.user?.role !== "diretor" || req.visitandoPortal) {
    res.status(403).json({ error: "Só o diretor da empresa contrata a assinatura." });
    return;
  }
  const b = (req.body ?? {}) as Record<string, unknown>;
  const token = tokenValido(b.token);
  const produto = PRODUTOS_GOOGLE.find((p) => p.id === b.produto);
  if (!token || !produto) { res.status(400).json({ error: "A compra veio incompleta do Google Play. Tente de novo." }); return; }
  try {
    const r = await registrarCompra({ empresaId: ownerId(req), userId: req.user!.userId, operador: req.user?.name ?? "Diretor", produtoId: produto.id, token });
    res.status(r.novo ? 201 : 200).json({ assinatura: assinaturaJSON(r.assinatura), efeito: r.texto, aviso: r.aviso });
  } catch (err) { responderErro(res, err); }
});

// ── O app do iPhone: a compra feita ─────────────────────────────────────────
router.post("/plano/loja/apple/compra", async (req, res): Promise<void> => {
  if (req.user?.role !== "diretor" || req.visitandoPortal) {
    res.status(403).json({ error: "Só o diretor da empresa contrata a assinatura." });
    return;
  }
  const transacao = transacaoValida((req.body ?? {}).transaction_id);
  if (!transacao) { res.status(400).json({ error: "A compra veio incompleta da App Store. Tente de novo." }); return; }
  try {
    const r = await registrarCompraApple({ empresaId: ownerId(req), userId: req.user!.userId, operador: req.user?.name ?? "Diretor", transactionId: transacao });
    res.status(r.novo ? 201 : 200).json({ assinatura: assinaturaJSON(r.assinatura), efeito: r.texto });
  } catch (err) { responderErro(res, err); }
});

// ── O Command Center › Ajustes & Chaves › Lojas de aplicativo ───────────────
const quem = (req: Request): string => req.user?.name ?? "Master Admin";
const base = (req: Request) => enderecoDoLink({ appUrl: process.env.APP_URL, host: req.get("host"), protocolo: req.protocol });
async function auditarPlataforma(req: Request, evento: string, detalhes: string): Promise<void> {
  await db.insert(auditLogsTable).values({ ownerId: ownerId(req), operador: quem(req), evento, detalhes, plataforma: true });
}

router.get("/admin/lojas", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  const chave = await chaveDoAviso(quem(req));
  const chaveApple = await chaveDoAvisoApple(quem(req));
  const [cfg, conta, aviso, ca, ligadaApple, avisoApple, chaveP8] = await Promise.all([configGoogle(), contaParaATela(), ultimoAviso(), configApple(), appleConfigurada(), ultimoAvisoApple(), temChaveApple()]);
  res.json({
    apple: {
      bundle_id: ca.bundleId, issuer_id: ca.issuerId, key_id: ca.keyId, taxa: ca.taxa, ligada: ligadaApple, chave: chaveP8,
      aviso: { url: `${base(req)}/api/webhooks/app-store/${chaveApple}`, ultimo: avisoApple },
      tabela: tabelaDaLoja(ca.taxa),
    },
    google: {
      pacote: cfg.pacote, taxa: cfg.taxa, digitais: cfg.digitais, conta, ligada: !!conta,
      aviso: { url: `${base(req)}/api/webhooks/google-play/${chave}`, ultimo: aviso },
      tabela: tabelaDaLoja(cfg.taxa),
      produtos: PRODUTOS_GOOGLE.map((p) => p.id),
    },
  });
});

router.put("/admin/lojas/google", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const b = (req.body ?? {}) as Record<string, unknown>;
  const mudar: { pacote?: string; taxa?: number; digitais?: string[] } = {};
  if (b.pacote !== undefined) {
    const p = String(b.pacote ?? "").trim();
    if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(p) || p.length > 150) { res.status(400).json({ error: "Pacote inválido (o identificador do app, por exemplo br.com.joeapp.twa)." }); return; }
    mudar.pacote = p;
  }
  if (b.taxa !== undefined) {
    const t = lerTaxa(b.taxa);
    if (t === null) { res.status(400).json({ error: "A taxa da loja é uma porcentagem de 0 a 50." }); return; }
    mudar.taxa = t;
  }
  if (b.digitais !== undefined) {
    const d = lerDigitais(b.digitais);
    if (d === null) { res.status(400).json({ error: "Impressão digital inválida: cole o SHA-256 do Play Console (32 pares, como AB:CD:...)." }); return; }
    mudar.digitais = d;
  }
  const antes = await configGoogle();
  const cfg = await gravarConfigGoogle(mudar, quem(req));
  const mudou = [
    mudar.pacote !== undefined && mudar.pacote !== antes.pacote ? `pacote ${cfg.pacote}` : null,
    mudar.taxa !== undefined && mudar.taxa !== antes.taxa ? `taxa da loja ${antes.taxa}% → ${cfg.taxa}%` : null,
    mudar.digitais !== undefined && mudar.digitais.join() !== antes.digitais.join() ? `${cfg.digitais.length} impressão(ões) digital(is) do app` : null,
  ].filter(Boolean);
  if (mudou.length) await auditarPlataforma(req, "LOJA_GOOGLE_AJUSTADA", `Google Play: ${mudou.join("; ")}.`);
  res.json({ ok: true, pacote: cfg.pacote, taxa: cfg.taxa, digitais: cfg.digitais, tabela: tabelaDaLoja(cfg.taxa) });
});

router.put("/admin/lojas/google/conta", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const r = lerContaDeServico((req.body ?? {}).json);
  if (!r.ok) { res.status(400).json({ error: r.erro }); return; }
  try {
    await guardarConta(r.conta, quem(req));
  } catch (err) { responderErro(res, err); return; }
  await auditarPlataforma(req, "LOJA_GOOGLE_CONTA", `Google Play: conta de serviço ${r.conta.email} guardada (conferida no Google).`);
  res.json({ ok: true, conta: { email: r.conta.email, projeto: r.conta.projeto } });
});

router.delete("/admin/lojas/google/conta", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const tinha = await apagarConta();
  if (tinha) await auditarPlataforma(req, "LOJA_GOOGLE_CONTA", "Google Play: conta de serviço removida — a compra pelo app para até guardar outra.");
  res.json({ ok: true });
});

router.post("/admin/lojas/google/testar", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const cfg = await configGoogle();
  const esperado = new Map(tabelaDaLoja(cfg.taxa).map((l) => [l.produto, l.preco_loja]));
  try {
    const produtos = (await produtosNoGoogle()).map((p) => ({ ...p, preco_esperado: esperado.get(p.produto) ?? null, confere: p.preco_br !== null && p.preco_br === esperado.get(p.produto) }));
    res.json({ ok: true, produtos });
  } catch (err) {
    if (err instanceof ErroDaLoja) { res.json({ ok: false, erro: err.message }); return; }
    throw err;
  }
});

router.put("/admin/lojas/apple", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const b = (req.body ?? {}) as Record<string, unknown>;
  const mudar: { bundleId?: string; issuerId?: string; keyId?: string; taxa?: number } = {};
  if (b.bundle_id !== undefined) { const v = lerBundle(b.bundle_id); if (!v) { res.status(400).json({ error: "Bundle ID inválido (o identificador do app do iPhone, por exemplo br.com.joeapp.app)." }); return; } mudar.bundleId = v; }
  if (b.issuer_id !== undefined) { const v = lerIssuer(b.issuer_id); if (!v) { res.status(400).json({ error: "Issuer ID inválido: é o código no formato 00000000-0000-0000-0000-000000000000 que a App Store Connect mostra em Integrações." }); return; } mudar.issuerId = v; }
  if (b.key_id !== undefined) { const v = lerKeyId(b.key_id); if (!v) { res.status(400).json({ error: "Key ID inválido: são as 10 letras e números da chave de Compras no App." }); return; } mudar.keyId = v; }
  if (b.taxa !== undefined) { const t = lerTaxa(b.taxa); if (t === null) { res.status(400).json({ error: "A taxa da Apple é uma porcentagem de 0 a 50." }); return; } mudar.taxa = t; }
  const antes = await configApple();
  const cfg = await gravarConfigApple(mudar, quem(req));
  const mudou = [
    mudar.bundleId !== undefined && mudar.bundleId !== antes.bundleId ? `bundle ${cfg.bundleId}` : null,
    mudar.issuerId !== undefined && mudar.issuerId !== antes.issuerId ? "Issuer ID" : null,
    mudar.keyId !== undefined && mudar.keyId !== antes.keyId ? `Key ID ${cfg.keyId}` : null,
    mudar.taxa !== undefined && mudar.taxa !== antes.taxa ? `taxa da Apple ${antes.taxa}% → ${cfg.taxa}%` : null,
  ].filter(Boolean);
  if (mudou.length) await auditarPlataforma(req, "LOJA_APPLE_AJUSTADA", `App Store: ${mudou.join("; ")}.`);
  res.json({ ok: true, bundle_id: cfg.bundleId, issuer_id: cfg.issuerId, key_id: cfg.keyId, taxa: cfg.taxa, tabela: tabelaDaLoja(cfg.taxa) });
});

router.put("/admin/lojas/apple/chave", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const r = lerChaveP8((req.body ?? {}).p8);
  if (!r.ok) { res.status(400).json({ error: r.erro }); return; }
  await guardarChaveApple(r.chave, quem(req));
  await auditarPlataforma(req, "LOJA_APPLE_CHAVE", "App Store: chave de Compras no App (.p8) guardada.");
  res.json({ ok: true, ligada: await appleConfigurada() });
});

router.delete("/admin/lojas/apple/chave", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const tinha = await apagarChaveApple();
  if (tinha) await auditarPlataforma(req, "LOJA_APPLE_CHAVE", "App Store: chave .p8 removida — a compra pelo app do iPhone para até guardar outra.");
  res.json({ ok: true });
});

router.post("/admin/lojas/apple/testar", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  try {
    const token = await pedirAvisoDeTeste();
    res.json({ ok: true, pedido: !!token });
  } catch (err) {
    if (err instanceof ErroDaApple) { res.json({ ok: false, erro: err.message }); return; }
    throw err;
  }
});

export default router;
