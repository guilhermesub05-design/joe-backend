// O cérebro do JOE AI é escolha do cliente (por empresa e usuário): um dos quatro provedores pela conta da empresa
// (Minha IA) ou a IA do JOE inclusa (a franquia). Puro: o banco e as chaves ficam em routes/agente.ts.
export const CEREBROS = ["anthropic", "meta", "openai", "google", "joe"] as const;
export type Cerebro = (typeof CEREBROS)[number];
export type EstadoDoCerebro = "ok" | "recusada" | "sem_chave" | "inclusa" | "esgotada" | "fora_do_plano";
export type OpcaoDeCerebro = { id: Cerebro; nome: string; estado: EstadoDoCerebro; escolhivel: boolean; detalhe: string };

export const NOME_DO_CEREBRO: Record<Cerebro, string> = {
  anthropic: "Claude (Anthropic)", meta: "Meta (Llama)", openai: "OpenAI", google: "Gemini (Google)", joe: "IA do JOE (inclusa)",
};
/** O provedor do agente que atende cada cérebro (a Meta vai pelo caminho compatível com a OpenAI). */
export const PROVEDOR_DO_CEREBRO: Record<Exclude<Cerebro, "joe">, "claude" | "openai" | "gemini"> = {
  anthropic: "claude", meta: "openai", openai: "openai", google: "gemini",
};

export function lerCerebro(v: unknown): Cerebro | null {
  return typeof v === "string" && (CEREBROS as readonly string[]).includes(v) ? (v as Cerebro) : null;
}

/**
 * O estado real de cada opção. `conta` é o provedor da chave conectada em Minha IA (uma por empresa); `recusada`,
 * se o provedor recusou essa chave; `franquia`, a IA do JOE do plano (null = fora do plano).
 */
export function opcoesDeCerebro(i: {
  conta: string | null; recusada: boolean;
  franquia: { disponiveis: number; esgotada: boolean } | null;
}): OpcaoDeCerebro[] {
  return CEREBROS.map((id): OpcaoDeCerebro => {
    const nome = NOME_DO_CEREBRO[id];
    if (id === "joe") {
      if (!i.franquia) return { id, nome, estado: "fora_do_plano", escolhivel: false, detalhe: "O plano não inclui a IA do JOE. Veja os planos ou conecte a conta de IA da empresa em Minha IA." };
      if (i.franquia.esgotada) return { id, nome, estado: "esgotada", escolhivel: false, detalhe: "As conversas do mês acabaram. Compre o pacote extra em Minha IA ou use a conta de IA da empresa." };
      return { id, nome, estado: "inclusa", escolhivel: true, detalhe: `${i.franquia.disponiveis.toLocaleString("pt-BR")} conversas restantes na franquia do mês.` };
    }
    if (i.conta !== id) return { id, nome, estado: "sem_chave", escolhivel: false, detalhe: `Sem chave da ${nome} conectada. Conecte em Minha IA.` };
    if (i.recusada) return { id, nome, estado: "recusada", escolhivel: false, detalhe: `O provedor recusou a chave da ${nome}. Troque a chave em Minha IA.` };
    return { id, nome, estado: "ok", escolhivel: true, detalhe: "Conectado e funcionando, pela conta da empresa (não desconta da franquia)." };
  });
}

/** O cérebro em vigor: a escolha, se ela pode ser usada agora; senão a conta da empresa que funciona; senão a IA do JOE. */
export function cerebroEmVigor(escolhido: Cerebro | null, opcoes: readonly OpcaoDeCerebro[]): Cerebro | null {
  const ok = (id: Cerebro | null) => !!id && opcoes.some((o) => o.id === id && o.escolhivel);
  if (ok(escolhido)) return escolhido;
  const daEmpresa = opcoes.find((o) => o.id !== "joe" && o.escolhivel);
  if (daEmpresa) return daEmpresa.id;
  return ok("joe") ? "joe" : null;
}
