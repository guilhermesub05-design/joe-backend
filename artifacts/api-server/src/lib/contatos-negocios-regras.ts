// Issue #37: quantos negócios são de cada contato — pelo vínculo (contact_id) ou, sem vínculo, pelo e-mail, pelo
// telefone (10 últimos dígitos) ou pela empresa. A importação e a migração trazem negócios sem o id do contato, e a
// tela dizia "0 com negócios" com dezenas no funil. Conta também os do Histórico (são negócios do cliente).
export type ContatoParaContar = { id: number; email?: string | null; telefone?: string | null; empresa?: string | null };
export type NegocioParaContar = { id: number; contactId?: number | null; email?: string | null; telefone?: string | null; empresa?: string | null };

const txt = (v: unknown) => String(v ?? "").trim().toLowerCase();
const fone = (v: unknown) => { const d = String(v ?? "").replace(/\D/g, "").slice(-10); return d.length >= 10 ? d : ""; };

export function negociosPorContato(contatos: readonly ContatoParaContar[], negocios: readonly NegocioParaContar[]): Map<number, number> {
  const porId = new Map<number, Set<number>>(), porEmail = new Map<string, Set<number>>(), porFone = new Map<string, Set<number>>(), porEmpresa = new Map<string, Set<number>>();
  const add = <K>(m: Map<K, Set<number>>, k: K | "", id: number) => { if (k === "" || k === null || k === undefined) return; if (!m.has(k as K)) m.set(k as K, new Set()); m.get(k as K)!.add(id); };
  for (const n of negocios) {
    if (n.contactId) { add(porId, n.contactId, n.id); continue; }
    add(porEmail, txt(n.email), n.id); add(porFone, fone(n.telefone), n.id); add(porEmpresa, txt(n.empresa), n.id);
  }
  const r = new Map<number, number>();
  for (const c of contatos) {
    const ids = new Set(porId.get(c.id) ?? []);
    for (const s of [porEmail.get(txt(c.email)), porFone.get(fone(c.telefone)), porEmpresa.get(txt(c.empresa))]) s?.forEach((i) => ids.add(i));
    r.set(c.id, ids.size);
  }
  return r;
}
