// ─────────────────────────────────────────────────────────────────────────────
// Verificação em duas etapas: o banco (as regras estão em lib/dois-fatores.ts)
//
// O desafio do login, a ativação em Meu Perfil, desligar e trocar os códigos
// de recuperação. Código errado conta: cinco num mesmo login e é preciso
// começar de novo (com a senha); dez seguidos e a conta espera 15 minutos —
// quem tem a senha roubada não fica tentando um milhão de códigos.
// ─────────────────────────────────────────────────────────────────────────────
import { and, eq, gt, isNotNull } from "drizzle-orm";
import { db, doisFatoresTable, type DoisFatores } from "@workspace/db";
import {
  conferirCodigo, usarRecuperacao, novoSegredo, novosCodigosDeRecuperacao, hashDaRecuperacao, novoDesafio, hashDoDesafio,
  desafioComFormatoValido, DESAFIO_MINUTOS, TENTATIVAS_POR_DESAFIO, FALHAS_ATE_BLOQUEAR, BLOQUEIO_MINUTOS,
} from "./dois-fatores";

const MIN = 60_000;

export type EstadoDoisFatores = { ativa: boolean; ativaEm: Date | null; codigosRestantes: number };

const lerRecuperacao = (l: Pick<DoisFatores, "recuperacao">): string[] => {
  try { const v = JSON.parse(l.recuperacao); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; }
};

async function linha(userId: number): Promise<DoisFatores | undefined> {
  return (await db.select().from(doisFatoresTable).where(eq(doisFatoresTable.userId, userId)).limit(1))[0];
}

export async function estadoDoisFatores(userId: number): Promise<EstadoDoisFatores> {
  const l = await linha(userId);
  return { ativa: !!l?.segredo, ativaEm: l?.ativoEm ?? null, codigosRestantes: l?.segredo ? lerRecuperacao(l).length : 0 };
}

// Lido a cada requisição do Master Admin (a porta em routes/index.ts). Só o
// "ativa" fica guardado (5 min): ninguém desliga a dele, e um "não ativa"
// guardado faria a porta recusar por minutos quem acabou de ativar numa outra
// instância do servidor.
const ativas = new Map<number, number>();
export async function doisFatoresAtiva(userId: number): Promise<boolean> {
  if ((ativas.get(userId) ?? 0) > Date.now()) return true;
  const ativa = !!(await linha(userId))?.segredo;
  if (ativa) ativas.set(userId, Date.now() + 5 * MIN);
  return ativa;
}
export function esquecerDoisFatores(userId: number): void {
  ativas.delete(userId);
}

// ── O login ──────────────────────────────────────────────────────────────────
/** Senha certa e verificação ativa: devolve o desafio (5 min) para o código. Sem verificação: null. */
export async function criarDesafio(userId: number, agora = Date.now()): Promise<string | null> {
  const desafio = novoDesafio();
  const r = await db.update(doisFatoresTable)
    .set({ desafioHash: hashDoDesafio(desafio), desafioExpira: new Date(agora + DESAFIO_MINUTOS * MIN), desafioTentativas: 0, atualizadoEm: new Date(agora) })
    .where(and(eq(doisFatoresTable.userId, userId), isNotNull(doisFatoresTable.segredo)))
    .returning({ userId: doisFatoresTable.userId });
  return r.length ? desafio : null;
}

export type ResultadoDoCodigo =
  | { ok: true; userId: number; via: "app" | "recuperacao"; restantes: number }
  | { ok: false; status: number; erro: string; recomecar: boolean };

const RECOMECE = "O pedido do código expirou. Entre de novo com e-mail e senha.";

/** Confere o código do app (ou um de recuperação) contra o desafio do login. */
export async function conferirDesafio(desafio: unknown, codigo: unknown, agora = Date.now()): Promise<ResultadoDoCodigo> {
  if (!desafioComFormatoValido(desafio)) return { ok: false, status: 401, erro: RECOMECE, recomecar: true };
  return db.transaction(async (tx) => {
    const [l] = await tx.select().from(doisFatoresTable).where(eq(doisFatoresTable.desafioHash, hashDoDesafio(desafio))).for("update");
    if (!l?.segredo || !l.desafioExpira || l.desafioExpira.getTime() < agora) {
      return { ok: false as const, status: 401, erro: RECOMECE, recomecar: true };
    }
    const r = verificar(l, codigo, agora);
    if (r.via === null) {
      const tentativas = l.desafioTentativas + 1;
      const f = falha(l, agora);
      const acabou = tentativas >= TENTATIVAS_POR_DESAFIO || f.bloqueou || f.bloqueada;
      await tx.update(doisFatoresTable).set({
        desafioTentativas: tentativas, falhas: f.falhas, bloqueadoAte: f.bloqueadoAte, atualizadoEm: new Date(agora),
        ...(acabou ? { desafioHash: null, desafioExpira: null } : {}),
      }).where(eq(doisFatoresTable.userId, l.userId));
      return { ok: false as const, status: f.bloqueada || f.bloqueou ? 429 : 401, recomecar: acabou, erro: f.erro ?? (acabou
        ? "Código errado de novo. Por segurança, entre outra vez com e-mail e senha."
        : `Código incorreto. Confira no app e tente de novo (${TENTATIVAS_POR_DESAFIO - tentativas === 1 ? "última tentativa" : `restam ${TENTATIVAS_POR_DESAFIO - tentativas} tentativas`}).`) };
    }
    await tx.update(doisFatoresTable).set({
      desafioHash: null, desafioExpira: null, desafioTentativas: 0, falhas: 0, bloqueadoAte: null,
      ultimoPasso: r.passo ?? l.ultimoPasso, recuperacao: JSON.stringify(r.restantes), atualizadoEm: new Date(agora),
    }).where(eq(doisFatoresTable.userId, l.userId));
    return { ok: true as const, userId: l.userId, via: r.via, restantes: r.restantes.length };
  });
}

/** O código vale? Na conta bloqueada, nenhum vale até o bloqueio passar. */
function verificar(l: DoisFatores, codigo: unknown, agora: number): { via: "app" | "recuperacao" | null; passo: number | null; restantes: string[] } {
  let restantes = lerRecuperacao(l);
  if (l.bloqueadoAte && l.bloqueadoAte.getTime() > agora) return { via: null, passo: null, restantes };
  const passo = l.segredo ? conferirCodigo(l.segredo, codigo, agora, l.ultimoPasso) : null;
  if (passo !== null) return { via: "app", passo, restantes };
  const sobra = usarRecuperacao(restantes, codigo);
  if (sobra) { restantes = sobra; return { via: "recuperacao", passo: null, restantes }; }
  return { via: null, passo: null, restantes };
}

/** Conta a falha; na décima seguida, bloqueia por 15 minutos (e zera a conta para depois). */
function falha(l: DoisFatores, agora: number): { falhas: number; bloqueadoAte: Date | null; bloqueou: boolean; bloqueada: boolean; erro?: string } {
  if (l.bloqueadoAte && l.bloqueadoAte.getTime() > agora) {
    const min = Math.max(1, Math.ceil((l.bloqueadoAte.getTime() - agora) / MIN));
    return { falhas: l.falhas, bloqueadoAte: l.bloqueadoAte, bloqueou: false, bloqueada: true, erro: `Muitos códigos errados. Por segurança, espere ${min} ${min === 1 ? "minuto" : "minutos"} e entre de novo.` };
  }
  const falhas = l.falhas + 1;
  if (falhas >= FALHAS_ATE_BLOQUEAR) {
    return { falhas: 0, bloqueadoAte: new Date(agora + BLOQUEIO_MINUTOS * MIN), bloqueou: true, bloqueada: false, erro: `Muitos códigos errados. Por segurança, espere ${BLOQUEIO_MINUTOS} minutos e entre de novo.` };
  }
  return { falhas, bloqueadoAte: null, bloqueou: false, bloqueada: false };
}

// ── Perdi o celular (melhorias-94) ────────────────────────────────
// Sem o app e sem os códigos de recuperação: um link no e-mail da conta desliga a
// verificação (o envio em lib/perdi-o-celular.ts). Só o hash do link fica aqui.

/** Quem está no meio do login (a senha certa, o desafio ainda vivo): o userId, sem gastar tentativa. */
export async function donoDoDesafio(desafio: unknown, agora = Date.now()): Promise<number | null> {
  if (!desafioComFormatoValido(desafio)) return null;
  const [l] = await db.select({ userId: doisFatoresTable.userId, segredo: doisFatoresTable.segredo, expira: doisFatoresTable.desafioExpira })
    .from(doisFatoresTable).where(eq(doisFatoresTable.desafioHash, hashDoDesafio(desafio))).limit(1);
  return l?.segredo && l.expira && l.expira.getTime() >= agora ? l.userId : null;
}

/** Guarda o hash do link (um pedido novo troca o anterior). Sem a verificação ativa: false. */
export async function guardarLinkDeDesligar(userId: number, hash: string, expira: Date): Promise<boolean> {
  const r = await db.update(doisFatoresTable).set({ linkHash: hash, linkExpira: expira, atualizadoEm: new Date() })
    .where(and(eq(doisFatoresTable.userId, userId), isNotNull(doisFatoresTable.segredo)))
    .returning({ userId: doisFatoresTable.userId });
  return r.length === 1;
}

/** O link aberto e confirmado: apaga a verificação da conta dona dele. Um DELETE só: o segundo clique não acha nada. */
export async function desligarPeloLink(hash: string, agora = Date.now()): Promise<number | null> {
  const r = await db.delete(doisFatoresTable)
    .where(and(eq(doisFatoresTable.linkHash, hash), gt(doisFatoresTable.linkExpira, new Date(agora))))
    .returning({ userId: doisFatoresTable.userId });
  if (r.length !== 1) return null;
  esquecerDoisFatores(r[0]!.userId);
  return r[0]!.userId;
}

// ── Meu Perfil ───────────────────────────────────────────────────────────────
/** Gera o segredo do QR (ainda pendente: só vale depois do primeiro código certo). */
export async function iniciarCadastro(userId: number): Promise<string> {
  const segredo = novoSegredo();
  await db.insert(doisFatoresTable).values({ userId, pendente: segredo })
    .onConflictDoUpdate({ target: doisFatoresTable.userId, set: { pendente: segredo, atualizadoEm: new Date() } });
  return segredo;
}

/** O primeiro código certo ativa a verificação e devolve os códigos de recuperação (uma vez só). */
export async function confirmarCadastro(userId: number, codigo: unknown, agora = Date.now()): Promise<{ ok: true; codigos: string[] } | { ok: false; erro: string }> {
  const l = await linha(userId);
  if (!l?.pendente) return { ok: false, erro: "Comece de novo: este QR já foi usado ou expirou." };
  const passo = conferirCodigo(l.pendente, codigo, agora, null);
  if (passo === null) return { ok: false, erro: "Código incorreto. Confira se o app mostra a conta JOE e digite os 6 dígitos que estão na tela agora." };
  const codigos = novosCodigosDeRecuperacao();
  await db.update(doisFatoresTable).set({
    segredo: l.pendente, pendente: null, ativoEm: new Date(agora), ultimoPasso: passo,
    recuperacao: JSON.stringify(codigos.map(hashDaRecuperacao)),
    falhas: 0, bloqueadoAte: null, desafioHash: null, desafioExpira: null, desafioTentativas: 0, atualizadoEm: new Date(agora),
  }).where(eq(doisFatoresTable.userId, userId));
  esquecerDoisFatores(userId);
  return { ok: true, codigos };
}

/** Confere um código da pessoa logada (desligar, trocar códigos), com a mesma conta de falhas. */
async function codigoDaPessoa(userId: number, codigo: unknown, agora: number): Promise<{ ok: true; l: DoisFatores; restantes: string[] } | { ok: false; status: number; erro: string }> {
  const l = await linha(userId);
  if (!l?.segredo) return { ok: false, status: 409, erro: "A verificação em duas etapas não está ativa." };
  const r = verificar(l, codigo, agora);
  if (r.via === null) {
    const f = falha(l, agora);
    await db.update(doisFatoresTable).set({ falhas: f.falhas, bloqueadoAte: f.bloqueadoAte, atualizadoEm: new Date(agora) }).where(eq(doisFatoresTable.userId, userId));
    return { ok: false, status: f.bloqueada || f.bloqueou ? 429 : 400, erro: f.erro ?? "Código incorreto. Use o código do app (ou um de recuperação)." };
  }
  await db.update(doisFatoresTable).set({ falhas: 0, ultimoPasso: r.passo ?? l.ultimoPasso, recuperacao: JSON.stringify(r.restantes), atualizadoEm: new Date(agora) })
    .where(eq(doisFatoresTable.userId, userId));
  return { ok: true, l, restantes: r.restantes };
}

/**
 * A reautenticação do Command Center (lib/elevacao.ts): só o código do APP.
 * O de recuperação é a saída de emergência de quem perdeu o celular — gastá-lo
 * numa confirmação de rotina seria jogar fora a saída. Mesma conta de falhas
 * do login (dez erros seguidos e a conta espera 15 minutos), e o mesmo código
 * não vale duas vezes.
 */
export async function conferirCodigoDoApp(userId: number, codigo: unknown, agora = Date.now()): Promise<{ ok: true } | { ok: false; status: number; erro: string; bloqueada: boolean }> {
  return db.transaction(async (tx) => {
    const [l] = await tx.select().from(doisFatoresTable).where(eq(doisFatoresTable.userId, userId)).for("update");
    if (!l?.segredo) return { ok: false as const, status: 409, erro: "A verificação em duas etapas não está ativa.", bloqueada: false };
    const bloqueada = !!l.bloqueadoAte && l.bloqueadoAte.getTime() > agora;
    const passo = bloqueada ? null : conferirCodigo(l.segredo, codigo, agora, l.ultimoPasso);
    if (passo === null) {
      const f = falha(l, agora);
      await tx.update(doisFatoresTable).set({ falhas: f.falhas, bloqueadoAte: f.bloqueadoAte, atualizadoEm: new Date(agora) }).where(eq(doisFatoresTable.userId, userId));
      return { ok: false as const, status: f.bloqueada || f.bloqueou ? 429 : 400, erro: f.erro ?? "Código incorreto.", bloqueada: f.bloqueada || f.bloqueou };
    }
    await tx.update(doisFatoresTable).set({ falhas: 0, bloqueadoAte: null, ultimoPasso: passo, atualizadoEm: new Date(agora) }).where(eq(doisFatoresTable.userId, userId));
    return { ok: true as const };
  });
}

export async function desligarDoisFatores(userId: number, codigo: unknown, agora = Date.now()): Promise<{ ok: true } | { ok: false; status: number; erro: string }> {
  const r = await codigoDaPessoa(userId, codigo, agora);
  if (!r.ok) return r;
  await db.delete(doisFatoresTable).where(eq(doisFatoresTable.userId, userId));
  esquecerDoisFatores(userId);
  return { ok: true };
}

export async function trocarCodigosDeRecuperacao(userId: number, codigo: unknown, agora = Date.now()): Promise<{ ok: true; codigos: string[] } | { ok: false; status: number; erro: string }> {
  const r = await codigoDaPessoa(userId, codigo, agora);
  if (!r.ok) return r;
  const codigos = novosCodigosDeRecuperacao();
  await db.update(doisFatoresTable).set({ recuperacao: JSON.stringify(codigos.map(hashDaRecuperacao)), atualizadoEm: new Date(agora) })
    .where(eq(doisFatoresTable.userId, userId));
  return { ok: true, codigos };
}
