// ─────────────────────────────────────────────────────────────────────────────
// O login e o cadastro da Equipe
//
// São duas coisas diferentes. O LOGIN (users) diz quem entra e o que abre; o
// cadastro da EQUIPE (sellers) guarda meta e comissão e é o dono dos negócios.
// O que liga um ao outro é o e-mail. Até outubro/2026, convidar um vendedor
// criava só o login — e a tela da Equipe nem tinha campo de e-mail. Desde que o
// servidor passou a valer "cada vendedor vê os negócios dele" (lib/alcance.ts),
// esse vendedor abria o Kanban vazio, sem ninguém conseguir ligar pela tela.
//
// Daqui sai a decisão de COMO ligar, pura para ser testada sem banco:
//
//   ja-ligado — já existe cadastro com este e-mail: nada a fazer;
//   ligar     — usar um cadastro que já existe e não é de nenhum login (o
//               escolhido na tela, ou o único com o mesmo nome): grava o
//               e-mail nele, e o histórico (meta, vendas, negócios) fica com a
//               pessoa;
//   criar     — cadastro novo, se o plano tiver lugar;
//   sem-lugar — o plano não tem lugar para mais uma pessoa na Equipe;
//   escolher  — mais de um cadastro livre com o mesmo nome: não adivinha;
//   nada      — não ligar (gestor e diretor veem a equipe inteira sem isso);
//   recusar   — o cadastro pedido não existe, ou já é de outro login.
// ─────────────────────────────────────────────────────────────────────────────

export type CadastroDaEquipe = { id: number; name: string; email: string | null; userId?: number | null };

/** O que a tela pediu: um cadastro (id), "novo", "nenhum", ou null (automático). */
export type PedidoDeVinculo = number | "novo" | "nenhum" | null;

export type DecisaoDeVinculo =
  | { acao: "ja-ligado"; sellerId: number }
  | { acao: "ligar"; sellerId: number }
  | { acao: "criar" }
  | { acao: "sem-lugar"; limite: number; usados: number }
  | { acao: "escolher"; candidatos: number[] }
  | { acao: "nada" }
  | { acao: "recusar"; motivo: string };

/**
 * O cadastro da Equipe de um login (issue #5): pelo user_id gravado; sem ele,
 * pelo e-mail — mas só num cadastro que ainda não é de outro login, e só se
 * houver um. Dois cadastros com o mesmo e-mail não ligam ninguém: não adivinha.
 */
export function cadastroDoLogin(
  equipe: readonly { id: number; email: string | null; userId: number | null }[],
  userId: number,
  email: unknown,
): number | null {
  const porId = equipe.find((s) => s.userId === userId);
  if (porId) return porId.id;
  const alvo = normalizarEmail(email);
  if (!alvo) return null;
  const porEmail = equipe.filter((s) => s.userId == null && normalizarEmail(s.email) === alvo);
  return porEmail.length === 1 ? porEmail[0]!.id : null;
}

export function normalizarEmail(e: unknown): string {
  return String(e ?? "").trim().toLowerCase();
}

/** "  José  da Silva" e "jose da silva" são o mesmo nome; acento e caixa não contam. */
export function normalizarNome(n: unknown): string {
  return String(n ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Lê o pedido que veio do corpo: id numérico, "novo", "nenhum" ou automático. */
export function lerPedidoDeVinculo(v: unknown): PedidoDeVinculo {
  if (v === "novo" || v === "nenhum") return v;
  if (v === undefined || v === null || v === "" || v === "auto") return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Os cadastros que nenhum login usa: sem e-mail, ou com um e-mail que não é o
 * de ninguém da empresa (um vendedor que saiu, um e-mail digitado errado).
 */
export function cadastrosLivres(equipe: readonly CadastroDaEquipe[], emailsComLogin: ReadonlySet<string>): CadastroDaEquipe[] {
  return equipe.filter((s) => {
    if (s.userId != null) return false; // já é de um login pelo id (issue #5)
    const e = normalizarEmail(s.email);
    return !e || !emailsComLogin.has(e);
  });
}

export function decidirVinculo(o: {
  email: string;
  nome: string;
  papel: string;
  equipe: readonly CadastroDaEquipe[];
  /** E-mails (normalizados) dos OUTROS logins da empresa. */
  emailsComLogin: ReadonlySet<string>;
  pedido: PedidoDeVinculo;
  /** Lugares na Equipe que o plano cobre (null = sem limite) e quantos estão em uso. */
  limite: number | null;
  usados: number;
}): DecisaoDeVinculo {
  const email = normalizarEmail(o.email);
  const mesmoEmail = email ? o.equipe.find((s) => normalizarEmail(s.email) === email) : undefined;
  if (mesmoEmail) return { acao: "ja-ligado", sellerId: mesmoEmail.id };
  if (o.pedido === "nenhum") return { acao: "nada" };

  const livres = cadastrosLivres(o.equipe, o.emailsComLogin);
  if (typeof o.pedido === "number") {
    const alvo = o.equipe.find((s) => s.id === o.pedido);
    if (!alvo) return { acao: "recusar", motivo: "Esse cadastro não existe na Equipe desta empresa." };
    if (!livres.some((s) => s.id === alvo.id)) {
      return { acao: "recusar", motivo: "Esse cadastro da Equipe já está ligado ao login de outra pessoa." };
    }
    return { acao: "ligar", sellerId: alvo.id };
  }

  if (o.pedido === null) {
    // Automático só para VENDEDOR: é ele que precisa do vínculo para trabalhar.
    // Gestor e diretor veem a operação inteira; entram na Equipe só se alguém
    // pedir (porque também vendem, por exemplo).
    if (o.papel !== "vendedor") return { acao: "nada" };
    const nome = normalizarNome(o.nome);
    const mesmoNome = nome ? livres.filter((s) => normalizarNome(s.name) === nome) : [];
    if (mesmoNome.length === 1) return { acao: "ligar", sellerId: mesmoNome[0].id };
    if (mesmoNome.length > 1) return { acao: "escolher", candidatos: mesmoNome.map((s) => s.id) };
  }

  // "novo", ou automático sem cadastro parecido: um cadastro novo — se o
  // plano tiver lugar. Os lugares contam cadastros da Equipe (plano.ts).
  if (o.limite !== null && o.usados >= o.limite) return { acao: "sem-lugar", limite: o.limite, usados: o.usados };
  return { acao: "criar" };
}

/** O cargo que aparece na Equipe para um cadastro criado junto com o login. */
export function cargoNaEquipe(papel: string): string {
  if (papel === "gestor") return "Gestor";
  if (papel === "diretor") return "Diretor";
  if (papel === "diretor_financeiro") return "Diretor Financeiro";
  return "Vendedor";
}

/**
 * O login do cadastro depois de editar o e-mail na Equipe (revisão do PR #18):
 * o vínculo feito pelo id não se desfaz só porque o e-mail mudou. Troca só
 * quando o e-mail novo aponta para um único login livre; desliga só com o
 * pedido explícito; em qualquer outro caso fica o login que já estava.
 */
export function loginAoEditarEmail(p: { atual: number | null; doEmailNovo: number | null; desligar: boolean }): number | null {
  if (p.desligar) return null;
  if (p.doEmailNovo != null) return p.doEmailNovo;
  return p.atual;
}
