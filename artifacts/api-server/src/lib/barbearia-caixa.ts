// ───────────────────────────────────────────────────────────
// melhorias-102 — Barbearia Pro, pacote 1, no banco: os produtos do balcão, a
// comanda (aberta no check-in do horário ou para quem chegou sem hora), o Pix pelo
// Asaas da barbearia, o fechamento da comanda no caixa e o fechamento das
// comissões com os vales. As regras estão em barbearia-caixa-regras.ts.
//
// Cada comanda tem a sua trava (pg_advisory_xact_lock): dois cliques em "Fechar"
// lançam no caixa uma vez só. Fechar baixa o estoque (só se tiver), lança a
// receita de cada forma de pagamento, a taxa da maquininha e do Pix, e o repasse
// de cada barbeiro (a pagar) no Financeiro, com a linha na trilha, e conclui o
// horário marcado. O vale em dinheiro sai do caixa na hora; o consumo sai do
// estoque. No fechamento das comissões, os dois abatem o que o barbeiro tem a
// receber, e o resto é pago.
// ───────────────────────────────────────────────────────────
import type { Request } from "express";
import { and, asc, desc, eq, inArray, ne, or, lte, sql } from "drizzle-orm";
import QRCode from "qrcode";
import {
  db, barbeariaProdutosTable, barbeariaComandasTable, barbeariaComandaItensTable, barbeariaPixTable, barbeariaValesTable,
  barbeariaFechamentosTable, barbeariaAgendamentosTable, barbeariaServicosTable, barbeariaBarbeirosTable, meetingsTable,
  finLancamentosTable, type AsaasConta,
} from "@workspace/db";
import { registrarNaTrilha, type Transacao } from "./trilha";
import { reais, decimalDoBanco, lerCentavos } from "./precificacao-regras";
import { dataBr, hojeEmBrasilia } from "./financeiro-regras";
import { calcular, servicoGuardado } from "./barbearia-regras";
import { barbeiroGuardado, precoDoHorario, repasseDoHorario, statusEfetivo, type Barbeiro } from "./barbearia-agenda-regras";
import { ErroDaAgenda, CATEGORIA_DA_BARBEARIA, CATEGORIA_DO_REPASSE, barbeirosDe, perfilDe, servicosDaAgenda, sinalPagoDe } from "./barbearia-agenda";
import { sinalDoAviso } from "./barbearia-sinal"; // melhorias-105
import { assinanteDoTelefone, categoriaDoServico, clubeDaComanda, clubeDoAviso, coberturaNaComanda, registrarVisitas } from "./barbearia-clube"; // melhorias-106
import { cupomNaComanda, descontoNoFechamento, registrarUsoDoCupom } from "./cupons"; // melhorias-109
import { contaAtiva, chamarAsaasDaEmpresa, ligarGanchoDoPix } from "./asaas-empresa";
import { pagamentoDoAsaas } from "./asaas-empresa-regras";
import { notificar } from "./push";
import {
  CLIENTE_AVULSO, FORMAS, MAX_PRECO, MAX_QTD, comandaDaReferencia, comissaoDoProduto, cruzouOMinimo, lerPagamentos, pagaOPix,
  planoDoFechamento, referenciaDaComanda, repassesDaComanda, taxaDoPagamento, type Produto, type TipoDeItem,
} from "./barbearia-caixa-regras";

type Executor = typeof db | Transacao;
const P = barbeariaProdutosTable, C = barbeariaComandasTable, I = barbeariaComandaItensTable, X = barbeariaPixTable;
const V = barbeariaValesTable, F = barbeariaFechamentosTable, A = barbeariaAgendamentosTable, B = barbeariaBarbeirosTable;
const TRAVA_DA_COMANDA = 0x42524343; // "BRCC"
const TRAVA_DO_NUMERO = 0x4252434e; // "BRCN"
const TRAVA_DAS_COMISSOES = 0x42524346; // "BRCF"
/** A mesma trava do horário de lib/barbearia-agenda.ts ("BRBH"): abrir a comanda e concluir o horário não correm juntos. */
const TRAVA_DO_HORARIO = 0x42524248;
export const CATEGORIA_DAS_TAXAS = "Taxas de cartão e Pix";
export const chaveDaReceitaDaComanda = (id: number, n: number): string => `barbearia:comanda:${id}:receita:${n}`;
export const chaveDaTaxaDaComanda = (id: number): string => `barbearia:comanda:${id}:taxa`;
export const chaveDoRepasseDaComanda = (id: number, barbeiro: number): string => `barbearia:comanda:${id}:repasse:${barbeiro}`;
export const chaveDoVale = (id: number): string => `barbearia:vale:${id}`;
const centavosDoBanco = (v: unknown): number => Math.round(Number(v ?? 0) * 100);
const autor = (req: Request) => ({ quem: req.user?.userId ?? null, nome: req.user?.name ?? "Gestão" });

// ── Os produtos do balcão ─────────────────────────────────────────────
export type ProdutoParaTela = {
  id: number; nome: string; tipo: string; preco_centavos: number; custo_centavos: number | null; estoque: number | null;
  estoque_minimo: number; comissao_pontos: number; baixo: boolean; duracao_dias: number | null;
};
const produtoParaTela = (p: typeof P.$inferSelect): ProdutoParaTela => ({
  id: p.id, nome: p.nome, tipo: p.tipo, preco_centavos: p.precoCentavos, custo_centavos: p.custoCentavos, estoque: p.estoque,
  estoque_minimo: p.estoqueMinimo, comissao_pontos: p.comissao, baixo: p.estoque !== null && p.estoque <= p.estoqueMinimo, duracao_dias: p.duracaoDias,
});
export async function produtosDe(dono: number): Promise<ProdutoParaTela[]> {
  const linhas = await db.select().from(P).where(and(eq(P.ownerId, dono), eq(P.ativo, true))).orderBy(asc(P.tipo), asc(P.nome));
  return linhas.map(produtoParaTela);
}
const valoresDoProduto = (p: Produto) => ({
  nome: p.nome, tipo: p.tipo, precoCentavos: p.preco, custoCentavos: p.custo, estoque: p.estoque, estoqueMinimo: p.minimo, comissao: p.comissao,
  duracaoDias: p.duracao,
});
export async function criarProduto(dono: number, p: Produto): Promise<ProdutoParaTela> {
  const [l] = await db.insert(P).values({ ownerId: dono, ...valoresDoProduto(p) }).returning();
  return produtoParaTela(l!);
}
export async function editarProduto(dono: number, id: number, p: Produto): Promise<ProdutoParaTela> {
  const [l] = await db.update(P).set({ ...valoresDoProduto(p), atualizadoEm: new Date() })
    .where(and(eq(P.id, id), eq(P.ownerId, dono), eq(P.ativo, true))).returning();
  if (!l) throw new ErroDaAgenda(404, "Produto não encontrado.");
  return produtoParaTela(l);
}
export async function tirarProduto(dono: number, id: number): Promise<void> {
  const [l] = await db.update(P).set({ ativo: false, atualizadoEm: new Date() }).where(and(eq(P.id, id), eq(P.ownerId, dono), eq(P.ativo, true))).returning({ id: P.id });
  if (!l) throw new ErroDaAgenda(404, "Produto não encontrado.");
}

type AvisoDeEstoque = { nome: string; estoque: number; minimo: number };
async function avisarEstoque(dono: number, avisos: AvisoDeEstoque[]): Promise<void> {
  for (const a of avisos) {
    await notificar({
      empresaId: dono, paraDiretoria: true, tipo: "estoque", titulo: a.estoque <= 0 ? `Acabou: ${a.nome}` : `Estoque baixo: ${a.nome}`,
      mensagem: a.estoque <= 0 ? `“${a.nome}” acabou no estoque da barbearia. Reponha para continuar vendendo.`
        : `Restam ${a.estoque} de “${a.nome}” (o mínimo é ${a.minimo}). Hora de repor.`,
      dados: { aba: "produtos" },
    }).catch(() => undefined);
  }
}

/** Baixa o estoque dos produtos (os que têm controle), na ordem dos ids. Falta: 409, nada baixado. */
async function baixarEstoque(tx: Transacao, dono: number, porProduto: Map<number, number>): Promise<AvisoDeEstoque[]> {
  const ids = [...porProduto.keys()].sort((a, b) => a - b);
  if (!ids.length) return [];
  const linhas = await tx.select().from(P).where(and(eq(P.ownerId, dono), inArray(P.id, ids))).orderBy(asc(P.id)).for("update");
  const avisos: AvisoDeEstoque[] = [];
  for (const p of linhas) {
    const qtd = porProduto.get(p.id) ?? 0;
    if (p.estoque === null || qtd <= 0) continue;
    if (p.estoque < qtd) throw new ErroDaAgenda(409, `Não tem estoque de “${p.nome}”: ${p.estoque === 0 ? "acabou" : `só tem ${p.estoque}`}. Tire da comanda ou atualize o estoque em Produtos e bar.`);
    const depois = p.estoque - qtd;
    await tx.update(P).set({ estoque: depois, atualizadoEm: new Date() }).where(eq(P.id, p.id));
    if (cruzouOMinimo(p.estoque, depois, p.estoqueMinimo)) avisos.push({ nome: p.nome, estoque: depois, minimo: p.estoqueMinimo });
  }
  return avisos;
}

// ── A comanda ─────────────────────────────────────────────────────────
type Comanda = typeof C.$inferSelect;
async function travarComanda(tx: Transacao, dono: number, id: number): Promise<Comanda> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${TRAVA_DA_COMANDA}::int, ${id}::int)`);
  const [c] = await tx.select().from(C).where(and(eq(C.id, id), eq(C.ownerId, dono))).limit(1);
  if (!c) throw new ErroDaAgenda(404, "Comanda não encontrada.");
  return c;
}
function exigeAberta(c: Comanda): void {
  if (c.status === "fechada") throw new ErroDaAgenda(409, `A comanda #${c.numero} já foi fechada e está no caixa.`);
  if (c.status !== "aberta") throw new ErroDaAgenda(409, `A comanda #${c.numero} foi cancelada.`);
}
async function proximoNumero(tx: Transacao, dono: number): Promise<number> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${TRAVA_DO_NUMERO}::int, ${dono}::int)`);
  const [r] = await tx.select({ n: sql<number>`coalesce(max(${C.numero}), 0)::int` }).from(C).where(eq(C.ownerId, dono));
  return (r?.n ?? 0) + 1;
}
async function recalcularTotal(tx: Transacao, id: number): Promise<void> {
  await tx.update(C).set({
    totalCentavos: sql`(SELECT coalesce(sum(${I.totalCentavos}), 0)::int FROM ${I} WHERE ${I.comandaId} = ${id})`, atualizadoEm: new Date(),
  }).where(eq(C.id, id));
}

export type PedidoDeComanda = { agendamentoId: number | null; cliente: string; telefone: string | null; barbeiroId: number | null };
/** Abre a comanda: do horário marcado (com o serviço dele) ou avulsa. Do mesmo horário, devolve a que já está aberta. */
export async function abrirComanda(req: Request, dono: number, o: PedidoDeComanda, hoje = hojeEmBrasilia()): Promise<{ id: number; nova: boolean }> {
  const { nome: quem } = autor(req);
  return db.transaction(async (tx) => {
    if (o.agendamentoId !== null) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${TRAVA_DO_HORARIO}::int, ${o.agendamentoId}::int)`);
      const [l] = await tx.select({ a: A, compromisso: meetingsTable.status }).from(A).leftJoin(meetingsTable, eq(meetingsTable.id, A.meetingId))
        .where(and(eq(A.id, o.agendamentoId), eq(A.ownerId, dono))).limit(1);
      if (!l) throw new ErroDaAgenda(404, "Horário não encontrado.");
      const a = l.a;
      const [ja] = await tx.select({ id: C.id }).from(C).where(and(eq(C.ownerId, dono), eq(C.agendamentoId, a.id), ne(C.status, "cancelada"))).limit(1);
      if (ja) return { id: ja.id, nova: false };
      const st = statusEfetivo(a.status, a.meetingId, l.compromisso ?? null);
      if (st === "cancelado") throw new ErroDaAgenda(409, "Este horário foi cancelado.");
      if (st === "concluido") throw new ErroDaAgenda(409, "Este horário já foi concluído e lançado no caixa.");
      if (st === "faltou") throw new ErroDaAgenda(409, "Este horário está como falta: desfaça a falta antes de abrir a comanda.");
      if (a.data > hoje) throw new ErroDaAgenda(409, `A comanda deste horário abre no dia dele (${dataBr(a.data)}).`);
      const numero = await proximoNumero(tx, dono);
      // melhorias-106: o cliente do clube (pelo WhatsApp): o serviço do horário pode sair pelo clube.
      const assinante = await assinanteDoTelefone(tx, dono, a.clienteTelefone);
      const [c] = await tx.insert(C).values({
        ownerId: dono, numero, data: hoje, agendamentoId: a.id, clienteNome: a.clienteNome, clienteTelefone: a.clienteTelefone,
        barbeiroId: a.barbeiroId, barbeiroNome: a.barbeiroNome, totalCentavos: a.precoCentavos, abertaPorNome: quem, assinanteId: assinante?.id ?? null,
      }).returning({ id: C.id });
      let cob: { coberto: boolean; comissao: number } | null = null;
      if (assinante) {
        const [bb] = await tx.select().from(B).where(eq(B.id, a.barbeiroId)).limit(1);
        cob = await coberturaNaComanda(tx, dono, assinante.id, await categoriaDoServico(tx, dono, a.servicoId), 1, hoje, bb ? barbeiroGuardado(bb.nome, bb.dados).dono : false);
      }
      await tx.insert(I).values({
        ownerId: dono, comandaId: c!.id, tipo: "servico", refId: a.servicoId, nome: a.servicoNome, quantidade: 1,
        precoCentavos: a.precoCentavos, totalCentavos: a.precoCentavos, barbeiroId: a.barbeiroId, barbeiroNome: a.barbeiroNome,
        comissaoCentavos: cob?.coberto ? cob.comissao : a.repasseCentavos, clubeCentavos: cob?.coberto ? a.precoCentavos : 0, criadoPorNome: quem,
      });
      return { id: c!.id, nova: true };
    }
    let barbeiro: { id: number; nome: string } | null = null;
    if (o.barbeiroId !== null) {
      const [b] = await tx.select({ id: B.id, nome: B.nome }).from(B).where(and(eq(B.id, o.barbeiroId), eq(B.ownerId, dono), eq(B.ativo, true))).limit(1);
      if (!b) throw new ErroDaAgenda(404, "Barbeiro não encontrado.");
      barbeiro = b;
    }
    const numero = await proximoNumero(tx, dono);
    const cliente = o.cliente.trim().replace(/\s+/g, " ").slice(0, 80) || CLIENTE_AVULSO;
    const assinante = await assinanteDoTelefone(tx, dono, o.telefone); // melhorias-106
    const [c] = await tx.insert(C).values({
      ownerId: dono, numero, data: hoje, clienteNome: cliente, clienteTelefone: o.telefone,
      barbeiroId: barbeiro?.id ?? null, barbeiroNome: barbeiro?.nome ?? null, abertaPorNome: quem, assinanteId: assinante?.id ?? null,
    }).returning({ id: C.id });
    return { id: c!.id, nova: true };
  });
}

export type PixParaTela = { id: number; valor_centavos: number; status: string; payload: string; imagem: string | null; pago_em: Date | null };
async function pixParaTela(x: typeof X.$inferSelect): Promise<PixParaTela> {
  const imagem = x.status === "aguardando" ? await QRCode.toDataURL(x.payload, { margin: 1, width: 220 }).catch(() => null) : null;
  return { id: x.id, valor_centavos: x.valorCentavos, status: x.status, payload: x.payload, imagem, pago_em: x.pagoEm };
}
export type ItemParaTela = {
  id: number; tipo: string; ref_id: number | null; nome: string; quantidade: number; preco_centavos: number; total_centavos: number;
  barbeiro_id: number | null; barbeiro: string | null; comissao_centavos: number; clube_centavos: number;
};
export type ComandaParaTela = {
  id: number; numero: number; data: string; status: string; cliente: string; telefone: string | null; barbeiro_id: number | null;
  barbeiro: string | null; agendamento_id: number | null; itens: ItemParaTela[]; total_centavos: number; caixinha_centavos: number;
  caixinha_barbeiro_id: number | null; pix: PixParaTela[]; pagamentos: unknown; aberta_em: Date; fechada_em: Date | null;
  aberta_por: string | null; fechada_por: string | null;
  /** melhorias-105: o sinal pelo Pix que já caiu (conta como pago). */
  sinal_centavos: number;
  /** melhorias-106: o que o clube cobre e o assinante (o plano, a situação e as visitas do mês). */
  clube_centavos: number; clube: Awaited<ReturnType<typeof clubeDaComanda>>;
  /** melhorias-109: o cupom aplicado (vale? o motivo) e o desconto que ele dá agora. */
  cupom: Awaited<ReturnType<typeof cupomNaComanda>>; desconto_centavos: number;
};
export async function comandaParaTela(dono: number, id: number): Promise<ComandaParaTela> {
  const [c] = await db.select().from(C).where(and(eq(C.id, id), eq(C.ownerId, dono))).limit(1);
  if (!c) throw new ErroDaAgenda(404, "Comanda não encontrada.");
  const itens = await db.select().from(I).where(and(eq(I.comandaId, id), eq(I.ownerId, dono))).orderBy(asc(I.id));
  const pix = await db.select().from(X).where(and(eq(X.comandaId, id), eq(X.ownerId, dono))).orderBy(asc(X.id));
  const cupom = await cupomNaComanda(db, dono, c); // melhorias-109
  return {
    id: c.id, numero: c.numero, data: c.data, status: c.status, cliente: c.clienteNome, telefone: c.clienteTelefone,
    barbeiro_id: c.barbeiroId, barbeiro: c.barbeiroNome, agendamento_id: c.agendamentoId,
    itens: itens.map((i) => ({
      id: i.id, tipo: i.tipo, ref_id: i.refId, nome: i.nome, quantidade: i.quantidade, preco_centavos: i.precoCentavos,
      total_centavos: i.totalCentavos, barbeiro_id: i.barbeiroId, barbeiro: i.barbeiroNome, comissao_centavos: i.comissaoCentavos, clube_centavos: i.clubeCentavos,
    })),
    total_centavos: itens.reduce((t, i) => t + i.totalCentavos, 0), caixinha_centavos: c.caixinhaCentavos, caixinha_barbeiro_id: c.caixinhaBarbeiroId,
    pix: await Promise.all(pix.map(pixParaTela)), pagamentos: c.pagamentos, aberta_em: c.abertaEm, fechada_em: c.fechadaEm,
    aberta_por: c.abertaPorNome, fechada_por: c.fechadaPorNome,
    sinal_centavos: c.agendamentoId !== null ? await sinalPagoDe(db, dono, c.agendamentoId) : 0,
    clube_centavos: itens.reduce((t, i) => t + i.clubeCentavos, 0), clube: await clubeDaComanda(dono, c.assinanteId, c.data),
    cupom, desconto_centavos: cupom?.vale ? cupom.desconto_centavos : 0,
  };
}

/** O que dá para pôr na comanda: os serviços com preço, os produtos e a equipe. */
export async function catalogoDaComanda(dono: number) {
  const [servicos, produtos, equipe, conta, { perfil }] = await Promise.all([
    servicosDaAgenda(dono), produtosDe(dono), barbeirosDe(dono), contaAtiva(dono), perfilDe(dono),
  ]);
  return {
    servicos: servicos.map((s) => ({ id: s.id, nome: s.nome, preco_centavos: s.preco, minutos: s.minutos })),
    produtos, barbeiros: equipe.map((b) => ({ id: b.id, nome: b.barbeiro.nome, dono: b.barbeiro.dono })),
    asaas: !!conta, taxa_pontos: perfil.taxaCartao,
  };
}

export type PedidoDeItem = { tipo: TipoDeItem; refId: number; quantidade: number; barbeiroId: number | null };
export async function adicionarItem(req: Request, dono: number, comandaId: number, o: PedidoDeItem): Promise<void> {
  const { nome: quem } = autor(req);
  if (!Number.isSafeInteger(o.quantidade) || o.quantidade < 1 || o.quantidade > MAX_QTD) throw new ErroDaAgenda(400, `Quantidade: de 1 a ${MAX_QTD}.`);
  await db.transaction(async (tx) => {
    const c = await travarComanda(tx, dono, comandaId);
    exigeAberta(c);
    let barbeiro: { id: number; nome: string; dados: Barbeiro } | null = null;
    if (o.barbeiroId !== null) {
      const [b] = await tx.select().from(B).where(and(eq(B.id, o.barbeiroId), eq(B.ownerId, dono), eq(B.ativo, true))).limit(1);
      if (!b) throw new ErroDaAgenda(404, "Barbeiro não encontrado.");
      barbeiro = { id: b.id, nome: b.nome, dados: barbeiroGuardado(b.nome, b.dados) };
    }
    let item: { tipo: TipoDeItem; refId: number; nome: string; preco: number; comissao: number; clube?: number };
    if (o.tipo === "servico") {
      if (!barbeiro) throw new ErroDaAgenda(400, "Escolha quem fez o serviço.");
      const [s] = await tx.select().from(barbeariaServicosTable)
        .where(and(eq(barbeariaServicosTable.id, o.refId), eq(barbeariaServicosTable.ownerId, dono), eq(barbeariaServicosTable.ativo, true))).limit(1);
      if (!s) throw new ErroDaAgenda(404, "Serviço não encontrado.");
      const { perfil } = await perfilDe(dono, tx);
      const servico = servicoGuardado(s.nome, s.dados);
      const preco = precoDoHorario(servico, calcular(perfil, servico).sugerido);
      if (preco <= 0) throw new ErroDaAgenda(409, `“${servico.nome}” ainda não tem preço: preencha o preço cobrado em Preços.`);
      item = { tipo: "servico", refId: s.id, nome: servico.nome, preco, comissao: repasseDoHorario(perfil, barbeiro.dados, servico, preco) * o.quantidade };
      // melhorias-106: o assinante do clube em dia: o serviço do plano sai pelo clube (o barbeiro, a ficha ou o bolo).
      if (c.assinanteId !== null) {
        const cob = await coberturaNaComanda(tx, dono, c.assinanteId, servico.categoria, o.quantidade, c.data, barbeiro.dados.dono);
        if (cob.coberto) item = { ...item, comissao: cob.comissao, clube: preco * o.quantidade };
      }
    } else {
      const [p] = await tx.select().from(P).where(and(eq(P.id, o.refId), eq(P.ownerId, dono), eq(P.ativo, true))).limit(1);
      if (!p) throw new ErroDaAgenda(404, "Produto não encontrado.");
      if (p.estoque !== null) {
        const [r] = await tx.select({ q: sql<number>`coalesce(sum(${I.quantidade}), 0)::int` }).from(I)
          .where(and(eq(I.comandaId, c.id), eq(I.refId, p.id), ne(I.tipo, "servico")));
        const naComanda = r?.q ?? 0;
        if (p.estoque < naComanda + o.quantidade) {
          throw new ErroDaAgenda(409, p.estoque - naComanda <= 0 ? `“${p.nome}” acabou no estoque.` : `Só tem ${p.estoque - naComanda} de “${p.nome}” no estoque.`);
        }
      }
      item = {
        tipo: p.tipo === "bar" ? "bar" : "produto", refId: p.id, nome: p.nome, preco: p.precoCentavos,
        comissao: comissaoDoProduto(p.precoCentavos, o.quantidade, p.comissao, !barbeiro || barbeiro.dados.dono),
      };
    }
    await tx.insert(I).values({
      ownerId: dono, comandaId: c.id, tipo: item.tipo, refId: item.refId, nome: item.nome, quantidade: o.quantidade,
      precoCentavos: item.preco, totalCentavos: item.preco * o.quantidade, barbeiroId: barbeiro?.id ?? null, barbeiroNome: barbeiro?.nome ?? null,
      comissaoCentavos: item.comissao, clubeCentavos: item.clube ?? 0, criadoPorNome: quem,
    });
    await recalcularTotal(tx, c.id);
  });
}

export async function removerItem(dono: number, comandaId: number, itemId: number): Promise<void> {
  await db.transaction(async (tx) => {
    const c = await travarComanda(tx, dono, comandaId);
    exigeAberta(c);
    const [i] = await tx.delete(I).where(and(eq(I.id, itemId), eq(I.comandaId, c.id), eq(I.ownerId, dono))).returning({ id: I.id });
    if (!i) throw new ErroDaAgenda(404, "Item não encontrado.");
    await recalcularTotal(tx, c.id);
  });
}

// ── O Pix pelo Asaas da barbearia ─────────────────────────────────────
const SEM_ASAAS = "Conecte o Asaas da barbearia (Integrações › Asaas) para gerar o QR Code do Pix aqui. Sem ele, receba o Pix na chave da barbearia e escolha “Pix” ao fechar.";
export async function gerarPix(dono: number, comandaId: number, valor: unknown): Promise<PixParaTela> {
  const centavos = lerCentavos(valor);
  if (centavos === null || Number.isNaN(centavos) || centavos <= 0 || centavos > MAX_PRECO) throw new ErroDaAgenda(400, "Digite o valor do Pix (maior que zero).");
  const conta = await contaAtiva(dono);
  if (!conta) throw new ErroDaAgenda(409, SEM_ASAAS);
  const [c] = await db.select().from(C).where(and(eq(C.id, comandaId), eq(C.ownerId, dono))).limit(1);
  if (!c) throw new ErroDaAgenda(404, "Comanda não encontrada.");
  exigeAberta(c);
  const chaves = await chamarAsaasDaEmpresa<{ data?: { key?: string; status?: string }[] }>(conta, "GET", "/pix/addressKeys?status=ACTIVE&limit=10");
  const chave = (chaves?.data ?? []).find((k) => k?.key && (!k.status || k.status === "ACTIVE"))?.key;
  if (!chave) throw new ErroDaAgenda(409, "A conta do Asaas da barbearia não tem chave Pix ativa. Cadastre uma chave Pix no Asaas e tente de novo.");
  const qr = await chamarAsaasDaEmpresa<{ id?: string; payload?: string }>(conta, "POST", "/pix/qrCodes/static", {
    addressKey: chave, description: `Comanda #${c.numero}`, value: centavos / 100, format: "PAYLOAD", expirationSeconds: 3600,
    allowsMultiplePayments: false, externalReference: referenciaDaComanda(c.id),
  });
  if (!qr?.id || !qr.payload) throw new ErroDaAgenda(502, "O Asaas não devolveu o QR Code do Pix. Tente de novo em instantes.");
  const [x] = await db.insert(X).values({ ownerId: dono, comandaId: c.id, valorCentavos: centavos, qrId: qr.id, payload: qr.payload }).returning();
  return pixParaTela(x!);
}

async function baixarPix(x: typeof X.$inferSelect, pagamentoId: string): Promise<typeof X.$inferSelect> {
  const [feito] = await db.update(X).set({ status: "pago", asaasPagamentoId: pagamentoId, pagoEm: new Date() })
    .where(and(eq(X.id, x.id), eq(X.status, "aguardando"))).returning();
  if (!feito) return (await db.select().from(X).where(eq(X.id, x.id)).limit(1))[0] ?? x;
  const [c] = await db.select().from(C).where(eq(C.id, x.comandaId)).limit(1);
  if (c && c.status !== "aberta") {
    await notificar({
      empresaId: x.ownerId, paraDiretoria: true, tipo: "financeiro", titulo: `Pix recebido na comanda #${c.numero}`,
      mensagem: `Caiu um Pix de ${reais(x.valorCentavos)} na comanda #${c.numero} de ${c.clienteNome}, que já estava ${c.status === "fechada" ? "fechada" : "cancelada"}. Confira o caixa e, se for o caso, devolva pelo Asaas.`,
    }).catch(() => undefined);
  }
  return feito;
}

/** Confere no Asaas se o Pix do QR Code caiu. */
export async function conferirPix(dono: number, comandaId: number, pixId: number): Promise<PixParaTela> {
  const [x] = await db.select().from(X).where(and(eq(X.id, pixId), eq(X.comandaId, comandaId), eq(X.ownerId, dono))).limit(1);
  if (!x) throw new ErroDaAgenda(404, "Pix não encontrado.");
  if (x.status === "pago") return pixParaTela(x);
  const conta = await contaAtiva(dono);
  if (!conta) throw new ErroDaAgenda(409, SEM_ASAAS);
  const lista = await chamarAsaasDaEmpresa<{ data?: unknown[] }>(conta, "GET", `/payments?pixQrCodeId=${encodeURIComponent(x.qrId)}&limit=10`);
  const pago = (lista?.data ?? []).map(pagamentoDoAsaas).find((p) => p && pagaOPix(p, x.valorCentavos));
  return pixParaTela(pago ? await baixarPix(x, pago.id) : x);
}

/** O aviso do Asaas (webhook da conta da barbearia): o Pix de uma comanda caiu. Devolve se o pagamento era de comanda. */
ligarGanchoDoPix(async (conta: AsaasConta, bruto: unknown): Promise<boolean> => {
  if (await sinalDoAviso(conta, bruto)) return true; // melhorias-105: o Pix do sinal de um horário
  if (await clubeDoAviso(conta, bruto)) return true; // melhorias-106: a mensalidade do clube
  const o = (bruto && typeof bruto === "object" ? bruto : {}) as Record<string, unknown>;
  const qrId = typeof o.pixQrCodeId === "string" && o.pixQrCodeId ? o.pixQrCodeId : null;
  const comanda = comandaDaReferencia(o.externalReference);
  if (qrId === null && comanda === null) return false;
  const [x] = await db.select().from(X).where(and(
    eq(X.ownerId, conta.ownerId), eq(X.status, "aguardando"),
    qrId !== null ? eq(X.qrId, qrId) : eq(X.comandaId, comanda!),
  )).orderBy(desc(X.id)).limit(1);
  if (!x) return comanda !== null;
  const doAviso = pagamentoDoAsaas(bruto);
  if (!doAviso) return true;
  // O corpo do aviso não basta: o pagamento é conferido no próprio Asaas.
  const pag = pagamentoDoAsaas(await chamarAsaasDaEmpresa(conta, "GET", `/payments/${encodeURIComponent(doAviso.id)}`));
  if (pag && pagaOPix(pag, x.valorCentavos)) await baixarPix(x, pag.id);
  return true;
});

// ── Fechar e cancelar ─────────────────────────────────────────────────
export type PedidoDeFechamento = { pagamentos: unknown; caixinha: unknown; caixinhaBarbeiroId: number | null };
export async function fecharComanda(req: Request, dono: number, comandaId: number, o: PedidoDeFechamento, hoje = hojeEmBrasilia()): Promise<ComandaParaTela> {
  const { quem, nome } = autor(req);
  const caixinha = lerCentavos(o.caixinha) ?? 0;
  if (Number.isNaN(caixinha) || caixinha < 0 || caixinha > MAX_PRECO) throw new ErroDaAgenda(400, "Caixinha: um valor em reais (ou deixe em branco).");
  let avisos: AvisoDeEstoque[] = [];
  await db.transaction(async (tx) => {
    const c = await travarComanda(tx, dono, comandaId);
    exigeAberta(c);
    const itens = await tx.select().from(I).where(and(eq(I.comandaId, c.id), eq(I.ownerId, dono))).orderBy(asc(I.id));
    if (!itens.length) throw new ErroDaAgenda(409, "A comanda está vazia: adicione o serviço ou o produto antes de fechar.");
    const total = itens.reduce((t, i) => t + i.totalCentavos, 0);

    let caixinhaDe: { barbeiroId: number; nome: string; valor: number } | null = null;
    if (caixinha > 0) {
      const bid = o.caixinhaBarbeiroId ?? c.barbeiroId;
      if (bid === null) throw new ErroDaAgenda(400, "Escolha o barbeiro que fica com a caixinha.");
      const [b] = await tx.select({ id: B.id, nome: B.nome }).from(B).where(and(eq(B.id, bid), eq(B.ownerId, dono))).limit(1);
      if (!b) throw new ErroDaAgenda(404, "Barbeiro da caixinha não encontrado.");
      caixinhaDe = { barbeiroId: b.id, nome: b.nome, valor: caixinha };
    }
    // melhorias-105: o sinal pelo Pix já entrou no caixa quando caiu — os pagamentos cobrem só o resto.
    const sinal = c.agendamentoId !== null ? await sinalPagoDe(tx, dono, c.agendamentoId) : 0;
    // melhorias-106: e o que o clube cobre (a mensalidade já entrou no caixa).
    const clube = itens.reduce((t, i) => t + i.clubeCentavos, 0);
    // melhorias-109: e o cupom, contado agora com os itens desta hora (não valendo mais, sai da comanda).
    const cupom = await descontoNoFechamento(tx, dono, c, hoje);
    const devido = Math.max(0, total + caixinha - sinal - clube - cupom.desconto);
    const semPagamento = devido === 0 && (!Array.isArray(o.pagamentos) || !o.pagamentos.length);
    const lidos = semPagamento ? { ok: true as const, valor: [] } : lerPagamentos(o.pagamentos, devido);
    if (!lidos.ok) throw new ErroDaAgenda(400, lidos.erro);
    const pagamentos = lidos.valor;

    // O Pix pelo Asaas: só o que já caiu, uma vez só, e todo o que caiu entra.
    const pixDaComanda = await tx.select().from(X).where(and(eq(X.comandaId, c.id), eq(X.ownerId, dono)));
    const usados = pagamentos.filter((p) => p.pixId !== null).map((p) => p.pixId!);
    if (new Set(usados).size !== usados.length) throw new ErroDaAgenda(400, "O mesmo Pix entrou duas vezes nos pagamentos.");
    for (const p of pagamentos) {
      if (p.pixId === null) continue;
      const x = pixDaComanda.find((y) => y.id === p.pixId);
      if (!x) throw new ErroDaAgenda(400, "Esse Pix não é desta comanda.");
      if (x.status !== "pago") throw new ErroDaAgenda(409, `O Pix de ${reais(x.valorCentavos)} ainda não caiu. Toque em “Conferir” em instantes.`);
      if (x.valorCentavos !== p.valor) throw new ErroDaAgenda(400, `O Pix que caiu foi de ${reais(x.valorCentavos)}: lance esse valor.`);
    }
    const esquecido = pixDaComanda.find((x) => x.status === "pago" && !usados.includes(x.id));
    if (esquecido) throw new ErroDaAgenda(409, `O Pix de ${reais(esquecido.valorCentavos)} já caiu nesta comanda: ele tem de entrar nos pagamentos.`);

    // O estoque
    const porProduto = new Map<number, number>();
    for (const i of itens) if (i.tipo !== "servico" && i.refId !== null) porProduto.set(i.refId, (porProduto.get(i.refId) ?? 0) + i.quantidade);
    avisos = await baixarEstoque(tx, dono, porProduto);

    // O Financeiro: a receita de cada forma, a taxa e o repasse de cada barbeiro.
    const { perfil } = await perfilDe(dono, tx);
    const titulo = `✂ Comanda #${c.numero} — ${c.clienteNome}`;
    const lancamentos: { tipo: string; id: number; valor_centavos: number; barbeiro_id?: number }[] = [];
    let receitaPrincipal: number | null = null;
    for (const [n, p] of pagamentos.entries()) {
      const forma = `${FORMAS[p.forma]}${p.pixId !== null ? " pelo Asaas" : ""}`;
      const [l] = await tx.insert(finLancamentosTable).values({
        ownerId: dono, tipo: "receita", origem: "manual", descricao: `${titulo} (${forma})`, categoria: CATEGORIA_DA_BARBEARIA,
        valor: decimalDoBanco(p.valor)!, taxa: "0", vencimento: hoje, status: "liquidado", liquidadoEm: hoje, liquidadoPor: quem,
        liquidadoPorNome: nome, criadoPor: quem, criadoPorNome: nome, chave: chaveDaReceitaDaComanda(c.id, n + 1),
      }).returning({ id: finLancamentosTable.id });
      receitaPrincipal ??= l!.id;
      lancamentos.push({ tipo: "receita", id: l!.id, valor_centavos: p.valor });
      await registrarNaTrilha(tx, req, dono, {
        acao: "RECEBIMENTO_CONTA", descricao: `fechou a comanda #${c.numero} de ${c.clienteNome} — ${reais(p.valor)} em ${forma.toLowerCase()}`,
        alvoTipo: "lancamento", alvoId: l!.id, valorCentavos: p.valor,
      });
    }
    const comTaxa: { forma: string; valor_centavos: number; taxa_centavos: number; pix_id: number | null }[] =
      pagamentos.map((p) => ({ forma: p.forma, valor_centavos: p.valor, taxa_centavos: taxaDoPagamento(p, perfil.taxaCartao), pix_id: p.pixId }));
    const taxas = comTaxa.reduce((t, p) => t + p.taxa_centavos, 0);
    if (sinal > 0) comTaxa.unshift({ forma: "sinal", valor_centavos: sinal, taxa_centavos: 0, pix_id: null }); // a receita e a taxa já entraram quando caiu
    if (clube > 0) comTaxa.unshift({ forma: "clube", valor_centavos: clube, taxa_centavos: 0, pix_id: null }); // melhorias-106: pela mensalidade
    if (cupom.desconto > 0) comTaxa.unshift({ forma: "cupom", valor_centavos: cupom.desconto, taxa_centavos: 0, pix_id: null }); // melhorias-109: sai da casa
    if (cupom.id !== null && cupom.desconto > 0) await registrarUsoDoCupom(tx, dono, c, { id: cupom.id, desconto: cupom.desconto }, c.data);
    await registrarVisitas(tx, dono, c, itens, c.data); // a visita é do dia do serviço (o mês do bolo)
    if (taxas > 0) {
      const [l] = await tx.insert(finLancamentosTable).values({
        ownerId: dono, tipo: "despesa", origem: "manual", descricao: `Taxas da maquininha e do Pix — comanda #${c.numero} de ${c.clienteNome}`,
        categoria: CATEGORIA_DAS_TAXAS, valor: decimalDoBanco(taxas)!, taxa: "0", vencimento: hoje, status: "liquidado", liquidadoEm: hoje,
        liquidadoPor: quem, liquidadoPorNome: nome, criadoPor: quem, criadoPorNome: nome, chave: chaveDaTaxaDaComanda(c.id),
      }).returning({ id: finLancamentosTable.id });
      lancamentos.push({ tipo: "taxa", id: l!.id, valor_centavos: taxas });
      await registrarNaTrilha(tx, req, dono, {
        acao: "PAGAMENTO_CONTA", descricao: `lançou as taxas da maquininha e do Pix da comanda #${c.numero} — ${reais(taxas)}`,
        alvoTipo: "lancamento", alvoId: l!.id, valorCentavos: taxas,
      });
    }
    const repasses = repassesDaComanda(itens.map((i) => ({ barbeiroId: i.barbeiroId, barbeiroNome: i.barbeiroNome, comissao: i.comissaoCentavos })), caixinhaDe);
    for (const r of repasses) {
      const partes = [r.comissao ? `comissão ${reais(r.comissao)}` : "", r.caixinha ? `caixinha ${reais(r.caixinha)}` : ""].filter(Boolean).join(" + ");
      const [l] = await tx.insert(finLancamentosTable).values({
        ownerId: dono, tipo: "despesa", origem: "manual", descricao: `Repasse — ${r.nome}: comanda #${c.numero} de ${c.clienteNome} (${partes})`,
        categoria: CATEGORIA_DO_REPASSE, valor: decimalDoBanco(r.total)!, taxa: "0", vencimento: hoje, status: "pendente",
        criadoPor: quem, criadoPorNome: nome, chave: chaveDoRepasseDaComanda(c.id, r.barbeiroId),
      }).returning({ id: finLancamentosTable.id });
      lancamentos.push({ tipo: "repasse", id: l!.id, valor_centavos: r.total, barbeiro_id: r.barbeiroId });
      await registrarNaTrilha(tx, req, dono, {
        acao: "LANCAMENTO_CRIADO", descricao: `lançou o repasse de ${r.nome} — ${reais(r.total)} a pagar (comanda #${c.numero}: ${partes})`,
        alvoTipo: "lancamento", alvoId: l!.id, valorCentavos: r.total,
      });
    }

    // O horário marcado fica concluído (o repasse dele é o da comanda).
    if (c.agendamentoId !== null) {
      const [a] = await tx.select().from(A).where(and(eq(A.id, c.agendamentoId), eq(A.ownerId, dono))).limit(1);
      if (a && a.status === "agendado") {
        await tx.update(A).set({ status: "concluido", receitaId: receitaPrincipal, repasseId: null, atualizadoEm: new Date() }).where(eq(A.id, a.id));
        if (a.meetingId !== null) await tx.update(meetingsTable).set({ status: "concluida" }).where(and(eq(meetingsTable.id, a.meetingId), eq(meetingsTable.ownerId, dono)));
      }
    }
    await tx.update(C).set({
      status: "fechada", totalCentavos: total, caixinhaCentavos: caixinha, caixinhaBarbeiroId: caixinhaDe?.barbeiroId ?? null,
      cupomId: cupom.id, cupomNome: cupom.nome, descontoCentavos: cupom.desconto,
      pagamentos: comTaxa, lancamentos, fechadaPorNome: nome, fechadaEm: new Date(), atualizadoEm: new Date(),
    }).where(eq(C.id, c.id));
  });
  await avisarEstoque(dono, avisos);
  return comandaParaTela(dono, comandaId);
}

export async function cancelarComanda(dono: number, comandaId: number): Promise<ComandaParaTela> {
  await db.transaction(async (tx) => {
    const c = await travarComanda(tx, dono, comandaId);
    exigeAberta(c);
    const [pago] = await tx.select().from(X).where(and(eq(X.comandaId, c.id), eq(X.status, "pago"))).limit(1);
    if (pago) throw new ErroDaAgenda(409, `Já caiu um Pix de ${reais(pago.valorCentavos)} nesta comanda: feche a comanda (ou devolva o Pix pelo Asaas antes de cancelar).`);
    await tx.update(C).set({ status: "cancelada", atualizadoEm: new Date() }).where(eq(C.id, c.id));
  });
  return comandaParaTela(dono, comandaId);
}

// ── As comandas do dia (e as que ficaram abertas de antes) ────────────
export async function comandasDoDia(dono: number, data: string) {
  const linhas = await db.select().from(C)
    .where(and(eq(C.ownerId, dono), or(eq(C.data, data), and(eq(C.status, "aberta"), lte(C.data, data)))))
    .orderBy(desc(C.numero));
  const ids = linhas.map((c) => c.id);
  const contagem = ids.length
    ? await db.select({ comanda: I.comandaId, n: sql<number>`count(*)::int` }).from(I).where(inArray(I.comandaId, ids)).groupBy(I.comandaId)
    : [];
  const n = new Map(contagem.map((x) => [x.comanda, x.n]));
  // melhorias-109: na comanda fechada, o que não entrou em dinheiro (o desconto do cupom e o que o clube cobriu).
  const naoEntrou = (c: (typeof linhas)[number], forma: string) => (Array.isArray(c.pagamentos) ? (c.pagamentos as { forma?: unknown; valor_centavos?: unknown }[]) : [])
    .reduce((t, p) => t + (p.forma === forma ? Number(p.valor_centavos) || 0 : 0), 0);
  const comandas = linhas.map((c) => ({
    id: c.id, numero: c.numero, data: c.data, status: c.status, cliente: c.clienteNome, barbeiro: c.barbeiroNome, agendamento_id: c.agendamentoId,
    itens: n.get(c.id) ?? 0, total_centavos: c.totalCentavos, caixinha_centavos: c.caixinhaCentavos, aberta_em: c.abertaEm, fechada_em: c.fechadaEm,
    desconto_centavos: c.status === "fechada" ? naoEntrou(c, "cupom") : 0, clube_centavos: c.status === "fechada" ? naoEntrou(c, "clube") : 0,
  }));
  const fechadas = comandas.filter((c) => c.status === "fechada" && c.data === data);
  return {
    comandas,
    resumo: {
      abertas: comandas.filter((c) => c.status === "aberta").length,
      fechadas: fechadas.length,
      recebido_centavos: fechadas.reduce((t, c) => t + c.total_centavos + c.caixinha_centavos - c.desconto_centavos - c.clube_centavos, 0),
      caixinhas_centavos: fechadas.reduce((t, c) => t + c.caixinha_centavos, 0),
    },
  };
}

/** A comanda de cada horário (a que não foi cancelada), para a Agenda. */
export async function comandasDosHorarios(dono: number, ids: number[]): Promise<Map<number, { id: number; numero: number; status: string }>> {
  if (!ids.length) return new Map();
  const linhas = await db.select({ id: C.id, numero: C.numero, status: C.status, agendamento: C.agendamentoId }).from(C)
    .where(and(eq(C.ownerId, dono), inArray(C.agendamentoId, ids), ne(C.status, "cancelada")));
  return new Map(linhas.map((l) => [l.agendamento!, { id: l.id, numero: l.numero, status: l.status }]));
}

/** O horário tem comanda aberta? (concluir ou cancelar o horário direto passa pela comanda) */
export async function comandaAbertaDoHorario(exec: Executor, dono: number, agendamentoId: number): Promise<{ numero: number } | null> {
  const [c] = await exec.select({ numero: C.numero }).from(C)
    .where(and(eq(C.ownerId, dono), eq(C.agendamentoId, agendamentoId), eq(C.status, "aberta"))).limit(1);
  return c ?? null;
}

// ── Os vales e o consumo ──────────────────────────────────────────────
export type PedidoDeVale = { barbeiroId: number; tipo: "vale" | "consumo"; valor: unknown; descricao: string; produtoId: number | null; quantidade: number };
export async function lancarVale(req: Request, dono: number, o: PedidoDeVale, hoje = hojeEmBrasilia()): Promise<void> {
  const { quem, nome } = autor(req);
  let avisos: AvisoDeEstoque[] = [];
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${TRAVA_DAS_COMISSOES}::int, ${o.barbeiroId}::int)`);
    const [b] = await tx.select({ id: B.id, nome: B.nome }).from(B).where(and(eq(B.id, o.barbeiroId), eq(B.ownerId, dono), eq(B.ativo, true))).limit(1);
    if (!b) throw new ErroDaAgenda(404, "Barbeiro não encontrado.");
    const descricao = o.descricao.trim().replace(/\s+/g, " ").slice(0, 120);
    if (o.tipo === "vale") {
      const valor = lerCentavos(o.valor);
      if (valor === null || Number.isNaN(valor) || valor <= 0 || valor > MAX_PRECO) throw new ErroDaAgenda(400, "Digite o valor do vale (maior que zero).");
      const [v] = await tx.insert(V).values({
        ownerId: dono, barbeiroId: b.id, barbeiroNome: b.nome, tipo: "vale", descricao: descricao || "Vale (adiantamento)",
        valorCentavos: valor, data: hoje, criadoPorNome: nome,
      }).returning({ id: V.id });
      const [l] = await tx.insert(finLancamentosTable).values({
        ownerId: dono, tipo: "despesa", origem: "manual", descricao: `Vale (adiantamento) — ${b.nome}${descricao ? `: ${descricao}` : ""}`,
        categoria: CATEGORIA_DO_REPASSE, valor: decimalDoBanco(valor)!, taxa: "0", vencimento: hoje, status: "liquidado", liquidadoEm: hoje,
        liquidadoPor: quem, liquidadoPorNome: nome, criadoPor: quem, criadoPorNome: nome, chave: chaveDoVale(v!.id),
      }).returning({ id: finLancamentosTable.id });
      await tx.update(V).set({ lancamentoId: l!.id }).where(eq(V.id, v!.id));
      await registrarNaTrilha(tx, req, dono, {
        acao: "PAGAMENTO_CONTA", descricao: `deu um vale de ${reais(valor)} para ${b.nome} (abate no próximo fechamento das comissões)`,
        alvoTipo: "lancamento", alvoId: l!.id, valorCentavos: valor,
      });
      return;
    }
    if (o.produtoId === null) throw new ErroDaAgenda(400, "Escolha o produto que o barbeiro pegou.");
    if (!Number.isSafeInteger(o.quantidade) || o.quantidade < 1 || o.quantidade > MAX_QTD) throw new ErroDaAgenda(400, `Quantidade: de 1 a ${MAX_QTD}.`);
    const [p] = await tx.select().from(P).where(and(eq(P.id, o.produtoId), eq(P.ownerId, dono), eq(P.ativo, true))).limit(1);
    if (!p) throw new ErroDaAgenda(404, "Produto não encontrado.");
    avisos = await baixarEstoque(tx, dono, new Map([[p.id, o.quantidade]]));
    await tx.insert(V).values({
      ownerId: dono, barbeiroId: b.id, barbeiroNome: b.nome, tipo: "consumo", descricao: `${o.quantidade}× ${p.nome}${descricao ? ` — ${descricao}` : ""}`,
      valorCentavos: p.precoCentavos * o.quantidade, produtoId: p.id, quantidade: o.quantidade, data: hoje, criadoPorNome: nome,
    });
  });
  await avisarEstoque(dono, avisos);
}

/** Apagar um vale ou consumo lançado por engano (antes de ser abatido): o dinheiro volta ao caixa, o produto ao estoque. */
export async function apagarVale(req: Request, dono: number, id: number): Promise<void> {
  await db.transaction(async (tx) => {
    const [v] = await tx.select().from(V).where(and(eq(V.id, id), eq(V.ownerId, dono))).limit(1);
    if (!v) throw new ErroDaAgenda(404, "Vale não encontrado.");
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${TRAVA_DAS_COMISSOES}::int, ${v.barbeiroId}::int)`);
    const [atual] = await tx.select().from(V).where(eq(V.id, v.id)).limit(1);
    if (!atual) throw new ErroDaAgenda(404, "Vale não encontrado.");
    if (atual.abatidoCentavos > 0) throw new ErroDaAgenda(409, "Este lançamento já foi abatido num fechamento das comissões: não dá para apagar.");
    if (atual.tipo === "vale" && atual.lancamentoId !== null) {
      await tx.delete(finLancamentosTable).where(and(eq(finLancamentosTable.id, atual.lancamentoId), eq(finLancamentosTable.ownerId, dono)));
      await registrarNaTrilha(tx, req, dono, {
        acao: "LANCAMENTO_EXCLUIDO", descricao: `apagou o vale de ${reais(atual.valorCentavos)} de ${atual.barbeiroNome} (lançado por engano)`,
        alvoTipo: "lancamento", alvoId: atual.lancamentoId, valorCentavos: atual.valorCentavos,
      });
    }
    if (atual.tipo === "consumo" && atual.produtoId !== null && atual.quantidade) {
      await tx.update(P).set({ estoque: sql`${P.estoque} + ${atual.quantidade}`, atualizadoEm: new Date() })
        .where(and(eq(P.id, atual.produtoId), eq(P.ownerId, dono), sql`${P.estoque} IS NOT NULL`));
    }
    await tx.delete(V).where(eq(V.id, atual.id));
  });
}

// ── As comissões de cada barbeiro e o fechamento ──────────────────────
type RepassePendente = { id: number; valor: number; data: string; descricao: string };
async function repassesPendentes(exec: Executor, dono: number, barbeiroId: number): Promise<RepassePendente[]> {
  const r = await exec.execute(sql`
    SELECT DISTINCT l.id, l.valor, l.vencimento, l.descricao FROM fin_lancamentos l
    WHERE l.owner_id = ${dono} AND l.tipo = 'despesa' AND l.status = 'pendente' AND (
      l.id IN (SELECT a.repasse_id FROM barbearia_agendamentos a WHERE a.owner_id = ${dono} AND a.barbeiro_id = ${barbeiroId} AND a.repasse_id IS NOT NULL)
      OR l.chave LIKE ${`barbearia:comanda:%:repasse:${barbeiroId}`}
      OR l.chave LIKE ${`barbearia:clube:%:repasse:${barbeiroId}`}
    )
    ORDER BY l.vencimento, l.id`);
  return (r.rows as { id: number; valor: unknown; vencimento: unknown; descricao: string }[]).map((x) => ({
    id: Number(x.id), valor: centavosDoBanco(x.valor), data: String(x.vencimento).slice(0, 10), descricao: x.descricao,
  }));
}
async function descontosEmAberto(exec: Executor, dono: number, barbeiroId: number) {
  return exec.select().from(V)
    .where(and(eq(V.ownerId, dono), eq(V.barbeiroId, barbeiroId), sql`${V.valorCentavos} > ${V.abatidoCentavos}`))
    .orderBy(asc(V.data), asc(V.id));
}

export async function comissoesDoBarbeiro(dono: number, barbeiroId: number) {
  const [b] = await db.select({ id: B.id, nome: B.nome, ativo: B.ativo }).from(B).where(and(eq(B.id, barbeiroId), eq(B.ownerId, dono))).limit(1);
  if (!b) throw new ErroDaAgenda(404, "Barbeiro não encontrado.");
  const [repasses, descontos, historico] = await Promise.all([
    repassesPendentes(db, dono, b.id), descontosEmAberto(db, dono, b.id),
    db.select().from(F).where(and(eq(F.ownerId, dono), eq(F.barbeiroId, b.id))).orderBy(desc(F.id)).limit(10),
  ]);
  const plano = planoDoFechamento(repasses, descontos.map((d) => ({ id: d.id, aberto: d.valorCentavos - d.abatidoCentavos })));
  return {
    barbeiro: { id: b.id, nome: b.nome },
    repasses: repasses.map((r) => ({ id: r.id, data: r.data, descricao: r.descricao, valor_centavos: r.valor })),
    vales: descontos.map((d) => ({
      id: d.id, tipo: d.tipo, data: d.data, descricao: d.descricao, valor_centavos: d.valorCentavos,
      aberto_centavos: d.valorCentavos - d.abatidoCentavos, pode_apagar: d.abatidoCentavos === 0,
    })),
    resumo: { comissoes_centavos: plano.comissoes, descontos_centavos: plano.descontos, pagar_centavos: plano.pagar, sobra_centavos: plano.sobra },
    historico: historico.map((f) => ({
      id: f.id, em: f.criadoEm, por: f.criadoPorNome, comissoes_centavos: f.comissoesCentavos, descontos_centavos: f.descontosCentavos, pago_centavos: f.pagoCentavos,
    })),
  };
}

/** Fecha as comissões do barbeiro: abate os vales e o consumo e paga o resto (os repasses saem de "a pagar"). */
export async function fecharComissoes(req: Request, dono: number, barbeiroId: number, hoje = hojeEmBrasilia()) {
  const { quem, nome } = autor(req);
  const feito = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${TRAVA_DAS_COMISSOES}::int, ${barbeiroId}::int)`);
    const [b] = await tx.select({ id: B.id, nome: B.nome }).from(B).where(and(eq(B.id, barbeiroId), eq(B.ownerId, dono))).limit(1);
    if (!b) throw new ErroDaAgenda(404, "Barbeiro não encontrado.");
    const repasses = await repassesPendentes(tx, dono, b.id);
    if (!repasses.length) throw new ErroDaAgenda(409, `${b.nome} não tem comissão a receber agora.`);
    const descontos = await descontosEmAberto(tx, dono, b.id);
    const plano = planoDoFechamento(repasses, descontos.map((d) => ({ id: d.id, aberto: d.valorCentavos - d.abatidoCentavos })));
    const detalhes: { repasses: unknown[]; vales: unknown[] } = { repasses: [], vales: [] };
    for (const r of plano.repasses) {
      const orig = repasses.find((x) => x.id === r.id)!;
      detalhes.repasses.push({ id: r.id, descricao: orig.descricao, valor_centavos: orig.valor, abatido_centavos: r.abatido, pago_centavos: r.valor });
      if (r.acao === "abater") {
        await tx.delete(finLancamentosTable).where(and(eq(finLancamentosTable.id, r.id), eq(finLancamentosTable.ownerId, dono), eq(finLancamentosTable.status, "pendente")));
        await tx.update(A).set({ repasseId: null }).where(and(eq(A.ownerId, dono), eq(A.repasseId, r.id)));
        await registrarNaTrilha(tx, req, dono, {
          acao: "LANCAMENTO_EXCLUIDO", descricao: `abateu do vale e do consumo de ${b.nome} o repasse “${orig.descricao}” — ${reais(orig.valor)}`,
          alvoTipo: "lancamento", alvoId: r.id, valorCentavos: orig.valor,
        });
        continue;
      }
      await tx.update(finLancamentosTable).set({
        ...(r.acao === "reduzir" ? { valor: decimalDoBanco(r.valor)!, descricao: `${orig.descricao} — ${reais(r.abatido)} abatidos do vale` } : {}),
        status: "liquidado", liquidadoEm: hoje, liquidadoPor: quem, liquidadoPorNome: nome, updatedAt: new Date(),
      }).where(and(eq(finLancamentosTable.id, r.id), eq(finLancamentosTable.ownerId, dono)));
      await registrarNaTrilha(tx, req, dono, {
        acao: "PAGAMENTO_CONTA",
        descricao: `pagou ${reais(r.valor)} de comissão a ${b.nome} no fechamento${r.abatido ? ` (${reais(r.abatido)} abatidos do vale)` : ""}`,
        alvoTipo: "lancamento", alvoId: r.id, valorCentavos: r.valor,
      });
    }
    const [f] = await tx.insert(F).values({
      ownerId: dono, barbeiroId: b.id, barbeiroNome: b.nome, comissoesCentavos: plano.comissoes, descontosCentavos: plano.descontos,
      pagoCentavos: plano.pagar, detalhes, criadoPorNome: nome,
    }).returning();
    for (const v of plano.vales) {
      const d = descontos.find((x) => x.id === v.id)!;
      detalhes.vales.push({ id: v.id, tipo: d.tipo, descricao: d.descricao, abatido_centavos: v.abatido });
      await tx.update(V).set({ abatidoCentavos: sql`${V.abatidoCentavos} + ${v.abatido}`, fechamentoId: f!.id }).where(eq(V.id, v.id));
    }
    await tx.update(F).set({ detalhes }).where(eq(F.id, f!.id));
    return { ...f!, detalhes };
  });
  return {
    id: feito.id, barbeiro: feito.barbeiroNome, comissoes_centavos: feito.comissoesCentavos, descontos_centavos: feito.descontosCentavos,
    pago_centavos: feito.pagoCentavos, detalhes: feito.detalhes, em: feito.criadoEm,
  };
}
