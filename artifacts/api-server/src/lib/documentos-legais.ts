import { cnpjValido, formatarCnpj } from "./provisionamento-regras.ts";
import { emailValido } from "./planilha.ts";

// ─────────────────────────────────────────────────────────────────────────────
// Os documentos legais da plataforma: os Termos de Uso, a Política de
// Privacidade e o aceite (venda de licenças, item 4 — confiança). Puro.
//
// QUEM É QUEM fica num lugar só: a razão social, o CNPJ, o e-mail do
// encarregado de dados e o foro são gravados pelo Master Admin no Command
// Center (Plataforma › Documentos legais) e as duas páginas públicas os leem
// da API. Trocar o CNPJ não pede deploy, e nenhuma página fica com
// "[RAZÃO SOCIAL]" à vista do cliente.
//
// A VERSÃO é a data em que o texto dos documentos mudou. Quem contrata (o
// diretor da empresa) aceita no cadastro; numa versão nova, o JOE pede o aceite
// de novo na próxima entrada. O aceite fica em users (versão e quando) e na
// auditoria da empresa.
// ─────────────────────────────────────────────────────────────────────────────

export const DOCUMENTOS = { versao: "2026-10-23", vigencia: "23 de outubro de 2026" } as const;

export const UFS = [
  "AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG", "PA", "PB", "PR",
  "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO",
] as const;

export type DadosLegais = {
  razaoSocial: string | null;
  cnpj: string | null;
  email: string | null;
  cidade: string | null;
  uf: string | null;
  endereco: string | null;
};

const texto = (v: unknown, max: number): string | null => {
  const t = String(v ?? "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};

/** O que está gravado, lido com desconfiança (só os campos e os formatos certos). */
export function lerDadosLegais(v: unknown): DadosLegais {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const cnpj = String(o.cnpj ?? "").replace(/\D/g, "");
  const uf = String(o.uf ?? "").toUpperCase();
  return {
    razaoSocial: texto(o.razaoSocial, 160),
    cnpj: cnpjValido(cnpj) ? cnpj : null,
    email: emailValido(o.email),
    cidade: texto(o.cidade, 80),
    uf: (UFS as readonly string[]).includes(uf) ? uf : null,
    endereco: texto(o.endereco, 200),
  };
}

/** O que o Master Admin digitou. Campo vazio apaga; preenchido errado, recusa com o motivo. */
export function validarDadosLegais(b: unknown): { ok: true; dados: DadosLegais } | { ok: false; erro: string } {
  const o = (b && typeof b === "object" ? b : {}) as Record<string, unknown>;
  const razaoSocial = texto(o.razao_social, 200);
  if (razaoSocial && razaoSocial.length > 160) return { ok: false, erro: "A razão social passa de 160 letras." };
  if (razaoSocial && razaoSocial.length < 3) return { ok: false, erro: "A razão social está curta demais." };
  const cnpjBruto = String(o.cnpj ?? "").trim();
  const cnpj = cnpjBruto.replace(/\D/g, "");
  if (cnpjBruto && !cnpjValido(cnpj)) return { ok: false, erro: "Este CNPJ não confere (os dígitos verificadores não batem)." };
  const emailBruto = String(o.email ?? "").trim();
  const email = emailBruto ? emailValido(emailBruto) : null;
  if (emailBruto && !email) return { ok: false, erro: "O e-mail do encarregado de dados não parece um e-mail." };
  const uf = String(o.uf ?? "").trim().toUpperCase();
  if (uf && !(UFS as readonly string[]).includes(uf)) return { ok: false, erro: "O estado (UF) não existe." };
  const cidade = texto(o.cidade, 120);
  if (cidade && cidade.length > 80) return { ok: false, erro: "O nome da cidade passa de 80 letras." };
  const endereco = texto(o.endereco, 300);
  if (endereco && endereco.length > 200) return { ok: false, erro: "O endereço passa de 200 letras." };
  if (cidade && !uf) return { ok: false, erro: "Informe também o estado (UF) do foro." };
  return { ok: true, dados: { razaoSocial, cnpj: cnpj || null, email, cidade, uf: uf || null, endereco } };
}

/** O que as páginas públicas recebem (o CNPJ já formatado). */
export function dadosParaOPublico(d: DadosLegais) {
  return {
    razao_social: d.razaoSocial,
    cnpj: d.cnpj ? formatarCnpj(d.cnpj) : null,
    email: d.email,
    foro: d.cidade && d.uf ? `${d.cidade}/${d.uf}` : null,
    endereco: d.endereco,
    versao: DOCUMENTOS.versao,
    vigencia: DOCUMENTOS.vigencia,
    completo: !!(d.razaoSocial && d.cnpj && d.email && d.cidade && d.uf),
  };
}

/**
 * Quem precisa aceitar (de novo) antes de usar: o diretor — quem contrata em
 * nome da empresa —, enquanto a versão aceita não for a atual. O Master Admin
 * é o dono dos documentos; a demonstração não é contrato.
 */
export function precisaAceitar(o: { papel: string; versaoAceita: string | null | undefined; demonstracao: boolean }): boolean {
  return o.papel === "diretor" && !o.demonstracao && o.versaoAceita !== DOCUMENTOS.versao;
}
