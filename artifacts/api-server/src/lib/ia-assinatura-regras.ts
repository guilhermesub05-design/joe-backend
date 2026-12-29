// ─────────────────────────────────────────────────────────────────────────────
// "Traga a sua assinatura" — regras de escolha do provedor de IA
//
// O QUE ISTO RESOLVE
//
// Hoje toda chamada de IA do JOE sai na chave do Gemini da plataforma: quem
// paga a conta é você, e ela cresce com o número de clientes. A partir daqui a
// empresa pode cadastrar a CHAVE DE API dela — começando pela OpenAI — e as
// chamadas daquela conta passam a sair na assinatura dela.
//
// UMA ARMADILHA QUE PRECISA ESTAR ESCRITA NA TELA
//
// Assinatura do ChatGPT (Plus/Pro) NÃO dá acesso à API. São produtos
// separados: a mensalidade serve para usar o chat no site da OpenAI; para um
// sistema consumir os modelos é preciso uma chave da plataforma de API, com
// cadastro e cobrança por uso próprios. Sem esse aviso, todo cliente vai colar
// a senha do ChatGPT no campo e concluir que o JOE está quebrado.
//
// POR QUE O ARQUIVO É SEPARADO E SEM IMPORTS
//
// Aqui mora só a DECISÃO — nada de rede, banco ou SDK. Assim a regra é testada
// em milissegundos e continua legível: é ela que determina de quem sai o
// dinheiro de cada chamada, e isso não pode ficar espalhado no meio do motor.
// ─────────────────────────────────────────────────────────────────────────────

export type Provedor = "gemini" | "openai";

/**
 * O que a chamada está fazendo. Existe porque nem toda tarefa deve mudar de
 * provedor junto com a chave — ver `escolherProvedor`.
 */
export type Tarefa =
  /** Análise de reunião do Copilot: manda o ÁUDIO junto com o prompt. */
  | "copilot"
  /** Texto em geral: JOE, JOE AI, Gestor, suporte, funil. */
  | "texto";

/**
 * A chave da OpenAI serve?
 *
 * A checagem é de FORMATO, não de validade — só a OpenAI sabe se a chave está
 * ativa, e descobrir isso custa uma chamada de rede. O que esta função impede
 * é o erro comum: a pessoa colar ali a senha da conta, o e-mail, ou o token do
 * ChatGPT. Nesses casos a resposta certa é "isso não parece uma chave de API",
 * na hora de salvar — e não um erro obscuro três telas depois.
 *
 * Formatos aceitos hoje: `sk-...` (clássica), `sk-proj-...` (por projeto) e
 * `sk-svcacct-...` (conta de serviço). O piso de 20 caracteres é folgado de
 * propósito: a OpenAI já mudou o comprimento das chaves mais de uma vez, e
 * recusar uma chave boa por causa disso seria pior que aceitar uma ruim.
 */
export function chaveOpenAiParecePlausivel(bruta?: string | null): boolean {
  const k = (bruta ?? "").trim();
  if (!k.startsWith("sk-")) return false;
  if (k.length < 20 || k.length > 200) return false;
  // Chave de API não tem espaço nem quebra de linha; se tem, veio de um colar
  // torto ou não é chave.
  if (/\s/.test(k)) return false;
  return true;
}

/**
 * Qual provedor atende esta chamada.
 *
 * Duas regras, nesta ordem:
 *
 *  1. COPILOT É SEMPRE GEMINI. Não é preferência: é a única das tarefas que
 *     manda o áudio da reunião inteiro junto com o prompt, e o modelo escuta
 *     tom e hesitação. Na OpenAI o mesmo trabalho exige transcrever antes num
 *     endpoint separado (Whisper) e analisar só o texto — mais uma chamada, e
 *     a análise perde justamente o que a torna útil. Enquanto esse caminho não
 *     existir de verdade, mandar o Copilot para a OpenAI seria entregar menos
 *     e chamar de escolha do cliente.
 *
 *  2. TEM CHAVE, USA A CHAVE. Fora o Copilot, se a empresa cadastrou uma chave
 *     OpenAI plausível, as chamadas dela saem por lá. Sem chave, Gemini — que
 *     continua sendo o padrão da plataforma.
 *
 * Note que não há seletor de provedor: a presença da chave É a escolha. Menos
 * um estado para o cliente configurar errado.
 */
export function escolherProvedor(opts: {
  chaveOpenAi?: string | null;
  tarefa: Tarefa;
}): Provedor {
  // melhorias-101: o Copilot da empresa com conta própria também sai por ela (o áudio é transcrito
  // na conta dela e a análise vem do texto); isto continua valendo só para a IA da plataforma.
  if (opts.tarefa === "copilot") return "gemini";
  return chaveOpenAiParecePlausivel(opts.chaveOpenAi) ? "openai" : "gemini";
}

/**
 * Explica ao usuário, em uma frase, de onde vem a IA daquela conta. Vai para a
 * tela de Configurações — sem isto, "cadastrei a chave e não sei se pegou" é
 * uma pergunta de suporte garantida. melhorias-101: a empresa cliente só tem IA
 * pela conta dela; a da plataforma (a do Master Admin) continua com a de sempre.
 */
export function descreverOrigemDaIA(chaveOpenAi?: string | null, plataforma = false): string {
  if (!chaveOpenAi || !String(chaveOpenAi).trim()) {
    return plataforma
      ? "Vocês usam a IA do JOE, com as conversas do plano (o consumo está em Minha IA). Conectar a conta de IA da empresa é opcional."
      : "Sem conta de IA conectada: a IA do JOE fica desligada até você conectar a OpenRouter (1 clique) aqui embaixo.";
  }
  if (!chaveOpenAiParecePlausivel(chaveOpenAi)) {
    return plataforma
      ? "A chave salva não parece uma chave de API: a IA continua sendo a do JOE, com as conversas do plano."
      : "A chave salva não parece uma chave de API: a IA do JOE fica desligada até você conectar a OpenRouter (1 clique) aqui embaixo.";
  }
  const conta = NOME_DA_CONTA[contaDaChave(chaveOpenAi) ?? "openai"];
  return `Usando a conta de IA da sua empresa (${conta}): o que a IA do JOE gasta é cobrado direto lá, não pelo JOE.`;
}

// ── A conta de IA do cliente (melhorias-101) ───────────────────────────────
// O JOE não vende tokens: a empresa conecta a conta DELA (a OpenRouter, em 1
// clique, ou cola uma chave da OpenAI) e paga direto lá o que usar. O texto, o
// áudio (transcrição) e a voz do JOE saem dessa conta.

/** As contas que o JOE sabe usar. A OpenRouter é a do "1 clique" (OAuth PKCE). */
export type ContaDeIa = "openrouter" | "openai";
export const NOME_DA_CONTA: Record<ContaDeIa, string> = { openrouter: "OpenRouter", openai: "OpenAI" };

/** A chave da OpenRouter começa por "sk-or-" (a da OpenAI, por "sk-" e outra coisa). */
export function contaDaChave(bruta?: string | null): ContaDeIa | null {
  if (!chaveOpenAiParecePlausivel(bruta)) return null;
  return String(bruta).trim().startsWith("sk-or-") ? "openrouter" : "openai";
}

/** Os modelos da conta do cliente (cada um troca por variável de ambiente, sem publicar). */
export const MODELO_OPENROUTER_PADRAO = "openai/gpt-4o-mini";
export const MODELO_TRANSCRICAO_PADRAO: Record<ContaDeIa, string> = { openrouter: "openai/whisper-1", openai: "whisper-1" };
export const MODELO_VOZ_PADRAO: Record<ContaDeIa, string> = { openrouter: "openai/gpt-4o-mini-tts-2025-12-15", openai: "gpt-4o-mini-tts" };
export const VOZ_PADRAO = "onyx";

/** A frase de quando a empresa cliente ainda não conectou a conta de IA. */
export const RECADO_SEM_CONTA =
  "A IA do JOE usa a conta de IA da sua empresa, e ela ainda não está conectada. Em Configurações › Minha IA, conecte a OpenRouter em 1 clique: os tokens são cobrados direto na conta de vocês.";

/**
 * A frase da empresa cliente que chegou à IA da plataforma sem passar pela conta dela: sem conta (a de
 * conectar), com uma chave salva que não é chave de API, ou numa parte do JOE que ainda não sai pela conta.
 */
export function recadoSemConta(chave?: string | null): string {
  if (!chave || !String(chave).trim()) return RECADO_SEM_CONTA;
  if (!contaDaChave(chave)) return "A chave de IA salva em Configurações › Minha IA não é uma chave de API. Conecte a OpenRouter em 1 clique (ou cole a chave certa) para ligar a IA do JOE.";
  return "Esta parte do JOE ainda não sai pela conta de IA da sua empresa.";
}

/** O status HTTP que a mensagem de erro do provedor carrega ("OpenRouter: HTTP 402 ..."). */
export function statusDoErro(err: unknown): number | null {
  const m = /\bHTTP (\d{3})\b/.exec(err instanceof Error ? err.message : String(err ?? ""));
  return m ? Number(m[1]) : null;
}

/** A frase de quando a conta de IA da empresa falhou: sem crédito, chave recusada, limite, ou fora do ar. */
export function recadoDaContaQueFalhou(err: unknown, chave?: string | null): string {
  const conta = NOME_DA_CONTA[contaDaChave(chave) ?? "openrouter"];
  const s = statusDoErro(err);
  if (s === 402) return `A conta de IA da sua empresa está sem crédito. Adicione crédito na ${conta} e tente de novo — o JOE não cobra pela IA.`;
  if (s === 401 || s === 403) return `A ${conta} recusou a chave de IA da sua empresa (ela foi apagada ou desconectada). Conecte de novo em Configurações › Minha IA.`;
  if (s === 429) return `A conta de IA da sua empresa bateu o limite de uso da ${conta} por agora. Tente de novo em instantes.`;
  return `A conta de IA da sua empresa (${conta}) não respondeu agora. Tente de novo em instantes; se continuar, confira em Configurações › Minha IA.`;
}

/**
 * Modelo padrão da OpenAI para as tarefas de texto do JOE.
 *
 * Fica aqui, e não escondido no meio do cliente HTTP, porque é uma decisão de
 * produto: mexe no custo de quem cadastrou a chave. `gpt-4o-mini` é o degrau
 * barato e rápido, adequado ao que o JOE pede (classificar, resumir, escrever
 * mensagem curta). Quem quiser outro pode sobrescrever por variável de
 * ambiente sem tocar no código.
 */
export const MODELO_OPENAI_PADRAO = "gpt-4o-mini";
