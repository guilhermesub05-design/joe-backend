// ─────────────────────────────────────────────────────────────────
// Issue #11 (B9): a confirmação forte das ações que não têm volta.
//
// Quem apaga em massa digita a frase com o número à vista ("APAGAR 312
// NEGÓCIOS"): o número vem do servidor na hora, então uma frase velha (de
// quando eram 300) não serve, e ninguém apaga "sem querer" com um clique.
// ─────────────────────────────────────────────────────────────────

const normal = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/\s+/g, " ").trim();

/** "APAGAR 312 NEGÓCIOS", "APAGAR 1 NEGÓCIO", "APAGAR 12 ITENS". */
export function fraseDeConfirmacao(acao: string, n: number, singular: string, plural: string): string {
  return `${acao} ${n.toLocaleString("pt-BR")} ${n === 1 ? singular : plural}`.toUpperCase();
}

/** A frase digitada bate com a esperada (sem diferença de acento, caixa ou espaço; o número tem de ser o mesmo). */
export function confirmacaoBate(digitada: unknown, esperada: string): boolean {
  if (typeof digitada !== "string" || digitada.length > 200) return false;
  return normal(digitada) === normal(esperada) && normal(esperada).length > 0;
}

/** Só o dono da empresa (diretor) apaga de verdade em massa; o Master Admin, pelo Command Center. */
export function podeApagarEmMassa(papel: string | null | undefined): boolean {
  return papel === "diretor" || papel === "admin";
}

// ── A limpeza dos dados de teste (Command Center) ─────────────────────
const PADROES_DE_EMAIL = [/@teste\b/i, /@exemplo\b/i, /@demo\.joe$/i, /@example\.(com|org|net)$/i, /@test\./i, /@teste\.joe$/i];
const PADROES_DE_NOME = [/\(exemplo\)/i, /\bteste\b/i, /\(demo\)/i];

/** Parece dado de teste? Devolve o motivo (para a lista que o Master Admin aprova), ou null. */
export function motivoDeTeste(r: { nome?: string | null; empresa?: string | null; email?: string | null; documento?: string | null }): string | null {
  const email = (r.email ?? "").trim();
  if (email && PADROES_DE_EMAIL.some((re) => re.test(email))) return `e-mail de teste (${email})`;
  if (r.documento && /^DEMO/i.test(r.documento.trim())) return "documento de demonstração (DEMO…)";
  for (const campo of [r.nome, r.empresa]) {
    const t = (campo ?? "").trim();
    if (t && PADROES_DE_NOME.some((re) => re.test(t))) return `nome de teste ("${t.slice(0, 60)}")`;
  }
  return null;
}
