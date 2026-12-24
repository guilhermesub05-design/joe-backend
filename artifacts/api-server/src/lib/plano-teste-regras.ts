// ── Teste de plano por tempo: as REGRAS ────────────────────────────────────
//
// "30 dias de Pro para a Acme", como o teste do LinkedIn Premium. Acabado o
// prazo, a empresa volta sozinha ao plano de onde saiu, e nos últimos dias o
// cliente vê um aviso — descobrir que perdeu acesso tentando trabalhar é o
// caminho mais curto para um chamado e para a sensação de que o app quebrou.
//
// Sem import nenhum, pelo mesmo motivo dos outros arquivos de regra deste
// projeto: erro aqui não dá tela de erro, dá acesso indevido ou cobrança
// indevida. Puro, dá para plantar defeito e conferir que o teste pega.
//
// TRÊS DECISÕES QUE IMPORTAM E NÃO SÃO ÓBVIAS
//
// 1. O RELÓGIO É DO SERVIDOR. `agora` entra como argumento e quem chama passa
//    a hora do servidor, nunca a do navegador. Um teste que expira conforme o
//    relógio do cliente é um teste que não expira: basta atrasar o relógio.
//
// 2. TESTE SÓ SOBE, NUNCA DESCE. Se a empresa assinar o Pro no meio de um
//    teste do Standard, o teste não pode rebaixá-la. Vale sempre o MAIOR
//    entre o plano contratado e o do teste — e o cliente que pagou no meio do
//    teste não sente nada mudar.
//
// 3. QUEM PAGOU NÃO PERDE NO FIM. Quando o teste acaba, a empresa volta para o
//    plano CONTRATADO de hoje, não para o que ela tinha quando o teste
//    começou. Guardar a origem e restaurá-la cegamente tiraria o plano de
//    alguém que assinou durante o teste — cancelar a assinatura de um cliente
//    por causa de um prazo de cortesia é o pior desfecho possível desta tela.

export type PlanoChave = "free" | "standard" | "pro";

/** Ordem dos planos. Duplicada de plano-regras só na leitura — ver `ordem()`. */
export type OrdemDePlanos = readonly PlanoChave[];

export type Teste = {
  /** O plano que o teste empresta. */
  plano: PlanoChave;
  /** Quando acaba. Comparado com `agora`, ambos do servidor. */
  expiraEm: Date;
  /** Preenchido quando alguém encerrou o teste na mão, antes do prazo. */
  encerradoEm?: Date | null;
};

export type PlanoEmVigor = {
  /** O plano que vale AGORA — é este que as travas devem consultar. */
  plano: PlanoChave;
  /** O plano que a empresa contratou, sem o empréstimo do teste. */
  contratado: PlanoChave;
  /** Verdadeiro só quando o teste está de fato mudando alguma coisa. */
  emTeste: boolean;
  /** Dias inteiros que faltam, arredondados para cima. 0 quando não há teste. */
  diasRestantes: number;
  /** Frase para o cliente, ou null quando não há nada a dizer. */
  aviso: string | null;
};

/**
 * Posição do plano na escada. Recebe a ordem de fora para não haver uma
 * segunda cópia dela aqui — a lista canônica é PLANOS, do plano-regras.
 */
function posicao(plano: PlanoChave, ordem: OrdemDePlanos): number {
  return ordem.indexOf(plano);
}

/** O teste está valendo neste instante? */
export function testeAtivo(teste: Teste | null | undefined, agora: Date): boolean {
  if (!teste) return false;
  if (teste.encerradoEm) return false;
  return teste.expiraEm.getTime() > agora.getTime();
}

export type SituacaoDoTeste = "ativo" | "encerrado" | "expirado";

/**
 * Como o teste aparece no histórico da empresa.
 *
 * "Encerrado" e "expirado" são histórias diferentes na hora de negociar: um é
 * alguém que cortou a cortesia antes do prazo, o outro é o teste que correu
 * até o fim. Por isso não viram um "inativo" só. E a leitura de "ativo" é a do
 * próprio testeAtivo, para o histórico nunca chamar de ativo um teste que a
 * trava já não aplica.
 */
export function situacaoDoTeste(teste: Teste, agora: Date): SituacaoDoTeste {
  if (teste.encerradoEm) return "encerrado";
  return testeAtivo(teste, agora) ? "ativo" : "expirado";
}

/**
 * De vários testes, qual está valendo.
 *
 * O teste do Standard e o do Pro são ofertas SEPARADAS: a mesma empresa pode
 * experimentar o Standard agora e o Pro daqui a três meses, e cada um tem o
 * seu histórico — inclusive para você saber, na hora de negociar, o que aquele
 * cliente já experimentou e o que ainda não.
 *
 * Como são separados, nada impede que os dois fiquem ativos ao mesmo tempo
 * (você concede o Pro enquanto o Standard ainda corre). Quando isso acontece
 * vale o MAIOR — tirar do cliente o que você acabou de oferecer seria o
 * comportamento mais confuso possível. O de baixo continua lá, correndo o
 * prazo dele, e volta a valer se o de cima acabar primeiro.
 */
export function testeEmVigor(
  testes: readonly Teste[] | null | undefined,
  agora: Date,
  ordem: OrdemDePlanos,
): Teste | null {
  const ativos = (testes ?? []).filter((t) => testeAtivo(t, agora));
  if (!ativos.length) return null;
  return ativos.reduce((melhor, t) => {
    const d = posicao(t.plano, ordem) - posicao(melhor.plano, ordem);
    // Empatando o plano, fica o que dura mais: o cliente não perde dia de
    // cortesia porque alguém concedeu o mesmo teste duas vezes.
    if (d > 0) return t;
    if (d === 0 && t.expiraEm.getTime() > melhor.expiraEm.getTime()) return t;
    return melhor;
  });
}

/**
 * Quantos dias inteiros faltam, do ponto de vista de quem lê a tela.
 *
 * Arredonda para CIMA: faltando 30 horas, o cliente lê "2 dias", não "1". Para
 * baixo, alguém com 23 horas de acesso leria "0 dias" e acharia que já acabou.
 * O número aqui é para a pessoa se organizar, não para fechar conta.
 */
export function diasRestantes(teste: Teste, agora: Date): number {
  const ms = teste.expiraEm.getTime() - agora.getTime();
  return ms <= 0 ? 0 : Math.ceil(ms / 86400000);
}

/**
 * O aviso que o cliente vê, ou null.
 *
 * Só fala nos últimos dias. Um contador aceso o mês inteiro vira paisagem, e
 * aí não avisa nada no dia em que precisaria avisar.
 */
export function avisoDeTeste(dias: number, nomeDoPlano: string): string | null {
  if (dias <= 0) return null;
  if (dias > 7) return null;
  if (dias === 1) return `Seu teste do ${nomeDoPlano} termina amanhã.`;
  return `Seu teste do ${nomeDoPlano} termina em ${dias} dias.`;
}

/**
 * O plano em vigor para uma empresa, considerando o teste.
 *
 * É esta função que as travas devem consultar — nunca a coluna `plan` crua.
 */
export function planoEmVigor(args: {
  contratado: PlanoChave;
  /** Todos os testes da empresa. Aceita um só, por conveniência de quem chama. */
  testes: readonly Teste[] | Teste | null | undefined;
  agora: Date;
  ordem: OrdemDePlanos;
  nomeDoPlano: (p: PlanoChave) => string;
}): PlanoEmVigor {
  const { contratado, agora, ordem, nomeDoPlano } = args;
  const lista = args.testes == null ? [] : Array.isArray(args.testes) ? args.testes : [args.testes as Teste];
  const t = testeEmVigor(lista, agora, ordem);

  if (!t) {
    return { plano: contratado, contratado, emTeste: false, diasRestantes: 0, aviso: null };
  }

  // Teste só sobe. Se a empresa já contratou algo igual ou melhor, o teste não
  // muda nada — e dizer "você está em teste" para quem já paga pelo mesmo
  // nível seria confundir o cliente e, pior, sugerir que ele vai perder algo.
  if (posicao(t.plano, ordem) <= posicao(contratado, ordem)) {
    return { plano: contratado, contratado, emTeste: false, diasRestantes: 0, aviso: null };
  }

  const dias = diasRestantes(t, agora);
  return {
    plano: t.plano,
    contratado,
    emTeste: true,
    diasRestantes: dias,
    aviso: avisoDeTeste(dias, nomeDoPlano(t.plano)),
  };
}

/**
 * Quando o teste deve acabar, a partir de uma quantidade de dias.
 *
 * Existe como função para o prazo ser calculado num lugar só, com o relógio do
 * servidor, e para as bordas ficarem sob teste: dia fracionário não vira
 * teste-relâmpago, e um número absurdo não vira acesso vitalício.
 */
export const MAX_DIAS_DE_TESTE = 365;

export function fimDoTeste(dias: number, agora: Date): Date | null {
  if (!Number.isFinite(dias)) return null;
  const inteiro = Math.trunc(dias);
  if (inteiro < 1 || inteiro > MAX_DIAS_DE_TESTE) return null;
  return new Date(agora.getTime() + inteiro * 86400000);
}
