import pino from "pino";
import pretty from "pino-pretty";

const isProduction = process.env.NODE_ENV === "production";

const opcoes = {
  level: process.env.LOG_LEVEL ?? "info",
  redact: [
    "req.headers.authorization",
    "req.headers.cookie",
    "res.headers['set-cookie']",
  ],
};

// Fora de produção os logs saem bonitos (pino-pretty), mas formatados aqui
// mesmo, na thread principal — não num "transport", que roda o pino-pretty
// numa thread separada (worker). Com o node --watch do Node 24, essa thread
// recebe mensagens do próprio --watch que ela não conhece, morre na hora, e o
// logger passa a lançar "the worker has exited" a cada linha: o servidor
// travava no arranque sem mostrar nada além do aviso do [db]. No mesmo
// processo não existe thread para morrer, e o log nunca some em silêncio.
// Em produção, nada muda: JSON direto na saída padrão.
export const logger = isProduction
  ? pino(opcoes)
  : pino(opcoes, pretty({ colorize: true, sync: true }));
