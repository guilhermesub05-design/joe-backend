// As visitas na rua (melhorias-65): as regras puras — o pedido da tela (o negócio, o ponto do GPS, o resultado e a
// nota), a distância até o cliente, o registro no Histórico do negócio e o período do mapa de visitas.
export const RESULTADOS: Record<string, string> = { falou: "Falei com o contato", ausente: "Não estava", voltar: "Voltar outro dia" };
export const NOTA_MAX = 500;
/** Acima disso, o Histórico diz que a visita foi registrada longe do ponto do cliente. */
export const LONGE_M = 300;

export type PedidoDeVisita = { leadId: number; lat: number; lng: number; precisao: number | null; resultado: string; nota: string | null };

const numero = (v: unknown): number => (typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN);

/** O pedido da tela: o negócio, o ponto do GPS (obrigatório), a precisão, o resultado e a nota. */
export function lerVisita(b: Record<string, unknown> | null | undefined): PedidoDeVisita | { erro: string } {
  const x = b ?? {};
  const leadId = numero(x.lead_id);
  if (!Number.isSafeInteger(leadId) || leadId <= 0) return { erro: "Negócio inválido." };
  const lat = numero(x.lat), lng = numero(x.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) {
    return { erro: "Sem a sua localização: libere o GPS para registrar a visita." };
  }
  const p = numero(x.precisao);
  const resultado = typeof x.resultado === "string" && RESULTADOS[x.resultado] ? x.resultado : "";
  const nota = typeof x.nota === "string" ? x.nota.replace(/\r/g, "").trim().slice(0, NOTA_MAX) : "";
  return { leadId, lat, lng, precisao: Number.isFinite(p) && p >= 0 ? Math.min(Math.round(p), 100_000) : null, resultado, nota: nota || null };
}

/** Metros entre dois pontos (haversine). */
export function metros(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
}

export const distanciaTexto = (m: number): string =>
  m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toLocaleString("pt-BR", { maximumFractionDigits: m < 10_000 ? 1 : 0 })} km`;

/** O registro "visita" no Histórico: o resultado no título; a distância, a precisão e a nota na linha. */
export function registroDaVisita(v: { resultado: string; nota: string | null; distancia: number | null; precisao: number | null }): { titulo: string; descricao: string } {
  const titulo = RESULTADOS[v.resultado] ? `Visita: ${RESULTADOS[v.resultado]}` : "Visita registrada";
  const onde = v.distancia == null ? "o negócio ainda não tem ponto no mapa"
    : v.distancia > LONGE_M ? `registrada a ${distanciaTexto(v.distancia)} do ponto do cliente`
    : `a ${distanciaTexto(v.distancia)} do cliente`;
  const partes = [onde, v.precisao != null ? `GPS com precisão de ${distanciaTexto(Math.max(1, v.precisao))}` : "", v.nota ? `“${v.nota.replace(/\s+/g, " ")}”` : ""];
  return { titulo, descricao: partes.filter(Boolean).join(" · ") };
}

/** O período do mapa de visitas: hoje (desde a meia-noite de Brasília), 7 ou 30 dias. */
export function inicioDoPeriodo(p: unknown, agora = new Date()): { periodo: "hoje" | "7d" | "30d"; desde: Date } {
  if (p === "7d" || p === "30d") return { periodo: p, desde: new Date(agora.getTime() - (p === "7d" ? 7 : 30) * 86_400_000) };
  const br = new Date(agora.getTime() - 3 * 3_600_000);   // Brasília, sem horário de verão
  return { periodo: "hoje", desde: new Date(Date.UTC(br.getUTCFullYear(), br.getUTCMonth(), br.getUTCDate()) + 3 * 3_600_000) };
}
