// ─────────────────────────────────────────────────────────────────────────────
// A saúde do servidor: o que o monitor de fora e o Command Center consultam
//
//   · /api/health/db (público): o banco responde? Em até 5 segundos, com a
//     versão no ar — é o endereço para o UptimeRobot (ou outro monitor) avisar
//     quando o site cair. Sem detalhe do erro: a mensagem crua do driver
//     traz usuário e endereço do banco, e esta rota é aberta.
//   · /api/admin/saude (Master Admin): banco, e-mail, cobrança, IA, WhatsApp,
//     alertas e os erros 500 das últimas 24 horas, num lugar só.
// ─────────────────────────────────────────────────────────────────────────────
import type { Request, Response, NextFunction } from "express";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDatabaseConfigured, pool } from "@workspace/db";
import { describeDbError } from "./db-error";

export const NO_AR_DESDE = new Date();

let versao: string | null = null;
/** Um código curto do pacote no ar (o hash do arquivo do servidor): muda a cada versão publicada. */
export function versaoDoServidor(): string {
  if (versao) return versao;
  try {
    versao = createHash("sha256").update(readFileSync(fileURLToPath(import.meta.url))).digest("hex").slice(0, 10);
  } catch {
    versao = "desconhecida";
  }
  return versao;
}

// ── Erros 500 das últimas 24 horas (por instância, desde o último boot) ─────
const JANELA_MS = 24 * 3_600_000;
const GUARDAR_NO_MAXIMO = 5_000;
const erros500: number[] = [];

/** Quantos instantes da lista caem na janela que termina agora. */
export function naJanela(instantes: number[], agora: number, janelaMs: number): number {
  let n = 0;
  for (const t of instantes) if (t > agora - janelaMs) n++;
  return n;
}

export function contarErros500(_req: Request, res: Response, next: NextFunction): void {
  res.on("finish", () => {
    if (res.statusCode < 500) return;
    erros500.push(Date.now());
    if (erros500.length > GUARDAR_NO_MAXIMO) erros500.splice(0, erros500.length - GUARDAR_NO_MAXIMO);
  });
  next();
}
export function erros500NasUltimas24h(agora = Date.now()): number {
  return naJanela(erros500, agora, JANELA_MS);
}

// ── O banco responde? ───────────────────────────────────────────────────────
export type PingDoBanco = { ok: true; ms: number } | { ok: false; ms: number; codigo: string; dica?: string };

export async function pingDoBanco(prazoMs = 5_000): Promise<PingDoBanco> {
  const inicio = Date.now();
  if (!isDatabaseConfigured) return { ok: false, ms: 0, codigo: "SEM_DATABASE_URL", dica: "DATABASE_URL não configurada. Defina a variável no painel da hospedagem e reinicie o app." };
  let relogio: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      pool.query("select 1"),
      new Promise((_, rejeita) => { relogio = setTimeout(() => rejeita(Object.assign(new Error("tempo esgotado"), { code: "TEMPO_ESGOTADO" })), prazoMs); }),
    ]);
    return { ok: true, ms: Date.now() - inicio };
  } catch (err) {
    const info = describeDbError(err);
    const codigo = info.code ?? "ERRO";
    return {
      ok: false, ms: Date.now() - inicio, codigo,
      dica: codigo === "TEMPO_ESGOTADO" ? `O banco não respondeu em ${Math.round(prazoMs / 1000)} segundos.` : info.hint,
    };
  } finally {
    if (relogio) clearTimeout(relogio);
  }
}
