// ───────────────────────────────────────────────────────────
// Os créditos de IA da empresa (melhorias-50, lib/ia-carteira.ts)
//
//   GET  /ia/carteira          o saldo do mês (cota do plano + avulso) e as últimas recargas
//   POST /ia/recargas          comprar tokens por Pix (o diretor): devolve o QR e o copia e cola
//   GET  /ia/recargas/:id      a situação de uma recarga (a tela pergunta de 3 em 3 s até "paga")
// ───────────────────────────────────────────────────────────
import { Router, type IRouter, type Request } from "express";
import { eq } from "drizzle-orm";
import { db, companiesTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { ehGestao } from "../lib/permissoes";
import { carteiraDaEmpresa, carteiraParaTela, criarRecarga, recargaDaEmpresa, recargasDaEmpresa, ehEmpresaCliente, ErroRecarga, type Pagador } from "../lib/ia-carteira";
import { situacaoDaContaDeIa } from "../lib/ia-conta";
import { limparDocumento, cnpjValido, cpfValido } from "../lib/financeiro-regras";

const router: IRouter = Router();
const podeComprar = (req: Request) => (req.user?.role === "diretor" || req.user?.role === "diretor_financeiro") && !req.visitandoPortal;

router.get("/ia/carteira", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  res.setHeader("Cache-Control", "no-store");
  // melhorias-101: a empresa cliente não tem créditos do JOE — a IA dela sai pela conta de IA dela.
  if (await ehEmpresaCliente(oid)) { res.json({ carteira: null, cliente: true, conta: await situacaoDaContaDeIa(oid), recargas: [] }); return; }
  const [c, [emp]] = await Promise.all([
    carteiraDaEmpresa(oid),
    db.select({ liberacao: companiesTable.liberacao }).from(companiesTable).where(eq(companiesTable.id, oid)).limit(1),
  ]);
  res.json({
    carteira: carteiraParaTela(c), pode_comprar: podeComprar(req) && c.pago,
    // O cadastro pelo site esperando o Master Admin: a tela explica que o teste do Pro vem com a liberação.
    liberacao: emp?.liberacao ?? null,
    recargas: ehGestao(req.user?.role) ? await recargasDaEmpresa(oid) : [],
  });
});

router.post("/ia/recargas", async (req, res): Promise<void> => {
  if (!podeComprar(req)) { res.status(403).json({ error: "Só o diretor da empresa compra créditos de IA." }); return; }
  if (await ehEmpresaCliente(ownerId(req))) {
    res.status(400).json({ error: "O JOE não vende créditos de IA: a IA sai pela conta de IA da sua empresa (a OpenRouter), e o crédito você põe direto lá. Conecte em Configurações › Minha IA." });
    return;
  }
  const b = (req.body ?? {}) as Record<string, unknown>;
  const pacotes = Number(b.pacotes ?? 1);
  let pagador: Pagador | null = null;
  if (b.cpf_cnpj !== undefined && b.cpf_cnpj !== null && b.cpf_cnpj !== "") {
    const documento = limparDocumento(b.cpf_cnpj);
    const nome = String(b.nome ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
    const email = String(b.email ?? "").trim().toLowerCase().slice(0, 160);
    if (!(documento.length === 11 ? cpfValido(documento) : documento.length === 14 && cnpjValido(documento))) { res.status(400).json({ error: "CPF ou CNPJ inválido. Confira os números." }); return; }
    if (nome.length < 3) { res.status(400).json({ error: "Informe o nome ou a razão social de quem paga." }); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { res.status(400).json({ error: "Informe um e-mail válido para receber o comprovante." }); return; }
    pagador = { nome, documento, email };
  }
  try {
    const r = await criarRecarga({ ownerId: ownerId(req), pacotes, quem: { id: req.user?.userId ?? null, nome: req.user?.name ?? "Diretor" }, pagador });
    res.status(201).json(r);
  } catch (err) {
    if (err instanceof ErroRecarga) { res.status(err.status).json({ error: err.message, precisa_dados: err.precisaDados || undefined }); return; }
    throw err;
  }
});

router.get("/ia/recargas/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "Recarga inválida." }); return; }
  res.setHeader("Cache-Control", "no-store");
  const r = await recargaDaEmpresa(ownerId(req), id);
  if (!r) { res.status(404).json({ error: "Recarga não encontrada." }); return; }
  res.json(r);
});

export default router;
