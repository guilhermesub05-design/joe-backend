// ── Planos: as REGRAS, sem banco ───────────────────────────────────────────
//
// Este arquivo não importa nada: nem Express, nem Drizzle, nem o banco. Essa
// é a única razão de ele existir separado de plano.ts.
//
// A regra de plano é a peça mais fácil de quebrar em silêncio deste projeto —
// foi ela que deixou o cadeado do Copilot aceso no plano Pro, e foi a mesma
// classe de erro (a mesma regra escrita em dois lugares que discordam) que já
// apareceu na tabela de cotas, nos dois index.html e no loadInbox duplicado.
// Regra frágil precisa de teste, e teste que exige subir Postgres não é
// rodado. Sem import nenhum, a suíte inteira roda em milissegundos.
//
// plano.ts continua sendo a porta de entrada: ele reexporta tudo daqui e
// acrescenta o que precisa de banco (ler o plano do dono, contar o uso,
// bloquear a rota). Quem consome não precisa saber que são dois arquivos.
// DUAS CLASSES DE TRAVA, e a diferença importa pro negócio:
//
//   • Trava dura — o recurso tem endpoint próprio e/ou custo real por uso
//     (Copilot, WhatsApp, JOE AI). Bloquear aqui é bloquear de verdade.
//
//   • Trava de vitrine — o recurso é só uma LEITURA diferente dos dados que
//     o cliente já tem (Analytics, Dashboard). Bloquear no servidor significaria
//     recusar mostrar ao cliente os próprios números dele através de outra
//     lente; na prática qualquer um remonta aquilo com os endpoints que já
//     precisa ter liberados. Esses ficam marcados como `vitrine: true`: o
//     menu segue com cadeado, mas ninguém deve fingir que é barreira.
//
// A conclusão de produto que sai daí: diferenciação de plano se constrói
// sobre o que CUSTA dinheiro ou o que você PRODUZ, não sobre relatórios
// feitos com os dados do próprio cliente.

// melhorias-51: o Business, no alto da escada (o Pro com 5 mi de tokens de IA).
// O Custom NÃO é degrau: é o Gratuito com os módulos da assinatura
// (lib/licenca-sob-medida.ts), então não aparece aqui.
export type Plano = "free" | "standard" | "pro" | "business" | "ultra";

export const PLANOS: Plano[] = ["free", "standard", "pro", "business", "ultra"];

// Issue #17 (tabela 2027): as chaves internas continuam as mesmas (a matriz, as
// cotas e o banco usam "pro", "business" e "ultra"), e os NOMES de venda são os
// novos: pro = Essential, business = Pro, ultra = Scale. Reformulação PME (#17,
// 26/12/2026): o Standard volta à venda (R$ 99, o básico); o Gratuito fica só
// para quem já está nele.
export const NOME_PLANO: Record<Plano, string> = {
  free: "Gratuito",
  standard: "Starter",
  pro: "Essential",
  business: "Pro",
  ultra: "Scale",
};

export type Recurso =
  | "whatsapp"
  | "contratos"
  | "ranking"
  | "analytics_bi"
  | "b2bai"
  | "copilot"
  | "copilot_vivo"
  | "produtos"
  | "chat"
  | "funil"
  | "propostas"
  | "integracoes"
  | "dashboard"
  | "financeiro"
  | "governanca"
  | "marketing"
  | "cs"
  | "carteira"
  | "prospeccao"
  // O que todo plano abria por omissão também virou chave da matriz (o dono
  // da plataforma pode tirar de um plano). Usuários & Acessos, Configurações e
  // Planos ficam de fora de propósito: sempre ligados, ninguém se tranca fora.
  | "kanban"
  | "contatos"
  | "team"
  | "agenda"
  | "caixa"
  | "suporte"
  // Reformulação PME (#17): as Comissões (módulo do Pro) e o portal do cliente (do Scale).
  | "comissoes"
  | "margem"
  | "portais"
  // melhorias-82: a marca própria (White-Label). Nenhum plano tem por padrão (MATRIZ_PADRAO abaixo): o Enterprise
  // tem pela própria escolha (companies.enterprise), e o Custom compra como módulo.
  | "marca_propria";

/**
 * O CARDÁPIO DO GRATUITO, definido por subtração.
 *
 * O que o Gratuito abre é (issue #35): Kanban, Contatos, Agenda (com os
 * follow-ups), Usuários & Acessos e Configurações — 1 usuário e até 30
 * negócios ativos (TETO_DE_NEGOCIOS_ATIVOS). Sem WhatsApp, IA, Ranking nem Propostas.
 * Tudo que não está nessa lista tem entrada aqui com `minimo` acima de "free".
 *
 * Um item do menu sem entrada aqui é um item que TODO plano abre, sempre:
 * Usuários & Acessos, Configurações e Planos. Kanban, Contatos, Equipe,
 * Agenda, E-mail e Suporte têm entrada com `minimo: "free"` (todo plano abre
 * por padrão), para o dono da plataforma poder tirar de um plano pela matriz.
 */
// Reformulação PME (#17, 26/12/2026): Standard R$ 99 (o básico, com WhatsApp manual e sem agente de IA),
// Essential R$ 297 (o JOE AI, Propostas, E-mail, Equipe e metas), Pro R$ 497 (Financeiro, margem,
// Comissões, Carteira, Analytics BI, Marketing, HubSpot e o Agente WhatsApp) e Scale R$ 897 (Copilot,
// CS, Contratos, Marca própria e o portal do cliente). Os comentários abaixo contam a história de cada item.
export const RECURSOS: Record<Recurso, { minimo: Plano; nome: string; vitrine?: boolean }> = {
  // ── O que todo plano abre por padrão ──
  // Vitrine: as rotas destas telas são as mesmas que as outras usam (o Kanban
  // é /api/leads, que o Dashboard, o Funil e a Carteira também leem). Tirar um
  // deles de um plano tranca o item no menu e a tela; não fecha a rota.
  kanban:       { minimo: "free",     nome: "Kanban CRM", vitrine: true },
  // Issue #35: o Gratuito volta como isca (Kanban, Contatos, Agenda e follow-ups, até 30 negócios ativos).
  contatos:     { minimo: "free",     nome: "Contatos", vitrine: true },
  team:         { minimo: "pro", nome: "Equipe", vitrine: true },
  agenda:       { minimo: "free",     nome: "Agenda", vitrine: true },
  caixa:        { minimo: "pro", nome: "E-mail", vitrine: true },
  suporte:      { minimo: "standard", nome: "Suporte", vitrine: true },
  whatsapp:     { minimo: "standard",      nome: "Disparo por WhatsApp" },
  contratos:    { minimo: "ultra",      nome: "Contratos com assinatura" },
  analytics_bi: { minimo: "business",      nome: "Analytics BI", vitrine: true },
  // Grade enxuta (#37): as campanhas (o módulo JOE AI: disparo inteligente e tráfego) são do Pro.
  b2bai:        { minimo: "business", nome: "Módulo JOE AI" },
  // Ranking desce para o Gratuito. Era o caso mais claro de "trava de
  // vitrine": recusar ao cliente a comparação entre os vendedores DELE, com os
  // dados DELE, nunca segurou ninguém — quem quisesse remontava a tabela com
  // os endpoints que já precisam estar abertos. Agora é o que o Gratuito tem
  // de gostoso, e por isso deixa de ser `vitrine`: virou conteúdo do plano.
  ranking:      { minimo: "pro", nome: "Ranking & Prêmios" },
  // O Copilot sobe para o Standard. A decisão anterior era liberá-lo no
  // Gratuito com cota de 1 reunião/mês, como demonstração — o raciocínio era
  // que custa centavos e mostra o produto. Continua verdade; o que mudou é a
  // escolha de produto: o Gratuito passa a ser CRM, e IA é o que se paga.
  copilot:      { minimo: "ultra",      nome: "JOE Copilot" },
  // O ao vivo é outra história: são ~45 chamadas ao modelo por reunião contra
  // 2 do pós-call. Liberar isso fora do Pro come a margem do plano inteiro.
  copilot_vivo: { minimo: "ultra", nome: "Copilot ao vivo" },

  // O Dashboard é TRAVA DE VITRINE, e é importante não se enganar sobre isso.
  //
  // Ele não tem endpoint próprio: os números saem de /api/leads — que é o
  // Kanban, e o Kanban é do Gratuito. Fechar /api/leads para fechar o
  // Dashboard levaria junto a tela que o plano existe para entregar. Então o
  // cadeado aqui é no menu, e ponto: o dado continua acessível a quem abrir o
  // console, porque é o dado do próprio cliente, o mesmo que ele já vê
  // espalhado pelos cards do Kanban.
  //
  // O que isto compra é o funil de venda, não segurança: a primeira coisa que
  // o cliente vê é a tela de visão geral com cadeado. Quem quiser a leitura
  // consolidada, assina.
  dashboard:    { minimo: "pro",      nome: "Dashboard de vendas", vitrine: true },

  // ── Passam a ser pagos ──
  // Estes cinco nunca tiveram trava: eram do Gratuito por omissão, não por
  // decisão. Trava dura nos cinco — todos têm endpoint próprio e produzem
  // dado, nenhum é releitura do que o cliente já tem na tela.
  produtos:     { minimo: "pro",      nome: "Catálogo de Produtos" },
  chat:         { minimo: "pro",      nome: "Chat da equipe (War Room)" },
  // Grade enxuta (#37): o agente na API oficial (e as automações do funil) é do Essential, o plano principal.
  funil:        { minimo: "pro",      nome: "Funil de Vendas" },
  propostas:    { minimo: "pro",      nome: "Propostas" },
  integracoes:  { minimo: "business",      nome: "Integrações" },
  // O Hub Financeiro é do Pro: é o gestor olhando o caixa da empresa, o split
  // com os parceiros e a aprovação dos pagamentos — a camada de gestão, não a
  // do time operando. Trava dura: tem rotas próprias e produz dado. Quem
  // preferir no Standard muda em Planos & Funcionalidades.
  financeiro:   { minimo: "business", nome: "Hub Financeiro" },
  // A Governança (a trilha de auditoria inviolável do financeiro, vista pelo
  // dono) é item próprio: é o argumento de venda de um plano acima, e quem
  // decide em que plano ela entra é a tela de Planos & Funcionalidades. A
  // trilha GRAVA em qualquer plano — só VER é do plano.
  governanca:   { minimo: "business", nome: "Histórico do caixa (governança e auditoria)" },
  // O portal de Marketing & Tráfego (RevOps): campanhas, gasto, CPL e CAC.
  marketing:    { minimo: "business", nome: "Marketing & Tráfego" },
  // O quadro de Implantação (Customer Success): o onboarding dos clientes novos.
  cs:           { minimo: "ultra", nome: "Implantação (Customer Success)" },
  // A Carteira (Farming): MRR, renovações e o Radar de Upsell & Churn da IA.
  carteira:     { minimo: "business", nome: "Carteira e Radar de Upsell & Churn" },
  // A prospecção na rua (melhorias-53): o mapa do Google custa a cada abertura e a
  // voz gasta créditos de IA — é dos planos pagos. A matriz da tela muda isso.
  prospeccao:   { minimo: "pro",      nome: "Prospecção na rua (mapa, CNPJ e voz)" },
  marca_propria: { minimo: "ultra",   nome: "Marca própria (White-Label)" },
  // Reformulação PME (#17, 26/12/2026): as Comissões saem da Equipe e viram módulo do Pro (fechamento
  // financeiro de equipe maior); a Equipe e as metas ficam no Essential.
  comissoes:    { minimo: "business", nome: "Comissões" },
  // Revisão do #24: a margem da Precificação de produtos é do Pro; o catálogo de Produtos fica no Essential.
  margem:       { minimo: "business", nome: "Margem na Precificação" },
  // O portal do cliente (o link de agendamento e o aceite online da proposta): vitrine da empresa, do Scale.
  portais:      { minimo: "ultra",    nome: "Portal do cliente (agendamento e aceite online)" },
};

// null = ilimitado. Os números são por MÊS CORRENTE (não janela móvel de 30
// dias): o cliente entende "renova dia 1º" sem precisar de explicação, e a
// mesma janela serve pra cota e pro número que aparece na tela.
export type Cotas = {
  reunioes: number | null; vendedores: number | null; propostas: number | null;
  /** Issue #17: quantos LOGINS a empresa pode ter (os cadastros da Equipe sem login não contam). null = ilimitado. */
  usuarios: number | null;
};

export const COTAS: Record<Plano, Cotas> = {
  // melhorias-54: as cotas desceram um degrau junto com as funcionalidades (o
  // Standard tem o que o Gratuito tinha; o Pro, o que o Standard tinha...). O
  // Master Admin muda os números no Command Center (lib/planos-config.ts), sem
  // publicar: estes são o padrão.
  // Zero em reuniões e propostas não é aperto de cota: é a cota CONCORDANDO
  // com o acesso. O Gratuito não abre mais Copilot nem Propostas, então uma
  // cota de "1 reunião" e "5 propostas" seria número que ninguém alcança —
  // e número inalcançável na tabela é exatamente a regra escrita em dois
  // lugares que discordam, que é o defeito que este arquivo existe para
  // evitar. Quem garante que continuam de acordo é o teste de coerência.
  // Issue #17: nos planos de venda (Essential, Pro e Scale) o limite é de
  // usuários (5, 10 e 20); os cadastros da Equipe deixam de ter teto próprio.
  // Reformulação PME (#17): 2, 3, 8 e 15 usuários; o Copilot (reuniões) só no Scale; Propostas do Essential em diante.
  free:     { reunioes: 0,    vendedores: 1,    propostas: 0,    usuarios: 1 },
  standard: { reunioes: 0,    vendedores: 2,    propostas: 0,    usuarios: 2 },
  pro:      { reunioes: 0,    vendedores: null, propostas: null, usuarios: 3 },
  business: { reunioes: 0,    vendedores: null, propostas: null, usuarios: 8 },
  ultra:    { reunioes: null, vendedores: null, propostas: null, usuarios: 15 },
};

/**
 * As cotas EM VIGOR: as do Command Center (lib/planos-config.ts põe aqui a cada
 * leitura da configuração), ou o padrão acima. Quem não passa uma tabela usa
 * estas — os testes, que nunca chamam definirCotasVigentes, ficam no padrão.
 */
let cotasVigentes: Record<Plano, Cotas> = COTAS;
export function definirCotasVigentes(t: Record<Plano, Cotas> | null): void { cotasVigentes = t ?? COTAS; }
export function cotasVigentesAgora(): Record<Plano, Cotas> { return cotasVigentes; }

/**
 * Issue #35: o teto de negócios ATIVOS (abertos, fora do Histórico) por plano. null = sem teto.
 * O Gratuito é a isca: cabe o funil de quem está começando; o 31º negócio leva ao Starter.
 * Fica fora de Cotas de propósito: não é editável no Command Center nem entra na matriz.
 */
export const TETO_DE_NEGOCIOS_ATIVOS: Readonly<Record<Plano, number | null>> = {
  free: 30, standard: null, pro: null, business: null, ultra: null,
};

/** Cabem mais `novos` negócios ativos no plano? (o Custom, que é o Gratuito com módulos, não tem teto.) */
export function cabeNegocioAtivo(plano: Plano, ativos: number, novos = 1, personalizado = false): boolean {
  const teto = personalizado ? null : TETO_DE_NEGOCIOS_ATIVOS[plano];
  return teto === null || ativos + novos <= teto;
}

/**
 * Revisão do #36: o negócio que ENTRA conta no teto? Só o ativo — o ganho, o perdido (coluna de perda) e o que vai
 * direto para o Histórico não contam. A mesma regra na criação pela tela e na importação da planilha.
 */
export function entraAtivo(n: { estagio?: string | null; perdido?: boolean; arquivado?: boolean }): boolean {
  return n.estagio !== "ganho" && !n.perdido && !n.arquivado;
}

/** Quantos dos negócios que entram contam no teto (a planilha inteira, ou o card da tela). */
export function ativosQueEntram(novos: readonly { estagio?: string | null; perdido?: boolean; arquivado?: boolean }[]): number {
  return novos.filter(entraAtivo).length;
}

/** A frase do bloqueio, com o caminho: o Starter libera o funil sem teto. */
export function fraseDoTetoDeNegocios(teto: number, precoStarter: number): string {
  return `O plano Gratuito tem até ${teto} negócios ativos. Para abrir mais, assine o Starter (R$ ${precoStarter}/mês): o funil fica sem teto e nada do que você já tem se perde. Negócios ganhos, perdidos ou no Histórico não contam.`;
}

export function planoAtende(plano: Plano, minimo: Plano): boolean {
  return PLANOS.indexOf(plano) >= PLANOS.indexOf(minimo);
}

// ── A cota obedece ao acesso ───────────────────────────────────────────────
//
// Existe por causa do painel de Funcionalidades. Enquanto a matriz de planos
// morava só no código, COTAS e RECURSOS eram escritos juntos e um teste
// garantia que concordassem. Com a matriz editável pela tela, isso deixou de
// valer: as cotas continuam no código, e o painel mentiria nos dois sentidos.
//
//   · Liberar o Copilot no Gratuito pelo painel: o painel diz "liberado", mas
//     a cota de reuniões do Gratuito é 0 — o cliente leva "limite 0".
//   · Mover o Copilot para o Pro: o Standard ainda tem cota 10 de reuniões e
//     continua usando, porque a rota do Copilot só olhava a cota.
//
// A regra que desfaz isso: a matriz diz SE o plano tem a funcionalidade, a
// cota diz QUANTO. Fechado → 0, sempre. Aberto num plano cuja cota de código
// é 0 → herda a cota do primeiro plano ACIMA que tenha cota — foi dele que a
// funcionalidade desceu, então é a medida que ela tinha. O painel mostra o
// número resultante antes de salvar, para ninguém ser surpreendido por ele.

/** Quais cotas medem uma funcionalidade da matriz. Vendedores não mede nenhuma. */
export const COTA_DO_RECURSO: Readonly<Partial<Record<keyof Cotas, Recurso>>> = {
  reunioes: "copilot",
  propostas: "propostas",
};

/**
 * Recurso → os planos que o têm. Dois jeitos de escrever, e os dois valem:
 *
 *   · um plano (o MÍNIMO): ele e todos os de cima — o padrão do código e as
 *     linhas antigas do banco;
 *   · a lista dos planos, cada um com a sua chave (18/10/2026: o dono da
 *     plataforma liga e desliga plano por plano; o Pro pode ficar sem algo
 *     que o Standard tem, se ele quiser).
 *
 * Quem pergunta usa planosDoRecurso / temNoPlano e não precisa saber qual dos
 * dois veio.
 */
export type Acesso = readonly Plano[];
export type Matriz = Readonly<Partial<Record<string, Plano | Acesso>>>;

export const MATRIZ_PADRAO: Matriz = {
  ...Object.fromEntries(Object.entries(RECURSOS).map(([k, d]) => [k, d.minimo])),
  // Reformulação PME (#17): a Marca própria entra no Scale (antes, só no Enterprise e no Custom).
};

/** Os planos que têm o recurso, na ordem da escada (Gratuito, Standard, Pro). */
export function planosDoRecurso(recurso: Recurso, matriz: Matriz = MATRIZ_PADRAO): Plano[] {
  const v = matriz[recurso] ?? MATRIZ_PADRAO[recurso] ?? RECURSOS[recurso].minimo;
  if (typeof v === "string") return PLANOS.filter((p) => planoAtende(p, v));
  return PLANOS.filter((p) => v.includes(p));
}

/** O plano tem o recurso? A pergunta que toda trava faz. */
export function temNoPlano(plano: Plano, recurso: Recurso, matriz: Matriz = MATRIZ_PADRAO): boolean {
  return planosDoRecurso(recurso, matriz).includes(plano);
}

/**
 * Para o "faz parte do plano X": o primeiro plano ACIMA deste que tem o
 * recurso. null quando nenhum plano acima tem (com chaves por plano, pode
 * acontecer: desligado no Pro e ligado só no Gratuito, por exemplo).
 */
export function planoParaLiberar(plano: Plano, recurso: Recurso, matriz: Matriz = MATRIZ_PADRAO): Plano | null {
  const tem = planosDoRecurso(recurso, matriz);
  return PLANOS.slice(PLANOS.indexOf(plano) + 1).find((p) => tem.includes(p)) ?? null;
}

/**
 * O menor plano que tem o recurso — para quem ainda pensa em "a partir de"
 * (a coluna `minimo` do banco, a tela antiga). Nenhum plano: "pro", o mais
 * fechado que dá para escrever nessa língua.
 */
export function minimoNaMatriz(recurso: Recurso, matriz: Matriz = MATRIZ_PADRAO): Plano {
  return planosDoRecurso(recurso, matriz)[0] ?? "pro";
}

export function cotasEfetivas(
  plano: Plano,
  matriz: Matriz = MATRIZ_PADRAO,
  // A tabela entra como parâmetro para a regra valer para QUALQUER tabela, não
  // só para a de hoje — o dia em que as cotas também forem editáveis pelo
  // painel, esta função já está pronta. E é o que permite testar o caso em que
  // nenhum plano acima tem cota: com a tabela atual ele não acontece, porque
  // o Pro é sempre ilimitado.
  tabela: Readonly<Record<Plano, Cotas>> = cotasVigentes,
): Cotas {
  const saida = { ...tabela[plano] };
  for (const item of Object.keys(COTA_DO_RECURSO) as (keyof Cotas)[]) {
    const recurso = COTA_DO_RECURSO[item]!;
    if (!temNoPlano(plano, recurso, matriz)) {
      saida[item] = 0;
      continue;
    }
    if (saida[item] !== 0) continue;
    const acima = PLANOS.slice(PLANOS.indexOf(plano) + 1).find((q) => tabela[q][item] !== 0);
    // Nenhum plano acima com cota: aberto e sem medida vira ilimitado, nunca
    // 0 — zero num plano que ABRE a funcionalidade é "liberado com limite 0",
    // o defeito que esta função existe para impedir.
    saida[item] = acima ? tabela[acima][item] : null;
  }
  return saida;
}

export function cotasEfetivasPorPlano(matriz: Matriz = MATRIZ_PADRAO): Record<Plano, Cotas> {
  return Object.fromEntries(PLANOS.map((p) => [p, cotasEfetivas(p, matriz)])) as Record<Plano, Cotas>;
}

// ── Janela do mês ──────────────────────────────────────────────────────────
export function inicioDoMes(agora = new Date()): Date {
  return new Date(agora.getFullYear(), agora.getMonth(), 1, 0, 0, 0, 0);
}

export function diasAteRenovar(agora = new Date()): number {
  const proximo = new Date(agora.getFullYear(), agora.getMonth() + 1, 1, 0, 0, 0, 0);
  return Math.max(1, Math.ceil((proximo.getTime() - agora.getTime()) / 86400000));
}

// ── Uso ───────────────────────────────────────────────────────────────────
export type Uso = { reunioes: number; vendedores: number; propostas: number };

// Vendedores é TOTAL (é um assento, não um evento); reuniões e propostas são
// do mês corrente. Contamos no banco em vez de trazer as linhas: numa conta
// com mil propostas, um count() custa o mesmo que com dez.
//
// `cotasPorPlano` pelo mesmo motivo do vereditoDeUso: com a matriz no banco, a
// cota que vale é a efetiva (cotasEfetivasPorPlano), não a tabela do código.
export function dentroDaCota(
  plano: Plano, item: keyof Cotas, usado: number, cotasPorPlano: Record<Plano, Cotas> = cotasVigentes,
): boolean {
  const limite = cotasPorPlano[plano][item];
  return limite === null || usado < limite;
}

// ── Veredito: qual plano cabe neste uso ────────────────────────────────────
//
// REGRA DE OURO: esta função precisa PODER dizer "fica onde está". Uma
// recomendação que sempre aponta pro plano de cima é percebida como propaganda
// na primeira visita, e aí o cliente deixa de acreditar também nas vezes em
// que ela está certa. O valor dela vem justamente de às vezes dizer "o
// Gratuito ainda te serve".
//
// Escolhemos o MENOR plano que comporta o uso atual — nunca o maior que ele
// poderia querer.
export type Veredito = {
  plano_recomendado: Plano;
  motivos: string[];
  cabe_no_atual: boolean;
};

export function vereditoDeUso(
  plano: Plano,
  uso: Uso,
  // As cotas EFETIVAS, quando a matriz vem do banco. Sem isto a recomendação
  // julgaria pela cota de código enquanto a trava aplica a efetiva — a tela
  // diria "cabe no Gratuito" para quem o Gratuito já não comporta.
  cotasPorPlano: Record<Plano, Cotas> = cotasVigentes,
): Veredito {
  const cabe = (p: Plano): boolean => {
    const c = cotasPorPlano[p];
    return (
      (c.reunioes === null || uso.reunioes <= c.reunioes) &&
      (c.vendedores === null || uso.vendedores <= c.vendedores) &&
      (c.propostas === null || uso.propostas <= c.propostas)
    );
  };
  const recomendado = PLANOS.find(cabe) ?? PLANOS[PLANOS.length - 1]!;

  // Os motivos explicam o que ESTOUROU no plano atual. Sem isso o badge vira
  // opinião; com isso vira constatação, que é o que faz o cliente aceitar.
  const motivos: string[] = [];
  const c = cotasPorPlano[plano];

  // Cota zero não é "cobre 0" — é o plano não ter aquilo. A frase muda porque
  // são duas conversas diferentes: "você passou do limite" pede um plano
  // maior; "isso não vem no seu plano" explica por que a tela está fechada.
  const frase = (limite: number, fez: string, item: string) =>
    limite === 0
      ? `O plano ${NOME_PLANO[plano]} não inclui ${item}, e você ${fez}.`
      : `Você ${fez} e o plano ${NOME_PLANO[plano]} cobre ${limite}.`;

  if (c.vendedores !== null && uso.vendedores > c.vendedores)
    motivos.push(frase(c.vendedores, `tem ${uso.vendedores} ${uso.vendedores === 1 ? "vendedor" : "vendedores"}`, "vendedores"));
  if (c.reunioes !== null && uso.reunioes > c.reunioes)
    motivos.push(frase(c.reunioes, `analisou ${uso.reunioes} ${uso.reunioes === 1 ? "reunião" : "reuniões"} este mês`, "análise de reuniões"));
  if (c.propostas !== null && uso.propostas > c.propostas)
    motivos.push(frase(c.propostas, `criou ${uso.propostas} ${uso.propostas === 1 ? "proposta" : "propostas"} este mês`, "propostas"));

  return { plano_recomendado: recomendado, motivos, cabe_no_atual: cabe(plano) };
}
