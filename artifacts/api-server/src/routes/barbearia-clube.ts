// ───────────────────────────────────────────────────────────
// melhorias-106 — Barbearia Pro, pacote 3: o Clube de assinatura (lib/barbearia-clube.ts)
//
//   GET    /servicos/barbearia/clube                              os planos, os assinantes e o resumo do mês
//   POST   /servicos/barbearia/clube/planos                       novo plano
//   PUT    /servicos/barbearia/clube/planos/:id                   muda o plano (vale para quem entra)
//   DELETE /servicos/barbearia/clube/planos/:id                   tira da lista (quem assina continua)
//   POST   /servicos/barbearia/clube/assinantes                   { cliente, telefone, documento, plano_id, vencimento }
//   POST   /servicos/barbearia/clube/assinantes/:id/receber       { forma } — a mensalidade recebida no balcão
//   POST   /servicos/barbearia/clube/assinantes/:id/conferir      confere no Asaas as cobranças da assinatura
//   POST   /servicos/barbearia/clube/assinantes/:id/cancelar      cancela (no Asaas também)
//   GET    /servicos/barbearia/clube/fechamento?mes               o bolo de cada plano no mês
//   POST   /servicos/barbearia/clube/fechamento                   { mes, plano_id } — fecha e lança os repasses
//
// Como o resto de /servicos, é da gestão: routes/index.ts monta exigeRecurso("produtos") e soGestao.
// ───────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { and, eq, gte, lte, sql } from "drizzle-orm";
import { db, barbeariaClubeMensalidadesTable, barbeariaClubeVisitasTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { ErroDaAgenda } from "../lib/barbearia-agenda";
import { ErroDoAsaas, contaAtiva } from "../lib/asaas-empresa";
import { agoraEmBrasilia } from "../lib/barbearia-agenda-regras";
import { diasDoMes, mesAnterior, mesDe, mesValido, resumoDoPlano } from "../lib/barbearia-clube-regras";
import {
  assinantesDe, cancelarAssinante, conferirAssinante, criarAssinante, criarPlano, editarPlano, fecharBolo, fechamentoDoMes, planosDe,
  receberNoBalcao, tirarPlano,
} from "../lib/barbearia-clube";

const router: IRouter = Router();
const NAO_DEU = "Não consegui agora. Tente de novo em instantes.";
const idDe = (v: unknown): number | null => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };
const corpo = (req: Request): Record<string, unknown> => (req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {});
const responder = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  try { await fn(req, res); } catch (err) {
    if (err instanceof ErroDaAgenda) { if (!res.headersSent) res.status(err.status).json({ error: err.message }); return; }
    if (err instanceof ErroDoAsaas) { if (!res.headersSent) res.status(err.status >= 500 ? 502 : 409).json({ error: err.message }); return; }
    req.log.error({ err }, "[barbearia/clube] falha"); if (!res.headersSent) res.status(503).json({ error: NAO_DEU });
  }
};

/** A tela do clube: os planos (com o resumo), os assinantes e os números do mês. */
async function painel(dono: number) {
  const hoje = agoraEmBrasilia().data, mes = mesDe(hoje), { de, ate } = diasDoMes(mes);
  const [planos, assinantes, conta] = await Promise.all([planosDe(dono), assinantesDe(dono), contaAtiva(dono)]);
  const [rec] = await db.select({ v: sql<number>`coalesce(sum(${barbeariaClubeMensalidadesTable.valorCentavos}), 0)::int` }).from(barbeariaClubeMensalidadesTable)
    .where(and(eq(barbeariaClubeMensalidadesTable.ownerId, dono), gte(barbeariaClubeMensalidadesTable.pagoEm, de), lte(barbeariaClubeMensalidadesTable.pagoEm, ate)));
  const [vis] = await db.select({ n: sql<number>`coalesce(sum(${barbeariaClubeVisitasTable.quantidade}), 0)::int` }).from(barbeariaClubeVisitasTable)
    .where(and(eq(barbeariaClubeVisitasTable.ownerId, dono), eq(barbeariaClubeVisitasTable.mes, mes)));
  return {
    hoje, mes, mes_anterior: mesAnterior(mes), asaas: Boolean(conta),
    planos: planos.map((p) => ({
      id: p.id, nome: p.nome, preco_centavos: p.preco, categorias: p.categorias, dias: p.dias, limite_mes: p.limiteMes, regra: p.regra,
      bolo_pontos: p.bolo, ficha_centavos: p.ficha, ativo: p.ativo, resumo: resumoDoPlano(p),
      assinantes: assinantes.filter((a) => a.plano_id === p.id && a.situacao !== "cancelado").length,
    })),
    assinantes,
    resumo: {
      em_dia: assinantes.filter((a) => a.situacao === "em_dia").length,
      mensalidades_centavos: rec?.v ?? 0, visitas: vis?.n ?? 0,
    },
  };
}

router.get("/servicos/barbearia/clube", responder(async (req, res) => {
  res.json(await painel(ownerId(req)));
}));

router.post("/servicos/barbearia/clube/planos", responder(async (req, res) => {
  const dono = ownerId(req);
  await criarPlano(dono, corpo(req));
  res.status(201).json(await painel(dono));
}));
router.put("/servicos/barbearia/clube/planos/:id", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Plano não encontrado." }); return; }
  const dono = ownerId(req);
  await editarPlano(dono, id, corpo(req));
  res.json(await painel(dono));
}));
router.delete("/servicos/barbearia/clube/planos/:id", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Plano não encontrado." }); return; }
  const dono = ownerId(req);
  await tirarPlano(dono, id);
  res.json(await painel(dono));
}));

router.post("/servicos/barbearia/clube/assinantes", responder(async (req, res) => {
  const b = corpo(req), dono = ownerId(req);
  const planoId = idDe(b.plano_id);
  if (planoId === null) { res.status(400).json({ error: "Escolha o plano." }); return; }
  const digitos = typeof b.telefone === "string" ? b.telefone.replace(/\D/g, "") : "";
  const feito = await criarAssinante(dono, {
    cliente: typeof b.cliente === "string" ? b.cliente : "", telefone: digitos || null,
    documento: typeof b.documento === "string" ? b.documento : null, planoId, vencimento: typeof b.vencimento === "string" ? b.vencimento : null,
  }, req.user?.name ?? null);
  res.status(201).json({ assinante: feito, ...(await painel(dono)) });
}));
router.post("/servicos/barbearia/clube/assinantes/:id/receber", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Assinante não encontrado." }); return; }
  const dono = ownerId(req);
  const feito = await receberNoBalcao(req, dono, id, corpo(req).forma);
  res.json({ assinante: feito, ...(await painel(dono)) });
}));
router.post("/servicos/barbearia/clube/assinantes/:id/conferir", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Assinante não encontrado." }); return; }
  const dono = ownerId(req);
  const feito = await conferirAssinante(dono, id);
  res.json({ assinante: feito, ...(await painel(dono)) });
}));
router.post("/servicos/barbearia/clube/assinantes/:id/cancelar", responder(async (req, res) => {
  const id = idDe(req.params.id);
  if (id === null) { res.status(404).json({ error: "Assinante não encontrado." }); return; }
  const dono = ownerId(req);
  const feito = await cancelarAssinante(dono, id);
  res.json({ assinante: feito, ...(await painel(dono)) });
}));

router.get("/servicos/barbearia/clube/fechamento", responder(async (req, res) => {
  const hoje = agoraEmBrasilia().data;
  const mes = mesValido(req.query.mes) ? req.query.mes : mesAnterior(mesDe(hoje));
  res.json(await fechamentoDoMes(ownerId(req), mes));
}));
router.post("/servicos/barbearia/clube/fechamento", responder(async (req, res) => {
  const b = corpo(req);
  const planoId = idDe(b.plano_id);
  if (planoId === null || !mesValido(b.mes)) { res.status(400).json({ error: "Escolha o plano e o mês." }); return; }
  res.json(await fecharBolo(req, ownerId(req), planoId, b.mes));
}));

export default router;
