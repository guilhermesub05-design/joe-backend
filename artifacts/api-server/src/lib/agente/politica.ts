// ─────────────────────────────────────────────────────────────────────────────
// A trava do agente
//
// Este arquivo decide, para cada ferramenta, se o agente pode executá-la
// sozinho ou se tem que parar e perguntar. É a peça mais importante do
// Agente JOE, e por isso mora sozinha, sem nenhum import: a regra é lida de
// uma vez, testada em milissegundos, e não depende de banco, rede ou modelo.
//
// A IDEIA CENTRAL
//
// Um agente que erra lendo um número não custa nada — você corrige na hora.
// Um agente que erra movendo um card custa um clique de volta. Um agente que
// manda a mensagem errada para um cliente real não tem volta: a pessoa já leu.
// Então a fronteira que importa não é "ler versus escrever", é
// **"fica dentro versus sai para fora"**.
//
// Toda ferramenta nasce classificada num de três níveis, e o nível decide o
// que acontece. Ferramenta nova sem classificação NÃO roda — ver
// `decidir()` lá embaixo. Esquecer de classificar é o erro mais provável
// daqui a seis meses, e ele precisa falhar fechado.
// ─────────────────────────────────────────────────────────────────────────────

/** O que a ferramenta faz com o mundo. */
export type Nivel =
  /** Só lê. Não muda nada, não sai daqui. */
  | "leitura"
  /** Grava no banco da empresa. Reversível, e ninguém de fora vê. */
  | "escrita"
  /** SAI PARA O CLIENTE: WhatsApp, e-mail, proposta enviada. Sem volta. */
  | "externo";

export type Decisao =
  /** Pode executar agora. */
  | { acao: "executar" }
  /** Precisa do "ok" de uma pessoa antes. */
  | { acao: "confirmar"; motivo: string }
  /** Não executa de jeito nenhum. */
  | { acao: "recusar"; motivo: string };

/**
 * Como a empresa quer ser interrompida.
 *
 * "externo" é o padrão e o recomendado: o agente trabalha sozinho dentro do
 * CRM e só para quando a próxima ação chega no cliente.
 */
export type ModoDeConfirmacao =
  /** Confirma só o que sai para o cliente. */
  | "externo"
  /** Confirma tudo que grava alguma coisa — mais seguro, mais clique. */
  | "escrita"
  /** Não confirma nada. Existe para testes; a tela não oferece. */
  | "nenhum";

export type Ferramenta = {
  nome: string;
  nivel: Nivel;
  /** Uma frase, na voz do agente, para o card de confirmação. */
  descricao: string;
  /** Pede o ok sempre (alteração em lote): mesmo no modo que executa as escritas direto. */
  sempreConfirmar?: boolean;
};

/**
 * Decide o que fazer com uma chamada de ferramenta.
 *
 * Três regras, nesta ordem:
 *
 *  1. FERRAMENTA DESCONHECIDA É RECUSADA. O modelo pode inventar um nome de
 *     ferramenta — acontece —, e um catálogo pode ficar desatualizado. Em
 *     qualquer um dos casos a resposta certa é não executar. Falhar fechado
 *     aqui é barato; falhar aberto é deixar o modelo decidir o que existe.
 *
 *  2. SOMENTE LEITURA SEMPRE PASSA, exceto quando a empresa pediu para
 *     confirmar tudo. Ler não tem consequência, e pedir confirmação para
 *     leitura transforma o agente num formulário.
 *
 *  3. O QUE SAI PARA O CLIENTE SEMPRE PARA — mesmo no modo "nenhum"? Não: o
 *     modo "nenhum" existe para os testes automatizados, e a tela não o
 *     oferece. Mas ele é explícito, e quem o escolher está escolhendo com os
 *     olhos abertos.
 */
export function decidir(opts: {
  nome: string;
  catalogo: readonly Ferramenta[];
  modo: ModoDeConfirmacao;
  /** Ferramentas que esta empresa desligou. */
  desativadas?: readonly string[];
}): Decisao {
  const f = opts.catalogo.find((x) => x.nome === opts.nome);
  if (!f) {
    return {
      acao: "recusar",
      motivo: `A ferramenta "${opts.nome}" não existe. O agente só pode usar as ferramentas do catálogo.`,
    };
  }
  if (opts.desativadas?.includes(f.nome)) {
    return { acao: "recusar", motivo: `"${f.nome}" está desligada nas configurações desta conta.` };
  }

  if (opts.modo === "nenhum") return { acao: "executar" };

  if (f.sempreConfirmar) return { acao: "confirmar", motivo: `Isto altera vários negócios de uma vez. ${f.descricao}` };

  if (opts.modo === "escrita" && f.nivel !== "leitura") {
    return { acao: "confirmar", motivo: `Esta conta confirma toda ação que grava algo. ${f.descricao}` };
  }

  if (f.nivel === "externo") {
    return {
      acao: "confirmar",
      motivo: `Isto sai para o cliente e não tem como desfazer. ${f.descricao}`,
    };
  }

  return { acao: "executar" };
}

/**
 * A lista de ferramentas que o modelo pode ver nesta conversa.
 *
 * Existe para o caso de a empresa desligar uma ferramenta: em vez de deixar o
 * modelo tentar usar e levar uma recusa (o que gasta uma volta inteira e
 * confunde a resposta), ela simplesmente não é oferecida.
 */
export function ferramentasVisiveis(
  catalogo: readonly Ferramenta[],
  desativadas: readonly string[] = [],
): Ferramenta[] {
  return catalogo.filter((f) => !desativadas.includes(f.nome));
}

/**
 * Confere que o catálogo está sadio. Roda no arranque — e nos testes.
 *
 * Um nome repetido faz o `find` acima devolver a primeira ocorrência, o que
 * silenciosamente aplicaria o nível errado a uma ferramenta. Vale gastar uma
 * checagem no arranque para isso nunca chegar em produção.
 */
export function conferirCatalogo(catalogo: readonly Ferramenta[]): string[] {
  const problemas: string[] = [];
  const vistos = new Set<string>();
  for (const f of catalogo) {
    if (vistos.has(f.nome)) problemas.push(`ferramenta repetida: "${f.nome}"`);
    vistos.add(f.nome);
    if (!/^[a-z][a-z0-9_]{2,48}$/.test(f.nome)) {
      problemas.push(`nome inválido: "${f.nome}" (use minúsculas, números e _)`);
    }
    if (!f.descricao || f.descricao.trim().length < 10) {
      problemas.push(`"${f.nome}" precisa de uma descrição legível — ela aparece no card de confirmação`);
    }
  }
  return problemas;
}

/**
 * Texto curto que vai para o card de confirmação, resumindo o que será feito.
 *
 * Mostrar o JSON cru dos argumentos seria mais fácil e bem pior: quem confirma
 * precisa entender o que está autorizando sem ler chave e colchete. Os campos
 * que importam para a decisão vêm primeiro, e o texto da mensagem vem inteiro
 * — é ele que a pessoa do outro lado vai receber.
 */
export function resumirChamada(nome: string, args: Record<string, unknown>): string {
  const pedaco = (v: unknown, max = 400): string => {
    const s = typeof v === "string" ? v : JSON.stringify(v);
    return s.length > max ? s.slice(0, max) + "…" : s;
  };
  const partes: string[] = [];
  // Ordem pensada para quem lê: para quem, o que, e só então o resto.
  for (const chave of ["telefone", "para", "email", "assunto", "titulo", "lead_id", "lista"]) {
    if (args[chave] !== undefined && args[chave] !== null && args[chave] !== "") {
      partes.push(`${chave}: ${pedaco(args[chave], 120)}`);
    }
  }
  const corpo = args["mensagem"] ?? args["texto"] ?? args["corpo"];
  if (corpo !== undefined) partes.push(`\n${pedaco(corpo)}`);
  return partes.length ? `${nome} — ${partes.join(" · ")}` : nome;
}
