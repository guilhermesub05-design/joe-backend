// Servidor de impressão para restaurantes (melhorias-154), em Serviços › Restaurantes & Impressão:
//   GET  /servicos/impressao                 praças, situação do agente e a fila
//   POST /servicos/impressao/estacoes        cria/edita uma praça (gestão)       DELETE /servicos/impressao/estacoes/:id
//   POST /servicos/impressao/token           gera o token de pareamento do agente (gestão; mostrado uma vez)
//   POST /servicos/impressao/pedido          imprime um pedido (itens roteados por praça)
//   POST /servicos/impressao/teste           ticket de teste numa praça        POST /servicos/impressao/reimprimir
//   POST /servicos/impressao/jobs/:id/impresso   a tela imprimiu pelo navegador
import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { ehGestao } from "../lib/permissoes";
import { estacoes, fila, imprimirPedido, marcarImpresso, novoToken, reimprimir, situacao } from "../lib/impressao";
import type { Item } from "../lib/impressao-regras";

const router: IRouter = Router();
const CONEXOES = ["LAN_TCP_9100", "LOCAL_USB_SPOOLER", "BROWSER_CSS_THERMAL"];
const gestao = (req: { user?: { role?: string } }) => ehGestao(req.user?.role as never);
const ipValido = (v: string) => /^(\d{1,3})(\.\d{1,3}){3}$/.test(v) && v.split(".").every((n) => Number(n) <= 255);

router.get("/servicos/impressao", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  res.setHeader("Cache-Control", "no-store");
  res.json({ estacoes: await estacoes(oid), agente: await situacao(oid), fila: await fila(oid), gestao: gestao(req) });
});

router.post("/servicos/impressao/estacoes", async (req, res): Promise<void> => {
  if (!gestao(req)) { res.status(403).json({ error: "Só a gestão configura as praças." }); return; }
  const oid = ownerId(req), b = (req.body ?? {}) as Record<string, unknown>;
  const nome = String(b.nome ?? "").trim().slice(0, 40);
  if (!nome) { res.status(400).json({ error: "Dê um nome à praça (ex.: Cozinha, Bar)." }); return; }
  const largura = Number(b.largura) === 58 ? 58 : 80;
  const conexao = CONEXOES.includes(String(b.conexao)) ? String(b.conexao) : "LAN_TCP_9100";
  const ip = String(b.ip ?? "").trim();
  if (conexao === "LAN_TCP_9100" && !ipValido(ip)) { res.status(400).json({ error: "Informe o IP da impressora na rede local (ex.: 192.168.1.200)." }); return; }
  const porta = Math.min(Math.max(Number(b.porta) || 9100, 1), 65535);
  const vias = Math.min(Math.max(Number(b.vias) || 1, 1), 5);
  const categorias = (Array.isArray(b.categorias) ? b.categorias : String(b.categorias ?? "").split(",")).map((x) => String(x).trim().slice(0, 40)).filter(Boolean).slice(0, 30);
  const padrao = b.padrao === true;
  const id = Number(b.id);
  if (padrao) await pool.query(`UPDATE imp_estacoes SET padrao = false WHERE owner_id = $1`, [oid]);
  const vals = [oid, nome, largura, conexao, conexao === "LAN_TCP_9100" ? ip : (ip || null), porta, vias, b.corte !== false, categorias, padrao, b.ativo !== false];
  let r;
  if (Number.isSafeInteger(id) && id > 0) r = await pool.query(`UPDATE imp_estacoes SET nome=$2, largura=$3, conexao=$4, ip=$5, porta=$6, vias=$7, corte=$8, categorias=$9, padrao=$10, ativo=$11 WHERE id=$12 AND owner_id=$1 RETURNING id`, [...vals, id]);
  else r = await pool.query(`INSERT INTO imp_estacoes (owner_id, nome, largura, conexao, ip, porta, vias, corte, categorias, padrao, ativo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, vals);
  if (!r.rowCount) { res.status(404).json({ error: "Praça não encontrada." }); return; }
  res.json({ ok: true, id: r.rows[0].id });
});

router.delete("/servicos/impressao/estacoes/:id", async (req, res): Promise<void> => {
  if (!gestao(req)) { res.status(403).json({ error: "Só a gestão configura as praças." }); return; }
  await pool.query(`UPDATE imp_estacoes SET ativo = false WHERE id = $1 AND owner_id = $2`, [Number(req.params.id), ownerId(req)]);
  res.json({ ok: true });
});

router.post("/servicos/impressao/token", async (req, res): Promise<void> => {
  if (!gestao(req)) { res.status(403).json({ error: "Só a gestão gera o token do agente." }); return; }
  res.setHeader("Cache-Control", "no-store");
  res.json({ token: await novoToken(ownerId(req)) });
});

router.post("/servicos/impressao/pedido", async (req, res): Promise<void> => {
  const oid = ownerId(req), b = (req.body ?? {}) as Record<string, unknown>;
  const titulo = String(b.titulo ?? b.mesa ?? "").trim().slice(0, 40) || "Pedido";
  const brutos = Array.isArray(b.itens) ? b.itens.slice(0, 80) : [];
  const ids = brutos.map((x) => Number((x as Record<string, unknown>).produtoId)).filter((n) => Number.isSafeInteger(n) && n > 0);
  const produtos = ids.length ? (await pool.query(`SELECT id, name, category, praca FROM products WHERE owner_id = $1 AND id = ANY($2::int[])`, [oid, ids])).rows : [];
  const itens: Item[] = [];
  for (const x of brutos as Record<string, unknown>[]) {
    const p = produtos.find((y) => y.id === Number(x.produtoId));
    const nome = String(x.nome ?? p?.name ?? "").trim().slice(0, 80);
    const qtd = Math.round(Number(String(x.qtd ?? 1).replace(",", ".")) * 1000) / 1000;
    if (!nome || !(qtd > 0)) continue;
    itens.push({ qtd, nome, obs: String(x.obs ?? "").trim().slice(0, 120) || null, categoria: String(x.categoria ?? p?.category ?? "") || null, praca: String(x.praca ?? p?.praca ?? "") || null });
  }
  if (!itens.length) { res.status(400).json({ error: "O pedido precisa de pelo menos um item." }); return; }
  const r = await imprimirPedido(oid, { titulo, itens, observacao: String(b.observacao ?? "").slice(0, 200) || null, referencia: String(b.referencia ?? "").slice(0, 40) || null, criadoPor: req.user?.name ?? "Usuário" });
  if (!r.ok) { res.status(400).json({ error: r.erro }); return; }
  res.status(201).json(r);
});

router.post("/servicos/impressao/teste", async (req, res): Promise<void> => {
  const oid = ownerId(req), id = Number(req.body?.estacaoId);
  const e = (await estacoes(oid)).find((x) => x.id === id && x.ativo);
  if (!e) { res.status(404).json({ error: "Praça não encontrada." }); return; }
  const r = await imprimirPedido(oid, { titulo: "TESTE", itens: [{ qtd: 1, nome: `Ticket de teste - ${e.nome}`, obs: `Bobina ${e.largura} mm. Se saiu, esta pronto!`, praca: e.nome }], criadoPor: req.user?.name ?? "Usuário" });
  if (!r.ok) { res.status(400).json({ error: r.erro }); return; }
  res.json(r);
});

router.post("/servicos/impressao/reimprimir", async (req, res): Promise<void> => {
  const id = Number(req.body?.jobId);
  const r = await reimprimir(ownerId(req), Number.isSafeInteger(id) && id > 0 ? id : null, req.user?.name ?? "Usuário");
  if (!r.ok) { res.status(404).json({ error: r.erro }); return; }
  res.json(r);
});

router.post("/servicos/impressao/jobs/:id/impresso", async (req, res): Promise<void> => {
  await marcarImpresso(ownerId(req), Number(req.params.id), req.body?.ok !== false, req.body?.erro);
  res.json({ ok: true });
});

export default router;
