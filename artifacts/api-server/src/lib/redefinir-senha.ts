// ─────────────────────────────────────────────────────────────────────────────
// Redefinir a senha de outra pessoa
//
// Quem pode redefinir a senha de quem é a MESMA regra de editar o cadastro
// (lib/equipe.ts): o admin no portal dele mexe em qualquer um; o gestor, e o
// admin visitando uma empresa, só na equipe daquela empresa e nunca num admin.
// Este arquivo cuida do resto, sem banco, para dar para testar:
//
//   · o que o pedido pode trazer (gerar uma senha provisória ou digitar uma);
//   · a própria senha não se redefine por aqui — ela se troca em "Minha conta",
//     que pede a senha atual. Sem isso, um login deixado aberto num computador
//     bastava para alguém trocar a senha do dono e tomar a conta;
//   · o texto da auditoria, que diz quem fez o quê e NUNCA leva a senha.
//
// A rota (routes/users.ts) grava o hash, derruba as sessões abertas da pessoa
// (quem estava logado com a senha antiga cai na hora) e, se pedido, marca que
// ela precisa criar uma senha própria no próximo acesso.
// ─────────────────────────────────────────────────────────────────────────────

/** A mesma regra do cadastro e de "Minha conta". */
export const SENHA_MINIMA = 6;
/** Acima disso é colagem errada, não senha. */
export const SENHA_MAXIMA = 128;
/** Senha provisória gerada: 12 caracteres sem ambíguos (~70 bits). */
export const TAMANHO_SENHA_GERADA = 12;

export type ModoRedefinicao = "gerar" | "definir";

export type PedidoRedefinicao = {
  modo: ModoRedefinicao;
  /** Só no modo "definir". */
  senha?: string;
  /** A pessoa cria a própria senha no próximo acesso. Padrão: sim. */
  exigirTroca: boolean;
};

export type Leitura = { ok: true; pedido: PedidoRedefinicao } | { ok: false; erro: string };

/** Valida o corpo da requisição. Nada aqui confia no navegador. */
export function lerPedidoDeRedefinicao(corpo: unknown): Leitura {
  const c = (corpo && typeof corpo === "object" ? corpo : {}) as Record<string, unknown>;
  const modo = c.modo === undefined || c.modo === null || c.modo === "" ? "gerar" : c.modo;
  if (modo !== "gerar" && modo !== "definir") return { ok: false, erro: "Escolha gerar uma senha ou digitar uma." };
  const exigirTroca = c.exigirTroca !== false;

  if (modo === "gerar") return { ok: true, pedido: { modo, exigirTroca } };

  if (typeof c.senha !== "string" || !c.senha) return { ok: false, erro: "Digite a senha nova." };
  const senha = c.senha;
  if (senha.trim().length < SENHA_MINIMA) {
    return { ok: false, erro: `A senha precisa de pelo menos ${SENHA_MINIMA} caracteres.` };
  }
  if (senha.length > SENHA_MAXIMA) return { ok: false, erro: `A senha pode ter no máximo ${SENHA_MAXIMA} caracteres.` };
  return { ok: true, pedido: { modo, senha, exigirTroca } };
}

export const MOTIVO_PROPRIA_SENHA = "A sua própria senha você troca em Minha conta → Alterar senha, que pede a senha atual.";

/** Redefinir a própria senha por aqui pularia a prova de que a conta é sua. */
export function ehAPropriaConta(atorId: number, alvoId: number): boolean {
  return atorId === alvoId;
}

/** O texto que vai para audit_logs. Nunca contém a senha. */
export function textoDaAuditoria(o: {
  alvoEmail: string;
  modo: ModoRedefinicao;
  exigirTroca: boolean;
  sessoesEncerradas: number;
}): string {
  const como = o.modo === "gerar" ? "senha provisória gerada pelo sistema" : "senha digitada por quem redefiniu";
  const troca = o.exigirTroca ? "vai criar a própria no próximo acesso" : "sem troca obrigatória";
  const sessoes = o.sessoesEncerradas === 1 ? "1 sessão encerrada" : `${o.sessoesEncerradas} sessões encerradas`;
  return `Senha redefinida: ${o.alvoEmail} (${como}; ${troca}; ${sessoes})`;
}

/** Endereço que entra na mensagem de acesso: só http(s), senão o do próprio servidor. */
export function enderecoDoApp(pedido: unknown, doServidor: string): string {
  const s = typeof pedido === "string" ? pedido.trim() : "";
  return /^https?:\/\/[^\s"'<>]+$/i.test(s) && s.length <= 200 ? s : doServidor;
}
