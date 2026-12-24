// ─────────────────────────────────────────────────────────────────────────────
// A máquina (Command Center › Infraestrutura): CPU, memória, tráfego, banco
//
//   · CPU e memória: amostra a cada 5 s, do PRÓPRIO processo do JOE, contra o
//     que o contêiner permite (o cgroup — a Hostinger limita por plano). Sem
//     cgroup legível, contra a máquina inteira.
//   · Tráfego: um middleware na frente de tudo conta pedidos, bytes que saem
//     (já comprimidos — o que de fato passa no cabo), bytes que entram, erros
//     e o tempo de resposta. Por minuto, guardado 24 h na memória.
//   · Banco: tamanho, as maiores tabelas, conexões e o tempo de resposta.
//
// Tudo desta instância desde o último reinício — a tela diz isso.
// ─────────────────────────────────────────────────────────────────────────────
import os from "node:os";
import { readFileSync } from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { NextFunction, Request, Response } from "express";
import { pool, isDatabaseConfigured } from "@workspace/db";
import { limiteDoCgroup, nucleosDoCgroup, percentualDeCpu, percentil } from "./command-center-regras";
import { pingDoBanco } from "./saude";

const MIN = 60_000;

function ler(caminho: string): string | null {
  try { return readFileSync(caminho, "utf8"); } catch { return null; }
}

// ── Os limites do contêiner ─────────────────────────────────────────────────
function limiteDeMemoria(): number | null {
  return limiteDoCgroup(ler("/sys/fs/cgroup/memory.max")) ?? limiteDoCgroup(ler("/sys/fs/cgroup/memory/memory.limit_in_bytes"));
}
function nucleosDisponiveis(): { nucleos: number; doContainer: boolean } {
  const c = nucleosDoCgroup(ler("/sys/fs/cgroup/cpu.max"));
  if (c) return { nucleos: c, doContainer: true };
  const cota = Number(ler("/sys/fs/cgroup/cpu/cpu.cfs_quota_us")), periodo = Number(ler("/sys/fs/cgroup/cpu/cpu.cfs_period_us"));
  if (cota > 0 && periodo > 0) return { nucleos: Math.round((cota / periodo) * 100) / 100, doContainer: true };
  return { nucleos: typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length, doContainer: false };
}

// ── O minuto ────────────────────────────────────────────────────────────────
type Minuto = {
  t: number; pedidos: number; erros5xx: number; bytesSaida: number; bytesEntrada: number;
  latencias: number[]; cpuSoma: number; cpuN: number; rssMax: number;
};
const minutos: Minuto[] = [];
function minutoAtual(agora = Date.now()): Minuto {
  const t = Math.floor(agora / MIN) * MIN;
  let m = minutos[minutos.length - 1];
  if (!m || m.t !== t) {
    m = { t, pedidos: 0, erros5xx: 0, bytesSaida: 0, bytesEntrada: 0, latencias: [], cpuSoma: 0, cpuN: 0, rssMax: 0 };
    minutos.push(m);
    while (minutos.length && minutos[0]!.t < agora - 24 * 60 * MIN) minutos.shift();
  }
  return m;
}

// ── O tráfego ───────────────────────────────────────────────────────────────
/**
 * O primeiro middleware do app: embrulha write/end ANTES da compressão, então
 * o que ele soma é o que a compressão já entregou — os bytes de verdade.
 */
export function medirTrafego(req: Request, res: Response, next: NextFunction): void {
  const inicio = process.hrtime.bigint();
  let saida = 0;
  const write = res.write.bind(res) as (...a: unknown[]) => boolean;
  const end = res.end.bind(res) as (...a: unknown[]) => Response;
  const tamanho = (chunk: unknown, enc?: unknown): number => {
    if (!chunk || typeof chunk === "function") return 0;
    if (typeof chunk === "string") return Buffer.byteLength(chunk, typeof enc === "string" ? (enc as BufferEncoding) : "utf8");
    if (chunk instanceof Uint8Array) return chunk.byteLength;
    return 0;
  };
  (res as unknown as { write: (...a: unknown[]) => boolean }).write = (...a: unknown[]) => { saida += tamanho(a[0], a[1]); return write(...a); };
  (res as unknown as { end: (...a: unknown[]) => Response }).end = (...a: unknown[]) => { saida += tamanho(a[0], a[1]); return end(...a); };
  res.on("finish", () => {
    try {
      const ms = Number(process.hrtime.bigint() - inicio) / 1e6;
      const m = minutoAtual();
      m.pedidos++;
      if (res.statusCode >= 500) m.erros5xx++;
      m.bytesSaida += saida;
      m.bytesEntrada += Number(req.headers["content-length"]) || 0;
      // A latência de até 400 pedidos por minuto: o p95 de uma amostra desse
      // tamanho é o mesmo, e a memória não cresce num pico.
      if (m.latencias.length < 400) m.latencias.push(ms);
      else m.latencias[Math.floor(Math.random() * 400)] = ms;
    } catch { /* medir nunca derruba a resposta */ }
  });
  next();
}

// ── A amostra de CPU e memória ──────────────────────────────────────────────
let ultimaCpu = process.cpuUsage();
let ultimaHora = Date.now();
let cpuAgora = 0;
const atraso = monitorEventLoopDelay({ resolution: 20 });
let relogio: NodeJS.Timeout | null = null;
const LIMITES = { memoria: limiteDeMemoria(), ...nucleosDisponiveis() };

function amostrar(): void {
  const agora = Date.now();
  const uso = process.cpuUsage(ultimaCpu);
  cpuAgora = percentualDeCpu(uso.user + uso.system, agora - ultimaHora, LIMITES.nucleos);
  ultimaCpu = process.cpuUsage();
  ultimaHora = agora;
  const m = minutoAtual(agora);
  m.cpuSoma += cpuAgora; m.cpuN++;
  m.rssMax = Math.max(m.rssMax, process.memoryUsage().rss);
}

export function iniciarAmostraDaMaquina(): void {
  if (relogio) return;
  atraso.enable();
  relogio = setInterval(amostrar, 5_000);
  relogio.unref?.();
}

// ── O retrato ───────────────────────────────────────────────────────────────
export type Serie = { t: number; v: number }[];

export function retratoDaMaquina(agora = Date.now()) {
  const mem = process.memoryUsage();
  const limiteMem = LIMITES.memoria ?? os.totalmem();
  const ultimaHoraMin = minutos.filter((m) => m.t >= agora - 60 * MIN);
  // A série dos últimos 60 minutos, minuto a minuto (minuto sem amostra = 0).
  const serie = (f: (m: Minuto) => number): Serie => {
    const base = Math.floor(agora / MIN) * MIN;
    const porT = new Map(minutos.map((m) => [m.t, m]));
    return Array.from({ length: 60 }, (_, i) => {
      const t = base - (59 - i) * MIN;
      const m = porT.get(t);
      return { t, v: m ? f(m) : 0 };
    });
  };
  // E das 24 horas, hora a hora.
  const porHora = (f: (ms: Minuto[]) => number): Serie => {
    const base = Math.floor(agora / (60 * MIN)) * 60 * MIN;
    return Array.from({ length: 24 }, (_, i) => {
      const t = base - (23 - i) * 60 * MIN;
      return { t, v: f(minutos.filter((m) => m.t >= t && m.t < t + 60 * MIN)) };
    });
  };
  const soma = (ms: Minuto[], f: (m: Minuto) => number) => ms.reduce((s, m) => s + f(m), 0);
  const lat1h = ultimaHoraMin.flatMap((m) => m.latencias);
  const ultimoMinutoCompleto = minutos.find((m) => m.t === Math.floor(agora / MIN) * MIN - MIN);
  return {
    cpu: {
      agora: cpuAgora,
      mediaHora: ultimaHoraMin.length ? Math.round((soma(ultimaHoraMin, (m) => m.cpuSoma) / Math.max(1, soma(ultimaHoraMin, (m) => m.cpuN))) * 10) / 10 : cpuAgora,
      nucleos: LIMITES.nucleos, doContainer: LIMITES.doContainer,
      serie: serie((m) => (m.cpuN ? Math.round((m.cpuSoma / m.cpuN) * 10) / 10 : 0)),
    },
    memoria: {
      rss: mem.rss, heapUsado: mem.heapUsed, heapTotal: mem.heapTotal, externa: mem.external,
      limite: limiteMem, doContainer: LIMITES.memoria !== null,
      pct: Math.min(100, Math.round((mem.rss / limiteMem) * 1000) / 10),
      serie: serie((m) => m.rssMax),
    },
    eventLoop: { p99ms: Math.round((atraso.percentile(99) / 1e6) * 10) / 10, mediaMs: Math.round((atraso.mean / 1e6) * 10) / 10 },
    trafego: {
      pedidosPorMinuto: ultimoMinutoCompleto?.pedidos ?? 0,
      pedidos24h: soma(minutos, (m) => m.pedidos),
      erros5xx24h: soma(minutos, (m) => m.erros5xx),
      bytesSaida24h: soma(minutos, (m) => m.bytesSaida),
      bytesEntrada24h: soma(minutos, (m) => m.bytesEntrada),
      bytesSaidaHora: soma(ultimaHoraMin, (m) => m.bytesSaida),
      p95ms: lat1h.length ? Math.round(percentil(lat1h, 95)!) : null,
      p50ms: lat1h.length ? Math.round(percentil(lat1h, 50)!) : null,
      seriePedidos: serie((m) => m.pedidos),
      serieBytesHora: porHora((ms) => soma(ms, (m) => m.bytesSaida)),
      serieErrosHora: porHora((ms) => soma(ms, (m) => m.erros5xx)),
    },
    processo: {
      node: process.version, plataforma: `${os.type()} ${os.arch()}`, pid: process.pid,
      noArSegundos: Math.round(process.uptime()), cargaMaquina: os.loadavg().map((x) => Math.round(x * 100) / 100),
    },
  };
}

// ── O banco ─────────────────────────────────────────────────────────────────
export async function retratoDoBanco(limiteMb: number) {
  const ping = await pingDoBanco(4_000);
  const base = {
    ok: ping.ok, ms: ping.ms, codigo: ping.ok ? null : ping.codigo, dica: ping.ok ? null : (ping.dica ?? null),
    tamanho: null as number | null, limite: limiteMb * 1_048_576, pct: null as number | null,
    conexoes: null as number | null, maxConexoes: null as number | null,
    pool: { total: pool.totalCount, ociosas: pool.idleCount, esperando: pool.waitingCount },
    tabelas: [] as { nome: string; bytes: number; linhas: number }[],
  };
  if (!ping.ok || !isDatabaseConfigured) return base;
  try {
    const { rows } = await pool.query(`select pg_database_size(current_database())::bigint as b`);
    base.tamanho = Number(rows[0]?.b ?? 0) || null;
    if (base.tamanho) base.pct = Math.min(100, Math.round((base.tamanho / base.limite) * 1000) / 10);
  } catch { /* sem permissão para medir: segue sem */ }
  try {
    const { rows } = await pool.query(`
      select c.relname as nome, pg_total_relation_size(c.oid)::bigint as bytes, greatest(c.reltuples, 0)::bigint as linhas
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
      order by pg_total_relation_size(c.oid) desc limit 8`);
    base.tabelas = rows.map((r) => ({ nome: String(r.nome), bytes: Number(r.bytes), linhas: Number(r.linhas) }));
  } catch { /* idem */ }
  try {
    const { rows } = await pool.query(`select (select count(*) from pg_stat_activity where datname = current_database())::int as usadas, current_setting('max_connections')::int as maximo`);
    base.conexoes = Number(rows[0]?.usadas ?? 0);
    base.maxConexoes = Number(rows[0]?.maximo ?? 0) || null;
  } catch { /* idem */ }
  return base;
}

/** Só para os testes. */
export function zerarTrafego(): void {
  minutos.length = 0;
}
