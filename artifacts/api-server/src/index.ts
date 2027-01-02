// Primeiro de tudo: o rastro do arranque (só no PC). Ver lib/rastro-local.ts.
import { ligarIdentidadeDaMarca } from "./lib/marca-identidade";
import { carregarIdentidades } from "./lib/marca";
import { ligarDominios } from "./lib/dominio";
import { contextoIa } from "./lib/ia-carteira";
import { migrarPlanosM54 } from "./lib/planos-m54";
import { migrarPlanosPme } from "./lib/planos-pme";
import { migrarGratuitoIsca, corrigirDatasDaCarteira, migrarGradeEnxuta } from "./lib/planos-coerencia";
import { migrarHistoricoB2 } from "./lib/historico-b2";
import { migrarSuporteB10, ligarChecadorDoSuporte } from "./lib/suporte";
import { aposentarAvisoAntigoDaIa } from "./lib/ia-carteira";
import { configDosPlanos } from "./lib/planos-config";
import { rastro } from "./lib/rastro-local";
import app from "./app";
import { aquecerConexoes, isDatabaseConfigured, pool } from "@workspace/db";
import { logger } from "./lib/logger";
import { ensureSchema, ehCorridaDeArranque } from "./lib/ensure-schema";
import { seed } from "./lib/seed";
import { loadGeminiKeysFromDb } from "./routes/settings";
import { describeDbError } from "./lib/db-error";
import { largarTodasAsSessoes, onInboundAviso, resumeWppSessions } from "./lib/whatsapp";
import { localDasSessoes } from "./lib/whatsapp-pasta-disco";
import { pastaParaListar } from "./lib/whatsapp-pasta";
import { iniciarProcessos } from "./lib/processos";
import { ligarPonteDoWhatsapp } from "./lib/whatsapp-ponte";
import { initFunilSocket, soltarClientesDoTempoReal, getIo } from "./lib/funil/realtime";
import { ligarAgentesDeImpressao } from "./lib/impressao";
import { startFunilScheduler } from "./lib/funil/engine";
import { startResumoSemanalScheduler } from "./lib/resumo-envio";
import { startLembretesDoTesteScheduler } from "./lib/teste-ativacao-banco";
import { startDemonstracoesScheduler } from "./lib/demonstracao";
import { startCobrancaScheduler } from "./lib/cobranca-banco";
import { aoReceberEntrada, iniciarOficiais } from "./lib/whatsapp-oficial";
import { avisarMensagemDoWhatsapp, iniciarFilaDoPush } from "./lib/push";
import { iniciarFollowups } from "./lib/followup";
import { iniciarAgendados } from "./lib/emails-agendados";
import { iniciarLembretes } from "./lib/email-lembretes";
import { iniciarSequencias } from "./lib/email-sequencias";
import { ligarAlertasDeRisco } from "./lib/agente/briefing";
import { ligarFilaDaMeta } from "./lib/meta";
import { iniciarVarreduraAsaas } from "./lib/asaas-empresa";
import { resumoDaMensagem } from "./lib/push-regras";
import { startFlowEngineScheduler, initFlowEngineWhatsappBridge } from "./lib/funil/flow-engine";
import { seedFeatureFlags } from "./lib/feature-flags";
import { semearPlanoRecursos } from "./lib/plano-banco";
import { alertarFalha, registrarEstadoDoAlerta } from "./lib/alerta";
import { criarRegistroDeFalha } from "./lib/falha-segura";
import { conferirAgente } from "./lib/agente/agente";
import { migrarObjecoesDasReunioes } from "./lib/objecoes-banco";
import { iniciarAmostraDaMaquina } from "./lib/maquina";
import { iniciarConsumoIa } from "./lib/consumo-ia";
import { usarCotaDaVoz } from "./lib/joe_voice";
import { cotaDoBanco } from "./lib/voz-cota";
import { iniciarFilaDaMigracao } from "./lib/migracao-fila";

// Rede de segurança: um evento 'error' não tratado numa conexão de rede (ex.:
// o Gemini, o WhatsApp ou qualquer API externa fecha uma conexão keep-alive
// ociosa e o Node/undici emite 'error' sem ninguém escutando) por padrão
// DERRUBA O PROCESSO INTEIRO — tira o CRM do ar pra TODOS os usuários por
// causa de UMA chamada de rede instável em UM lugar só (já aconteceu:
// "TypeError: terminated" / "ECONNRESET" vindo do fetch nativo). Registrar
// esses handlers bem no início, antes de qualquer coisa subir, vira uma rede
// de segurança: loga o erro e mantém o servidor de pé, em vez de matar tudo.
//
// Manter de pé, porém, não é o bastante: até aqui o log era escrito e ninguém
// lia. A descoberta de que algo quebrou dependia de um cliente reclamar. O
// alertarFalha manda uma mensagem no WhatsApp configurado em ALERTA_WHATSAPP —
// sem a variável, vira no-op e nada muda.
//
// E registrar a falha nunca pode virar outra falha: se o próprio logger
// quebrar, o handler não pode lançar de novo — cada exceção dispararia o
// handler outra vez, num laço que trava o servidor (ver lib/falha-segura.ts).
rastro("módulos carregados");

const registrarFalha = criarRegistroDeFalha({
  log: (mensagem, err) => logger.error({ err }, mensagem),
  alertar: (titulo, err) => alertarFalha(titulo, err),
});
process.on("uncaughtException", (err) => {
  registrarFalha("[uncaughtException] erro não tratado — servidor segue rodando", "Exceção não tratada", err);
});
process.on("unhandledRejection", (reason) => {
  rastro(`PROMISE REJEITADA: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`);
  registrarFalha("[unhandledRejection] promise rejeitada sem catch — servidor segue rodando", "Promise rejeitada sem catch", reason);
});

// PORT is provided by the platform (Replit workflow / Hostinger). Fall back to a
// sane default instead of crashing, so the server always boots for deploy health checks.
const rawPort = process.env["PORT"] ?? "8080";

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

if (!isDatabaseConfigured) {
  logger.warn(
    "DATABASE_URL não configurada — o servidor vai iniciar, mas login e dados só funcionarão após configurar o banco PostgreSQL.",
  );
}

rastro(`chamando listen na porta ${port}`);
const httpServer = app.listen(port, async (err) => {
  if (err) {
    rastro(`listen FALHOU na porta ${port}: ${err.message}`);
    // console.error e não só o logger: se a thread do logger não subiu, o
    // motivo de o servidor não ter subido sumiria junto.
    console.error(`[JOE] Não consegui usar a porta ${port}: ${err.message}`);
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  rastro(`escutando na porta ${port}`);
  // Uma linha que aparece no terminal mesmo quando o logger (pino-pretty, numa
  // thread) não aparece: no PC, é assim que se sabe que o JOE está no ar.
  if (process.env.NODE_ENV !== "production") console.log(`[JOE] No ar: http://localhost:${port}`);
  logger.info({ port }, "Server listening");
  registrarEstadoDoAlerta();
  conferirAgente();
  // O Command Center: a amostra de CPU e memória (5 s) e o consumo de IA,
  // gravado de minuto em minuto (lib/maquina.ts, lib/consumo-ia.ts).
  iniciarAmostraDaMaquina();
  if (isDatabaseConfigured) iniciarConsumoIa();
  if (isDatabaseConfigured) usarCotaDaVoz(cotaDoBanco);

  // Tempo real do Funil de Vendas: painel do vendedor atualiza sem F5 (mesmo
  // servidor HTTP, sem porta nova) + varredura da memória temporal ("volto às 14h").
  initFunilSocket(httpServer);
  ligarAgentesDeImpressao(getIo()); // melhorias-154: o JOE Print Bridge (namespace /print-agent)

  // Um dono só para o WhatsApp (lib/processos.ts). A hospedagem roda mais de
  // um processo do JOE ao mesmo tempo; o WhatsApp aceita uma conexão por
  // aparelho. Só o dono reconecta o WhatsApp de TODAS as empresas que já
  // estavam pareadas (sem isto, depois de cada deploy só quem abrisse a tela do
  // WhatsApp voltaria a ter disparo e funil) e roda as rotinas abaixo; os
  // outros repassam a ele os pedidos da API e do tempo real. Vem DEPOIS do
  // socket.io: o repasse embrulha quem já escuta o servidor.
  iniciarProcessos(httpServer, {
    pastaDasSessoes: JSON.stringify(localDasSessoes()),
    pastaDoMarcador: pastaParaListar(localDasSessoes()),
    aoAssumir: () => resumeWppSessions(),
    aoLargar: async ({ salvar }) => {
      await largarTodasAsSessoes({ salvar });
      soltarClientesDoTempoReal();
    },
  });
  // O estado do WhatsApp e o conectar/desconectar pelo banco, para os
  // processos que não alcançam o dono (lib/whatsapp-ponte.ts).
  ligarPonteDoWhatsapp();
  startFunilScheduler();

  // Construtor Visual de Funil: liga o motor de fluxo às mensagens reais do
  // WhatsApp (retomada por resposta) e ao scheduler de timeouts (retomada por
  // tempo — nó `delay` ou branch "não respondeu em X min").
  initFlowEngineWhatsappBridge();
  startFlowEngineScheduler();

  // Resumo semanal por e-mail para a gestão (segunda, 8h de Brasília).
  if (isDatabaseConfigured) startResumoSemanalScheduler();
  // As dicas do teste grátis (1º, 3º, 7º e 12º dia) para quem se cadastrou pelo site.
  if (isDatabaseConfigured) startLembretesDoTesteScheduler();
  // A limpeza das empresas de exemplo da demonstração sem cadastro (4 h de vida).
  if (isDatabaseConfigured) startDemonstracoesScheduler();
  // Cobrança automática: suspende quem passou da carência sem pagar e volta ao
  // Gratuito quem cancelou e terminou o período pago (lib/cobranca-banco.ts).
  if (isDatabaseConfigured) startCobrancaScheduler();
  // As empresas com a API oficial do WhatsApp ligada (relidas a cada minuto, em todo processo).
  if (isDatabaseConfigured) iniciarOficiais();
  // As notificações no celular (lib/push.ts): a fila de 30 em 30 s (no processo dono)
  // e o aviso de cada mensagem nova do WhatsApp (pela sessão do QR ou pela API oficial).
  if (isDatabaseConfigured) {
    iniciarFilaDoPush();
    iniciarFollowups();
    iniciarAgendados();
    iniciarLembretes();
    iniciarSequencias();
    ligarAlertasDeRisco(); // rodada 2 do Jarvis: o alerta de risco, de hora em hora
    ligarFilaDaMeta(); // os avisos da Meta guardados no banco (leads), de 30 em 30 s
    iniciarVarreduraAsaas();
    onInboundAviso((empresa, telefone, texto, midia, nome, jid) => {
      void avisarMensagemDoWhatsapp({ empresaId: empresa, telefone, nome, resumo: resumoDaMensagem(texto, midia), conversa: jid }).catch(() => undefined);
    });
    aoReceberEntrada((empresa, telefone, texto, tipo, nome) => {
      void avisarMensagemDoWhatsapp({ empresaId: empresa, telefone, nome, resumo: resumoDaMensagem(texto, tipo), conversa: `${telefone}@s.whatsapp.net` }).catch(() => undefined);
    });
  }

  if (!isDatabaseConfigured) return;

  try {
    await pool.query("select 1");
    logger.info("Conexão com o banco de dados OK.");
  } catch (connErr) {
    const info = describeDbError(connErr);
    rastro(`banco inacessível: ${info.messages.join(" | ")}`);
    logger.error(
      { dbError: info.messages, code: info.code },
      `FALHA AO CONECTAR NO BANCO: ${info.messages.join(" | ")}${info.hint ? ` — DICA: ${info.hint}` : ""}`,
    );
    return;
  }

  try {
    // melhorias-99: a Hostinger liga dois processos juntos a cada deploy. Estes passos rodam a cada arranque e
    // conferem antes de criar; se os dois esbarram criando a mesma coisa ao mesmo tempo (23505, XX000, deadlock),
    // este espera um pouco e roda de novo, e o "já existe" vira o caminho normal. Na 98, um dos processos ficou
    // sem terminar de ligar por isso (sem as chaves de IA do Command Center, entre outras coisas).
    for (let tentativa = 1; ; tentativa++) {
      try {
        await ensureSchema();
        // melhorias-54: a escada nova dos planos (uma vez só; antes do seed e da semeadura da matriz).
        await migrarPlanosM54();
        // Reformulação PME (#17): a matriz passa à tabela nova e quem já paga mantém o que tinha (uma vez só).
        await migrarPlanosPme();
        // Issue #35: o Gratuito volta como isca (os Contatos entram nele na matriz gravada; uma vez só).
        await migrarGratuitoIsca();
        // Grade enxuta (#37): o agente no Essential e as campanhas no Pro, com herança para quem já paga (uma vez só).
        await migrarGradeEnxuta();
        await corrigirDatasDaCarteira().catch(() => 0);
        // Issue #4 (B2): o importado aberto e antigo vai para o Histórico, com aviso e desfazer (uma vez só).
        await migrarHistoricoB2();
        // Issue #12 (B10): os chamados de antes ganham prazo e conversa (só onde falta). Não segura o boot.
        await migrarSuporteB10().catch((err) => logger.warn({ msg: err instanceof Error ? err.message : String(err) }, "[suporte] a migração B10 falhou"));
        // Issue #33: o aviso antigo "Conecte a IA da sua empresa" (de antes da IA inclusa) sai do sino como lido.
        await aposentarAvisoAntigoDaIa().catch(() => 0);
        // As objeções das reuniões do Copilot de antes da memória de objeções (uma vez só).
        await migrarObjecoesDasReunioes();
        await seed();
        await seedFeatureFlags();
        await semearPlanoRecursos();
        break;
      } catch (corrida) {
        const code = describeDbError(corrida).code;
        if (tentativa >= 4 || !ehCorridaDeArranque(code)) throw corrida;
        logger.warn({ code, tentativa }, "[arranque] esbarrei no outro processo preparando o banco: tento de novo");
        await new Promise((r) => setTimeout(r, 700 + Math.floor(Math.random() * 1300)));
      }
    }
    // As cotas, os tokens e o catálogo do Custom que o Command Center gravou.
    await configDosPlanos();
    await loadGeminiKeysFromDb();
    // melhorias-82: a identidade da IA das empresas com marca própria publicada (e de novo a cada 10 minutos,
    // porque o direito muda sem a marca mudar: plano, licença, mensalidade).
    ligarIdentidadeDaMarca(() => contextoIa.getStore()?.ownerId ?? null);
    await carregarIdentidades();
    setInterval(() => { void carregarIdentidades(); }, 10 * 60_000).unref();
    // melhorias-84: os endereços das empresas (subdomínio e domínio próprio) e as conferências do DNS.
    ligarDominios();
    // A migração de outro CRM nos bastidores: só depois do schema pronto.
    iniciarFilaDaMigracao();
    // Issue #12 (B10): o aviso do SLA do suporte (80% e estouro), a cada 5 minutos.
    ligarChecadorDoSuporte();
    logger.info("Seed completo — B2B APP pronto.");
    rastro("banco pronto (schema e seed)");
    // Conexões quentes com o banco (lib/db): a primeira tela depois de uma
    // pausa não espera abrir conexão. A cada 2 min, bem antes dos 5 min em que
    // uma conexão parada é fechada.
    void aquecerConexoes();
    // A cada 45 s (as paradas fecham em 1 min): duas conexões sempre prontas.
    setInterval(() => { void aquecerConexoes(); }, 45_000).unref?.();
  } catch (seedErr) {
    const info = describeDbError(seedErr);
    rastro(`erro no setup do banco: ${info.messages.join(" | ")}`);
    logger.error(
      { err: seedErr, dbError: info.messages, code: info.code },
      `Erro no setup inicial do banco: ${info.messages.join(" | ")}${info.hint ? ` — DICA: ${info.hint}` : ""}`,
    );
  }
});
