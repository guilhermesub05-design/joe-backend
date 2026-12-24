// ─────────────────────────────────────────────────────────────────────────────
// A memória de objeções de cada negócio (lib/objecoes.ts — o 4º motor do JOE)
//
//   GET    /leads/:id/objecoes           a memória do negócio, para a ficha
//   POST   /leads/:id/objecoes           registrar (à mão ou a partir de uma nota)
//   POST   /leads/:id/objecoes/contornar a objeção (a categoria) foi contornada
//   POST   /leads/:id/objecoes/reabrir   voltou: a objeção está em aberto de novo
//   PATCH  /objecoes/:id                 corrigir uma ocorrência (categoria ou texto)
//   DELETE /objecoes/:id                 apagar uma ocorrência registrada por engano
//   GET    /objecoes/resumo              o funil inteiro (Kanban e JOE)
//
// Tudo segue o alcance do negócio (lib/alcance.ts): o vendedor só lê e mexe nas
// objeções dos negócios dele. As do Copilot entram por /copilot/salvar.
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request } from "express";
import { and, eq, gte } from "drizzle-orm";
import { db, leadsTable, leadHistoryTable, objecoesTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { alcance, condDoAlcance } from "../lib/alcance";
import {
  ROTULO, TEXTO_MIN, classificarObjecao, ehCategoria, ehStatus, limparTexto, normalizar, type Categoria,
} from "../lib/objecoes";
import {
  contornarCategoria, guardarObjecoes, memoriaDoLead, objecaoAlcancavel, reabrirCategoria, resumoDoFunil,
} from "../lib/objecoes-banco";

const router: IRouter = Router();

async function negocioAlcancavel(req: Request, id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const [l] = await db.select({ id: leadsTable.id }).from(leadsTable)
    .where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, ownerId(req)), condDoAlcance(alcance(req), leadsTable.sellerId)))
    .limit(1);
  return l ?? null;
}

const quem = (req: Request) => req.user?.name ?? "Sistema";
const NAO_ACHEI = { error: "Negócio não encontrado." };

// A objeção na linha do tempo do negócio: quem assume a negociação lê a
// história inteira num lugar só (a nota de onde veio já está lá; a do
// Copilot vem com a reunião).
async function naTimeline(req: Request, leadId: number, titulo: string, descricao: string | null) {
  await db.insert(leadHistoryTable).values({ ownerId: ownerId(req), leadId, tipo: "objecao", titulo, descricao, operador: quem(req) });
}

function categoriaDoCorpo(v: unknown): Categoria | null {
  return ehCategoria(v) ? v : null;
}

router.get("/leads/:id/objecoes", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!(await negocioAlcancavel(req, id))) { res.status(404).json(NAO_ACHEI); return; }
  res.json(await memoriaDoLead(ownerId(req), id));
});

router.post("/leads/:id/objecoes", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!(await negocioAlcancavel(req, id))) { res.status(404).json(NAO_ACHEI); return; }
  const b = (req.body ?? {}) as Record<string, unknown>;
  const texto = limparTexto(b.texto);
  if (texto.length < TEXTO_MIN) { res.status(400).json({ error: "Escreva a objeção: o que o cliente disse." }); return; }
  const categoria = categoriaDoCorpo(b.categoria) ?? classificarObjecao(texto);
  const status = ehStatus(b.status) ? b.status : "aberta";
  const contorno = status === "contornada" ? limparTexto(b.contorno) || null : null;
  const oid = ownerId(req);

  // Veio de uma nota da timeline? Só vale se a nota for deste negócio.
  let historicoId: number | null = null;
  if (b.origem === "nota") {
    const hid = Number(b.historico_id);
    if (Number.isSafeInteger(hid) && hid > 0) {
      const [h] = await db.select({ id: leadHistoryTable.id }).from(leadHistoryTable)
        .where(and(eq(leadHistoryTable.id, hid), eq(leadHistoryTable.leadId, id), eq(leadHistoryTable.ownerId, oid))).limit(1);
      historicoId = h?.id ?? null;
    }
  }
  const origem = historicoId ? "nota" : "manual";

  // Clique duplo, ou a mesma nota guardada duas vezes: a mesma frase na mesma
  // categoria nos últimos 2 minutos não vira uma segunda ocorrência.
  const recentes = await db.select({ texto: objecoesTable.texto }).from(objecoesTable)
    .where(and(eq(objecoesTable.ownerId, oid), eq(objecoesTable.leadId, id), eq(objecoesTable.categoria, categoria),
      gte(objecoesTable.criadoEm, new Date(Date.now() - 2 * 60_000))));
  const repetida = recentes.some((r) => normalizar(r.texto) === normalizar(texto));

  if (!repetida) {
    await guardarObjecoes(db, { ownerId: oid, leadId: id, origem, operador: quem(req), userId: req.user?.userId ?? null, historicoId },
      [{ texto, categoria, status, avaliacao: null, resposta: null, contorno }]);
    if (origem === "manual") {
      await naTimeline(req, id, `Objeção registrada: ${ROTULO[categoria]}${status === "contornada" ? " (já contornada)" : ""}`,
        contorno ? `${texto} — ${contorno}` : texto);
    }
  }
  res.status(repetida ? 200 : 201).json({ ...(await memoriaDoLead(oid, id)), registrada: !repetida, categoria });
});

router.post("/leads/:id/objecoes/contornar", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!(await negocioAlcancavel(req, id))) { res.status(404).json(NAO_ACHEI); return; }
  const b = (req.body ?? {}) as Record<string, unknown>;
  const categoria = categoriaDoCorpo(b.categoria);
  if (!categoria) { res.status(400).json({ error: "Qual objeção foi contornada? (categoria inválida)" }); return; }
  const contorno = limparTexto(b.contorno) || null;
  const fechadas = await contornarCategoria({ ownerId: ownerId(req), leadId: id, categoria, contorno, operador: quem(req) });
  if (fechadas) await naTimeline(req, id, `Objeção contornada: ${ROTULO[categoria]}`, contorno);
  res.json({ ...(await memoriaDoLead(ownerId(req), id)), mudou: fechadas });
});

router.post("/leads/:id/objecoes/reabrir", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!(await negocioAlcancavel(req, id))) { res.status(404).json(NAO_ACHEI); return; }
  const categoria = categoriaDoCorpo((req.body ?? {}).categoria);
  if (!categoria) { res.status(400).json({ error: "Qual objeção voltou? (categoria inválida)" }); return; }
  const reabertas = await reabrirCategoria({ ownerId: ownerId(req), leadId: id, categoria });
  if (reabertas) await naTimeline(req, id, `Objeção reaberta: ${ROTULO[categoria]}`, null);
  res.json({ ...(await memoriaDoLead(ownerId(req), id)), mudou: reabertas });
});

router.patch("/objecoes/:id", async (req, res): Promise<void> => {
  const o = await objecaoAlcancavel(ownerId(req), alcance(req), Number(req.params.id));
  if (!o) { res.status(404).json({ error: "Objeção não encontrada." }); return; }
  const b = (req.body ?? {}) as Record<string, unknown>;
  const mudancas: { categoria?: Categoria; texto?: string } = {};
  if (b.categoria !== undefined) {
    const c = categoriaDoCorpo(b.categoria);
    if (!c) { res.status(400).json({ error: "Categoria inválida." }); return; }
    mudancas.categoria = c;
  }
  if (b.texto !== undefined) {
    const t = limparTexto(b.texto);
    if (t.length < TEXTO_MIN) { res.status(400).json({ error: "Escreva a objeção: o que o cliente disse." }); return; }
    mudancas.texto = t;
  }
  if (!Object.keys(mudancas).length) { res.status(400).json({ error: "Nada para mudar: mande categoria ou texto." }); return; }
  await db.update(objecoesTable).set(mudancas).where(and(eq(objecoesTable.id, o.id), eq(objecoesTable.ownerId, ownerId(req))));
  res.json(await memoriaDoLead(ownerId(req), o.leadId));
});

router.delete("/objecoes/:id", async (req, res): Promise<void> => {
  const o = await objecaoAlcancavel(ownerId(req), alcance(req), Number(req.params.id));
  if (!o) { res.status(404).json({ error: "Objeção não encontrada." }); return; }
  await db.delete(objecoesTable).where(and(eq(objecoesTable.id, o.id), eq(objecoesTable.ownerId, ownerId(req))));
  res.json(await memoriaDoLead(ownerId(req), o.leadId));
});

// O Kanban pede só o que está em aberto por negócio (?padrao=0, leve); o JOE
// pede também o padrão do funil.
router.get("/objecoes/resumo", async (req, res): Promise<void> => {
  const a = alcance(req);
  if (a.tipo === "nada") { res.json({ por_lead: {}, padrao: null }); return; }
  res.json(await resumoDoFunil(ownerId(req), a, req.query.padrao !== "0"));
});

export default router;
