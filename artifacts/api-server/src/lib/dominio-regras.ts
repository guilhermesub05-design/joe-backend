// ─────────────────────────────────────────────────────────────────────────────
// melhorias-84: o subdomínio e o domínio próprio da empresa (White-Label, etapa 3) — regras puras, sem banco nem rede.
//
// O site do JOE na Hostinger aceita um domínio só. Na frente dele fica a Cloudflare, com um domínio neutro (sem "JOE",
// ex.: portaldaempresa.com.br) e um repassador (o Worker de cloudflare/repassador.js):
//   - <endereço>.<domínio neutro> é o subdomínio da empresa;
//   - o domínio próprio (crm.suaempresa.com.br) aponta, por CNAME, para clientes.<domínio neutro> (Cloudflare for SaaS);
//   - o repassador manda tudo ao joeapp.com.br contando o endereço original (X-JOE-Host), o IP de quem pediu (X-JOE-IP)
//     e o segredo combinado (X-JOE-Proxy). Sem o segredo certo, esses cabeçalhos não valem nada.
// A empresa prova que o domínio é dela com um TXT; o JOE confere o DNS e depois abre https://<domínio>/api/publico/
// dominio/prova: respondendo o código certo, o domínio está no ar.
// ─────────────────────────────────────────────────────────────────────────────
import { createHash, timingSafeEqual } from "node:crypto";
import { domainToASCII } from "node:url";
import { SUBDOMINIOS_RESERVADOS } from "./provisionamento-regras.ts";

export const DOMINIO_DO_JOE = "joeapp.com.br";
/** O limite do certificado de segurança (HTTPS): o nome inteiro com até 64 caracteres. */
export const MAXIMO_DO_DOMINIO = 64;

export type Situacao = "pendente" | "dns_ok" | "ativo";

/** Do que foi colado ("https://CRM.Empresa.com.br/login") para o domínio ("crm.empresa.com.br"). Acento vira punycode. */
export function normalizarDominio(v: unknown): string {
  let s = String(v ?? "").trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  s = s.split(/[/?#\s]/)[0] ?? "";
  s = s.replace(/^[^@]*@/, "").replace(/:\d*$/, "").replace(/\.+$/, "");
  if (!s) return "";
  return domainToASCII(s) || s; // inválido: devolve como veio, e a validação explica
}

const NAO_PUBLICOS = /(^|\.)(localhost|local|lan|internal|intranet|home|corp|test|example|invalid|onion|arpa)$/;
const dentroDe = (d: string, r: string): boolean => d === r || d.endsWith(`.${r}`);

/** null quando o domínio serve; senão, o motivo em português. `reservados`: o do JOE e o neutro (e o que vem antes deles). */
export function problemaDoDominio(d: string, reservados: readonly string[] = [DOMINIO_DO_JOE]): string | null {
  if (!d) return "Digite o domínio, por exemplo crm.suaempresa.com.br.";
  if (d.length > MAXIMO_DO_DOMINIO) return `O domínio pode ter no máximo ${MAXIMO_DO_DOMINIO} caracteres (é o limite do certificado de segurança).`;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(d) || d.includes(":") || d.startsWith("[")) return "Use um domínio (como crm.suaempresa.com.br), não um número de IP.";
  const partes = d.split(".");
  if (partes.length < 2) return "Falta o fim do domínio, como em crm.suaempresa.com.br.";
  if (!partes.every((p) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p))) {
    return "Use só letras, números, hífen e pontos, sem espaço e sem começar ou terminar com hífen.";
  }
  if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(partes[partes.length - 1]!)) return "O fim do domínio não existe (use algo como .com.br ou .com).";
  if (reservados.some((r) => r && dentroDe(d, r))) return "Esse endereço é do próprio portal. Use o domínio da sua empresa, como crm.suaempresa.com.br.";
  if (NAO_PUBLICOS.test(d)) return "Esse domínio não existe na internet. Use o domínio da sua empresa.";
  return null;
}

// ── A configuração (as variáveis do servidor) ───────────────────────────────────
export type ConfigDoDominio = { neutro: string | null; alvo: string | null };

/** MARCA_DOMINIO_BASE (o domínio neutro) e MARCA_DOMINIO_ALVO (o alvo do CNAME; padrão clientes.<neutro>). */
export function lerConfig(env: { MARCA_DOMINIO_BASE?: string; MARCA_DOMINIO_ALVO?: string }): ConfigDoDominio {
  const n = normalizarDominio(env.MARCA_DOMINIO_BASE);
  const neutro = n && !problemaDoDominio(n) ? n : null;
  if (!neutro) return { neutro: null, alvo: null };
  const a = normalizarDominio(env.MARCA_DOMINIO_ALVO);
  return { neutro, alvo: a && dentroDe(a, neutro) && a !== neutro ? a : `clientes.${neutro}` };
}

/** O TXT que prova que o domínio é da empresa. */
export const nomeDoTxt = (d: string): string => `_joe-verificacao.${d}`;
export const valorDoTxt = (token: string): string => `joe-verificacao=${token}`;

// Os "segundos níveis" comuns: em crm.empresa.com.br, o domínio comprado é empresa.com.br.
const SEGUNDO_NIVEL = new Set(["com", "net", "org", "gov", "edu", "co", "ac", "ind", "eng", "adv", "arq", "art", "inf", "med", "tur", "tv", "blog", "app", "dev", "ong", "eco", "emp", "tec", "seg", "log", "coop", "jus", "leg", "nom"]);

/** O domínio comprado (a zona onde a pessoa cria os registros). É uma aproximação: serve para mostrar o nome curto. */
export function zonaProvavel(d: string): string {
  const p = d.split(".");
  if (p.length <= 2) return d;
  const ult = p[p.length - 1]!, penult = p[p.length - 2]!;
  return p.slice(ult.length === 2 && SEGUNDO_NIVEL.has(penult) ? -3 : -2).join(".");
}

/** O nome como o painel do domínio costuma pedir: sem a zona no fim ("_joe-verificacao.crm"); a zona inteira é "@". */
export function nomeCurto(nome: string, zona: string): string {
  if (nome === zona) return "@";
  return nome.endsWith(`.${zona}`) ? nome.slice(0, -(zona.length + 1)) : nome;
}

/** Os dois registros que a empresa cria no DNS, do jeito que a tela mostra. */
export function registrosDoDominio(d: string, token: string, alvo: string): { tipo: "TXT" | "CNAME"; nome: string; curto: string; valor: string }[] {
  const zona = zonaProvavel(d);
  return [
    { tipo: "TXT", nome: nomeDoTxt(d), curto: nomeCurto(nomeDoTxt(d), zona), valor: valorDoTxt(token) },
    { tipo: "CNAME", nome: d, curto: nomeCurto(d, zona), valor: alvo },
  ];
}

/** IP de rede interna: o servidor não vai até lá (a prova HTTPS só sai para a internet). */
export function ipInterno(ip: string): boolean {
  const s = String(ip ?? "").trim().toLowerCase();
  if (s.includes(":")) return s === "::1" || s === "::" || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || s.startsWith("::ffff:");
  const n = s.split(".").map(Number);
  if (n.length !== 4 || n.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return true;
  const [a, b] = n as [number, number, number, number];
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

export type LeituraDoDns = { txt: string[][] | null; cname: string[] | null; a: string[] | null; aDoAlvo: string[] };
export type Avaliacao = { dono: boolean; aponta: boolean; motivo: string };

const semPonto = (s: string) => String(s ?? "").trim().toLowerCase().replace(/\.$/, "");

/** O que o DNS diz: o TXT com o código (é da empresa) e o domínio chegando ao alvo (o CNAME, ou os mesmos IPs). */
export function avaliarDns(l: LeituraDoDns, token: string, alvo: string): Avaliacao {
  const esperado = valorDoTxt(token).toLowerCase();
  const dono = (l.txt ?? []).some((pedacos) => pedacos.join("").trim().toLowerCase() === esperado);
  const cnames = (l.cname ?? []).map(semPonto);
  const aponta = cnames.includes(alvo) || (l.a ?? []).some((ip) => l.aDoAlvo.includes(ip));
  let motivo = "O DNS está certo.";
  if (!dono && !aponta) motivo = "Ainda não achamos os 2 registros. Depois de criar, o DNS pode levar algumas horas para aparecer.";
  else if (!dono) motivo = "Falta o registro TXT com o código. É ele que prova que o domínio é da sua empresa.";
  else if (!aponta) motivo = cnames.length ? `O CNAME aponta para ${cnames[0]}, mas precisa apontar para ${alvo}.` : `Falta o registro CNAME apontando para ${alvo}.`;
  return { dono, aponta, motivo };
}

/** A situação nova: no ar só com a prova HTTPS respondendo e o TXT certo (sem o TXT, o domínio não é da empresa). */
export function proximaSituacao(av: Avaliacao, provaOk: boolean): Situacao {
  if (av.dono && provaOk) return "ativo";
  if (av.dono && av.aponta) return "dns_ok";
  return "pendente";
}

export type Host =
  | { tipo: "joe" }
  | { tipo: "neutro" } // a raiz do domínio neutro, o alvo do CNAME, ou um nome que não é de empresa nenhuma nele
  | { tipo: "subdominio"; endereco: string }
  | { tipo: "dominio"; dominio: string }
  | { tipo: "outro" };

const limparHost = (cru: unknown): string => String(cru ?? "").trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");

/** De onde veio o pedido: o JOE, o domínio neutro (o subdomínio de uma empresa), um domínio de fora, ou outro (IP, localhost). */
export function classificarHost(cru: unknown, cfg: ConfigDoDominio): Host {
  const h = limparHost(cru);
  if (!h || h === "localhost" || h.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return { tipo: "outro" };
  if (dentroDe(h, DOMINIO_DO_JOE)) return { tipo: "joe" };
  if (cfg.neutro && dentroDe(h, cfg.neutro)) {
    if (h === cfg.neutro || h === `www.${cfg.neutro}` || h === cfg.alvo) return { tipo: "neutro" };
    const sub = h.slice(0, -(cfg.neutro.length + 1));
    if (/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/.test(sub) && !sub.includes("--") && !SUBDOMINIOS_RESERVADOS.has(sub)) return { tipo: "subdominio", endereco: sub };
    return { tipo: "neutro" };
  }
  return problemaDoDominio(h, cfg.neutro ? [DOMINIO_DO_JOE, cfg.neutro] : [DOMINIO_DO_JOE]) === null ? { tipo: "dominio", dominio: h } : { tipo: "outro" };
}

// ── O repassador (Cloudflare Worker) ────────────────────────────────────────────
const resumo = (s: string) => createHash("sha256").update(s).digest();

/** O pedido veio do repassador? Com o segredo certo, vale o endereço original (e o IP de quem pediu). */
export function lerRepassador(h: { proxy?: unknown; host?: unknown; ip?: unknown }, segredo: string | undefined | null): { host: string; ip: string | null } | null {
  const s = String(segredo ?? "").trim();
  if (s.length < 16) return null;
  const p = typeof h.proxy === "string" ? h.proxy.trim() : "";
  if (!p || !timingSafeEqual(resumo(p), resumo(s))) return null;
  const host = typeof h.host === "string" ? h.host.trim().toLowerCase() : "";
  if (!/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::\d{1,5})?$/.test(host)) return null;
  const ipCru = typeof h.ip === "string" ? h.ip.trim() : "";
  const ip = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f:]{2,45})$/i.test(ipCru) ? ipCru.toLowerCase() : null;
  return { host, ip };
}

/** O texto da situação, para a tela e o aviso. */
export function textoDaSituacao(s: Situacao, motivo: string | null): string {
  if (s === "ativo") return "No ar.";
  if (s === "dns_ok") return "O DNS está certo. Agora sai o certificado de segurança (HTTPS) do domínio. Costuma levar alguns minutos, e pode levar até 24 horas.";
  return motivo || "Esperando os registros no DNS.";
}
