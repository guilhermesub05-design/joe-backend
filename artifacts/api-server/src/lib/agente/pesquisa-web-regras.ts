// A pesquisa na internet do JOE: as regras puras — chave do cache, bloqueio de endereço interno (anti-SSRF) e o
// texto limpo de uma página.
import { isIP } from "node:net";

/** A consulta normalizada (o cache de 20 min usa ela). */
export const chaveDaBusca = (consulta: string, dias: number | null) =>
  consulta.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 300) + `|${dias ?? ""}`;

/** Endereço IP que não pode ser lido de fora: loopback, rede interna, link-local (metadados da nuvem), CGNAT etc. */
export function ipProibido(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    if (x.startsWith("::ffff:")) return ipProibido(x.slice(7));
    return x === "::" || x === "::1" || x.startsWith("fc") || x.startsWith("fd") || x.startsWith("fe8") || x.startsWith("fe9") || x.startsWith("fea") || x.startsWith("feb") || x.startsWith("ff");
  }
  return true;
}

/** A URL pode ser lida? Só http/https, sem usuário:senha, sem porta estranha e sem nome interno. */
export function urlPermitida(bruta: string): { ok: true; url: URL } | { ok: false; motivo: string } {
  let u: URL;
  try { u = new URL(bruta); } catch { return { ok: false, motivo: "Endereço inválido." }; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, motivo: "Só leio páginas http ou https." };
  if (u.username || u.password) return { ok: false, motivo: "Endereço com usuário e senha não é lido." };
  if (u.port && !["80", "443", "8080", "8443"].includes(u.port)) return { ok: false, motivo: "Porta não permitida." };
  const h = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || !h.includes(".") && !isIP(h)) return { ok: false, motivo: "Endereço interno não é lido." };
  if (isIP(h) && ipProibido(h)) return { ok: false, motivo: "Endereço interno não é lido." };
  return { ok: true, url: u };
}

/** O texto de uma página HTML, sem script, estilo e marcação. */
export function textoDaPagina(html: string, max = 4000): { titulo: string; texto: string } {
  const titulo = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const texto = html
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
  return { titulo, texto: texto.slice(0, max) };
}

export const dominioDe = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
