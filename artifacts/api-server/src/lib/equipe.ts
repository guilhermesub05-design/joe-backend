// ─────────────────────────────────────────────────────────────────────────────
// Quem pode mexer no cadastro de quem
//
// O JOE é vendido por licença: o cliente contrata, monta o time dele e não
// deveria precisar te pedir para cadastrar cada vendedor. Então a empresa
// administra a própria equipe — em degraus:
//
//   · o DIRETOR cria e edita diretores, gestores e vendedores da empresa dele;
//   · o GESTOR, quando o diretor lhe dá Usuários & Acessos, cria e edita só
//     VENDEDORES (e o próprio cadastro, sem trocar o papel);
//   · o VENDEDOR não administra ninguém.
//
// E acima de todos, o MASTER ADMIN — o dono da plataforma, que é um só.
//
// CADA EMPRESA É UMA, INCLUSIVE PARA O MASTER ADMIN
//
// A lista de equipe é sempre a da empresa em que se está: a Matriz, quando o
// Master Admin está no portal dele; a do cliente, quando ele entra no portal
// daquele cliente. Antes, o portal do Master Admin era também a "visão da
// plataforma" e mostrava diretores, gestores e vendedores de todas as
// empresas misturados com os dele. Agora a gente de cada cliente aparece só no
// portal do cliente — e é para isso que os portais existem.
//
// Dentro de qualquer empresa o Master Admin não tem trava: cria, edita,
// rebaixa e exclui quem for — até o último diretor de um cliente. Duas coisas
// ele não faz por esta porta, e nenhuma é trava sobre os outros:
//
//   · criar ou promover OUTRO Master Admin. Master Admin é um só; um segundo
//     enxergaria todas as empresas, que é exatamente o que não pode existir;
//   · trocar o PRÓPRIO papel. Rebaixar a si mesmo deixaria a plataforma sem
//     dono, e ninguém mais teria como desfazer.
//
// O QUE PODE DAR MUITO ERRADO AQUI
//
// Cadastro de usuário é a porta de entrada. Errar para o lado aberto não mostra
// dados de um cliente para outro: cria um LOGIN em outro cliente, que é pior,
// porque passa a parecer legítimo para todo o resto do sistema. Então, além do
// óbvio (mesma empresa), há travas menos óbvias para quem é de dentro:
//
//   · Ninguém dá um papel acima do próprio degrau. Um gestor que pudesse criar
//     um diretor criaria, na prática, o próprio acesso de diretor.
//
//   · Ninguém de dentro de uma empresa encosta numa conta de Master Admin, nem
//     para editar o nome — e o 404 não confirma que ela existe.
//
// A permissão do gestor de abrir Usuários & Acessos (o módulo "users") não é
// decidida aqui: depende do perfil e das exceções no banco, e quem confere é a
// rota, antes de chamar esta função. Aqui fica a escada, que é pura.
// ─────────────────────────────────────────────────────────────────────────────

export type Pessoa = {
  id: number;
  papel: string;
  /**
   * Para o ATOR: a empresa em que ele está agora — a dele, ou, para o Master
   * Admin, o portal que ele abriu. Para o ALVO: a empresa a que a pessoa
   * pertence.
   */
  empresa: number | null | undefined;
  /**
   * O Master Admin está dentro do portal de um cliente. Não muda o que ele
   * pode na equipe (ele administra a empresa em que está, seja qual for);
   * fica no tipo porque é a forma como as rotas descrevem o ator.
   */
  visitando?: boolean;
};

export type Veredito = { ok: true } | { ok: false; status: number; motivo: string };

const PAPEIS_QUE_A_DIRETORIA_DA = ["diretor", "diretor_financeiro", "gestor", "vendedor"];
const PAPEIS_QUE_O_GESTOR_DA = ["vendedor"];

/** O degrau do ator: o dono da plataforma, a diretoria, a gestão — ou nenhum. */
function degrau(ator: Pessoa): "master" | "diretoria" | "gestao" | null {
  if (ator.papel === "admin") return "master";
  if (ator.papel === "diretor") return "diretoria";
  if (ator.papel === "gestor") return "gestao";
  return null;
}

/**
 * O ator pode mexer no alvo?
 *
 * `alvo` nulo quer dizer "está criando alguém novo". `papelDesejado` é o papel
 * que a requisição quer gravar — na criação, ou numa TROCA de papel. Quem chama
 * passa null quando o papel não muda: editar o telefone de alguém não é dar a
 * ele o papel que ele já tem.
 *
 * O 404 em vez de 403 quando o alvo é de outra empresa é deliberado: um 403
 * confirmaria que aquele id existe. Numa tela onde se pode variar o id, isso
 * transforma a rota num jeito de descobrir quantos clientes você tem.
 */
export function podeMexerEmUsuario(opts: {
  ator: Pessoa;
  alvo: Pessoa | null;
  papelDesejado?: string | null;
}): Veredito {
  const { ator, alvo } = opts;
  const desejado = opts.papelDesejado ?? null;

  const d = degrau(ator);
  if (!d) {
    return { ok: false, status: 403, motivo: "Só a diretoria da empresa administra os acessos." };
  }

  // Sem empresa resolvida é estado impossível — e, se acontecesse, a
  // comparação "mesma empresa" abaixo passaria a comparar null com null.
  if (!Number.isSafeInteger(ator.empresa as number) || (ator.empresa as number) <= 0) {
    return { ok: false, status: 403, motivo: "Seu login não está vinculado a uma empresa." };
  }

  const podeDar = d === "gestao" ? PAPEIS_QUE_O_GESTOR_DA : PAPEIS_QUE_A_DIRETORIA_DA;
  if (desejado !== null && !podeDar.includes(desejado)) {
    let motivo: string;
    if (d === "gestao") {
      motivo = "Você cria e edita vendedores. Gestores e diretores quem cria é o diretor da empresa.";
    } else if (d === "master") {
      motivo = desejado === "admin"
        ? "Master Admin é um só: você. Dentro de cada empresa, os papéis são Diretor, Gestor e Vendedor."
        : "Os papéis de uma empresa são Diretor, Gestor e Vendedor.";
    } else {
      motivo = "Você pode criar diretores, gestores e vendedores da sua empresa. Master Admin, não.";
    }
    return { ok: false, status: 403, motivo };
  }

  // Criando alguém novo: entra na empresa em que o ator está, e ponto.
  if (!alvo) return { ok: true };

  // Cada empresa é uma — inclusive para o Master Admin: a equipe da Vertex se
  // administra de dentro do portal da Vertex, não da Matriz nem do da Acme.
  if (alvo.empresa !== ator.empresa) {
    return { ok: false, status: 404, motivo: "Usuário não encontrado." };
  }

  if (d === "master") {
    if (alvo.id === ator.id && desejado !== null) {
      return {
        ok: false,
        status: 403,
        motivo: "O seu papel é o de Master Admin, o dono da plataforma: ele não muda por aqui — a plataforma ficaria sem dono.",
      };
    }
    return { ok: true };
  }

  if (alvo.papel === "admin") {
    return { ok: false, status: 404, motivo: "Usuário não encontrado." };
  }

  // O gestor mexe em vendedores e no próprio cadastro. Em outro gestor ou num
  // diretor, não: seria um degrau administrando o próprio degrau, ou o de cima.
  if (d === "gestao" && alvo.papel !== "vendedor" && alvo.id !== ator.id) {
    return { ok: false, status: 403, motivo: "Gestores e diretores quem administra é o diretor da empresa." };
  }
  // E no próprio cadastro ele troca nome e telefone, não o papel: nem para
  // baixo. Um gestor que se rebaixasse por engano perderia a tela onde
  // desfaria o engano.
  if (d === "gestao" && alvo.id === ator.id && desejado !== null) {
    return { ok: false, status: 403, motivo: "O seu papel quem troca é o diretor da empresa." };
  }

  return { ok: true };
}

/**
 * As travas de proteção da empresa valem para quem é de dentro dela — não para
 * o Master Admin.
 *
 * "Não rebaixe nem exclua o último diretor" existe para a empresa não ficar
 * sem quem a administre por dentro, por engano de alguém de lá. O Master Admin
 * é quem resolve esses casos (ele cria outro diretor quando quiser), então a
 * trava não é para ele.
 */
export function protecaoDaEmpresaVale(ator: Pessoa): boolean {
  return ator.papel !== "admin";
}

/**
 * A empresa em que o novo usuário nasce: sempre a empresa em que o ator está.
 *
 * Para o diretor e o gestor, a deles. Para o Master Admin, a do portal aberto:
 * a Matriz, ou o cliente em que ele entrou. O que vier no corpo da requisição
 * é ignorado por todos — aceitar `company_id` seria oferecer um jeito de
 * plantar um login dentro de outra empresa, e cadastrar gente de um cliente
 * a partir da Matriz é justamente a mistura que deixou de existir.
 */
export function empresaDoNovoUsuario(ator: Pessoa, _pedidoNoCorpo?: unknown): number | null {
  return (ator.empresa as number) ?? null;
}
