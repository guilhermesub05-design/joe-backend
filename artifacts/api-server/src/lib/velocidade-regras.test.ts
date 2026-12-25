import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AMOSTRAS_POR_ROTA, ROTAS_MAX, cabecalhoServerTiming, percentil, registrar, retratoDaVelocidade, rotaDoPedido,
  type Amostra, type Velocidades,
} from "./velocidade-regras.ts";

const amostra = (t: number, ms: number, extra: Partial<Amostra> = {}): Amostra =>
  ({ t, ms, consultas: 2, bancoMs: 10, conexaoMs: 0, erro: false, ...extra });

test("o nome da rota: o padrão do Express quando houve rota; senão o caminho com os números trocados", () => {
  assert.equal(rotaDoPedido("GET", "/api", "/leads/:id", "/api/leads/123?x=1"), "GET /api/leads/:id");
  assert.equal(rotaDoPedido("GET", "/api", "/", "/api/"), "GET /api");
  assert.equal(rotaDoPedido("GET", "", null, "/api/leads/123?x=1"), "GET /api/leads/:id");
  assert.equal(rotaDoPedido("POST", "", null, "/api/funil/leads/42/mensagem-vendedor"), "POST /api/funil/leads/:id/mensagem-vendedor");
  assert.equal(rotaDoPedido("GET", "", null, "/api/x/0123456789abcdef0123/y"), "GET /api/x/:id/y", "código longo vira :id");
  assert.equal(rotaDoPedido("GET", "", null, "/api/x/3f2b8c1e-9d4a-4b7e-8f00-123456789abc"), "GET /api/x/:id", "uuid vira :id");
  assert.equal(rotaDoPedido("GET", "", null, "/api/whatsapp/chats"), "GET /api/whatsapp/chats");
});

test("o cabeçalho Server-Timing: servidor, banco com as consultas, espera por conexão", () => {
  assert.equal(
    cabecalhoServerTiming({ appMs: 251.26, bancoMs: 244.04, consultas: 2, conexaoMs: 0 }),
    'app;dur=251.3, db;dur=244.0;desc="2 consultas", conexao;dur=0.0',
  );
  assert.match(cabecalhoServerTiming({ appMs: 1, bancoMs: 1, consultas: 1, conexaoMs: 0 }), /desc="1 consulta"/);
});

test("cada rota guarda só as amostras mais recentes, e o número de rotas tem teto", () => {
  const v: Velocidades = new Map();
  for (let i = 0; i < AMOSTRAS_POR_ROTA + 50; i++) registrar(v, "GET /api/leads", amostra(i, i));
  const h = v.get("GET /api/leads")!;
  assert.equal(h.amostras.length, AMOSTRAS_POR_ROTA);
  assert.equal(Math.min(...h.amostras.map((a) => a.t)), 50, "as 50 mais antigas saíram");
  const w: Velocidades = new Map();
  for (let i = 0; i < ROTAS_MAX + 10; i++) registrar(w, `GET /api/r${i}`, amostra(0, 1));
  assert.equal(w.size, ROTAS_MAX, "caminhos inventados não enchem a memória");
});

test("percentil", () => {
  assert.equal(percentil([], 95), null);
  assert.equal(percentil([5], 95), 5);
  assert.equal(percentil([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50), 5);
  assert.equal(percentil([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10);
});

test("o retrato: só a última hora, das mais lentas para as mais rápidas, com as médias por pedido", () => {
  const agora = 10_000_000;
  const v: Velocidades = new Map();
  registrar(v, "GET /api/leads", amostra(agora - 1000, 250, { consultas: 2, bancoMs: 240 }));
  registrar(v, "GET /api/leads", amostra(agora - 2000, 270, { consultas: 2, bancoMs: 250, conexaoMs: 30 }));
  registrar(v, "GET /api/analytics", amostra(agora - 1000, 1000, { consultas: 8, bancoMs: 980, erro: true }));
  registrar(v, "GET /api/velha", amostra(agora - 3_700_000, 5000));
  const r = retratoDaVelocidade(v, agora);
  assert.deepEqual(r.map((x) => x.rota), ["GET /api/analytics", "GET /api/leads"], "a de mais de uma hora não entra");
  assert.deepEqual(r[1], { rota: "GET /api/leads", pedidos: 2, p50: 250, p95: 270, maxMs: 270, consultas: 2, bancoMs: 245, conexaoMs: 15, erros: 0 });
  assert.equal(r[0]!.erros, 1);
  assert.equal(retratoDaVelocidade(v, agora, 3_600_000, 1).length, 1, "o teto de linhas");
});
