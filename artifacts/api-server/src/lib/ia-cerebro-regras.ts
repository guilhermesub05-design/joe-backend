// ─────────────────────────────────────────────────────────────────────
// O cérebro do JOE (melhorias-117): qual modelo da conta OpenRouter da empresa o Agente JOE usa — o de sempre ou o
// Meta Muse Spark. Só a versão que NÃO usa os dados da empresa para treinar a Meta (a "contributor", mais barata,
// usa; nunca entra aqui). O modelo troca por variável de ambiente, sem publicar (a Meta lança versões novas).
// Se o modelo escolhido falhar, o Agente cai no de sempre na mesma pergunta (lib/agente/agente.ts, planosPara).
// ─────────────────────────────────────────────────────────────────────
export type ChaveDoCerebro = "padrao" | "muse";
export const MUSE_PADRAO = "meta/muse-spark-1.3";

/** O modelo do Muse na OpenRouter: o do ambiente, se for um Muse que não treina com os dados; senão, o padrão. */
export function modeloDoMuse(ambiente: string | undefined = process.env.MODELO_MUSE_OPENROUTER): string {
  const m = (ambiente ?? "").trim();
  return /^meta\/muse-[a-z0-9.\-]+$/i.test(m) && !/contributor/i.test(m) ? m : MUSE_PADRAO;
}

export const CEREBROS: readonly { chave: ChaveDoCerebro; nome: string; descricao: string }[] = [
  { chave: "padrao", nome: "O de sempre do JOE", descricao: "O modelo que o JOE já usa, o mais barato na conta de vocês." },
  {
    chave: "muse", nome: "Meta Muse Spark",
    descricao: "O modelo da Meta, na versão que não usa os dados da empresa para treinar a Meta. Custa mais na conta OpenRouter de vocês: "
      + "US$ 1,25 por milhão de tokens de entrada e US$ 4,25 de saída. Se ele falhar, o JOE responde com o de sempre.",
  },
];

/** O que veio da tela: "padrao" ou "muse"; o resto é null (inválido). */
export function lerCerebro(v: unknown): ChaveDoCerebro | null {
  return v === "padrao" || v === "muse" ? v : null;
}

/** O modelo a pedir à OpenRouter para o cérebro salvo; null = o de sempre (o Agente decide). */
export function modeloDoCerebro(salvo: string | null | undefined): string | null {
  return salvo === "muse" ? modeloDoMuse() : null;
}
