import express, { type Express } from "express";
import cors from "cors";
import path from "path";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";

const workspaceRoot = process.cwd().endsWith(path.join("artifacts", "api-server"))
  ? path.resolve(process.cwd(), "../..")
  : process.cwd();

const publicDir = path.resolve(workspaceRoot, "artifacts/api-server/public");

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

// Engine.io (Socket.io) se anexa a este MESMO http.Server como um SEGUNDO
// listener do evento 'request' (em initFunilSocket, dentro do callback de
// app.listen() em index.ts — ou seja, só depois que o servidor já subiu).
// Só que o Express (este `app`) é o listener passado direto pra
// http.createServer()/app.listen(), então ele roda PRIMEIRO pra toda
// requisição, sempre. Sem este bloqueio, o catch-all da SPA mais abaixo
// (ou o 404 padrão do Express) respondia às requisições de /socket.io/*
// antes delas chegarem no Engine.io — o handshake nunca completava e o
// navegador via a conexão simplesmente morrer (net::ERR_EMPTY_RESPONSE),
// quebrando todo o tempo real do app (Modo Sombra, digitando, handoffs).
// Aqui a gente não responde nem chama next() pra esse prefixo, deixando o
// pedido "cair" pro próximo listener de 'request' no servidor HTTP.
app.use((req, res, next) => {
  if (req.path.startsWith("/socket.io")) return;
  next();
});

app.use("/api", router);

app.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  next();
});

app.use(express.static(publicDir));

// Landing page pública de marketing (dark mode, neon) — não faz parte do app.
app.get("/landing", (_req, res) => {
  res.sendFile(path.join(publicDir, "landing.html"));
});

// Demo do Agente JOE conectado a backend Java externo (túnel ngrok).
app.get("/agente", (_req, res) => {
  res.sendFile(path.join(publicDir, "agente.html"));
});

app.get("/{*splat}", (_req, res) => {
  res.sendFile(path.join(publicDir, "index.html"));
});

// Error handler global: garante que erros não tratados nas rotas /api sempre
// retornem JSON (e não uma página HTML de erro), para o frontend conseguir ler
// a mensagem em vez de mostrar apenas "Erro de conexão".
app.use(
  (
    err: unknown,
    req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    logger.error({ err, url: req.originalUrl }, "Erro não tratado na requisição");
    if (res.headersSent) return;
    if (req.path.startsWith("/api")) {
      res
        .status(500)
        .json({ error: "Erro interno no servidor. Tente novamente em instantes." });
      return;
    }
    res.status(500).send("Erro interno no servidor.");
  },
);

export default app;
