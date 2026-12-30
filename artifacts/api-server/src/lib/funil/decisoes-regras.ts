// ─────────────────────────────────────────────────────────────────────────────
// melhorias-81: as regras puras do quadro "Respostas automáticas no WhatsApp" (Funil de Vendas). Cada mensagem que
// chega no WhatsApp ganha uma decisão do JOE — respondeu, começou o fluxo, ou ficou calado e por quê — escrita em
// palavras do dia a dia, com o que fazer quando é um problema. Sem banco aqui: lib/funil/decisoes.ts grava e lê.
// ─────────────────────────────────────────────────────────────────────────────

export type Tom = "ok" | "info" | "atencao" | "erro";
type Descricao = { tom: Tom; titulo: string; explicacao: string };

export const MOTIVOS = {
  iniciou: { tom: "ok", titulo: "Respondeu: o fluxo começou", explicacao: "" },
  respondeu: { tom: "ok", titulo: "Respondeu: a conversa seguiu no fluxo", explicacao: "" },
  recomecou: { tom: "ok", titulo: "Respondeu: o fluxo recomeçou", explicacao: "A conversa anterior estava parada havia mais de 6 horas e a mensagem nova não respondia a pergunta antiga: o cliente voltou, e o JOE começou de novo." },
  em_andamento: { tom: "info", titulo: "O contato já está no meio do fluxo", explicacao: "Ele está numa espera do próprio fluxo; o próximo passo sai sozinho na hora marcada." },
  aprovacao: { tom: "atencao", titulo: "Esperando a sua aprovação", explicacao: "O fluxo só começa depois que alguém aprovar em “Aprovações pendentes”, nesta tela." },
  ja_concluiu: { tom: "atencao", titulo: "Sem resposta: o contato já terminou o fluxo", explicacao: "Para o JOE responder de novo quem já terminou, ligue “Responder de novo quem já terminou”, neste quadro." },
  sem_fluxo: { tom: "erro", titulo: "Sem resposta: nenhum fluxo salvo nesta empresa", explicacao: "Monte e salve um fluxo no Joe Conversa (Construtor Visual) nesta mesma empresa, a do WhatsApp conectado." },
  automacao_desligada: { tom: "erro", titulo: "Sem resposta: a automação está desligada", explicacao: "Ligue no botão “Automação” no alto desta tela." },
  contato_novo_desligado: { tom: "erro", titulo: "Sem resposta: número novo", explicacao: "Para o JOE responder quem ainda não é negócio no Kanban, ligue “Responder números novos”, neste quadro." },
  // Issue #35: pelo QR, o agente (o fluxo automático) não responde — e a tela diz o porquê, em vez de um erro mudo.
  precisa_oficial: { tom: "erro", titulo: "Sem resposta: o agente só responde pela API oficial", explicacao: "O WhatsApp desta empresa está conectado pelo QR (não oficial), que serve só para conversas manuais. Para o fluxo e o agente de IA responderem sozinhos, conecte a API oficial da Meta em WhatsApp › API oficial." },
  // Issue #38: a franquia de IA acabou — o agente pausou e a conversa foi para um humano.
  ia_sem_franquia: { tom: "erro", titulo: "Agente pausado: as conversas de IA do mês acabaram", explicacao: "A conversa passou para atendimento humano: responda pelo WhatsApp. Para o agente voltar, compre o pacote extra (+250 conversas) em Minha IA, no menu Inteligência." },
  erro: { tom: "erro", titulo: "Sem resposta: deu erro ao responder", explicacao: "" },
} as const satisfies Record<string, Descricao>;
export type Motivo = keyof typeof MOTIVOS;

export function lerMotivo(m: unknown): Motivo {
  return typeof m === "string" && Object.prototype.hasOwnProperty.call(MOTIVOS, m) ? (m as Motivo) : "erro";
}

/** Os 4 últimos dígitos do número: dá para reconhecer o contato sem guardar o número de novo. */
export function finalDoTelefone(numero: unknown): string | null {
  const d = String(numero ?? "").replace(/\D/g, "");
  return d.length >= 4 ? d.slice(-4) : null;
}

const limpa = (t: unknown, max: number) => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** O texto que a tela mostra para uma decisão (o detalhe completa: o nome do fluxo que começou, a mensagem do erro). */
export function descreverDecisao(motivo: unknown, detalhe?: unknown): Descricao {
  const m = lerMotivo(motivo), base = MOTIVOS[m], det = limpa(detalhe, 200);
  if (m === "iniciou" && det) return { ...base, titulo: `Respondeu: o fluxo “${det}” começou` };
  if (m === "erro") return { ...base, explicacao: det ? `O que aconteceu: ${det}` : "Veja se o WhatsApp está conectado e tente de novo." };
  return { ...base };
}
