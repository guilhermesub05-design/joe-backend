// O lembrete de resposta (melhorias-64): o e-mail enviado pelo JOE para um contato com negócio fica de olho; se o
// cliente não responder em X dias, o vendedor do negócio recebe o aviso e uma tarefa na Agenda, e o JOE escreve o
// follow-up. As regras puras: os dias, o vencimento, "respondeu?", a hora da tarefa e o texto do aviso.
export const DIAS_PERMITIDOS = [2, 3, 5, 7] as const;
const DIA_MS = 24 * 3600_000;

/** Os dias que vieram da tela: 1 a 14 (0 = sem lembrete). */
export function lerDiasDoLembrete(v: unknown): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 14 ? n : 0;
}
export const venceEm = (enviadoEm: Date, dias: number): Date => new Date(enviadoEm.getTime() + dias * DIA_MS);

/** O cliente respondeu? Alguma mensagem dele (de qualquer pasta) depois do envio. */
export function respondeu(mensagens: { de_email?: string | null; date?: string | null }[], endereco: string, desde: Date): boolean {
  const e = endereco.trim().toLowerCase();
  return mensagens.some((m) => String(m.de_email ?? "").toLowerCase() === e && !!m.date && new Date(m.date).getTime() > desde.getTime());
}

/** A tarefa na Agenda: o próximo dia útil às 9h de Brasília (hoje, se ainda não deu 9h). */
export function horaDaTarefa(agora = new Date()): Date {
  const BRT = -3 * 3600_000;  // o Brasil não tem horário de verão desde 2019
  const local = new Date(agora.getTime() + BRT);
  const d = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 9, 0, 0) - BRT);
  if (d.getTime() <= agora.getTime()) d.setTime(d.getTime() + DIA_MS);
  while ([0, 6].includes(new Date(d.getTime() + BRT).getUTCDay())) d.setTime(d.getTime() + DIA_MS);
  return d;
}

const dataBr = (d: Date) => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" }).format(d);
/** O aviso (sino e celular) e a tarefa da Agenda. */
export function textoDoLembrete(o: { nome: string; empresa: string; assunto: string; enviadoEm: Date; dias: number; semLeitura: boolean }) {
  const quem = [o.nome, o.empresa && o.empresa !== o.nome ? `(${o.empresa})` : ""].filter(Boolean).join(" ") || "O cliente";
  const assunto = o.assunto || "(sem assunto)";
  const conferir = o.semLeitura ? " O JOE não lê a caixa desta conta: confira se a resposta chegou." : "";
  return {
    titulo: `${o.empresa || o.nome || "Cliente"} não respondeu o e-mail`,
    mensagem: `${quem} não respondeu "${assunto}", enviado em ${dataBr(o.enviadoEm)} (${o.dias} dia${o.dias > 1 ? "s" : ""}). Em E-mail › Sem resposta, o JOE escreve o follow-up.${conferir}`,
    tarefa: `Follow-up: ${o.empresa || o.nome || "cliente"} (sem resposta ao e-mail)`,
    descricao: `${quem} não respondeu "${assunto}", enviado em ${dataBr(o.enviadoEm)}. Abra E-mail › Sem resposta: o JOE escreve o follow-up para você revisar e enviar.${conferir}`,
  };
}
