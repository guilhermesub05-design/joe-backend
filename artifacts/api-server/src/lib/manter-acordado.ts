// ───────────────────────────────────────────────────────────
// melhorias-96 — manter o JOE acordado na Hostinger.
//
// O servidor da Hostinger (LiteSpeed, "lsnode") encerra o processo do Node
// depois de 5 minutos sem nenhuma requisição — no log: "lsnode: no request in
// 300 seconds, exit". Com ele saíam a conexão do WhatsApp (e o robô do funil),
// os lembretes, os disparos agendados e as outras rotinas, até alguém abrir o
// JOE de novo. Aqui o próprio JOE se chama a cada 2 minutos pelo endereço
// público, como um visitante qualquer: nenhum processo fica 5 minutos sem pedido.
//
// Só chama o endereço do JOE (joeapp.com.br), e só depois de ver um pedido
// chegar por ele: no computador e nos testes (localhost), nada acontece.
// MANTER_ACORDADO=0 desliga. O pedido vai com o cabeçalho x-joe-acordado e
// fica fora do log de requisições (app.ts), para não encher o log da Hostinger.
// ───────────────────────────────────────────────────────────
import type { Request, Response, NextFunction } from "express";
import { logger } from "./logger";
import { enderecoParaAcordar, ehPedidoDeAcordar, CABECALHO_ACORDADO } from "./manter-acordado-regras";

export const INTERVALO_ACORDADO_MS = 2 * 60_000;

let endereco: string | null = null;
let relogio: NodeJS.Timeout | null = null;

export { ehPedidoDeAcordar };

/** Middleware: no primeiro pedido que chega pelo endereço do JOE, liga o relógio. */
export function anotarEnderecoParaAcordar(req: Request, _res: Response, next: NextFunction): void {
  if (!relogio && process.env.MANTER_ACORDADO !== "0") {
    const e = enderecoParaAcordar(req.headers.host);
    if (e) ligar(e);
  }
  next();
}

function ligar(e: string): void {
  endereco = e;
  logger.info({ endereco, minutos: INTERVALO_ACORDADO_MS / 60_000 }, "[acordado] o JOE se chama a cada 2 minutos — a Hostinger não encerra o processo (e o WhatsApp fica conectado)");
  relogio = setInterval(() => {
    void fetch(`${endereco}/api/healthz`, { headers: { [CABECALHO_ACORDADO]: "1" }, signal: AbortSignal.timeout(15_000) }).catch(() => undefined);
  }, INTERVALO_ACORDADO_MS);
  relogio.unref?.();
}
