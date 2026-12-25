// ─────────────────────────────────────────────────────────────────────────────
// A velocidade da API, medida em cada pedido (as regras: velocidade-regras.ts)
//
// Montado em /api antes de tudo (app.ts): conta o tempo do pedido no servidor e
// as consultas ao banco feitas nele (@workspace/db, comContaDoBanco). A
// resposta sai com o cabeçalho Server-Timing — o navegador mostra na aba Rede
// — e a rota entra no retrato da última hora deste processo, que o Command
// Center (Infraestrutura) mostra. Medir nunca segura nem derruba a resposta.
// ─────────────────────────────────────────────────────────────────────────────
import type { NextFunction, Request, Response } from "express";
import { comContaDoBanco, type ContaDoBanco } from "@workspace/db";
import { cabecalhoServerTiming, registrar, retratoDaVelocidade, rotaDoPedido, type RotaNaTela, type Velocidades } from "./velocidade-regras";

const velocidades: Velocidades = new Map();

export function medirVelocidade(req: Request, res: Response, next: NextFunction): void {
  const conta: ContaDoBanco = { consultas: 0, ms: 0, conexaoMs: 0 };
  const inicio = performance.now();
  // Num erro, o Express já saiu do /api quando a resposta termina (req.baseUrl
  // volta a ""): o nome da rota guarda o de agora.
  const base = req.baseUrl;
  const writeHead = res.writeHead as (...a: unknown[]) => Response;
  (res as unknown as { writeHead: (...a: unknown[]) => Response }).writeHead = function (this: Response, ...a: unknown[]) {
    try {
      if (!res.headersSent) {
        res.setHeader("Server-Timing", cabecalhoServerTiming({ appMs: performance.now() - inicio, bancoMs: conta.ms, consultas: conta.consultas, conexaoMs: conta.conexaoMs }));
      }
    } catch { /* medir nunca segura a resposta */ }
    return writeHead.apply(this, a);
  };
  res.on("finish", () => {
    try {
      const rota = rotaDoPedido(req.method, req.baseUrl || base || "", (req.route?.path as string | undefined) ?? null, req.originalUrl ?? req.url);
      registrar(velocidades, rota, {
        t: Date.now(), ms: performance.now() - inicio, consultas: conta.consultas,
        bancoMs: conta.ms, conexaoMs: conta.conexaoMs, erro: res.statusCode >= 500,
      });
    } catch { /* idem */ }
  });
  comContaDoBanco(conta, () => next());
}

/** As rotas mais lentas da última hora neste processo (Command Center). */
export function velocidadesParaATela(): RotaNaTela[] {
  return retratoDaVelocidade(velocidades, Date.now());
}
