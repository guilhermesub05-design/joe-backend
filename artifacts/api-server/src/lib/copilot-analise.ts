// ─────────────────────────────────────────────────────────────────────────────
// A forma da análise do Copilot, garantida antes de chegar à tela
//
// Saiu de routes/copilot.ts para poder ser testada sem banco nem modelo: é ela
// que impede um JSON torto da IA (null no meio de uma lista, frase solta onde
// o esquema pede objeto, BANT como string) de derrubar a tela da análise.
// ─────────────────────────────────────────────────────────────────────────────

// Cada item de uma lista da análise vira OBJETO. O modelo às vezes manda null
// no meio da lista, ou uma frase solta onde o esquema pede {"dor": "..."} — e a
// tela, que faz d.dor e o.aproveitada em cada item, quebrava a análise inteira
// por causa de um item. Frase solta vira {campo: frase}; o resto é descartado.
function itens(v: unknown, campo: string): Record<string, unknown>[] {
  if (!Array.isArray(v)) return [];
  const out: Record<string, unknown>[] = [];
  for (const x of v) {
    if (typeof x === "string" || typeof x === "number") {
      const t = String(x).trim();
      if (t) out.push({ [campo]: t });
    } else if (x && typeof x === "object" && !Array.isArray(x)) {
      out.push(x as Record<string, unknown>);
    }
  }
  return out;
}
// Listas de frases (participantes, alertas): só texto, sem "null" nem "[object Object]".
function textos(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => {
      if (typeof x === "string" || typeof x === "number") return String(x);
      if (x && typeof x === "object") return String(Object.values(x).find((y) => typeof y === "string") ?? "");
      return "";
    })
    .map((s) => s.trim())
    .filter(Boolean);
}
// Um quadrante do BANT só se espalha se for objeto: espalhar a string
// "confirmado" virava {0:"c", 1:"o", ...}.
function objeto(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

// Valida a forma do que voltou. O front renderiza esse objeto direto, então um
// campo faltando viraria tela quebrada — melhor normalizar aqui, uma vez, do
// que espalhar defensiva por toda a interface.
export function normalizaAnalise(bruto: any) {
  const bantVazio = { status: "ausente", evidencia: null, citacao: null, pergunta_sugerida: "" };
  const b = objeto(bruto?.bant);
  const score = Number(bruto?.temperatura?.score);
  const scoreOk = Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : 0;
  return {
    schema_version: String(bruto?.schema_version || "1.0"),
    titulo: String(bruto?.titulo || "Reunião sem título"),
    participantes: textos(bruto?.participantes),
    temperatura: {
      score: scoreOk,
      classificacao: ["frio", "morno", "quente"].includes(bruto?.temperatura?.classificacao)
        ? bruto.temperatura.classificacao
        : scoreOk >= 70 ? "quente" : scoreOk >= 40 ? "morno" : "frio",
      justificativa: String(bruto?.temperatura?.justificativa || ""),
    },
    bant: {
      budget: { ...bantVazio, ...objeto(b.budget) },
      authority: { ...bantVazio, ...objeto(b.authority) },
      need: { ...bantVazio, ...objeto(b.need) },
      timeline: { ...bantVazio, ...objeto(b.timeline) },
    },
    dores: itens(bruto?.dores, "dor"),
    oportunidades: itens(bruto?.oportunidades, "descricao"),
    riscos: itens(bruto?.riscos, "risco"),
    objecoes: itens(bruto?.objecoes, "objecao"),
    proximos_passos: itens(bruto?.proximos_passos, "acao"),
    resumo_crm: String(bruto?.resumo_crm || ""),
    alertas_de_qualidade: textos(bruto?.alertas_de_qualidade),
  };
}
