import { Router, type IRouter } from "express";
import { eq, desc, and, inArray } from "drizzle-orm";
import { db, auditLogsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { ehGestao } from "../lib/permissoes";
import { meuNome } from "../lib/quem-sou";

const router: IRouter = Router();

// A auditoria é o registro da EMPRESA: quem apagou, quem vendeu, quem trocou o
// plano. A gestão vê tudo; o vendedor vê só o que ele mesmo fez (é o que
// alimenta a "Atividade recente" do Dashboard dele). Antes, qualquer vendedor
// lia o registro inteiro da empresa. O limite tem teto: ?limit=10000000 não
// pode virar uma consulta que varre a tabela toda.
router.get("/audit", async (req, res): Promise<void> => {
  const pedido = parseInt(String(req.query.limit ?? "50"), 10);
  const limit = Number.isSafeInteger(pedido) && pedido > 0 ? Math.min(pedido, 200) : 50;
  const oid = ownerId(req);
  const conds = [eq(auditLogsTable.ownerId, oid)];
  if (!ehGestao(req.user?.role)) {
    const nomes = [...new Set([req.user?.name, await meuNome(req)].filter((n): n is string => !!n))];
    if (nomes.length === 0) { res.json([]); return; }
    conds.push(inArray(auditLogsTable.operador, nomes));
  }
  const logs = await db.select().from(auditLogsTable).where(and(...conds)).orderBy(desc(auditLogsTable.timestamp)).limit(limit);
  res.json(logs);
});

// POST /audit — registrar evento de auditoria (chamado pelo frontend)
router.post("/audit", async (req, res): Promise<void> => {
  const { action, details } = req.body ?? {};
  const oid = ownerId(req);

  if (!action && !details) {
    res.status(400).json({ error: "action ou details são obrigatórios" });
    return;
  }

  // Um registro de auditoria só vale se ninguém puder escrever nele em nome de
  // outro. Quem registra é a sessão (o campo "user" do corpo é ignorado); o
  // evento vira um código (letras, números e _), com o prefixo APP_ para nunca
  // se passar por um evento que o próprio servidor grava — VENDA_COMPUTADA,
  // VENDEDOR_REMOVIDO...; e o texto tem tamanho máximo.
  const codigo = String(action ?? "EVENTO").toUpperCase().replace(/[^A-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "EVENTO";
  const texto = String(details ?? action ?? "Evento registrado").slice(0, 500);

  const [log] = await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: req.user?.name ?? "Sistema",
    evento: `APP_${codigo}`,
    detalhes: texto,
  }).returning();

  res.status(201).json(log);
});

export default router;
