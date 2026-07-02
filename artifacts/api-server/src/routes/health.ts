import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { isDatabaseConfigured, pool } from "@workspace/db";
import { describeDbError } from "../lib/db-error";

const router: IRouter = Router();

router.get("/healthz", (_req, res) => {
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json(data);
});

// Diagnóstico público do banco: permite conferir a conexão sem precisar ler os
// logs do servidor. Útil na hospedagem (ex.: Hostinger) para saber se a
// DATABASE_URL está correta. Não expõe segredos.
router.get("/health/db", async (_req, res) => {
  // Nunca cachear o diagnóstico: precisa refletir o estado atual após mudar a
  // variável de ambiente e reimplantar (senão o navegador mostra o resultado
  // antigo e parece que "não mudou nada").
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  if (!isDatabaseConfigured) {
    res.status(503).json({
      ok: false,
      configured: false,
      error:
        "DATABASE_URL não configurada. Defina a variável no painel da hospedagem e reinicie o app.",
    });
    return;
  }
  try {
    await pool.query("select 1");
    res.json({ ok: true, configured: true });
  } catch (err) {
    const info = describeDbError(err);
    res.status(503).json({
      ok: false,
      configured: true,
      code: info.code,
      error: info.messages[0] ?? "Falha ao conectar no banco.",
      hint: info.hint,
    });
  }
});

export default router;
