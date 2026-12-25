// ─────────────────────────────────────────────────────────────────────────────
// O CNPJ na Receita (BrasilAPI), com a memória de um dia
//
// Um lugar só para a consulta: o provisionamento do Command Center e a ficha do
// lead (Novo lead, Contatos, a prospecção na rua) leem a mesma memória — a
// BrasilAPI, pública e gratuita, não recebe a mesma pergunta duas vezes no dia,
// e ninguém muda de razão social de manhã para a tarde. A consulta sai do
// servidor: o navegador não fala com terceiros.
// ─────────────────────────────────────────────────────────────────────────────
export type RespostaDaReceita =
  | { status: "ok"; bruto: unknown }
  | { status: "nao_existe" }
  | { status: "fora"; motivo: string };

const memoria = new Map<string, { ate: number; r: RespostaDaReceita }>();
const endereco = (): string => (process.env.CNPJ_API_URL || "https://brasilapi.com.br/api/cnpj/v1/").replace(/\/?$/, "/");

function guardar(cnpj: string, r: RespostaDaReceita, ms: number): RespostaDaReceita {
  memoria.set(cnpj, { ate: Date.now() + ms, r });
  if (memoria.size > 1000) memoria.delete(memoria.keys().next().value!);
  return r;
}

/** `cnpj` já conferido (14 algarismos, dígitos certos). Fora do ar não fica guardado: a próxima tenta de novo. */
export async function consultarCnpjNaReceita(cnpj: string): Promise<RespostaDaReceita> {
  const g = memoria.get(cnpj);
  if (g && g.ate > Date.now()) return g.r;
  try {
    const r = await fetch(endereco() + cnpj, {
      headers: { accept: "application/json", "user-agent": "JOE (joeapp.com.br)" },
      signal: AbortSignal.timeout(8000),
    });
    if (r.status === 404) return guardar(cnpj, { status: "nao_existe" }, 3_600_000);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return guardar(cnpj, { status: "ok", bruto: await r.json() }, 86_400_000);
  } catch (err) {
    return { status: "fora", motivo: err instanceof Error ? err.message : String(err) };
  }
}
