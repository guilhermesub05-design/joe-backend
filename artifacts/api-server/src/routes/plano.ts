import { Router, type IRouter } from "express";
import { and, eq, gt, like } from "drizzle-orm";
import { db, notificationsTable, auditLogsTable, companiesTable } from "@workspace/db";
import { ownerId, veTodasAsEmpresas } from "../lib/tenant";
import { segmentosDaTela, segmentosQueVe } from "../lib/servicos-segmentos-regras";
import { segmentosGuardados } from "../lib/servicos-segmentos";
import { ENTERPRISE, escolhaDaEmpresa, nomeDaEscolha } from "../lib/enterprise-regras";
import { relatorioDaEmpresa } from "../lib/valor-banco";
import { lerMes } from "../lib/valor-regras";
import { ehDiretoria, ehGestao, type Papel } from "../lib/permissoes";
import {
  NOME_PLANO, PLANOS, RECURSOS,
  cotasEfetivasPorPlano, diasAteRenovar, matrizDePlanos, minimoNaMatriz,
  planoEfetivo, planoParaLiberar, planosDoRecurso, temNoPlano, usoDoDono, vereditoDeUso, negociosAtivos, TETO_DE_NEGOCIOS_ATIVOS,
  type Plano, type Recurso,
} from "../lib/plano";
import { cotasComSobMedida, recursoComLicenca, sobMedidaDaEmpresa } from "../lib/licenca-sob-medida";
import { recursoComSobMedida, temSobMedida } from "../lib/provisionamento-regras";
import { vendeAvulsos } from "../lib/cobranca-regras";
import { tokensPorPlano } from "../lib/ia-carteira-regras";
import { vitrineCompleta } from "../lib/planos-config";
import { enterpriseParaQuem } from "../lib/planos-config-regras";
import { ramoDoCodigo, ramoParaTela } from "../lib/ramo-regras";
import { ramosEmVigor } from "../lib/ramos-config";

const router: IRouter = Router();

// ── GET /api/plano/uso ─────────────────────────────────────────────────────
//
// Uma rota, três consumidores: a tela de Planos, os cadeados do menu e o
// modal que aparece quando alguém esbarra num limite. Todos leem daqui.
//
// POR QUE O VEREDITO VEM PRONTO DO SERVIDOR:
// a tentação é mandar os números e deixar a tela decidir qual plano cabe.
// Foi exatamente assim que nasceu o bug do cadeado do Copilot — a mesma regra
// escrita em dois lugares, e um deles esqueceu de ser atualizado. Aqui a tela
// não decide nada: ela desenha `plano_recomendado` e `motivos`.
//
// A MATRIZ VEM DO BANCO, E AS COTAS TAMBÉM OBEDECEM A ELA
//
// Desde o painel de Funcionalidades, "qual plano abre o quê" é decidido no
// banco. Se esta rota continuasse lendo o código, o cadeado do menu e os cards
// da tela de Planos diriam uma coisa e a trava do servidor faria outra — a
// mesma mentira de antes, só que agora causada por um clique no painel. Por
// isso recursos, cotas, cotas_por_plano e o veredito saem todos da mesma
// matriz, lida uma vez por requisição.
//
// A rota é de leitura e não gasta nada, então qualquer plano pode chamá-la —
// inclusive (e principalmente) o gratuito, que é quem mais precisa ver o
// próprio uso.
// O relatório de valor (venda de licenças, item 5): o que o time fez no JOE no
// mês — negócios ganhos, leads, Copilot, propostas, agenda, mensagens
// automáticas — e o mês anterior para comparar (lib/valor-regras.ts). Da
// gestão: o vendedor vê o funil dele, não os números da empresa.
router.get("/plano/valor", async (req, res): Promise<void> => {
  if (!ehGestao(req.user?.role as Papel)) { res.status(403).json({ error: "O relatório de valor é da gestão da empresa." }); return; }
  const mes = lerMes(req.query.mes, new Date());
  if (!mes) { res.status(400).json({ error: "Mês inválido: use AAAA-MM, de até dois anos atrás até o mês atual." }); return; }
  res.setHeader("Cache-Control", "no-store");
  try {
    res.json(await relatorioDaEmpresa(ownerId(req), mes));
  } catch (err) {
    req.log.error({ err }, "[valor] não consegui montar o relatório");
    res.status(503).json({ error: "Não consegui montar o relatório agora. Tente de novo em instantes." });
  }
});

router.get("/plano/uso", async (req, res): Promise<void> => {
  try {
    const dono = ownerId(req);
    const [vigor, matriz, uso, sob, empresa] = await Promise.all([
      planoEfetivo(dono), matrizDePlanos(), usoDoDono(dono), sobMedidaDaEmpresa(dono),
      db.select({ e: companiesTable.enterprise, ramo: companiesTable.ramo }).from(companiesTable).where(eq(companiesTable.id, dono)).limit(1)
        .then((r) => ({ enterprise: r[0]?.e === true, ramo: r[0]?.ramo ?? null })).catch(() => ({ enterprise: false, ramo: null as string | null })),
    ]);
    const marca = empresa.enterprise;
    const plano = vigor.plano as Plano;
    // O Master Admin tem tudo liberado (melhorias-69) na plataforma; no portal de um cliente (issue #35), vê o plano dele.
    const admin = veTodasAsEmpresas(req);
    // O Enterprise é o Ultra com a marca (lib/enterprise-regras.ts).
    const escolha = escolhaDaEmpresa(vigor.contratado as Plano, marca);
    const cotasPorPlano = cotasEfetivasPorPlano(matriz);
    // A licença sob medida (Command Center) corrige as cotas do plano DESTA
    // empresa — e o veredito julga por elas, senão recomendaria upgrade a quem
    // já tem os 40 vendedores combinados. Os vendedores avulsos da assinatura
    // (item 6) somam no limite de vendedores do mesmo jeito.
    const cotasDaEmpresa = cotasComSobMedida(plano, matriz, sob);
    const veredito = vereditoDeUso(plano, uso, { ...cotasPorPlano, [plano]: cotasDaEmpresa });

    // A matriz INTEIRA, já resolvida (o que o banco não tem vem do padrão do
    // código). A tela de Planos monta os cards a partir dela; com isso, mudar
    // um recurso de plano no painel muda o card sozinho, sem a lista de
    // "incluso / não incluso" escrita à mão no JavaScript.
    const matrizResolvida: Record<string, Plano> = {};
    // E quais recursos ESTE plano libera — é isto que o menu usa para decidir
    // cadeado, em vez da lista escrita à mão que existia no frontend.
    const recursos: Record<string, boolean> = {};
    // O nome de cada um, para o card do plano conseguir anunciar uma
    // funcionalidade que o painel acabou de mover para ele — sem alguém
    // precisar lembrar de escrever a linha no JavaScript.
    const nomes: Record<string, string> = {};
    // Chave por plano: os planos que têm cada funcionalidade. `matriz` (o menor
    // plano) fica para quem ainda lê "a partir de".
    const matrizPlanos: Record<string, Plano[]> = {};
    for (const r of Object.keys(RECURSOS) as Recurso[]) {
      matrizResolvida[r] = minimoNaMatriz(r, matriz);
      matrizPlanos[r] = planosDoRecurso(r, matriz);
      // melhorias-82: o Enterprise traz a marca própria (fora da escada dos planos).
      recursos[r] = admin || recursoComLicenca(r, plano, matriz, sob) || (r === "marca_propria" && escolha === ENTERPRISE);
      nomes[r] = RECURSOS[r].nome;
    }

    // O Custom (melhorias-51) é o Gratuito com os módulos da assinatura: a tela diz o nome dele.
    const pers = sob.personalizado && plano === "free" ? sob.personalizado : null;
    // melhorias-104: a categoria em vigor e os segmentos da aba Serviços que esta pessoa vê (o Master Admin, na
    // plataforma, vê todos — os em construção também — e é quem cria os novos).
    const ramoDaEmpresa = ramoDoCodigo(empresa.ramo, await ramosEmVigor());
    const plataforma = veTodasAsEmpresas(req);
    const servicosSegmentos = segmentosQueVe(segmentosDaTela(await segmentosGuardados()), ramoDaEmpresa, plataforma);
    res.json({
      plano,
      // melhorias-99: o ramo da empresa (o que sai do menu e as abas de Serviços); null = todos os módulos.
      ramo: ramoParaTela(ramoDaEmpresa),
      servicos_segmentos: servicosSegmentos,
      servicos_admin: plataforma,
      plano_nome: pers ? "Custom" : escolhaDaEmpresa(plano, marca) === ENTERPRISE ? "Enterprise" : NOME_PLANO[plano],
      enterprise: escolha === ENTERPRISE,
      personalizado: pers ? { modulos: pers.modulos, tokens: sob.tokens ?? 0 } : null,
      // A cota de tokens de IA de cada plano (os cards da tela de Planos).
      tokens_por_plano: tokensPorPlano(),
      uso,
      cotas: cotasDaEmpresa,
      // Os vendedores avulsos que valem agora (já somados em cotas.vendedores).
      avulsos: vendeAvulsos(plano) && cotasDaEmpresa.vendedores !== null ? (sob.avulsos ?? 0) : 0,
      // O que a licença desta empresa tem de diferente do plano (null = nada).
      sob_medida: temSobMedida(sob.limites, sob.recursos) ? { limites: sob.limites, recursos: sob.recursos } : null,
      // Todas as cotas, pra tela conseguir escrever "aqui cabem 10" no card
      // do plano de cima sem ter a tabela duplicada no JavaScript.
      cotas_por_plano: cotasPorPlano,
      recursos,
      matriz: matrizResolvida,
      matriz_planos: matrizPlanos,
      recursos_nomes: nomes,
      renova_em_dias: diasAteRenovar(),
      planos: PLANOS,
      planos_nomes: NOME_PLANO,
      // Teste por tempo. `plano` acima já é o plano EM VIGOR (o do teste,
      // quando houver); estes campos existem para a tela conseguir dizer "Pro
      // em teste — depois volta ao Gratuito" em vez de fingir que a empresa
      // assinou o Pro. `aviso_teste` só vem preenchido nos últimos dias.
      contratado: vigor.contratado,
      contratado_nome: pers && vigor.contratado === "free" ? "Custom" : nomeDaEscolha(escolha),
      em_teste: vigor.emTeste,
      teste_dias_restantes: vigor.diasRestantes,
      aviso_teste: vigor.aviso,
      // melhorias-54: os cards prontos (o que o Master Admin editou no Command Center).
      vitrine: await vitrineCompleta(matriz).then((v) => ({ ...v, enterprise: enterpriseParaQuem(v.enterprise, { admin: req.user?.role === "admin", assina: marca }) })),
      // Issue #35: o teto de negócios ativos (o Gratuito): a tela mostra "N de 30" e o caminho para o Starter.
      negocios: { ativos: await negociosAtivos(dono), teto: admin || pers ? null : TETO_DE_NEGOCIOS_ATIVOS[plano] },
      // Issue #37: o que abre só pela herança do plano antigo (quem já pagava) — a tela de Planos diz isso.
      herdados: admin || pers ? [] : (Object.keys(RECURSOS) as Recurso[])
        .filter((r) => !temNoPlano(plano, r, matriz) && recursoComLicenca(r, plano, matriz, sob) && sob.recursos[r] !== true && !(r === "marca_propria" && escolha === ENTERPRISE))
        .map((r) => ({ chave: r, nome: RECURSOS[r].nome })),
      ...veredito,
    });
  } catch (err) {
    console.error("plano/uso:", err);
    res.status(500).json({ error: "Não consegui calcular o uso do plano." });
  }
});

// ── POST /api/plano/pedir-upgrade ──────────────────────────────────────────
//
// O gestor vê o cadeado (a funcionalidade fora do plano), mas não assina —
// quem contrata é o diretor. Este é o caminho do pedido até ele: uma
// notificação só da diretoria ("Ana (gestor) quer usar o JOE Copilot, que está
// no plano Standard"), que abre a tela de Planos. O vendedor não vê cadeado
// nem pede; o diretor não precisa pedir a ninguém.
//
// Um pedido por pessoa e funcionalidade a cada 24 h: o sino do diretor não
// vira spam, e o segundo clique responde "já pedido" em vez de erro.
const UM_DIA_MS = 24 * 3_600_000;
router.post("/plano/pedir-upgrade", async (req, res): Promise<void> => {
  const papel = req.user?.role as Papel | undefined;
  if (!ehGestao(papel)) { res.status(403).json({ error: "Quem pede um plano maior é a gestão da empresa." }); return; }
  if (ehDiretoria(papel)) { res.status(400).json({ error: "Você mesmo pode assinar: abra a tela de Planos." }); return; }
  const recurso = String(req.body?.recurso ?? "") as Recurso;
  if (!Object.prototype.hasOwnProperty.call(RECURSOS, recurso)) { res.status(400).json({ error: "Funcionalidade desconhecida." }); return; }
  try {
    const dono = ownerId(req);
    const [vigor, matriz] = await Promise.all([planoEfetivo(dono), matrizDePlanos()]);
    const def = RECURSOS[recurso];
    if (temNoPlano(vigor.plano as Plano, recurso, matriz)) {
      res.status(409).json({ error: `${def.nome} já faz parte do plano da empresa.` });
      return;
    }
    const minimo = planoParaLiberar(vigor.plano as Plano, recurso, matriz);
    if (!minimo) {
      res.status(409).json({ error: `${def.nome} não está em nenhum plano acima do da empresa.` });
      return;
    }
    const quem = (req.user?.name ?? "").trim() || "Um gestor";
    const titulo = `Pedido de upgrade: ${def.nome}`;
    const assinatura = `${quem} (gestor)`;
    const [jaPediu] = await db.select({ id: notificationsTable.id }).from(notificationsTable).where(and(
      eq(notificationsTable.ownerId, dono), eq(notificationsTable.tipo, "upgrade"), eq(notificationsTable.titulo, titulo),
      like(notificationsTable.mensagem, `${assinatura.replace(/[\\%_]/g, (c) => "\\" + c)}%`),
      gt(notificationsTable.createdAt, new Date(Date.now() - UM_DIA_MS)),
    )).limit(1);
    if (jaPediu) { res.json({ ok: true, ja_pedido: true, plano_minimo: minimo, plano_nome: NOME_PLANO[minimo] }); return; }
    await db.insert(notificationsTable).values({
      ownerId: dono, sellerId: null, tipo: "upgrade", paraDiretoria: true, titulo,
      mensagem: `${assinatura} quer usar ${def.nome}, que está no plano ${NOME_PLANO[minimo]}. Toque para ver os planos.`,
    });
    await db.insert(auditLogsTable).values({
      ownerId: dono, operador: quem, evento: "PEDIDO_UPGRADE",
      detalhes: `${assinatura} pediu ${def.nome} (plano ${NOME_PLANO[minimo]}); a empresa está no ${NOME_PLANO[vigor.plano as Plano] ?? vigor.plano}.`,
    });
    res.json({ ok: true, ja_pedido: false, plano_minimo: minimo, plano_nome: NOME_PLANO[minimo] });
  } catch (err) {
    console.error("plano/pedir-upgrade:", err);
    res.status(500).json({ error: "Não consegui enviar o pedido agora. Tente de novo em instantes." });
  }
});

// melhorias-100: a categoria da empresa é do Master Admin (Command Center › Funcionalidades › Categorias); o
// cliente não troca — cada categoria vê só as funcionalidades dela.

export default router;
