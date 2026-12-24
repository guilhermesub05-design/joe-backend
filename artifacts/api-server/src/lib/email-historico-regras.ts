// E-mails no histórico (melhorias-59): cada e-mail enviado pela aba E-mail para um contato com negócio vira um
// registro "email" no Histórico do negócio, para o gestor ver a atividade sem abrir a caixa. As regras puras:
// de quais negócios (um por endereço: o aberto e mais recente; o do cliente vinculado também vale), o título e a
// linha do registro (para quem, os anexos e o começo do texto, sem a citação nem a mensagem encaminhada).
import { enderecoDe } from "./email-regras.ts";

export const TITULO_MAX = 160;
export const TRECHO_MAX = 240;
export const ENDERECOS_MAX = 20;

const norm = (s: string | null | undefined): string => String(s ?? "").trim().toLowerCase();
const corta = (s: string, max: number): string => (s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s);
const tempo = (v: Date | string | null | undefined): number => { const t = v ? new Date(v).getTime() : 0; return Number.isFinite(t) ? t : 0; };

/** Os endereços de Para, Cc e Cco, sem repetir, em minúsculas (até ENDERECOS_MAX). */
export function enderecosDoEnvio(listas: (string[] | null | undefined)[], max = ENDERECOS_MAX): string[] {
  const vistos: string[] = [];
  for (const l of listas) for (const s of l ?? []) {
    const e = enderecoDe(String(s ?? ""));
    if (e && !vistos.includes(e)) vistos.push(e);
  }
  return vistos.slice(0, max);
}

/** O que o vendedor escreveu: o texto até a citação do Responder ou a mensagem encaminhada, numa linha só. */
export function trechoDoTexto(texto: string | null | undefined, max = TRECHO_MAX): string {
  const t = String(texto ?? "").replace(/\r/g, "");
  const corte = t.search(/^(>|(Em|On) .{3,200} (escreveu|wrote):[ \t]*$|-{3,} ?(Mensagem encaminhada|Forwarded message) ?-{3,})/m);
  return corta((corte >= 0 ? t.slice(0, corte) : t).replace(/\s+/g, " ").trim(), max);
}

const lista = (e: string[]): string => (e.length > 3 ? `${e.slice(0, 3).join(", ")} e mais ${e.length - 3}` : e.join(", "));

/** O registro do envio: "E-mail enviado: <assunto>" e a linha com quem recebeu, os anexos e o começo do texto. */
export function registroDoEnvio(e: { assunto: string; para: string[]; cc: string[]; cco: string[]; texto: string; anexos: number }): { titulo: string; descricao: string | null } {
  const titulo = corta(`E-mail enviado: ${String(e.assunto ?? "").replace(/\s+/g, " ").trim() || "(sem assunto)"}`, TITULO_MAX);
  const trecho = trechoDoTexto(e.texto);
  const partes = [
    e.para.length ? `Para: ${lista(e.para)}` : "",
    e.cc.length ? `Cc: ${lista(e.cc)}` : "",
    e.cco.length ? `Cco: ${lista(e.cco)}` : "",
    e.anexos > 0 ? `${e.anexos} ${e.anexos > 1 ? "anexos" : "anexo"}` : "",
    trecho ? `“${trecho}”` : "",
  ].filter(Boolean);
  return { titulo, descricao: partes.length ? partes.join(" · ") : null };
}

export type NegocioDoEnvio = { id: number; email: string | null; contactId: number | null; aberto: boolean; atualizado: Date | string | null };

/** Um negócio por endereço — o aberto e o mais recente; vale o e-mail do negócio e o do cliente vinculado —, sem repetir. */
export function negociosDoEnvio(enderecos: string[], negocios: NegocioDoEnvio[], contatos: { id: number; email: string | null }[]): number[] {
  return paresDoEnvio(enderecos, negocios, contatos).map((p) => p.id);
}
/** O mesmo, com o endereço que achou cada negócio (o lembrete de resposta confere a resposta dele). */
export function paresDoEnvio(enderecos: string[], negocios: NegocioDoEnvio[], contatos: { id: number; email: string | null }[]): { id: number; endereco: string }[] {
  const doContato = new Map(contatos.map((c) => [c.id, norm(c.email)]));
  const ordem = [...negocios].sort((a, b) => Number(b.aberto) - Number(a.aberto) || tempo(b.atualizado) - tempo(a.atualizado) || b.id - a.id);
  const pares: { id: number; endereco: string }[] = [];
  for (const e of enderecos) {
    const n = ordem.find((x) => norm(x.email) === e || (x.contactId != null && doContato.get(x.contactId) === e));
    if (n && !pares.some((p) => p.id === n.id)) pares.push({ id: n.id, endereco: e });
  }
  return pares;
}
