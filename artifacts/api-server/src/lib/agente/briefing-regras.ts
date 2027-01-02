// Rodada 2 do Jarvis: o briefing do dia (antecipação) e o alerta de risco. Puro: a foto do dia, o que mudou desde
// a última leitura, as 3 ações de maior valor e o limiar de "valor relevante". Tudo da fonte única (contexto vivo).
import type { DadosDoContexto } from "./contexto-vivo-regras";

export type FotoDoBriefing = {
  dia: string; recorte: "gestao" | "vendedor";
  meta: { rotulo: string; valor: number | null; realizado: number; falta: number; diasRestantes: number; ritmoDiario: number | null };
  risco: { id: number; nome: string; valor: number; dias: number; etapa: string; dono: string }[];
  vencidos: { id?: number; titulo: string; dias: number }[];
  hoje: { titulo: string; hora: string }[];
  semDono: { id: number; nome: string; valor: number; etapa: string }[];
  acoes: { acao: string; porque: string; valor: number; exec?: ExecDaAcao }[];
  /** Só na gestão: quem pode receber um negócio sem dono (a sugestão primeiro: quem vendeu menos no mês). */
  equipe?: { id: number; nome: string }[];
};
/** Rodada 3 do Jarvis: o que o JOE pode fazer por uma ação do briefing (sempre com o ok de quem abriu). */
export type ExecDaAcao =
  | { tipo: "retomar"; leadId: number; nome: string }
  | { tipo: "dono"; leadId: number; nome: string }
  | { tipo: "remarcar"; meetingId: number; titulo: string };

const brl = (v: number) => "R$ " + (Math.round(v * 100) / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
const nomeDe = (n: string | null, e: string | null) => e || n || "Negócio sem nome";

/** O dia no horário de Brasília (AAAA-MM-DD). */
export function diaBr(agora: Date): string {
  return new Date(agora.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
}
/** Dias que faltam no mês, contando hoje (horário de Brasília). */
export function diasRestantesNoMes(agora: Date): number {
  const d = new Date(agora.getTime() - 3 * 3_600_000);
  const ultimo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  return ultimo - d.getUTCDate() + 1;
}

/** A chave de idempotência da ação (tipo + alvo). Retomar e mover contam pelo negócio; remarcar pela reunião. */
export function chaveDaAcao(tipo: string, alvo: number, destino = 0): string | null {
  if (!Number.isSafeInteger(alvo) || alvo <= 0) return tipo === "retomar" || tipo === "mover" || tipo === "dono" || tipo === "remarcar" ? `${tipo}:0` : null;
  if (tipo === "mover") return `mover:lead:${alvo}:etapa:${destino}`;
  if (tipo === "retomar" || tipo === "dono") return `${tipo}:lead:${alvo}`;
  if (tipo === "remarcar") return `remarcar:reuniao:${alvo}`;
  return null;
}
/** A ação do briefing já feita hoje não é oferecida de novo (qualquer ação no mesmo negócio conta). */
export function jaFeitaHoje(exec: ExecDaAcao, feitas: Set<string>): boolean {
  if (exec.tipo === "remarcar") return feitas.has(`remarcar:reuniao:${exec.meetingId}`);
  return [...feitas].some((k) => k === `retomar:lead:${exec.leadId}` || k === `dono:lead:${exec.leadId}` || k.startsWith(`mover:lead:${exec.leadId}:`));
}

/** O próximo dia útil (segunda a sexta) à hora dada no horário de Brasília. */
export function proximoDiaUtilAs(agora: Date, hora: number): Date {
  const d = new Date(agora.getTime() - 3 * 3_600_000);
  const alvo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, hora + 3, 0, 0));
  while ([0, 6].includes(new Date(alvo.getTime() - 3 * 3_600_000).getUTCDay())) alvo.setUTCDate(alvo.getUTCDate() + 1);
  return alvo;
}

/** A foto do dia a partir do contexto vivo (escopado por empresa e papel). */
export function fotoDoBriefing(d: Extract<DadosDoContexto, { tipo: "ok" }>, agora: Date): FotoDoBriefing {
  const m = d.metricas;
  const dono = new Map(m.por_vendedor.filter((v) => v.id != null).map((v) => [v.id as number, v.nome]));
  const meta = m.meta.valor;
  const falta = meta ? Math.max(0, meta - m.receita_mes) : 0;
  const dias = diasRestantesNoMes(agora);
  const risco = d.parados.map((p) => ({ id: p.id, nome: nomeDe(p.nome, p.empresa), valor: p.valor, dias: p.dias_parado, etapa: p.lista || "sem etapa",
    dono: p.seller_id != null ? dono.get(p.seller_id) ?? "fora da equipe" : "sem dono" }));
  const semDono = (d.semDono ?? []).map((s) => ({ id: s.id ?? 0, nome: s.nome, valor: s.valor, etapa: s.etapa }));
  // As 3 ações de maior valor hoje: retomar o parado que mais vale (valor × dias), dar dono ao maior sem dono, e o
  // follow-up vencido mais antigo. O "porquê" em uma linha e o valor envolvido.
  const cand: FotoDoBriefing["acoes"] = [];
  for (const r of risco.slice(0, 3)) cand.push({ acao: `Retomar ${r.nome} (${r.etapa})`, porque: `parado há ${r.dias} dias — é dinheiro esfriando`, valor: r.valor, exec: { tipo: "retomar", leadId: r.id, nome: r.nome } });
  if (d.recorte === "gestao") for (const s of semDono.slice(0, 2)) cand.push({ acao: `Dar dono a ${s.nome}`, porque: "negócio aberto sem ninguém cuidando", valor: s.valor, ...(s.id ? { exec: { tipo: "dono" as const, leadId: s.id, nome: s.nome } } : {}) });
  const acoes = cand.sort((a, b) => b.valor - a.valor).slice(0, 3);
  const fu = d.followups.itens[0];
  if (acoes.length < 3 && fu) acoes.push({ acao: `Fazer o follow-up "${fu.titulo}"`, porque: `vencido há ${fu.dias} dia(s)`, valor: 0, ...(fu.id ? { exec: { tipo: "remarcar" as const, meetingId: fu.id, titulo: fu.titulo } } : {}) });
  const equipe = d.recorte === "gestao"
    ? m.por_vendedor.filter((v) => v.id != null).sort((a, b) => a.receita_mes - b.receita_mes).map((v) => ({ id: v.id as number, nome: v.nome }))
    : undefined;
  return {
    dia: diaBr(agora), recorte: d.recorte,
    meta: { rotulo: m.meta.rotulo, valor: meta, realizado: m.receita_mes, falta, diasRestantes: dias, ritmoDiario: meta ? Math.ceil(falta / Math.max(1, dias)) : null },
    risco, vencidos: d.followups.itens, hoje: d.followups.hoje ?? [], semDono, acoes, ...(equipe ? { equipe } : {}),
  };
}

export type DeltaDoBriefing = { novosEmRisco: FotoDoBriefing["risco"]; sairamDoRisco: string[]; novosSemDono: FotoDoBriefing["semDono"]; novosVencidos: string[]; realizado: number };

/** O que mudou desde a última leitura (nada → listas vazias e realizado 0). */
export function deltaDoBriefing(antes: FotoDoBriefing | null, agora: FotoDoBriefing): DeltaDoBriefing {
  if (!antes) return { novosEmRisco: agora.risco, sairamDoRisco: [], novosSemDono: agora.semDono, novosVencidos: agora.vencidos.map((v) => v.titulo), realizado: 0 };
  const idsR = new Set(antes.risco.map((r) => r.id)), idsS = new Set(antes.semDono.map((s) => s.id)), venc = new Set(antes.vencidos.map((v) => v.titulo));
  const agoraR = new Set(agora.risco.map((r) => r.id));
  return {
    novosEmRisco: agora.risco.filter((r) => !idsR.has(r.id)),
    sairamDoRisco: antes.risco.filter((r) => !agoraR.has(r.id)).map((r) => r.nome),
    novosSemDono: agora.semDono.filter((s) => !idsS.has(s.id)),
    novosVencidos: agora.vencidos.filter((v) => !venc.has(v.titulo)).map((v) => v.titulo),
    realizado: Math.round((agora.meta.realizado - antes.meta.realizado) * 100) / 100,
  };
}
export const deltaVazio = (x: DeltaDoBriefing) => !x.novosEmRisco.length && !x.sairamDoRisco.length && !x.novosSemDono.length && !x.novosVencidos.length && !x.realizado;

/** Os dados do briefing completo, em texto, para o JOE escrever na persona (números primeiro). */
export function dadosDoBriefingCompleto(f: FotoDoBriefing, delta: DeltaDoBriefing | null): string {
  const L: string[] = [];
  const mt = f.meta;
  L.push(mt.valor ? `${mt.rotulo}: ${brl(mt.valor)}. Realizado: ${brl(mt.realizado)}. Falta ${brl(mt.falta)} em ${mt.diasRestantes} dia(s): ritmo necessário de ${brl(mt.ritmoDiario ?? 0)} por dia.`
    : `${mt.rotulo}. Realizado no mês: ${brl(mt.realizado)}.`);
  const novos = delta && delta.novosEmRisco.length < f.risco.length ? delta.novosEmRisco : null;
  L.push(f.risco.length ? `Em risco (parados 7+ dias): ${f.risco.length}, ${brl(f.risco.reduce((s, r) => s + r.valor, 0))}.${novos?.length ? ` Entraram em risco desde a última leitura: ${novos.slice(0, 5).map((r) => `${r.nome} (${brl(r.valor)}, ${r.dias} dias, ${r.dono})`).join("; ")}.` : ""}` : "Em risco: nenhum.");
  L.push(f.vencidos.length ? `Follow-ups vencidos: ${f.vencidos.length} (${f.vencidos.slice(0, 3).map((v) => `${v.titulo}, há ${v.dias} dia(s)`).join("; ")}).` : "Follow-ups vencidos: nenhum.");
  L.push(f.hoje.length ? `Vencendo hoje: ${f.hoje.slice(0, 4).map((h) => `${h.titulo} às ${h.hora}`).join("; ")}.` : "Vencendo hoje: nenhum.");
  if (f.recorte === "gestao") L.push(f.semDono.length ? `Abertos sem dono: ${f.semDono.length} (${f.semDono.slice(0, 3).map((s) => `${s.nome}, ${brl(s.valor)}`).join("; ")}).` : "Abertos sem dono: nenhum.");
  L.push(f.acoes.length ? `As 3 ações de maior valor hoje: ${f.acoes.map((a, i) => `${i + 1}) ${a.acao} — ${a.porque}${a.valor ? ` — ${brl(a.valor)}` : ""}`).join(" ")}` : "Ações de maior valor: nada urgente hoje.");
  return L.join("\n");
}
export function dadosDoDelta(x: DeltaDoBriefing): string {
  const L: string[] = [];
  if (x.realizado) L.push(`Realizado do mês ${x.realizado > 0 ? "subiu" : "mudou"} ${brl(Math.abs(x.realizado))} desde a última leitura.`);
  if (x.novosEmRisco.length) L.push(`Entraram em risco: ${x.novosEmRisco.slice(0, 5).map((r) => `${r.nome} (${brl(r.valor)}, ${r.dias} dias, ${r.dono})`).join("; ")}.`);
  if (x.sairamDoRisco.length) L.push(`Saíram do risco: ${x.sairamDoRisco.slice(0, 5).join("; ")}.`);
  if (x.novosVencidos.length) L.push(`Follow-ups que venceram: ${x.novosVencidos.slice(0, 4).join("; ")}.`);
  if (x.novosSemDono.length) L.push(`Novos sem dono: ${x.novosSemDono.slice(0, 4).map((s) => `${s.nome} (${brl(s.valor)})`).join("; ")}.`);
  return L.join("\n");
}

export const PEDIDO_DO_BRIEFING = (dados: string, delta: boolean) =>
  `${delta ? "BRIEFING — SÓ O QUE MUDOU desde a última leitura de hoje." : "BRIEFING DO DIA (primeira abertura de hoje)."} Escreva na sua persona: direto, número primeiro, sem preâmbulo nem saudação longa. ` +
  `Use SÓ estes dados (são da fonte única; não invente nada além deles):\n${dados}\n` +
  (delta ? "Em até 3 linhas." : "Formato: uma linha da meta e do ritmo; depois risco, follow-ups e sem dono em poucas linhas; feche com as 3 ações numeradas, cada uma com o porquê e o valor.") +
  " Somente leitura: não altere nem envie nada.";

// ── O alerta de risco ──────────────────────────────────────────────────
/** O valor relevante da empresa: o 80º percentil dos negócios abertos, nunca abaixo de R$ 1.000. */
export function valorRelevante(valoresAbertos: readonly number[], minimo = 1000): number {
  const v = valoresAbertos.filter((x) => x > 0).sort((a, b) => a - b);
  if (!v.length) return minimo;
  return Math.max(minimo, v[Math.min(v.length - 1, Math.floor(v.length * 0.8))]!);
}
/** Quem entra (alerta) e quem sai (fica livre para alertar de novo numa próxima entrada). */
export function mudancasDeRisco(emRiscoAgora: readonly number[], ativosAntes: readonly number[]): { entraram: number[]; sairam: number[] } {
  const agora = new Set(emRiscoAgora), antes = new Set(ativosAntes);
  return { entraram: [...agora].filter((id) => !antes.has(id)), sairam: [...antes].filter((id) => !agora.has(id)) };
}
export function textoDoAlerta(r: { nome: string; valor: number; dias: number; dono: string; etapa: string }): { titulo: string; mensagem: string } {
  return {
    titulo: `Negócio em risco: ${r.nome} (${brl(r.valor)})`,
    mensagem: `${r.nome}, ${brl(r.valor)}, parado há ${r.dias} dias em ${r.etapa}. Dono: ${r.dono}. Ação sugerida: ${r.dono === "sem dono" ? "dar um dono e retomar o contato hoje" : "retomar o contato hoje (ligação ou mensagem) e registrar o próximo passo"}.`,
  };
}
