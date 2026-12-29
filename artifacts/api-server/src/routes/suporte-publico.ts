// Issue #12 (B10): o canal de suporte fora do app — a página /suporte, para
// quem não consegue entrar. O e-mail de um login liga o chamado à empresa
// desse login; e-mail desconhecido entra na fila como "sem empresa", e a fila
// liga à mão. A resposta é a mesma nos dois casos (não confirma quem tem conta).

import { Router, type IRouter } from "express";
import { sql } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { Limitador } from "../lib/esqueci-senha";
import { ipDoPedido } from "../lib/trilha-regras";
import { abrirChamado } from "../lib/suporte";
import { artigosDaAjuda } from "../lib/ajuda-vigor";
import { TEMAS, buscarArtigos } from "../lib/ajuda-artigos";

const router: IRouter = Router();
export const chamadosPorIp = new Limitador(5, 60 * 60_000);
export const chamadosPorEmail = new Limitador(3, 60 * 60_000);
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

router.post("/publico/suporte", async (req, res): Promise<void> => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const email = String(b.email ?? "").trim().toLowerCase();
  const nome = String(b.nome ?? "").trim().slice(0, 120);
  const assunto = String(b.assunto ?? "").trim();
  const mensagem = String(b.mensagem ?? "").trim();
  // Campo escondido: robô preenche, gente não vê.
  if (String(b.site ?? "").trim()) { res.status(201).json({ ok: true }); return; }
  if (!EMAIL.test(email)) { res.status(400).json({ error: "Informe um e-mail válido para a resposta." }); return; }
  if (assunto.length < 3 || mensagem.length < 10) { res.status(400).json({ error: "Conte em poucas palavras o que aconteceu (assunto e mensagem)." }); return; }
  const ip = ipDoPedido({ remoto: req.socket?.remoteAddress ?? null, encaminhado: req.headers["x-forwarded-for"] }) ?? "?";
  if (!chamadosPorIp.permite(ip) || !chamadosPorEmail.permite(email)) {
    res.status(429).json({ error: "Muitos chamados em pouco tempo. Espere um pouco ou responda pelo chamado que já abriu." });
    return;
  }
  const [u] = await db.select({ empresa: usersTable.companyId, nome: usersTable.name })
    .from(usersTable).where(sql`lower(${usersTable.email}) = ${email}`).limit(1);
  await abrirChamado({
    ownerId: u?.empresa ?? null, assunto, mensagem, categoria: "site",
    prioridade: b.urgente === true ? "critica" : "media",
    autor: nome || u?.nome || email, autorEmail: email, canal: "site",
  });
  res.status(201).json({ ok: true });
});

router.get("/publico/ajuda", async (req, res): Promise<void> => {
  const q = String(req.query.q ?? "");
  const artigos = await artigosDaAjuda();
  res.json({ temas: TEMAS, artigos: q.trim() ? buscarArtigos(q, 8, artigos) : artigos });
});

export default router;
