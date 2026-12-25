import { randomBytes } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import {
  db, pool, companiesTable, usersTable, settingsTable, leadsTable, mktCampanhasTable, mktGastosTable,
  demonstracoesTable, demonstracaoApresentacoesTable, servicosConfigTable, servicosTable,
} from "@workspace/db";
import { ESTRUTURA_DA_DEMONSTRACAO, SERVICOS_DA_DEMONSTRACAO } from "./demonstracao-servicos";
import { hashPassword } from "./password";
import { issueToken } from "./auth";
import { semearDemonstracao } from "./demo";
import { semearModulos } from "./demonstracao-modulos";
import { noMes, receitaNoRitmo, repartir, datasRecorrentes } from "./demonstracao-tempo";
import { apagarEmpresa } from "./apagar-empresa";
import { getPlatformOwnerId } from "./tenant";
import { bater, falhou } from "./batimentos";
import { soNoDono } from "./processos";
import { Limitador } from "./esqueci-senha";
import { logger } from "./logger";
import { demonstracaoDaEmpresa, lembrarDemonstracao } from "./demonstracao-marca";
import {
  DEMONSTRACAO, NOME_DA_EMPRESA, NOME_DO_VISITANTE, vereditoDaDemonstracao, mensagemDoBarrado, mensagemDaIaEsgotada,
  vencimentoDaDemonstracao, emailDoVisitante, chaveValida, resumoDasDemonstracoes,
} from "./demonstracao-regras";

// ─────────────────────────────────────────────────────────────────────────────
// A demonstração sem cadastro (venda de licenças, item 3)
//
// O visitante clica em "Ver a demonstração" e, em dois segundos, está dentro de
// um JOE de verdade: uma empresa de exemplo SÓ DELE, com funil, equipe, agenda,
// produtos, marketing e financeiro, no plano Pro. Ele pode mexer em tudo o que
// fica dentro dela; o que sairia do JOE fica desligado (a porta abaixo e as
// regras em demonstracao-regras.ts).
//
// POR QUE UMA EMPRESA POR VISITANTE, E NÃO UMA SÓ PARA TODOS
//
// Numa empresa compartilhada, o que um visitante escreve o próximo lê — e uma
// vitrine pública onde qualquer um deixa texto para o seguinte vira mural de
// spam no primeiro robô. Uma por visitante, cada uma com a mesma parede que
// separa dois clientes (o owner_id), e ninguém vê o que o outro fez.
//
// O QUE A IMPEDE DE VIRAR LIXO
//
//   · ela vive 4 horas; a rotina daqui apaga a empresa INTEIRA no vencimento,
//     pelo mesmo apagar do Command Center (tabela por tabela, coberto por teste);
//   · a sessão do visitante vence junto com ela;
//   · fica fora do Command Center (não é cliente) e não recebe resumo semanal;
//   · teto por endereço de internet, teto de demonstrações abertas e teto de IA.
// ─────────────────────────────────────────────────────────────────────────────

const diasAtras = (d: number, agora: Date) => new Date(agora.getTime() - d * 86_400_000);
const slug = (s: string) => s.toLowerCase().normalize("NFD").replace(/[^a-z]/g, "");

// Negócios ganhos ao longo dos últimos meses: é o que dá curva ao Dashboard, ao
// Analytics, ao ranking e à Carteira. `mes` (melhorias-49): o ganho cai DENTRO do
// mês corrente, em qualquer dia em que a demonstração for aberta, e o valor dele
// sai da meta e do dia do mês (receitaNoRitmo) — o "ritmo do mês" do Dashboard
// fica perto de 100%, e não em 700% num começo de mês. Dois deles vieram das
// campanhas: o Marketing do mês mostra CPL, CAC e ROAS.
const META_DA_DEMONSTRACAO = 120000;
const GANHOS = [
  { nome: "Paulo Henrique", empresa: "PH Tecnologia", valor: 0, dias: 0, mes: 0.15, peso: 45, segmento: "Serviços", origem: "Indicação", vend: 0 },
  { nome: "Juliana Castro", empresa: "Castro Embalagens", valor: 0, dias: 0, mes: 0.55, peso: 30, segmento: "Indústria", origem: "Google Ads", utm: "busca-distribuidores", vend: 1 },
  { nome: "Renata Duarte", empresa: "Duarte Distribuição", valor: 0, dias: 0, mes: 0.85, peso: 25, segmento: "Distribuição", origem: "Meta Ads", utm: "remarketing-b2b", vend: 0 },
  { nome: "Ricardo Moura", empresa: "Moura Agro", valor: 42000, dias: 26, segmento: "Agronegócio", origem: "Google Ads", utm: "busca-distribuidores", vend: 0 },
  { nome: "Fernanda Lopes", empresa: "Lopes Farma", valor: 31500, dias: 58, segmento: "Saúde", origem: "Site", vend: 1 },
  { nome: "Gustavo Reis", empresa: "Reis Autopeças", valor: 22800, dias: 83, segmento: "Varejo", origem: "Meta Ads", utm: "remarketing-b2b", vend: 1 },
  { nome: "Camila Teixeira", empresa: "Teixeira Têxtil", valor: 56000, dias: 104, segmento: "Indústria", origem: "Indicação", vend: 0 },
  { nome: "Daniel Prado", empresa: "Prado Logística", valor: 27400, dias: 131, segmento: "Logística", origem: "Google Ads", utm: "busca-distribuidores", vend: 0 },
  { nome: "Beatriz Melo", empresa: "Melo Cosméticos", valor: 15900, dias: 152, segmento: "Varejo", origem: "WhatsApp", vend: 1 },
] as const;

// Negócios abertos que vieram dos anúncios: ligam o funil às campanhas do
// Marketing. `mes`: entrou dentro do mês corrente (o CPL do mês); `dias`: antes.
const DOS_ANUNCIOS = [
  { nome: "Sérgio Almeida", empresa: "Almeida Ferragens", valor: 12800, col: 0, mes: 0.9, origem: "Google Ads", utm: "busca-distribuidores", vend: 1 },
  { nome: "Tatiane Rocha", empresa: "Rocha Alimentos", valor: 23500, col: 1, mes: 0.6, origem: "Meta Ads", utm: "remarketing-b2b", vend: 0 },
  { nome: "Vinícius Pires", empresa: "Pires Hospitalar", valor: 38900, col: 2, mes: 0.3, origem: "Google Ads", utm: "busca-distribuidores", vend: 0 },
  { nome: "Kátia Moreira", empresa: "Moreira Atacado", valor: 17600, col: 0, dias: 18, origem: "Google Ads", utm: "busca-distribuidores", vend: 1 },
  { nome: "Leonardo Prates", empresa: "Prates Bebidas", valor: 29900, col: 0, dias: 25, origem: "Meta Ads", utm: "remarketing-b2b", vend: 0 },
] as const;

// O investimento por dia de cada campanha: lançado de 3 em 3 dias, de hoje para trás.
const CAMPANHAS = [
  { nome: "Google Ads — Busca: distribuidores", canal: "google_ads", utm: "busca-distribuidores", porDia: 257 },
  { nome: "Meta Ads — Remarketing B2B", canal: "meta_ads", utm: "remarketing-b2b", porDia: 136 },
] as const;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** O que a demonstração tem a mais que os dados de exemplo do provisionamento. */
async function semearVisitante(tx: Tx, empresa: number, base: { colunas: number[]; vendedores: number[] }, agora: Date): Promise<void> {
  const [entrou, qualificado, proposta, , ganho] = base.colunas;
  const abertas = [entrou, qualificado, proposta];
  const utm = (u?: string) => u ? { utmSource: u.startsWith("busca") ? "google" : "meta", utmMedium: "cpc", utmCampaign: u } : {};
  // Os ganhos do mês: o valor no ritmo da meta, repartido entre eles.
  const doMes = GANHOS.filter((n) => "peso" in n);
  const valoresDoMes = repartir(receitaNoRitmo(agora, META_DA_DEMONSTRACAO), doMes.map((n) => n.peso), 3000);
  const valorDe = (n: (typeof GANHOS)[number]) => ("peso" in n ? valoresDoMes[doMes.indexOf(n)]! : n.valor);
  const fechouEm = (n: (typeof GANHOS)[number]) => ("mes" in n ? noMes(agora, n.mes) : diasAtras(n.dias, agora));

  await tx.insert(leadsTable).values([
    ...GANHOS.map((n, i) => {
      const fechou = fechouEm(n);
      return {
        ownerId: empresa, nome: n.nome, empresa: n.empresa, email: `contato@${slug(n.empresa)}.exemplo.com.br`,
        valor: `${valorDe(n)}.00`, score: 80 + (i % 4) * 4, estagio: "ganho" as const,
        listId: ganho ?? null, position: 20 + i, segmento: n.segmento, origem: n.origem,
        sellerId: base.vendedores[n.vend] ?? null,
        dataCriacao: new Date(fechou.getTime() - 21 * 86_400_000), closedAt: fechou,
        obs: "Cliente de exemplo da demonstração.", ...utm("utm" in n ? n.utm : undefined),
      };
    }),
    ...DOS_ANUNCIOS.map((n, i) => ({
      ownerId: empresa, nome: n.nome, empresa: n.empresa, email: `contato@${slug(n.empresa)}.exemplo.com.br`,
      valor: `${n.valor}.00`, score: 55 + i * 7, listId: abertas[n.col] ?? null, position: 40 + i,
      segmento: "Distribuição", origem: n.origem, sellerId: base.vendedores[n.vend] ?? null,
      dataCriacao: "mes" in n ? noMes(agora, n.mes) : diasAtras(n.dias, agora), obs: "Veio da campanha de anúncios (exemplo).", ...utm(n.utm),
    })),
  ]);

  const campanhas = await tx.insert(mktCampanhasTable).values(
    CAMPANHAS.map((c) => ({ ownerId: empresa, nome: c.nome, canal: c.canal, utmCampaign: c.utm })),
  ).returning({ id: mktCampanhasTable.id });
  // De 3 em 3 dias, de HOJE para trás, por 90 dias: o "Este mês" nunca abre sem investimento.
  const datas = datasRecorrentes(agora, 3, 90);
  await tx.insert(mktGastosTable).values(CAMPANHAS.flatMap((c, k) =>
    datas.map((data, s) => ({
      ownerId: empresa, campanhaId: campanhas[k]!.id, data,
      valor: `${Math.round(c.porDia * 3 * (0.85 + ((s * 37 + k * 11) % 30) / 100))}.00`, origem: "manual", criadoPorNome: "Demonstração",
    })),
  ));
}

export type DemonstracaoAberta = { token: string; demonstracao: { expira_em: string; chave: string } };

/** Monta a empresa de exemplo do visitante e devolve a sessão dele. */
export async function abrirDemonstracao(agora = new Date()): Promise<DemonstracaoAberta> {
  const chave = randomBytes(16).toString("hex");
  const ate = vencimentoDaDemonstracao(agora);
  // Uma senha que ninguém conhece: o visitante entra pela sessão, nunca pelo login.
  const senha = await hashPassword(randomBytes(24).toString("hex"));
  const feito = await db.transaction(async (tx) => {
    const [empresa] = await tx.insert(companiesTable).values({ nome: NOME_DA_EMPRESA, demonstracaoAte: ate, dicasDoTeste: false }).returning({ id: companiesTable.id });
    const [visitante] = await tx.insert(usersTable).values({
      name: NOME_DO_VISITANTE, email: emailDoVisitante(chave), password: senha,
      company: "Horizonte Distribuidora", role: "diretor", companyId: empresa!.id,
      // O resumo semanal sairia para um endereço que não existe.
      resumoSemanal: false,
    }).returning({ id: usersTable.id, name: usersTable.name, email: usersTable.email, role: usersTable.role });
    await tx.update(companiesTable).set({ fundadorId: visitante!.id }).where(eq(companiesTable.id, empresa!.id));
    // A diretora financeira de exemplo (melhorias-49): quem assina o caixa e a trilha da
    // Governança, e o segundo nome em Usuários & Acessos. Ninguém entra com ela: a
    // senha é a mesma que ninguém conhece, e o e-mail não existe.
    const [financeiro] = await tx.insert(usersTable).values({
      name: "Marta Lima (exemplo)", email: emailDoVisitante(chave).replace(/^visitante-/, "financeiro-"), password: senha,
      company: "Horizonte Distribuidora", role: "diretor_financeiro", companyId: empresa!.id, resumoSemanal: false,
    }).returning({ id: usersTable.id, name: usersTable.name });
    // O plano Pro, para ele ver tudo — a empresa fica fora do Command Center,
    // então não conta como assinante nem entra na receita.
    await tx.insert(settingsTable).values({
      ownerId: empresa!.id, plan: "ultra", metaMensal: 120000, metaDefinida: true, custoMarketing: "8000", custoDefinido: true, mrr: "41200",
    });
    const { demo } = await semearDemonstracao(tx, empresa!.id, { nota: "Negócio de exemplo da demonstração." });
    await semearVisitante(tx, empresa!.id, demo, agora);
    await semearServicos(tx, empresa!.id, agora);
    await semearModulos(tx, empresa!.id, { visitante: { id: visitante!.id, nome: visitante!.name }, financeiro: { id: financeiro!.id, nome: financeiro!.name } }, agora);
    await tx.insert(demonstracoesTable).values({ empresaVisitante: empresa!.id, chave, expiraEm: ate, criadaEm: agora });
    return { empresa: empresa!.id, visitante: visitante! };
  });
  lembrarDemonstracao(feito.empresa, ate);
  const token = await issueToken({ userId: feito.visitante.id, name: feito.visitante.name, email: feito.visitante.email, role: feito.visitante.role }, ate);
  logger.info({ empresa: feito.empresa }, "[demonstração] aberta");
  return { token, demonstracao: { expira_em: ate.toISOString(), chave } };
}

// ── Produtos › Serviços na demonstração (melhorias-45) ──────────────────────
// A estrutura de um prestador de serviço e três serviços prontos, cada um com o
// preço que ele cobra hoje — um na margem, um abaixo e um no prejuízo —, para a
// calculadora por m² e os indicadores já mostrarem tudo no primeiro clique.
// A empresa inteira some no vencimento (as tabelas de serviços estão no apagar).
async function semearServicos(exec: Pick<typeof db, "insert">, empresa: number, agora: Date): Promise<void> {
  await exec.insert(servicosConfigTable).values({ ownerId: empresa, config: ESTRUTURA_DA_DEMONSTRACAO, atualizadoEm: agora, atualizadoPor: "Demonstração" });
  await exec.insert(servicosTable).values(SERVICOS_DA_DEMONSTRACAO.map(({ nome, ...dados }) => ({ ownerId: empresa, nome, dados })));
}

// ── A apresentação ao vivo (melhorias-45) ──────────────────────────────────
// Por algumas horas, quem entra por joeapp.com.br/apresentacao não esbarra no
// teto por rede (o público todo no mesmo Wi-Fi). Uma de cada vez: abrir outra
// encerra a anterior. A vaga é reservada no banco, de forma atômica.
export type Apresentacao = { id: number; token: string; criadaEm: Date; expiraEm: Date; maximo: number; usados: number };

export async function apresentacaoAtual(agora = new Date()): Promise<Apresentacao | null> {
  const t = demonstracaoApresentacoesTable;
  const [a] = await db.select({ id: t.id, token: t.token, criadaEm: t.criadaEm, expiraEm: t.expiraEm, maximo: t.maximo, usados: t.usados })
    .from(t).where(and(isNull(t.encerradaEm), gt(t.expiraEm, agora))).orderBy(desc(t.id)).limit(1);
  return a ?? null;
}

export async function abrirApresentacao(horas: number, pessoas: number, quem: string, agora = new Date()): Promise<Apresentacao> {
  const t = demonstracaoApresentacoesTable;
  return db.transaction(async (tx) => {
    await tx.update(t).set({ encerradaEm: agora }).where(isNull(t.encerradaEm));
    const [a] = await tx.insert(t).values({
      token: randomBytes(18).toString("base64url"), criadaEm: agora, expiraEm: new Date(agora.getTime() + horas * 3_600_000), maximo: pessoas, criadaPor: quem,
    }).returning({ id: t.id, token: t.token, criadaEm: t.criadaEm, expiraEm: t.expiraEm, maximo: t.maximo, usados: t.usados });
    return a!;
  });
}

export async function encerrarApresentacao(agora = new Date()): Promise<number> {
  const t = demonstracaoApresentacoesTable;
  const feitas = await db.update(t).set({ encerradaEm: agora }).where(isNull(t.encerradaEm)).returning({ id: t.id });
  return feitas.length;
}

/** Guarda uma vaga da apresentação para quem chegou com o link (false: vencida, encerrada ou lotada). */
export async function reservarVagaDaApresentacao(token: string): Promise<boolean> {
  const { rows } = await pool.query(
    `UPDATE demonstracao_apresentacoes SET usados = usados + 1
      WHERE token = $1 AND encerrada_em IS NULL AND expira_em > now() AND usados < maximo RETURNING id`, [token]);
  return rows.length > 0;
}
/** Devolve a vaga quando a demonstração não chegou a abrir. */
export async function devolverVagaDaApresentacao(token: string): Promise<void> {
  await pool.query(`UPDATE demonstracao_apresentacoes SET usados = GREATEST(0, usados - 1) WHERE token = $1`, [token]);
}

/** Quantas estão abertas agora (o teto contra robô vale para o total). */
export async function demonstracoesAbertas(): Promise<number> {
  const { rows } = await pool.query(`SELECT count(*)::int AS n FROM companies WHERE demonstracao_ate IS NOT NULL AND demonstracao_ate > now()`);
  return Number((rows[0] as { n?: unknown } | undefined)?.n ?? 0);
}

/** O cadastro feito a partir da demonstração (o navegador mandou a chave dela). */
export async function marcarCadastroDaDemonstracao(chave: unknown, empresaNova: number): Promise<void> {
  const c = chaveValida(chave);
  if (!c) return;
  await pool.query(
    `UPDATE demonstracoes SET cadastrou_em = now(), empresa_cadastrada = $2 WHERE chave = $1 AND cadastrou_em IS NULL`,
    [c, empresaNova]);
}

/** Os números da semana, para o Command Center. */
export async function resumoDaSemana(agora = new Date()) {
  const { rows } = await pool.query(
    `SELECT criada_em, cadastrou_em, acoes, apagada_em, expira_em FROM demonstracoes WHERE criada_em > now() - interval '8 days'`);
  return resumoDasDemonstracoes((rows as Array<Record<string, unknown>>).map((r) => ({
    criadaEm: new Date(r.criada_em as string), cadastrouEm: r.cadastrou_em ? new Date(r.cadastrou_em as string) : null,
    acoes: Number(r.acoes ?? 0), apagadaEm: r.apagada_em ? new Date(r.apagada_em as string) : null, expiraEm: new Date(r.expira_em as string),
  })), agora);
}

// ── A porta ──────────────────────────────────────────────────────────────────
// Montada depois do attachOwner (é ele que diz de qual empresa é o pedido).
// Para empresa de verdade, uma consulta guardada e mais nada.
const iaNoTotal = new Limitador(400, 60 * 60_000);
const LEITURA = /^(GET|HEAD|OPTIONS)$/i;

export async function portaDaDemonstracao(req: Request, res: Response, next: NextFunction): Promise<void> {
  let ate: Date | null;
  try {
    ate = await demonstracaoDaEmpresa(req.ownerId);
  } catch (err) {
    // Sem saber se é demonstração, a leitura segue e a escrita espera: barrar
    // uma escrita de cliente por um instante custa menos que soltar um envio.
    if (LEITURA.test(req.method)) { next(); return; }
    req.log?.warn?.({ msg: err instanceof Error ? err.message : String(err) }, "[demonstração] não consegui conferir a empresa");
    res.status(503).json({ error: "Não consegui conferir agora. Tente de novo em instantes." });
    return;
  }
  if (!ate) { next(); return; }
  const v = vereditoDaDemonstracao(req.method, req.path);
  if (v.tipo === "livre") {
    if (!LEITURA.test(req.method)) {
      void pool.query(`UPDATE demonstracoes SET acoes = acoes + 1 WHERE empresa_visitante = $1 AND apagada_em IS NULL`, [req.ownerId])
        .catch(() => undefined);
    }
    next();
    return;
  }
  if (v.tipo === "barrado") {
    res.status(403).json({ error: mensagemDoBarrado(v.acao), demonstracao: true });
    return;
  }
  // IA: um pedido a menos no teto desta demonstração (e no teto de todas, por hora).
  let gastou = false;
  try {
    const { rows } = await pool.query(
      `UPDATE demonstracoes SET ia_usadas = ia_usadas + 1 WHERE empresa_visitante = $1 AND apagada_em IS NULL AND ia_usadas < $2 RETURNING ia_usadas`,
      [req.ownerId, DEMONSTRACAO.iaPorDemonstracao]);
    gastou = rows.length > 0 && iaNoTotal.permite("*");
  } catch { gastou = false; }
  if (!gastou) {
    res.status(429).json({ error: mensagemDaIaEsgotada(), demonstracao: true });
    return;
  }
  next();
}

// ── A limpeza ────────────────────────────────────────────────────────────────
// Só passa por aqui empresa com demonstracao_ate preenchido e vencido: a
// consulta é a trava. Empresa de cliente não tem a coluna preenchida — nunca.
export async function apagarDemonstracoesVencidas(agora = new Date()): Promise<{ apagadas: number; erros: number }> {
  const { rows } = await pool.query(
    `SELECT id FROM companies WHERE demonstracao_ate IS NOT NULL AND demonstracao_ate < $1 ORDER BY demonstracao_ate LIMIT 25`, [agora]);
  if (!rows.length) return { apagadas: 0, erros: 0 };
  const plataforma = (await getPlatformOwnerId()) ?? 0;
  let apagadas = 0, erros = 0;
  for (const r of rows as Array<{ id: number }>) {
    const feito = await apagarEmpresa({ empresaId: r.id, matrizDoPedido: plataforma, motivo: "demonstração vencida", porQuem: "Rotina da demonstração", registrar: false })
      .catch((err) => ({ ok: false as const, status: 500, erro: err instanceof Error ? err.message : String(err) }));
    if (feito.ok || feito.status === 404) {
      await pool.query(`UPDATE demonstracoes SET apagada_em = now() WHERE empresa_visitante = $1 AND apagada_em IS NULL`, [r.id]);
      apagadas++;
    } else {
      erros++;
      logger.warn({ empresa: r.id, erro: feito.erro }, "[demonstração] não consegui apagar a empresa de exemplo");
    }
  }
  if (apagadas) logger.info({ apagadas, erros }, "[demonstração] empresas de exemplo vencidas apagadas");
  return { apagadas, erros };
}

let limpando = false;
export function startDemonstracoesScheduler(): ReturnType<typeof setInterval> {
  // DEMONSTRACAO_LIMPEZA_MS: só para o teste ver a limpeza sem esperar 10 min.
  const ms = Math.max(1_000, Number(process.env.DEMONSTRACAO_LIMPEZA_MS) || 10 * 60_000);
  const rodar = (): void => {
    if (limpando || !soNoDono("demonstracoes")) return;
    limpando = true;
    apagarDemonstracoesVencidas()
      .then((r) => { if (r.erros) falhou("demonstracoes", new Error(`${r.erros} empresa(s) de exemplo não saíram`)); else bater("demonstracoes"); })
      .catch((err) => { falhou("demonstracoes", err); logger.warn({ msg: err instanceof Error ? err.message : String(err) }, "[demonstração] a limpeza falhou"); })
      .finally(() => { limpando = false; });
  };
  setTimeout(rodar, Math.min(ms, 120_000)).unref?.();
  return setInterval(rodar, ms);
}
