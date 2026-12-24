// As chamadas de ferramenta e as respostas delas (melhorias-70)
//
// Toda chamada que o modelo faz precisa da resposta logo na mensagem seguinte — e TODAS as do mesmo passo. Quando
// faltava uma, o Gemini devolvia vazio (STOP) e o Claude recusava: foi o "O modelo devolveu uma resposta vazia" depois
// do "Enviar" dos três WhatsApps — o passo tinha três chamadas e só a aprovada voltava com resposta.
//
// Aqui as regras puras: fechar as chamadas que ficaram sem resposta (a pessoa escreveu outra coisa em vez de tocar em
// Enviar) e, quando o modelo não diz nada depois de agir, contar o que aconteceu a partir dos próprios resultados.
import type { Bloco, Mensagem } from "./provedores.ts";

type Chamada = Extract<Bloco, { type: "tool_use" }>;
type Resultado = Extract<Bloco, { type: "tool_result" }>;

export const NAO_EXECUTADA = "Não foi executada: a conversa seguiu sem a aprovação da pessoa. Não tente de novo sem ela pedir.";
/** O pedido curto que vai junto dos resultados quando o modelo respondeu vazio depois de agir (uma vez só). */
export const PEDIDO_DE_FECHAMENTO = "(Diga à pessoa, em uma ou duas frases, o resultado do que acabou de ser feito.)";

/** As chamadas de ferramenta sem resposta ganham "não executada", na mensagem seguinte da pessoa (as respostas primeiro, o texto dela depois). */
export function fecharChamadasSemResposta(entrada: Mensagem[]): Mensagem[] {
  const h = [...entrada];
  for (let i = 0; i < h.length; i++) {
    const m = h[i]!;
    if (m.role !== "assistant" || typeof m.content === "string") continue;
    const ids = m.content.filter((b): b is Chamada => b.type === "tool_use").map((b) => b.id);
    if (!ids.length) continue;
    const prox = h[i + 1];
    const conteudo: Bloco[] = !prox || prox.role !== "user" ? [] : typeof prox.content === "string" ? [{ type: "text", text: prox.content }] : prox.content;
    const respondidos = new Set(conteudo.filter((b): b is Resultado => b.type === "tool_result").map((b) => b.tool_use_id));
    const faltam: Resultado[] = ids.filter((id) => !respondidos.has(id))
      .map((id) => ({ type: "tool_result", tool_use_id: id, is_error: true, content: JSON.stringify({ recusado: NAO_EXECUTADA }) }));
    if (!faltam.length) continue;
    const resultados = conteudo.filter((b) => b.type === "tool_result"), resto = conteudo.filter((b) => b.type !== "tool_result");
    if (prox && prox.role === "user") h[i + 1] = { role: "user", content: [...resultados, ...faltam, ...resto] };
    else h.splice(i + 1, 0, { role: "user", content: faltam });
  }
  return h;
}

/** O que aconteceu, em prosa, a partir dos resultados das ferramentas (quando o modelo não diz nada depois de agir). */
export function resumoDosResultados(blocos: readonly Bloco[]): string {
  const frases: string[] = [];
  for (const b of blocos) {
    if (b.type !== "tool_result") continue;
    let o: Record<string, unknown> | null = null;
    try { const v = JSON.parse(b.content); o = v && typeof v === "object" ? (v as Record<string, unknown>) : null; } catch { o = null; }
    if (!o) continue;
    if (typeof o.recusado === "string") frases.push("Não feito: ficou sem a sua aprovação.");
    else if (typeof o.erro === "string") frases.push(`Não consegui: ${o.erro}`);
    else if (typeof o.mensagem === "string") frases.push(o.mensagem);
    else if (o.ok === true) frases.push("Feito.");
  }
  return frases.join(" ");
}

/** O resultado da ferramenta deu certo? (`{ erro }` é o "não deu" das ferramentas, sem exceção.) */
export const deuCerto = (saida: unknown): boolean => !(saida && typeof saida === "object" && "erro" in (saida as object));
