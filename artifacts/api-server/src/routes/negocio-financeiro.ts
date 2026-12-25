// O negócio ganho no Financeiro (melhorias-72). A janela de "Negócio ganho" (o Kanban, o card, o detalhe do
// negócio) pergunta a situação e lança a receita do negócio: a receber (qualquer um que move o negócio) ou já
// recebida (só quem opera o Financeiro). O que sai do Ganho leva junto a receita pendente (routes/leads.ts); o
// recebimento de um negócio que saiu do Ganho só sai pela mão de quem opera o Financeiro (estornar-negocio).
import { Router, type IRouter, type Request } from "express";
import { and, eq } from "drizzle-orm";
import { db, leadsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { alcance, condDoAlcance } from "../lib/alcance";
import { operaFinanceiro, type Papel } from "../lib/permissoes";
import { exigeRecurso, empresaTemRecurso } from "../lib/plano";
import { soQuemOperaOFinanceiro } from "../lib/portas-da-gestao";
import { hojeEmBrasilia } from "../lib/financeiro-regras";
import { lerDecimal } from "../lib/precificacao-regras";
import { lerGanho } from "../lib/negocio-financeiro-regras";
import { situacaoDoNegocio, lancarGanho, cobradoPeloAsaas, estornarRecebimentoDoNegocio, ErroDoGanho } from "../lib/negocio-financeiro";

const router: IRouter = Router();
const lerId = (v: unknown): number | null => { const n = Number.parseInt(String(v), 10); return Number.isSafeInteger(n) && n > 0 ? n : null; };
const opera = (req: Request): boolean => operaFinanceiro(req.user?.role as Papel | undefined);

/** O negócio, se é desta empresa e está ao alcance de quem pede (o vendedor só vê os dele). */
async function negocioDe(req: Request, id: number) {
  const meu = condDoAlcance(alcance(req), leadsTable.sellerId);
  const [l] = await db.select({ id: leadsTable.id, empresa: leadsTable.empresa, nome: leadsTable.nome, valor: leadsTable.valor, estagio: leadsTable.estagio })
    .from(leadsTable).where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, ownerId(req)), meu)).limit(1);
  return l ?? null;
}

router.get("/leads/:id/financeiro", async (req, res): Promise<void> => {
  const id = lerId(req.params.id);
  if (!id) { res.status(400).json({ error: "Negócio inválido." }); return; }
  const l = await negocioDe(req, id);
  if (!l) { res.status(404).json({ error: "Negócio não encontrado." }); return; }
  const oid = ownerId(req);
  const temFinanceiro = req.user?.role === "admin" || await empresaTemRecurso(oid, "financeiro");
  if (!temFinanceiro) {
    res.json({ pode_lancar: false, pode_receber: false, negocio: { id: l.id, empresa: l.empresa, nome: l.nome, valor_centavos: lerDecimal(String(l.valor ?? "0"), 2) ?? 0, ganho: l.estagio === "ganho" }, lancamento: null, asaas: false });
    return;
  }
  res.json({ pode_lancar: true, pode_receber: opera(req), ...(await situacaoDoNegocio(oid, l)) });
});

router.post("/leads/:id/financeiro", exigeRecurso("financeiro"), async (req, res): Promise<void> => {
  const id = lerId(req.params.id);
  if (!id) { res.status(400).json({ error: "Negócio inválido." }); return; }
  const l = await negocioDe(req, id);
  if (!l) { res.status(404).json({ error: "Negócio não encontrado." }); return; }
  if (l.estagio !== "ganho") { res.status(409).json({ error: "O negócio não está no Ganho: mova-o para a coluna de Ganho antes de lançar." }); return; }
  const oid = ownerId(req);
  if (await cobradoPeloAsaas(oid, id)) { res.status(409).json({ error: "Este negócio é cobrado pelo Asaas: o recebimento entra sozinho no Financeiro." }); return; }
  const g = lerGanho((req.body ?? {}) as Record<string, unknown>, hojeEmBrasilia(), opera(req));
  if (!g.ok) { res.status(400).json({ error: g.erro }); return; }
  try {
    const lancamento = await lancarGanho(req, oid, { id: l.id, empresa: l.empresa }, g.valor);
    res.status(201).json({ lancamento, valor_centavos: g.valor.valor });
  } catch (err) {
    if (err instanceof ErroDoGanho) { res.status(err.status).json({ error: err.message }); return; }
    throw err;
  }
});

router.post("/financeiro/lancamentos/:id/estornar-negocio", soQuemOperaOFinanceiro, async (req, res): Promise<void> => {
  const id = lerId(req.params.id);
  if (!id) { res.status(400).json({ error: "Lançamento inválido." }); return; }
  try {
    res.json(await estornarRecebimentoDoNegocio(req, ownerId(req), id));
  } catch (err) {
    if (err instanceof ErroDoGanho) { res.status(err.status).json({ error: err.message }); return; }
    throw err;
  }
});

export default router;
