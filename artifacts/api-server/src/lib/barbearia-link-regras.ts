// ───────────────────────────────────────────────────────────
// melhorias-110 — Barbearia: o cliente marca sozinho pelo link (joeapp.com.br/agendar/<endereço>, o da bio).
// As regras, sem banco: o que a barbearia configura, o pedido que chega da página, a antecedência, o barbeiro
// do "tanto faz" e quando o cliente ainda pode desmarcar. O banco fica em barbearia-link.ts.
// ───────────────────────────────────────────────────────────
import { chaveDoTelefone, dataValida, diaCurto, horaDe, minutosDe, somarDias } from "./barbearia-agenda-regras.ts";

/** Com quanto tempo de antecedência o cliente pode marcar (minutos): na hora, 30 min, 1 h, 2 h, 4 h ou 1 dia. */
export const ANTECEDENCIAS = [0, 30, 60, 120, 240, 1440] as const;
/** Até quantos dias para a frente a página oferece. */
export const DIAS_PARA_A_FRENTE = [7, 14, 21, 30] as const;
/** Horários marcados pelo link ainda por vir, por WhatsApp (contra quem enche a agenda de mentira). */
export const MAX_HORARIOS_POR_TELEFONE = 2;

export interface ConfigDoLink {
  ligado: boolean;
  antecedenciaMin: number;
  diasFrente: number;
  /** O WhatsApp da barbearia (só os números, com o DDD), para o botão "Falar com a barbearia". */
  whatsapp: string | null;
  /** O endereço da barbearia, como a pessoa escreveu (aparece na página). */
  local: string | null;
}
export const CONFIG_PADRAO: ConfigDoLink = { ligado: false, antecedenciaMin: 60, diasFrente: 30, whatsapp: null, local: null };

type Lido<T> = { ok: true; valor: T } | { ok: false; erro: string };
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const texto = (v: unknown, max: number): string => String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const digitos = (v: unknown): string => String(v ?? "").replace(/\D/g, "");
/** O telefone com o DDD (10 ou 11 números, sem o 55), ou null. */
export function telefoneComDdd(v: unknown): string | null {
  let d = digitos(v);
  if (d.length >= 12 && d.startsWith("55")) d = d.slice(2);
  return (d.length === 10 || d.length === 11) && chaveDoTelefone(d) ? d : null;
}

/** O que está guardado no banco (o que não fizer sentido volta ao padrão). */
export function configGuardada(v: unknown, ligado: boolean): ConfigDoLink {
  const o = obj(v);
  const ante = Number(o.antecedenciaMin), dias = Number(o.diasFrente);
  return {
    ligado,
    antecedenciaMin: (ANTECEDENCIAS as readonly number[]).includes(ante) ? ante : CONFIG_PADRAO.antecedenciaMin,
    diasFrente: (DIAS_PARA_A_FRENTE as readonly number[]).includes(dias) ? dias : CONFIG_PADRAO.diasFrente,
    whatsapp: telefoneComDdd(o.whatsapp),
    local: texto(o.local, 120) || null,
  };
}

/** O que a barbearia muda (o que não vier fica como está). */
export function lerConfigDoLink(corpo: unknown, atual: ConfigDoLink): Lido<ConfigDoLink> {
  const o = obj(corpo);
  const c: ConfigDoLink = { ...atual };
  if ("ligado" in o) c.ligado = o.ligado === true;
  if ("antecedencia" in o) {
    const n = Number(o.antecedencia);
    if (!(ANTECEDENCIAS as readonly number[]).includes(n)) return { ok: false, erro: "Escolha a antecedência da lista." };
    c.antecedenciaMin = n;
  }
  if ("dias" in o) {
    const n = Number(o.dias);
    if (!(DIAS_PARA_A_FRENTE as readonly number[]).includes(n)) return { ok: false, erro: "Escolha até quantos dias para a frente (7, 14, 21 ou 30)." };
    c.diasFrente = n;
  }
  if ("whatsapp" in o) {
    if (!String(o.whatsapp ?? "").trim()) c.whatsapp = null;
    else {
      const t = telefoneComDdd(o.whatsapp);
      if (!t) return { ok: false, erro: "WhatsApp da barbearia: digite com o DDD, como (31) 99999-9999." };
      c.whatsapp = t;
    }
  }
  if ("local" in o) c.local = texto(o.local, 120) || null;
  return { ok: true, valor: c };
}

// ── O pedido que chega da página ──────────────────────────────────────
export interface PedidoDoLink { servicoId: number; barbeiroId: number; data: string; inicio: number; nome: string; telefone: string }
const idDe = (v: unknown, zero = false): number | null => {
  const n = Number(v);
  return Number.isSafeInteger(n) && (n > 0 || (zero && n === 0)) ? n : null;
};
/** `barbeiroId` 0 = tanto faz. O campo `site` fica escondido na página: quem preenche é robô. */
export function lerPedidoDoLink(corpo: unknown): Lido<PedidoDoLink> {
  const o = obj(corpo);
  if (String(o.site ?? "").trim()) return { ok: false, erro: "Não deu para marcar. Atualize a página e tente de novo." };
  const servicoId = idDe(o.servico), barbeiroId = idDe(o.barbeiro, true);
  if (servicoId === null) return { ok: false, erro: "Escolha o serviço." };
  if (barbeiroId === null) return { ok: false, erro: "Escolha com quem." };
  if (!dataValida(o.data)) return { ok: false, erro: "Escolha o dia." };
  const inicio = minutosDe(o.inicio);
  if (inicio === null || Number.isNaN(inicio)) return { ok: false, erro: "Escolha o horário." };
  const nome = texto(o.nome, 60);
  if (nome.length < 2 || !/\p{L}/u.test(nome)) return { ok: false, erro: "Digite o seu nome." };
  const telefone = telefoneComDdd(o.telefone);
  if (!telefone) return { ok: false, erro: "Digite o seu WhatsApp com o DDD, como (31) 99999-9999." };
  return { ok: true, valor: { servicoId, barbeiroId, data: o.data, inicio, nome, telefone } };
}

// ── O tempo ───────────────────────────────────────────────────────────
type Agora = { data: string; minutos: number };
/** Dias inteiros de uma data até a outra. */
export function diasEntre(de: string, ate: string): number {
  const ms = (d: string) => { const [a, m, dd] = d.split("-").map(Number) as [number, number, number]; return Date.UTC(a, m - 1, dd); };
  return Math.round((ms(ate) - ms(de)) / 86_400_000);
}
/** Minutos de agora até o começo do horário. */
export const minutosAte = (data: string, inicio: number, agora: Agora): number => diasEntre(agora.data, data) * 1440 + inicio - agora.minutos;
/** O horário começa com pelo menos a antecedência da barbearia. */
export const cabeNaAntecedencia = (data: string, inicio: number, agora: Agora, antecedenciaMin: number): boolean =>
  minutosAte(data, inicio, agora) >= antecedenciaMin;
/** O dia está entre hoje e o último dia que a página oferece. */
export const dentroDaJanela = (data: string, hoje: string, diasFrente: number): boolean => data >= hoje && data <= somarDias(hoje, diasFrente - 1);
/** Neste dia, a antecedência pode tirar horários (é preciso conferir um por um). */
export const diaNoLimite = (data: string, agora: Agora, antecedenciaMin: number): boolean => diasEntre(agora.data, data) * 1440 < agora.minutos + antecedenciaMin;

/** "Tanto faz": o barbeiro com menos horários no dia (no empate, o primeiro da lista). */
export function barbeiroMenosOcupado(candidatos: { id: number; horariosNoDia: number }[]): number | null {
  let melhor: { id: number; horariosNoDia: number } | null = null;
  for (const c of candidatos) if (!melhor || c.horariosNoDia < melhor.horariosNoDia) melhor = c;
  return melhor?.id ?? null;
}

/** O cliente desmarca pela página: o horário está marcado, o sinal não foi pago e ainda falta a antecedência. */
export function podeDesmarcar(o: { status: string; sinalPago: boolean; data: string; inicio: number; agora: Agora; antecedenciaMin: number }): boolean {
  return o.status === "agendado" && !o.sinalPago && minutosAte(o.data, o.inicio, o.agora) >= Math.max(o.antecedenciaMin, 1);
}

// ── Os textos ─────────────────────────────────────────────────────────
const quando = (data: string, inicio: number) => `${diaCurto(data)} às ${horaDe(inicio)}`;
export const msgNovoPeloLink = (cliente: string, servico: string, barbeiro: string, data: string, inicio: number, sinal: boolean): string =>
  `${cliente} marcou ${servico} com ${barbeiro}, ${quando(data, inicio)}, pelo link.${sinal ? " O horário fica guardado esperando o sinal pelo Pix." : ""}`;
export const msgDesmarcouPeloLink = (cliente: string, servico: string, barbeiro: string, data: string, inicio: number): string =>
  `${cliente} desmarcou pelo link: ${servico} com ${barbeiro}, ${quando(data, inicio)}. O horário voltou para a agenda.`;

// ── A página: o nome da barbearia no título e no card do link (WhatsApp, Instagram) ──
const escHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export function paginaDoAgendar(html: string, nome: string): string {
  const t = escHtml(`Agendar horário · ${nome}`);
  return html.replace("<title>Agendar horário</title>", `<title>${t}</title>`)
    .replace('<meta property="og:title" content="Agendar horário" />', `<meta property="og:title" content="${t}" />`);
}
