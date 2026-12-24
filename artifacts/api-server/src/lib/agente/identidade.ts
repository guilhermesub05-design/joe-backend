// ─────────────────────────────────────────────────────────────────────────────
// Quem está falando com o agente
//
// Até agora o agente sabia de qual EMPRESA era a conversa (ownerId) e o nome
// de quem pediu — só para assinar a ação na timeline. Não sabia se estava
// falando com o dono da operação ou com um vendedor entre dez.
//
// Isso importa no brief de abertura. "Três negócios parados" é informação para
// um gestor e ruído para um vendedor, se nenhum dos três for dele.
//
// FOCO NÃO É PERMISSÃO — e essa distinção é o coração do arquivo.
//
// O JOE, hoje, não restringe leads por vendedor: o Kanban mostra o funil
// inteiro do portal para qualquer pessoa logada. Se o agente passasse a
// esconder negócios, ele estaria inventando uma regra de acesso que o resto do
// app não tem — e criando uma sensação de privacidade que uma olhada no Kanban
// desmente na hora. Pior: viraria uma trava de segurança fraca, dessas que dão
// confiança sem dar proteção.
//
// Então o que sai daqui é FOCO: por onde o agente começa a olhar e sobre o que
// ele fala primeiro. Não o que ele consegue ler.
//
// Sem imports: é decisão pura, e os casos de borda (vendedor sem cadastro,
// gestor, e-mail com outra caixa) precisam ser testados em milissegundos.
// ─────────────────────────────────────────────────────────────────────────────

export type Papel = "admin" | "diretor" | "gestor" | "vendedor" | string;

export type Foco =
  /** Fala sobre a operação inteira. Gestores, e quem não dá para identificar. */
  | { tipo: "tudo"; motivo: string }
  /** Começa pelos negócios deste vendedor. */
  | { tipo: "meus"; sellerId: number; nome: string };

export type VendedorConhecido = { id: number; nome: string; email: string | null };

/**
 * Acha o cadastro de vendedor correspondente a quem está logado.
 *
 * O vínculo é o e-mail, porque é o único que existe: `sellers` não guarda o id
 * do usuário. A comparação ignora maiúsculas e espaços — "Joao@Empresa.com "
 * cadastrado e "joao@empresa.com" no login são a mesma pessoa, e falhar nisso
 * seria falhar no caso mais comum.
 *
 * Não tenta ser esperto com nome: dois "Carlos" numa equipe é banal, e casar
 * pelo nome colocaria o brief de um na tela do outro.
 */
export function acharVendedor(
  emailDoUsuario: string | null | undefined,
  vendedores: readonly VendedorConhecido[],
): VendedorConhecido | null {
  const alvo = (emailDoUsuario ?? "").trim().toLowerCase();
  if (!alvo) return null;
  return vendedores.find((v) => (v.email ?? "").trim().toLowerCase() === alvo) ?? null;
}

/**
 * Sobre o que o agente fala primeiro.
 *
 * Três caminhos, e o terceiro é o que costuma ser esquecido:
 *
 *  1. ADMIN, DIRETOR E GESTOR veem a operação. É o trabalho deles — um gestor
 *     que recebesse só os próprios negócios acharia o brief quebrado.
 *
 *  2. VENDEDOR COM CADASTRO começa pelos negócios dele. É o caso que justifica
 *     este arquivo existir.
 *
 *  3. VENDEDOR SEM CADASTRO cai em "tudo", com o motivo registrado. A
 *     alternativa — não falar nada — daria um brief vazio na primeira semana
 *     de uso, que é exatamente quando a pessoa decide se a funcionalidade
 *     presta. Um brief amplo demais é corrigível; um brief vazio é abandonado.
 */
export function focoDoUsuario(opts: {
  papel: Papel;
  vendedor: VendedorConhecido | null;
}): Foco {
  if (opts.papel === "admin" || opts.papel === "diretor" || opts.papel === "gestor") {
    return { tipo: "tudo", motivo: "quem está falando administra a operação" };
  }
  if (opts.vendedor) {
    return { tipo: "meus", sellerId: opts.vendedor.id, nome: opts.vendedor.nome };
  }
  return {
    tipo: "tudo",
    motivo: "não encontrei o cadastro de vendedor desta pessoa (o e-mail do login não bate com nenhum da Equipe)",
  };
}

/**
 * A frase que entra no prompt contando quem está do outro lado.
 *
 * Vai em linguagem de negócio, não de banco de dados: o modelo escreve melhor
 * quando entende a situação do que quando recebe um id. E o pedido de citar o
 * cadastro faltando é deliberado — é assim que o gestor descobre que alguém da
 * equipe está sem vínculo, sem a gente construir uma tela de diagnóstico.
 */
export function descreverQuemFala(opts: {
  nome: string;
  papel: Papel;
  foco: Foco;
}): string {
  const papel = opts.papel === "admin" ? "administrador da conta"
    : opts.papel === "diretor" ? "diretor da empresa"
    : opts.papel === "gestor" ? "gestor comercial"
    : "vendedor";

  if (opts.foco.tipo === "meus") {
    return `Você está falando com ${opts.nome}, ${papel}. No CRM ele é o vendedor "${opts.foco.nome}". ` +
      `Fale primeiro dos negócios ATRIBUÍDOS A ELE. Você pode consultar o resto da operação se ele pedir ou se ` +
      `for necessário para responder, mas não encha a resposta com negócio de colega.`;
  }
  if (opts.papel === "admin" || opts.papel === "diretor" || opts.papel === "gestor") {
    return `Você está falando com ${opts.nome}, ${papel}. Fale da operação inteira: equipe, funil e números do portal.`;
  }
  return `Você está falando com ${opts.nome}, ${papel}. Não consegui identificar o cadastro dele na Equipe, ` +
    `então fale da operação inteira. Se for natural na conversa, mencione uma vez que o e-mail do login dele não ` +
    `corresponde a nenhum vendedor cadastrado — é o que explica você não conseguir separar "os negócios dele".`;
}
