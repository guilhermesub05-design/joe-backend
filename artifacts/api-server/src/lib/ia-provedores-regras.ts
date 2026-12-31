// ─────────────────────────────────────────────────────────────────────────────
// Issue #38 (linha direta de IA): os provedores em que a empresa pode comprar IA direto — Anthropic, OpenAI,
// Google e Meta — mais a OpenRouter (o "1 clique" de antes). Regras puras, sem banco.
//
// Os quatro falam o formato de chat da OpenAI (cada um tem o endereço compatível), então o mesmo cliente HTTP do
// JOE serve para todos: muda só o endereço, o modelo e a chave. A chave da empresa NUNCA volta ao navegador: a
// tela recebe a máscara (mascararChave) e o nome do provedor.
//
// O custo por conversa é ESTIMATIVA (1 conversa = 4.000 tokens; conta-se 3.000 de entrada e 1.000 de saída),
// pelo preço de tabela em dólar de cada modelo. Muda no provedor; a tela diz que é estimativa e leva à tabela dele.
// ─────────────────────────────────────────────────────────────────────────────

export type ProvedorDireto = "anthropic" | "openai" | "google" | "meta";
export type ContaDeIaDireta = ProvedorDireto | "openrouter";

export type Provedor = {
  chave: ProvedorDireto;
  nome: string;
  /** O endereço compatível com o formato da OpenAI (a variável de ambiente troca, para teste ou proxy). */
  base: string;
  variavelDaBase: string;
  /** O modelo recomendado e testado (o teste de conexão usa este). */
  modelo: string;
  modelos: readonly { id: string; nome: string; nota: string }[];
  /** Dólares por 1 milhão de tokens (entrada, saída) do modelo recomendado — estimativa de tabela. */
  precoUsd: { entrada: number; saida: number };
  creditos: string;
  chaves: string;
  precos: string;
  passos: readonly string[];
  /** O provedor faz transcrição e voz pela mesma chave? (Senão, o áudio sai pela IA do JOE, da franquia.) */
  audio: boolean;
};

export const TOKENS_ENTRADA_POR_CONVERSA = 3000;
export const TOKENS_SAIDA_POR_CONVERSA = 1000;

export const PROVEDORES: Readonly<Record<ProvedorDireto, Provedor>> = {
  anthropic: {
    chave: "anthropic", nome: "Anthropic (Claude)", base: "https://api.anthropic.com/v1", variavelDaBase: "IA_BASE_ANTHROPIC",
    modelo: "claude-haiku-4-5",
    modelos: [
      { id: "claude-haiku-4-5", nome: "Claude Haiku 4.5", nota: "Recomendado: rápido e barato para o agente e as tarefas do CRM." },
      { id: "claude-sonnet-4-5", nome: "Claude Sonnet 4.5", nota: "Mais caro: para quem quer respostas mais elaboradas." },
    ],
    precoUsd: { entrada: 1, saida: 5 },
    creditos: "https://console.anthropic.com/settings/billing", chaves: "https://console.anthropic.com/settings/keys", precos: "https://www.anthropic.com/pricing#api",
    passos: ["Entre no Console da Anthropic e, em Billing, compre créditos (cartão).", "Em API Keys, crie uma chave (começa com sk-ant-).", "Cole a chave aqui e clique em Testar conexão."],
    audio: false,
  },
  openai: {
    chave: "openai", nome: "OpenAI", base: "https://api.openai.com/v1", variavelDaBase: "OPENAI_BASE_URL",
    modelo: "gpt-4o-mini",
    modelos: [
      { id: "gpt-4o-mini", nome: "GPT-4o mini", nota: "Recomendado: o mais barato com boa qualidade para o CRM." },
      { id: "gpt-4.1-mini", nome: "GPT-4.1 mini", nota: "Um pouco mais caro, respostas mais longas e precisas." },
    ],
    precoUsd: { entrada: 0.15, saida: 0.6 },
    creditos: "https://platform.openai.com/settings/organization/billing/overview", chaves: "https://platform.openai.com/api-keys", precos: "https://openai.com/api/pricing",
    passos: ["Entre na plataforma da OpenAI e, em Billing, adicione créditos.", "Em API keys, crie uma chave (começa com sk-).", "Cole a chave aqui e clique em Testar conexão."],
    audio: true,
  },
  google: {
    chave: "google", nome: "Google (Gemini)", base: "https://generativelanguage.googleapis.com/v1beta/openai", variavelDaBase: "IA_BASE_GOOGLE",
    // Validação da 131: com a chave do AI Studio, o Google respondeu que o gemini-2.5-flash não está liberado;
    // o recomendado passa a ser o mesmo da IA do JOE (gemini-3.6-flash, que tem plano gratuito para testar).
    // Preço de tabela a partir de 01/01/2027 (US$ 1,50 entrada / US$ 7,50 saída por milhão).
    modelo: "gemini-3.6-flash",
    modelos: [
      { id: "gemini-3.6-flash", nome: "Gemini 3.6 Flash", nota: "Recomendado: rápido, o mesmo da IA do JOE, e tem plano gratuito para testar." },
      { id: "gemini-2.5-flash", nome: "Gemini 2.5 Flash", nota: "Alternativa: só se o projeto ainda tiver acesso a ele." },
    ],
    precoUsd: { entrada: 1.5, saida: 7.5 },
    creditos: "https://aistudio.google.com/app/plan_information", chaves: "https://aistudio.google.com/app/apikey", precos: "https://ai.google.dev/gemini-api/docs/pricing",
    passos: ["No Google AI Studio, crie o projeto (o plano gratuito serve para testar; para usar com clientes, ative o faturamento, que não usa os dados para treino).", "Em Get API key, crie uma chave (começa com AIza ou AQ.).", "Cole a chave aqui e clique em Testar conexão."],
    audio: false,
  },
  meta: {
    chave: "meta", nome: "Meta (Llama)", base: "https://api.llama.com/compat/v1", variavelDaBase: "IA_BASE_META",
    modelo: "Llama-4-Maverick-17B-128E-Instruct-FP8",
    modelos: [
      { id: "Llama-4-Maverick-17B-128E-Instruct-FP8", nome: "Llama 4 Maverick", nota: "Recomendado: o modelo geral da Meta para conversa." },
      { id: "Llama-3.3-70B-Instruct", nome: "Llama 3.3 70B", nota: "Alternativa mais antiga, também testada." },
    ],
    precoUsd: { entrada: 0.2, saida: 0.6 },
    creditos: "https://llama.developer.meta.com/", chaves: "https://llama.developer.meta.com/", precos: "https://llama.developer.meta.com/",
    passos: ["Entre no Llama Developer da Meta e ative o acesso à API (e o faturamento, se pedir).", "Em API keys, crie uma chave (começa com LLM|).", "Cole a chave aqui e clique em Testar conexão."],
    audio: false,
  },
};

export const ORDEM_DOS_PROVEDORES: readonly ProvedorDireto[] = ["anthropic", "openai", "google", "meta"];

/** De qual provedor é a chave, pelo formato. Nada de chave com espaço, curta ou longa demais. */
export function provedorDaChave(bruta?: string | null): ContaDeIaDireta | null {
  const k = String(bruta ?? "").trim();
  if (k.length < 20 || k.length > 300 || /\s/.test(k)) return null;
  if (k.startsWith("sk-ant-")) return "anthropic";
  if (k.startsWith("sk-or-")) return "openrouter";
  if (k.startsWith("sk-")) return "openai";
  // A chave do Google: a clássica (AIza + 35) e a nova do AI Studio, que começa com "AQ." (validação da 130).
  if (/^AIza[0-9A-Za-z_-]{35}$/.test(k) || /^AQ\.[A-Za-z0-9._-]{20,250}$/.test(k)) return "google";
  if (k.startsWith("LLM|")) return "meta";
  return null;
}

/** A máscara que a tela mostra: o começo que diz o provedor e os 4 últimos. Nunca a chave. */
export function mascararChave(bruta?: string | null): string | null {
  const k = String(bruta ?? "").trim();
  if (!k) return null;
  const inicio = k.startsWith("sk-ant-") ? "sk-ant-" : k.startsWith("sk-or-") ? "sk-or-" : k.startsWith("sk-") ? "sk-" : k.startsWith("AIza") ? "AIza" : k.startsWith("AQ.") ? "AQ." : k.startsWith("LLM|") ? "LLM|" : "";
  return `${inicio}••••${k.slice(-4)}`;
}

/** O custo estimado de uma conversa (dólar e real), pelo modelo recomendado. */
export function custoPorConversa(p: Pick<Provedor, "precoUsd">, dolar = 5.5): { usd: number; brl: number } {
  const usd = (TOKENS_ENTRADA_POR_CONVERSA * p.precoUsd.entrada + TOKENS_SAIDA_POR_CONVERSA * p.precoUsd.saida) / 1_000_000;
  return { usd: Math.round(usd * 100000) / 100000, brl: Math.round(usd * dolar * 1000) / 1000 };
}

/** O endereço em vigor do provedor (a variável de ambiente troca). */
export function baseDoProvedor(p: Provedor, env: Record<string, string | undefined> = process.env): string {
  return (env[p.variavelDaBase] ?? p.base).trim().replace(/\/+$/, "");
}

/** O modelo em vigor do provedor (IA_MODELO_<PROVEDOR> troca, para um dos recomendados ou outro). */
export function modeloDoProvedor(p: Provedor, env: Record<string, string | undefined> = process.env): string {
  return (env[`IA_MODELO_${p.chave.toUpperCase()}`] ?? "").trim() || p.modelo;
}

/** O pedido do teste de conexão: uma conversa de 1 token no modelo recomendado (quase nada de custo). */
export function pedidoDeTeste(p: Provedor, chave: string, env: Record<string, string | undefined> = process.env) {
  return {
    url: `${baseDoProvedor(p, env)}/chat/completions`,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${chave.trim()}` },
      // O Gemini 3 pensa antes de responder; no teste, pensar pouco deixa a resposta rápida.
      body: JSON.stringify({ model: modeloDoProvedor(p, env), messages: [{ role: "user", content: "Responda só: ok" }], max_tokens: 1, ...(p.chave === "google" ? { reasoning_effort: "low" } : {}) }),
    },
  };
}

/** Quanto o teste de conexão espera o provedor (o Gemini 3 pode levar alguns segundos). */
export const SEGUNDOS_DO_TESTE = 45;

/** O que o teste diz à pessoa, pelo status da resposta do provedor (sem repetir nada da chave). */
export function resultadoDoTeste(nome: string, status: number | null | "demorou"): { ok: boolean; mensagem: string } {
  if (status === "demorou") return { ok: false, mensagem: `A ${nome} demorou mais de ${SEGUNDOS_DO_TESTE} s para responder. Tente de novo; se repetir, troque o modelo para a alternativa.` };
  if (status !== null && status >= 200 && status < 300) return { ok: true, mensagem: `Conectado: a ${nome} respondeu.` };
  if (status === 401 || status === 403) return { ok: false, mensagem: `A ${nome} recusou a chave. Confira se copiou a chave inteira e se ela está ativa.` };
  if (status === 402) return { ok: false, mensagem: `A chave está certa, mas a conta da ${nome} está sem crédito. Compre créditos e teste de novo.` };
  if (status === 404) return { ok: false, mensagem: `A ${nome} não liberou o modelo recomendado para esta chave. Confira o acesso do projeto ao modelo.` };
  if (status === 429) return { ok: false, mensagem: `A ${nome} pediu para esperar (limite ou crédito). Tente de novo em instantes; confira o crédito da conta.` };
  if (status === null) return { ok: false, mensagem: `Não consegui falar com a ${nome} agora. Tente de novo em instantes.` };
  return { ok: false, mensagem: `A ${nome} respondeu com erro (${status}). Tente de novo em instantes.` };
}

/** O catálogo para a tela: tudo menos segredo. */
/** De quando é a tabela de preços acima (o custo por conversa diz isso na tela; o preço muda no provedor). */
export const TABELA_DE_PRECOS_EM = "2026-12";
/** "dez/2026" — para a frase do custo. */
export function mesDaTabela(m: string = TABELA_DE_PRECOS_EM): string {
  const [a, mm] = m.split("-").map(Number);
  const nomes = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  return a && mm >= 1 && mm <= 12 ? `${nomes[mm - 1]}/${a}` : m;
}

export function catalogoParaTela(dolar = 5.5) {
  return ORDEM_DOS_PROVEDORES.map((k) => {
    const p = PROVEDORES[k];
    return { chave: p.chave, nome: p.nome, modelo: p.modelo, modelos: p.modelos, custo: custoPorConversa(p, dolar), creditos: p.creditos, chaves: p.chaves, precos: p.precos, passos: p.passos, audio: p.audio, tabela: mesDaTabela() };
  });
}

// ── O consumo por provedor (o registro por empresa) ────────────────────────
export type LinhaDeConsumo = { provedor: string; modelo: string; origem: string; chamadas: number; falhas: number; entrada: number; saida: number };

/** Junta por provedor e origem (a IA do JOE ou a conta da empresa), com as conversas (4.000 tokens cada, para cima). */
export function consumoPorProvedor(linhas: readonly LinhaDeConsumo[]) {
  const m = new Map<string, { provedor: string; origem: string; chamadas: number; falhas: number; entrada: number; saida: number; modelos: Set<string> }>();
  for (const l of linhas) {
    const k = `${l.provedor}|${l.origem}`;
    const s = m.get(k) ?? { provedor: l.provedor, origem: l.origem, chamadas: 0, falhas: 0, entrada: 0, saida: 0, modelos: new Set<string>() };
    s.chamadas += l.chamadas; s.falhas += l.falhas; s.entrada += l.entrada; s.saida += l.saida; if (l.modelo) s.modelos.add(l.modelo);
    m.set(k, s);
  }
  return [...m.values()].map((s) => ({ ...s, modelos: [...s.modelos], conversas: Math.ceil((s.entrada + s.saida) / 4000) }))
    .sort((a, b) => b.entrada + b.saida - (a.entrada + a.saida));
}

/** Desde quando o consumo é registrado por provedor (a melhorias-129 criou o registro). */
export const REGISTRO_POR_PROVEDOR_DESDE = "2026-12-29";

/**
 * Validação da 129: o topo da Minha IA (conversas da IA do JOE no ciclo, pela carteira) e a tabela por provedor
 * contam a mesma história. O que a carteira tem a mais que o registro da IA do JOE por provedor (o uso antes de
 * o registro existir, ou o que ainda não foi gravado) entra numa linha própria, sem detalhe de provedor.
 */
export type LinhaConciliada = ReturnType<typeof consumoPorProvedor>[number] & { sem_detalhe?: boolean };
export function consumoConciliado(linhas: ReturnType<typeof consumoPorProvedor>, usadasDoJoe: number): LinhaConciliada[] {
  const doJoe = linhas.filter((l) => l.origem === "plataforma").reduce((s, l) => s + l.conversas, 0);
  const falta = Math.max(0, Math.floor(usadasDoJoe || 0) - doJoe);
  const r: LinhaConciliada[] = [...linhas];
  if (falta > 0) r.push({ provedor: "joe", origem: "plataforma", chamadas: 0, falhas: 0, entrada: 0, saida: 0, modelos: [], conversas: falta, sem_detalhe: true });
  return r;
}

/**
 * Seletor de cérebro e consumo: o topo da Minha IA, a tabela por provedor e o rodapé do JOE AI fecham entre si,
 * pelos TOKENS (a mesma moeda da carteira), não por conversas arredondadas linha a linha.
 *  · IA do JOE: a carteira (consumido no ciclo) é a verdade. A linha "sem detalhe" é o que a carteira tem além do
 *    registro por provedor — o uso de antes do registro (29/12). Como as duas crescem juntas a cada resposta da IA do
 *    JOE, essa linha não muda de valor sozinha.
 *  · As conversas de cada lado somam exatamente o total (o arredondamento para cima é feito uma vez, no total, e
 *    distribuído pelas maiores sobras).
 */
export function consumoFechado(linhas: ReturnType<typeof consumoPorProvedor>, tokensDoJoeNoCiclo: number): LinhaConciliada[] {
  const tok = (l: { entrada: number; saida: number }) => Math.max(0, l.entrada + l.saida);
  const distribuir = (itens: LinhaConciliada[], total: number) => {
    const alvo = Math.ceil(total / 4000);
    const base = itens.map((l) => Math.floor(tok(l) / 4000));
    let resto = alvo - base.reduce((s, n) => s + n, 0);
    const ordem = itens.map((l, i) => ({ i, sobra: tok(l) / 4000 - base[i]! })).sort((a, b) => b.sobra - a.sobra);
    for (const o of ordem) { if (resto <= 0) break; if (o.sobra > 0) { base[o.i]!++; resto--; } }
    return itens.map((l, i) => ({ ...l, conversas: base[i]! }));
  };
  const doJoe: LinhaConciliada[] = linhas.filter((l) => l.origem === "plataforma").map((l) => ({ ...l }));
  const daEmpresa: LinhaConciliada[] = linhas.filter((l) => l.origem !== "plataforma").map((l) => ({ ...l }));
  const registrado = doJoe.reduce((s, l) => s + tok(l), 0);
  const antes = Math.max(0, Math.floor(tokensDoJoeNoCiclo || 0) - registrado);
  if (antes > 0) doJoe.push({ provedor: "joe", origem: "plataforma", chamadas: 0, falhas: 0, entrada: antes, saida: 0, modelos: [], conversas: 0, sem_detalhe: true });
  const totalJoe = Math.max(registrado + antes, Math.floor(tokensDoJoeNoCiclo || 0));
  return [...distribuir(daEmpresa, daEmpresa.reduce((s, l) => s + tok(l), 0)), ...distribuir(doJoe, totalJoe)];
}
