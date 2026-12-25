// ─────────────────────────────────────────────────────────────────────────────
// Por onde se fala com o Gemini
//
// Existe porque eu construí o Agente lendo GEMINI_BASE_URL e GEMINI_API_KEY, e
// o resto do app — o lib/gemini.ts, que funciona há meses — aceita TAMBÉM o par
// AI_INTEGRATIONS_GEMINI_*. Quando o ambiente usa esse par, o app fala com um
// proxy e o Agente ia direto ao Google, com um nome de modelo que só o proxy
// conhece. O sintoma na tela era "o Gemini não reconheceu o modelo", que aponta
// para o lugar errado: o modelo estava certo, o endereço é que não.
//
// Isto é a regra de resolução extraída num lugar só, para o Agente e o resto do
// app não poderem mais discordar sobre onde fica o Gemini.
//
// NÃO ALTEREI o lib/gemini.ts. Ele funciona, é usado por várias telas, e mexer
// nele para ganhar elegância seria trocar um risco real por uma arrumação.
// Quando alguém for tocá-lo de qualquer forma, esta função está aqui para ele
// passar a usar.
//
// Puro e sem imports: dá para testar as combinações de ambiente em milissegundos.
// ─────────────────────────────────────────────────────────────────────────────

export type Ambiente = Record<string, string | undefined>;

export type EnderecoGemini = {
  /**
   * Base da API, ou undefined para o endereço padrão do Google.
   *
   * Quando vem preenchida, é um proxy, e a URL final é `{base}/models/...` —
   * sem o segmento de versão. É o mesmo formato que o SDK usa com
   * `apiVersion: ""`.
   */
  baseUrl: string | undefined;
  /** A chave que combina com esse endereço. */
  chave: string | undefined;
  /** Verdadeiro quando se está falando com um proxy, e não com o Google. */
  viaProxy: boolean;
};

/**
 * Resolve endereço e chave do Gemini a partir do ambiente.
 *
 * A regra é a mesma do lib/gemini.ts, e a ordem importa:
 *
 *  · GEMINI_BASE_URL tem precedência sobre AI_INTEGRATIONS_GEMINI_BASE_URL.
 *  · COM proxy, a chave do proxy vem primeiro — a chave real do Google não
 *    serve para ele, e usá-la daria um 401 confuso.
 *  · SEM proxy, só a chave real do Google faz sentido. Usar a do proxy contra
 *    o Google seria mandar uma credencial que não é dele.
 */
export function enderecoGemini(env: Ambiente = process.env): EnderecoGemini {
  const proxy = (env.GEMINI_BASE_URL ?? env.AI_INTEGRATIONS_GEMINI_BASE_URL ?? "").trim();
  const chave = (
    proxy
      ? (env.AI_INTEGRATIONS_GEMINI_API_KEY ?? env.GEMINI_API_KEY ?? "")
      : (env.GEMINI_API_KEY ?? "")
  ).trim();
  return {
    baseUrl: proxy || undefined,
    chave: chave || undefined,
    viaProxy: Boolean(proxy),
  };
}
