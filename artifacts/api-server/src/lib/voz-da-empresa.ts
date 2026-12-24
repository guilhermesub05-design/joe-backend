// ─────────────────────────────────────────────────────────────────────────
// melhorias-101 — a voz do JOE de cada empresa
//
// A empresa da plataforma (a do Master Admin) fala com a voz de sempre (a
// "JOE" da ElevenLabs, lib/joe_voice.ts). A empresa cliente fala pela conta de
// IA DELA (a OpenRouter conectada em 1 clique, ou a chave da OpenAI): o custo é
// dela, direto lá. Sem conta, ou com a conta falhando, a tela fala com a voz do
// aparelho (de graça) — a voz nunca sai pela conta da plataforma para um cliente.
// ─────────────────────────────────────────────────────────────────────────
import { contextoIa, ehEmpresaCliente } from "./ia-carteira";
import { falarPelaContaDaEmpresa } from "./gemini";

export type VozDoCliente = { audioContent: string; mime: string };

/**
 * "plataforma": a empresa da requisição usa a voz de sempre. Um objeto: a voz pela conta do cliente.
 * null: cliente sem conta conectada, ou a conta falhou (a tela usa a voz do aparelho).
 */
export async function vozDoCliente(texto: string, aoFalhar?: (e: Error) => void): Promise<VozDoCliente | null | "plataforma"> {
  const dono = contextoIa.getStore()?.ownerId;
  if (!dono || !(await ehEmpresaCliente(dono))) return "plataforma";
  try {
    return await falarPelaContaDaEmpresa(texto);
  } catch (err) {
    aoFalhar?.(err instanceof Error ? err : new Error(String(err)));
    return null;
  }
}
