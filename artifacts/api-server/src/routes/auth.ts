import { FreioDeLogin, recadoDoFreio } from "../lib/freio-login";
import { Router, type IRouter } from "express";
import { ehLoginDeDemo } from "../lib/demo";
import { eq, and, gt, ne, sql } from "drizzle-orm";
import { db, usersTable, companiesTable, auditLogsTable, sessionsTable, supportTicketsTable, isDatabaseConfigured } from "@workspace/db";
import { issueToken, revokeToken } from "../lib/auth";
import { requireAuth } from "../middlewares/require-auth";
import { dbErrorMessage } from "../lib/db-error";
import { verifyPassword, hashPassword, isHashed } from "../lib/password";
import { modulosDoUsuario as modulosPelaPermissao } from "../lib/modulos";
import { pausasParaTela } from "../lib/pausas";
import { situacaoDoLogin } from "../lib/tenant";
import { enviarPelaPlataforma } from "../lib/email-plataforma";
import { lerPedidoDeRedefinicao } from "../lib/redefinir-senha";
import {
  normalizarEmail, ehEmailDeSistema, novoToken, hashDoToken, tokenComFormatoValido, validoAte, enderecoDoLink,
  linkDeRedefinicao, emailDeRedefinicao, Limitador, RESPOSTA_GENERICA, LINK_INVALIDO, MUITOS_PEDIDOS, textoDoPedido,
} from "../lib/esqueci-senha";
import { CONVITE_INVALIDO, lerSenhaDoConvite } from "../lib/convite";
import { NOME_DO_PAPEL } from "../lib/permissoes";
import { criarDesafio, conferirDesafio, doisFatoresAtiva, donoDoDesafio } from "../lib/dois-fatores-banco";
import { mandarLinkDeDesligar, desligarPeloLinkDoEmail } from "../lib/perdi-o-celular";
import { LINK_DESLIGAR_INVALIDO } from "../lib/perdi-o-celular-regras";
import { exigeDoisFatores } from "../lib/dois-fatores";
import { bancoDeProducaoVistoDaqui } from "../lib/ambiente";
import { cnpjEmUso, avisarCadastroNovo } from "../lib/liberacao";
import { limparDocumento, cnpjValido } from "../lib/financeiro-regras";
import { demonstracaoDaEmpresa } from "../lib/demonstracao-marca";
import { mensagemDoBarrado } from "../lib/demonstracao-regras";
import { marcarCadastroDaDemonstracao } from "../lib/demonstracao";
import { DOCUMENTOS, precisaAceitar } from "../lib/documentos-legais";
import { ipDoPedido } from "../lib/trilha-regras";
import { marcaDoHost } from "../lib/dominio";
import { ramoDoCadastroPeloCnpj } from "../lib/ramos-config";

const router: IRouter = Router();

// O menu de cada pessoa, sem as abas dos módulos que o Command Center pausou
// para todas as empresas (lib/pausas.ts): o Copilot fora do ar some do menu
// em vez de abrir uma tela que só responde "em manutenção".
async function modulosDoUsuario(userId: number, papel: string, empresaId: number | null | undefined): Promise<string[]> {
  const [m, p] = await Promise.all([modulosPelaPermissao(userId, papel, empresaId), pausasParaTela()]);
  const fora = new Set(p.flatMap((x) => x.abas));
  return fora.size ? m.filter((t) => !fora.has(t)) : m;
}

// Perfil e senha ficam fora da porta da demonstração (moram aqui, antes do
// attachOwner): a conferência é feita à mão, pela empresa do login.
async function barradoNaDemonstracao(userId: number, res: import("express").Response): Promise<boolean> {
  const [u] = await db.select({ empresa: usersTable.companyId }).from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  if (!(await demonstracaoDaEmpresa(u?.empresa))) return false;
  res.status(403).json({ error: mensagemDoBarrado("o seu perfil e a sua senha"), demonstracao: true });
  return true;
}

async function vinculoParaTela(id: number, email: string, papel: string) {
  try {
    const { recorte } = await situacaoDoLogin(id, email, papel);
    if (recorte.tipo === "nenhum") return { ligado: false, motivo: recorte.motivo };
    return { ligado: true };
  } catch {
    // Falhou a consulta: diz que está ligado. Anunciar "seu acesso está mal
    // configurado" por causa de uma instabilidade de banco mandaria a pessoa
    // atrás do gestor para resolver algo que não existe.
    return { ligado: true };
  }
}

// Issue #1: o freio do login (lib/freio-login.ts) — tentativa repetida trava, quem acerta não.
const freioDoLogin = new FreioDeLogin();
router.post("/login", async (req, res): Promise<void> => {
  const { email, password } = req.body ?? {};

  if (!email || !password) {
    res.status(400).json({ error: "email e password são obrigatórios" });
    return;
  }
  // O IP real (o último da cadeia que não é da hospedagem): trilha-regras.ts, o mesmo da auditoria.
  const ipDoLogin = ipDoPedido({ remoto: req.socket?.remoteAddress ?? req.ip, encaminhado: req.headers["x-forwarded-for"] }) ?? "?";
  const freio = freioDoLogin.pode(String(email), ipDoLogin);
  if (!freio.ok) {
    res.setHeader("Retry-After", String(freio.minutos * 60));
    res.status(429).json({ error: recadoDoFreio(freio.minutos) });
    return;
  }

  if (!isDatabaseConfigured) {
    res.status(503).json({
      error:
        "Banco de dados não configurado. Defina a variável DATABASE_URL no painel da hospedagem e reinicie o app.",
    });
    return;
  }

  let user;
  try {
    [user] = await db.select().from(usersTable).where(eq(usersTable.email, email));
  } catch (err) {
    // Sem este try/catch, uma falha de conexão viraria um 500 sem JSON e o
    // frontend mostraria apenas "Erro de conexão" sem explicar a causa.
    req.log.error({ err }, "Falha ao consultar o banco no login");
    res.status(503).json({
      error: `Não foi possível conectar ao banco de dados. ${dbErrorMessage(err)}`,
    });
    return;
  }

  // Issue #11 (B9): login de demonstração não entra por senha (a senha antiga "conhecida" deixou de valer).
  if (ehLoginDeDemo(email)) {
    res.status(403).json({ error: "Os logins da demonstração não entram por senha. O Master Admin entra em cada papel pelo Command Center (\"Entrar como\")." });
    return;
  }
  if (!user || !(await verifyPassword(password, user.password))) {
    freioDoLogin.falhou(String(email), ipDoLogin);
    res.status(401).json({ error: "Credenciais inválidas. Verifique e-mail e senha." });
    return;
  }
  freioDoLogin.acertou(String(email), ipDoLogin);

  // melhorias-84: no endereço de uma empresa (o subdomínio ou o domínio próprio), só entra a equipe dela — e o
  // Master Admin. Depois da senha certa, para não contar a ninguém de quem é cada e-mail.
  const doEndereco = await marcaDoHost(req.get("host")).catch(() => null);
  if (doEndereco && user.role !== "admin" && (user.companyId ?? user.id) !== doEndereco.empresa) {
    res.status(403).json({ error: `Este endereço é só da equipe da ${doEndereco.marca.nome}. Entre pelo endereço da sua empresa ou por joeapp.com.br/login.` });
    return;
  }

  // Upgrade legacy plaintext passwords to a hash on first successful login so
  // no plaintext lingers in the database after users authenticate.
  if (!isHashed(user.password)) {
    try {
      await db
        .update(usersTable)
        .set({ password: await hashPassword(password) })
        .where(eq(usersTable.id, user.id));
    } catch (err) {
      req.log.error({ err }, "Falha ao migrar a senha para hash no login");
    }
  }

  // Verificação em duas etapas: com ela ativa, a senha certa ainda não abre a
  // sessão. Sai um desafio de 5 minutos, e o login termina em /login/2fa com o
  // código do app autenticador (lib/dois-fatores.ts).
  let desafio: string | null = null;
  try {
    desafio = await criarDesafio(user.id);
  } catch (err) {
    req.log.error({ err }, "Falha ao conferir a verificação em duas etapas no login");
    res.status(503).json({ error: `Não foi possível concluir o login agora. ${dbErrorMessage(err)}` });
    return;
  }
  if (desafio) {
    res.json({ precisa2fa: true, desafio, nome: user.name.trim().split(/\s+/)[0] ?? "" });
    return;
  }
  await concluirLogin(req, res, user, `Acesso autenticado: ${user.email} (${user.role})`);
});

// O segundo passo do login: o código do app (ou um de recuperação) contra o
// desafio que a senha certa abriu. Só aqui a sessão nasce.
router.post("/login/2fa", async (req, res): Promise<void> => {
  if (!isDatabaseConfigured) { res.status(503).json({ error: "Banco de dados não configurado." }); return; }
  const r = await conferirDesafio(req.body?.desafio, req.body?.codigo);
  if (!r.ok) { res.status(r.status).json({ error: r.erro, recomecar: r.recomecar }); return; }
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, r.userId));
  if (!user) { res.status(401).json({ error: "Conta não encontrada. Entre de novo.", recomecar: true }); return; }
  const via = r.via === "app" ? "código do app" : `código de recuperação (restam ${r.restantes})`;
  await concluirLogin(req, res, user, `Acesso autenticado com verificação em duas etapas (${via}): ${user.email} (${user.role})`, r.via === "recuperacao" ? r.restantes : null);
});

// ── melhorias-94: "Perdi o celular" ────────────────────────────────
// No passo do código, sem o app e sem os códigos de recuperação: um link no
// e-mail da conta desliga a verificação. Pedir exige o desafio do login (a senha
// certa, há menos de 5 minutos); desligar exige o link (lib/perdi-o-celular.ts).
const pedidosDeLink = new Limitador(30, 10 * 60_000);
const MUITOS_AGORA = "Muitos pedidos agora. Espere alguns minutos e tente de novo.";

router.post("/login/2fa/perdi-o-celular", async (req, res): Promise<void> => {
  if (!isDatabaseConfigured) { res.status(503).json({ error: "Banco de dados não configurado." }); return; }
  if (!pedidosDeLink.permite(req.ip ?? "?")) { res.status(429).json({ error: MUITOS_AGORA }); return; }
  const userId = await donoDoDesafio(req.body?.desafio);
  if (!userId) { res.status(401).json({ error: "O pedido do código expirou. Entre de novo com e-mail e senha.", recomecar: true }); return; }
  const r = await mandarLinkDeDesligar(req, userId);
  res.status(r.status).json(r.corpo);
});

router.post("/login/2fa/desligar-pelo-link", async (req, res): Promise<void> => {
  const token = req.body?.token;
  if (!tokenComFormatoValido(token)) { res.status(400).json({ error: LINK_DESLIGAR_INVALIDO }); return; }
  if (!isDatabaseConfigured) { res.status(503).json({ error: "Banco de dados não configurado." }); return; }
  if (!pedidosDeLink.permite(req.ip ?? "?")) { res.status(429).json({ error: MUITOS_AGORA }); return; }
  try {
    const feito = await desligarPeloLinkDoEmail(token);
    if (!feito) { res.status(400).json({ error: LINK_DESLIGAR_INVALIDO }); return; }
    res.json({ success: true, email: feito.email });
  } catch (err) {
    req.log.error({ err }, "[2fa] falha ao desligar a verificação pelo link");
    res.status(503).json({ error: "Não consegui desligar agora. Tente de novo em instantes." });
  }
});

// A sessão e a resposta do login — a mesma para quem entra só com a senha e
// para quem passou pela verificação em duas etapas.
async function concluirLogin(
  req: import("express").Request, res: import("express").Response,
  user: typeof usersTable.$inferSelect, detalhes: string, recuperacaoRestante: number | null = null,
): Promise<void> {
  try {
    await db.insert(auditLogsTable).values({
      operador: user.name,
      evento: "LOGIN",
      detalhes,
      // O login do Master Admin é da auditoria da plataforma; o das empresas não.
      plataforma: user.role === "admin",
    });
  } catch (err) {
    // Log de auditoria não deve impedir o login — apenas registra a falha.
    req.log.error({ err }, "Falha ao gravar log de auditoria no login");
  }

  let token: string;
  try {
    token = await issueToken({
      userId: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    });
  } catch (err) {
    req.log.error({ err }, "Falha ao criar a sessão no login");
    res.status(503).json({
      error: `Não foi possível criar a sessão. ${dbErrorMessage(err)}`,
    });
    return;
  }

  // As três leituras da resposta saem juntas (cada uma é um vaivém ao banco).
  const [modulos, doisFatores, bancoDeProducao] = await Promise.all([
    modulosDoUsuario(user.id, user.role, user.companyId),
    doisFatoresAtiva(user.id).catch(() => true),
    bancoDeProducaoVistoDaqui(req),
  ]);
  res.json({
    success: true,
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      company: user.company,
      companyId: user.companyId,
      photoUrl: user.photoUrl,
      modulos,
      // Alguém redefiniu a senha pedindo que a pessoa crie a dela: a tela abre
      // "Crie a sua senha" antes de qualquer outra coisa.
      trocarSenha: user.trocarSenha === true,
      // O Master Admin sem verificação em duas etapas: a tela pede para ativar
      // antes de qualquer outra coisa (e a porta em routes/index.ts recusa o resto).
      exige2fa: exigeDoisFatores(user.role, doisFatores),
      // Entrou com um código de recuperação: a tela avisa quantos restam.
      recuperacaoRestante,
      // JOE aberto no computador ligado ao banco do site (lib/ambiente.ts).
      bancoDeProducao,
    },
  });
}

// Cadastro público: alguém contrata o JOE. Nasce uma EMPRESA nova e essa pessoa
// entra como diretor dela, num portal zerado — é a porta de entrada da licença.
router.post("/signup", async (req, res): Promise<void> => {
  const name = String(req.body?.name ?? "").trim();
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const password = String(req.body?.password ?? "");
  const company = String(req.body?.company ?? "").trim();
  // O CNPJ (melhorias-50): obrigatório, com o dígito conferido (aceita o CNPJ com letras).
  const cnpj = limparDocumento(req.body?.cnpj);
  // O WhatsApp é opcional: é por ele que chegam as dicas do teste grátis.
  const telefone = String(req.body?.phone ?? "").replace(/[^\d+()\s-]/g, "").trim().slice(0, 25) || null;

  if (!name || !email || !password) {
    res.status(400).json({ error: "Nome, e-mail e senha são obrigatórios." });
    return;
  }
  if (!company) {
    res.status(400).json({ error: "Informe o nome da empresa." });
    return;
  }
  if (!cnpj) {
    res.status(400).json({ error: "Informe o CNPJ da empresa." });
    return;
  }
  if (cnpj.length !== 14 || !cnpjValido(cnpj)) {
    res.status(400).json({ error: "CNPJ inválido. Confira os 14 caracteres." });
    return;
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    res.status(400).json({ error: "Informe um e-mail válido." });
    return;
  }
  if (password.length < 6) {
    res.status(400).json({ error: "A senha deve ter pelo menos 6 caracteres." });
    return;
  }
  if (!isDatabaseConfigured) {
    res.status(503).json({ error: "Banco de dados não configurado. Tente novamente mais tarde." });
    return;
  }

  let dup;
  try {
    [dup] = await db.select().from(usersTable).where(eq(usersTable.email, email));
  } catch (err) {
    req.log.error({ err }, "Falha ao verificar e-mail no cadastro");
    res.status(503).json({ error: `Não foi possível concluir o cadastro. ${dbErrorMessage(err)}` });
    return;
  }
  if (dup) {
    res.status(409).json({ error: "Já existe uma conta com este e-mail. Faça login." });
    return;
  }
  // Uma empresa por CNPJ: quem é da mesma empresa entra pelo convite do diretor dela.
  try {
    if (await cnpjEmUso(cnpj)) {
      res.status(409).json({ error: "Este CNPJ já tem uma empresa no JOE. Peça ao diretor dela um convite para entrar na equipe." });
      return;
    }
  } catch (err) {
    req.log.error({ err }, "Falha ao conferir o CNPJ no cadastro");
    res.status(503).json({ error: `Não foi possível concluir o cadastro. ${dbErrorMessage(err)}` });
    return;
  }

  // ── O portal zerado ──
  //
  // Quem se cadastra está contratando uma licença: nasce uma EMPRESA nova, e
  // essa pessoa é o diretor dela. Duas mudanças aqui, e as duas importam:
  //
  //  · A empresa é criada na hora. Antes desta linha, o usuário nascia sem
  //    empresa nenhuma — e como toda consulta filtra por ela, o cliente entrava
  //    num app que não mostrava nada, até o próximo arranque do servidor
  //    completar o vínculo. Um cliente novo com a tela vazia no primeiro
  //    minuto não volta para conferir no dia seguinte.
  //
  //  · O papel é "diretor", não "vendedor" nem "gestor". Quem contrata é o dono
  //    da conta: precisa montar a própria equipe e mexer no plano e nas
  //    configurações da empresa que acabou de assinar. Nascer como vendedor o
  //    deixaria sem nada disso; como gestor, sem o plano e as configurações.
  // melhorias-100: a categoria (o ramo) já no cadastro, pelo CNAE do CNPJ na Receita — a mesma consulta que a
  // tela acabou de fazer, guardada em memória. A pessoa não escolhe: sem CNAE que bata, "Comércio e serviços em
  // geral"; o Master Admin troca no Command Center.
  const ramo = await ramoDoCadastroPeloCnpj(cnpj);
  let empresa;
  try {
    [empresa] = await db
      .insert(companiesTable)
      // Usa o Gratuito na hora; o teste do Pro espera o Master Admin liberar (lib/liberacao.ts).
      .values({ nome: company, cnpj, ramo, liberacao: "pendente", liberacaoPedidaEm: new Date() })
      .returning();
  } catch (err) {
    req.log.error({ err }, "Falha ao criar a empresa no cadastro");
    res.status(503).json({ error: `Não foi possível criar a conta. ${dbErrorMessage(err)}` });
    return;
  }

  let created;
  try {
    [created] = await db
      .insert(usersTable)
      .values({
        name, email, company, password: await hashPassword(password),
        role: "diretor", companyId: empresa.id, phone: telefone,
        // A caixa "Li e aceito os Termos de Uso e a Política de Privacidade".
        // Sem ela (um cliente antigo da API), o JOE pede o aceite na entrada.
        ...(req.body?.aceite === true ? { termosVersao: DOCUMENTOS.versao, termosAceitosEm: new Date() } : {}),
      })
      .returning();
  } catch (err) {
    req.log.error({ err }, "Falha ao criar a conta no cadastro");
    // A empresa recém-criada ficaria órfã, aparecendo na sua lista de
    // assinantes como um cliente que nunca existiu.
    try { await db.delete(companiesTable).where(eq(companiesTable.id, empresa.id)); } catch {}
    res.status(503).json({ error: `Não foi possível criar a conta. ${dbErrorMessage(err)}` });
    return;
  }

  try {
    await db.update(companiesTable).set({ fundadorId: created.id }).where(eq(companiesTable.id, empresa.id));
  } catch (err) {
    req.log.warn({ err }, "Empresa criada sem registrar o fundador");
  }
  // Veio da demonstração sem cadastro: conta para o Command Center ver quantas viram cliente.
  if (req.body?.demonstracao) {
    await marcarCadastroDaDemonstracao(req.body.demonstracao, empresa.id)
      .catch((err) => req.log.warn({ err }, "Cadastro sem a marca da demonstração"));
  }

  // O teste do Pro não começa mais sozinho (melhorias-50): o cadastro chega ao
  // Master Admin (Command Center, WhatsApp dos alertas e e-mail) e ele libera.
  // Enquanto isso, a empresa usa o Gratuito. O aviso não segura a resposta.
  const teste = null;
  void avisarCadastroNovo({ empresa: company, cnpj, nome: created.name, email: created.email, telefone })
    .catch((err) => req.log.warn({ err }, "Cadastro sem o aviso ao Master Admin"));

  try {
    await db.insert(auditLogsTable).values({
      operador: created.name,
      evento: "USER_SIGNUP",
      detalhes: `Autocadastro: ${created.email} (${created.role}) · CNPJ ${cnpj} · usa o Gratuito; o teste do Pro espera a liberação do Master Admin${created.termosVersao ? ` · aceitou os Termos de Uso e a Política de Privacidade (versão de ${DOCUMENTOS.vigencia}) do endereço ${ipDoPedido({ remoto: req.socket?.remoteAddress ?? null, encaminhado: req.headers["x-forwarded-for"] }) ?? "?"}` : ""}`,
      // Uma empresa nova é notícia da plataforma (Command Center › Auditoria).
      plataforma: true, empresaId: empresa.id,
    });
  } catch (err) {
    req.log.error({ err }, "Falha ao gravar auditoria do cadastro");
  }

  let token: string;
  try {
    token = await issueToken({
      userId: created.id,
      name: created.name,
      email: created.email,
      role: created.role,
    });
  } catch (err) {
    req.log.error({ err }, "Falha ao criar a sessão no cadastro");
    res.status(503).json({
      error: `Conta criada, mas não foi possível iniciar a sessão. Faça login. ${dbErrorMessage(err)}`,
    });
    return;
  }

  res.status(201).json({
    success: true,
    token,
    user: {
      id: created.id,
      name: created.name,
      email: created.email,
      role: created.role,
      company: created.company,
      companyId: created.companyId,
      photoUrl: created.photoUrl,
      modulos: await modulosDoUsuario(created.id, created.role, created.companyId),
    },
    teste,
    // O teste do Pro espera a liberação do Master Admin (a tela diz isso no lugar da data do teste).
    liberacao: "pendente",
  });
});

// Revalida o token existente após um refresh de página e devolve os dados
// atuais do usuário (papel e foto lidos do banco, para refletir mudanças que o
// admin tenha feito no nível de acesso).
router.get("/me", requireAuth, async (req, res): Promise<void> => {
  const sess = req.user!;
  try {
    // O que não depende do cadastro sai junto com ele (cada leitura é um vaivém
    // ao banco): o vínculo e a verificação em duas etapas usam o id, o e-mail e
    // o papel da sessão — lidos de `users` nesta mesma requisição (getSession).
    const [[u], vinculo, doisFatores, bancoDeProducao, pausas] = await Promise.all([
      db.select().from(usersTable).where(eq(usersTable.id, sess.userId)),
      vinculoParaTela(sess.userId, sess.email, sess.role),
      doisFatoresAtiva(sess.userId).catch(() => true),
      bancoDeProducaoVistoDaqui(req),
      pausasParaTela(),
    ]);
    if (!u) {
      res.status(401).json({ error: "Conta não encontrada. Faça login novamente." });
      return;
    }
    const demonstracao = await demonstracaoDaEmpresa(u.companyId).catch(() => null);
    // `modulos` vem junto para o menu ser montado pela MESMA decisão que
    // atende as rotas. Antes, a lista de abas era fixa no HTML: bastava alguém
    // mudar uma regra no servidor para o menu passar a mostrar uma tela que dá
    // 403 ao abrir — ou a esconder uma que a pessoa podia usar. Uma fonte só.
    res.json({
      user: {
        id: u.id, name: u.name, email: u.email, role: u.role,
        company: u.company, photoUrl: u.photoUrl,
        // O WhatsApp do cadastro: preenche o celular da assinatura (upgrade em um clique).
        telefone: u.phone ?? null,
        // A EMPRESA do usuário. Sem ela o navegador não conseguia distinguir
        // "a minha empresa" das outras na lista de portais — ele só tinha o id
        // do USUÁRIO, e comparava um contra o outro. Dimensões diferentes: a
        // própria empresa aparecia duas vezes no seletor.
        companyId: u.companyId,
        modulos: await modulosDoUsuario(u.id, u.role, u.companyId),
        // Se o login está ligado a um cadastro da Equipe. Quando não está, a
        // tela mostra um vazio com conserto ("peça ao gestor") em vez do convite
        // para cadastrar o primeiro negócio — que nunca apareceria para ele.
        vinculo,
        trocarSenha: u.trocarSenha === true,
        // Master Admin sem verificação em duas etapas: a tela pede para ativar já.
        exige2fa: exigeDoisFatores(u.role, doisFatores),
        // JOE aberto no computador (localhost) ligado ao banco do site: a tela
        // avisa em vermelho que tudo aqui vale para os clientes (lib/ambiente.ts).
        bancoDeProducao,
        // Os módulos pausados pelo Command Center: a tela tira as abas e avisa.
        pausas,
        // A demonstração sem cadastro: até quando ela vive (a faixa e o convite ao cadastro).
        demonstracao: demonstracao?.toISOString() ?? null,
        // Os Termos de Uso e a Política de Privacidade: o diretor aceita a versão atual antes de seguir.
        termos: { versao: DOCUMENTOS.versao, vigencia: DOCUMENTOS.vigencia, exige: precisaAceitar({ papel: u.role, versaoAceita: u.termosVersao, demonstracao: !!demonstracao }) },
      },
    });
  } catch (err) {
    req.log.error({ err }, "Falha ao carregar o usuário em /me");
    res.status(503).json({ error: "Não foi possível carregar seus dados. Tente novamente." });
  }
});

// O aceite dos Termos de Uso e da Política de Privacidade, na entrada: a conta
// de antes dos documentos, ou uma versão nova deles (lib/documentos-legais.ts).
// Fica na conta (versão e quando) e na auditoria da empresa, com o endereço.
router.post("/me/termos", requireAuth, async (req, res): Promise<void> => {
  const sess = req.user!;
  if (req.body?.aceite !== true) { res.status(400).json({ error: "Marque que leu e aceita os Termos de Uso e a Política de Privacidade." }); return; }
  try {
    const [u] = await db.update(usersTable).set({ termosVersao: DOCUMENTOS.versao, termosAceitosEm: new Date() })
      .where(eq(usersTable.id, sess.userId))
      .returning({ empresa: usersTable.companyId, nome: usersTable.name, email: usersTable.email });
    if (!u) { res.status(401).json({ error: "Conta não encontrada. Faça login novamente." }); return; }
    const ip = ipDoPedido({ remoto: req.socket?.remoteAddress ?? null, encaminhado: req.headers["x-forwarded-for"] }) ?? "?";
    await db.insert(auditLogsTable).values({
      ownerId: u.empresa ?? null, operador: u.nome, evento: "TERMOS_ACEITOS",
      detalhes: `${u.nome} (${u.email}) aceitou os Termos de Uso e a Política de Privacidade (versão de ${DOCUMENTOS.vigencia}) do endereço ${ip}.`,
    });
    res.json({ ok: true, versao: DOCUMENTOS.versao });
  } catch (err) {
    req.log.error({ err }, "Falha ao registrar o aceite dos termos");
    res.status(503).json({ error: "Não consegui registrar o aceite agora. Tente de novo em instantes." });
  }
});

// Cada usuário atualiza a própria foto de perfil. A imagem chega como data URL
// (base64) e é guardada no banco, sobrevivendo a republicações na Hostinger.
router.put("/me/photo", requireAuth, async (req, res): Promise<void> => {
  const sess = req.user!;
  if (await barradoNaDemonstracao(sess.userId, res)) return;
  const photo = req.body?.photo;

  if (photo !== null && photo !== undefined && typeof photo !== "string") {
    res.status(400).json({ error: "Formato de foto inválido." });
    return;
  }
  const value = typeof photo === "string" && photo.length > 0 ? photo : null;
  if (value !== null) {
    if (!value.startsWith("data:image/")) {
      res.status(400).json({ error: "Envie um arquivo de imagem válido." });
      return;
    }
    if (value.length > 1_500_000) {
      res.status(400).json({ error: "Imagem muito grande. Escolha uma foto menor." });
      return;
    }
  }

  try {
    const [u] = await db
      .update(usersTable)
      .set({ photoUrl: value })
      .where(eq(usersTable.id, sess.userId))
      .returning();
    if (!u) {
      res.status(404).json({ error: "Usuário não encontrado." });
      return;
    }
    res.json({ user: { id: u.id, name: u.name, email: u.email, role: u.role, photoUrl: u.photoUrl } });
  } catch (err) {
    req.log.error({ err }, "Falha ao salvar a foto de perfil");
    res.status(503).json({ error: `Não foi possível salvar a foto. ${dbErrorMessage(err)}` });
  }
});

// Cada usuário troca a própria senha — exige a senha atual como prova de
// posse da conta (ninguém, nem um token roubado sem a senha, troca a senha
// sem sabê-la). Segue o mesmo padrão de auto-serviço de /me/photo.
router.put("/me/password", requireAuth, async (req, res): Promise<void> => {
  const sess = req.user!;
  if (await barradoNaDemonstracao(sess.userId, res)) return;
  const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
  const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";

  if (!currentPassword || !newPassword) {
    res.status(400).json({ error: "Informe a senha atual e a nova senha." });
    return;
  }
  if (newPassword.length < 6) {
    res.status(400).json({ error: "A nova senha deve ter pelo menos 6 caracteres." });
    return;
  }
  if (currentPassword === newPassword) {
    res.status(400).json({ error: "A nova senha precisa ser diferente da atual." });
    return;
  }

  try {
    const [u] = await db.select().from(usersTable).where(eq(usersTable.id, sess.userId));
    if (!u) {
      res.status(404).json({ error: "Usuário não encontrado." });
      return;
    }
    if (!(await verifyPassword(currentPassword, u.password))) {
      res.status(401).json({ error: "Senha atual incorreta." });
      return;
    }

    // Trocar a senha aqui é exatamente o que a marca de "crie a sua senha"
    // pede, então ela se desliga junto.
    await db.update(usersTable)
      .set({ password: await hashPassword(newPassword), trocarSenha: false, resetTokenHash: null, resetExpiraEm: null })
      .where(eq(usersTable.id, u.id));

    try {
      await db.insert(auditLogsTable).values({
        operador: u.name,
        evento: "PASSWORD_CHANGE",
        detalhes: `Senha alterada pelo próprio usuário: ${u.email}`,
      });
    } catch (err) {
      req.log.error({ err }, "Falha ao gravar auditoria da troca de senha");
    }

    res.json({ success: true });
  } catch (err) {
    req.log.error({ err }, "Falha ao trocar a senha");
    res.status(503).json({ error: `Não foi possível trocar a senha agora. ${dbErrorMessage(err)}` });
  }
});

// ── Esqueci minha senha ────────────────────────────────────────────
//
// Duas rotas públicas (o login ainda não aconteceu). As regras — resposta
// igual exista ou não a conta, token só em hash, endereço do link fora do
// alcance do navegador, contas de sistema de fora — estão explicadas em
// lib/esqueci-senha.ts.
const pedidosPorEmail = new Limitador(3, 15 * 60_000);
const pedidosNoTotal = new Limitador(30, 10 * 60_000);

// O e-mail sai pela conta da PLATAFORMA (lib/email-plataforma.ts).

// Sem e-mail, o pedido não pode morrer em silêncio: vira um chamado na central
// de suporte, na empresa da pessoa, para quem pode redefinir a senha dela
// (o diretor ou o gestor da empresa, ou você). Um por pessoa por dia.
async function abrirChamadoDeSenha(u: typeof usersTable.$inferSelect, motivo: string): Promise<void> {
  const assunto = "Pedido de senha nova";
  const [aberto] = await db
    .select({ id: supportTicketsTable.id })
    .from(supportTicketsTable)
    .where(and(
      eq(supportTicketsTable.assunto, assunto),
      eq(supportTicketsTable.autorEmail, u.email),
      ne(supportTicketsTable.status, "resolvido"),
      gt(supportTicketsTable.createdAt, new Date(Date.now() - 24 * 3600_000)),
    ))
    .limit(1);
  if (aberto) return;
  await db.insert(supportTicketsTable).values({
    ownerId: u.companyId ?? null,
    assunto,
    mensagem:
      `${u.name} (${u.email}) clicou em "Esqueci minha senha", mas o JOE não conseguiu mandar o e-mail com o link (${motivo}). ` +
      "Redefina a senha em Usuários & Acessos, no botão de chave, e envie o acesso para a pessoa.",
    categoria: "acesso",
    prioridade: "alta",
    autor: "JOE",
    autorEmail: u.email,
  });
}

async function processarPedidoDeSenha(email: string, base: string): Promise<void> {
  // Dois usuários com o mesmo e-mail em caixas diferentes (dado antigo): não
  // escolho por ninguém.
  const achados = await db.select().from(usersTable).where(sql`lower(${usersTable.email}) = ${email}`).limit(2);
  if (achados.length !== 1) return;
  const u = achados[0]!;
  const auditar = (resultado: Parameters<typeof textoDoPedido>[1]) =>
    db.insert(auditLogsTable).values({
      ownerId: u.companyId ?? null, operador: "JOE", evento: "PASSWORD_RESET_REQUEST", detalhes: textoDoPedido(u.email, resultado),
    });
  if (ehEmailDeSistema(u.email)) {
    await auditar("sistema");
    return;
  }
  const { token, hash } = novoToken();
  await db.update(usersTable).set({ resetTokenHash: hash, resetExpiraEm: validoAte(new Date()) }).where(eq(usersTable.id, u.id));
  const conteudo = emailDeRedefinicao({ nome: u.name, email: u.email, link: linkDeRedefinicao(base, token) });
  try {
    await enviarPelaPlataforma({ to: [u.email], ...conteudo });
    await auditar("enviado");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const semEmail = /não configurado/i.test(msg);
    await abrirChamadoDeSenha(u, semEmail ? "o envio de e-mail do JOE não está configurado" : msg.slice(0, 200));
    await auditar(semEmail ? "sem-email" : "falhou");
  }
}

router.post("/senha/esqueci", async (req, res): Promise<void> => {
  const email = normalizarEmail(req.body?.email);
  if (!email) {
    res.status(400).json({ error: "Digite o e-mail da sua conta." });
    return;
  }
  if (!isDatabaseConfigured) {
    res.status(503).json({ error: "Banco de dados não configurado." });
    return;
  }
  // O limite conta pedidos, exista ou não a conta: não entrega nada.
  if (!pedidosPorEmail.permite(email) || !pedidosNoTotal.permite("*")) {
    res.status(429).json({ error: MUITOS_PEDIDOS });
    return;
  }
  // A resposta sai ANTES do trabalho: esperar pelo e-mail deixaria o tempo de
  // resposta contar se a conta existe.
  res.json({ success: true, mensagem: RESPOSTA_GENERICA });
  // melhorias-84: pedido feito no endereço da empresa (subdomínio ou domínio próprio): o link volta para ele.
  const doEndereco = await marcaDoHost(req.get("host")).catch(() => null);
  const base = doEndereco ? `https://${doEndereco.host}` : enderecoDoLink({ appUrl: process.env.APP_URL, host: req.get("host"), protocolo: req.protocol });
  try {
    await processarPedidoDeSenha(email, base);
  } catch (err) {
    req.log.error({ err }, "Falha ao processar um pedido de senha nova");
  }
});

router.post("/senha/redefinir", async (req, res): Promise<void> => {
  const token = req.body?.token;
  if (!tokenComFormatoValido(token)) {
    res.status(400).json({ error: LINK_INVALIDO });
    return;
  }
  const lido = lerPedidoDeRedefinicao({ modo: "definir", senha: req.body?.senha });
  if (!lido.ok) {
    res.status(400).json({ error: lido.erro });
    return;
  }
  const hash = hashDoToken(token);
  try {
    const feito = await db.transaction(async (tx) => {
      const [u] = await tx
        .select()
        .from(usersTable)
        .where(and(eq(usersTable.resetTokenHash, hash), gt(usersTable.resetExpiraEm, new Date())))
        .limit(1);
      if (!u) return null;
      // O "AND reset_token_hash = hash" garante o uso único mesmo com dois
      // cliques ao mesmo tempo: só um deles acha a linha ainda com o token.
      const trocou = await tx
        .update(usersTable)
        .set({
          password: await hashPassword(lido.pedido.senha!), resetTokenHash: null, resetExpiraEm: null, trocarSenha: false,
          // Quem ainda não tinha aceitado o convite e preferiu "Esqueci minha
          // senha" também ativou a conta: o convite deixa de esperar.
          conviteTokenHash: null, conviteExpiraEm: null,
        })
        .where(and(eq(usersTable.id, u.id), eq(usersTable.resetTokenHash, hash)))
        .returning({ id: usersTable.id });
      if (trocou.length !== 1) return null;
      const caiu = await tx.delete(sessionsTable).where(eq(sessionsTable.userId, u.id)).returning({ userId: sessionsTable.userId });
      await tx.insert(auditLogsTable).values({
        ownerId: u.companyId ?? null,
        operador: u.name,
        evento: "PASSWORD_RESET_LINK",
        detalhes: `Senha criada pelo link do e-mail: ${u.email} (${caiu.length === 1 ? "1 sessão encerrada" : `${caiu.length} sessões encerradas`})`,
      });
      return { email: u.email };
    });
    if (!feito) {
      res.status(400).json({ error: LINK_INVALIDO });
      return;
    }
    res.json({ success: true, email: feito.email });
  } catch (err) {
    req.log.error({ err }, "Falha ao criar a senha pelo link");
    res.status(503).json({ error: "Não foi possível salvar a senha agora. Tente de novo em instantes." });
  }
});

// ── O convite ──────────────────────────────────────────────────────
//
// Duas rotas públicas, como as do "Esqueci minha senha": quem chega por elas
// ainda não tem senha. As regras (token só em hash, no fragmento do link, 48h,
// uso único) estão em lib/convite.ts.
//
// POST e não GET, inclusive para LER o convite: o token viaja no corpo, que não
// entra em log de acesso, e não numa URL.
const convitesPorOrigem = new Limitador(30, 10 * 60_000);
const convitesNoTotal = new Limitador(600, 10 * 60_000);

function limiteDeConvite(req: { ip?: string }): boolean {
  return convitesPorOrigem.permite(req.ip ?? "?") && convitesNoTotal.permite("*");
}

async function conviteValido(token: string) {
  const [linha] = await db
    .select({ u: usersTable, empresa: companiesTable.nome })
    .from(usersTable)
    .leftJoin(companiesTable, eq(companiesTable.id, usersTable.companyId))
    .where(and(eq(usersTable.conviteTokenHash, hashDoToken(token)), gt(usersTable.conviteExpiraEm, new Date())))
    .limit(1);
  return linha ?? null;
}

// POST /convite/abrir — quem é a pessoa do convite, para a tela saudá-la pelo
// nome e dizer em qual empresa ela vai entrar. Não gasta o convite.
router.post("/convite/abrir", async (req, res): Promise<void> => {
  const token = req.body?.token;
  if (!tokenComFormatoValido(token)) { res.status(400).json({ error: CONVITE_INVALIDO }); return; }
  if (!limiteDeConvite(req)) { res.status(429).json({ error: MUITOS_PEDIDOS }); return; }
  if (!isDatabaseConfigured) { res.status(503).json({ error: "Banco de dados não configurado." }); return; }
  try {
    const achado = await conviteValido(token);
    if (!achado) { res.status(400).json({ error: CONVITE_INVALIDO }); return; }
    const { u, empresa } = achado;
    res.json({
      nome: u.name,
      email: u.email,
      empresa: empresa ?? u.company ?? "",
      papel: u.role,
      papelNome: NOME_DO_PAPEL[u.role as keyof typeof NOME_DO_PAPEL] ?? u.role,
      expiraEm: u.conviteExpiraEm,
    });
  } catch (err) {
    req.log.error({ err }, "Falha ao ler um convite");
    res.status(503).json({ error: "Não foi possível abrir o convite agora. Tente de novo em instantes." });
  }
});

// POST /convite/aceitar — a pessoa cria a senha dela, o convite é gasto e ela
// já sai daqui logada, direto no portal da empresa dela.
router.post("/convite/aceitar", async (req, res): Promise<void> => {
  const token = req.body?.token;
  if (!tokenComFormatoValido(token)) { res.status(400).json({ error: CONVITE_INVALIDO }); return; }
  const senha = lerSenhaDoConvite(req.body?.senha);
  if (!senha.ok) { res.status(400).json({ error: senha.erro }); return; }
  if (!limiteDeConvite(req)) { res.status(429).json({ error: MUITOS_PEDIDOS }); return; }
  if (!isDatabaseConfigured) { res.status(503).json({ error: "Banco de dados não configurado." }); return; }

  const hash = hashDoToken(token);
  let user: typeof usersTable.$inferSelect | null = null;
  try {
    user = await db.transaction(async (tx) => {
      const [u] = await tx
        .select()
        .from(usersTable)
        .where(and(eq(usersTable.conviteTokenHash, hash), gt(usersTable.conviteExpiraEm, new Date())))
        .limit(1);
      if (!u) return null;
      // O "AND convite_token_hash = hash" garante o uso único mesmo com dois
      // cliques ao mesmo tempo: só um deles acha a linha ainda com o token.
      const [ativado] = await tx
        .update(usersTable)
        .set({
          password: await hashPassword(senha.senha),
          conviteTokenHash: null, conviteExpiraEm: null,
          resetTokenHash: null, resetExpiraEm: null, trocarSenha: false,
          // "Ao ativar seu acesso, você concorda com os Termos de Uso e a Política de Privacidade."
          termosVersao: DOCUMENTOS.versao, termosAceitosEm: new Date(),
        })
        .where(and(eq(usersTable.id, u.id), eq(usersTable.conviteTokenHash, hash)))
        .returning();
      if (!ativado) return null;
      await tx.delete(sessionsTable).where(eq(sessionsTable.userId, u.id));
      await tx.insert(auditLogsTable).values({
        ownerId: u.companyId ?? null,
        operador: u.name,
        evento: "CONVITE_ACEITO",
        detalhes: `Convite aceito: ${u.email} (${u.role}) criou a própria senha e aceitou os Termos de Uso e a Política de Privacidade (versão de ${DOCUMENTOS.vigencia})`,
      });
      return ativado;
    });
  } catch (err) {
    req.log.error({ err }, "Falha ao aceitar um convite");
    res.status(503).json({ error: "Não foi possível ativar o acesso agora. Tente de novo em instantes." });
    return;
  }
  if (!user) { res.status(400).json({ error: CONVITE_INVALIDO }); return; }

  // Conta com verificação em duas etapas não entra sem o código: a senha está
  // criada, e o login comum pede o resto.
  if (await doisFatoresAtiva(user.id).catch(() => true)) { res.json({ success: true, token: null, email: user.email }); return; }

  let sessao: string;
  try {
    sessao = await issueToken({ userId: user.id, name: user.name, email: user.email, role: user.role });
  } catch (err) {
    // A senha já está criada: o pior caso é a pessoa entrar pelo login comum.
    req.log.error({ err }, "Falha ao abrir a sessão depois do convite");
    res.json({ success: true, token: null, email: user.email });
    return;
  }
  res.json({
    success: true,
    token: sessao,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      company: user.company,
      companyId: user.companyId,
      photoUrl: user.photoUrl,
      modulos: await modulosDoUsuario(user.id, user.role, user.companyId),
      trocarSenha: false,
    },
  });
});

// Invalida a sessão no servidor para que o token não possa ser reutilizado.
router.post("/logout", requireAuth, async (req, res): Promise<void> => {
  const header = req.headers.authorization;
  const token = header && header.startsWith("Bearer ") ? header.slice(7).trim() : null;
  if (token) {
    try {
      await revokeToken(token);
    } catch (err) {
      req.log.error({ err }, "Falha ao revogar a sessão no logout");
    }
  }
  res.json({ success: true });
});

export default router;
