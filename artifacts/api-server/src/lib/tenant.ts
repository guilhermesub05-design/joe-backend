import type { Request, Response, NextFunction } from "express";
import { eq } from "drizzle-orm";
import { db, pool, usersTable, companiesTable } from "@workspace/db";
import { lerEmpresaPedida, decidirAcesso, type Recorte } from "./portais";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /**
       * A EMPRESA desta requisição. É o valor que todas as rotas usam como
       * `owner_id` para filtrar. O nome continua `ownerId` porque é assim que
       * as 27 rotas já o chamam — renomear em todas de uma vez seria uma
       * mudança grande sem ganho nenhum, e cada rota trocada errado é um
       * vazamento entre clientes.
       */
      ownerId?: number;
      /** O dono da plataforma está dentro da empresa de um cliente, dando suporte. */
      visitandoPortal?: boolean;
      /** O que esta pessoa enxerga dentro da empresa. */
      recorte?: Recorte;
      /** O cadastro da Equipe correspondente a este login, quando existe. */
      sellerId?: number | null;
    }
  }
}

export function isAdmin(req: Request): boolean {
  return req.user?.role === "admin";
}

/**
 * Esta requisição tem a visão da PLATAFORMA — todas as empresas de uma vez?
 *
 * Só o admin, e só FORA de uma visita. `isAdmin` sozinho responde "quem é a
 * pessoa"; esta função responde "de onde ela está olhando". São perguntas
 * diferentes, e confundir as duas foi o vazamento: o admin entrava no portal
 * da Acme e as telas que perguntavam só `isAdmin` continuavam devolvendo a
 * lista de todas as empresas, todos os usuários e todos os chamados — dentro
 * da Acme, com a faixa laranja no alto dizendo que ele estava na Acme.
 *
 * Dentro de uma visita o admin vê o que um gestor daquela empresa veria, e
 * nada além. O painel da plataforma volta quando ele volta ao próprio portal.
 */
export function veTodasAsEmpresas(req: Request): boolean {
  return isAdmin(req) && req.visitandoPortal !== true;
}

/**
 * Porta das rotas da plataforma (assinantes, matriz de planos, demonstração,
 * funcionalidades em teste, treino do JOE). Devolve false e já respondeu.
 *
 * Quem não é admin leva 404: não precisa saber que a rota existe. O admin
 * VISITANDO um cliente leva 403 com a explicação, porque é ele — só está no
 * lugar errado, e "não encontrado" o faria achar que a tela quebrou.
 */
export function exigePlataforma(req: Request, res: Response): boolean {
  if (veTodasAsEmpresas(req)) return true;
  if (isAdmin(req)) {
    res.status(403).json({
      error: "Você está dentro da empresa de um cliente. Volte ao seu portal para usar o painel da plataforma.",
      visitando: true,
    });
    return false;
  }
  res.status(404).json({ error: "Não encontrado." });
  return false;
}

/** A pessoa enxerga a operação inteira da empresa? (gestor e admin) */
export function veEmpresaInteira(req: Request): boolean {
  return req.recorte?.tipo === "empresa";
}

/**
 * Cache curto do VÍNCULO: qual a empresa deste login e qual o cadastro dele na
 * Equipe.
 *
 * Existe porque isto é lido em toda requisição, e sem ele cada clique na tela
 * viraria duas consultas a mais. Trinta segundos é curto o bastante para uma
 * mudança de equipe valer quase na hora e longo o bastante para tirar peso do
 * banco.
 *
 * O que fica guardado é só QUEM A PESSOA É, nunca o que ela pode. A decisão de
 * acesso é recalculada em toda requisição, a partir do papel que vem do banco
 * (ver getSession). Guardar decisão seria guardar permissão — e aí tirar o
 * acesso de alguém demoraria meio minuto para valer, que é meio minuto a mais
 * do que se quer quando se está tirando o acesso de alguém.
 */
type Vinculo = { empresaId: number | null; sellerId: number | null; em: number };
const VALIDADE_MS = 30_000;
const vinculos = new Map<number, Vinculo>();
// A leitura em curso de cada login: a tela abre disparando uma dúzia de pedidos
// juntos, e todos esperam a MESMA ida ao banco em vez de cada um fazer a sua.
const lendo = new Map<number, Promise<Vinculo>>();
// Sobe a cada "esqueça": uma leitura que começou antes não guarda o que leu.
let geracao = 0;

/** Chamado quando a equipe ou a empresa de alguém muda, para valer na hora. */
export function esquecerVinculo(userId?: number): void {
  geracao++;
  if (userId === undefined) { vinculos.clear(); lendo.clear(); }
  else { vinculos.delete(userId); lendo.delete(userId); }
}

async function vinculoDe(userId: number, email: string | null | undefined): Promise<Vinculo> {
  const agora = Date.now();
  const guardado = vinculos.get(userId);
  if (guardado && agora - guardado.em < VALIDADE_MS) return guardado;
  const emCurso = lendo.get(userId);
  if (emCurso) return emCurso;
  const leitura = lerVinculo(userId, email, agora).finally(() => lendo.delete(userId));
  lendo.set(userId, leitura);
  return leitura;
}

async function lerVinculo(userId: number, email: string | null | undefined, agora: number): Promise<Vinculo> {
  const g = geracao;
  let empresaId: number | null = null;
  let sellerId: number | null = null;
  try {
    // A empresa do login e a Equipe dela numa consulta só (um vaivém ao
    // banco, não dois em sequência).
    const { rows } = await pool.query(
      `SELECT u."company_id" AS "empresa",
              COALESCE((SELECT json_agg(json_build_object('id', s."id", 'email', s."email"))
                        FROM "sellers" s WHERE s."owner_id" = u."company_id"), '[]'::json) AS "equipe"
       FROM "users" u WHERE u."id" = $1 LIMIT 1`,
      [userId],
    );
    const u = rows[0] as { empresa: number | null; equipe: Array<{ id: number; email: string | null }> } | undefined;
    empresaId = u?.empresa ?? null;

    // O vínculo com a Equipe é pelo e-mail, porque é o único que existe:
    // `sellers` não guarda o id do usuário. Casar por nome colocaria a carteira
    // de um "Carlos" na tela do outro, e dois Carlos numa equipe é banal.
    const alvo = (email ?? "").trim().toLowerCase();
    if (empresaId && alvo) {
      const equipe = u?.equipe ?? [];
      sellerId = equipe.find((s) => (s.email ?? "").trim().toLowerCase() === alvo)?.id ?? null;
    }
  } catch {
    // Falhou a leitura: devolve vínculo vazio e NÃO guarda em cache — senão um
    // instante de banco instável viraria meio minuto de gente sem acesso depois
    // que ele já tivesse voltado.
    return { empresaId: null, sellerId: null, em: 0 };
  }

  const v: Vinculo = { empresaId, sellerId, em: agora };
  if (g === geracao) vinculos.set(userId, v);
  return v;
}

/** O que uma conexão (requisição HTTP ou socket) pode ver, já decidido. */
export type Acesso = { empresa: number; visitando: boolean; recorte: Recorte; sellerId: number | null };

type Registro = { info?: (o: object, m: string) => void; warn?: (o: object, m: string) => void; error?: (o: object, m: string) => void };

/**
 * Decide de qual empresa é a conexão e o que dela a pessoa enxerga.
 *
 * Uma função só para as duas portas de entrada do servidor — a requisição HTTP
 * (attachOwner) e o socket do tempo real (lib/funil/realtime.ts). Antes, o
 * socket tinha a regra dele: entrava na sala `portal:<id do USUÁRIO>`, enquanto
 * as mensagens saíam para `portal:<id da EMPRESA>`. Quando a empresa virou o
 * inquilino, os dois números deixaram de ser a mesma coisa — e o usuário cujo
 * id coincidia com o de outra empresa passou a receber, ao vivo, as conversas
 * de WhatsApp daquela empresa. A regra escrita em dois lugares foi, de novo, a
 * origem do vazamento.
 */
export async function resolverAcesso(opts: {
  usuarioId: number;
  email: string | null | undefined;
  papel: string;
  /** O cabeçalho x-portal-id, cru, como veio do cliente. */
  pedidoCru: unknown;
  log?: Registro;
}): Promise<Acesso> {
  const { usuarioId: uid, papel, log } = opts;
  const { empresaId, sellerId } = await vinculoDe(uid, opts.email);
  const pedido = lerEmpresaPedida(opts.pedidoCru);

  const d = decidirAcesso({ usuarioId: uid, empresaDoUsuario: empresaId, papel, pedido, sellerId });

  // A empresa visitada precisa existir. Sem esta conferência, um id digitado
  // errado jogaria a sessão numa empresa fantasma, onde toda tela aparece vazia
  // e ninguém entende por quê.
  if (d.visitando) {
    try {
      const [c] = await db
        .select({ id: companiesTable.id })
        .from(companiesTable)
        .where(eq(companiesTable.id, d.empresa))
        .limit(1);
      if (!c) {
        log?.warn?.({ quem: uid, pedido: d.empresa }, "[empresa] pedida não existe — ficando na própria");
        return { empresa: empresaId ?? 0, visitando: false, recorte: d.recorte, sellerId };
      }
    } catch (err) {
      log?.error?.({ err }, "[empresa] falha ao conferir a pedida — ficando na própria");
      return { empresa: empresaId ?? 0, visitando: false, recorte: d.recorte, sellerId };
    }
    log?.info?.({ quem: uid, empresa: d.empresa }, "[empresa] dono da plataforma entrou na empresa de um cliente");
  } else if (pedido !== null && pedido !== empresaId) {
    log?.warn?.({ quem: uid, papel, pedido, motivo: d.motivo }, "[empresa] pedido NEGADO");
  }

  return { empresa: d.empresa, visitando: d.visitando, recorte: d.recorte, sellerId };
}

/**
 * Decide de qual empresa é a requisição e o que dela a pessoa enxerga.
 *
 * Roda depois do requireAuth e antes de todo o resto. A decisão em si mora em
 * lib/portais.ts, pura e testada; aqui fica só o que precisa de banco e Express.
 */
export async function attachOwner(req: Request, res: Response, next: NextFunction): Promise<void> {
  const uid = req.user?.userId;
  if (uid === undefined) {
    res.status(401).json({ error: "Não autorizado." });
    return;
  }

  // O token de mídia (as <img> do WhatsApp, que não mandam cabeçalho) não é um
  // login: é uma autorização assinada por NÓS, em /whatsapp/media-token, para
  // UMA empresa. O número dentro dele já é o id da empresa. Tratá-lo como id
  // de usuário — que é o que acontecia ao passar pelo vínculo abaixo — servia a
  // mídia da empresa do USUÁRIO que por acaso tinha aquele número, que pode ser
  // outro cliente.
  if (req.user?.role === "media") {
    aplicar(req, uid, false, { tipo: "nenhum", motivo: "autorização só de mídia" }, null);
    next();
    return;
  }

  const a = await resolverAcesso({
    usuarioId: uid,
    email: req.user?.email,
    papel: req.user?.role ?? "vendedor",
    pedidoCru: req.headers["x-portal-id"],
    log: req.log,
  });
  aplicar(req, a.empresa, a.visitando, a.recorte, a.sellerId);
  next();
}

function aplicar(req: Request, empresa: number, visitando: boolean, recorte: Recorte, sellerId: number | null): void {
  req.ownerId = empresa;
  req.visitandoPortal = visitando;
  req.recorte = recorte;
  req.sellerId = sellerId;
}

/**
 * A situação de um login, fora do ciclo de uma requisição.
 *
 * Existe para o /me: ele roda antes do attachOwner (é rota pública de sessão),
 * então não tem req.recorte, e a tela precisa saber se o login está ligado a um
 * cadastro da Equipe.
 *
 * Isso não é firula de interface. São dois vazios com saídas opostas: "você
 * acabou de chegar, cadastre o primeiro negócio" e "seu login não está ligado a
 * nenhum vendedor, peça ao gestor". Mostrados iguais, a segunda pessoa passa a
 * semana tentando cadastrar lead numa tela que nunca vai encher.
 */
export async function situacaoDoLogin(
  userId: number,
  email: string | null | undefined,
  papel: string,
): Promise<{ empresa: number; recorte: Recorte }> {
  const { empresaId, sellerId } = await vinculoDe(userId, email);
  const d = decidirAcesso({ usuarioId: userId, empresaDoUsuario: empresaId, papel, pedido: null, sellerId });
  return { empresa: d.empresa, recorte: d.recorte };
}

/**
 * A empresa desta requisição.
 *
 * Sem o `?? req.user.userId` que existia aqui antes — e a diferença não é
 * cosmética. Aquele fallback fazia sentido quando `owner_id` ERA o id do
 * usuário. Agora ele mandaria a requisição para a empresa que por acaso tem o
 * número daquele usuário, que é a empresa de outro cliente. Sem empresa
 * resolvida a resposta é 0, e 0 não casa com nenhuma linha de nenhuma tabela.
 */
export function ownerId(req: Request): number {
  return req.ownerId ?? 0;
}

// ── A Matriz: a empresa do dono da plataforma ─────────────────────────────
//
// O dono da plataforma é o Master Admin (o admin mais antigo, se por acaso
// houver mais de um — a mesma convenção do backfill no ensure-schema). A
// empresa DELE é a Matriz: é onde ficam as chaves de IA globais e a auditoria
// do que só ele decide (matriz de planos, personalidade do JOE).
//
// Quem chama usa o resultado como id de EMPRESA (owner_id). Esta função
// devolvia o id do USUÁRIO e funcionava por coincidência: o primeiro admin era
// o usuário 1, dono da empresa 1. Com a conta criada pelo sistema fora do
// caminho, a coincidência acabaria — e a Matriz passaria a ser a empresa que
// por acaso tem o número do seu usuário.
//
// Cache de um minuto, esquecido na hora quando uma conta de admin muda
// (esquecerDonoDaPlataforma, chamado pela tela de equipe).
let matrizCache: { empresa: number | null; em: number } | null = null;
const VALIDADE_MATRIZ_MS = 60_000;

export function esquecerDonoDaPlataforma(): void {
  matrizCache = null;
  adminsCache = null;
}

// ── As empresas dos Master Admins, na ordem ───────────────────────────────
//
// Pode haver mais de uma: a conta criada pelo sistema (o admin mais antigo) e
// a Matriz de quem de fato usa o Command Center. A configuração da plataforma
// que mora numa linha de settings — a conta de e-mail que manda convites e
// senhas, as chaves do Gemini — é procurada nesta ordem, e vale a primeira
// empresa que tem. Antes só se olhava a primeira: a conta conectada pela Matriz
// do Leandro (a segunda) nunca era usada, e o Command Center mostrava uma
// coisa enquanto o servidor fazia outra.
let adminsCache: { empresas: number[]; em: number } | null = null;

export async function empresasDosAdmins(): Promise<number[]> {
  if (adminsCache && Date.now() - adminsCache.em < VALIDADE_MATRIZ_MS) return adminsCache.empresas;
  try {
    const linhas = await db
      .select({ empresa: usersTable.companyId })
      .from(usersTable)
      .where(eq(usersTable.role, "admin"))
      .orderBy(usersTable.id);
    const empresas: number[] = [];
    for (const l of linhas) if (l.empresa && !empresas.includes(l.empresa)) empresas.push(l.empresa);
    adminsCache = { empresas, em: Date.now() };
    return empresas;
  } catch {
    return [];
  }
}

export async function getPlatformOwnerId(): Promise<number | null> {
  if (matrizCache && Date.now() - matrizCache.em < VALIDADE_MATRIZ_MS) return matrizCache.empresa;
  try {
    const [u] = await db
      .select({ empresa: usersTable.companyId })
      .from(usersTable)
      .where(eq(usersTable.role, "admin"))
      .orderBy(usersTable.id)
      .limit(1);
    matrizCache = { empresa: u?.empresa ?? null, em: Date.now() };
    return matrizCache.empresa;
  } catch {
    // Banco instável: não guarda nada, para o próximo pedido tentar de novo.
    return null;
  }
}
