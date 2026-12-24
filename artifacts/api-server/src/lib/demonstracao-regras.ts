// ─────────────────────────────────────────────────────────────────────────────
// A demonstração sem cadastro — as regras (puras, sem banco: testáveis)
//
// Quem chega pela landing e clica em "Ver a demonstração" entra num JOE de
// verdade, com uma empresa de exemplo só dele (funil cheio, equipe, agenda,
// produtos), sem cadastro. Pode mexer em tudo o que fica DENTRO da empresa de
// exemplo: arrastar negócio, criar contato, montar proposta, lançar no
// financeiro. O que sairia do JOE fica desligado — e-mail, WhatsApp, convite,
// cobrança, arquivo, integração —, porque uma porta aberta sem cadastro vira
// disparador de spam no primeiro robô que a achar.
//
// A REGRA É UMA LISTA DO QUE PODE, NÃO DO QUE NÃO PODE. Uma rota nova que
// mande e-mail nasce barrada na demonstração sem ninguém lembrar dela; a pior
// consequência do esquecimento é o visitante ver "fica desligado" numa tela
// inofensiva — nunca o contrário.
//
// A IA é a vitrine: fica ligada, com um teto por demonstração.
// ─────────────────────────────────────────────────────────────────────────────

export const DEMONSTRACAO = {
  /** Quanto tempo a empresa de exemplo vive (depois a rotina apaga). */
  horas: 4,
  /** Pedidos à IA por demonstração: o JOE AI, o Copilot por texto, a voz… */
  iaPorDemonstracao: 30,
  /** Demonstrações por endereço de internet, por hora. */
  porIpPorHora: 4,
  /** Demonstrações abertas ao mesmo tempo, no total (o teto contra robô). */
  abertasNoMaximo: 150,
} as const;

/**
 * A apresentação ao vivo: o público inteiro no mesmo Wi-Fi abre a demonstração
 * sem esbarrar no teto por rede. Dura algumas horas e aceita um número de pessoas.
 */
export const APRESENTACAO = { horas: [2, 4, 8, 12], pessoas: [30, 60, 100, 150], horasPadrao: 4, pessoasPadrao: 60 } as const;

/** O pedido do Command Center: quantas horas e quantas pessoas (só os valores da tela). */
export function lerApresentacao(corpo: unknown): { ok: true; horas: number; pessoas: number } | { ok: false; erro: string } {
  const b = corpo && typeof corpo === "object" ? (corpo as Record<string, unknown>) : {};
  const horas = b.horas === undefined || b.horas === null || b.horas === "" ? APRESENTACAO.horasPadrao : Number(b.horas);
  const pessoas = b.pessoas === undefined || b.pessoas === null || b.pessoas === "" ? APRESENTACAO.pessoasPadrao : Number(b.pessoas);
  if (!(APRESENTACAO.horas as readonly number[]).includes(horas)) return { ok: false, erro: `Duração: ${APRESENTACAO.horas.join(", ")} horas.` };
  if (!(APRESENTACAO.pessoas as readonly number[]).includes(pessoas)) return { ok: false, erro: `Pessoas: até ${APRESENTACAO.pessoas.join(", ")}.` };
  return { ok: true, horas, pessoas };
}

/** O que o link leva: só letras, números, "-" e "_" (o que sai de randomBytes em base64url). */
export const tokenDaApresentacao = (v: unknown): string | null =>
  typeof v === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(v) ? v : null;

/** Está valendo: não foi encerrada, não venceu e ainda cabe gente. */
export function apresentacaoAberta(a: { expiraEm: Date; encerradaEm: Date | null; usados: number; maximo: number } | null | undefined, agora: Date): boolean {
  return !!a && !a.encerradaEm && a.expiraEm.getTime() > agora.getTime() && a.usados < a.maximo;
}

export const NOME_DA_EMPRESA = "Horizonte Distribuidora (demonstração)";
export const NOME_DO_VISITANTE = "Você (visitante)";

export type Veredito =
  | { tipo: "livre" }
  | { tipo: "ia" }
  | { tipo: "barrado"; acao: string };

const LEITURA = /^(GET|HEAD|OPTIONS)$/i;

// Gasta IA: liberado, contando contra o teto da demonstração.
const IA: readonly RegExp[] = [
  /^\/ai\/chat$/, /^\/support\/ai$/, /^\/agente\/conversar$/,
  /^\/(analisar-lead|chat-comercial|gerar-copy)$/,
  /^\/joe\/tts$/,
  /^\/copilot\/analisar-texto$/,
  /^\/carteira\/radar$/,
  /^\/b2b\/(triagem|analisar-reuniao|redator-estrategico|segmentacao|copy-disparo|trafego-pago|distribuicao-disc)$/,
  /^\/b2b\/gestor\/[a-z-]+$/,
];

// Mexe só dentro da empresa de exemplo: liberado.
const LIVRE: readonly RegExp[] = [
  /^\/logout$/,
  /^\/leads(\/|$)/, /^\/board\//, /^\/contacts(\/|$)/,
  /^\/sellers(\/|$)/, /^\/(vender|atualizar-equipe|sales)$/,
  /^\/meetings(\/|$)/, /^\/products(\/|$)/,
  /^\/financeiro\//, /^\/marketing\//, /^\/cs\//, /^\/carteira\/contas(\/|$)/,
  /^\/notifications\//, /^\/dm(\/|$)/, /^\/chat$/, /^\/audit$/,
  /^\/perfis\//, /^\/users\/\d+\/(permissoes|equipe)$/,
  /^\/objecoes\//,
  /^\/proposals(\/\d+)?$/,
  /^\/copilot\/salvar$/,
  /^\/importar\/(mapa|contatos|negocios)$/,
  /^\/migracao(\/etapas|\/\d+\/(linhas|iniciar|visto|cancelar|retomar))?$/,
  /^\/joe\/memoria\//,
  /^\/b2b\/distribuicao-disc\/aplicar$/,
];

// O nome do que ficou desligado, para a mensagem (a primeira que casar).
const ACOES: ReadonlyArray<[RegExp, string]> = [
  [/^\/(whatsapp|funil)(\/|$)|^\/b2b\/disparo$|^\/agente\/confirmar$/, "o WhatsApp e as mensagens automáticas"],
  [/^\/(inbox|commissions|resumo-semanal)(\/|$)|^\/proposals\/\d+\/email$|^\/settings\/email/, "o envio de e-mails"],
  [/^\/users(\/|$)/, "os convites e as senhas da equipe"],
  [/^\/(plano|cobranca)(\/|$)/, "a assinatura e os pagamentos"],
  [/^\/ia\/recargas(\/|$)/, "a compra de créditos de IA"],
  [/^\/me(\/|$)/, "o seu perfil e a sua senha"],
  [/^\/uploads(\/|$)/, "o envio de arquivos"],
  [/^\/support(\/|$)/, "os chamados do suporte"],
  [/^\/copilot\/vivo(\/|$)/, "o Copilot ao vivo"],
  [/^\/(integrations|migracao)(\/|$)/, "as integrações com outros sistemas"],
  [/^\/settings(\/|$)/, "as configurações da empresa"],
  [/^\/push(\/|$)/, "as notificações no celular"],
  [/^\/admin(\/|$)/, "o painel da plataforma"],
];

/** O caminho como a regra compara: sem consulta, sem barra no fim, minúsculo. */
export function caminhoDaRegra(caminho: string): string {
  const c = String(caminho ?? "").split("?")[0]!.replace(/\/+$/, "").toLowerCase();
  return c || "/";
}

/** O que a demonstração faz com este pedido (o caminho é o de depois do /api). */
export function vereditoDaDemonstracao(metodo: string, caminho: string): Veredito {
  if (LEITURA.test(String(metodo ?? ""))) return { tipo: "livre" };
  const c = caminhoDaRegra(caminho);
  if (IA.some((r) => r.test(c))) return { tipo: "ia" };
  if (LIVRE.some((r) => r.test(c))) return { tipo: "livre" };
  const acao = ACOES.find(([r]) => r.test(c))?.[1] ?? "esta ação";
  return { tipo: "barrado", acao };
}

const CONVITE = "Crie sua conta grátis (14 dias do Pro, sem cartão) para usar de verdade.";

export function mensagemDoBarrado(acao: string): string {
  return `Na demonstração fica desligado: ${acao}. ${CONVITE}`;
}

export function mensagemDaIaEsgotada(teto: number = DEMONSTRACAO.iaPorDemonstracao): string {
  return `A demonstração já usou os ${teto} pedidos à IA que ela tem. Crie sua conta grátis (14 dias do Pro, sem cartão) para continuar conversando com o JOE.`;
}

export const MENSAGEM_CHEIA = "A demonstração está cheia agora. Crie sua conta grátis — leva um minuto e você testa o Pro por 14 dias, sem cartão.";
export const MENSAGEM_MUITAS = "Você abriu várias demonstrações seguidas. Espere um pouco ou crie sua conta grátis (14 dias do Pro, sem cartão).";

/** Até quando a demonstração aberta agora vive. */
export function vencimentoDaDemonstracao(agora: Date, horas: number = DEMONSTRACAO.horas): Date {
  return new Date(agora.getTime() + horas * 3_600_000);
}

/**
 * O e-mail do visitante: um endereço que não existe (o domínio .joe não é de
 * verdade). Ninguém entra com ele, e nada mandado para ele sai do servidor.
 */
export function emailDoVisitante(chave: string): string {
  return `visitante-${String(chave).replace(/[^a-z0-9]/gi, "").slice(0, 16).toLowerCase()}@demonstracao.joe`;
}

/** O segredo que o navegador guarda — só letras e números, como o servidor gera. */
export function chaveValida(v: unknown): string | null {
  return typeof v === "string" && /^[a-f0-9]{32}$/.test(v) ? v : null;
}

/** Os números do funil da demonstração, para o Command Center. */
export function resumoDasDemonstracoes(linhas: ReadonlyArray<{ criadaEm: Date; cadastrouEm: Date | null; acoes: number; apagadaEm: Date | null; expiraEm: Date }>, agora: Date, dias = 7) {
  const desde = agora.getTime() - dias * 86_400_000;
  const janela = linhas.filter((l) => l.criadaEm.getTime() >= desde);
  const cadastros = janela.filter((l) => l.cadastrouEm).length;
  return {
    dias,
    abertas: janela.length,
    mexeram: janela.filter((l) => l.acoes > 0).length,
    cadastros,
    taxa: janela.length ? Math.round((cadastros / janela.length) * 100) : null,
    agora: linhas.filter((l) => !l.apagadaEm && l.expiraEm.getTime() > agora.getTime()).length,
  };
}
