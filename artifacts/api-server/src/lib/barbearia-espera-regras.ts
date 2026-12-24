// ───────────────────────────────────────────────────────────
// melhorias-111 — Barbearia: a fila de espera relâmpago. Quem não achou horário entra na lista do dia (pela página
// do link ou pela barbearia); quando um horário fica livre (cancelado, desmarcado, o sinal que não caiu), os 3
// primeiros da lista que cabem nele recebem a vaga pelo WhatsApp, e o primeiro que confirmar fica com ela.
// As regras, sem banco. O banco fica em barbearia-espera.ts.
// ───────────────────────────────────────────────────────────
import { dataValida, diaCurto, horaDe } from "./barbearia-agenda-regras.ts";
import { telefoneComDdd } from "./barbearia-link-regras.ts";

export type Periodo = "qualquer" | "manha" | "tarde" | "noite";
export const PERIODOS: readonly Periodo[] = ["qualquer", "manha", "tarde", "noite"];
export const NOME_DO_PERIODO: Record<Periodo, string> = { qualquer: "qualquer hora", manha: "de manhã", tarde: "à tarde", noite: "à noite" };
/** Quantos da lista recebem a mesma vaga (o primeiro que confirmar fica com ela). */
export const VAGA_PARA_QUANTOS = 3;
/** A vaga que começa em menos que isto não é oferecida (não dá tempo de chegar). */
export const VAGA_MINIMO_MIN = 30;
/** Entradas na lista, ainda por vir, por WhatsApp. */
export const MAX_ESPERAS_POR_TELEFONE = 3;

/** O horário cabe no período: manhã até 12:00, tarde das 12:00 às 18:00, noite depois das 18:00. */
export function cabeNoPeriodo(inicio: number, periodo: Periodo): boolean {
  if (periodo === "manha") return inicio < 12 * 60;
  if (periodo === "tarde") return inicio >= 12 * 60 && inicio < 18 * 60;
  if (periodo === "noite") return inicio >= 18 * 60;
  return true;
}

type Lido<T> = { ok: true; valor: T } | { ok: false; erro: string };
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const texto = (v: unknown, max: number): string => String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const idDe = (v: unknown, zero = false): number | null => { const n = Number(v); return Number.isSafeInteger(n) && (n > 0 || (zero && n === 0)) ? n : null; };

export interface EntradaNaEspera { servicoId: number; barbeiroId: number; data: string; periodo: Periodo; nome: string; telefone: string }
/** Quem entra na lista: o serviço, com quem (0 = tanto faz), o dia, o período, o nome e o WhatsApp (sem ele não há aviso). */
export function lerEntradaNaEspera(corpo: unknown): Lido<EntradaNaEspera> {
  const o = obj(corpo);
  if (String(o.site ?? "").trim()) return { ok: false, erro: "Não deu para entrar na lista. Atualize a página e tente de novo." };
  const servicoId = idDe(o.servico), barbeiroId = idDe(o.barbeiro ?? 0, true);
  if (servicoId === null) return { ok: false, erro: "Escolha o serviço." };
  if (barbeiroId === null) return { ok: false, erro: "Escolha com quem." };
  if (!dataValida(o.data)) return { ok: false, erro: "Escolha o dia." };
  const periodo = (PERIODOS as readonly string[]).includes(String(o.periodo ?? "qualquer")) ? (String(o.periodo ?? "qualquer") as Periodo) : null;
  if (!periodo) return { ok: false, erro: "Escolha o período (qualquer hora, manhã, tarde ou noite)." };
  const nome = texto(o.nome, 60);
  if (nome.length < 2 || !/\p{L}/u.test(nome)) return { ok: false, erro: "Digite o nome." };
  const telefone = telefoneComDdd(o.telefone);
  if (!telefone) return { ok: false, erro: "Digite o WhatsApp com o DDD, como (31) 99999-9999: é por ele que a vaga chega." };
  return { ok: true, valor: { servicoId, barbeiroId, data: o.data, periodo, nome, telefone } };
}

/** Quem da lista recebe a vaga: na ordem de chegada, os que querem esse barbeiro (ou tanto faz) e esse período. */
export function quemRecebeAVaga<T extends { id: number; barbeiroId: number | null; periodo: Periodo; criadoEm: number; ofertaAberta: boolean }>(
  lista: T[], vaga: { barbeiroId: number; inicio: number }, quantos = VAGA_PARA_QUANTOS,
): T[] {
  return lista
    .filter((x) => !x.ofertaAberta && (x.barbeiroId === null || x.barbeiroId === vaga.barbeiroId) && cabeNoPeriodo(vaga.inicio, x.periodo))
    .sort((a, b) => a.criadoEm - b.criadoEm || a.id - b.id)
    .slice(0, quantos);
}

const primeiroNome = (nome: string): string => {
  const n = nome.trim().split(/\s+/)[0] ?? "";
  return /^cliente$/i.test(n) ? "" : n;
};
/** A mensagem da vaga, com o link para confirmar (sem o link da agenda ligado, a pessoa responde a mensagem). */
export function msgDaVaga(o: { nome: string; barbearia: string; data: string; inicio: number; barbeiro: string; servico: string; link: string | null }): string {
  const oi = primeiroNome(o.nome);
  return `${oi ? `Oi, ${oi}!` : "Oi!"} Abriu um horário na ${o.barbearia}: ${diaCurto(o.data)} às ${horaDe(o.inicio)} com ${o.barbeiro} (${o.servico}). `
    + (o.link ? `Quer? Confirme aqui, o primeiro da lista de espera que confirmar fica com ele: ${o.link}` : "Quer? Responda esta mensagem: o primeiro da lista de espera que responder fica com ele.");
}
export const msgVagaOferecida = (data: string, inicio: number, barbeiro: string, nomes: string[], semZap: number): string =>
  `Abriu um horário ${diaCurto(data)} às ${horaDe(inicio)} com ${barbeiro}: a vaga foi oferecida a ${nomes.join(", ")}, da lista de espera.`
  + (semZap ? ` ${semZap === nomes.length ? "Não" : `Para ${semZap}, não`} consegui mandar pelo WhatsApp: mande pela lista de espera, na Agenda.` : "");
export const msgVagaPreenchida = (cliente: string, data: string, inicio: number, barbeiro: string): string =>
  `${cliente} ficou com a vaga da lista de espera: ${diaCurto(data)} às ${horaDe(inicio)} com ${barbeiro}.`;
