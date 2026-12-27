// ───────────────────────────────────────────────────────────
// Os créditos de IA da empresa (melhorias-50, lib/ia-carteira.ts)
//
//   GET  /ia/carteira          o saldo do mês (cota do plano + avulso) e as últimas recargas
//   POST /ia/recargas          comprar tokens por Pix (o diretor): devolve o QR e o copia e cola
//   GET  /ia/recargas/:id      a situação de uma recarga (a tela pergunta de 3 em 3 s até "paga")
// ───────────────────────────────────────────────────────────
import { Router, type IRouter, type Request } from "express";
import { eq } from "drizzle-orm";
import { db, companiesTable, settingsTable, auditLogsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { ehGestao } from "../lib/permissoes";
import { carteiraDaEmpresa, carteiraParaTela, criarRecarga, recargaDaEmpresa, recargasDaEmpresa, esquecerCarteira, ErroRecarga, type Pagador } from "../lib/ia-carteira";
import { situacaoDaContaDeIa } from "../lib/ia-conta";
import { pacoteDeRecarga, conversasDeTokens, MAX_PACOTES_NO_MES, REGRA_DA_CONVERSA } from "../lib/ia-carteira-regras";
import { limparDocumento, cnpjValido, cpfValido } from "../lib/financeiro-regras";

const router: IRouter = Router();
const podeComprar = (req: Request) => (req.user?.role === "diretor" || req.user?.role === "diretor_financeiro") && !req.visitandoPortal;

router.get("/ia/carteira", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  res.setHeader("Cache-Control", "no-store");
  // melhorias-101: a empresa cliente não tem créditos do JOE — a IA dela sai pela conta de IA dela.
  // Issue #7: toda empresa tem a IA do JOE com a franquia do plano (a conta de IA própria é opção avançada).
  const [c, [emp]] = await Promise.all([
    carteiraDaEmpresa(oid),
    db.select({ liberacao: companiesTable.liberacao }).from(companiesTable).where(eq(companiesTable.id, oid)).limit(1),
  ]);
  res.json({
    carteira: carteiraParaTela(c), pode_comprar: podeComprar(req) && c.pago,
    // O cadastro pelo site esperando o Master Admin: a tela explica que o teste do Pro vem com a liberação.
    liberacao: emp?.liberacao ?? null,
    recargas: ehGestao(req.user?.role) ? await recargasDaEmpresa(oid) : [],
    // A conta de IA da própria empresa (opção avançada): com ela, a IA sai pela conta dela, sem a franquia do JOE.
    conta: await situacaoDaContaDeIa(oid).catch(() => null),
    pode_mudar_teto: ehGestao(req.user?.role) && !req.visitandoPortal,
    // Validação do Charlie: a Minha IA mostra a regra de conversão e o pacote extra (preço e limite do mês).
    regra: REGRA_DA_CONVERSA,
    pacote: (() => { const p = pacoteDeRecarga(); return { conversas: conversasDeTokens(p.tokens), preco: p.centavos / 100, max_no_mes: MAX_PACOTES_NO_MES }; })(),
  });
});

// Issue #7: o teto de conversas de IA por mês que a gestão define (abaixo da franquia, para segurar o uso
// interno). Vazio ou null tira o teto. Só a gestão da empresa.
router.put("/ia/teto", async (req, res): Promise<void> => {
  if (!ehGestao(req.user?.role) || req.visitandoPortal) { res.status(403).json({ error: "Só o diretor ou o gestor muda o teto de IA da empresa." }); return; }
  const v = (req.body ?? {}).conversas;
  const n = v === null || v === undefined || v === "" ? null : Number(v);
  if (n !== null && !(Number.isInteger(n) && n >= 0 && n <= 1_000_000)) { res.status(400).json({ error: "O teto é um número inteiro de conversas por mês (ou vazio, sem teto)." }); return; }
  const oid = ownerId(req);
  const feito = await db.update(settingsTable).set({ iaTetoConversas: n }).where(eq(settingsTable.ownerId, oid)).returning({ id: settingsTable.id });
  if (!feito.length) await db.insert(settingsTable).values({ ownerId: oid, iaTetoConversas: n });
  esquecerCarteira(oid);
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Gestão", evento: "IA_TETO",
    detalhes: n === null ? "Teto de conversas de IA removido: vale a franquia do plano." : `Teto de conversas de IA: ${n.toLocaleString("pt-BR")} por mês.` });
  res.json({ carteira: carteiraParaTela(await carteiraDaEmpresa(oid)) });
});

router.post("/ia/recargas", async (req, res): Promise<void> => {
  if (!podeComprar(req)) { res.status(403).json({ error: "Só o diretor da empresa compra créditos de IA." }); return; }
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
