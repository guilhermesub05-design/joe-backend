import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { NO_AR_DESDE, pingDoBanco, versaoDoServidor } from "../lib/saude";

const router: IRouter = Router();

router.get("/healthz", (_req, res) => {
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json(data);
});

// Diagnóstico público do banco: permite conferir a conexão sem precisar ler os
// logs do servidor. Útil na hospedagem (ex.: Hostinger) para saber se a
// DATABASE_URL está correta — e é o endereço do monitor de disponibilidade
// (UptimeRobot): 200 é "no ar", 503 é "o banco caiu", sem resposta é "o site
// caiu". Não expõe segredos: só o código do erro e a dica (a mensagem crua do
// driver traz o usuário e o endereço do banco, e esta rota é aberta).
router.get("/health/db", async (_req, res) => {
  // Nunca cachear o diagnóstico: precisa refletir o estado atual após mudar a
  // variável de ambiente e reimplantar (senão o navegador mostra o resultado
  // antigo e parece que "não mudou nada").
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  const ping = await pingDoBanco();
  const servidor = { versao: versaoDoServidor(), no_ar_desde: NO_AR_DESDE.toISOString() };
  if (ping.ok) {
    res.json({ ok: true, configured: true, ms: ping.ms, ...servidor });
    return;
  }
  res.status(503).json({
    ok: false,
    configured: ping.codigo !== "SEM_DATABASE_URL",
    code: ping.codigo,
    error: ping.codigo === "SEM_DATABASE_URL" ? ping.dica : "Não consegui falar com o banco.",
    hint: ping.dica,
    ...servidor,
  });
});

export default router;
