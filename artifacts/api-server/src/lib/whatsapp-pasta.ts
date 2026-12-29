// ─────────────────────────────────────────────────────────────────────────────
// Onde mora a sessão do WhatsApp — as regras, puras
//
// A sessão (as credenciais do pareamento, as conversas da Caixa de Entrada e a
// mídia baixada) morava em .wpp-session, DENTRO da pasta da aplicação. O
// deploy da Hostinger troca essa pasta inteira: a cada publicação o WhatsApp
// caía, as conversas sumiam e alguém tinha de ler o QR de novo — sem aviso de
// que tinha sido o deploy.
//
// Agora o padrão é FORA da pasta do app: ~/.joe-dados/whatsapp/<banco>/empresa-<id>.
//
//   · <banco> separa os bancos: o mesmo computador rodando o JOE contra o
//     banco de produção e contra um banco de testes NÃO pode usar o mesmo
//     WhatsApp — a empresa 1 de um não é a empresa 1 do outro. É uma impressão
//     digital do endereço SEM a senha: trocar a senha do banco (rotação) não
//     perde a sessão; trocar o endereço do pooler pelo direto, no Supabase,
//     também não (os dois apontam para o mesmo projeto).
//   · WPP_SESSION_DIR, se definida, continua mandando, do jeito de sempre.
//   · Se a pasta pessoal não der (não existe, sem permissão, ou fica dentro da
//     pasta do app), tenta a pasta de cima da do app; por fim, o lugar antigo.
//
// O disco (criar a pasta, mover a sessão antiga) fica em whatsapp-pasta-disco.ts.
// ─────────────────────────────────────────────────────────────────────────────
import { createHash } from "node:crypto";
import path from "node:path";

/** A empresa da pasta sem sufixo no esquema antigo (.wpp-session). */
export const PRIMEIRO_DONO = 1;
export const PASTA_LEGADA = ".wpp-session";

export type LocalDasSessoes =
  /** WPP_SESSION_DIR: a empresa 1 em `base`, as outras em `base-<id>` (como sempre foi). */
  | { tipo: "explicita"; base: string }
  /** O padrão novo, fora da pasta do app: `raiz/empresa-<id>`. */
  | { tipo: "padrao"; raiz: string }
  /** O lugar antigo, dentro da pasta do app — só quando nada mais der. */
  | { tipo: "legado"; base: string };

/**
 * A impressão digital do banco: 12 caracteres, sem a senha. Para o Supabase,
 * o projeto (o mesmo pelo pooler ou pela conexão direta); para os outros,
 * usuário@host:porta/banco.
 */
export function identidadeDoBanco(url: string | undefined | null): { chave: string; rotulo: string } {
  const bruto = (url ?? "").trim();
  if (!bruto) return { chave: "sem-banco", rotulo: "sem banco configurado" };
  let u: URL;
  try { u = new URL(bruto); } catch { return { chave: hash(bruto.replace(/:[^:@/]*@/, "@")), rotulo: "banco" }; }
  const banco = decodeURIComponent(u.pathname.replace(/^\/+/, "")) || "postgres";
  const host = u.hostname.toLowerCase();
  const usuario = decodeURIComponent(u.username);
  const projeto = host.match(/^db\.([a-z0-9]+)\.supabase\.co$/)?.[1] ?? usuario.match(/^postgres\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  const chave = projeto ? `supabase:${projeto}/${banco}` : `${usuario}@${host}:${u.port || "5432"}/${banco}`;
  return { chave: hash(chave), rotulo: projeto ? `${banco} no Supabase (pooler ou direto)` : `${banco} em ${host}` };
}
function hash(s: string): string {
  return createHash("sha256").update(s).digest("hex").slice(0, 12);
}

/** `filho` está dentro de `pai` (ou é ele)? */
export function dentro(filho: string, pai: string): boolean {
  const r = path.relative(path.resolve(pai), path.resolve(filho));
  return r === "" || (!r.startsWith("..") && !path.isAbsolute(r));
}

/**
 * Os lugares possíveis, na ordem de preferência. O primeiro que der para criar
 * no disco é o escolhido (whatsapp-pasta-disco.ts).
 */
export function candidatosDeLocal(o: { env?: string | null; cwd: string; home?: string | null; banco: string }): LocalDasSessoes[] {
  const env = o.env?.trim();
  if (env) return [{ tipo: "explicita", base: path.resolve(o.cwd, env) }];
  const out: LocalDasSessoes[] = [];
  for (const base of [o.home, path.dirname(path.resolve(o.cwd))]) {
    if (!base) continue;
    const raiz = path.join(base, ".joe-dados", "whatsapp", o.banco);
    // Dentro da pasta do app é justamente o que o deploy apaga.
    if (dentro(raiz, o.cwd)) continue;
    if (!out.some((x) => x.tipo === "padrao" && x.raiz === raiz)) out.push({ tipo: "padrao", raiz });
  }
  out.push({ tipo: "legado", base: path.join(path.resolve(o.cwd), PASTA_LEGADA) });
  return out;
}

/** A pasta de uma empresa. */
export function pastaDaEmpresa(local: LocalDasSessoes, dono: number): string {
  if (local.tipo === "padrao") return path.join(local.raiz, `empresa-${dono}`);
  return dono === PRIMEIRO_DONO ? local.base : `${local.base}-${dono}`;
}

/** A pasta a listar para descobrir quais empresas têm sessão. */
export function pastaParaListar(local: LocalDasSessoes): string {
  return local.tipo === "padrao" ? local.raiz : path.dirname(local.base);
}

/** Dos nomes listados em pastaParaListar(), as empresas que têm pasta de sessão. */
export function donosNaPasta(local: LocalDasSessoes, nomes: readonly string[]): number[] {
  const donos = new Set<number>();
  for (const nome of nomes) {
    if (local.tipo === "padrao") {
      const m = nome.match(/^empresa-(\d+)$/);
      if (m) donos.add(Number(m[1]));
      continue;
    }
    const base = path.basename(local.base);
    if (nome === base) donos.add(PRIMEIRO_DONO);
    else if (nome.startsWith(base + "-")) {
      const n = Number(nome.slice(base.length + 1));
      if (Number.isSafeInteger(n) && n > 0) donos.add(n);
    }
  }
  return [...donos].filter((n) => Number.isSafeInteger(n) && n > 0).sort((a, b) => a - b);
}

/** As pastas do esquema antigo (dentro da pasta do app) e de qual empresa é cada uma. */
export function legadasParaMigrar(nomes: readonly string[]): { nome: string; dono: number }[] {
  const out: { nome: string; dono: number }[] = [];
  for (const nome of nomes) {
    if (nome === PASTA_LEGADA) out.push({ nome, dono: PRIMEIRO_DONO });
    else if (nome.startsWith(PASTA_LEGADA + "-")) {
      const n = Number(nome.slice(PASTA_LEGADA.length + 1));
      if (Number.isSafeInteger(n) && n > 0) out.push({ nome, dono: n });
    }
  }
  return out.sort((a, b) => a.dono - b.dono);
}

// ── Quando a conexão cai ─────────────────────────────────────────────────
// 401 (loggedOut): o celular desconectou o aparelho — a sessão não vale mais.
// 440 (connectionReplaced): a MESMA sessão foi aberta em outro processo. Com a
// sessão fora da pasta do app, é o que acontece no deploy: por alguns segundos
// a versão nova e a velha rodam juntas, com a mesma pasta. Reconectar na hora
// faria as duas se derrubarem em revezamento; esperando, a velha é desligada
// pela Hostinger antes de tentar de novo, e a nova fica.
// 515 (restartRequired): o WhatsApp pede para reconectar — é o fim normal do
// pareamento pelo QR. Reconecta na hora, sempre.
// O resto (rede, servidor do WhatsApp fora): a primeira queda reconecta na
// hora; quedas seguidas, sem a conexão abrir no meio, esperam cada vez mais
// (2 s, 5 s, 15 s, 30 s e, daí em diante, 1 min). Sem isso, com a rede fora,
// o JOE tentava sem parar, centenas de vezes por minuto.
export const ESPERA_SUBSTITUIDA_MS = 90_000;
export const ESPERAS_AO_CAIR_MS = [0, 2_000, 5_000, 15_000, 30_000, 60_000] as const;
export type DecisaoAoCair = { acao: "limpar" } | { acao: "reconectar"; esperaMs: number } | { acao: "parar" };
/**
 * Issue #6: quedas seguidas sem nunca abrir até parar de tentar. Antes o JOE
 * tentava para sempre, a cada 30 s a 60 s (o log de produção mostrava centenas
 * por dia), e a tela não dizia nada. Depois disto, a tela avisa e espera alguém.
 */
export const QUEDAS_ATE_PARAR = 10;
/** `quedasSeguidas`: quantas vezes a conexão já caiu desde a última vez que abriu (sem contar esta). */
export function decisaoAoCair(statusCode: number | undefined, quedasSeguidas = 0): DecisaoAoCair {
  if (statusCode === 401) return { acao: "limpar" };
  if (statusCode === 440) return { acao: "reconectar", esperaMs: ESPERA_SUBSTITUIDA_MS };
  if (statusCode === 515) return { acao: "reconectar", esperaMs: 0 };
  const n = Number.isInteger(quedasSeguidas) && quedasSeguidas > 0 ? quedasSeguidas : 0;
  if (n + 1 >= QUEDAS_ATE_PARAR) return { acao: "parar" };
  return { acao: "reconectar", esperaMs: ESPERAS_AO_CAIR_MS[Math.min(n, ESPERAS_AO_CAIR_MS.length - 1)]! };
}

/**
 * melhorias-95: a sessão foi pareada? O pareamento pelo QR grava `me` (o número e o aparelho) e deixa `registered`
 * falso — o Baileys só marca `registered` no pareamento por código. Conferir `registered` fazia o JOE nunca retomar
 * uma sessão do QR depois de um deploy ou de um reinício: o WhatsApp ficava "Não configurado" até alguém clicar, e o
 * funil e os disparos paravam em silêncio.
 */
export function credsPareadas(creds: unknown): boolean {
  const me = (creds as { me?: { id?: unknown } } | null | undefined)?.me;
  return !!me && typeof me.id === "string" && me.id.length > 0;
}

/** Por quanto tempo um "Gerar QR" clicado ainda vale como "alguém está olhando a tela". */
export const PEDIDO_NA_TELA_MS = 3 * 60_000;

/**
 * O WhatsApp recusou a sessão guardada (deslogada no celular ou por tempo) logo depois de alguém pedir para conectar:
 * a sessão velha sai e um QR novo aparece sozinho, sem precisar clicar de novo. Na retomada do arranque (ninguém
 * olhando), não: a tela avisa quando a pessoa abrir.
 */
export function qrNovoAposDeslogar(pedidoNaTelaEm: number, agora: number): boolean {
  return pedidoNaTelaEm > 0 && agora - pedidoNaTelaEm >= 0 && agora - pedidoNaTelaEm < PEDIDO_NA_TELA_MS;
}

/** O que a tela mostra quando o JOE parou de tentar (issue #6). O código da queda vai junto, para o suporte. */
export function avisoQrRecusado(statusCode: number | undefined): string {
  return `A conexão por QR foi recusada pelo WhatsApp ${QUEDAS_ATE_PARAR} vezes seguidas${statusCode ? ` (código ${statusCode})` : ""}. Clique em "Tentar de novo" para gerar um QR novo, ou use a API oficial da Meta, que é o caminho recomendado.`;
}

export const AVISO_DESLOGADO =
  "O WhatsApp desconectou este aparelho (pelo celular ou por muito tempo sem uso). Clique em \"Tentar de novo\" e escaneie o QR novo.";
