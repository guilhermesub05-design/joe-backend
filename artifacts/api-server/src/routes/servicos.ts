// ─────────────────────────────────────────────────────────────────────────────
// Produtos › Serviços: o preço por m² a partir dos custos do prestador
//
//   GET    /servicos/config            os custos da empresa + os números que saem deles
//   POST   /servicos/config/previa     os números de um rascunho, sem salvar (a tela ao vivo)
//   PUT    /servicos/config            salva os custos
//   GET    /servicos                   o catálogo, cada um com a precificação por m² (sugerido, lucro, status)
//   POST   /servicos/precificar        a calculadora ao vivo de um rascunho, sem salvar
//   POST   /servicos                   novo serviço
//   PUT    /servicos/:id               muda um serviço
//   PUT    /servicos/:id/praticado     só o preço praticado por m² (o resto do rascunho fica como está)
//   DELETE /servicos/:id               apaga (os orçamentos guardam a foto)
//   POST   /servicos/calcular          o orçamento ao vivo (serviço salvo ou rascunho), sem salvar
//   POST   /servicos/orcamentos        calcula de novo AQUI e guarda com a foto da conta
//   GET    /servicos/orcamentos        os últimos orçamentos
//
// Custos e margens são da gestão: routes/index.ts monta exigeRecurso("produtos")
// e soGestao em /servicos. A conta mora em lib/servicos-regras.ts; a tela nunca
// manda número calculado — o servidor recalcula tudo antes de guardar.
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { and, desc, eq } from "drizzle-orm";
import { db, settingsTable, servicosConfigTable, servicosTable, servicoOrcamentosTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { lerCentavos, lerPadrao, taxasOuTotal, REGIMES, type Regime, type Taxas } from "../lib/precificacao-regras";
import {
  configGuardada, derivados, impostosDoServico, impostosPadrao, lerConfig, lerPedido, lerServico, orcar, precificarServico,
  servicoGuardado, MOTIVOS, CATEGORIAS_FIXAS, type Config, type Contexto, type FormaDoOrcamento, type Servico,
} from "../lib/servicos-regras";

const router: IRouter = Router();
// m2-v2 (melhorias-44): os impostos da nota um por um, pelo regime; comissão, reserva e forma do serviço.
const VERSAO = "m2-v2";

async function configDe(oid: number): Promise<{ config: Config; salva: boolean; atualizadoEm: Date | null }> {
  const [r] = await db.select().from(servicosConfigTable).where(eq(servicosConfigTable.ownerId, oid)).limit(1);
  return { config: configGuardada(r?.config), salva: !!r, atualizadoEm: r?.atualizadoEm ?? null };
}

/** O que vem da Precificação de produtos: o regime, as taxas de cada forma de pagamento e a forma padrão. */
type DaPrecificacao = Contexto & { nomeRegime: string | null };
async function precificacaoDe(oid: number): Promise<DaPrecificacao> {
  const [s] = await db.select({ p: settingsTable.precificacaoPadrao }).from(settingsTable)
    .where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1);
  const p = lerPadrao(s?.p);
  const regime: Regime | null = p.regime;
  return { regime, nomeRegime: regime ? REGIMES[regime] : null, taxas: taxasOuTotal(p.taxasDetalhe, p.taxas) as Taxas | null, forma: p.forma ?? "pix" };
}

const servicoDaLinha = (r: { nome: string; dados: unknown }): Servico => servicoGuardado(r.nome, r.dados);

/** O serviço para a tela, com a calculadora por m² (motivo em texto quando falta algo). */
function paraTela(id: number | null, s: Servico, c: Config, ctx: Contexto) {
  const precificacao = precificarServico(s, c, ctx);
  return { id, ...s, precificacao, motivo: precificacao.motivo ? MOTIVOS[precificacao.motivo] : null };
}

const quem = (req: Request) => req.user?.name || req.user?.email || "Usuário";
function soLeitura(req: Request, res: Response): boolean {
  if (!req.visitandoPortal) return false;
  res.status(403).json({ error: "Você está vendo o portal de outra empresa: os custos dela são só para leitura." });
  return true;
}
const idDaRota = (req: Request) => {
  const n = Number(req.params.id);
  return Number.isInteger(n) && n > 0 ? n : null;
};

router.get("/servicos/config", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const [{ config, salva, atualizadoEm }, pr] = await Promise.all([configDe(oid), precificacaoDe(oid)]);
  res.json({
    config, salva, atualizadoEm, derivados: derivados(config), precificacao: pr, categorias: CATEGORIAS_FIXAS,
    // Os campos de imposto do regime (os de nota de serviço) e os padrões que valem quando o serviço deixa vazio.
    chavesImposto: impostosDoServico(pr.regime), impostosPadrao: impostosPadrao(config),
  });
});

router.post("/servicos/config/previa", async (req, res): Promise<void> => {
  const lido = lerConfig(req.body);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  res.json({ derivados: derivados(lido.valor) });
});

router.put("/servicos/config", async (req, res): Promise<void> => {
  if (soLeitura(req, res)) return;
  const oid = ownerId(req);
  const lido = lerConfig(req.body);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  const agora = new Date();
  await db.insert(servicosConfigTable).values({ ownerId: oid, config: lido.valor, atualizadoEm: agora, atualizadoPor: quem(req) })
    .onConflictDoUpdate({ target: servicosConfigTable.ownerId, set: { config: lido.valor, atualizadoEm: agora, atualizadoPor: quem(req) } });
  res.json({ config: lido.valor, salva: true, atualizadoEm: agora, derivados: derivados(lido.valor), impostosPadrao: impostosPadrao(lido.valor) });
});

router.get("/servicos", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const [{ config }, pr, linhas] = await Promise.all([
    configDe(oid), precificacaoDe(oid),
    db.select().from(servicosTable).where(and(eq(servicosTable.ownerId, oid), eq(servicosTable.ativo, true))).orderBy(servicosTable.nome),
  ]);
  res.json({ servicos: linhas.map((r) => paraTela(r.id, servicoDaLinha(r), config, pr)) });
});

// A calculadora ao vivo: o rascunho da tela (sem nome, sem a produção ainda…), sem salvar.
router.post("/servicos/precificar", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const [{ config }, pr] = await Promise.all([configDe(oid), precificacaoDe(oid)]);
  const lido = lerServico((req.body ?? {}).servico, config, { rascunho: true });
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  res.json({ servico: paraTela(null, lido.valor, config, pr) });
});

async function salvarServico(req: Request, res: Response, id: number | null): Promise<void> {
  if (soLeitura(req, res)) return;
  const oid = ownerId(req);
  const [{ config }, pr] = await Promise.all([configDe(oid), precificacaoDe(oid)]);
  const lido = lerServico(req.body, config);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  const { nome, ...dados } = lido.valor;
  if (id === null) {
    const [novo] = await db.insert(servicosTable).values({ ownerId: oid, nome, dados }).returning({ id: servicosTable.id });
    res.status(201).json({ servico: paraTela(novo.id, lido.valor, config, pr) });
    return;
  }
  const [mudou] = await db.update(servicosTable).set({ nome, dados, atualizadoEm: new Date() })
    .where(and(eq(servicosTable.id, id), eq(servicosTable.ownerId, oid), eq(servicosTable.ativo, true))).returning({ id: servicosTable.id });
  if (!mudou) { res.status(404).json({ error: "Não achei esse serviço." }); return; }
  res.json({ servico: paraTela(id, lido.valor, config, pr) });
}

// "Salvar este preço no serviço": só o preço praticado por m²; o que mais estiver na calculadora não é salvo.
router.put("/servicos/:id/praticado", async (req, res): Promise<void> => {
  if (soLeitura(req, res)) return;
  const id = idDaRota(req);
  if (!id) { res.status(400).json({ error: "Qual serviço?" }); return; }
  const v = (req.body ?? {}).precoPraticado;
  const n = v === null || v === "" || v === undefined ? null : lerCentavos(v);
  if (n !== null && Number.isNaN(n)) { res.status(400).json({ error: "Preço praticado por m²: informe um valor em reais." }); return; }
  const oid = ownerId(req);
  const [r] = await db.select().from(servicosTable).where(and(eq(servicosTable.id, id), eq(servicosTable.ownerId, oid), eq(servicosTable.ativo, true))).limit(1);
  if (!r) { res.status(404).json({ error: "Não achei esse serviço." }); return; }
  const atual = servicoDaLinha(r);
  const { nome: _nome, ...dados } = { ...atual, precoPraticado: n ? n : null };
  await db.update(servicosTable).set({ dados, atualizadoEm: new Date() }).where(and(eq(servicosTable.id, id), eq(servicosTable.ownerId, oid)));
  const [{ config }, pr] = await Promise.all([configDe(oid), precificacaoDe(oid)]);
  res.json({ servico: paraTela(id, { ...atual, precoPraticado: n ? n : null }, config, pr) });
});

router.post("/servicos", (req, res) => salvarServico(req, res, null));
router.put("/servicos/:id", async (req, res): Promise<void> => {
  const id = idDaRota(req);
  if (!id) { res.status(400).json({ error: "Qual serviço?" }); return; }
  await salvarServico(req, res, id);
});

router.delete("/servicos/:id", async (req, res): Promise<void> => {
  if (soLeitura(req, res)) return;
  const id = idDaRota(req);
  if (!id) { res.status(400).json({ error: "Qual serviço?" }); return; }
  const [foi] = await db.delete(servicosTable).where(and(eq(servicosTable.id, id), eq(servicosTable.ownerId, ownerId(req)))).returning({ id: servicosTable.id });
  if (!foi) { res.status(404).json({ error: "Não achei esse serviço." }); return; }
  res.json({ ok: true });
});

/** O serviço do pedido: o salvo (servico_id) ou o rascunho da tela (servico), sempre validado. */
async function servicoDoPedido(oid: number, body: Record<string, unknown>, config: Config): Promise<{ id: number | null; servico: Servico } | { erro: string; status: number }> {
  const id = Number(body.servico_id);
  if (Number.isInteger(id) && id > 0) {
    const [r] = await db.select().from(servicosTable).where(and(eq(servicosTable.id, id), eq(servicosTable.ownerId, oid), eq(servicosTable.ativo, true))).limit(1);
    if (!r) return { erro: "Não achei esse serviço.", status: 404 };
    return { id, servico: servicoDaLinha(r) };
  }
  const lido = lerServico(body.servico, config);
  return lido.ok ? { id: null, servico: lido.valor } : { erro: lido.erro, status: 400 };
}

router.post("/servicos/calcular", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const [{ config }, pr] = await Promise.all([configDe(oid), precificacaoDe(oid)]);
  const s = await servicoDoPedido(oid, body, config);
  if ("erro" in s) { res.status(s.status).json({ error: s.erro }); return; }
  const pedido = lerPedido(body.pedido);
  if (!pedido.ok) { res.status(400).json({ error: pedido.erro }); return; }
  const r = orcar(s.servico, config, pedido.valor, pr);
  res.json({ resultado: r, motivo: r.ok ? null : MOTIVOS[r.motivo], pedido: pedido.valor });
});

router.post("/servicos/orcamentos", async (req, res): Promise<void> => {
  if (soLeitura(req, res)) return;
  const oid = ownerId(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const [{ config }, pr] = await Promise.all([configDe(oid), precificacaoDe(oid)]);
  const s = await servicoDoPedido(oid, body, config);
  if ("erro" in s) { res.status(s.status).json({ error: s.erro }); return; }
  if (s.id === null) { res.status(400).json({ error: "Salve o serviço antes de guardar o orçamento." }); return; }
  const pedido = lerPedido(body.pedido);
  if (!pedido.ok) { res.status(400).json({ error: pedido.erro }); return; }
  const r = orcar(s.servico, config, pedido.valor, pr);
  if (!r.ok) { res.status(400).json({ error: MOTIVOS[r.motivo] }); return; }
  const cliente = typeof body.cliente === "string" ? body.cliente.trim().slice(0, 120) || null : null;
  const snapshot = { versao: VERSAO, config, servico: { id: s.id, ...s.servico }, taxas: pr.taxas, regime: pr.regime, calculadoEm: new Date().toISOString() };
  const [o] = await db.insert(servicoOrcamentosTable).values({
    ownerId: oid, servicoId: s.id, servicoNome: s.servico.nome, cliente, pedido: pedido.valor, snapshot, resultado: r,
    precoCentavos: r.preco, areaCentesimos: pedido.valor.area, versao: VERSAO, criadoPor: quem(req),
  }).returning();
  res.status(201).json({ orcamento: { id: o.id, servicoNome: o.servicoNome, cliente: o.cliente, preco: r.preco, area: pedido.valor.area, criadoEm: o.criadoEm, resultado: r } });
});

router.get("/servicos/orcamentos", async (req, res): Promise<void> => {
  const linhas = await db.select({
    id: servicoOrcamentosTable.id, servicoNome: servicoOrcamentosTable.servicoNome, cliente: servicoOrcamentosTable.cliente,
    preco: servicoOrcamentosTable.precoCentavos, area: servicoOrcamentosTable.areaCentesimos, criadoEm: servicoOrcamentosTable.criadoEm,
    criadoPor: servicoOrcamentosTable.criadoPor, pedido: servicoOrcamentosTable.pedido,
  }).from(servicoOrcamentosTable).where(eq(servicoOrcamentosTable.ownerId, ownerId(req))).orderBy(desc(servicoOrcamentosTable.criadoEm)).limit(30);
  res.json({ orcamentos: linhas });
});

export default router;
