// As regras puras das ferramentas do negócio (melhorias-114 e 115): o dia, a hora, o valor e o nome falados,
// e as frases que contam a ação no cartão do "Enviar" e no "o que eu fiz".
import { agoraEmBrasilia, dataValida, diaCurto, horaDe, instante, somarDias } from "../barbearia-agenda-regras.ts";

export const norm = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
const texto = (v: unknown, max = 200): string => String(v ?? "").trim().slice(0, max);

/** O dia falado: hoje, amanhã, ontem, AAAA-MM-DD ou DD/MM(/AAAA). Sem nada, hoje. */
export function diaDe(v: unknown, hoje: string): string | null {
  const s = norm(String(v ?? ""));
  if (!s || s === "hoje") return hoje;
  if (s === "amanha") return somarDias(hoje, 1);
  if (s === "depois de amanha") return somarDias(hoje, 2);
  if (s === "ontem") return somarDias(hoje, -1);
  if (dataValida(s)) return s;
  const m = String(s).match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/);
  if (!m) return null;
  const ano = m[3] ? (m[3].length === 2 ? `20${m[3]}` : m[3]) : hoje.slice(0, 4);
  const d = `${ano}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  return dataValida(d) ? d : null;
}

/** Acha pelo nome falado: igual, começa com, ou contém — e só quando sobra um. */
export function acharPorNome<T>(lista: readonly T[], nomeDe: (x: T) => string, pedido: unknown, oQue: string): { item: T } | { erro: string } {
  const p = norm(texto(pedido, 80));
  if (!p) return { erro: `Diga o ${oQue}.` };
  for (const teste of [(n: string) => n === p, (n: string) => n.startsWith(p), (n: string) => n.includes(p)]) {
    const achados = lista.filter((x) => teste(norm(nomeDe(x))));
    if (achados.length === 1) return { item: achados[0]! };
    if (achados.length > 1) return { erro: `Tem mais de um ${oQue} com "${texto(pedido, 80)}": ${achados.slice(0, 12).map(nomeDe).join(", ")}. Qual deles?` };
  }
  return { erro: `Não achei o ${oQue} "${texto(pedido, 80)}". ${lista.length ? `Os que existem: ${lista.slice(0, 12).map(nomeDe).join(", ")}.` : "Não há nenhum cadastrado."}` };
}


/** A hora falada: "15", "15h", "15:30", "15h30", "9h05". Devolve os minutos do dia; o que não é hora, null. */
export function horaFalada(v: unknown): number | null {
  const s = norm(String(v ?? "")).replace(/\s+/g, "");
  if (s === "meio-dia" || s === "meiodia") return 12 * 60;
  const m = s.match(/^(\d{1,2})(?:[h:](\d{2}))?(?:h|hs|horas?)?$/);
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2] ?? 0);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

/** O valor falado: 1500, "1.500", "1.500,50", "R$ 2 mil", "3k". O que não é valor, null. */
export function valorFalado(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : null;
  let s = norm(String(v ?? "")).replace(/r\$|\s/g, "");
  if (!s) return null;
  const mil = /(mil|k)$/.test(s);
  s = s.replace(/(mil|k)$/, "");
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return Math.round(Number(s) * (mil ? 1000 : 1) * 100) / 100;
}

/** "sex 26/12 às 15:00", no horário de Brasília. */
export function quandoLegivel(d: Date): string {
  const b = agoraEmBrasilia(d);
  return `${diaCurto(b.data)} às ${horaDe(b.minutos)}`;
}

/** O pedaço da agenda que a pessoa pediu: hoje, amanhã, a semana (os próximos 7 dias) ou um dia. */
export function faixaDaAgenda(v: unknown, hoje: string): { de: Date; ate: Date; rotulo: string } | null {
  const s = norm(String(v ?? "")) || "hoje";
  if (/^(a |esta |essa )?semana$|^proximos 7 dias$/.test(s)) return { de: instante(hoje, 0), ate: instante(somarDias(hoje, 7), 0), rotulo: "os próximos 7 dias" };
  const dia = diaDe(s, hoje);
  if (!dia) return null;
  return { de: instante(dia, 0), ate: instante(somarDias(dia, 1), 0), rotulo: dia === hoje ? "hoje" : dia === somarDias(hoje, 1) ? "amanhã" : diaCurto(dia) };
}

/** O dia e a hora falados viram o instante; "erro" diz o que faltou. */
export function quandoFalado(data: unknown, hora: unknown, hoje: string): { quando: Date } | { erro: string } {
  const dia = diaDe(data, hoje);
  if (!dia) return { erro: `Não entendi o dia "${texto(data, 30)}". Use hoje, amanhã ou a data (26/12).` };
  const min = horaFalada(hora);
  if (min === null) return { erro: `Não entendi a hora "${texto(hora, 20)}". Use, por exemplo, 15:00.` };
  return { quando: instante(dia, min) };
}

// ── As frases do cartão do "Enviar" e do "o que eu fiz" ──────────────────
const quandoDoPedido = (data: unknown, hora: unknown, hoje: string): string => {
  const q = quandoFalado(data, hora, hoje);
  return "quando" in q ? quandoLegivel(q.quando) : `${texto(data, 30)} ${texto(hora, 20)}`.trim();
};
export function resumoDaReuniao(a: Record<string, unknown>, hoje: string): string {
  const dur = Number(a.duracao_minutos) > 0 ? ` (${Math.round(Number(a.duracao_minutos))} min)` : "";
  const aviso = a.avisar_cliente === false
    ? "Sem aviso ao cliente."
    : "O cliente e o vendedor recebem o aviso por e-mail e WhatsApp e, com o Google Agenda conectado, o convite com o Meet.";
  return `Reunião "${texto(a.titulo, 120)}" — ${quandoDoPedido(a.data, a.hora, hoje)}${dur}. ${aviso}`;
}
export const resumoDoLembrete = (a: Record<string, unknown>, hoje: string): string =>
  `Lembrete "${texto(a.texto, 160)}" — ${quandoDoPedido(a.data, a.hora ?? "09:00", hoje)}`;
export const resumoDoLead = (a: Record<string, unknown>): string =>
  `Lead cadastrado: ${texto(a.empresa, 120)}${texto(a.nome, 80) ? ` (${texto(a.nome, 80)})` : ""}${texto(a.coluna, 60) ? ` na coluna ${texto(a.coluna, 60)}` : ""}`;
export const resumoDaProposta = (a: Record<string, unknown>): string => {
  const v = valorFalado(a.valor);
  return `Proposta "${texto(a.titulo, 120)}" em rascunho${v ? ` — R$ ${v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ""}`;
};
export const resumoDoEmail = (a: Record<string, unknown>): string => `E-mail para ${texto(a.para, 160)} — assunto: ${texto(a.assunto, 160)}`;
