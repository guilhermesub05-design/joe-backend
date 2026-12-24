// ─────────────────────────────────────────────────────────────────────────────
// O aceite da proposta pelo cliente (melhorias-31) — as regras, sem banco.
//
// O cliente abre o link da proposta (/proposta/<token>), confere e aceita com o
// nome, o e-mail e o CPF. O JOE guarda a prova: quem, quando, de onde (IP e
// navegador) e O QUÊ — o "código do documento", o SHA-256 do texto, do valor, da
// validade, das partes e de cada arquivo anexo. Qualquer mudança daria outro
// código; por isso, depois do aceite, o que foi aceito não muda mais.
//
// É um aceite eletrônico simples (Lei 14.063/2020, art. 4º, I; MP 2.200-2/2001,
// art. 10, § 2º): vale entre as partes que aceitam essa forma, com a prova acima.
// ─────────────────────────────────────────────────────────────────────────────
import { createHash } from "node:crypto";

export const digitos = (v: unknown): string => String(v ?? "").replace(/\D/g, "");

/** O CPF (com ou sem pontos) se os dígitos verificadores batem; senão null. Devolve só os 11 dígitos. */
export function cpfValido(v: unknown): string | null {
  const d = digitos(v);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return null;
  const dv = (n: number) => {
    let soma = 0;
    for (let i = 0; i < n; i++) soma += Number(d[i]) * (n + 1 - i);
    const r = (soma * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return dv(9) === Number(d[9]) && dv(10) === Number(d[10]) ? d : null;
}
export function formatarCpf(v: unknown): string {
  const d = digitos(v);
  return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : d;
}
/** O CPF que aparece nas telas, nos e-mails e no comprovante: só o miolo. */
export function mascararCpf(v: unknown): string {
  const d = digitos(v);
  return d.length === 11 ? `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**` : "***";
}

export function emailValido(v: unknown): string | null {
  const s = String(v ?? "").trim().toLowerCase();
  return s.length >= 6 && s.length <= 160 && /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i.test(s) ? s : null;
}

/** Nome e sobrenome, sem endereço nem marcação. */
export function nomeValido(v: unknown): string | null {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  if (s.length < 5 || s.length > 120) return null;
  if (/[<>{}[\]\\/@|]|https?:|www\./i.test(s)) return null;
  const palavras = s.split(" ").filter((p) => /\p{L}{2,}/u.test(p));
  return palavras.length >= 2 ? s : null;
}

// ── O documento aceito e o código dele ──────────────────────────────────────
export type AnexoAceito = { nome: string; tamanho: number; sha256: string | null };
export type DocumentoAceito = {
  versao: 1;
  tipo: "proposta" | "contrato";
  titulo: string;
  de: string | null;
  para: string;
  valor: string; // "8000.00"
  validade: string | null;
  conteudo: string;
  anexos: AnexoAceito[];
};
const texto = (v: unknown) => String(v ?? "").replace(/\r\n?/g, "\n");
export function valorNormal(v: unknown): string {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "0"));
  return (Number.isFinite(n) ? n : 0).toFixed(2);
}
/** A validade como a tela grava (AAAA-MM-DD); vazia vira null. */
export function validadeNormal(v: unknown): string | null {
  const s = String(v ?? "").trim();
  return s ? s.slice(0, 40) : null;
}
export function documentoDaProposta(
  p: { tipo?: string | null; titulo?: string | null; empresa?: string | null; valor?: unknown; validade?: unknown; conteudo?: string | null },
  de: string | null,
  anexos: AnexoAceito[],
): DocumentoAceito {
  // A ordem das chaves é a do objeto: o JSON (e o código) sai sempre igual.
  return {
    versao: 1,
    tipo: p.tipo === "contrato" ? "contrato" : "proposta",
    titulo: texto(p.titulo),
    de: de ? texto(de) : null,
    para: texto(p.empresa),
    valor: valorNormal(p.valor),
    validade: validadeNormal(p.validade),
    conteudo: texto(p.conteudo),
    anexos: anexos.map((a) => ({ nome: texto(a.nome), tamanho: Math.max(0, Math.round(Number(a.tamanho) || 0)), sha256: a.sha256 ?? null })),
  };
}
export function codigoDoDocumento(doc: DocumentoAceito): string {
  return createHash("sha256").update(JSON.stringify(doc), "utf8").digest("hex");
}
/** O código para ler e comparar de olho: os 20 primeiros dígitos, de 4 em 4. */
export function codigoCurto(hex: string): string {
  return (String(hex).slice(0, 20).toUpperCase().match(/.{1,4}/g) ?? []).join("-");
}
export const codigoHexValido = (v: unknown): string | null => {
  const s = String(v ?? "").trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(s) ? s : null;
};

// ── Pode aceitar? ────────────────────────────────────────────────────────────
/** Hoje em São Paulo (AAAA-MM-DD): a proposta vale até o fim do dia da validade. */
export function hojeEmSaoPaulo(agora: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(agora);
}
export function dataBr(iso: string | null | undefined): string {
  const m = String(iso ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso ?? "");
}
export type Situacao = { pode: true } | { pode: false; motivo: "aceita" | "recusada" | "vencida"; texto: string };
export function situacaoDoAceite(o: { tipo?: string | null; status?: string | null; validade?: string | null; aceita: boolean; hoje: string }): Situacao {
  const doc = o.tipo === "contrato" ? "Este contrato" : "Esta proposta";
  if (o.aceita) return { pode: false, motivo: "aceita", texto: `${doc} já foi ${o.tipo === "contrato" ? "aceito" : "aceita"}.` };
  if (o.status === "rejeitado") return { pode: false, motivo: "recusada", texto: `${doc} foi ${o.tipo === "contrato" ? "cancelado" : "recusada"}. Fale com quem mandou para receber uma nova.` };
  const v = String(o.validade ?? "").match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  if (v && o.hoje > v) return { pode: false, motivo: "vencida", texto: `${doc} venceu em ${dataBr(v)}. Fale com quem mandou para receber uma nova.` };
  return { pode: true };
}

// ── O que aparece no comprovante ─────────────────────────────────────────────
export function dataHoraDeBrasilia(d: Date): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} às ${p.hour}:${p.minute}:${p.second} (horário de Brasília)`;
}
export function reais(v: unknown): string {
  const n = parseFloat(valorNormal(v));
  const [int, dec] = Math.abs(n).toFixed(2).split(".");
  return `${n < 0 ? "-" : ""}R$ ${int!.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${dec}`;
}
export function tamanhoDoArquivo(n: number): string {
  return n >= 1048576 ? `${(n / 1048576).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}
export function nomeDoComprovante(o: { tipo?: string | null; id: number }): string {
  return `comprovante-aceite-${o.tipo === "contrato" ? "contrato" : "proposta"}-${o.id}.pdf`;
}
