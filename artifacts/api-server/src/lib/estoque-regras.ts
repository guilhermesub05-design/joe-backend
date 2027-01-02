// Estoque e código de barras (melhorias-153): as regras puras — código válido, tipos de movimento, multiplicador
// da bipagem ("3*"), saldo novo e quando avisar o estoque mínimo.

export const MOTIVOS_DE_BAIXA = { VENDA_BALCAO: "Venda no balcão", COMANDA_RESTAURANTE: "Comanda do restaurante", CONSUMO_INTERNO: "Consumo interno", PERDA_AVARIA: "Perda ou avaria" } as const;
export type MotivoDeBaixa = keyof typeof MOTIVOS_DE_BAIXA;
export type TipoDeMovimento = "ENTRADA" | "SAIDA_VENDA" | "SAIDA_COMANDA" | "SAIDA_CONSUMO" | "SAIDA_PERDA" | "AJUSTE" | "ESTORNO";
export const NOME_DO_TIPO: Record<TipoDeMovimento, string> = {
  ENTRADA: "Entrada", SAIDA_VENDA: "Venda no balcão", SAIDA_COMANDA: "Comanda", SAIDA_CONSUMO: "Consumo interno", SAIDA_PERDA: "Perda/avaria", AJUSTE: "Ajuste de inventário", ESTORNO: "Estorno",
};
export const tipoDaBaixa = (m: MotivoDeBaixa): TipoDeMovimento =>
  ({ VENDA_BALCAO: "SAIDA_VENDA", COMANDA_RESTAURANTE: "SAIDA_COMANDA", CONSUMO_INTERNO: "SAIDA_CONSUMO", PERDA_AVARIA: "SAIDA_PERDA" } as const)[m];
export const UNIDADES = ["UN", "KG", "L", "CX"] as const;

/** O código lido, limpo: só dígitos e letras (Code-128 aceita letras), 4 a 48 caracteres. */
export function limparCodigo(bruto: unknown): string | null {
  const c = String(bruto ?? "").trim().replace(/[\s\r\n]/g, "");
  return /^[0-9A-Za-z\-.$/+%]{4,48}$/.test(c) ? c : null;
}
/** EAN-13, EAN-8, UPC-A (12) e GTIN-14: confere o dígito verificador. Outros formatos (Code-128) não têm conferência. */
export function digitoConfere(c: string): boolean | null {
  if (!/^\d+$/.test(c) || ![8, 12, 13, 14].includes(c.length)) return null;
  const d = c.split("").map(Number), dv = d.pop()!;
  const soma = d.reverse().reduce((s, n, i) => s + n * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (soma % 10)) % 10 === dv;
}

/** "3*7891234567895" ou "3 x 789…" → quantidade 3 e o código. Sem multiplicador: 1. */
export function lerBipagem(texto: string): { quantidade: number; codigo: string | null } {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*[*xX×]\s*(.+)$/.exec(texto);
  if (m) return { quantidade: Number(m[1]!.replace(",", ".")), codigo: limparCodigo(m[2]) };
  return { quantidade: 1, codigo: limparCodigo(texto) };
}

/** Quantidade válida: positiva, até 3 casas (KG/L), no máximo 100 mil por movimento. */
export function quantidadeValida(q: unknown): number | null {
  const n = Math.round(Number(String(q ?? "").replace(",", ".")) * 1000) / 1000;
  return Number.isFinite(n) && n > 0 && n <= 100_000 ? n : null;
}

/** O saldo depois do movimento, e se ele é aceito (negativo só se o produto permite). */
export function saldoDepois(atual: number, tipo: TipoDeMovimento, q: number, permiteNegativo: boolean, ajusteAlvo?: number): { ok: true; saldo: number; delta: number } | { ok: false; erro: string } {
  let delta: number;
  if (tipo === "AJUSTE") delta = (ajusteAlvo ?? atual) - atual;
  else if (tipo === "ENTRADA") delta = q;
  else if (tipo === "ESTORNO") delta = q; // o estorno chega com o sinal certo (q já é o delta a devolver)
  else delta = -q;
  const saldo = Math.round((atual + delta) * 1000) / 1000;
  if (saldo < 0 && !permiteNegativo) return { ok: false, erro: `Estoque insuficiente: tem ${fmtQ(atual)} e a baixa é de ${fmtQ(-delta)}. (Para permitir estoque negativo, marque no produto.)` };
  return { ok: true, saldo, delta };
}

/** Avisa quando o saldo CRUZA para baixo do mínimo (não a cada baixa abaixo dele). */
export const cruzouMinimo = (antes: number, depois: number, minimo: number | null) => minimo !== null && minimo > 0 && antes > minimo && depois <= minimo;

export const fmtQ = (n: number) => Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 3 });
