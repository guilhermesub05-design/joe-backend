// ─────────────────────────────────────────────────────────────────────────────
// Rastro do arranque — só no PC (fora de produção)
//
// Grava, sem passar pelo logger, os passos do arranque em boot-local.log (na
// pasta de onde o servidor foi iniciado): quando começou, se chegou a escutar
// a porta, qualquer exceção, quando saiu. Foi ele que mostrou por que o JOE
// travava no PC sem dizer nada: a thread do logger morria com o node --watch
// do Node 24, e o handler de exceções entrava em laço.
//
// Cada arranque recomeça o arquivo do zero, e ele para de crescer em 256 KB:
// um laço de exceções nunca mais enche o disco. Nunca grava variáveis de
// ambiente nem senhas — só passos, horários e mensagens de erro, com
// credencial dentro de URL (usuario:senha@) mascarada. Em produção
// (NODE_ENV=production) não faz nada.
// ─────────────────────────────────────────────────────────────────────────────
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ligado = process.env.NODE_ENV !== "production";
const arquivo = path.resolve(process.cwd(), "boot-local.log");
const inicio = Date.now();
const LIMITE_BYTES = 256 * 1024;
let escritos = 0;
let primeira = true;

function mascarar(s: string): string {
  return s.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1***@");
}

export function rastro(passo: string): void {
  if (!ligado || escritos >= LIMITE_BYTES) return;
  let linha = `${new Date().toISOString()} +${Date.now() - inicio}ms [pid ${process.pid}] ${mascarar(passo)}\n`;
  if (escritos + Buffer.byteLength(linha) >= LIMITE_BYTES) {
    linha = `${new Date().toISOString()} rastro interrompido: chegou a ${LIMITE_BYTES / 1024} KB neste arranque\n`;
    escritos = LIMITE_BYTES;
  } else {
    escritos += Buffer.byteLength(linha);
  }
  try {
    if (primeira) {
      primeira = false;
      writeFileSync(arquivo, linha);
    } else {
      appendFileSync(arquivo, linha);
    }
  } catch {
    /* sem disco para o rastro: o servidor segue */
  }
}

if (ligado) {
  rastro(`início — node ${process.version} em ${process.platform}, pasta ${process.cwd()}`);
  process.on("uncaughtExceptionMonitor", (err) => {
    rastro(`EXCEÇÃO: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  });
  process.on("exit", (code) => rastro(`saiu (código ${code})`));
  for (const s of [5, 20, 60]) {
    setTimeout(() => {
      const recursos = typeof process.getActiveResourcesInfo === "function" ? process.getActiveResourcesInfo().join(",") : "?";
      rastro(`${s}s depois — recursos ativos: ${recursos}`);
    }, s * 1000).unref();
  }
}
