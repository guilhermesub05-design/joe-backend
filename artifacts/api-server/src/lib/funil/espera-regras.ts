// ───────────────────────────────────────────────────────────
// melhorias-96 — o bloco de mensagem (Enviar Texto / Enviar Áudio) espera a
// resposta do lead antes de seguir? Sem banco, para dar para testar; a tela do
// Joe Conversa (funil-builder.html) usa a mesma regra para escrever a saída do
// bloco ("Em seguida →" ou "Quando o lead responder →").
//
//   1. "Sem resposta" ligado (timeoutSegundos): espera — esse prazo só existe esperando.
//   2. A escolha feita no bloco ("Esperar o lead responder antes de seguir"): vale ela.
//   3. Bloco sem escolha (os de antes): espera só se o próximo bloco for uma
//      Condição, que lê a resposta. "Olá!" seguido do menu sai em seguida.
// ───────────────────────────────────────────────────────────
import type { FlowDefinition, FlowNode } from "./flow-types.ts";

type BlocoDeMensagem = Pick<FlowNode, "id"> & { data: { timeoutSegundos?: number; esperarResposta?: boolean } };

export function esperaResposta(node: BlocoDeMensagem, flow: Pick<FlowDefinition, "nodes" | "edges">): boolean {
  if (node.data?.timeoutSegundos) return true;
  if (typeof node.data?.esperarResposta === "boolean") return node.data.esperarResposta;
  const saida = flow.edges.find((e) => e.source === node.id && (e.sourceHandle ?? "default") === "default");
  const proximo = saida ? flow.nodes.find((n) => n.id === saida.target) : undefined;
  return proximo?.type === "condition";
}
