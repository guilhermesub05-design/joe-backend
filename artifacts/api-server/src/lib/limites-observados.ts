// ─────────────────────────────────────────────────────────────────────────────
// O limite do plano batido, observado num lugar só
//
// Quatro rotas recusam por cota (Equipe, cadastro de vendedor, propostas do
// mês, análises do Copilot) e todas respondem igual: 402 com `recurso`,
// `plano_atual` e `cota`. Em vez de lembrar de auditar em cada uma — e
// esquecer na quinta —, este middleware olha a resposta: 402 com cota é um
// limite batido, e vira um evento na auditoria da empresa e da plataforma
// ("Acme atingiu o limite de pessoas na Equipe do Gratuito"). Um por empresa,
// recurso e dia (lib/auditoria-plataforma.ts).
//
// O 402 da licença suspensa não tem `cota` e não conta.
// ─────────────────────────────────────────────────────────────────────────────
import type { NextFunction, Request, Response } from "express";
import { anotarLimiteDoPlano } from "./auditoria-plataforma";
import { NOME_PLANO } from "./plano-regras";

export function observarLimitesDoPlano(req: Request, res: Response, next: NextFunction): void {
  const json = res.json.bind(res);
  res.json = ((corpo: unknown) => {
    try {
      const c = corpo as { recurso?: unknown; plano_atual?: unknown; plano_nome?: unknown; cota?: { usado?: unknown; limite?: unknown } } | null;
      if (res.statusCode === 402 && c && typeof c.recurso === "string" && c.cota && typeof c.cota === "object" && req.ownerId) {
        const plano = typeof c.plano_nome === "string" ? c.plano_nome
          : typeof c.plano_atual === "string" ? (NOME_PLANO as Record<string, string>)[c.plano_atual] ?? c.plano_atual : "atual";
        anotarLimiteDoPlano({
          empresaId: req.ownerId, recurso: c.recurso, plano,
          usado: Number(c.cota.usado) || null, limite: Number(c.cota.limite) || null,
          operador: req.user?.name,
        });
      }
    } catch { /* observar nunca muda a resposta */ }
    return json(corpo);
  }) as Response["json"];
  next();
}
