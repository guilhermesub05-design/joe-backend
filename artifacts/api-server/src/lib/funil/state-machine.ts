// Estágios da conversa automatizada do Funil de Vendas — ver o artefato
// "Funil de Vendas" (fluxograma) para a visão completa. Este arquivo é a única
// fonte de verdade sobre quais transições são válidas e quando o Smart Handoff
// dispara; o resto do módulo (engine.ts, routes/funil.ts) só consome isto.

export const FUNIL_STAGES = [
  "tofu_novo",
  "tofu_nutricao",
  "mofu_aquecimento",
  "mofu_handoff",
  "bofu_humano",
  "fechado_agendado",
  "perdido",
] as const;

export type FunilStage = (typeof FUNIL_STAGES)[number];

// A partir deste score (0–100) o lead é considerado quente o suficiente para o
// Smart Handoff, mesmo sem nenhum sinal explícito de urgência.
export const HANDOFF_THRESHOLD = 70;

// Estágios em que quem fala com o lead é a automação (JOE). A partir do momento
// que sai desse conjunto, o bot para de responder — é o "pausa a automação" do
// requisito de Smart Handoff.
const AUTOMATED: ReadonlySet<FunilStage> = new Set(["tofu_novo", "tofu_nutricao", "mofu_aquecimento"]);

export function isAutomated(stage: FunilStage): boolean {
  return AUTOMATED.has(stage);
}

// true a partir do instante em que o vendedor precisa estar de olho (handoff
// disparado) ou já assumiu — usado pra decidir se o bot deve ficar em silêncio.
export function isHandedOff(stage: FunilStage): boolean {
  return stage === "mofu_handoff" || stage === "bofu_humano";
}

export function isTerminal(stage: FunilStage): boolean {
  return stage === "fechado_agendado" || stage === "perdido";
}

// Decide o próximo nó da árvore de decisão com base no score de aquecimento
// atualizado e num sinal de alta intenção vindo da classificação da IA (pediu
// preço/prazo/orçamento, por exemplo). `highIntent` sozinho já é suficiente pra
// disparar o handoff, mesmo que o score ainda não tenha cruzado o limiar — um
// lead pode demonstrar urgência real logo na primeira resposta.
export function nextStage(current: FunilStage, warmthScore: number, highIntent: boolean): FunilStage {
  if (isTerminal(current) || isHandedOff(current)) return current; // automação nunca reabre um lead já entregue

  if (highIntent || warmthScore >= HANDOFF_THRESHOLD) return "mofu_handoff";
  if (warmthScore >= 40) return "mofu_aquecimento";
  if (warmthScore >= 15) return "tofu_nutricao";
  return current;
}

// Quanto o score sobe por classificação de interesse — ver engine.ts, que soma
// um bônus extra quando `urgencia` vem true.
export const SCORE_DELTA: Record<"baixo" | "medio" | "alto", number> = {
  baixo: 5,
  medio: 15,
  alto: 30,
};
export const URGENCIA_BONUS = 20;
