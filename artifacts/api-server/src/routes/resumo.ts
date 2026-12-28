// ─────────────────────────────────────────────────────────────────────────────
// Resumo semanal por e-mail: a escolha de cada um e o exemplo
//
//   GET  /resumo-semanal          — recebo ou não (e qual é o padrão do papel)
//   PUT  /resumo-semanal          — { recebe: true | false }
//   GET  /resumo-semanal/previa   — o e-mail da semana passada, como sairia
//   POST /resumo-semanal/teste    — manda esse e-mail agora, só para mim
//   POST /admin/resumo-semanal/rodar — Master Admin: o envio da semana, já
//                                      (sem esperar segunda; nunca repete)
//
// O resumo é da gestão: diretor (recebe por padrão) e gestor (se ligar).
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable, auditLogsTable } from "@workspace/db";
import { ownerId, exigePlataforma } from "../lib/tenant";
import { recebeResumo, semanaAnterior, emailDoResumo } from "../lib/resumo-semanal";
import { resumoDaEmpresa, nomeDaEmpresa, linkDoApp, enviarResumosDaSemana } from "../lib/resumo-envio";
import { enviarPelaPlataforma } from "../lib/email-plataforma";

const router: IRouter = Router();

const PAPEIS = new Set(["diretor", "gestor"]);
function daGestao(req: Request, res: Response): boolean {
  if (PAPEIS.has(req.user?.role ?? "")) return true;
  res.status(403).json({ error: "O resumo semanal é da gestão da empresa (diretor e gestor)." });
  return false;
}

async function oEmail(req: Request) {
  const oid = ownerId(req);
  const semana = semanaAnterior(new Date());
  const [r, empresa] = await Promise.all([resumoDaEmpresa(oid, semana), nomeDaEmpresa(oid)]);
  return { semana, vazio: r.totalNegocios === 0, ...emailDoResumo(r, { nome: req.user!.name, empresa, link: linkDoApp() }) };
}

router.get("/resumo-semanal", async (req, res): Promise<void> => {
  if (!daGestao(req, res)) return;
  const [u] = await db.select({ escolha: usersTable.resumoSemanal }).from(usersTable).where(eq(usersTable.id, req.user!.userId)).limit(1);
  const papel = req.user!.role;
  res.json({ recebe: recebeResumo(papel, u?.escolha), padrao: recebeResumo(papel, null), escolheu: u?.escolha != null });
});

router.put("/resumo-semanal", async (req, res): Promise<void> => {
  if (!daGestao(req, res)) return;
  const recebe = req.body?.recebe;
  if (typeof recebe !== "boolean") { res.status(400).json({ error: "Diga se quer receber (true) ou não (false)." }); return; }
  await db.update(usersTable).set({ resumoSemanal: recebe }).where(eq(usersTable.id, req.user!.userId));
  res.json({ ok: true, recebe });
});

router.get("/resumo-semanal/previa", async (req, res): Promise<void> => {
  if (!daGestao(req, res)) return;
  const e = await oEmail(req);
  res.json({ semana: e.semana.chave, assunto: e.subject, html: e.html, vazio: e.vazio });
});

// Um teste por minuto por pessoa: o botão não vira disparador de e-mail.
const ultimoTeste = new Map<number, number>();
router.post("/resumo-semanal/teste", async (req, res): Promise<void> => {
  if (!daGestao(req, res)) return;
  const uid = req.user!.userId;
  const agora = Date.now();
  if (agora - (ultimoTeste.get(uid) ?? 0) < 60_000) { res.status(429).json({ error: "Espere um minuto para mandar outro teste." }); return; }
  ultimoTeste.set(uid, agora);
  const [u] = await db.select({ email: usersTable.email }).from(usersTable).where(eq(usersTable.id, uid)).limit(1);
  if (!u) { res.status(404).json({ error: "Conta não encontrada." }); return; }
  const e = await oEmail(req);
  try {
    await enviarPelaPlataforma({ to: [u.email], subject: `[Teste] ${e.subject}`, text: e.text, html: e.html });
  } catch (err) {
    ultimoTeste.delete(uid);
    const msg = err instanceof Error ? err.message : String(err);
    req.log.warn({ msg }, "[resumo semanal] o teste não saiu");
    res.status(503).json({
      error: /não configurado/i.test(msg)
        ? "O e-mail da plataforma ainda não está configurado: o resumo não tem por onde sair."
        : "O servidor de e-mail não aceitou o envio agora. Tente de novo em alguns minutos.",
    });
    return;
  }
  res.json({ ok: true, para: u.email });
});

router.post("/admin/resumo-semanal/rodar", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const placar = await enviarResumosDaSemana(new Date(), { forcar: true });
  await db.insert(auditLogsTable).values({
    ownerId: ownerId(req), operador: req.user?.name ?? "Sistema", evento: "RESUMO_SEMANAL_RODADO",
    detalhes: `Semana ${placar.semana ?? "-"}: ${placar.enviados} enviado(s), ${placar.vazios} sem negócios, ${placar.erros} com erro, ${placar.suprimidos} suprimido(s) (demonstração)${placar.motivo ? ` (${placar.motivo})` : ""}.`,
  });
  res.json(placar);
});

export default router;
