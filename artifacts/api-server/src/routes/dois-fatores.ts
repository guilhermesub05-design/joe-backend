// ─────────────────────────────────────────────────────────────────────────────
// Verificação em duas etapas, em Meu Perfil
//
//   GET  /me/2fa            — ativa? quantos códigos de recuperação restam?
//   POST /me/2fa/iniciar    — { senha } → o QR (e o segredo, para digitar)
//   POST /me/2fa/confirmar  — { codigo } → ativa; devolve os 8 códigos de recuperação
//   POST /me/2fa/desligar   — { senha, codigo } (melhorias-93: o Master Admin também desliga)
//   POST /me/2fa/codigos    — { codigo } → 8 códigos de recuperação novos
//
// Montado ANTES da porta que exige a verificação do Master Admin (routes/
// index.ts): é por aqui que ele a ativa. Ativar e desligar pedem a senha: quem
// achou um computador com o JOE aberto não tranca o dono fora da conta.
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { eq } from "drizzle-orm";
import QRCode from "qrcode";
import { db, usersTable, auditLogsTable } from "@workspace/db";
import { requireAuth } from "../middlewares/require-auth";
import { verifyPassword } from "../lib/password";
import { uriDoAutenticador, segredoLegivel, exigeDoisFatores, recomendaDoisFatores } from "../lib/dois-fatores";
import {
  estadoDoisFatores, iniciarCadastro, confirmarCadastro, desligarDoisFatores, trocarCodigosDeRecuperacao,
} from "../lib/dois-fatores-banco";
import { mandarLinkDeDesligar } from "../lib/perdi-o-celular";

const router: IRouter = Router();

async function euMesmo(req: Request) {
  return (await db.select().from(usersTable).where(eq(usersTable.id, req.user!.userId)).limit(1))[0];
}

async function auditar(u: { name: string; companyId: number | null }, evento: string, detalhes: string): Promise<void> {
  await db.insert(auditLogsTable).values({ ownerId: u.companyId, operador: u.name, evento, detalhes }).catch(() => undefined);
}

async function senhaCerta(req: Request, res: Response, senha: unknown): Promise<typeof usersTable.$inferSelect | null> {
  const u = await euMesmo(req);
  if (!u) { res.status(401).json({ error: "Conta não encontrada. Entre de novo." }); return null; }
  if (typeof senha !== "string" || !senha || !(await verifyPassword(senha, u.password))) {
    res.status(400).json({ error: "Senha incorreta." });
    return null;
  }
  return u;
}

router.get("/me/2fa", requireAuth, async (req, res): Promise<void> => {
  const e = await estadoDoisFatores(req.user!.userId);
  const papel = req.user!.role;
  res.json({ ...e, obrigatoria: false, exigida: exigeDoisFatores(papel, e.ativa), recomendada: recomendaDoisFatores(papel) });
});

router.post("/me/2fa/iniciar", requireAuth, async (req, res): Promise<void> => {
  const u = await senhaCerta(req, res, req.body?.senha);
  if (!u) return;
  if ((await estadoDoisFatores(u.id)).ativa) {
    res.status(409).json({ error: "A verificação em duas etapas já está ativa. Para trocar de celular, desligue e ative de novo." });
    return;
  }
  const segredo = await iniciarCadastro(u.id);
  const uri = uriDoAutenticador(segredo, u.email);
  res.json({ qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }), segredo: segredoLegivel(segredo), conta: u.email });
});

router.post("/me/2fa/confirmar", requireAuth, async (req, res): Promise<void> => {
  const r = await confirmarCadastro(req.user!.userId, req.body?.codigo);
  if (!r.ok) { res.status(400).json({ error: r.erro }); return; }
  const u = await euMesmo(req);
  if (u) await auditar(u, "2FA_ATIVADA", `Verificação em duas etapas ativada por ${u.email}.`);
  res.json({ ok: true, codigos: r.codigos });
});

router.post("/me/2fa/desligar", requireAuth, async (req, res): Promise<void> => {
  const u = await senhaCerta(req, res, req.body?.senha);
  if (!u) return;
  const r = await desligarDoisFatores(u.id, req.body?.codigo);
  if (!r.ok) { res.status(r.status).json({ error: r.erro }); return; }
  await auditar(u, "2FA_DESLIGADA", `Verificação em duas etapas desligada por ${u.email}.`);
  res.json({ ok: true });
});

// melhorias-94: "Não tenho o código" no Desligar de Meu Perfil — o mesmo link do "Perdi o celular", no e-mail da conta.
router.post("/me/2fa/link-por-email", requireAuth, async (req, res): Promise<void> => {
  const r = await mandarLinkDeDesligar(req, req.user!.userId);
  res.status(r.status).json(r.corpo);
});

router.post("/me/2fa/codigos", requireAuth, async (req, res): Promise<void> => {
  const r = await trocarCodigosDeRecuperacao(req.user!.userId, req.body?.codigo);
  if (!r.ok) { res.status(r.status).json({ error: r.erro }); return; }
  const u = await euMesmo(req);
  if (u) await auditar(u, "2FA_CODIGOS_NOVOS", `Códigos de recuperação refeitos por ${u.email}.`);
  res.json({ ok: true, codigos: r.codigos });
});

export default router;
