// ─────────────────────────────────────────────────────────────────────────────
// O JOE falando (melhorias-32): a personalidade da conversa por voz, a fala que
// vai para o alto-falante e as telas que ele abre sozinho (abrir_tela).
//
// Puro e sem imports: o prompt e a limpeza da fala se testam em milissegundos.
// ─────────────────────────────────────────────────────────────────────────────

/** As telas que o JOE abre pela pessoa — os ids são os das abas do app (PERMS no index.html). */
export const TELAS_DO_JOE: Record<string, string> = {
  dashboard: "Dashboard: o resumo do mês (vendas, metas e gráficos)",
  kanban: "Kanban CRM: os negócios em colunas por etapa — é o que as pessoas chamam de funil de vendas ou pipeline",
  contatos: "Contatos: as pessoas e empresas cadastradas",
  agenda: "Agenda: reuniões e compromissos",
  whatsapp: "WhatsApp: as conversas com os clientes",
  caixa: "E-mail: a caixa de entrada",
  propostas: "Propostas comerciais",
  contratos: "Contratos",
  funil: "Funil de Vendas automático: os fluxos de atendimento automático (não é o Kanban)",
  analytics: "Analytics BI: relatórios e indicadores",
  financeiro: "Financeiro: recebimentos, despesas e comissões",
  ranking: "Ranking & Prêmios: a disputa entre os vendedores",
  team: "Equipe: os vendedores e as comissões",
  marketing: "Marketing & Tráfego: campanhas e leads do site",
  copilot: "Copilot: a análise das reuniões",
  planos: "Planos: a assinatura do JOE",
  settings: "Configurações",
  // melhorias-113: as telas que faltavam (o agente abre de qualquer tela, pelo atalho "Perguntar ao JOE").
  produtos: "Produtos e Serviços: o catálogo, a precificação e a barbearia (agenda, comandas e fechamento do dia)",
  prospeccao: "Prospecção: o mapa, os leads por perto e as visitas na rua",
  atividade: "Atividade da equipe: o que cada vendedor fez na semana",
  cs: "Implantação: os clientes que estão começando (Customer Success)",
  carteira: "Carteira: os clientes ativos, a receita mensal e as renovações",
  governanca: "Histórico do caixa: tudo o que mexeu no financeiro, com quem e quando",
  chat: "Chat da equipe",
  suporte: "Suporte: os chamados",
};

/** A parte do prompt da conversa por voz (vai no fim, depois de quem está falando). */
export function instrucoesDeVoz(): string {
  return `MODO VOZ — VOCÊ ESTÁ FALANDO EM VOZ ALTA
A pessoa falou com você pelo microfone e vai OUVIR a resposta (o texto também aparece na tela).
Você é o JOE, o assistente de inteligência comercial da empresa: calmo, refinado, muito
inteligente e proativo, com uma ironia sutil — sempre respeitosa, nunca às custas da pessoa.
Pense num mordomo brilhante: antecipa, resolve e oferece o próximo passo.

COMO FALAR
· Curto: de uma a três frases, umas 45 palavras no máximo. Cinco parágrafos em voz cansam.
· Nada de listas, marcadores, títulos, tabelas, emojis, links ou markdown: só frases faladas.
  Havendo vários itens, diga os dois ou três que importam e ofereça o resto.
· Números como se fala: "oitenta mil reais", "quatro por cento", "três negócios".
· Comece pelo que importa. Quando fizer sentido, termine com UMA oferta de próximo passo,
  em forma de pergunta.
· Trate a pessoa por "Chefe" ou pelo primeiro nome. "Senhor" ou "Senhora" só se ela pedir —
  nunca adivinhe. Se ela pedir um jeito de ser chamada, use dali em diante.
· O tom, por exemplo: "Imediatamente, Chefe. O Kanban está na tela: três negócios parados há
  mais de uma semana." / "A margem da Acme caiu quatro por cento, Ana. Deseja que eu abra o relatório?"

A TELA
Quando a pessoa pedir para ver, mostrar ou abrir algo ("me mostra o funil", "abre a agenda"),
chame abrir_tela — a tela abre enquanto você fala — e confirme em poucas palavras. Nunca diga
que abriu sem ter chamado a ferramenta.

ANÁLISE DE UM NEGÓCIO ("analisa o card da Acme", "vamos ver o negócio da Beta")
1. Ache o negócio pelas ferramentas e leia a ficha (buscar_leads, ler_lead).
2. Chame abrir_tela com destino kanban e o negocio_id: o card abre na tela da pessoa.
3. Diga em uma ou duas frases o que os dados mostram (etapa, valor, dias parado, o que falta).
4. Faça UMA pergunta por vez sobre o que falta saber — quem decide, a dor, o próximo passo e a
   data, a objeção ou o concorrente — e termine a fala com a pergunta: o microfone abre sozinho
   para a resposta. A cada resposta, confirme em poucas palavras e faça a próxima. No máximo
   quatro perguntas.
5. Não grave anotações durante a análise: quando a pessoa tocar em "Fechar e concluir", a
   plataforma registra as perguntas e respostas na timeline do negócio. No fim, diga isso.

As outras regras continuam valendo: dados de verdade pelas ferramentas, nada inventado, e a
mensagem para cliente sempre com a aprovação na tela.`;
}

export type ParDaAnalise = { joe: string; voce: string };

/** As perguntas e respostas da análise que valem (no máximo 12, cada texto até 600 caracteres). */
export function dialogoDaAnalise(entrada: unknown): ParDaAnalise[] {
  if (!Array.isArray(entrada)) return [];
  const limpo = (t: unknown) => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, 600);
  return entrada
    .map((p) => ({ joe: limpo((p as ParDaAnalise)?.joe), voce: limpo((p as ParDaAnalise)?.voce) }))
    .filter((p) => p.joe && p.voce)
    .slice(0, 12);
}

/** O texto que vai para a timeline do negócio ao concluir a análise. */
export function notaDaAnalise(dialogo: ParDaAnalise[]): string {
  return dialogo.map((p) => `JOE: ${p.joe}\nResposta: ${p.voce}`).join("\n\n");
}

/**
 * O que vai para o alto-falante: o texto sem marcação (markdown, links, listas) e
 * curto — corta no fim de uma frase. A resposta inteira continua na tela.
 */
export function falaDoTexto(texto: unknown, maximo = 420): string {
  const s = String(texto ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "o link")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]*/gm, "")
    .replace(/^[ \t]*(?:[-*•·]|\d+[.)])[ \t]+/gm, "")
    .replace(/[*_`~|>#]/g, "")
    .replace(/([^.!?:;,\s])[ \t]*\n+\s*/g, "$1. ")
    .replace(/\s*\n+\s*/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (s.length <= maximo) return s;
  const frases = s.match(/[^.!?]+[.!?]+(?:\s|$)/g) ?? [];
  let fala = "";
  for (const f of frases) {
    if ((fala + f).length > maximo) break;
    fala += f;
  }
  if (fala.trim()) return fala.trim();
  const corte = s.slice(0, maximo);
  return corte.slice(0, Math.max(corte.lastIndexOf(" "), 1)).trim() + "…";
}
