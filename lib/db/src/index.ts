import { AsyncLocalStorage } from "node:async_hooks";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

// Prefer DATABASE_URL, but fall back to SUPABASE_URL when it actually holds a
// Postgres connection string. Hostinger's Supabase integration injects
// SUPABASE_URL/SUPABASE_API_KEY automatically, and non-technical users often
// paste the pooler URI into SUPABASE_URL by mistake. We only accept it when it
// looks like a real pg connection string (postgres:// or postgresql://), so we
// never grab the Supabase REST URL (https://<ref>.supabase.co).
function resolveConnectionString(): string | undefined {
  const direct = process.env.DATABASE_URL?.trim();
  const supa = process.env.SUPABASE_URL?.trim();
  const supaEhPostgres = Boolean(supa && /^postgres(ql)?:\/\//i.test(supa));

  // Aviso de configuração ambígua. Hoje isso é silencioso e custa meia hora de
  // investigação quando algo não bate: duas variáveis guardando a MESMA
  // connection string significa duas senhas pra rotacionar, e é fácil trocar
  // uma e esquecer a outra — o app segue conectando pela que ficou velha e
  // ninguém percebe que a rotação não valeu de nada.
  // O aviso nunca imprime o valor: connection string carrega senha dentro.
  if (supaEhPostgres) {
    console.warn(
      direct
        ? "[db] SUPABASE_URL contém uma connection string do Postgres, assim como DATABASE_URL. " +
          "Usando DATABASE_URL. SUPABASE_URL deveria guardar a URL REST (https://<ref>.supabase.co) — " +
          "manter a senha em duas variáveis dobra o que precisa ser rotacionado."
        : "[db] Conectando pelo SUPABASE_URL porque DATABASE_URL não está definida. " +
          "Funciona, mas o lugar dessa connection string é DATABASE_URL.",
    );
  }

  if (direct) return direct;
  if (supaEhPostgres) return supa;
  return undefined;
}

const connectionString = resolveConnectionString();

// Intentionally do NOT throw at import time when the connection string is
// missing. The HTTP server must always boot so platform deploy/health checks
// pass; database queries will fail with a clear runtime error if it is unset.
export const isDatabaseConfigured = Boolean(connectionString);

// Quantas conexões este processo pode ter abertas ao mesmo tempo.
//
// Em produção o banco é o Supabase pelo "Session pooler" (porta 5432), e lá cada
// conexão aberta ocupa uma vaga do pool DELE — 15 no plano atual — somando TODOS
// os processos do JOE (a Hostinger roda dois, e por alguns segundos quatro
// durante uma publicação), mais qualquer servidor local apontado para o mesmo
// banco. Com 15 por processo, uma tela abrindo dois processos ao mesmo tempo
// passava das vagas e as conexões excedentes eram recusadas: erro 500 na tela
// (melhorias-9). 5 por processo deixa folga; acima disso o pedido espera uma
// conexão do próprio processo, que volta em um vaivém. PG_POOL_MAX ajusta.
function tamanhoDoPool(): number {
  const n = Number(process.env.PG_POOL_MAX);
  return Number.isInteger(n) && n >= 2 && n <= 100 ? n : 5;
}

function buildPoolConfig(url: string | undefined): pg.PoolConfig {
  if (!url) return {};
  try {
    const parsed = new URL(url);
    const host = parsed.hostname;
    const isLocal =
      host === "localhost" || host === "127.0.0.1" || host === "::1";
    const explicitSslMode = parsed.searchParams.has("sslmode");
    // Fail fast instead of hanging: if the DB host is unreachable, a query
    // would otherwise block until the OS TCP timeout (~2 min), which surfaces
    // to users as a generic gateway "erro de conexão". 10s gives a clear
    // ETIMEDOUT/ECONNREFUSED that we translate into a helpful hint.
    const timeouts = {
      connectionTimeoutMillis: 10_000,
      // Conexão aberta é conexão quente. Com o banco longe do servidor, abrir uma
      // nova custa uns 5 vaivéns (TCP, TLS, login) — mais de meio segundo em
      // produção. O padrão do pg fechava a conexão depois de 10 s parada. Mas
      // conexão parada também segura uma vaga do pooler (ver tamanhoDoPool):
      // 1 minuto, e o aquecimento (index.ts) mantém duas sempre prontas.
      idleTimeoutMillis: 60_000,
      keepAlive: true,
      max: tamanhoDoPool(),
    } satisfies pg.PoolConfig;
    if (isLocal || explicitSslMode) {
      // Respect whatever the connection string says (including sslmode=disable,
      // require, verify-full, no-verify) — pg handles those natively.
      return { connectionString: url, ...timeouts };
    }
    // No sslmode given for a remote host: previously pg would connect in
    // plaintext. Upgrade to TLS without CA verification instead — managed
    // Postgres poolers (Supabase, Neon, etc.) require TLS but often use CAs
    // that Node does not trust by default. For strict verification, set an
    // explicit sslmode in DATABASE_URL.
    return {
      connectionString: url,
      ssl: { rejectUnauthorized: false },
      ...timeouts,
    };
  } catch {
    return { connectionString: url };
  }
}

export const pool = new Pool(buildPoolConfig(connectionString));

// Uma conexão PARADA que cai (o banco reiniciou, a rede piscou) vira um evento
// "error" do pool. Sem ninguém escutando, era uma exceção não tratada: linha de
// erro no log e um alerta de "falha grave" no WhatsApp por algo que não é falha.
// O pool já descarta a conexão e abre outra quando precisar; aqui fica o aviso.
pool.on("error", (err) => {
  console.warn(`[db] uma conexão parada com o banco caiu (${err instanceof Error ? err.message : String(err)}) — o pool abre outra quando precisar`);
});

/**
 * Deixa pelo menos `quantas` conexões abertas e quentes: o primeiro clique
 * depois de uma pausa não espera abrir conexão. Chamado no arranque e de tempos
 * em tempos (index.ts). Erro aqui não importa — é só um aquecimento.
 */
export async function aquecerConexoes(quantas = 2): Promise<void> {
  if (!isDatabaseConfigured) return;
  // `quantas` consultas ao mesmo tempo: o pool abre as que faltam e usa (e
  // assim mantém abertas) as que já existem.
  await Promise.all(Array.from({ length: quantas }, () => pool.query("SELECT 1").catch(() => undefined)));
}

// ── Quanto de cada pedido foi banco ─────────────────────────────────────────
//
// Um pedido da API roda dentro de uma CONTA (lib/velocidade.ts, em app.ts): as
// consultas feitas nele somam ali — quantas foram, quanto tempo levaram e quanto
// se esperou por uma conexão livre (ou por abrir uma nova, que com o banco longe
// custa vários vaivéns). A resposta sai com isso no cabeçalho Server-Timing e o
// Command Center mostra as rotas mais lentas. Fora de um pedido (rotinas,
// eleição do dono), nada é contado e nada muda.
//
// A medição pega a conexão no pool.connect, por onde passam o pool.query e as
// transações do Drizzle, e devolve tudo como estava quando a conexão é solta.
// Qualquer falha ao medir deixa a consulta seguir sem medição.
export type ContaDoBanco = { consultas: number; ms: number; conexaoMs: number };
const contaAtual = new AsyncLocalStorage<ContaDoBanco>();
/** Roda `f` somando na `conta` as consultas feitas dentro dela (um pedido da API). */
export function comContaDoBanco<T>(conta: ContaDoBanco, f: () => T): T { return contaAtual.run(conta, f); }

type Feito = (err: unknown, ...resto: unknown[]) => void;
type ClienteMedido = { query: (...a: unknown[]) => unknown; release: (...a: unknown[]) => unknown };

function medirCliente(cliente: ClienteMedido, conta: ContaDoBanco): void {
  const consultar = cliente.query;
  const devolver = cliente.release;
  cliente.query = function (this: unknown, ...a: unknown[]) {
    conta.consultas++;
    const t0 = performance.now();
    const fim = () => { conta.ms += performance.now() - t0; };
    const ultimo = a[a.length - 1];
    if (typeof ultimo === "function") {
      a[a.length - 1] = function (this: unknown, ...r: unknown[]) { fim(); return (ultimo as (...x: unknown[]) => unknown).apply(this, r); };
      return consultar.apply(this, a);
    }
    const r = consultar.apply(this, a);
    if (r && typeof (r as Promise<unknown>).then === "function") (r as Promise<unknown>).then(fim, fim);
    return r;
  };
  cliente.release = function (this: unknown, ...a: unknown[]) {
    cliente.query = consultar;
    cliente.release = devolver;
    return devolver.apply(this, a);
  };
}

// ── O pooler cheio: esperar a vaga em vez de falhar ─────────────────────────
//
// Com as vagas do Session pooler ocupadas (ver tamanhoDoPool), a conexão nova é
// recusada na hora — "max clients reached in session mode" — e a consulta que
// precisava dela virava erro na tela. A recusa por LOTAÇÃO agora vira espera:
// tenta de novo com pausas curtas (com sorteio, para os processos não voltarem
// todos juntos) até uma vaga abrir, por até 8 s. Qualquer outra falha de
// conexão (senha, rede, banco fora) segue direto, como antes.
const LOTADO = /max clients reached|too many (clients|connections)|remaining connection slots|no more connections allowed|EMAXCONN/i;
export function poolerLotado(err: unknown): boolean {
  let e: unknown = err;
  for (let i = 0; i < 5 && e instanceof Error; i++) {
    if ((e as { code?: unknown }).code === "53300" || LOTADO.test(e.message)) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}
const PACIENCIA_MS = 8_000;

{
  // Sempre pela forma de callback (a que o pool.query usa por dentro).
  const conectar = pool.connect.bind(pool) as (cb: Feito) => unknown;
  const conectarComPaciencia = (cb: Feito, prazo: number, tentativa: number): void => {
    conectar((err: unknown, ...resto: unknown[]) => {
      if (err && poolerLotado(err) && Date.now() < prazo) {
        const espera = Math.min(800, 100 * 1.6 ** tentativa) * (0.6 + Math.random() * 0.8);
        setTimeout(() => conectarComPaciencia(cb, prazo, tentativa + 1), espera);
        return;
      }
      cb(err, ...resto);
    });
  };
  (pool as unknown as { connect: (cb?: Feito) => unknown }).connect = function (cb?: Feito) {
    const conta = contaAtual.getStore();
    const t0 = performance.now();
    const entregar = (feito: Feito): void => conectarComPaciencia((err: unknown, ...resto: unknown[]) => {
      if (!err && conta) {
        try {
          conta.conexaoMs += performance.now() - t0;
          if (resto[0]) medirCliente(resto[0] as ClienteMedido, conta);
        } catch { /* medir nunca atrapalha a consulta */ }
      }
      feito(err, ...resto);
    }, Date.now() + PACIENCIA_MS, 0);
    if (cb) { entregar(cb); return undefined; }
    return new Promise((ok, falha) => { entregar((err: unknown, cliente?: unknown) => { if (err) falha(err); else ok(cliente); }); });
  };
}

export const db = drizzle(pool, { schema });

export * from "./schema";
