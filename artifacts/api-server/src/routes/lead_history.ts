import { Router, type IRouter, type Request } from "express";
import { db, leadHistoryTable, auditLogsTable, leadsTable } from "@workspace/db";
import { eq, and, desc } from "drizzle-orm";
import { ownerId } from "../lib/tenant";
import { alcance, condDoAlcance } from "../lib/alcance";
import { detectarObjecoes } from "../lib/objecoes";

const router: IRouter = Router();

// Os tipos de evento escritos por gente, onde o cliente pode ter levantado uma
// objeção. "estagio" e "objecao" são do próprio sistema.
const TIPOS_COM_OBJECAO = new Set(["nota", "ligacao", "email", "reuniao", "whatsapp"]);

// O histórico é do negócio: só abre para quem alcança o negócio, da mesma
// empresa e, se for vendedor, dele (lib/alcance.ts). Antes, o POST gravava
// histórico em qualquer id de lead e assinava com o nome que viesse no corpo.
async function negocioAlcancavel(req: Request, id: number): Promise<boolean> {
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  const [l] = await db.select({ id: leadsTable.id }).from(leadsTable)
    .where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, ownerId(req)), condDoAlcance(alcance(req), leadsTable.sellerId))).limit(1);
  return !!l;
}

router.get("/leads/:id/history", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  const oid = ownerId(req);
  if (!(await negocioAlcancavel(req, id))) { res.status(404).json({ error: "Lead não encontrado" }); return; }
  const rows = await db.select().from(leadHistoryTable).where(and(eq(leadHistoryTable.leadId, id), eq(leadHistoryTable.ownerId, oid))).orderBy(desc(leadHistoryTable.createdAt));
  res.json(rows);
});

router.post("/leads/:id/history", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  const oid = ownerId(req);
  const { tipo, titulo, descricao } = req.body;
  // Quem assina é a sessão, não o corpo: "operador" vindo do navegador deixava
  // qualquer um registrar uma nota no nome do diretor.
  const operador = req.user?.name ?? "Sistema";
  if (!tipo || !titulo) { res.status(400).json({ error: "tipo e titulo obrigatórios" }); return; }
  if (!(await negocioAlcancavel(req, id))) { res.status(404).json({ error: "Lead não encontrado" }); return; }
  const [row] = await db.insert(leadHistoryTable).values({ ownerId: oid, leadId: id, tipo, titulo, descricao: descricao || null, operador }).returning();
  await db.insert(auditLogsTable).values({ ownerId: oid, operador, evento: "LEAD_HISTORICO", detalhes: `[${String(tipo).toUpperCase()}] ${titulo} — Lead #${id}` });
  // A nota que parece objeção ("achou caro", "vai ver com o sócio") volta com
  // a sugestão, e a tela pergunta se guarda na memória do negócio
  // (lib/objecoes.ts). Só sugere: quem decide é a pessoa, com um clique.
  const objecoes_sugeridas = TIPOS_COM_OBJECAO.has(String(tipo)) ? detectarObjecoes(`${titulo} ${descricao ?? ""}`) : [];
  res.json({ ...row, objecoes_sugeridas });
});

export default router;
