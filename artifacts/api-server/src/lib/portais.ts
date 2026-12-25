// ─────────────────────────────────────────────────────────────────────────────
// De qual empresa é esta requisição, e o que dela a pessoa enxerga
//
// O JOE é vendido por licença: cada empresa que assina recebe um portal zerado
// e isolado. Toda consulta do app filtra por `owner_id`, que hoje é o id da
// EMPRESA. Quem decide esse valor é este arquivo — ele é, na prática, a
// fronteira entre um cliente e outro.
//
// DUAS DECISÕES, E ELAS NÃO SÃO A MESMA COISA
//
//   A PAREDE (empresa) — entre empresas diferentes. Só o dono da plataforma
//     atravessa, para dar suporte. Ninguém mais, por nenhum caminho.
//
//   O RECORTE (dentro da empresa) — diretor e gestor veem a operação inteira
//     dela; o vendedor vê os negócios dele. Não é uma parede: é o mesmo acervo, visto
//     de dois lugares. Um erro aqui mostra a carteira do colega — chato e
//     errado, mas dentro de casa. Um erro na parede mostra o funil de outro
//     cliente, e isso encerra um contrato.
//
// Tratar os dois com o mesmo cuidado seria confundir as consequências; tratar o
// recorte como descuidado seria ignorar que o vendedor foi prometido um espaço
// próprio. Por isso os dois saem daqui juntos, e os dois são testados.
//
// POR QUE ISTO É PURO E SEM IMPORTS
//
// Porque engano aqui não dá erro na tela: dá acesso. Um `if` invertido não
// quebra nada, não aparece em log e não incomoda ninguém — só mostra os dados
// de um cliente para outro, em silêncio, até alguém perceber. Sem dependência,
// isto roda em milissegundos, e dá para plantar defeito de propósito e conferir
// que o teste pega.
//
// A REGRA: FALHA FECHADO, SEMPRE
//
// Em qualquer dúvida — papel desconhecido, id sem sentido, consulta que não
// respondeu — a resposta é a empresa da própria pessoa, e o recorte mais
// apertado. Errar para o lado fechado é alguém reclamando que não vê o que
// deveria; errar para o lado aberto é um cliente vendo os dados de outro. Não
// têm o mesmo tamanho, e o código trata disso.
// ─────────────────────────────────────────────────────────────────────────────

export type Papel = "admin" | "diretor" | "gestor" | "vendedor" | string;

/** O que a pessoa enxerga DENTRO da empresa. */
export type Recorte =
  /** A operação inteira da empresa. Diretor, gestor e admin. */
  | { tipo: "empresa" }
  /** Só os negócios atribuídos a este cadastro de vendedor. */
  | { tipo: "meus"; sellerId: number }
  /**
   * Nada. É o vendedor cujo login ainda não foi ligado a um cadastro da Equipe.
   *
   * Poderia cair em "empresa" para não deixar a tela vazia — e foi assim que
   * este arquivo começou. Mas agora o vendedor tem direito a um espaço próprio:
   * cair em "empresa" entregaria a ele o funil inteiro da empresa justamente no
   * caso em que o sistema não sabe quem ele é. A tela vazia é o comportamento
   * certo, desde que ela EXPLIQUE o que fazer — e é por isso que este caso
   * carrega um motivo em vez de só um vazio.
   */
  | { tipo: "nenhum"; motivo: string };

export type Decisao = {
  /** O owner_id que a requisição vai usar: o id da empresa. */
  empresa: number;
  /** Verdadeiro quando o admin está dentro da empresa de um cliente. */
  visitando: boolean;
  recorte: Recorte;
  /** Por que deu nisso — vai para o log quando um pedido é negado. */
  motivo: string;
};

/**
 * Converte o que veio no cabeçalho `x-portal-id` em um id utilizável.
 *
 * Cabeçalho é texto de fora, então trata-se aqui o que o cliente pode mandar:
 * repetido (o Express entrega array), vazio, com espaço, "12abc", negativo,
 * "0", "1e3". Qualquer coisa que não seja um inteiro positivo limpo vira null —
 * e null significa "fica na sua empresa", nunca "escolhe uma por mim".
 */
export function lerEmpresaPedida(cru: unknown): number | null {
  const bruto = Array.isArray(cru) ? cru[0] : cru;
  if (typeof bruto !== "string" && typeof bruto !== "number") return null;
  const texto = String(bruto).trim();
  // Só dígitos. parseInt aceitaria "12abc" como 12 e Number aceitaria "1e3"
  // como 1000 — os dois transformam lixo num id de empresa que existe.
  if (!/^[0-9]+$/.test(texto)) return null;
  const n = Number(texto);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return n;
}

/**
 * A decisão.
 *
 * `sellerId` é o cadastro da Equipe correspondente ao login (casado por e-mail
 * por quem chama). `undefined` significa "não achei" — e não "ainda não
 * procurei": quem chama tem que ter procurado antes, porque a diferença entre
 * as duas coisas, aqui, é a diferença entre um funil vazio e o funil da empresa
 * inteira na tela da pessoa errada.
 */
export function decidirAcesso(opts: {
  usuarioId: number;
  empresaDoUsuario: number | null | undefined;
  papel: Papel;
  pedido: number | null;
  sellerId?: number | null;
}): Decisao {
  const minha = opts.empresaDoUsuario;

  // Usuário sem empresa é conta em estado impossível: a migração dá empresa a
  // todo mundo, e o cadastro cria já vinculado. Se acontecer, não há uma
  // "empresa própria" para onde cair — então não cai em nenhuma.
  if (!Number.isSafeInteger(minha as number) || (minha as number) <= 0) {
    return {
      empresa: 0, visitando: false,
      recorte: { tipo: "nenhum", motivo: "seu login não está vinculado a nenhuma empresa" },
      motivo: "usuário sem empresa",
    };
  }
  const empresaPropria = minha as number;

  // ── A PAREDE ──
  let empresa = empresaPropria;
  let visitando = false;
  let motivo = "empresa própria";

  if (opts.pedido !== null && opts.pedido !== empresaPropria) {
    if (opts.papel === "admin") {
      empresa = opts.pedido;
      visitando = true;
      motivo = "dono da plataforma dando suporte a um cliente";
    } else {
      // Gestor e vendedor NÃO atravessam. Nem com permissão, nem com convite,
      // nem por engano: não existe caminho neste arquivo que mude `empresa`
      // para quem não é admin.
      motivo = "só o dono da plataforma entra na empresa de outro cliente";
    }
  }

  // ── O RECORTE ──
  // O admin visitando enxerga a empresa inteira: ele está ali para resolver um
  // problema, e um suporte que vê metade do funil não resolve nada.
  if (opts.papel === "admin" || opts.papel === "diretor" || opts.papel === "gestor") {
    return { empresa, visitando, recorte: { tipo: "empresa" }, motivo };
  }

  if (opts.papel === "vendedor") {
    const s = opts.sellerId;
    if (Number.isSafeInteger(s as number) && (s as number) > 0) {
      return { empresa, visitando, recorte: { tipo: "meus", sellerId: s as number }, motivo };
    }
    return {
      empresa, visitando,
      recorte: {
        tipo: "nenhum",
        motivo: "seu login ainda não está ligado a um vendedor da Equipe — peça ao gestor para fazer esse vínculo",
      },
      motivo,
    };
  }

  // Papel que alguém inventou no banco. Não herda visão de gestão.
  return {
    empresa, visitando,
    recorte: { tipo: "nenhum", motivo: "este perfil de acesso não está configurado" },
    motivo,
  };
}
