// ─────────────────────────────────────────────────────────────────────────────
// O follow-up automático de propostas (melhorias-34) — as regras, puras:
// a cadência, quando preparar a próxima etapa, quando parar, o horário e a
// mensagem de reserva (quando a IA não responde).
// ─────────────────────────────────────────────────────────────────────────────
export type Canal = "whatsapp" | "email";
export type EtapaFeita = { etapa: number; status: string; decididoEm: Date | null; criadoEm: Date };
export const CADENCIA_PADRAO: readonly number[] = [2, 5];
const DIA = 86_400_000;
const BRT = 3 * 3_600_000;

/** "2, 5" → [2, 5]: de 1 a 3 etapas, dias inteiros de 1 a 60, crescentes. Torto → o padrão. */
export function cadenciaDoTexto(t: unknown): number[] {
  const nums = String(t ?? "").split(/[,;\s]+/).filter(Boolean).map(Number);
  const ok = nums.length >= 1 && nums.length <= 3
    && nums.every((n, i) => Number.isInteger(n) && n >= 1 && n <= 60 && (i === 0 || n > nums[i - 1]));
  return ok ? nums : [...CADENCIA_PADRAO];
}

/** A validade ("AAAA-MM-DD") já passou no calendário de Brasília? Sem data legível: não venceu. */
export function propostaVencida(validade: string | null | undefined, agora: Date): boolean {
  const m = String(validade ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return false;
  const hoje = new Date(agora.getTime() - BRT).toISOString().slice(0, 10);
  return `${m[1]}-${m[2]}-${m[3]}` < hoje;
}

/** De segunda a sexta, das 8h às 18h de Brasília: ninguém recebe aviso de madrugada. */
export function horarioComercial(agora: Date): boolean {
  const br = new Date(agora.getTime() - BRT);
  const dia = br.getUTCDay(), hora = br.getUTCHours();
  return dia >= 1 && dia <= 5 && hora >= 8 && hora < 18;
}

export type Situacao =
  | { tipo: "parar"; motivo: "aceita" | "fechada" | "vencida" }
  | { tipo: "esperar"; motivo: "nao_aberta" | "aguardando_aprovacao" | "cedo" | "fim_da_cadencia"; quando?: Date }
  | { tipo: "preparar"; etapa: number };

/**
 * O que fazer com esta proposta agora. A etapa N vence N dias (da cadência)
 * depois da primeira abertura — e nunca antes do intervalo da cadência contado
 * a partir da decisão da etapa anterior (aprovada tarde, a próxima não cola nela).
 */
export function situacaoDoFollowup(
  p: { status: string; abertaEm: Date | null; validade: string | null },
  aceita: boolean, feitos: EtapaFeita[], dias: number[], agora: Date,
): Situacao {
  if (aceita || p.status === "aprovado") return { tipo: "parar", motivo: "aceita" };
  if (p.status !== "enviado") return { tipo: "parar", motivo: "fechada" };
  if (propostaVencida(p.validade, agora)) return { tipo: "parar", motivo: "vencida" };
  if (!p.abertaEm) return { tipo: "esperar", motivo: "nao_aberta" };
  if (feitos.some((f) => f.status === "aguardando")) return { tipo: "esperar", motivo: "aguardando_aprovacao" };
  const ultimo = feitos.reduce<EtapaFeita | null>((m, f) => (f.etapa > (m?.etapa ?? 0) ? f : m), null);
  const etapa = (ultimo?.etapa ?? 0) + 1;
  if (etapa > dias.length) return { tipo: "esperar", motivo: "fim_da_cadencia" };
  let quando = new Date(p.abertaEm.getTime() + dias[etapa - 1] * DIA);
  if (ultimo && etapa >= 2) {
    const desde = ultimo.decididoEm ?? ultimo.criadoEm;
    const minimo = new Date(desde.getTime() + (dias[etapa - 1] - dias[etapa - 2]) * DIA);
    if (minimo > quando) quando = minimo;
  }
  if (agora < quando) return { tipo: "esperar", motivo: "cedo", quando };
  return { tipo: "preparar", etapa };
}

/**
 * O canal: WhatsApp sempre que o negócio tem telefone (é por lá que a maioria
 * conversa) — com o WhatsApp do JOE conectado, ele envia; sem, a pessoa manda
 * pelo próprio WhatsApp com o texto pronto. E-mail quando não há telefone.
 */
export function canalDoFollowup(
  preferido: string, d: { telefone: string | null; email: string | null; emailConfigurado: boolean },
): { canal: Canal; para: string } | null {
  const fone = String(d.telefone ?? "").replace(/\D/g, "");
  const email = String(d.email ?? "").trim();
  const zap = fone.length >= 10 ? { canal: "whatsapp" as const, para: fone } : null;
  const mail = d.emailConfigurado && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? { canal: "email" as const, para: email } : null;
  if (preferido === "whatsapp") return zap;
  if (preferido === "email") return mail;
  return zap ?? mail;
}

const primeiroNome = (n: string | null | undefined) => String(n ?? "").trim().split(/\s+/)[0] || "";
const dataBr = (v: string) => { const m = v.match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : v; };

/** A mensagem de reserva (sem IA): curta, humana, com o link. */
export function mensagemPadrao(d: {
  etapa: number; total: number; canal: Canal; contato: string | null; titulo: string; link: string; vendedor: string | null; validade: string | null;
}): { assunto: string | null; texto: string } {
  const nome = primeiroNome(d.contato);
  const oi = nome ? `Oi, ${nome}! ` : "Olá! ";
  const validade = d.validade && /^\d{4}-\d{2}-\d{2}/.test(d.validade) ? ` (válida até ${dataBr(d.validade)})` : "";
  const ultima = d.etapa >= 3 || (d.etapa === d.total && d.total > 1);
  const corpo = d.etapa === 1
    ? `${oi}Tudo bem? Vi que você abriu a proposta "${d.titulo}". Ficou alguma dúvida que eu possa esclarecer? Para revisar e aceitar: ${d.link}`
    : ultima
      ? `${oi}Passando uma última vez sobre a proposta "${d.titulo}"${validade}. Se ainda fizer sentido, é só me responder por aqui que eu ajusto o que precisar: ${d.link}`
      : `${oi}Retomando a proposta "${d.titulo}"${validade}: quer que eu ajuste algo para seguirmos? O link: ${d.link}`;
  return { assunto: d.canal === "email" ? `Sobre a proposta: ${d.titulo}` : null, texto: corpo + (d.vendedor ? `\n\n${d.vendedor}` : "") };
}

/** O texto da IA vale se não estiver vazio; o link vai sempre (se ela esqueceu, entra no fim). */
export function textoFinal(daIa: string | null | undefined, link: string, reserva: string): string {
  const t = String(daIa ?? "").replace(/\r/g, "").trim().slice(0, 1200);
  if (t.length < 20) return reserva;
  return t.includes(link) ? t : `${t}\n\n${link}`;
}
