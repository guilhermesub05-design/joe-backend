// Rodada 4 do Jarvis: a memória do JOE. Puro: o que pode ser guardado e como entra no prompt.
export type ItemDeMemoria = { id: number; texto: string; empresa: boolean };

export const MAX_TEXTO = 300;
export const MAX_POR_DONO = 80;

// O que nunca se guarda: senha, cartão, documento, chave de API. A memória fica no banco e volta ao prompt.
const PROIBIDO = /(senha|password|\bpin\b|cart[aã]o de cr[eé]dito|\bcvv\b|\bcpf\b|\brg\b|token|api[ _-]?key|\bsk-[a-z0-9]|AIza[0-9A-Za-z_-]{10,}|\bAQ\.[0-9A-Za-z_-]{10,}|\b\d{4}[ .-]?\d{4}[ .-]?\d{4}[ .-]?\d{4}\b)/i;

/** Limpa e valida o que vai ser guardado. */
export function textoParaGuardar(v: unknown): { ok: true; texto: string } | { ok: false; erro: string } {
  const t = String(v ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXTO);
  if (t.length < 3) return { ok: false, erro: "O que eu devo lembrar?" };
  if (PROIBIDO.test(t)) return { ok: false, erro: "Isso parece senha, documento, cartão ou chave — não guardo esse tipo de coisa." };
  return { ok: true, texto: t };
}

/** O bloco do prompt: as lembranças com o número (para "esquecer") e a regra de uso. */
export function textoDaMemoria(itens: ItemDeMemoria[]): string {
  const regra = "Quando a pessoa pedir para lembrar (\"lembre que…\", \"guarda isso\", \"daqui pra frente…\"), use a ferramenta lembrar; para tirar (\"esquece…\", \"não precisa mais lembrar…\"), use esquecer com o número. Nunca guarde senha, documento, cartão ou chave.";
  if (!itens.length) return `MEMÓRIA DO JOE\nNada guardado ainda. ${regra}`;
  const linhas = itens.map((i) => `· #${i.id} ${i.empresa ? "[empresa]" : "[só desta pessoa]"} ${i.texto}`);
  return `MEMÓRIA DO JOE (o que pediram para você lembrar — siga quando mudar a resposta, sem repetir a lista)\n${linhas.join("\n")}\n${regra}`;
}
