// As regras puras da trava de envio da demonstração (lib/envio-demo.ts). Sem
// banco: dá para testar sozinho. As marcas são as mesmas de lib/demo.ts
// (MARCA_DEMO e DOMINIO_DEMO).
const MARCA_DEMO = "(DEMO)";
const DOMINIO_DEMO = "@demo.joe";
const ehDeDemo = (email: string) => email.trim().toLowerCase().endsWith(DOMINIO_DEMO);

/** A empresa é de demonstração? (o nome com "(DEMO)" ou a demonstração sem cadastro). */
export function ehEmpresaDemo(c: { nome?: string | null; demonstracaoAte?: Date | string | null } | null | undefined): boolean {
  return !!c && (String(c.nome ?? "").includes(MARCA_DEMO) || !!c.demonstracaoAte);
}

/** Tira os endereços @demo.joe de uma lista (to, cc ou bcc, em string "a, b" ou array; aceita "Nome <email>"). */
export function semDestinosDeDemo(v: string | string[] | undefined | null): { ficam: string[]; tirados: number } {
  if (!v) return { ficam: [], tirados: 0 };
  const lista = (Array.isArray(v) ? v : String(v).split(",")).map((s) => s.trim()).filter(Boolean);
  const ficam = lista.filter((e) => !ehDeDemo(e.replace(/^.*<([^>]+)>\s*$/, "$1")));
  return { ficam, tirados: lista.length - ficam.length };
}
