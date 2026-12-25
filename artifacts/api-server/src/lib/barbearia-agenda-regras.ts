// ───────────────────────────────────────────────────────────
// melhorias-98 — Barbearia, etapa 2: os barbeiros e a agenda. Sem banco, para dar
// para testar (o banco mora em lib/barbearia-agenda.ts).
//
// O horário da barbearia é o de Brasília, escrito como a pessoa fala: a data
// ("2026-12-14") e os minutos desde a meia-noite (600 = 10:00). Assim a grade não
// depende do fuso do servidor. Só a Agenda do JOE (meetings) recebe um instante.
//
// Um horário está livre para um barbeiro quando: é dia de trabalho dele; o serviço
// inteiro (execução + limpeza) cabe no turno; não encosta no almoço; não cruza com
// outro horário marcado com ele; e, se é hoje, começa daqui a pelo menos 15 minutos.
//
// melhorias-105 (Agenda sem faltas): a grade ganha o encaixe sem buracos, o horário
// ganha a falta ("faltou") e quem já faltou paga o sinal pelo Pix (a regra de cada
// barbearia, abaixo; o banco em lib/barbearia-sinal.ts).
// ───────────────────────────────────────────────────────────
import { lerPontos, CEM, reais } from "./precificacao-regras.ts";
import type { PerfilBarbearia, ServicoBarbearia } from "./barbearia-regras.ts";

export interface Barbeiro {
  nome: string;
  especialidade: string;
  dono: boolean; // o dono na cadeira: sem repasse
  comissao: number; // pontos
  dias: number[]; // 0 = domingo … 6 = sábado
  inicio: number; // minutos desde a meia-noite
  fim: number;
  almocoInicio: number | null;
  almocoFim: number | null;
}

export const FUSO = "America/Sao_Paulo";
export const ANTECEDENCIA_MIN = 15;
export const PASSOS = [15, 20, 30, 60] as const;
const DIAS_ABREV = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

type Lido<T> = { ok: true; valor: T } | { ok: false; erro: string };
const campo = (o: unknown): Record<string, unknown> => (o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : {});

/** "09:30" → 570; vazio → null; inválido → NaN. */
export function minutosDe(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isInteger(v) && v >= 0 && v < 1440 ? v : NaN;
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v).trim());
  if (!m) return NaN;
  const h = Number(m[1]), mi = Number(m[2]);
  return h < 24 && mi < 60 ? h * 60 + mi : NaN;
}
export const horaDe = (min: number): string => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

export function lerBarbeiro(corpo: unknown): Lido<Barbeiro> {
  const o = campo(corpo);
  const nome = typeof o.nome === "string" ? o.nome.trim().replace(/\s+/g, " ") : "";
  if (!nome || nome.length > 60) return { ok: false, erro: "Digite o nome do barbeiro (até 60 letras)." };
  const especialidade = typeof o.especialidade === "string" ? o.especialidade.trim().replace(/\s+/g, " ").slice(0, 80) : "";
  const dono = o.dono === true || o.dono === "true";
  const comissao = dono ? 0 : lerPontos(o.comissao ?? 0) ?? 0;
  if (Number.isNaN(comissao)) return { ok: false, erro: "Comissão: de 0% a 100%." };
  const dias = Array.isArray(o.dias) ? [...new Set(o.dias.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [];
  if (!dias.length) return { ok: false, erro: "Marque pelo menos um dia de trabalho." };
  const inicio = minutosDe(o.inicio), fim = minutosDe(o.fim);
  if (inicio === null || fim === null || Number.isNaN(inicio) || Number.isNaN(fim) || inicio >= fim) return { ok: false, erro: "Turno: o início tem que ser antes do fim (ex.: 09:00 às 19:00)." };
  let almocoInicio = minutosDe(o.almocoInicio), almocoFim = minutosDe(o.almocoFim);
  if (almocoInicio === null && almocoFim === null) { almocoInicio = null; almocoFim = null; }
  else if (almocoInicio === null || almocoFim === null || Number.isNaN(almocoInicio) || Number.isNaN(almocoFim) || almocoInicio >= almocoFim || almocoInicio < inicio || almocoFim > fim) {
    return { ok: false, erro: "Almoço: dentro do turno, com o início antes do fim (ou deixe os dois em branco)." };
  }
  return { ok: true, valor: { nome, especialidade, dono, comissao, dias, inicio, fim, almocoInicio, almocoFim } };
}

export function barbeiroGuardado(nome: string, dados: unknown): Barbeiro {
  const d = campo(dados);
  const lido = lerBarbeiro({ ...d, nome, comissao: (Number(d.comissao) || 0) / 100 });
  return lido.ok ? lido.valor : { nome: nome || "Barbeiro", especialidade: "", dono: false, comissao: 0, dias: [1, 2, 3, 4, 5, 6], inicio: 540, fim: 1140, almocoInicio: null, almocoFim: null };
}
export function dadosDoBarbeiro(b: Barbeiro): Omit<Barbeiro, "nome"> {
  const { nome: _n, ...resto } = b;
  return resto;
}

// ── As datas ──────────────────────────────────────────────────────────
export function dataValida(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [a, m, d] = v.split("-").map(Number);
  const x = new Date(Date.UTC(a!, m! - 1, d!));
  return x.getUTCFullYear() === a && x.getUTCMonth() === m! - 1 && x.getUTCDate() === d;
}
export function diaDaSemana(data: string): number {
  const [a, m, d] = data.split("-").map(Number);
  return new Date(Date.UTC(a!, m! - 1, d!)).getUTCDay();
}
export function somarDias(data: string, n: number): string {
  const [a, m, d] = data.split("-").map(Number);
  return new Date(Date.UTC(a!, m! - 1, d! + n)).toISOString().slice(0, 10);
}
/** Agora, no relógio de Brasília. */
export function agoraEmBrasilia(quando = new Date()): { data: string; minutos: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(quando).map((x) => [x.type, x.value]));
  return { data: `${p.year}-${p.month}-${p.day}`, minutos: Number(p.hour) * 60 + Number(p.minute) };
}
/** O instante (para a Agenda do JOE) de uma data e hora de Brasília (sem horário de verão desde 2019). */
export function instante(data: string, minutos: number): Date {
  return new Date(`${data}T${horaDe(minutos)}:00-03:00`);
}
export const diaCurto = (data: string): string => `${DIAS_ABREV[diaDaSemana(data)]} ${data.slice(8, 10)}/${data.slice(5, 7)}`;

// ── A grade de horários ───────────────────────────────────────────────
/** `encaixe`: o horário fora da grade, colado no anterior ou no próximo (melhorias-105). */
export interface Horario { inicio: number; fim: number; livre: boolean; encaixe?: boolean }
export const cruza = (a: { inicio: number; fim: number }, b: { inicio: number; fim: number }) => a.inicio < b.fim && a.fim > b.inicio;

/**
 * melhorias-105 (Agenda sem faltas): o encaixe sem buracos — a "Agenda Tetris". Além dos horários da grade, a
 * agenda oferece o que cola no fim do horário anterior e o que cola no começo do próximo (ou do almoço, ou do fim
 * do turno); e esconde o horário que deixaria um buraco menor que o menor serviço da casa (um tempo que ninguém
 * compra), quando aquele espaço livre tem outra opção sem buraco. O horário da grade já ocupado continua na lista
 * (riscado na tela), para a pessoa ver o dia.
 */
export function horariosDoDia(o: {
  barbeiro: Barbeiro; data: string; duracao: number; ocupados: { inicio: number; fim: number }[];
  agora: { data: string; minutos: number }; passo?: number; menorServico?: number;
}): { trabalha: boolean; horarios: Horario[] } {
  const b = o.barbeiro;
  if (!b.dias.includes(diaDaSemana(o.data))) return { trabalha: false, horarios: [] };
  if (o.data < o.agora.data || o.duracao <= 0) return { trabalha: true, horarios: [] };
  const passo = PASSOS.includes(o.passo as (typeof PASSOS)[number]) ? o.passo! : 30;
  const hoje = o.data === o.agora.data;
  const cedo = hoje ? o.agora.minutos + ANTECEDENCIA_MIN : -1;
  const menor = Math.max(0, Math.trunc(o.menorServico ?? 0));
  const almoco = b.almocoInicio !== null && b.almocoFim !== null ? { inicio: b.almocoInicio, fim: b.almocoFim } : null;
  const naGrade = (t: number) => (t - b.inicio) % passo === 0;
  const buraco = (g: number) => g > 0 && g < menor;

  // Os espaços livres do turno: sem o almoço e sem o que já está marcado.
  const bloqueios = [...o.ocupados, ...(almoco ? [almoco] : [])]
    .filter((x) => x.fim > b.inicio && x.inicio < b.fim).sort((x, y) => x.inicio - y.inicio);
  const janelas: { inicio: number; fim: number }[] = [];
  let cursor = b.inicio;
  for (const x of bloqueios) {
    if (x.inicio > cursor) janelas.push({ inicio: cursor, fim: Math.min(x.inicio, b.fim) });
    cursor = Math.max(cursor, x.fim);
  }
  if (cursor < b.fim) janelas.push({ inicio: cursor, fim: b.fim });

  const horarios = new Map<number, Horario>();
  for (const j of janelas) {
    // Hoje, o que já passou não é buraco: a sobra à esquerda não conta.
    const passou = hoje && j.inicio < o.agora.minutos;
    const pontos = new Set<number>([j.inicio, j.fim - o.duracao]);
    for (let t = b.inicio + Math.ceil((j.inicio - b.inicio) / passo) * passo; t + o.duracao <= j.fim; t += passo) pontos.add(t);
    const candidatos = [...pontos]
      .filter((t) => t >= j.inicio && t + o.duracao <= j.fim && t >= cedo)
      .sort((x, y) => x - y)
      .map((t) => ({ t, morto: (!passou && buraco(t - j.inicio)) || buraco(j.fim - t - o.duracao) }));
    const limpos = candidatos.filter((c) => !c.morto);
    for (const c of limpos.length ? limpos : candidatos) {
      horarios.set(c.t, { inicio: c.t, fim: c.t + o.duracao, livre: true, ...(naGrade(c.t) ? {} : { encaixe: true }) });
    }
  }
  // Os da grade que já estão ocupados (a tela mostra riscados).
  for (let t = b.inicio; t + o.duracao <= b.fim; t += passo) {
    const h = { inicio: t, fim: t + o.duracao };
    if (horarios.has(t) || t < cedo || (almoco && cruza(h, almoco))) continue;
    if (o.ocupados.some((x) => cruza(h, x))) horarios.set(t, { ...h, livre: false });
  }
  return { trabalha: true, horarios: [...horarios.values()].sort((x, y) => x.inicio - y.inicio) };
}

/** melhorias-105: "faltou" — o cliente não veio (o horário passou e ninguém sentou na cadeira). */
export type StatusDoHorario = "agendado" | "concluido" | "cancelado" | "faltou";
/**
 * O horário como ele está de verdade: um agendado cujo compromisso foi cancelado (ou
 * apagado) na Agenda do JOE está cancelado — a cadeira fica livre de novo.
 */
export function statusEfetivo(status: string, meetingId: number | null, statusDoCompromisso: string | null): StatusDoHorario {
  if (status === "concluido" || status === "cancelado" || status === "faltou") return status;
  if (meetingId !== null && (statusDoCompromisso === null || statusDoCompromisso === "cancelada")) return "cancelado";
  return "agendado";
}

// ── melhorias-105: as faltas e o sinal pelo Pix ───────────────────────
/** O cliente pelo telefone: o DDD e os 8 últimos números (o +55 e o 9 da frente não contam). Sem DDD, null. */
export function chaveDoTelefone(v: unknown): string | null {
  let d = String(v ?? "").replace(/\D/g, "");
  if (d.length >= 12 && d.startsWith("55")) d = d.slice(2);
  if (d.length < 10 || d.length > 11) return null;
  return d.slice(0, 2) + d.slice(-8);
}

/** A regra do sinal de cada barbearia: quem já faltou paga um pedaço do serviço pelo Pix para garantir o horário. */
export interface RegraDoSinal {
  ligado: boolean;
  faltas: number; // a partir de quantas faltas
  percentual: number; // pontos do preço do serviço
  dias: number[]; // 0 = domingo … 6 = sábado (os dias cheios)
  prazoMin: number; // quanto tempo o horário fica guardado esperando o Pix
}
export const REGRA_DO_SINAL_PADRAO: RegraDoSinal = { ligado: false, faltas: 2, percentual: 3000, dias: [5, 6], prazoMin: 60 };
export const PRAZOS_DO_SINAL = [30, 60, 120, 240] as const;
const diasValidos = (v: unknown): number[] =>
  Array.isArray(v) ? [...new Set(v.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((x, y) => x - y) : [];

export function lerRegraDoSinal(corpo: unknown): Lido<RegraDoSinal> {
  const o = campo(corpo);
  const faltas = Number(o.faltas);
  if (!Number.isInteger(faltas) || faltas < 1 || faltas > 10) return { ok: false, erro: "A partir de quantas faltas: de 1 a 10." };
  const percentual = lerPontos(o.percentual);
  if (percentual === null || Number.isNaN(percentual) || percentual < 500 || percentual > CEM) return { ok: false, erro: "O sinal: de 5% a 100% do serviço." };
  const dias = diasValidos(o.dias);
  const ligado = o.ligado === true || o.ligado === "true";
  if (ligado && !dias.length) return { ok: false, erro: "Escolha em que dias o sinal vale." };
  const prazoMin = Number(o.prazoMin);
  if (!(PRAZOS_DO_SINAL as readonly number[]).includes(prazoMin)) return { ok: false, erro: "Escolha o prazo para o cliente pagar o sinal." };
  return { ok: true, valor: { ligado, faltas, percentual, dias, prazoMin } };
}

/** O que está guardado volta como regra válida (o que não presta cai no padrão, desligado). */
export function regraDoSinalGuardada(dados: unknown): RegraDoSinal {
  const d = campo(dados);
  const p = REGRA_DO_SINAL_PADRAO;
  const inteiro = (v: unknown, min: number, max: number, padrao: number) => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : padrao);
  const dias = diasValidos(d.dias);
  return {
    ligado: d.ligado === true && dias.length > 0,
    faltas: inteiro(d.faltas, 1, 10, p.faltas),
    percentual: inteiro(d.percentual, 500, CEM, p.percentual),
    dias: dias.length ? dias : [...p.dias],
    prazoMin: (PRAZOS_DO_SINAL as readonly number[]).includes(d.prazoMin as number) ? (d.prazoMin as number) : p.prazoMin,
  };
}

/** Pede o sinal: a regra ligada, o cliente com as faltas da regra e o dia na lista. */
export const exigeSinal = (r: RegraDoSinal, faltas: number, data: string): boolean => r.ligado && faltas >= r.faltas && r.dias.includes(diaDaSemana(data));
export const valorDoSinal = (preco: number, percentual: number): number => Math.round((preco * percentual) / CEM);
/** O horário fica guardado pelo prazo da regra, nunca depois de ele começar. */
export const prazoDoSinal = (agora: Date, comeco: Date, prazoMin: number): Date => new Date(Math.min(agora.getTime() + prazoMin * 60_000, comeco.getTime()));
/** "até as 15:30" (hoje) ou "até sáb 13/12 às 00:30". */
export function ateQuando(prazo: Date, hoje: string): string {
  const q = agoraEmBrasilia(prazo);
  return q.data === hoje ? `até as ${horaDe(q.minutos)}` : `até ${diaCurto(q.data)} às ${horaDe(q.minutos)}`;
}

// ── O dinheiro do horário ─────────────────────────────────────────────
/** O preço do horário: o cobrado; sem ele, o sugerido. */
export const precoDoHorario = (s: ServicoBarbearia, sugerido: number | null): number => s.precoCobrado ?? sugerido ?? 0;

/** A parte do barbeiro: a comissão dele sobre a base da barbearia (o dono na cadeira não tem repasse). */
export function repasseDoHorario(p: PerfilBarbearia, b: Barbeiro, s: ServicoBarbearia, preco: number): number {
  if (b.dono || preco <= 0) return 0;
  const base = p.baseComissao === "liquido" ? Math.max(0, preco * (1 - p.taxaCartao / CEM) - s.produtos) : preco;
  return Math.round((b.comissao / CEM) * base);
}

// ── As mensagens do WhatsApp (o Agendamento Interativo no modo barbearia) ──
export const msgServicos = (intro: string, itens: { n: number; nome: string; preco: number; minutos: number }[]) =>
  `${intro.trim() || "✂️ Vamos marcar! Qual serviço você quer? Responda com o número:"}\n\n${itens.map((i) => `${i.n}) ${i.nome} — ${reais(i.preco)} (${i.minutos} min)`).join("\n")}`;
export const msgBarbeiros = (servico: string, itens: { n: number; nome: string; especialidade: string }[]) =>
  `${servico}: com quem você quer? Responda com o número (ou 0 para trocar o serviço):\n\n${itens.map((i) => `${i.n}) ${i.nome}${i.especialidade ? ` — ${i.especialidade}` : ""}`).join("\n")}`;
export const msgDias = (barbeiro: string, itens: { n: number; data: string }[], voltar = "trocar de barbeiro") =>
  `Dias com horário livre com ${barbeiro} — responda com o número (ou 0 para ${voltar}):\n\n${itens.map((i) => `${i.n}) ${diaCurto(i.data)}`).join("\n")}`;
export const msgHorarios = (barbeiro: string, data: string, itens: { n: number; inicio: number }[]) =>
  `Horários livres com ${barbeiro} na ${diaCurto(data)} — responda com o número (ou 0 para ver outros dias):\n\n${itens.map((i) => `${i.n}) ${horaDe(i.inicio)}`).join("\n")}`;
/** melhorias-105: o sinal pelo WhatsApp (o código do Pix vai na mensagem seguinte) e o sinal recebido. */
export const msgSinal = (servico: string, barbeiro: string, data: string, inicio: number, valor: number, ate: string) =>
  `Quase lá! Para garantir ${servico} com ${barbeiro} na ${diaCurto(data)} às ${horaDe(inicio)}, falta o sinal de ${reais(valor)} pelo Pix — o resto você paga na barbearia. Pague ${ate}: se o sinal não cair, o horário volta para a agenda. O código do Pix (copia e cola) vem na próxima mensagem 👇`;
export const msgSinalPago = (servico: string, barbeiro: string, data: string, inicio: number) =>
  `Sinal recebido ✅ ${servico} com ${barbeiro} na ${diaCurto(data)} às ${horaDe(inicio)}: horário garantido. Até lá!`;
export const msgConfirmado = (servico: string, barbeiro: string, data: string, inicio: number) =>
  `Prontinho! ✅ ${servico} com ${barbeiro} na ${diaCurto(data)} às ${horaDe(inicio)}. Até lá!`;
