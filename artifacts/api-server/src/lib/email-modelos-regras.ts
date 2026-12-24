// Modelos de e-mail e "Enviar mais tarde" (melhorias-62): as regras puras. Os campos que o modelo preenche com o que
// o CRM sabe de quem vai receber, a validação do modelo e a da data do envio agendado. Sem banco, sem rede.

export const CAMPOS = ["nome", "empresa", "proposta", "valor", "vendedor", "minha_empresa"] as const;
export type Campo = (typeof CAMPOS)[number];
export const NOME_MAX = 80;
export const ASSUNTO_MAX = 300;
export const CORPO_MAX = 20_000;
export const AGENDAR_MIN_MS = 60_000;                 // pelo menos 1 minuto à frente
export const AGENDAR_MAX_MS = 365 * 24 * 3600_000;    // no máximo 1 ano
export const TENTATIVAS_MAX = 3;

const limpo = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\r/g, "").slice(0, max) : "");

/** O modelo que veio da tela: nome (1 a 80), assunto e corpo — pelo menos um dos dois. */
export function lerModelo(b: Record<string, unknown>): { nome: string; assunto: string; corpo: string } | { erro: string } {
  const nome = limpo(b.nome, 500).replace(/\s+/g, " ").trim();
  const assunto = limpo(b.assunto, ASSUNTO_MAX).replace(/\s+/g, " ").trim();
  const corpo = limpo(b.corpo, CORPO_MAX).trimEnd();
  if (!nome) return { erro: "Dê um nome ao modelo." };
  if (nome.length > NOME_MAX) return { erro: `O nome do modelo vai até ${NOME_MAX} letras.` };
  if (!assunto && !corpo.trim()) return { erro: "O modelo está vazio: escreva o assunto ou o texto." };
  return { nome, assunto, corpo };
}

/**
 * Troca {nome}, {empresa}, {proposta}, {valor}, {vendedor} e {minha_empresa} (sem diferença de maiúscula, com ou sem
 * espaço dentro das chaves). Campo sem dado continua escrito, para a pessoa ver e completar; o que não é campo fica igual.
 */
export function preencherModelo(texto: string, valores: Partial<Record<Campo, string | null | undefined>>): { texto: string; faltando: Campo[] } {
  const faltando = new Set<Campo>();
  const saida = String(texto ?? "").replace(/\{\s*([a-zA-Z_]+)\s*\}/g, (todo, nome: string) => {
    const c = nome.toLowerCase() as Campo;
    if (!(CAMPOS as readonly string[]).includes(c)) return todo;
    const v = String(valores[c] ?? "").trim();
    if (!v) { faltando.add(c); return `{${c}}`; }
    return v;
  });
  return { texto: saida, faltando: CAMPOS.filter((c) => faltando.has(c)) };
}

/** Os valores dos campos: o primeiro nome do contato, a empresa, a última proposta, o valor do negócio, quem envia. */
export function valoresDosCampos(o: {
  contato?: string | null; empresa?: string | null; proposta?: string | null; valor?: number | string | null; vendedor?: string | null; minhaEmpresa?: string | null;
}): Record<Campo, string> {
  const primeiro = (s?: string | null) => String(s ?? "").trim().split(/\s+/)[0] ?? "";
  const n = Number(o.valor);
  return {
    nome: primeiro(o.contato),
    empresa: String(o.empresa ?? "").trim(),
    proposta: String(o.proposta ?? "").trim(),
    valor: Number.isFinite(n) && n > 0 ? "R$ " + n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "",
    vendedor: primeiro(o.vendedor),
    minha_empresa: String(o.minhaEmpresa ?? "").trim(),
  };
}

/** A hora do envio agendado: uma data válida, de 1 minuto a 1 ano à frente. */
export function lerAgendamento(v: unknown, agora = new Date()): { enviarEm: Date } | { erro: string } {
  const d = typeof v === "string" || typeof v === "number" ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime())) return { erro: "Escolha o dia e a hora do envio." };
  const falta = d.getTime() - agora.getTime();
  if (falta < AGENDAR_MIN_MS) return { erro: "Escolha um horário daqui a pelo menos 1 minuto." };
  if (falta > AGENDAR_MAX_MS) return { erro: "O envio pode ser agendado para até 1 ano à frente." };
  return { enviarEm: d };
}

/** Depois de uma falha: tenta de novo em 5 minutos, até TENTATIVAS_MAX; depois desiste e avisa. */
export function depoisDaFalha(tentativas: number, agora = new Date()): { status: "agendado"; enviarEm: Date } | { status: "falhou" } {
  return tentativas < TENTATIVAS_MAX ? { status: "agendado", enviarEm: new Date(agora.getTime() + 5 * 60_000) } : { status: "falhou" };
}
