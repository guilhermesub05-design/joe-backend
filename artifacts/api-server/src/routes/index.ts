import { portaDoModoLeitura } from "../lib/modo-leitura";
import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import leadsRouter from "./leads";
import negociosSemDonoRouter from "./negocios-sem-dono";
import historicoRouter from "./historico";
import exemplosRouter from "./exemplos";
import boardRouter from "./board";
import sellersRouter from "./sellers";
import chatRouter from "./chat";
import settingsRouter from "./settings";
import analyticsRouter from "./analytics";
import integrationsRouter from "./integrations";
import agenteRouter from "./agente";
import auditRouter from "./audit";
import leadHistoryRouter from "./lead_history";
import privateMessagesRouter from "./private_messages";
import proposalsRouter, { propostaPublicaRouter } from "./proposals";
import followupsRouter from "./followups";
import cobrancaAsaasRouter, { webhookAsaasEmpresaRouter } from "./cobranca-asaas";
import anunciosRouter, { anunciosPublicoRouter } from "./anuncios";
import googleAgendaRouter, { googleAgendaPublicoRouter } from "./google-agenda";
import metaRouter, { metaPublicoRouter } from "./meta";
import meetingsRouter from "./meetings";
import notificationsRouter from "./notifications";
import usersRouter from "./users";
import perfisRouter from "./perfis";
import productsRouter from "./products";
import estoqueRouter from "./estoque"; // melhorias-153
import impressaoRouter from "./impressao"; // melhorias-154
import servicosRouter from "./servicos";
import barbeariaRouter from "./barbearia"; // melhorias-97: Produtos › Serviços › Barbearia
import barbeariaCaixaRouter from "./barbearia-caixa"; // melhorias-102: a comanda e o caixa da barbearia
import barbeariaClubeRouter from "./barbearia-clube"; // melhorias-106: o Clube de assinatura
import barbeariaRetornoRouter from "./barbearia-retorno"; // melhorias-107: Retenção e vendas
import clientes360Router from "./clientes-360"; // melhorias-108: a Ficha 360º do cliente
import cuponsRouter from "./cupons"; // melhorias-109: os cupons
import barbeariaLinkRouter from "./barbearia-link"; // melhorias-110: o link para o cliente marcar sozinho
import agendarPublicoRouter from "./agendar-publico"; // melhorias-110: a página do link (sem login)
import barbeariaEsperaRouter from "./barbearia-espera"; // melhorias-111: a fila de espera relâmpago
import barbeariaFechamentoRouter from "./barbearia-fechamento"; // melhorias-112: o fechamento do dia e as metas
import salesRouter from "./sales";
import commissionsRouter from "./commissions";
import contactsRouter from "./contacts";
import pushRouter from "./push";
import aiRouter from "./ai";
import geminiRouter from "./gemini";
import b2bAiRouter from "./b2b_ai";
import b2bGestorRouter from "./b2b_gestor";
import portalsRouter from "./portals";
import supportRouter from "./support";
import inboxRouter from "./inbox";
import joeRouter from "./joe";
import funilRouter from "./funil";
import marcaRouter from "./marca";
import funilFlowsRouter from "./funil_flows";
import funilAprovacoesRouter from "./funil_aprovacoes";
import featureFlagsRouter from "./feature_flags";
import copilotRouter from "./copilot";
import planoRouter from "./plano";
import planosAdminRouter from "./planos-admin";
import joeMemoriaRouter from "./joe-memoria";
import importacaoRouter from "./importacao";
import migracaoRouter from "./migracao";
import financeiroRouter from "./financeiro";
import governancaRouter from "./governanca";
import cfoRouter from "./cfo";
import painelFinanceiroRouter from "./painel-financeiro";
import negocioFinanceiroRouter from "./negocio-financeiro";
import marketingRouter from "./marketing";
import csRouter from "./cs";
import publicoRouter from "./publico";
import suportePublicoRouter from "./suporte-publico"; // issue #12: a página /suporte (sem login)
import carteiraRouter from "./carteira";
import prospeccaoRouter from "./prospeccao";
import atividadeRouter from "./atividade";
import capturaRouter from "./captura";
import painelRouter from "./painel";
import metricasRouter from "./metricas";
import resumoRouter from "./resumo";
import doisFatoresRouter from "./dois-fatores";
import acessosRouter from "./acessos";
import objecoesRouter from "./objecoes";
import cobrancaRouter, { webhookAsaasRouter } from "./cobranca";
import whatsappOficialRouter, { webhookWhatsappRouter } from "./whatsapp-oficial";
import lojasRouter, { webhookLojasRouter } from "./lojas";
import exclusaoRouter, { exclusaoPublicaRouter } from "./exclusao";
import iaCarteiraRouter from "./ia-carteira";
import iaContaRouter, { iaContaPublicoRouter } from "./ia-conta";
import liberacaoRouter from "./liberacao";
import saudeRouter from "./saude";
import commandCenterRouter from "./command-center";
import provisionamentoRouter from "./provisionamento";
import { barrarModulosPausados } from "../lib/pausas";
import { observarLimitesDoPlano } from "../lib/limites-observados";
import { anotarVisita } from "../lib/acessos-plataforma-banco";
import { areaDoPedido, ehAlteracao } from "../lib/acessos-plataforma";
import { requireAuth } from "../middlewares/require-auth";
import { attachOwner } from "../lib/tenant";
import { portaDaDemonstracao } from "../lib/demonstracao";
import { abrirContextoDaIa } from "../lib/ia-carteira";
import { carregarChaveIA } from "../lib/ia-assinatura";
import { exigeModulo } from "../lib/modulos";
import { exigeRecurso } from "../lib/plano";
// Issue #9: o módulo de dados que saiu do plano continua visível para ler (GET).
const LER = { leitura: true } as const;
import { exigirLicencaAtiva } from "../lib/licenca";
import { soGestao, oProprioOu } from "../lib/portas-da-gestao";

const router: IRouter = Router();

// Public routes (no authentication required).
router.use(healthRouter);
router.use(authRouter);
// A captura de leads do site (pública: o formulário da landing page da empresa, com a chave dela) e o script do formulário.
router.use(capturaRouter);
// Os leads dos anúncios (públicos, com a chave da empresa no endereço): Meta pelo Zapier/Make/n8n, Google Ads e RD Station.
router.use(anunciosPublicoRouter);
// A volta do consentimento do Google Agenda (pública: quem é vem no "state" assinado).
router.use(googleAgendaPublicoRouter);
router.use(metaPublicoRouter); // a Meta: volta do login, avisos assinados e exclusão de dados
// A volta da OpenRouter (melhorias-101; pública: quem pediu vem no cookie assinado do navegador).
router.use(iaContaPublicoRouter);
// A vitrine pública dos planos (a landing): sem login.
router.use(publicoRouter);
router.use(suportePublicoRouter);
// Os avisos do Asaas (pagamento confirmado, vencido...): sem sessão, com o
// token do Asaas no cabeçalho (routes/cobranca.ts).
router.use(webhookAsaasRouter);
// Os avisos do Asaas DA EMPRESA (a cobrança da proposta aceita): o token de cada empresa no cabeçalho.
router.use(webhookAsaasEmpresaRouter);
// Os avisos da API oficial do WhatsApp (públicos, assinados com a chave do app de cada empresa).
router.use(webhookWhatsappRouter);
// Os avisos do Google Play (Pub/Sub): públicos, com a chave sorteada no endereço (routes/lojas.ts).
router.use(webhookLojasRouter);
// O pedido de exclusão de conta pela página joeapp.com.br/excluir-conta (sem login; vale depois do e-mail).
router.use(exclusaoPublicaRouter);
// A proposta aberta pelo cliente no link (sem login): joeapp.com.br/proposta/<token>.
router.use(propostaPublicaRouter);
// melhorias-110: a página para o cliente marcar sozinho (sem login): joeapp.com.br/agendar/<endereço>.
router.use(agendarPublicoRouter);
// Meu Perfil → Verificação em duas etapas (cada rota exige a sessão). Fica
// antes da porta abaixo: é por aqui que o Master Admin ativa a dele.
router.use(doisFatoresRouter);

// Everything below requires a valid session token.
router.use(requireAuth);

// melhorias-93: a verificação em duas etapas deixou de ser obrigatória para o Master Admin (a pedido dele). Ela
// continua como opção em Meu Perfil; o Command Center só a pede para mostrar as chaves guardadas (lib/elevacao.ts).
// Resolve the effective portal (tenant) for every authed request.
router.use(attachOwner);
// ── A demonstração sem cadastro (lib/demonstracao.ts) ───────────────────────
// Na empresa de exemplo de um visitante, o que fica dentro dela é livre, a IA
// tem teto e o que sairia do JOE (e-mail, WhatsApp, convite, cobrança) responde
// 403 { demonstracao: true } — a tela troca o erro pelo convite ao cadastro.
// Logo depois do attachOwner: é ele que diz de qual empresa é o pedido.
router.use(portaDaDemonstracao);
// ── Os créditos de IA (melhorias-50, lib/ia-carteira.ts) ────────────────────
// Daqui em diante a requisição carrega a empresa: cada chamada da IA da
// plataforma desconta dela, e sem créditos a resposta é 402 { iaSemSaldo }.
router.use(abrirContextoDaIa);

// ── Os interruptores globais do Command Center (lib/pausas.ts) ─────────────
// Um módulo pausado pelo Master Admin responde 503 { pausado } para TODAS as
// empresas, já aqui na entrada — antes da licença e das portas de plano, que
// nem precisam ser consultadas para um módulo que está fora do ar. As rotas do
// Command Center nunca casam com um módulo: ele não se tranca para fora.
router.use(barrarModulosPausados);
// O limite do plano batido (a resposta 402 com a cota) vira um evento na
// auditoria da empresa e da plataforma (lib/limites-observados.ts).
router.use(observarLimitesDoPlano);

// ── O Master Admin dentro da empresa de um cliente ──────────────────────────
// Cada visita fica registrada para o diretor do cliente (lib/acessos-
// plataforma.ts): quando, o que foi visto, quantas alterações. A anotação não
// segura a resposta; se falhar, fica no log e o suporte segue.
router.use((req, _res, next): void => {
  if (req.visitandoPortal && req.user?.role === "admin" && req.ownerId) {
    const area = areaDoPedido(req.method, req.path);
    if (area) {
      void anotarVisita({ empresaId: req.ownerId, userId: req.user.userId, nome: req.user.name, area, alteracao: ehAlteracao(req.method) })
        .catch((err) => req.log.warn({ msg: err instanceof Error ? err.message : String(err) }, "[acessos] não consegui anotar a visita"));
    }
  }
  next();
});
// "Traga a sua assinatura": deixa em req.iaChaveOpenAi a chave de IA desta
// empresa (null quando ela não cadastrou nenhuma e usa a IA da plataforma).
// Depois do attachOwner de propósito — é ele que diz de qual portal é a conta.
router.use(carregarChaveIA);

// ── As chaves do gestor, valendo no servidor ───────────────────────
//
// Esconder o item no menu tira o caminho óbvio e só isso: quem já conhece a URL
// ou abre o console do navegador continua chamando a rota, e a rota continua
// respondendo. Estas portas são o que transforma a chave da tela de Equipe em
// uma recusa de verdade.
//
// ELAS SÃO ANCORADAS POR CAMINHO, E ISSO NÃO É DETALHE.
//
// `router.use(mw, subRouter)` SEM caminho monta o middleware na raiz: ele passa
// a rodar em toda requisição que chega aqui, não só nas do subrouter. Escrito
// assim, um vendedor sem "Analytics" levaria 403 no app inteiro — Kanban,
// agenda, tudo. Com o caminho na frente, a porta só se fecha no que ela guarda.
//
// A ESCOLHA DO QUE FECHAR FOI CONSERVADORA, DE PROPÓSITO.
//
// Só entram os caminhos em que o módulo É a funcionalidade, e só os que eu
// conferi um a um no arquivo de rota. Ficaram de fora as rotas que outras telas
// consomem por baixo — /sellers alimenta o nome no card do Kanban, /contacts
// alimenta a busca do WhatsApp. Fechá-las pelo módulo "Equipe" ou "Contatos"
// quebraria o Kanban de quem apenas não tem a TELA de equipe, que não é o que o
// gestor quis dizer ao virar a chave. Essas pedem filtro por dentro, não porta
// na entrada — outra tarefa, não efeito colateral desta.
//
// Repare também no que NÃO está na lista: /copilot guarda o copiloto, mas o
// mesmo arquivo serve /leads/:id/reunioes, que a ficha do negócio usa; e
// /proposals convive com /uploads. Ancorar no caminho exato deixa os vizinhos
// em paz.
// A licença vem ANTES das portas de módulo: não faz sentido conferir se o
// vendedor pode abrir Analytics quando a empresa inteira está suspensa. E vem
// depois do attachOwner, que é quem diz de qual empresa é a requisição.
router.use(exigirLicencaAtiva());
// Issue #17: acabado o teste de 14 dias do Pro sem assinatura, a empresa só lê (nada é apagado).
router.use(portaDoModoLeitura());

// ── PORTAS DE PLANO ────────────────────────────────────────────────────────
//
// Duas perguntas diferentes, duas portas:
//
//   exigeRecurso — a EMPRESA assinou isso? (plano)
//   exigeModulo  — o gestor liberou isso para ESTA PESSOA? (permissão)
//
// A do plano vem primeiro porque é a mais ampla: não faz sentido conferir se o
// vendedor tem a chave de Propostas quando a empresa inteira está no Gratuito,
// que não tem Propostas.
//
// Mesma regra de ancoragem por caminho de sempre, e pelo mesmo motivo: sem o
// caminho na frente, o middleware sobe para a raiz e o Gratuito levaria 403 no
// app inteiro. E mesma escolha conservadora: `/proposals` fecha as propostas e
// deixa `/uploads` em paz, embora os dois morem no mesmo arquivo de rota.
//
// `/integrations` guarda o HubSpot. O WhatsApp mora no mesmo arquivo e já tem
// a porta dele por rota — não é o mesmo produto e não compartilha a trava.
router.use("/products", exigeRecurso("produtos", LER));
// Revisão do #24: a margem da Precificação é do Pro. Fora do plano, os dados seguem em leitura (B7); gravar
// a precificação (o padrão, as categorias, a ficha por peso e os campos de custo/margem do produto) leva a oferta.
const CAMPOS_DA_MARGEM = ["custo_aquisicao", "frete_entrada", "dv_frete_saida", "df_percentual", "margem_alvo", "dv_impostos", "dv_taxas", "impostos_detalhe", "taxas_detalhe", "forma_pagamento"];
const portaMargem = exigeRecurso("margem", LER);
router.use("/products/precificacao", portaMargem);
router.use(/^\/products\/[^/]+\/peso/, portaMargem);
router.use("/products", (req, res, next) => {
  const corpo = (req.body ?? {}) as Record<string, unknown>;
  const gravaMargem = (req.method === "POST" || req.method === "PUT") && CAMPOS_DA_MARGEM.some((k) => corpo[k] !== undefined && corpo[k] !== null && corpo[k] !== "");
  return gravaMargem ? exigeRecurso("margem")(req, res, next) : next();
});
// Produtos › Serviços: custos e margens são da gestão.
router.use("/servicos", exigeRecurso("produtos", LER), soGestao);
router.use("/chat", exigeRecurso("chat", LER));
router.use("/proposals", exigeRecurso("propostas", LER));
router.use("/integrations", exigeRecurso("integracoes"));
router.use("/funil/flows", exigeRecurso("funil", LER));
router.use("/financeiro", exigeRecurso("financeiro", LER));
// A Governança (ver a trilha de auditoria do financeiro) é item de plano próprio.
router.use("/governanca", exigeRecurso("governanca", LER));
// O portal de Marketing & Tráfego (RevOps).
router.use("/marketing", exigeRecurso("marketing", LER));
router.use("/cs", exigeRecurso("cs", LER));
router.use("/carteira", exigeRecurso("carteira", LER));
// A prospecção na rua (melhorias-53): o mapa, a chave do Google Maps e o ouvido do JOE.
router.use("/prospeccao", exigeRecurso("prospeccao"));
// O E-mail (a caixa da empresa): a tela já escondia sem o plano ou sem a chave; a rota também confere (melhorias-56).
router.use("/inbox", exigeRecurso("caixa"));
// A atividade da equipe (melhorias-67): é parte da Equipe — o plano e a chave "Equipe" dos Perfis de acesso.
router.use("/atividade", exigeRecurso("team"));
// Issue #9: as funcionalidades que só a tela escondia passam a ter a porta do plano no servidor.
// Analytics BI e o resumo semanal são o próprio uso (sem leitura livre); Contatos e Equipe são dados da
// empresa: o que saiu do plano continua visível para ler. O ranking é a conta da tela sobre /sellers.
// Reformulação PME (#17): a margem do Dashboard é do Financeiro (Pro); o resto de /analytics, do Analytics BI.
const portaAnalytics = exigeRecurso("analytics_bi");
router.use("/analytics/margem", exigeRecurso("financeiro"));
router.use("/analytics", (req, res, next) => (req.path.startsWith("/margem") ? next() : portaAnalytics(req, res, next)));
router.use("/resumo-semanal", exigeRecurso("dashboard"));
router.use("/contacts", exigeRecurso("contatos", LER));
router.use("/importar/contatos", exigeRecurso("contatos"));
router.use("/sellers", exigeRecurso("team", LER));
// Reformulação PME (#17): as Comissões são módulo próprio do Pro (a Equipe e as metas ficam no Essential).
router.use("/commissions", exigeRecurso("comissoes", LER));
// O portal do cliente (Scale): gerar o link de aceite online da proposta.
router.post("/proposals/:id/link", exigeRecurso("portais"));
// O link de agendamento (portal do cliente): ligar ou mudar é do Scale (ou do módulo no Custom); ver, livre.
router.put("/servicos/barbearia/link", exigeRecurso("portais"));

router.use("/copilot", exigeModulo("copilot"));
router.use("/chat", exigeModulo("chat"));
router.use("/analytics", exigeModulo("analytics"));
router.use("/agente", exigeModulo("b2bai"));
router.use("/proposals", exigeModulo("propostas"));
router.use("/funil/flows", exigeModulo("funil"));
// O Hub Financeiro (caixa, split, contas a pagar): nunca do vendedor; da gestão, se o diretor não desligar.
router.use("/financeiro", exigeModulo("financeiro"));
// A trilha de auditoria do financeiro: só a diretoria (o módulo nunca abre para gestor, vendedor nem Diretor Financeiro).
router.use("/governanca", exigeModulo("governanca"));
// Marketing & Tráfego: quem o diretor liberou (por perfil ou por pessoa, em Departamentos).
router.use("/marketing", exigeModulo("marketing"));
router.use("/cs", exigeModulo("cs"));
router.use("/carteira", exigeModulo("carteira"));
router.use("/prospeccao", exigeModulo("prospeccao"));
router.use("/inbox", exigeModulo("caixa"));
router.use("/atividade", exigeModulo("team"));
// Importar clientes é coisa de quem abre Contatos; negócios vão para o Kanban, que todos têm.
router.use("/importar/contatos", exigeModulo("contatos"));
// O HubSpot (importar o funil e a base de contatos, empurrar um contato) é a
// chave "Integrações" da tela de permissões: nunca do vendedor; do gestor, se o
// diretor ligar. Aqui só o plano era conferido — e qualquer login de uma
// empresa com Integrações no plano importava a base inteira do HubSpot.
router.use("/integrations", exigeModulo("hubspot"));

// ── O QUE É DA GESTÃO ───────────────────────────────────────────────────────
//
// A auditoria de outubro/2026 pegou um vendedor, pelo console do navegador,
// apagando o funil inteiro da empresa, lançando venda para si, inflando a
// própria receita e excluindo colegas da Equipe — tudo com 200. A tela nunca
// mostrou esses botões a ele; a rota é que atendia qualquer login.
//
// Cada porta aqui guarda o MÉTODO e o CAMINHO exatos (Express casa o caminho
// inteiro numa rota, então "/sellers/:id" não pega "/sellers/:id/status") e
// chama next() para o subrouter quando deixa passar. Nada vizinho fecha junto:
// GET /sellers continua aberto, porque é ele que põe o nome no card do Kanban.
//
// Duas famílias:
//   soGestao            — a operação da empresa inteira: funil em massa,
//                         vendas, distribuição de leads. Diretor e gestor.
//   exigeModulo("team") — o cadastro da Equipe (metas, comissões). Segue a
//                         chave "Equipe" da tela de permissões: a gestão tem por
//                         padrão; o vendedor só se o diretor ligar para ele.
router.delete("/leads/all", soGestao);
router.delete("/leads", soGestao);
router.post("/leads/sync", soGestao);
router.post("/sellers/:id/venda", soGestao);
router.post("/vender", soGestao);
router.post("/atualizar-equipe", soGestao);
router.post("/b2b/distribuicao-disc", soGestao);
router.post("/b2b/distribuicao-disc/aplicar", soGestao);
// O WhatsApp é UM por empresa. Conectar (o celular de quem escaneia passa a ser
// o da empresa), desconectar (a empresa inteira fica sem) e testar credenciais
// da API oficial são da gestão; conversar continua com quem tem a chave WhatsApp.
router.post("/whatsapp/connect", soGestao);
router.post("/whatsapp/disconnect", soGestao);
router.post("/whatsapp/test", soGestao);
// As ferramentas de gestor do JOE AI: previsão, auditoria de vendedor, sprint.
router.use("/b2b/gestor", soGestao);
router.post("/sellers", exigeModulo("team"));
router.put("/sellers/:id", exigeModulo("team"));
router.delete("/sellers/:id", exigeModulo("team"));
// O próprio status (online/ocupado/ausente) cada um muda o seu.
router.put("/sellers/:id/status", oProprioOu(exigeModulo("team")));

// O Command Center (as quatro abas) e o GET /pausas, que toda tela consulta.
router.use(commandCenterRouter);
// Command Center › Empresas: provisionar uma empresa e a licença sob medida.
router.use(provisionamentoRouter);
router.use(portalsRouter);
router.use(planosAdminRouter);
router.use(joeMemoriaRouter);
router.use(supportRouter);
router.use(planoRouter);
router.use(copilotRouter);
// Antes do leadsRouter: /leads/sem-dono não pode cair em /leads/:id (issue #5).
router.use(negociosSemDonoRouter);
// Issue #4 (B2): o Histórico (arquivar e desarquivar, fora das métricas).
router.use(historicoRouter);
// Issue #11 (B9): os dados de exemplo (o diretor tira) e a limpeza de testes (Command Center).
router.use(exemplosRouter);
router.use(leadsRouter);
router.use(boardRouter);
router.use(sellersRouter);
router.use(chatRouter);
router.use(settingsRouter);
router.use(analyticsRouter);
router.use(integrationsRouter);
// O WhatsApp pela API oficial da Meta, com as credenciais da empresa (venda de licenças, item 7).
router.use(whatsappOficialRouter);
router.use(agenteRouter);
router.use(auditRouter);
router.use(leadHistoryRouter);
router.use(privateMessagesRouter);
router.use(followupsRouter); // antes das propostas: /proposals/:id pegaria "followups"
router.use(cobrancaAsaasRouter); // a cobrança da proposta aceita pelo Asaas da empresa
router.use(anunciosRouter); // o endereço de captura dos anúncios (Integrações)
router.use(googleAgendaRouter); // o Google Agenda + Meet de cada pessoa
router.use(metaRouter); // a conexão com a Meta (Facebook e Instagram)
router.use(proposalsRouter);
router.use(meetingsRouter);
router.use(notificationsRouter);
router.use(usersRouter);
router.use(perfisRouter);
router.use(impressaoRouter);
router.use(estoqueRouter); // antes de productsRouter: /products/estoque/* não cai em /products/:id
router.use(productsRouter);
router.use(barbeariaRouter); // antes do de Serviços: /servicos/barbearia/... não cai no /servicos/:id
router.use(barbeariaCaixaRouter); // melhorias-102: idem
router.use(barbeariaClubeRouter); // melhorias-106: idem
router.use(barbeariaRetornoRouter); // melhorias-107: idem
router.use(clientes360Router); // melhorias-108: idem
router.use(cuponsRouter); // melhorias-109: idem
router.use(barbeariaLinkRouter); // melhorias-110: idem
router.use(barbeariaEsperaRouter); // melhorias-111: idem
router.use(barbeariaFechamentoRouter); // melhorias-112: idem
router.use(servicosRouter);
router.use(salesRouter);
router.use(commissionsRouter);
router.use(contactsRouter);
router.use(pushRouter);
router.use(aiRouter);
router.use(geminiRouter);
router.use(b2bAiRouter);
router.use(b2bGestorRouter);
router.use(inboxRouter);
router.use(joeRouter);
router.use(funilRouter);
router.use(funilFlowsRouter);
router.use(funilAprovacoesRouter);
router.use(featureFlagsRouter);
router.use(marcaRouter);
router.use(importacaoRouter);
// A migração de outro CRM (HubSpot / CSV): quem pode, por tipo e por fonte, é
// conferido dentro de cada rota (routes/migracao.ts).
router.use(migracaoRouter);
// O Hub Financeiro: caixa, recebedores, split e contas a pagar e a receber (routes/financeiro.ts).
router.use(financeiroRouter);
// O CFO Virtual (melhorias-68): atrás das mesmas portas do Financeiro (/financeiro, acima).
router.use(cfoRouter);
router.use(painelFinanceiroRouter);
router.use(negocioFinanceiroRouter);
// Governança e Auditoria Financeira: a trilha encadeada, a integridade e a verificação de relatórios (routes/governanca.ts).
router.use(governancaRouter);
// Marketing & Tráfego: campanhas, gastos (à mão e CSV), o painel e a chave da captura (routes/marketing.ts).
router.use(marketingRouter);
// Implantação (Customer Success): o quadro do onboarding, alimentado pelos negócios ganhos.
router.use(csRouter);
// Carteira (Farming): MRR, renovações, engajamento e o Radar de Upsell & Churn.
router.use(carteiraRouter);
// A prospecção na rua e a ficha do CNPJ pela Receita (routes/prospeccao.ts).
router.use(prospeccaoRouter);
router.use(atividadeRouter);
router.use(painelRouter);
router.use(metricasRouter);
router.use(resumoRouter);
router.use(acessosRouter);
router.use(objecoesRouter);
router.use(cobrancaRouter);
// A assinatura comprada no app do Google Play e a configuração das lojas no Command Center.
router.use(lojasRouter);
// A exclusão de conta a pedido: Meu perfil e o Command Center (routes/exclusao.ts).
router.use(exclusaoRouter);
// A saúde da plataforma, no Command Center (só o Master Admin).
router.use(saudeRouter);
// Os créditos de IA da empresa e a recarga por Pix (routes/ia-carteira.ts).
router.use(iaCarteiraRouter);
router.use(iaContaRouter); // melhorias-101: a conta de IA da empresa (OpenRouter em 1 clique)
// Os cadastros pelo site que esperam o Master Admin liberar o teste do Pro (routes/liberacao.ts).
router.use(liberacaoRouter);

export default router;
