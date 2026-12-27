// ───────────────────────────────────────────────────────────────────────────
// Issue #11 (B9): conta real limpa.
//
// 1) Os dados de exemplo que o provisionamento semeou numa empresa real ficam
//    fora das métricas (lib/operacional.ts) e o DIRETOR tira com um clique —
//    antes, só o Command Center tirava.
//      GET  /exemplos            → { tem, totais, frase }
//      POST /exemplos/tirar      { confirmacao } — só o diretor, com a frase
//
// 2) A limpeza dos dados de teste de uma empresa, pelo Command Center, item a
//    item e só com aprovação: a busca lista o que parece teste; nada sai
//    sozinho. Negócio vai para o Histórico (pode voltar); contato, produto e
//    vendedor de teste são apagados de verdade (sem valor histórico).
//      GET  /admin/empresas/:id/limpeza   → os candidatos, por categoria
//      POST /admin/empresas/:id/limpeza   { itens: [{ tipo, id }], confirmacao }
// ───────────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request } from "express";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, companiesTable, leadsTable, contactsTable, productsTable, sellersTable, salesTable, auditLogsTable } from "@workspace/db";
import { ownerId, exigePlataforma } from "../lib/tenant";
import { exigirElevacao } from "../lib/elevacao";
import { apagarDemonstracao, lerDemoDaEmpresa } from "../lib/demo";
import { fraseDeConfirmacao, confirmacaoBate, podeApagarEmMassa, motivoDeTeste } from "../lib/confirmacao-regras";
import { MOTIVO } from "../lib/historico-regras";
import { auditarPlataforma } from "../lib/auditoria-plataforma";

const router: IRouter = Router();
const MAX_POR_TIPO = 500, MAX_APROVADOS = 2000;
const quem = (req: Request) => req.user?.name ?? "Diretor";

async function exemplosDa(oid: number) {
  const [e] = await db.select({ demo: companiesTable.demo }).from(companiesTable).where(eq(companiesTable.id, oid)).limit(1);
  const d = lerDemoDaEmpresa(e?.demo);
  if (!d) return null;
  const totais = { negocios: d.negocios.length, contatos: d.contatos.length, produtos: d.produtos.length, vendedores: d.vendedores.length, reunioes: d.reunioes.length };
  const n = Object.values(totais).reduce((s, x) => s + x, 0);
  return n ? { totais, n } : null;
}

router.get("/exemplos", async (req, res): Promise<void> => {
  const ex = await exemplosDa(ownerId(req));
  if (!ex) { res.json({ tem: false }); return; }
  res.json({ tem: true, totais: ex.totais, n: ex.n, frase: fraseDeConfirmacao("tirar", ex.n, "exemplo", "exemplos"), pode: podeApagarEmMassa(req.user?.role) });
});

router.post("/exemplos/tirar", async (req, res): Promise<void> => {
  if (!podeApagarEmMassa(req.user?.role)) { res.status(403).json({ error: "Quem tira os dados de exemplo é o diretor da empresa." }); return; }
  const oid = ownerId(req);
  const ex = await exemplosDa(oid);
  if (!ex) { res.status(404).json({ error: "Esta conta não tem dados de exemplo." }); return; }
  const frase = fraseDeConfirmacao("tirar", ex.n, "exemplo", "exemplos");
  if (!confirmacaoBate(req.body?.confirmacao, frase)) { res.status(400).json({ error: `Para confirmar, digite exatamente: ${frase}`, frase }); return; }
  const r = await apagarDemonstracao(oid);
  if (!r.removido) { res.status(404).json({ error: "Esta conta não tem dados de exemplo." }); return; }
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: quem(req), evento: "EXEMPLOS_TIRADOS",
    detalhes: `Dados de exemplo tirados pelo diretor: ${Object.entries(r.totais).map(([k, v]) => `${v} ${k}`).join(", ")}.` });
  res.json({ ok: true, totais: r.totais });
});

// ── A limpeza de testes (Command Center) ──────────────────────────────────
type Tipo = "negocio" | "contato" | "produto" | "vendedor";
type Candidato = { tipo: Tipo; id: number; rotulo: string; motivo: string; bloqueio?: string };

async function candidatosDe(empresa: number): Promise<Candidato[]> {
  const [negocios, contatos, produtos, vendedores, vendas] = await Promise.all([
    db.select({ id: leadsTable.id, nome: leadsTable.nome, empresa: leadsTable.empresa, email: leadsTable.email })
      .from(leadsTable).where(and(eq(leadsTable.ownerId, empresa), isNull(leadsTable.arquivadoEm))),
    db.select({ id: contactsTable.id, nome: contactsTable.nome, empresa: contactsTable.empresa, email: contactsTable.email, documento: contactsTable.documento })
      .from(contactsTable).where(eq(contactsTable.ownerId, empresa)),
    db.select({ id: productsTable.id, nome: productsTable.name }).from(productsTable).where(eq(productsTable.ownerId, empresa)),
    db.select({ id: sellersTable.id, nome: sellersTable.name, email: sellersTable.email }).from(sellersTable).where(eq(sellersTable.ownerId, empresa)),
    db.select({ sellerId: salesTable.sellerId, productId: salesTable.productId }).from(salesTable).where(eq(salesTable.ownerId, empresa)),
  ]);
  const comVenda = new Set(vendas.map((v) => v.sellerId)), produtoVendido = new Set(vendas.map((v) => v.productId).filter((x) => x != null));
  const out: Candidato[] = [];
  const junta = <T extends { id: number }>(tipo: Tipo, linhas: T[], rotulo: (x: T) => string, motivo: (x: T) => string | null, bloqueio?: (x: T) => string | undefined) => {
    let n = 0;
    for (const x of linhas) {
      const m = motivo(x);
      if (!m) continue;
      out.push({ tipo, id: x.id, rotulo: rotulo(x), motivo: m, ...(bloqueio?.(x) ? { bloqueio: bloqueio(x) } : {}) });
      if (++n >= MAX_POR_TIPO) break;
    }
  };
  junta("negocio", negocios, (x) => `${x.empresa} — ${x.nome}`, (x) => motivoDeTeste(x));
  junta("contato", contatos, (x) => x.empresa || x.nome || `Contato #${x.id}`, (x) => motivoDeTeste(x));
  junta("produto", produtos, (x) => x.nome, (x) => motivoDeTeste({ nome: x.nome }), (x) => (produtoVendido.has(x.id) ? "tem venda registrada: fica" : undefined));
  junta("vendedor", vendedores, (x) => x.nome, (x) => motivoDeTeste(x), (x) => (comVenda.has(x.id) ? "tem venda registrada: fica" : undefined));
  return out;
}

router.get("/admin/empresas/:id/limpeza", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const empresa = Number(req.params.id);
  if (!Number.isSafeInteger(empresa) || empresa <= 0) { res.status(400).json({ error: "Empresa inválida." }); return; }
  const [e] = await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, empresa)).limit(1);
  if (!e) { res.status(404).json({ error: "Empresa não encontrada." }); return; }
  const itens = await candidatosDe(empresa);
  const por = (t: Tipo) => itens.filter((i) => i.tipo === t).length;
  res.json({ empresa: { id: empresa, nome: e.nome }, itens, totais: { negocio: por("negocio"), contato: por("contato"), produto: por("produto"), vendedor: por("vendedor") } });
});

router.post("/admin/empresas/:id/limpeza", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  if (!exigirElevacao(req, res)) return;
  const empresa = Number(req.params.id);
  if (!Number.isSafeInteger(empresa) || empresa <= 0) { res.status(400).json({ error: "Empresa inválida." }); return; }
  const pedidos = Array.isArray(req.body?.itens) ? (req.body.itens as { tipo?: unknown; id?: unknown }[]).slice(0, MAX_APROVADOS + 1) : [];
  if (!pedidos.length || pedidos.length > MAX_APROVADOS) { res.status(400).json({ error: `Marque de 1 a ${MAX_APROVADOS} itens para tirar.` }); return; }
  // Só sai o que a busca ainda acha (e sem bloqueio): um id qualquer mandado à mão não passa.
  const validos = new Map((await candidatosDe(empresa)).filter((c) => !c.bloqueio).map((c) => [`${c.tipo}:${c.id}`, c]));
  const aprovados = pedidos.map((p) => validos.get(`${String(p.tipo)}:${Number(p.id)}`)).filter((x): x is Candidato => !!x);
  if (!aprovados.length) { res.status(400).json({ error: "Nenhum dos itens marcados está na lista de testes desta empresa." }); return; }
  const frase = fraseDeConfirmacao("apagar", aprovados.length, "item", "itens");
  if (!confirmacaoBate(req.body?.confirmacao, frase)) { res.status(400).json({ error: `Para confirmar, digite exatamente: ${frase}`, frase, n: aprovados.length }); return; }
  const ids = (t: Tipo) => aprovados.filter((a) => a.tipo === t).map((a) => a.id);
  const agora = new Date();
  const feito = await db.transaction(async (tx) => {
    const r = { negocios: 0, contatos: 0, produtos: 0, vendedores: 0 };
    if (ids("negocio").length) r.negocios = (await tx.update(leadsTable).set({ arquivadoEm: agora, arquivadoMotivo: MOTIVO.limpeza })
      .where(and(eq(leadsTable.ownerId, empresa), inArray(leadsTable.id, ids("negocio")), isNull(leadsTable.arquivadoEm))).returning({ id: leadsTable.id })).length;
    if (ids("contato").length) {
      await tx.update(leadsTable).set({ contactId: null }).where(and(eq(leadsTable.ownerId, empresa), inArray(leadsTable.contactId, ids("contato"))));
      r.contatos = (await tx.delete(contactsTable).where(and(eq(contactsTable.ownerId, empresa), inArray(contactsTable.id, ids("contato")))).returning({ id: contactsTable.id })).length;
    }
    if (ids("produto").length) r.produtos = (await tx.delete(productsTable).where(and(eq(productsTable.ownerId, empresa), inArray(productsTable.id, ids("produto")))).returning({ id: productsTable.id })).length;
    if (ids("vendedor").length) {
      await tx.update(leadsTable).set({ sellerId: null }).where(and(eq(leadsTable.ownerId, empresa), inArray(leadsTable.sellerId, ids("vendedor"))));
      r.vendedores = (await tx.delete(sellersTable).where(and(eq(sellersTable.ownerId, empresa), inArray(sellersTable.id, ids("vendedor")))).returning({ id: sellersTable.id })).length;
    }
    const resumo = `${r.negocios} negócio(s) para o Histórico; ${r.contatos} contato(s), ${r.produtos} produto(s) e ${r.vendedores} vendedor(es) de teste apagados`;
    await tx.insert(auditLogsTable).values({ ownerId: empresa, operador: `${req.user?.name ?? "Master Admin"} (Command Center)`, evento: "LIMPEZA_DE_TESTES", detalhes: `Limpeza aprovada item a item: ${resumo}.` });
    return { ...r, resumo };
  });
  await auditarPlataforma({ evento: "LIMPEZA_DE_TESTES", operador: req.user?.name ?? "Master Admin", empresaId: empresa, detalhes: `Limpeza de testes: ${feito.resumo} (confirmação "${frase}").` });
  res.json(feito);
});

export default router;
