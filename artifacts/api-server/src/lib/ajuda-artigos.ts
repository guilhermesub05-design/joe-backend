// Issue #12 (B10): a base mínima de ajuda. Artigos curtos, buscáveis dentro do
// app e na página /suporte, e o mesmo texto vai para o JOE Suporte (IA)
// responder com a versão oficial.

export type Artigo = { id: string; tema: "primeiros-passos" | "whatsapp" | "planos" | "ia" | "suporte"; titulo: string; texto: string };

export const TEMAS: Record<Artigo["tema"], string> = {
  "primeiros-passos": "Primeiros passos", whatsapp: "WhatsApp", planos: "Planos", ia: "IA", suporte: "Suporte",
};

export const ARTIGOS: readonly Artigo[] = [
  {
    id: "comecar", tema: "primeiros-passos", titulo: "Por onde começar no JOE",
    texto: "1. Em Equipe, cadastre os vendedores e convide cada um pelo e-mail: o convite cria o login e liga o vendedor a ele.\n2. Traga sua base em Contatos › Importar planilha ou HubSpot.\n3. Monte o funil no Kanban e defina a meta do mês no Dashboard.\n4. Conecte o WhatsApp para conversar com os clientes de dentro do JOE.",
  },
  {
    id: "importar", tema: "primeiros-passos", titulo: "Importar contatos e negócios de planilha",
    texto: "Em Contatos › Importar planilha ou HubSpot, baixe o modelo, preencha e envie. A coluna \"criacao\" guarda a data original e a \"id_externo\" evita duplicar quem já foi importado.\nNegócio aberto com data original de mais de 180 dias vai direto para o Histórico (Kanban › Histórico): fica consultável, mas não entra em receita, meta, ranking nem funil. Dá para desarquivar o lote inteiro ou um por um.",
  },
  {
    id: "equipe", tema: "primeiros-passos", titulo: "Equipe, donos dos negócios e o ranking",
    texto: "Cada vendedor da Equipe fica ligado a um login. Todo negócio tem um dono; os sem dono aparecem numa linha \"Sem dono\" no Ranking e num aviso no Dashboard para a gestão distribuir.\nO ranking usa os mesmos números do Dashboard: a soma dos vendedores fecha com o total da empresa.",
  },
  {
    id: "whatsapp-conectar", tema: "whatsapp", titulo: "Conectar o WhatsApp: API oficial ou QR",
    texto: "O caminho principal é a API oficial da Meta: na tela do WhatsApp, informe os dados da sua conta Meta e copie o endereço do webhook para lá. É a única forma de usar o agente de IA e as campanhas, em qualquer plano.\nNo Starter e no Essential existe também a conexão por QR code, como reserva para conversas manuais. Ela não é oficial: o WhatsApp pode bloquear o número e a conexão pode cair sem aviso.\nSe o WhatsApp parar de responder, abra um chamado marcando \"Urgente\": é atendido como crítico, em hora corrida.",
  },
  {
    id: "whatsapp-custo", tema: "whatsapp", titulo: "Disparo manual e custo da Meta",
    texto: "O disparo manual (uma conversa por vez) está em todos os planos, inclusive no Starter, e não gasta IA.\nCampanhas pela API oficial da Meta têm o custo da Meta repassado sem margem, com estimativa antes de enviar.",
  },
  {
    id: "planos", tema: "planos", titulo: "Os planos do JOE",
    texto: "Starter (R$ 99): 2 usuários, funil, contatos, agenda, follow-ups e WhatsApp manual, sem o agente de IA.\nEssential (R$ 297): 3 usuários e IA com 300 conversas por mês.\nPro (R$ 497): 8 usuários, IA com 1.000 conversas, Financeiro, margem, comissões e carteira.\nScale (R$ 897): 15 usuários, IA com 2.500 conversas, Copilot, CS, contratos, marca própria e portais.\nCustom: base até 5 usuários mais os módulos que você escolher, com 500 conversas de IA.",
  },
  {
    id: "teste", tema: "planos", titulo: "Teste grátis de 14 dias",
    texto: "O teste libera o Pro por 14 dias, com até 100 conversas de IA (assinando o Pro, são 1.000 por mês). No fim, a empresa segue no plano que assinar ou volta ao Gratuito; nada do que foi cadastrado é apagado. O que não cabe no Gratuito fica com cadeado, mostrando o plano que libera.",
  },
  {
    id: "limites", tema: "planos", titulo: "Bati o limite do plano. E agora?",
    texto: "Ao chegar no limite de usuários ou num módulo fora do plano, o JOE avisa e mostra o caminho para subir de plano. Nenhum dado é apagado: o que saiu do plano fica visível em leitura.\nA troca de plano só vale depois do pagamento confirmado.",
  },
  {
    id: "ia-conversas", tema: "ia", titulo: "Como a IA é contada: conversas",
    texto: "A franquia de IA é contada em conversas. Regra: 1 conversa = 4.000 tokens, arredondado para cima. A tela Minha IA mostra quanto já foi usado no mês.\nA gestão recebe aviso aos 80% e aos 100% da franquia.",
  },
  {
    id: "ia-pacote", tema: "ia", titulo: "Acabou a franquia de IA: pacote extra",
    texto: "Na tela Minha IA, compre o pacote extra: +250 conversas por R$ 39, até 10 pacotes por mês. Ao bater o teto, a IA para de responder com aviso, e o atendimento humano continua normal.",
  },
  {
    id: "ia-propria", tema: "ia", titulo: "Usar a chave de IA da própria empresa",
    texto: "Em Minha IA, a empresa pode conectar a IA da própria empresa (opção avançada). Com ela, o consumo vai para a conta da empresa no provedor e não usa a franquia do JOE.",
  },
  {
    id: "sla", tema: "suporte", titulo: "Prazos de atendimento do suporte",
    texto: "Contamos em horas úteis (seg a sex, 9h às 18h de Brasília, fora feriados nacionais):\nStarter: resposta em 24h úteis, solução em 5 dias úteis.\nEssential e Custom: 8h úteis / 3 dias úteis.\nPro: 4h úteis / 2 dias úteis.\nScale: 2h úteis / 1 dia útil.\nUrgente (app fora do ar, WhatsApp parado, cobrança errada), em qualquer plano: resposta em 1h e solução em 8h, em hora corrida.\nEnquanto o chamado espera uma resposta sua, o relógio da solução fica pausado.",
  },
];

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const PARADAS = new Set(["a", "o", "e", "de", "da", "do", "das", "dos", "em", "no", "na", "um", "uma", "para", "por", "com", "que", "como", "meu", "minha", "eu", "nao", "se", "os", "as"]);

/** Busca sem acento: cada palavra da busca que aparece no título vale 3, no texto vale 1. */
export function buscarArtigos(q: string, max = 5, base: readonly Artigo[] = ARTIGOS): Artigo[] {
  const termos = norm(q).split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !PARADAS.has(t));
  if (!termos.length) return base.slice(0, max);
  const pontos = base.map((a) => {
    const ti = norm(a.titulo), tx = norm(a.texto);
    let p = 0;
    for (const t of termos) { if (ti.includes(t)) p += 3; else if (tx.includes(t)) p += 1; }
    return { a, p };
  }).filter((x) => x.p > 0);
  return pontos.sort((x, y) => y.p - x.p).slice(0, max).map((x) => x.a);
}

/** O texto da base, para o prompt do JOE Suporte. */
export function baseParaIa(base: readonly Artigo[] = ARTIGOS): string {
  return base.map((a) => `## ${a.titulo}\n${a.texto}`).join("\n\n");
}

// ── Issue #35: o artigo dos planos sai da MESMA vitrine que a landing e a tela de Planos ──
type CardParaAjuda = { chave: string; nome: string; preco: number; itens: readonly { t: string }[] };
type CustomParaAjuda = { base: number; vendedores: number; conversas?: number; piso?: number } | null | undefined;
const reais = (v: number) => `R$ ${Number(v).toLocaleString("pt-BR")}`;

/** "Starter (R$ 99): Tudo do Gratuito, Até 2 usuários, …" — uma linha por plano, com as linhas do card. */
export type ExtrasParaAjuda = { usuario: number; pacote: number; mesesAnual: number };
export function textoDosPlanos(cards: readonly CardParaAjuda[], custom?: CustomParaAjuda, extras?: ExtrasParaAjuda): string {
  const linhas = cards.map((c) => `${c.nome} (${c.preco ? `${reais(c.preco)}/mês` : "grátis"}): ${c.itens.map((i) => i.t).join("; ")}.`);
  // Grade enxuta (#37): o Custom e o Enterprise são sob consulta (sem preço público); os extras valem para todos.
  if (custom) linhas.push(`Custom (sob consulta, com o consultor): montado por módulos, até ${custom.vendedores} usuários na base, com ${(custom.conversas ?? 500).toLocaleString("pt-BR")} conversas de IA por mês.`);
  linhas.push("Enterprise (sob consulta): acima do Scale, combinado com a equipe do JOE.");
  if (extras) linhas.push(`Extras: usuário extra ${reais(extras.usuario)}/mês; pacote extra de IA +250 conversas por ${reais(extras.pacote)}; no anual, 12 meses pelo preço de ${extras.mesesAnual}; o custo da Meta (WhatsApp oficial) é sempre repassado, com estimativa antes.`);
  return linhas.join("\n");
}

/** Os artigos com o dos planos montado da vitrine em vigor (o resto é fixo). */
export function artigosEmVigor(vitrine: { planos: readonly CardParaAjuda[]; personalizado?: CustomParaAjuda }, extras?: ExtrasParaAjuda): Artigo[] {
  return ARTIGOS.map((a) => {
    if (a.id === "planos") return { ...a, texto: textoDosPlanos(vitrine.planos, vitrine.personalizado, extras) };
    // O preço do pacote extra é o da cobrança (não um número escrito à mão).
    if (a.id === "ia-pacote" && extras) return { ...a, texto: a.texto.replace(/R\$ \d+(,\d{2})?/, reais(extras.pacote)) };
    return a;
  });
}
