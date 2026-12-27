import { Router, type IRouter } from "express";
import { and, asc, eq, ne, sql, isNull } from "drizzle-orm";
import { db, companiesTable, assinaturasTable, usersTable } from "@workspace/db";
import { exigePlataforma, ownerId, veTodasAsEmpresas } from "../lib/tenant";
import { esquecerLicenca, STATUS_ATIVA, STATUS_SUSPENSA } from "../lib/licenca";
import { criarDemo, removerDemo, statusDemo, ehLoginDeDemo } from "../lib/demo";
import { issueToken } from "../lib/auth";
import { auditarPlataforma } from "../lib/auditoria-plataforma";

// ── As colunas das subconsultas vão QUALIFICADAS, e isso não é estilo ──────
//
// Numa consulta de uma tabela só, o Drizzle escreve as colunas sem o nome da
// tabela. `${usersTable.companyId} = ${companiesTable.id}` virava
//     (SELECT COUNT(*) FROM "users" WHERE "company_id" = "id")
// e, dentro da subconsulta, "id" é o id do USUÁRIO — a mais próxima. A conta
// deixava de ser "pessoas desta empresa" e passava a ser "usuários cuja empresa
// tem o mesmo número que eles", igual em todas as linhas. Era o "Pessoas" da
// tela de Assinantes mostrando o mesmo número para todo mundo.
//
// Escrito à mão, com apelido e tabela, não há o que o Postgres adivinhar.
const PESSOAS_DA_EMPRESA = sql<number>`(SELECT COUNT(*)::int FROM "users" u WHERE u."company_id" = "companies"."id")`;
const NOME_DO_FUNDADOR = sql<string>`(SELECT u."name" FROM "users" u WHERE u."id" = "companies"."fundador_id")`;
const EMAIL_DO_FUNDADOR = sql<string>`(SELECT u."email" FROM "users" u WHERE u."id" = "companies"."fundador_id")`;

// ─────────────────────────────────────────────────────────────────────────────
// As empresas assinantes
//
// Uma rota de leitura e nada mais: "quais empresas eu posso abrir?". Para
// quase todo mundo a resposta é uma só — a dele. Só o dono da plataforma tem
// uma lista, e é o que alimenta o seletor no alto da tela quando ele precisa
// entrar na conta de um cliente para dar suporte.
//
// ESTA LISTA NÃO É A TRAVA. Quem barra é o attachOwner, a cada requisição.
// Adulterar a resposta daqui no navegador, ou escrever um id direto no
// localStorage, não abre empresa nenhuma: o servidor devolve os dados da
// empresa de quem pediu, não da que foi pedida.
// ─────────────────────────────────────────────────────────────────────────────

const router: IRouter = Router();

// GET /portals — as empresas que quem está logado pode abrir.
router.get("/portals", async (req, res): Promise<void> => {
  const minha = ownerId(req);

  if (!veTodasAsEmpresas(req)) {
    // Um cliente vê só a empresa dele. Nem o nome de outra passa por aqui —
    // saber quem mais usa o JOE já é informação que não lhe pertence.
    //
    // O admin DENTRO da empresa de um cliente também cai aqui, e recebe só a
    // empresa visitada: é o que um gestor dela veria. A lista inteira volta
    // quando ele volta ao próprio portal (o "Voltar ao meu" não depende desta
    // lista — ele só apaga o portal escolhido).
    try {
      const [c] = await db
        .select({ id: companiesTable.id, name: companiesTable.nome, status: companiesTable.status })
        .from(companiesTable)
        .where(eq(companiesTable.id, minha))
        .limit(1);
      // Visitando, o e-mail ao lado do nome seria o SEU, colado na empresa do
      // cliente no seletor — como se você fosse de lá.
      const email = req.visitandoPortal ? "" : (req.user?.email ?? "");
      res.json(c ? [{ ...c, email, role: req.user?.role ?? "" }] : []);
    } catch {
      res.json([]);
    }
    return;
  }

  // O dono da plataforma: a lista das assinantes, com o tamanho de cada uma.
  // A contagem de usuários vem junto porque é o que distingue uma conta viva de
  // um cadastro que nunca saiu do lugar — e é a primeira coisa que se quer
  // saber ao olhar a carteira de clientes.
  // A MESMA forma do ramo de cima. Quando os dois ramos devolviam campos
  // diferentes, a tela montava o rótulo com `email` e `role` — que só existiam
  // num deles — e saía "Vertex Consultoria —", com um traço apontando para o
  // nada.
  const empresas = await db
    .select({
      id: companiesTable.id,
      name: companiesTable.nome,
      status: companiesTable.status,
      createdAt: companiesTable.createdAt,
      usuarios: PESSOAS_DA_EMPRESA,
      email: sql<string>`COALESCE(${EMAIL_DO_FUNDADOR}, '')`,
      role: sql<string>`''`,
    })
    .from(companiesTable)
    // As empresas de exemplo da demonstração sem cadastro não são portais de ninguém.
    .where(isNull(companiesTable.demonstracaoAte))
    .orderBy(asc(companiesTable.nome));

  res.json(empresas);
});

// ── Painel de assinantes (só o dono da plataforma) ─────────────────
//
// A sua visão do negócio: quem assinou, quantas pessoas usam, e o botão de
// suspender. Nenhum cliente chega aqui — a rota devolve 404 para quem não é
// admin, e a aba nem existe no menu deles. E nem VOCÊ chega aqui de dentro da
// empresa de um cliente: lá você é, para todos os efeitos, alguém daquela
// empresa (ver exigePlataforma em lib/tenant.ts).

router.get("/admin/empresas", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;

  // A Matriz (a sua empresa) não é assinante: é a casa de onde você administra
  // as outras. Listá-la aqui punha você na própria carteira de clientes, com o
  // seu nome na coluna "Contratou". Fora do Command Center ela também não
  // aparece: o seletor de portais já a mostra como "🏠 Command Center".
  const matriz = ownerId(req);
  const linhas = await db
    .select({
      id: companiesTable.id,
      nome: companiesTable.nome,
      status: companiesTable.status,
      obs: companiesTable.obs,
      criadaEm: companiesTable.createdAt,
      fundadorId: companiesTable.fundadorId,
      usuarios: PESSOAS_DA_EMPRESA,
      // Nome e e-mail de quem contratou: é com essa pessoa que você fala quando
      // precisa cobrar ou avisar algo, e procurá-la numa segunda tela toda vez
      // é atrito bobo numa tarefa que se faz com pressa.
      fundador: NOME_DO_FUNDADOR,
      email: EMAIL_DO_FUNDADOR,
    })
    .from(companiesTable)
    .where(and(ne(companiesTable.id, matriz), isNull(companiesTable.demonstracaoAte)))
    .orderBy(asc(companiesTable.nome));

  // A sua empresa fica fora da carteira, mas o nome dela também é seu para mudar.
  const [suaEmpresa] = await db.select({ id: companiesTable.id, nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, matriz)).limit(1);
  res.json({ empresas: linhas, matriz: suaEmpresa ?? null });
});

// ── O nome de uma empresa: só o Master Admin muda, de qualquer uma (inclusive a
// dele), quando quiser. O nome mora em companies.nome (o seletor de portais, o
// Command Center) e é repetido em users.company (o rodapé do menu de cada
// pessoa): os dois mudam juntos, numa transação.
const MAX_NOME_EMPRESA = 120;
router.put("/admin/empresas/:id/nome", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) { res.status(400).json({ error: "Empresa inválida." }); return; }
  const nome = String(req.body?.nome ?? "").replace(/\u0000/g, "").replace(/\s+/g, " ").trim();
  if (nome.length < 2) { res.status(400).json({ error: "Digite o nome da empresa (pelo menos 2 letras)." }); return; }
  if (nome.length > MAX_NOME_EMPRESA) { res.status(400).json({ error: `O nome passa de ${MAX_NOME_EMPRESA} caracteres.` }); return; }
  const [alvo] = await db.select({ id: companiesTable.id, nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, id)).limit(1);
  if (!alvo) { res.status(404).json({ error: "Empresa não encontrada." }); return; }
  if (alvo.nome === nome) { res.json({ id, nome, mudou: false }); return; }
  await db.transaction(async (tx) => {
    await tx.update(companiesTable).set({ nome }).where(eq(companiesTable.id, id));
    await tx.update(usersTable).set({ company: nome }).where(eq(usersTable.companyId, id));
  });
  await auditarPlataforma({ evento: "EMPRESA_RENOMEADA", operador: req.user?.name, empresaId: id, detalhes: `Empresa renomeada: ${alvo.nome} → ${nome}.` });
  res.json({ id, nome, mudou: true });
});

router.put("/admin/empresas/:id/status", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;

  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) { res.status(400).json({ error: "Empresa inválida." }); return; }

  const status = String(req.body?.status ?? "");
  if (status !== STATUS_ATIVA && status !== STATUS_SUSPENSA) {
    res.status(400).json({ error: "Status inválido." });
    return;
  }

  const [alvo] = await db.select().from(companiesTable).where(eq(companiesTable.id, id)).limit(1);
  if (!alvo) { res.status(404).json({ error: "Empresa não encontrada." }); return; }

  // Suspender a empresa de onde você mesmo trabalha trancaria você para fora da
  // tela que desfaz a suspensão. O admin atravessa a porta da licença, então na
  // prática não trancaria — mas depender disso é depender de um detalhe de
  // implementação para não se trancar fora de casa.
  if (status === STATUS_SUSPENSA && id === ownerId(req)) {
    res.status(400).json({ error: "Esta é a sua própria empresa." });
    return;
  }

  const obs = typeof req.body?.obs === "string" ? req.body.obs.trim().slice(0, 500) : alvo.obs;
  await db.transaction(async (tx) => {
    await tx.update(companiesTable).set({ status, obs }).where(eq(companiesTable.id, id));
    // A mão do Master Admin manda sobre a cobrança automática (lib/cobranca-banco.ts):
    //   · suspendeu à mão → um pagamento não desfaz esta suspensão;
    //   · reativou à mão uma empresa em atraso → a varredura não volta a
    //     suspender por este mesmo atraso (o "deixa usar até segunda").
    await tx.update(assinaturasTable)
      .set({ suspendeuEmpresa: status === STATUS_ATIVA })
      .where(status === STATUS_ATIVA
        ? and(eq(assinaturasTable.empresaId, id), eq(assinaturasTable.status, "atrasada"))
        : eq(assinaturasTable.empresaId, id));
  });

  // Vale na hora. Reativar é urgente para quem está esperando para voltar a
  // trabalhar — meio minuto de cache seria meio minuto de cliente parado
  // olhando um aviso de suspensão que já não vale.
  esquecerLicenca(id);
  // Command Center › Auditoria: quem suspendeu ou reativou, e por quê.
  if (alvo.status !== status) {
    await auditarPlataforma({
      evento: status === STATUS_SUSPENSA ? "EMPRESA_SUSPENSA" : "EMPRESA_REATIVADA", operador: req.user?.name, empresaId: id,
      detalhes: status === STATUS_SUSPENSA ? `${alvo.nome} suspensa à mão.${obs ? ` Motivo: ${obs}` : ""}` : `${alvo.nome} reativada à mão.`,
    });
  }

  req.log?.info?.({ admin: req.user!.userId, empresa: id, status }, "[licença] status alterado");
  res.json({ ok: true, status });
});

// ── Ambiente de demonstração ───────────────────────────────────────
//
// Um botão, e não um script de terminal, porque a pergunta "será que funciona
// mesmo?" se responde em dez segundos ou não se responde.

router.get("/admin/demo", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  res.json(await statusDemo());
});

router.post("/admin/demo", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const r = await criarDemo();
  req.log?.info?.({ admin: req.user!.userId, criado: r.criado }, "[demo] pedido de criação");
  res.json(r);
});

// Issue #11 (B9): o Master Admin entra num papel da demonstração sem senha nenhuma — e fica na auditoria.
router.post("/admin/demo/entrar", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  if (!ehLoginDeDemo(email)) { res.status(400).json({ error: "Só os logins da demonstração (@demo.joe) entram por aqui." }); return; }
  const [u] = await db.select({ id: usersTable.id, name: usersTable.name, email: usersTable.email, role: usersTable.role, companyId: usersTable.companyId })
    .from(usersTable).where(eq(usersTable.email, email)).limit(1);
  const [emp] = u?.companyId ? await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, u.companyId)).limit(1) : [];
  if (!u || !emp || !emp.nome.includes("(DEMO)")) { res.status(404).json({ error: "Login de demonstração não encontrado. Crie a demonstração de novo." }); return; }
  const token = await issueToken({ userId: u.id, name: u.name, email: u.email, role: u.role });
  await auditarPlataforma({ evento: "DEMO_ENTRAR_COMO", operador: req.user?.name ?? "Master Admin", empresaId: u.companyId!, detalhes: `Entrou na demonstração como ${u.email} (${u.role}).` });
  res.json({ token, nome: u.name, papel: u.role });
});

router.delete("/admin/demo", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  // Apaga só as empresas marcadas (DEMO). Nenhum DELETE roda sem esse filtro —
  // é a diferença entre limpar a demonstração e limpar a base de um cliente.
  const r = await removerDemo();
  req.log?.info?.({ admin: req.user!.userId, ...r }, "[demo] pedido de remoção");
  res.json(r);
});

export default router;
