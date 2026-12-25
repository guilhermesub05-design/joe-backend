// ─────────────────────────────────────────────────────────────────────────────
// Quem abre o quê
//
// Quatro papéis, uma escada. Cada degrau responde a uma pergunta diferente do
// negócio, e quem está num degrau só configura quem está abaixo dele:
//
//   admin     — o Master Admin: você, dono da plataforma. Acesso irrestrito a
//               tudo, em todas as empresas.
//   diretor   — manda na empresa dele e só nela: plano, configurações, logins
//               de qualquer nível. É o ADM da empresa.
//   gestor    — logo abaixo do diretor. Conduz a operação (o funil do time
//               inteiro, equipe, números), mas não mexe no que é do dono da
//               conta: plano e configurações. Nem todo gestor é o dono — por
//               isso os dois papéis existem separados.
//   vendedor  — trabalha dentro da empresa, no que o perfil dele libera.
//
// E um papel ao lado da escada, não nela:
//
//   diretor_financeiro — o Diretor Financeiro (CFO): OPERA o caixa — lança
//               despesas, faz os splits, troca chaves PIX, dá baixa nas contas.
//               Abre um conjunto fixo (MODULOS_DO_FINANCEIRO) e nada de vendas.
//               Quem AUDITA o que ele faz é o diretor, na Governança — a
//               separação de funções: quem paga não é quem confere.
//
// Este arquivo é puro e sem imports pelo mesmo motivo de lib/portais.ts: erro
// aqui não dá tela de erro, dá acesso. Separado, dá para plantar defeito e
// conferir que o teste pega.
//
// TRÊS CAMADAS, NESTA ORDEM
//
//   1. O TETO do papel — o máximo que aquele papel pode ter. Nenhuma chave o
//      levanta. É o que impede a tela de permissões de virar um caminho de
//      escalação: vendedor nunca recebe Usuários & Acessos, gestor nunca recebe
//      Plano nem Configurações, por chave nenhuma.
//   2. A EXCEÇÃO da pessoa — o que o diretor (ou o gestor, sobre vendedores)
//      marcou só para ela.
//   3. O PERFIL da empresa — o que o diretor ligou para "todos os vendedores"
//      ou "todos os gestores". Sem nada marcado, vale o padrão do JOE.
//
// Diretor e Master Admin não têm chave: abrem tudo o que é da empresa. Um
// clique errado numa tela não pode trancar o dono da conta para fora da
// própria configuração — não haveria como desfazer de dentro do app.
// ─────────────────────────────────────────────────────────────────────────────

export type Papel = "admin" | "diretor" | "diretor_financeiro" | "gestor" | "vendedor" | string;

/** Os papéis que existem, do mais alto ao mais baixo. */
export const PAPEIS = ["admin", "diretor", "diretor_financeiro", "gestor", "vendedor"] as const;

/** Como cada papel aparece na tela. */
export const NOME_DO_PAPEL: Readonly<Record<(typeof PAPEIS)[number], string>> = {
  admin: "Master Admin",
  diretor: "Diretor",
  diretor_financeiro: "Diretor Financeiro",
  gestor: "Gestor",
  vendedor: "Vendedor",
};

/**
 * Conduz a operação inteira da empresa: o funil de todos, equipe, comissões,
 * produtos, fluxos. É a pergunta que as rotas faziam como "admin ou gestor" —
 * e que agora inclui o diretor, que tem tudo o que o gestor tem.
 */
export function ehGestao(papel: Papel | null | undefined): boolean {
  return papel === "admin" || papel === "diretor" || papel === "gestor";
}

/** Administra a empresa: plano, configurações, logins de qualquer nível. */
export function ehDiretoria(papel: Papel | null | undefined): boolean {
  return papel === "admin" || papel === "diretor";
}

/** O Diretor Financeiro: opera o caixa da empresa (não é gestão de vendas). */
export function ehFinanceiro(papel: Papel | null | undefined): boolean {
  return papel === "diretor_financeiro";
}

/** Quem opera o Hub Financeiro: a gestão e o Diretor Financeiro. */
export function operaFinanceiro(papel: Papel | null | undefined): boolean {
  return ehGestao(papel) || ehFinanceiro(papel);
}

/**
 * O que o Diretor Financeiro abre — fixo, sem chave: o caixa (Financeiro, com
 * a Central de Relatórios), os Produtos (custos e preços), a Agenda, o War Room
 * e o Suporte. Nem vendas, nem a Governança (que audita o trabalho dele), nem
 * administração da empresa.
 */
export const MODULOS_DO_FINANCEIRO = ["financeiro", "produtos", "agenda", "chat", "suporte"] as const;

/** Os perfis que o diretor configura na tela Perfis de acesso. */
export type PapelConfiguravel = "gestor" | "vendedor";
export const PAPEIS_CONFIGURAVEIS: readonly PapelConfiguravel[] = ["gestor", "vendedor"];

export function ehPapelConfiguravel(papel: unknown): papel is PapelConfiguravel {
  return papel === "gestor" || papel === "vendedor";
}

/**
 * Como um módulo se comporta para um papel configurável.
 *
 *   sempre    — faz parte do trabalho; não desliga. Nenhum módulo usa mais
 *               (out/2026: o diretor decide tudo, inclusive Dashboard, Kanban
 *               e Agenda); fica no tipo para uma regra futura.
 *   ligado    — vem ligado e o perfil ou a exceção podem desligar.
 *   desligado — vem desligado e o perfil ou a exceção podem ligar.
 *   nunca     — acima do teto do papel. Não aparece como chave, e nenhuma
 *               marcação no banco o abre.
 */
export type Regra = "sempre" | "ligado" | "desligado" | "nunca";

export type Grupo = "operacao" | "receita" | "ia" | "gestao";

export const GRUPOS: readonly { id: Grupo; nome: string; descricao: string }[] = [
  { id: "operacao", nome: "Operação e vendas", descricao: "O trabalho de quem vende, do primeiro contato ao contrato." },
  { id: "receita", nome: "Marketing e relacionamento", descricao: "Atrair clientes, implantar e cuidar da carteira." },
  { id: "ia", nome: "Inteligência e IA", descricao: "Automação e IA que vendem junto com o time." },
  { id: "gestao", nome: "Gestão e sistema", descricao: "Números, cadastros e administração da empresa." },
];

export type Modulo = {
  chave: string;
  nome: string;
  /** O que a pessoa perde se isto ficar desligado — em linguagem de quem vende. */
  descricao: string;
  grupo: Grupo;
  vendedor: Regra;
  gestor: Regra;
};

/**
 * O catálogo. As chaves são as MESMAS abas do app (os botões nav-* do
 * index.html) — ter dois vocabulários para a mesma coisa é como um módulo some
 * da tela sem ninguém achar o motivo.
 */
export const MODULOS: readonly Modulo[] = [
  // ── Operação e vendas ──
  { chave: "dashboard", nome: "Dashboard", grupo: "operacao", vendedor: "ligado", gestor: "ligado",
    descricao: "A tela de abertura com as metas e os números do dia." },
  { chave: "kanban", nome: "Kanban CRM", grupo: "operacao", vendedor: "ligado", gestor: "ligado",
    descricao: "O quadro de negócios, onde cada venda anda." },
  { chave: "contatos", nome: "Contatos", grupo: "operacao", vendedor: "ligado", gestor: "ligado",
    descricao: "A base de clientes e contatos da empresa." },
  // A prospecção na rua (melhorias-53): o mapa com os estabelecimentos e os
  // leads; o CNPJ preenche a ficha e o JOE pergunta o nome do contato por voz.
  { chave: "prospeccao", nome: "Prospecção na rua", grupo: "operacao", vendedor: "ligado", gestor: "ligado",
    descricao: "O mapa com os estabelecimentos perto de você: um toque abre a ficha do lead e o JOE anota o contato por voz." },
  { chave: "agenda", nome: "Agenda", grupo: "operacao", vendedor: "ligado", gestor: "ligado",
    descricao: "Reuniões e compromissos marcados." },
  { chave: "whatsapp", nome: "WhatsApp", grupo: "operacao", vendedor: "ligado", gestor: "ligado",
    descricao: "Conversar com clientes pelo WhatsApp da empresa." },
  { chave: "propostas", nome: "Propostas", grupo: "operacao", vendedor: "ligado", gestor: "ligado",
    descricao: "Montar e enviar propostas comerciais." },
  { chave: "contratos", nome: "Contratos", grupo: "operacao", vendedor: "desligado", gestor: "ligado",
    descricao: "Gerar contratos para o cliente assinar." },
  { chave: "caixa", nome: "E-mail", grupo: "operacao", vendedor: "ligado", gestor: "ligado",
    descricao: "Ler e responder os e-mails que chegam para a empresa." },
  { chave: "chat", nome: "Chat da equipe (War Room)", grupo: "operacao", vendedor: "ligado", gestor: "ligado",
    descricao: "O chat interno do time, em tempo real." },

  // ── Marketing e relacionamento (RevOps) ──
  // O time de marketing vê o volume e o custo da atenção (campanhas, gasto,
  // CPL, CAC, os leads que cada uma traz) — não a carteira nem o caixa.
  { chave: "marketing", nome: "Marketing & Tráfego", grupo: "receita", vendedor: "desligado", gestor: "desligado",
    descricao: "Campanhas, gasto com anúncios, custo por lead (CPL) e por cliente (CAC), e os leads de cada campanha." },
  // Quem implanta recebe o bastão das vendas: cada negócio ganho vira um card,
  // com o que foi vendido, o contato do cliente e o health score.
  { chave: "cs", nome: "Implantação (CS)", grupo: "receita", vendedor: "desligado", gestor: "desligado",
    descricao: "O quadro do onboarding: cada negócio ganho vira um card, da reunião de kick-off à adoção, com o health score." },
  // Quem cuida da carteira vê a receita recorrente: MRR, renovações, quem
  // esfriou, e o Radar de Upsell & Churn da IA.
  { chave: "carteira", nome: "Carteira (Farming)", grupo: "receita", vendedor: "desligado", gestor: "desligado",
    descricao: "Os clientes da casa: MRR, renovações, engajamento e o Radar de Upsell & Churn feito pela IA." },

  // ── Inteligência e IA ──
  { chave: "funil", nome: "Funil de Vendas", grupo: "ia", vendedor: "desligado", gestor: "ligado",
    descricao: "Automações que respondem e qualificam leads sozinhas." },
  { chave: "b2bai", nome: "JOE AI", grupo: "ia", vendedor: "ligado", gestor: "ligado",
    descricao: "O agente que lê o funil e executa tarefas junto com a pessoa." },
  { chave: "copilot", nome: "Copilot", grupo: "ia", vendedor: "ligado", gestor: "ligado",
    descricao: "Analisa as reuniões e sugere o próximo passo." },

  // ── Gestão e sistema ──
  { chave: "analytics", nome: "Analytics BI", grupo: "gestao", vendedor: "desligado", gestor: "ligado",
    descricao: "Os números da empresa inteira, não só os da pessoa." },
  { chave: "ranking", nome: "Ranking & Prêmios", grupo: "gestao", vendedor: "desligado", gestor: "ligado",
    descricao: "O placar entre os vendedores, com prêmios." },
  { chave: "produtos", nome: "Produtos", grupo: "gestao", vendedor: "desligado", gestor: "ligado",
    descricao: "O catálogo com preços e comissões." },
  // O caixa da empresa, as chaves PIX dos parceiros e a aprovação dos
  // pagamentos: nunca do vendedor. O gestor recebe ligado, e o diretor desliga
  // se o financeiro for só dele.
  { chave: "financeiro", nome: "Financeiro", grupo: "gestao", vendedor: "nunca", gestor: "ligado",
    descricao: "Fluxo de caixa, split com parceiros e as contas a pagar e a receber." },
  // A trilha de auditoria do financeiro: quem pagou, alterou ou excluiu o quê.
  // Só da diretoria — quem confere não pode ser quem opera.
  { chave: "governanca", nome: "Histórico do caixa (Governança)", grupo: "gestao", vendedor: "nunca", gestor: "nunca",
    descricao: "A trilha de auditoria do financeiro: quem pagou, alterou ou excluiu o quê, e de onde." },
  { chave: "team", nome: "Equipe", grupo: "gestao", vendedor: "desligado", gestor: "ligado",
    descricao: "Metas e comissões do time." },
  { chave: "suporte", nome: "Suporte", grupo: "gestao", vendedor: "ligado", gestor: "ligado",
    descricao: "Abrir chamado com o time do JOE." },
  // Administração da empresa. O gestor pode receber as duas primeiras, se o
  // diretor quiser; plano e configurações são só do diretor.
  { chave: "users", nome: "Usuários & Acessos", grupo: "gestao", vendedor: "nunca", gestor: "ligado",
    descricao: "Criar logins de vendedores e ajustar o que eles abrem." },
  { chave: "hubspot", nome: "Integrações", grupo: "gestao", vendedor: "nunca", gestor: "desligado",
    descricao: "HubSpot, Power BI e o registro de auditoria da conta." },
  { chave: "settings", nome: "Configurações", grupo: "gestao", vendedor: "nunca", gestor: "nunca",
    descricao: "Canais, chaves de IA, e-mail e dados da empresa." },
  { chave: "planos", nome: "Planos", grupo: "gestao", vendedor: "nunca", gestor: "nunca",
    descricao: "A assinatura e a cobrança da empresa." },
  // melhorias-82: a marca própria (White-Label) — da diretoria, como Planos e Configurações.
  { chave: "marca", nome: "Marca própria", grupo: "gestao", vendedor: "nunca", gestor: "nunca",
    descricao: "A logo, as cores e o nome do agente de IA da empresa no app e nos PDFs (White-Label)." },
];

/**
 * Módulos que só VOCÊ vê. Não estão no catálogo acima de propósito: o diretor
 * não deve nem saber que existem chaves que ele não controla.
 *
 * "Treinar o JOE" morava no catálogo, como administração da empresa — e por
 * isso todo gestor o recebia. Mas a memória do JOE é UMA para todos os
 * clientes: é a personalidade do agente em todas as empresas. Um gestor
 * treinando o JOE treinava o JOE dos concorrentes dele. Aqui ele vira o que
 * sempre foi: ferramenta da plataforma.
 */
//
// As abas do Command Center (Infraestrutura, Ajustes & Chaves, Auditoria) são
// da plataforma pelo mesmo motivo: nenhum papel de empresa chega nelas.
export const MODULOS_DA_PLATAFORMA = ["funcionalidades", "empresas", "treinar", "infra", "plataforma", "auditoria"] as const;

const MAPA = new Map(MODULOS.map((m) => [m.chave, m]));

/**
 * Os departamentos da tela "Gestão de Acessos e Departamentos" (só do dono):
 * blocos de módulos que se ligam juntos para uma pessoa. Cada módulo ajustável
 * mora em exatamente um bloco (o teste confere). Os que ainda vão chegar
 * aparecem como "em breve", sem chave.
 */
export type Departamento = { id: string; nome: string; descricao: string; modulos: readonly string[]; emBreve?: boolean };
export const DEPARTAMENTOS: readonly Departamento[] = [
  { id: "vendas", nome: "Vendas", descricao: "O funil, os clientes, as propostas, as conversas e a IA de quem vende.",
    modulos: ["kanban", "contatos", "prospeccao", "propostas", "contratos", "whatsapp", "funil", "copilot", "b2bai", "ranking"] },
  { id: "marketing", nome: "Marketing & Tráfego", descricao: "Campanhas, gasto com anúncios, CPL, CAC e os leads que cada campanha traz.",
    modulos: ["marketing"] },
  { id: "cs", nome: "Implantação (Customer Success)", descricao: "A passagem de bastão das vendas e o onboarding dos clientes novos.",
    modulos: ["cs"] },
  { id: "carteira", nome: "Carteira (Farming)", descricao: "Renovações, upsell e risco de cancelamento dos clientes da carteira.",
    modulos: ["carteira"] },
  { id: "gestao", nome: "Gestão", descricao: "Os números da empresa, a equipe, os produtos, o caixa e os acessos.",
    modulos: ["dashboard", "analytics", "team", "produtos", "financeiro", "users", "hubspot"] },
  { id: "dia", nome: "Do dia a dia", descricao: "Agenda, chat interno, e-mail e suporte.",
    modulos: ["agenda", "chat", "caixa", "suporte"] },
];

/** A regra deste módulo para este papel, ou null quando o papel não tem regra (não é configurável). */
function regraDe(papel: Papel, m: Modulo): Regra | null {
  if (papel === "vendedor") return m.vendedor;
  if (papel === "gestor") return m.gestor;
  return null;
}

/** O teto do papel: o máximo que alguém com esse papel pode ter. */
function tetoDoPapel(papel: Papel, chave: string): boolean {
  const daPlataforma = (MODULOS_DA_PLATAFORMA as readonly string[]).includes(chave);
  const m = MAPA.get(chave);
  if (papel === "admin") return daPlataforma || m !== undefined;
  if (daPlataforma) return false;
  // Módulo que não está no catálogo não existe. Falha fechado: inventar uma
  // chave no corpo de uma requisição não pode abrir porta nenhuma.
  if (!m) return false;
  if (papel === "diretor") return true;
  if (papel === "diretor_financeiro") return (MODULOS_DO_FINANCEIRO as readonly string[]).includes(chave);
  const regra = regraDe(papel, m);
  // Papel estranho no banco não herda nada.
  if (regra === null) return false;
  return regra !== "nunca";
}

type Marcas = Readonly<Record<string, unknown>> | null | undefined;

/**
 * A decisão.
 *
 * `excecoes` é o que foi marcado para ESTA pessoa; `perfil` é o que foi marcado
 * para todos do papel dela na empresa. Nos dois, chave do módulo para true
 * (liberou) ou false (bloqueou). O que não está lá segue o padrão do JOE.
 * Qualquer valor que não seja booleano de verdade é ignorado — cai no próximo
 * nível, nunca em "liberado".
 */
export function podeAbrir(opts: {
  papel: Papel;
  chave: string;
  perfil?: Marcas;
  excecoes?: Marcas;
}): boolean {
  if (!tetoDoPapel(opts.papel, opts.chave)) return false;
  if (opts.papel === "admin" || opts.papel === "diretor" || opts.papel === "diretor_financeiro") return true;

  const m = MAPA.get(opts.chave)!;
  const regra = regraDe(opts.papel, m)!;
  if (regra === "sempre") return true;

  const e = opts.excecoes?.[opts.chave];
  if (typeof e === "boolean") return e;
  const p = opts.perfil?.[opts.chave];
  if (typeof p === "boolean") return p;
  return regra === "ligado";
}

/** Tudo que esta pessoa abre — é o que a tela usa para montar o menu. */
export function modulosDe(opts: {
  papel: Papel;
  perfil?: Marcas;
  excecoes?: Marcas;
}): string[] {
  const todas = [...MODULOS.map((m) => m.chave), ...MODULOS_DA_PLATAFORMA];
  return todas.filter((chave) => podeAbrir({ ...opts, chave }));
}

/**
 * As chaves que a tela mostra para um papel.
 *
 * Só o que de fato se controla. Mostrar uma chave que não faz nada é pior que
 * não mostrar: a pessoa desliga "Configurações" para o vendedor, vê a chave
 * virar, e acha que resolveu algo que já era assim.
 */
export function chavesAjustaveis(papel: PapelConfiguravel): Modulo[] {
  return MODULOS.filter((m) => {
    const r = regraDe(papel, m);
    return r === "ligado" || r === "desligado";
  });
}

/** Uma marcação (no perfil ou numa exceção) só é aceita se for sobre algo ajustável para aquele papel. */
export function excecaoValida(papel: Papel, chave: string): boolean {
  const m = MAPA.get(chave);
  if (!m) return false;
  const r = regraDe(papel, m);
  return r === "ligado" || r === "desligado";
}

/** O padrão do JOE para este papel, sem nada marcado. */
export function padraoDoJoe(papel: PapelConfiguravel, chave: string): boolean {
  const m = MAPA.get(chave);
  if (!m) return false;
  const r = regraDe(papel, m);
  return r === "sempre" || r === "ligado";
}

/**
 * Quais perfis este papel configura na tela Perfis de acesso.
 *
 * Cada degrau configura os de baixo e nenhum configura o próprio: o diretor
 * mexe nos perfis de Gestores e Vendedores; o gestor, quando o diretor lhe dá
 * Usuários & Acessos, mexe só no de Vendedores. Um gestor que ajustasse o
 * perfil de Gestores estaria decidindo o próprio acesso.
 */
export function perfisQueConfigura(papel: Papel, opts: { temUsuarios: boolean }): PapelConfiguravel[] {
  if (papel === "admin" || papel === "diretor") return ["gestor", "vendedor"];
  if (papel === "gestor" && opts.temUsuarios) return ["vendedor"];
  return [];
}
