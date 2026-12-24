// ─────────────────────────────────────────────────────────────────────────────
// A velocidade de cada rota da API (regras puras, testáveis sem servidor)
//
// Cada pedido da API sai com o cabeçalho Server-Timing — quanto tempo ficou no
// servidor, quanto disso foi banco, quantas consultas e quanto se esperou por
// uma conexão — e entra no retrato da última hora por rota, que o Command
// Center mostra (as mais lentas primeiro). Quem mede é lib/velocidade.ts.
// ─────────────────────────────────────────────────────────────────────────────

export type Amostra = { t: number; ms: number; consultas: number; bancoMs: number; conexaoMs: number; erro: boolean };
export type HistoricoDaRota = { amostras: Amostra[]; proxima: number };
export type Velocidades = Map<string, HistoricoDaRota>;

/** Quantas amostras cada rota guarda (as mais recentes): o p95 de 200 já é estável. */
export const AMOSTRAS_POR_ROTA = 200;
/** Teto de rotas diferentes (caminhos inventados não enchem a memória). */
export const ROTAS_MAX = 300;

/**
 * O nome da rota para o retrato: o padrão do Express quando houve rota
 * ("/api/leads/:id"), senão o caminho com os números e códigos trocados por
 * ":id" — "/api/leads/123" e "/api/leads/124" são a mesma rota.
 */
export function rotaDoPedido(metodo: string, baseUrl: string, padrao: string | null, url: string): string {
  if (padrao) return `${metodo} ${baseUrl}${padrao === "/" && baseUrl ? "" : padrao}`;
  const caminho = (url.split("?")[0] ?? "")
    .split("/")
    .map((p) => (/^\d+$/.test(p) || /^[0-9a-f]{16,}$/i.test(p) || /^[0-9a-f-]{32,36}$/i.test(p) ? ":id" : p))
    .join("/");
  return `${metodo} ${caminho || "/"}`;
}

/** O cabeçalho Server-Timing (tempos em ms, com uma casa). */
export function cabecalhoServerTiming(p: { appMs: number; bancoMs: number; consultas: number; conexaoMs: number }): string {
  const ms = (v: number) => (Math.round(v * 10) / 10).toFixed(1);
  return `app;dur=${ms(p.appMs)}, db;dur=${ms(p.bancoMs)};desc="${p.consultas} consulta${p.consultas === 1 ? "" : "s"}", conexao;dur=${ms(p.conexaoMs)}`;
}

/** Guarda a amostra no histórico da rota (anel com as mais recentes). */
export function registrar(v: Velocidades, rota: string, a: Amostra): void {
  let h = v.get(rota);
  if (!h) {
    if (v.size >= ROTAS_MAX) return;
    h = { amostras: [], proxima: 0 };
    v.set(rota, h);
  }
  if (h.amostras.length < AMOSTRAS_POR_ROTA) h.amostras.push(a);
  else { h.amostras[h.proxima] = a; h.proxima = (h.proxima + 1) % AMOSTRAS_POR_ROTA; }
}

export function percentil(valores: number[], p: number): number | null {
  if (!valores.length) return null;
  const v = [...valores].sort((a, b) => a - b);
  const i = Math.min(v.length - 1, Math.max(0, Math.ceil((p / 100) * v.length) - 1));
  return v[i]!;
}

export type RotaNaTela = {
  rota: string; pedidos: number; p50: number; p95: number; maxMs: number;
  consultas: number; bancoMs: number; conexaoMs: number; erros: number;
};

/**
 * As rotas da janela (última hora), das mais lentas para as mais rápidas pelo
 * p95. Médias de consultas, banco e conexão por pedido, com uma casa.
 */
export function retratoDaVelocidade(v: Velocidades, agora: number, janelaMs = 3_600_000, max = 15): RotaNaTela[] {
  const um = (x: number) => Math.round(x * 10) / 10;
  const linhas: RotaNaTela[] = [];
  for (const [rota, h] of v) {
    const a = h.amostras.filter((s) => agora - s.t <= janelaMs);
    if (!a.length) continue;
    const ms = a.map((s) => s.ms);
    const n = a.length;
    linhas.push({
      rota, pedidos: n,
      p50: Math.round(percentil(ms, 50)!), p95: Math.round(percentil(ms, 95)!), maxMs: Math.round(Math.max(...ms)),
      consultas: um(a.reduce((s, x) => s + x.consultas, 0) / n),
      bancoMs: um(a.reduce((s, x) => s + x.bancoMs, 0) / n),
      conexaoMs: um(a.reduce((s, x) => s + x.conexaoMs, 0) / n),
      erros: a.filter((x) => x.erro).length,
    });
  }
  return linhas.sort((x, y) => y.p95 - x.p95 || y.pedidos - x.pedidos).slice(0, max);
}
