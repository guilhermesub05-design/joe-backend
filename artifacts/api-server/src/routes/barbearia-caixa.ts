// ───────────────────────────────────────────────────────────
// melhorias-102 — Barbearia Pro, pacote 1: a comanda e o caixa (lib/barbearia-caixa.ts)
//
//   GET    /servicos/barbearia/produtos                      os produtos do balcão (revenda e bar), com o estoque
//   POST   /servicos/barbearia/produtos                      novo produto
//   PUT    /servicos/barbearia/produtos/:id                  muda (o estoque também)
//   DELETE /servicos/barbearia/produtos/:id                  tira da venda
//   GET    /servicos/barbearia/comandas?data                 as comandas do dia (e as abertas de antes)
//   POST   /servicos/barbearia/comandas                      abre: { agendamento_id } ou { cliente, telefone, barbeiro_id }
//   GET    /servicos/barbearia/comandas/:id                  a comanda (aberta: com o que dá para pôr nela)
//   POST   /servicos/barbearia/comandas/:id/itens            { tipo, ref_id, quantidade, barbeiro_id }
//   DELETE /servicos/barbearia/comandas/:id/itens/:item      tira o item
//   POST   /servicos/barbearia/comandas/:id/pix              { valor } — o QR Code pelo Asaas da barbearia
//   POST   /servicos/barbearia/comandas/:id/pix/:pix/conferir  o Pix caiu?
//   POST   /servicos/barbearia/comandas/:id/fechar           { pagamentos: [{ forma, valor, pix_id }], caixinha, caixinha_barbeiro_id }
//   POST   /servicos/barbearia/comandas/:id/cancelar
//   GET    /servicos/barbearia/comissoes?barbeiro            o que o barbeiro tem a receber, os vales e o histórico
//   POST   /servicos/barbearia/vales                         { barbeiro_id, tipo: vale|consumo, valor, descricao, produto_id, quantidade }
//   DELETE /servicos/barbearia/vales/:id                     apaga o lançado por engano (antes de abatido)
//   POST   /servicos/barbearia/fechamentos                   { barbeiro_id } — abate os vales e paga o resto
//
// Como o resto de /servicos, é da gestão: routes/index.ts monta exigeRecurso("produtos")
// e soGestao. A tela nunca manda preço nem comissão: o servidor lê do cadastro.
// ───────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { ownerId } from "../lib/tenant";
import { ErroDaAgenda, barbeirosDe } from "../lib/barbearia-agenda";
import { ErroDoAsaas } from "../lib/asaas-empresa";
import { agoraEmBrasilia, dataValida } from "../lib/barbearia-agenda-regras";
import { ehTipoDeItem, inteiro, lerProduto, MAX_QTD } from "../lib/barbearia-caixa-regras";
import {
  abrirComanda, adicionarItem, apagarVale, cancelarComanda, catalogoDaComanda, comandaParaTela, comandasDoDia, comissoesDoBarbeiro,
  conferirPix, criarProduto, editarProduto, fecharComanda, fecharComissoes, gerarPix, lancarVale, produtosDe, removerItem, tirarProduto,
} from "../lib/barbearia-caixa";
import { aplicarCupom, cuponsDaComanda, tirarCupom } from "../lib/cupons"; // melhorias-109

const router: IRouter = Router();
const NAO_DEU = "Não consegui agora. Tente de novo em instantes.";
const idDe = (v: unknown): number | null => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };
const corpo = (req: Request): Record<string, unknown> => (req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {});

const responder = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  try { await fn(req, res); } catch (err) {
    if (err instanceof ErroDaAgenda) { if (!res.headersSent) res.status(err.status).json({ error: err.message }); return; }
    if (err instanceof ErroDoAsaas) { if (!res.headersSent) res.status(err.status >= 500 ? 502 : 409).json({ error: err.message }); return; }
    req.log.error({ err }, "[barbearia/caixa] falha"); if (!res.headersSent) res.status(503).json({ error: NAO_DEU });
  }
};

async function comandaComCatalogo(dono: number, id: number) {
  const c = await comandaParaTela(dono, id);
  return c.status === "aberta" ? { ...c, catalogo: await catalogoDaComanda(dono), cupons: await cuponsDaComanda(dono, id) } : c;
}

// ── Os produtos do balcão ─────────────────────────────────────────────
router.get("/servicos/barbearia/produtos", responder(async (req, res) => {
  res.json({ produtos: await produtosDe(ownerId(req)) });
}));
router.post("/servicos/barbearia/produtos", responder(async (req, res) => {
  const lido = lerProduto(corpo(req));
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  res.status(201).json(await criarProduto(ownerId(req), lido.valor));
}));
router.put("/servicos/barbearia/produtos/:id", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Produto não encontrado." }); return; }
  const lido = lerProduto(corpo(req));
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  res.json(await editarProduto(ownerId(req), id, lido.valor));
}));
router.delete("/servicos/barbearia/produtos/:id", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Produto não encontrado." }); return; }
  await tirarProduto(ownerId(req), id);
  res.json({ ok: true });
}));

// ── As comandas ───────────────────────────────────────────────────────
router.get("/servicos/barbearia/comandas", responder(async (req, res) => {
  const dono = ownerId(req);
  const hoje = agoraEmBrasilia().data;
  const data = dataValida(req.query.data) ? req.query.data : hoje;
  const [dia, equipe] = await Promise.all([comandasDoDia(dono, data), barbeirosDe(dono)]);
  res.json({ data, hoje, ...dia, barbeiros: equipe.map((b) => ({ id: b.id, nome: b.barbeiro.nome })) });
}));
router.post("/servicos/barbearia/comandas", responder(async (req, res) => {
  const b = corpo(req), dono = ownerId(req);
  const agendamentoId = b.agendamento_id === undefined || b.agendamento_id === null ? null : idDe(b.agendamento_id);
  if (b.agendamento_id !== undefined && b.agendamento_id !== null && agendamentoId === null) { res.status(404).json({ error: "Horário não encontrado." }); return; }
  const digitos = typeof b.telefone === "string" ? b.telefone.replace(/\D/g, "") : "";
  if (digitos && (digitos.length < 10 || digitos.length > 13)) { res.status(400).json({ error: "WhatsApp do cliente: com o DDD (ex.: 31 99999-9999), ou deixe em branco." }); return; }
  const barbeiroId = b.barbeiro_id === undefined || b.barbeiro_id === null || b.barbeiro_id === "" ? null : idDe(b.barbeiro_id);
  const { id, nova } = await abrirComanda(req, dono, {
    agendamentoId, cliente: typeof b.cliente === "string" ? b.cliente : "", telefone: digitos || null, barbeiroId,
  });
  res.status(nova ? 201 : 200).json(await comandaComCatalogo(dono, id));
}));
router.get("/servicos/barbearia/comandas/:id", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Comanda não encontrada." }); return; }
  res.json(await comandaComCatalogo(ownerId(req), id));
}));
router.post("/servicos/barbearia/comandas/:id/itens", responder(async (req, res) => {
  const id = idDe(req.params.id), b = corpo(req);
  if (id === null) { res.status(404).json({ error: "Comanda não encontrada." }); return; }
  const refId = idDe(b.ref_id);
  if (!ehTipoDeItem(b.tipo) || refId === null) { res.status(400).json({ error: "Escolha o serviço ou o produto." }); return; }
  const quantidade = inteiro(b.quantidade ?? 1, 1, MAX_QTD);
  if (quantidade === null || Number.isNaN(quantidade)) { res.status(400).json({ error: `Quantidade: de 1 a ${MAX_QTD}.` }); return; }
  const barbeiroId = b.barbeiro_id === undefined || b.barbeiro_id === null || b.barbeiro_id === "" ? null : idDe(b.barbeiro_id);
  await adicionarItem(req, ownerId(req), id, { tipo: b.tipo, refId, quantidade, barbeiroId });
  res.status(201).json(await comandaComCatalogo(ownerId(req), id));
}));
router.delete("/servicos/barbearia/comandas/:id/itens/:item", responder(async (req, res) => {
  const id = idDe(req.params.id), item = idDe(req.params.item);
  if (id === null || item === null) { res.status(404).json({ error: "Item não encontrado." }); return; }
  await removerItem(ownerId(req), id, item);
  res.json(await comandaComCatalogo(ownerId(req), id));
}));
router.post("/servicos/barbearia/comandas/:id/pix", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Comanda não encontrada." }); return; }
  res.status(201).json(await gerarPix(ownerId(req), id, corpo(req).valor));
}));
router.post("/servicos/barbearia/comandas/:id/pix/:pix/conferir", responder(async (req, res) => {
  const id = idDe(req.params.id), pix = idDe(req.params.pix);
  if (id === null || pix === null) { res.status(404).json({ error: "Pix não encontrado." }); return; }
  res.json(await conferirPix(ownerId(req), id, pix));
}));
router.post("/servicos/barbearia/comandas/:id/fechar", responder(async (req, res) => {
  const id = idDe(req.params.id), b = corpo(req);
  if (id === null) { res.status(404).json({ error: "Comanda não encontrada." }); return; }
  const caixinhaBarbeiroId = b.caixinha_barbeiro_id === undefined || b.caixinha_barbeiro_id === null || b.caixinha_barbeiro_id === "" ? null : idDe(b.caixinha_barbeiro_id);
  res.json(await fecharComanda(req, ownerId(req), id, { pagamentos: b.pagamentos, caixinha: b.caixinha, caixinhaBarbeiroId }));
}));
// melhorias-109: o cupom na comanda aberta (aplicar e tirar).
router.post("/servicos/barbearia/comandas/:id/cupom", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Comanda não encontrada." }); return; }
  await aplicarCupom(ownerId(req), id, corpo(req).cupom_id);
  res.json(await comandaComCatalogo(ownerId(req), id));
}));
router.delete("/servicos/barbearia/comandas/:id/cupom", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Comanda não encontrada." }); return; }
  await tirarCupom(ownerId(req), id);
  res.json(await comandaComCatalogo(ownerId(req), id));
}));
router.post("/servicos/barbearia/comandas/:id/cancelar", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Comanda não encontrada." }); return; }
  res.json(await cancelarComanda(ownerId(req), id));
}));

// ── As comissões: os vales, o consumo e o fechamento ─────────────────
router.get("/servicos/barbearia/comissoes", responder(async (req, res) => {
  const dono = ownerId(req);
  const equipe = (await barbeirosDe(dono)).map((b) => ({ id: b.id, nome: b.barbeiro.nome, dono: b.barbeiro.dono }));
  const pedido = idDe(req.query.barbeiro);
  const escolhido = pedido ?? equipe.find((b) => !b.dono)?.id ?? equipe[0]?.id ?? null;
  res.json({ barbeiros: equipe, ...(escolhido === null ? { barbeiro: null } : await comissoesDoBarbeiro(dono, escolhido)) });
}));
router.post("/servicos/barbearia/vales", responder(async (req, res) => {
  const b = corpo(req);
  const barbeiroId = idDe(b.barbeiro_id);
  if (barbeiroId === null) { res.status(400).json({ error: "Escolha o barbeiro." }); return; }
  const tipo = b.tipo === "consumo" ? "consumo" : "vale";
  const quantidade = inteiro(b.quantidade ?? 1, 1, MAX_QTD);
  if (quantidade === null || Number.isNaN(quantidade)) { res.status(400).json({ error: `Quantidade: de 1 a ${MAX_QTD}.` }); return; }
  await lancarVale(req, ownerId(req), {
    barbeiroId, tipo, valor: b.valor, descricao: typeof b.descricao === "string" ? b.descricao : "", produtoId: idDe(b.produto_id), quantidade,
  });
  res.status(201).json(await comissoesDoBarbeiro(ownerId(req), barbeiroId));
}));
router.delete("/servicos/barbearia/vales/:id", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Vale não encontrado." }); return; }
  await apagarVale(req, ownerId(req), id);
  res.json({ ok: true });
}));
router.post("/servicos/barbearia/fechamentos", responder(async (req, res) => {
  const barbeiroId = idDe(corpo(req).barbeiro_id);
  if (barbeiroId === null) { res.status(400).json({ error: "Escolha o barbeiro." }); return; }
  const feito = await fecharComissoes(req, ownerId(req), barbeiroId);
  res.status(201).json({ fechamento: feito, ...(await comissoesDoBarbeiro(ownerId(req), barbeiroId)) });
}));

export default router;
