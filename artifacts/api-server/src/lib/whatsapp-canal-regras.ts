// Issue #6 (B4): por onde cada envio de WhatsApp pode sair. Regras puras.
//
// - A API oficial da Meta é o caminho principal e o ÚNICO para o agente de IA
//   e as campanhas, em qualquer plano.
// - O QR (conexão não oficial) fica como reserva para conversa manual só nos
//   planos de entrada (Starter e Essential) e no Custom.
// - Lembrete automático de um em um pode sair pelo QR, só para quem já
//   conversou com a empresa, e com limite de ritmo por número.

export type TipoDeEnvio = "manual" | "lembrete" | "agente" | "campanha";

/** O QR é permitido neste plano? (chaves internas: free/standard = Starter, pro = Essential; Custom à parte). */
export function qrPermitido(plano: string | null | undefined, personalizado = false): boolean {
  if (personalizado) return true;
  return plano === "free" || plano === "standard" || plano === "pro" || !plano;
}

/** O ritmo dos lembretes pelo QR, por número (empresa): no máximo 4 por minuto e 60 por hora. */
export const RITMO_DO_LEMBRETE = { porMinuto: 4, porHora: 60 } as const;
export function ritmoPermite(envios: readonly number[], agora: number): boolean {
  const minuto = envios.filter((t) => agora - t < 60_000).length;
  const hora = envios.filter((t) => agora - t < 3_600_000).length;
  return minuto < RITMO_DO_LEMBRETE.porMinuto && hora < RITMO_DO_LEMBRETE.porHora;
}

export type Decisao = { ok: true } | { ok: false; codigo: "precisa_oficial" | "qr_fora_do_plano" | "sem_conversa" | "ritmo"; mensagem: string };

export const MENSAGENS = {
  precisa_oficial: (tipo: TipoDeEnvio) => `${tipo === "campanha" ? "Campanhas" : "O agente de IA"} no WhatsApp só funcionam pela API oficial da Meta. Conecte a API oficial em WhatsApp › API oficial.`,
  qr_fora_do_plano: "A conexão por QR não está disponível neste plano. Conecte a API oficial da Meta em WhatsApp › API oficial.",
  sem_conversa: "Pelo QR, o lembrete automático só vai para quem já conversou com a empresa no WhatsApp.",
  ritmo: "Muitos lembretes seguidos pelo QR: o envio foi segurado para proteger o número. Ele sai na próxima rodada.",
} as const;

/** A decisão para um envio, dado o tipo e a situação da empresa. */
export function decidirEnvio(o: { tipo: TipoDeEnvio; oficial: boolean; qrNoPlano: boolean; jaConversou?: boolean; ritmoOk?: boolean }): Decisao {
  if (o.oficial) return { ok: true };
  if (o.tipo === "agente" || o.tipo === "campanha") return { ok: false, codigo: "precisa_oficial", mensagem: MENSAGENS.precisa_oficial(o.tipo) };
  if (!o.qrNoPlano) return { ok: false, codigo: "qr_fora_do_plano", mensagem: MENSAGENS.qr_fora_do_plano };
  if (o.tipo === "lembrete") {
    if (!o.jaConversou) return { ok: false, codigo: "sem_conversa", mensagem: MENSAGENS.sem_conversa };
    if (o.ritmoOk === false) return { ok: false, codigo: "ritmo", mensagem: MENSAGENS.ritmo };
  }
  return { ok: true };
}

/** O aviso de risco do QR, mostrado (e aceito) antes de gerar o código. */
export const AVISO_RISCO_QR = "Conexão não oficial. O WhatsApp pode bloquear o número, e a conexão pode cair sem aviso. Use para conversas manuais. Agente de IA e campanhas só funcionam pela API oficial da Meta.";

/**
 * Revisão do #32: a chave do telefone para "já conversou": o número canônico
 * inteiro, com país e DDD (o 55 entra quando vem só com DDD; o 9 do celular
 * também). Menos de 12 dígitos não identifica ninguém.
 */
export function chaveDoTelefone(v: string): string | null {
  const d = String(v ?? "").replace(/@.*$/, "").replace(/\D/g, "");
  const comPais = d.length === 10 || d.length === 11 ? `55${d}` : d;
  const canon = comPais.length === 12 && comPais.startsWith("55") && /[6-9]/.test(comPais[4] ?? "") ? `${comPais.slice(0, 4)}9${comPais.slice(4)}` : comPais;
  return canon.length >= 12 ? canon : null;
}

/** O contato (pelo telefone canônico) mandou alguma mensagem nas conversas desta sessão? Só conversas por telefone (@s.whatsapp.net). */
export function conversouPeloTelefone(to: string, conversas: ReadonlyMap<string, readonly { fromMe: boolean }[]>): boolean {
  const alvo = chaveDoTelefone(to);
  if (!alvo) return false;
  for (const [jid, lista] of conversas) {
    if (!jid.endsWith("@s.whatsapp.net")) continue;
    if (chaveDoTelefone(jid) === alvo && lista.some((m) => !m.fromMe)) return true;
  }
  return false;
}
