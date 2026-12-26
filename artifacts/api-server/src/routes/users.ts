import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { eq, sql } from "drizzle-orm";
import { db, usersTable, companiesTable, auditLogsTable, sessionsTable, userPermissionsTable, sellersTable } from "@workspace/db";
import { and, inArray, isNull } from "drizzle-orm";
import {
  decidirVinculo, cadastrosLivres, lerPedidoDeVinculo, normalizarEmail, cargoNaEquipe,
  type DecisaoDeVinculo, type PedidoDeVinculo,
  cadastroDoLogin,
} from "../lib/vinculo-equipe";
import { planoDaRequisicao, matrizDePlanos, NOME_PLANO } from "../lib/plano";
import { cotasComSobMedida, esquecerSobMedida, sobMedidaDoPedido } from "../lib/licenca-sob-medida";
import { vendeAvulsos } from "../lib/cobranca-regras";
import { resolveUser, requireRole } from "../lib/require-role";
import { hashPassword, generateTempPassword } from "../lib/password";
import { ownerId, esquecerVinculo, esquecerDonoDaPlataforma } from "../lib/tenant";
import { podeMexerEmUsuario, empresaDoNovoUsuario, protecaoDaEmpresaVale, type Pessoa } from "../lib/equipe";
import { chavesAjustaveis, excecaoValida, ehPapelConfiguravel, NOME_DO_PAPEL, PAPEIS } from "../lib/permissoes";
import { esquecerPermissoes, perfilDaEmpresa, podeAbrirModulo } from "../lib/modulos";
import {
  lerPedidoDeRedefinicao, ehAPropriaConta, MOTIVO_PROPRIA_SENHA, textoDaAuditoria, enderecoDoApp, TAMANHO_SENHA_GERADA,
} from "../lib/redefinir-senha";
import {
  novoToken, conviteValidoAte, linkDoConvite, situacaoDoConvite, emailDeConvite, mensagemDoConvite, VALIDADE_CONVITE_HORAS,
} from "../lib/convite";
import { enderecoDoLink } from "../lib/esqueci-senha";
import { enviarPelaPlataforma } from "../lib/email-plataforma";
import { ofertaDeCota, caminhoDaCota } from "../lib/gating-regras";

const router: IRouter = Router();

const ROLES = PAPEIS;
type Role = (typeof ROLES)[number];

const ROLE_LABELS: Readonly<Record<Role, string>> = NOME_DO_PAPEL;

function publicUser(u: typeof usersTable.$inferSelect) {
  return {
    id: u.id, name: u.name, email: u.email, phone: u.phone, photoUrl: u.photoUrl, role: u.role, createdAt: u.createdAt,
    // A senha foi redefinida e a pessoa ainda não criou a dela.
    senhaProvisoria: u.trocarSenha === true,
    // Cadastrada por convite e ainda não ativou: "pendente" ou "expirado".
    convite: situacaoDoConvite(u),
  };
}

// ── O convite: gerar, gravar o hash e mandar ───────────────────────────────
//
// Gera um token novo (o anterior, se havia, deixa de valer), grava só o hash e
// tenta o e-mail. O link volta SEMPRE para quem convidou: é ele quem decide se
// manda também pelo WhatsApp — e, se o e-mail não estiver configurado, é o
// único caminho. Devolver o link a quem convidou não dá a ele poder nenhum que
// ele já não tenha: quem pode convidar pode redefinir a senha da pessoa.
async function emitirConvite(
  req: Request,
  alvo: typeof usersTable.$inferSelect,
): Promise<{ enviado: boolean; motivo: string | null; link: string; mensagem: string; expiraEm: Date; validadeHoras: number }> {
  const { token, hash } = novoToken();
  const expiraEm = conviteValidoAte(new Date());
  await db.update(usersTable).set({ conviteTokenHash: hash, conviteExpiraEm: expiraEm }).where(eq(usersTable.id, alvo.id));

  const base = enderecoDoLink({ appUrl: process.env.APP_URL, host: req.get("host"), protocolo: req.protocol });
  const link = linkDoConvite(base, token);
  let empresa = alvo.company ?? "";
  if (alvo.companyId) {
    try {
      const [c] = await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, alvo.companyId)).limit(1);
      if (c?.nome) empresa = c.nome;
    } catch { /* fica com o nome gravado no cadastro */ }
  }
  let enviado = false;
  let motivo: string | null = null;
  try {
    await enviarPelaPlataforma({
      to: [alvo.email],
      ...emailDeConvite({ nome: alvo.name, email: alvo.email, empresa, papel: alvo.role, convidante: req.authUser!.name, link }),
    });
    enviado = true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    motivo = /não configurado/i.test(msg)
      ? "O envio de e-mail do JOE não está configurado. Mande o link pelo WhatsApp."
      : "O e-mail não saiu agora. Mande o link pelo WhatsApp ou tente reenviar mais tarde.";
    req.log?.warn?.({ err: msg }, "[convite] e-mail não enviado — o link volta para quem convidou");
  }
  await db.insert(auditLogsTable).values({
    ownerId: ownerId(req),
    operador: req.authUser!.name,
    evento: "USER_INVITE",
    detalhes: `Convite ${enviado ? "enviado por e-mail" : "gerado (sem e-mail)"} para ${alvo.email} (${alvo.role})`,
  });
  return {
    enviado, motivo, link, expiraEm,
    mensagem: mensagemDoConvite({ nome: alvo.name, empresa, link }),
    validadeHoras: VALIDADE_CONVITE_HORAS,
  };
}

function credentialsMessage(
  u: typeof usersTable.$inferSelect,
  appUrl: string,
  password: string,
  exigirTroca = false,
): string {
  const roleLabel = ROLE_LABELS[(u.role as Role)] ?? u.role;
  return [
    `🔐 *B2B APP — Seus acessos*`,
    ``,
    `Olá, ${u.name}! Seu acesso à plataforma foi liberado.`,
    ``,
    `🌐 Endereço: ${appUrl}`,
    `👤 Login: ${u.email}`,
    `🔑 Senha: ${password}`,
    `🎫 Perfil: ${roleLabel}`,
    ``,
    exigirTroca
      ? `No primeiro acesso você vai criar a sua própria senha.`
      : `Recomendamos alterar a senha após o primeiro acesso.`,
  ].join("\n");
}

// ── Quem administra a equipe ───────────────────────────────────────
//
// Deixou de ser só do dono da plataforma: a empresa administra a equipe DELA.
// Isso é o que faz a licença se sustentar — o cliente contrata, monta o time e
// não precisa pedir a você para cadastrar cada vendedor.
//
// A porta aqui só diz quem ENTRA: diretor e Master Admin sempre; o gestor
// quando o diretor lhe deu Usuários & Acessos (perfil de Gestores ou exceção).
// Quem diz em quem cada um pode mexer é lib/equipe.ts, conferido rota a rota
// logo abaixo: passar desta linha não é autorização para nada.
async function exigeUsuariosParaGestor(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (req.authUser?.role === "gestor" && !(await podeAbrirModulo(req, "users"))) {
    res.status(403).json({
      error: "Seu acesso a Usuários & Acessos está desligado. Peça ao diretor da sua empresa para liberar.",
      modulo: "users",
    });
    return;
  }
  next();
}
router.use("/users", resolveUser, requireRole("admin", "diretor", "gestor"), exigeUsuariosParaGestor);

/**
 * A empresa ficaria sem diretor?
 *
 * Diretor é quem administra a empresa: plano, configurações, os logins de todo
 * mundo. Uma empresa sem nenhum deixa de ter quem a administre por dentro —
 * sobra pedir ao suporte. Então quem é de DENTRO da empresa não rebaixa nem
 * exclui o último diretor: primeiro promove outra pessoa. O Master Admin pode
 * (ver protecaoDaEmpresaVale em lib/equipe.ts) — ele é o suporte.
 */
async function ultimoDiretor(alvo: typeof usersTable.$inferSelect): Promise<boolean> {
  if (alvo.role !== "diretor" || !alvo.companyId) return false;
  const diretores = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(and(eq(usersTable.companyId, alvo.companyId), eq(usersTable.role, "diretor")));
  return diretores.length <= 1;
}

// A empresa do ator é a da requisição: a dele, ou, para o Master Admin, o portal
// aberto (a Matriz ou o cliente em que ele entrou). Ver lib/equipe.ts.
// ── O login e a Equipe (lib/vinculo-equipe.ts) ─────────────────────
//
// Convidar um vendedor cria o login E o cadastro dele na Equipe (meta,
// comissão, dono dos negócios) — ou liga o login a um cadastro que já existe.
// Sem isso o vendedor entrava e via o Kanban vazio: o que liga um ao outro é o
// e-mail, e a tela da Equipe nem tinha esse campo.

/** Trava (pg_advisory_xact_lock) por empresa: dois convites ao mesmo tempo não ocupam o mesmo último lugar. */
const TRAVA_EQUIPE = 7342;

type EquipeDoLogin = { ligado: boolean; sellerId?: number; nome?: string; acao?: "ligado" | "criado"; motivo?: string };
type Executor = Pick<typeof db, "select" | "insert" | "update" | "execute">;

async function retratoDaEquipe(exec: Executor, empresa: number, semUsuario?: number) {
  const equipe = await exec
    .select({ id: sellersTable.id, name: sellersTable.name, email: sellersTable.email })
    .from(sellersTable)
    .where(eq(sellersTable.ownerId, empresa));
  const logins = await exec.select({ id: usersTable.id, email: usersTable.email }).from(usersTable).where(eq(usersTable.companyId, empresa));
  const emailsComLogin = new Set(logins.filter((u) => u.id !== semUsuario).map((u) => normalizarEmail(u.email)).filter(Boolean));
  return { equipe, emailsComLogin };
}

/**
 * Issue #17: quantos USUÁRIOS (logins) o plano desta empresa cobre — 5, 10 e 20 nos planos de venda; no
 * Personalizado, 5 mais os usuários extras. null = sem limite.
 */
async function usuariosDoPlano(req: Request): Promise<{ limite: number | null; plano: string; upgrade: ReturnType<typeof ofertaDeCota> }> {
  const [plano, matriz, sob] = await Promise.all([planoDaRequisicao(req), matrizDePlanos(), sobMedidaDoPedido(req)]);
  // Issue #9: o caminho para continuar vai junto do 402 (o plano acima, ou o usuário extra no Personalizado).
  return { limite: cotasComSobMedida(plano, matriz, sob).usuarios, plano: NOME_PLANO[plano], upgrade: ofertaDeCota({ plano, cota: "usuarios", matriz, personalizado: !!sob.personalizado }) };
}

/** Quantos lugares na Equipe o plano desta empresa cobre (null = sem limite), e o nome do plano. */
async function lugaresDaEquipe(req: Request): Promise<{ limite: number | null; plano: string }> {
  const [plano, matriz, sob] = await Promise.all([planoDaRequisicao(req), matrizDePlanos(), sobMedidaDoPedido(req)]);
  const limite = cotasComSobMedida(plano, matriz, sob).vendedores;
  const nome = "vendedores" in sob.limites ? `${NOME_PLANO[plano]} (sob medida)` : NOME_PLANO[plano];
  // Os vendedores avulsos da assinatura (item 6) já estão somados no limite.
  const avulsos = limite !== null && vendeAvulsos(plano) ? (sob.avulsos ?? 0) : 0;
  return { limite, plano: avulsos ? `${nome} com ${avulsos} ${avulsos === 1 ? "vendedor avulso" : "vendedores avulsos"}` : nome };
}

async function aplicarVinculo(
  exec: Executor,
  d: DecisaoDeVinculo,
  alvo: { empresa: number; nome: string; email: string; papel: string; userId: number | null },
): Promise<EquipeDoLogin> {
  // O id do login vai junto para o cadastro (issue #5): o vínculo deixa de
  // depender só do e-mail igual dos dois lados.
  const doLogin = alvo.userId ? { userId: alvo.userId } : {};
  if (d.acao === "ja-ligado") {
    if (alvo.userId) {
      await exec.update(sellersTable).set(doLogin)
        .where(and(eq(sellersTable.id, d.sellerId), eq(sellersTable.ownerId, alvo.empresa), isNull(sellersTable.userId)));
    }
    return { ligado: true, sellerId: d.sellerId };
  }
  if (d.acao === "ligar") {
    await exec.update(sellersTable).set({ email: alvo.email, ...doLogin })
      .where(and(eq(sellersTable.id, d.sellerId), eq(sellersTable.ownerId, alvo.empresa)));
    return { ligado: true, sellerId: d.sellerId, acao: "ligado" };
  }
  if (d.acao === "criar") {
    const [s] = await exec.insert(sellersTable)
      .values({ ownerId: alvo.empresa, name: alvo.nome, role: cargoNaEquipe(alvo.papel), email: alvo.email, status: "offline", ...doLogin })
      .returning({ id: sellersTable.id });
    return { ligado: true, sellerId: s.id, acao: "criado" };
  }
  if (d.acao === "escolher") {
    return { ligado: false, motivo: "Há mais de um cadastro com esse nome na Equipe. Escolha qual é o desta pessoa em Usuários & Acessos." };
  }
  return { ligado: false };
}

/** Decide e aplica, numa transação com a trava da empresa. Devolve a recusa (sem-lugar/recusar) sem gravar nada. */
async function vincularNaEquipe(
  req: Request,
  o: { empresa: number; nome: string; email: string; papel: string; pedido: PedidoDeVinculo; semUsuario?: number },
  antes?: (tx: Executor) => Promise<number>,
): Promise<{ recusa: DecisaoDeVinculo | null; equipe: EquipeDoLogin; userId: number | null; plano: string }> {
  const r = await vincularUmaVez(req, o, antes);
  // Sem lugar pela leitura guardada (30 s): confere na fonte e tenta de novo —
  // um vendedor avulso comprado agora pode ter passado pelo outro processo. A
  // recusa não gravou nada, então repetir é seguro.
  if (r.recusa?.acao !== "sem-lugar") return r;
  esquecerSobMedida(o.empresa);
  return vincularUmaVez(req, o, antes);
}
async function vincularUmaVez(
  req: Request,
  o: { empresa: number; nome: string; email: string; papel: string; pedido: PedidoDeVinculo; semUsuario?: number },
  antes?: (tx: Executor) => Promise<number>,
): Promise<{ recusa: DecisaoDeVinculo | null; equipe: EquipeDoLogin; userId: number | null; plano: string }> {
  const { limite, plano } = await lugaresDaEquipe(req);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${TRAVA_EQUIPE}, ${o.empresa})`);
    const { equipe, emailsComLogin } = await retratoDaEquipe(tx, o.empresa, o.semUsuario);
    const d = decidirVinculo({
      email: o.email, nome: o.nome, papel: o.papel, equipe, emailsComLogin,
      pedido: o.pedido, limite, usados: equipe.length,
    });
    if (d.acao === "sem-lugar" || d.acao === "recusar") return { recusa: d, equipe: { ligado: false }, userId: null, plano };
    // O login nasce na MESMA transação: sem lugar na Equipe, não sobra login pela metade.
    const userId = antes ? await antes(tx) : null;
    const resultado = await aplicarVinculo(tx, d, { empresa: o.empresa, nome: o.nome, email: normalizarEmail(o.email), papel: o.papel, userId: userId ?? o.semUsuario ?? null });
    return { recusa: null, equipe: resultado, userId, plano };
  });
}

function respostaDaRecusa(res: Response, d: DecisaoDeVinculo, plano: string): void {
  if (d.acao === "sem-lugar") {
    res.status(402).json({
      error: `O plano ${plano} cobre ${d.limite} ${d.limite === 1 ? "pessoa" : "pessoas"} na Equipe e ela já tem ${d.usados}. `
        + "Use um cadastro que já existe na Equipe, libere um lugar ou mude de plano.",
      recurso: "vendedores",
      plano_nome: plano,
      cota: { usado: d.usados, limite: d.limite },
    });
    return;
  }
  if (d.acao === "recusar") res.status(409).json({ error: d.motivo });
}

function ator(req: Parameters<typeof ownerId>[0]): Pessoa {
  return { id: req.authUser!.id, papel: req.authUser!.role, empresa: ownerId(req), visitando: req.visitandoPortal === true };
}
function comoPessoa(u: typeof usersTable.$inferSelect): Pessoa {
  return { id: u.id, papel: u.role, empresa: u.companyId };
}

router.get("/users", async (req, res): Promise<void> => {
  // A equipe é sempre a da empresa em que se está — para todo mundo, inclusive
  // o Master Admin. No portal dele (a Matriz) aparece a gente da Matriz; a
  // gente de cada cliente aparece no portal daquele cliente, e só lá.
  //
  // Antes o portal do Master Admin listava os usuários de TODAS as empresas,
  // com o nome de cada uma ao lado: diretores, gestores e vendedores dos
  // clientes misturados com a Matriz. Quantas pessoas cada cliente tem continua
  // à vista no painel de Assinantes; quem são, dentro do portal de cada um.
  const empresa = ownerId(req);
  const rows = await db.select().from(usersTable).where(eq(usersTable.companyId, empresa)).orderBy(usersTable.id);
  // De cada login, se ele tem cadastro na Equipe; e os cadastros livres, para
  // a tela oferecer "usar o cadastro de fulano" ao convidar ou ligar.
  const equipe = await db
    .select({ id: sellersTable.id, name: sellersTable.name, email: sellersTable.email, userId: sellersTable.userId })
    .from(sellersTable)
    .where(eq(sellersTable.ownerId, empresa));
  const porId = new Map(equipe.map((s) => [s.id, s]));
  const emailsComLogin = new Set(rows.map((u) => normalizarEmail(u.email)));
  let limite: number | null = null;
  try { limite = (await lugaresDaEquipe(req)).limite; } catch { /* sem plano legível: a tela só não mostra a contagem */ }
  res.json({
    users: rows.map((u) => {
      // Pelo user_id gravado; sem ele, pelo e-mail num cadastro livre (issue #5).
      const sid = cadastroDoLogin(equipe, u.id, u.email);
      const s = sid != null ? porId.get(sid) : undefined;
      return { ...publicUser(u), equipe: s ? { ligado: true, sellerId: s.id, nome: s.name } : { ligado: false } };
    }),
    equipeLivre: cadastrosLivres(equipe, emailsComLogin).map((s) => ({ id: s.id, name: s.name })),
    vagas: { limite, usados: equipe.length },
  });
});

router.post("/users", async (req, res): Promise<void> => {
  const name = String(req.body?.name ?? "").trim();
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const password = String(req.body?.password ?? "");
  const phone = String(req.body?.phone ?? "").trim() || null;
  const role = String(req.body?.role ?? "vendedor") as Role;

  // Sem senha é o caminho normal: a pessoa recebe um CONVITE e cria a senha
  // dela (lib/convite.ts). Com senha é o caminho antigo, que continua aceito
  // para quem já usava a rota assim.
  const porConvite = !password;
  if (!name || !email) {
    res.status(400).json({ error: "Nome e e-mail são obrigatórios." });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: "Digite um e-mail válido: é por ele que a pessoa recebe o convite." });
    return;
  }
  if (!ROLES.includes(role)) {
    res.status(400).json({ error: "Perfil de acesso inválido." });
    return;
  }
  const eu = ator(req);
  const v = podeMexerEmUsuario({ ator: eu, alvo: null, papelDesejado: role });
  if (!v.ok) { res.status(v.status).json({ error: v.motivo }); return; }

  const [dup] = await db.select().from(usersTable).where(eq(usersTable.email, email));
  if (dup) {
    res.status(409).json({ error: "Já existe um usuário com este e-mail." });
    return;
  }

  // A empresa NÃO vem do corpo da requisição para quem não é admin: aceitá-la
  // seria oferecer ao diretor um jeito de plantar um login dentro de outra.
  const companyId = empresaDoNovoUsuario(eu, req.body?.company_id);

  // Issue #17: o limite de usuários do plano vale no servidor (o Master Admin atravessa).
  if (eu.papel !== "admin" && companyId) {
    const { limite, plano, upgrade } = await usuariosDoPlano(req);
    if (limite !== null) {
      const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(usersTable).where(eq(usersTable.companyId, companyId));
      if (n >= limite) {
        res.status(402).json({ error: `O plano ${plano} vai até ${limite} ${limite === 1 ? "usuário" : "usuários"} e a empresa já tem ${n}.` + caminhoDaCota(upgrade) + " Quem já está continua.", recurso: "usuarios", limite, uso: n, upgrade });
        return;
      }
    }
  }

  // Por convite, a senha guardada é aleatória e ninguém a conhece — nem quem
  // convidou. Ela só deixa de ser assim quando a pessoa aceita o convite.
  const senhaInicial = porConvite ? generateTempPassword(32) : password;
  const hash = await hashPassword(senhaInicial);
  const valores = { name, email, password: hash, phone, role, companyId };
  let created: typeof usersTable.$inferSelect;
  let equipe: EquipeDoLogin = { ligado: false };
  if (companyId) {
    // O login e o lugar dele na Equipe nascem juntos (lib/vinculo-equipe.ts).
    let novo: typeof usersTable.$inferSelect | undefined;
    const r = await vincularNaEquipe(
      req,
      { empresa: companyId, nome: name, email, papel: role, pedido: lerPedidoDeVinculo(req.body?.seller_id) },
      async (tx) => { [novo] = await tx.insert(usersTable).values(valores).returning(); return novo!.id; },
    );
    if (r.recusa) { respostaDaRecusa(res, r.recusa, r.plano); return; }
    created = novo!;
    equipe = r.equipe;
    esquecerVinculo(created.id);
  } else {
    [created] = await db.insert(usersTable).values(valores).returning();
  }
  await db.insert(auditLogsTable).values({
    ownerId: ownerId(req),
    operador: req.authUser!.name,
    evento: "USER_CREATE",
    detalhes: `Usuário criado: ${email} (${role})${porConvite ? " — por convite" : ""}`
      + (equipe.acao === "criado" ? " — cadastro novo na Equipe" : equipe.acao === "ligado" ? " — ligado a um cadastro da Equipe" : ""),
  });
  if (!porConvite) {
    res.status(201).json({ user: publicUser(created), equipe });
    return;
  }
  const convite = await emitirConvite(req, created);
  const [atual] = await db.select().from(usersTable).where(eq(usersTable.id, created.id));
  res.status(201).json({ user: publicUser(atual ?? created), convite, equipe });
});

router.put("/users/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "ID inválido." });
    return;
  }
  const [target] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  if (!target) {
    res.status(404).json({ error: "Usuário não encontrado." });
    return;
  }
  const eu = ator(req);
  // A tela manda o papel junto em toda edição. Mandar o papel que a pessoa já
  // tem não é trocar de papel — e não pode ser tratado como tal: um gestor
  // corrigindo o próprio telefone levaria "você não dá o papel de gestor".
  const papelPedido = req.body?.role != null ? String(req.body.role) : null;
  const trocaDePapel = papelPedido !== null && papelPedido !== target.role ? papelPedido : null;
  const v = podeMexerEmUsuario({ ator: eu, alvo: comoPessoa(target), papelDesejado: trocaDePapel });
  if (!v.ok) { res.status(v.status).json({ error: v.motivo }); return; }

  const patch: Partial<typeof usersTable.$inferInsert> = {};
  if (req.body?.name != null) patch.name = String(req.body.name).trim();
  if (req.body?.email != null) {
    const email = String(req.body.email).trim().toLowerCase();
    const [dup] = await db.select().from(usersTable).where(eq(usersTable.email, email));
    if (dup && dup.id !== id) {
      res.status(409).json({ error: "Já existe um usuário com este e-mail." });
      return;
    }
    patch.email = email;
  }
  // A senha não muda pela edição do cadastro. Ela tem uma porta só,
  // POST /users/:id/senha, que também derruba as sessões abertas da pessoa e
  // deixa rastro na auditoria. Antes este PUT trocava a senha em silêncio — e
  // deixava o próprio usuário trocar a DELE sem saber a atual.
  if (req.body?.password) {
    res.status(400).json({
      error: ehAPropriaConta(req.authUser!.id, id)
        ? MOTIVO_PROPRIA_SENHA
        : "A senha não muda pela edição do cadastro. Use o botão Redefinir senha (a chave) na lista de usuários.",
    });
    return;
  }
  if (req.body?.phone !== undefined) patch.phone = String(req.body.phone ?? "").trim() || null;
  if (trocaDePapel !== null) {
    const role = trocaDePapel as Role;
    if (!(ROLES as readonly string[]).includes(role)) {
      res.status(400).json({ error: "Perfil de acesso inválido." });
      return;
    }
    // Prevent demoting the last admin.
    if (target.role === "admin" && role !== "admin") {
      const admins = await db.select().from(usersTable).where(eq(usersTable.role, "admin"));
      if (admins.length <= 1) {
        res.status(400).json({ error: "Não é possível rebaixar o único Master Admin." });
        return;
      }
    }
    if (protecaoDaEmpresaVale(eu) && await ultimoDiretor(target)) {
      res.status(400).json({ error: "Esta é a única pessoa Diretor da empresa. Promova outra pessoa a Diretor antes de mudar o papel dela." });
      return;
    }
    patch.role = role;
  }

  const [updated] = await db.update(usersTable).set(patch).where(eq(usersTable.id, id)).returning();
  // Trocou o e-mail: o cadastro da Equipe que estava ligado pelo e-mail antigo
  // passa para o novo — senão a pessoa perderia os negócios dela na hora.
  const emailAntigo = normalizarEmail(target.email);
  if (patch.email && target.companyId && emailAntigo && patch.email !== emailAntigo) {
    const [jaTem] = await db.select({ id: sellersTable.id }).from(sellersTable)
      .where(and(eq(sellersTable.ownerId, target.companyId), sql`lower(trim(${sellersTable.email})) = ${patch.email}`)).limit(1);
    if (!jaTem) {
      await db.update(sellersTable).set({ email: patch.email })
        .where(and(eq(sellersTable.ownerId, target.companyId), sql`lower(trim(${sellersTable.email})) = ${emailAntigo}`));
    }
    esquecerVinculo(id);
  }
  if (trocaDePapel !== null) {
    // As exceções eram sobre o papel ANTIGO: "Carlos, vendedor, sem Analytics"
    // não quer dizer "Carlos, gestor, sem Analytics". Com o papel novo a pessoa
    // começa do perfil do papel novo, e a exceção, se ainda fizer sentido, se
    // marca de novo — à vista, na tela.
    await db.delete(userPermissionsTable).where(eq(userPermissionsTable.userId, id));
    esquecerPermissoes(id);
    esquecerVinculo(id);
    if (target.role === "admin") esquecerDonoDaPlataforma();
  }
  await db.insert(auditLogsTable).values({
    ownerId: ownerId(req),
    operador: req.authUser!.name,
    evento: "USER_UPDATE",
    detalhes: `Usuário atualizado: ${updated.email} (${updated.role})`,
  });
  res.json({ user: publicUser(updated) });
});

// ── Ligar um login que já existe à Equipe ──────────────────────────
//
// Para quem foi convidado antes do vínculo automático (ou quando a tela
// pediu para escolher entre dois cadastros com o mesmo nome). seller_id: o id
// de um cadastro livre, "novo" para criar, ou vazio para o automático.
router.post("/users/:id/equipe", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "ID inválido." });
    return;
  }
  const [target] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  if (!target || target.companyId !== ownerId(req) || !target.companyId) {
    res.status(404).json({ error: "Usuário não encontrado." });
    return;
  }
  const v = podeMexerEmUsuario({ ator: ator(req), alvo: comoPessoa(target), papelDesejado: null });
  if (!v.ok) { res.status(v.status).json({ error: v.motivo }); return; }

  const pedido = lerPedidoDeVinculo(req.body?.seller_id);
  const r = await vincularNaEquipe(req, {
    empresa: target.companyId, nome: target.name, email: target.email, papel: target.role,
    // Ligar alguém, aqui, é sempre o pedido: o automático vale também para gestor.
    pedido: pedido === null && target.role !== "vendedor" ? "novo" : pedido,
    semUsuario: target.id,
  });
  if (r.recusa) { respostaDaRecusa(res, r.recusa, r.plano); return; }
  esquecerVinculo(target.id);
  if (r.equipe.acao) {
    await db.insert(auditLogsTable).values({
      ownerId: ownerId(req),
      operador: req.authUser!.name,
      evento: "EQUIPE_VINCULO",
      detalhes: `${target.email} ${r.equipe.acao === "criado" ? "ganhou um cadastro novo na Equipe" : "foi ligado a um cadastro da Equipe"} (#${r.equipe.sellerId})`,
    });
  }
  res.json({ equipe: r.equipe });
});

// ── Redefinir a senha de alguém ────────────────────────────────────
//
// Esta rota substitui o antigo GET /users/:id/credentials, que TROCAVA a senha
// num GET, sem confirmação, sempre que alguém clicava em "enviar acesso".
//
// Quem pode: a mesma regra das outras rotas desta tela (lib/equipe.ts). Depois
// de gravar o hash, TODAS as sessões abertas da pessoa são encerradas: se a
// senha foi redefinida porque vazou, quem estava dentro com ela cai na hora.
// A senha só volta na resposta desta chamada (para ser enviada à pessoa); não
// fica em lugar nenhum, nem na auditoria.
router.post("/users/:id/senha", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "ID inválido." });
    return;
  }
  const lido = lerPedidoDeRedefinicao(req.body);
  if (!lido.ok) {
    res.status(400).json({ error: lido.erro });
    return;
  }
  const [target] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  if (!target) {
    res.status(404).json({ error: "Usuário não encontrado." });
    return;
  }
  const v = podeMexerEmUsuario({ ator: ator(req), alvo: comoPessoa(target) });
  if (!v.ok) { res.status(v.status).json({ error: v.motivo }); return; }
  if (ehAPropriaConta(req.authUser!.id, id)) {
    res.status(400).json({ error: MOTIVO_PROPRIA_SENHA });
    return;
  }

  const { pedido } = lido;
  const senha = pedido.modo === "gerar" ? generateTempPassword(TAMANHO_SENHA_GERADA) : pedido.senha!;
  const hash = await hashPassword(senha);
  const sessoesEncerradas = await db.transaction(async (tx) => {
    await tx.update(usersTable)
      .set({ password: hash, trocarSenha: pedido.exigirTroca, resetTokenHash: null, resetExpiraEm: null, conviteTokenHash: null, conviteExpiraEm: null })
      .where(eq(usersTable.id, id));
    const caiu = await tx.delete(sessionsTable).where(eq(sessionsTable.userId, id)).returning({ userId: sessionsTable.userId });
    await tx.insert(auditLogsTable).values({
      ownerId: ownerId(req),
      operador: req.authUser!.name,
      evento: "USER_PASSWORD_RESET",
      detalhes: textoDaAuditoria({
        alvoEmail: target.email, modo: pedido.modo, exigirTroca: pedido.exigirTroca, sessoesEncerradas: caiu.length,
      }),
    });
    return caiu.length;
  });

  const appUrl = enderecoDoApp(req.body?.appUrl, `${req.protocol}://${req.get("host") ?? ""}`);
  res.json({
    success: true,
    name: target.name,
    email: target.email,
    phone: target.phone,
    exigirTroca: pedido.exigirTroca,
    sessoesEncerradas,
    // A senha gerada volta UMA vez, para quem redefiniu enviar. A digitada não
    // volta: quem digitou já sabe.
    ...(pedido.modo === "gerar" ? { senhaGerada: senha } : {}),
    subject: "B2B APP — Seus acessos",
    message: credentialsMessage(target, appUrl, senha, pedido.exigirTroca),
  });
});

// ── Reenviar o convite ─────────────────────────────────────────────
//
// Para quem ainda não ativou (convite pendente ou vencido). Gera um token novo:
// o link anterior para de valer na hora. Mesma escada de quem pode mexer em
// quem (lib/equipe.ts).
router.post("/users/:id/convite", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) { res.status(400).json({ error: "ID inválido." }); return; }
  const [target] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  if (!target) { res.status(404).json({ error: "Usuário não encontrado." }); return; }
  const v = podeMexerEmUsuario({ ator: ator(req), alvo: comoPessoa(target) });
  if (!v.ok) { res.status(v.status).json({ error: v.motivo }); return; }
  if (!situacaoDoConvite(target)) {
    res.status(400).json({ error: "Esta pessoa já ativou o acesso. Para uma senha nova, use Redefinir senha." });
    return;
  }
  const convite = await emitirConvite(req, target);
  const [atual] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  res.json({ user: publicUser(atual ?? target), convite });
});

// A rota antiga trocava a senha num GET. Fica respondendo, com o caminho novo,
// para uma tela velha em cache não achar que funcionou.
router.get("/users/:id/credentials", (_req, res): void => {
  res.status(410).json({ error: "Esta ação mudou: use Redefinir senha (o botão de chave na lista de usuários)." });
});

router.delete("/users/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "ID inválido." });
    return;
  }
  const [target] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  if (!target) {
    res.status(404).json({ error: "Usuário não encontrado." });
    return;
  }
  const eu = ator(req);
  const vd = podeMexerEmUsuario({ ator: eu, alvo: comoPessoa(target) });
  if (!vd.ok) { res.status(vd.status).json({ error: vd.motivo }); return; }
  // A conta do Master Admin não se exclui por dentro do app: a plataforma
  // ficaria sem dono — ou, havendo outra conta de admin, nas mãos dela.
  if (eu.papel === "admin" && target.id === eu.id) {
    res.status(400).json({ error: "A sua conta é a do Master Admin, o dono da plataforma: ela não se exclui por aqui." });
    return;
  }
  // Nunca deixar o sistema sem administrador.
  if (target.role === "admin") {
    const admins = await db.select().from(usersTable).where(eq(usersTable.role, "admin"));
    if (admins.length <= 1) {
      res.status(400).json({ error: "Não é possível excluir o único Master Admin." });
      return;
    }
  }
  if (protecaoDaEmpresaVale(eu) && await ultimoDiretor(target)) {
    res.status(400).json({ error: "Esta é a única pessoa Diretor da empresa. Promova outra pessoa a Diretor antes de excluir." });
    return;
  }
  const isSelf = req.authUser!.id === id;
  await db.delete(usersTable).where(eq(usersTable.id, id));
  // Revoga imediatamente todas as sessões do usuário excluído.
  await db.delete(sessionsTable).where(eq(sessionsTable.userId, id));
  // E as exceções dele: linha de quem não existe mais só suja a tela de
  // Perfis de acesso e o cache.
  await db.delete(userPermissionsTable).where(eq(userPermissionsTable.userId, id));
  esquecerPermissoes(id);
  esquecerVinculo(id);
  if (target.role === "admin") esquecerDonoDaPlataforma();
  await db.insert(auditLogsTable).values({
    ownerId: ownerId(req),
    operador: req.authUser!.name,
    evento: "USER_DELETE",
    detalhes: isSelf
      ? `Usuário excluiu a própria conta: ${target.email}`
      : `Usuário excluído: ${target.email}`,
  });
  res.json({ success: true, self: isSelf });
});

// ── As exceções de cada pessoa ─────────────────────────────────────
//
// Ler e gravar o que UMA pessoa abre além (ou aquém) do perfil do papel dela.
// Duas rotas e o cuidado de sempre: só sobre gente da sua empresa, só sobre
// quem está abaixo do seu degrau (lib/equipe.ts), e só sobre módulos que o
// papel DA PESSOA deixa ajustar (lib/permissoes.ts).
//
// A tela principal disto é Usuários & Acessos → Perfis de acesso → Exceções
// individuais; estas rotas são o que ela chama.

// GET /users/:id/permissoes — o catálogo de chaves do papel da pessoa e como elas estão.
router.get("/users/:id/permissoes", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) { res.status(400).json({ error: "ID inválido." }); return; }

  const [alvo] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  if (!alvo) { res.status(404).json({ error: "Usuário não encontrado." }); return; }
  const v = podeMexerEmUsuario({ ator: ator(req), alvo: comoPessoa(alvo) });
  if (!v.ok) { res.status(v.status).json({ error: v.motivo }); return; }

  // Diretor e Master Admin não têm exceção: abrem tudo o que é da empresa.
  if (!ehPapelConfiguravel(alvo.role)) {
    res.json({ papel: alvo.role, configuravel: false, chaves: [] });
    return;
  }

  const [linhas, perfil] = await Promise.all([
    db.select({ modulo: userPermissionsTable.modulo, permitido: userPermissionsTable.permitido })
      .from(userPermissionsTable)
      .where(eq(userPermissionsTable.userId, id)),
    perfilDaEmpresa(alvo.companyId, alvo.role),
  ]);
  const marcadas = new Map(linhas.map((l) => [l.modulo, l.permitido]));

  // Devolve o CATÁLOGO inteiro do papel com o estado de cada chave, e não só
  // as linhas gravadas. A tela precisa saber o que existe para desenhar as
  // chaves — e "não tem linha" quer dizer "segue o perfil", não "desligado".
  res.json({
    papel: alvo.role,
    configuravel: true,
    chaves: chavesAjustaveis(alvo.role).map((m) => {
      const doPerfil = typeof perfil[m.chave] === "boolean" ? perfil[m.chave]! : m[alvo.role as "gestor" | "vendedor"] === "ligado";
      return {
        chave: m.chave, nome: m.nome, descricao: m.descricao, grupo: m.grupo,
        perfil: doPerfil,
        ligado: marcadas.has(m.chave) ? marcadas.get(m.chave) : doPerfil,
        definida: marcadas.has(m.chave),
      };
    }),
  });
});

// PUT /users/:id/permissoes — grava as exceções. `null` numa chave apaga a
// exceção: a pessoa volta a seguir o perfil do papel dela.
router.put("/users/:id/permissoes", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) { res.status(400).json({ error: "ID inválido." }); return; }

  const [alvo] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  if (!alvo) { res.status(404).json({ error: "Usuário não encontrado." }); return; }
  const v = podeMexerEmUsuario({ ator: ator(req), alvo: comoPessoa(alvo) });
  if (!v.ok) { res.status(v.status).json({ error: v.motivo }); return; }
  // Ninguém ajusta as próprias exceções. Para o gestor, seria decidir o próprio
  // acesso; para o diretor, não haveria o que ajustar.
  if (id === req.authUser!.id) {
    res.status(403).json({ error: "As suas exceções quem ajusta é o diretor da empresa." });
    return;
  }
  if (!ehPapelConfiguravel(alvo.role)) {
    res.status(400).json({ error: "Diretor e Master Admin não têm exceções: abrem tudo o que é da empresa." });
    return;
  }

  const corpo = req.body?.chaves;
  if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) {
    res.status(400).json({ error: "Envie as chaves a gravar." });
    return;
  }

  // Só entra o que o papel da pessoa deixa ajustar, e só booleano de verdade
  // (ou null, para apagar). Uma chave inventada no corpo não vira linha — e,
  // mesmo que virasse, o teto do papel em permissoes.ts não a leria.
  const aGravar: { modulo: string; permitido: boolean }[] = [];
  const aApagar: string[] = [];
  for (const [modulo, valor] of Object.entries(corpo)) {
    if (!excecaoValida(alvo.role, modulo)) continue;
    if (valor === null) aApagar.push(modulo);
    else if (typeof valor === "boolean") aGravar.push({ modulo, permitido: valor });
  }
  if (aGravar.length === 0 && aApagar.length === 0) {
    res.status(400).json({ error: "Nenhuma chave válida no pedido." });
    return;
  }

  const empresa = (alvo.companyId ?? ownerId(req)) as number;
  const mexidas = [...aGravar.map((x) => x.modulo), ...aApagar];
  await db.delete(userPermissionsTable).where(and(
    eq(userPermissionsTable.userId, id),
    inArray(userPermissionsTable.modulo, mexidas),
  ));
  if (aGravar.length) {
    await db.insert(userPermissionsTable).values(aGravar.map((x) => ({
      userId: id, companyId: empresa, modulo: x.modulo, permitido: x.permitido,
      updatedBy: req.authUser!.id,
    })));
  }

  // Vale na hora, não em trinta segundos: quando se TIRA o acesso de alguém,
  // meio minuto de atraso é meio minuto a mais do que se quer.
  esquecerPermissoes(id);
  esquecerVinculo(id);

  const partes = [
    ...aGravar.map((x) => `${x.modulo}=${x.permitido ? "on" : "off"}`),
    ...aApagar.map((m) => `${m}=perfil`),
  ];
  await db.insert(auditLogsTable).values({
    ownerId: ownerId(req),
    operador: req.authUser!.name,
    evento: "USER_PERMS",
    detalhes: `Acessos de ${alvo.email}: ${partes.join(", ")}`,
  });
  res.json({ ok: true });
});

export default router;
