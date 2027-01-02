// ─────────────────────────────────────────────────────────────────────────────
// As ferramentas do Agente JOE
//
// Cada entrada aqui é uma coisa que o agente sabe FAZER. O modelo lê a
// descrição e o esquema, escolhe qual usar e com quais argumentos; este
// arquivo executa. A permissão não mora aqui — mora em politica.ts, e é
// consultada antes de qualquer execução.
//
// TRÊS REGRAS QUE VALEM PARA TODA FERRAMENTA NOVA
//
//  1. `ownerId` é o primeiro parâmetro do executor e entra em TODA consulta.
//     O modelo nunca escolhe de qual empresa são os dados — quem escolhe é a
//     sessão de quem está conversando. Um id de lead vindo do modelo é sempre
//     tratado como palpite: confere-se a posse antes de tocar na linha.
//     E a posse inclui o ALCANCE da sessão (lib/alcance.ts, em contexto.alcance):
//     o vendedor só alcança os negócios dele, aqui como no Kanban — o agente
//     não pode ser a porta dos fundos para o funil dos colegas.
//
//  2. A descrição é escrita para o MODELO ler, não para documentar o código.
//     Ela é a interface: "quando usar" importa mais que "o que faz". Descrição
//     vaga é a causa nº 1 de agente que escolhe a ferramenta errada.
//
//  3. Resultado grande é CORTADO aqui. Tudo que a ferramenta devolve volta ao
//     modelo como texto e é cobrado como token. Devolver o funil inteiro de
//     uma empresa com 5.000 leads é caro, lento e pior de ler — o agente pede
//     de novo, mais específico, se precisar.
// ─────────────────────────────────────────────────────────────────────────────

import { and, desc, eq, inArray } from "drizzle-orm";
import {
  db,
  leadsTable,
  boardListsTable,
  sellersTable,
  leadHistoryTable,
  proposalsTable,
  meetingsTable,
} from "@workspace/db";
import { moverLeadParaLista } from "../kanban";
import { condDoAlcance, type Alcance } from "../alcance";
import { memoriaDoLead } from "../objecoes-banco";
import { isWppConnected, sendWppText as sendWppTextBruto } from "../whatsapp";
import { comTipoDeEnvio } from "../whatsapp-canal";
import { logger } from "../logger";
import type { Ferramenta, Nivel } from "./politica";
import { TELAS_DO_JOE } from "./voz";
// Issue #6: todo envio deste arquivo é do tipo "agente" (lib/whatsapp-canal.ts).
const sendWppText = (...a: Parameters<typeof sendWppTextBruto>) => comTipoDeEnvio("agente", () => sendWppTextBruto(...a));

import { FERRAMENTAS_DO_NEGOCIO } from "./ferramentas-negocio"; // melhorias-114

/** Quanto cabe numa resposta de ferramenta antes de virar desperdício. */
const LIMITE_LINHAS = 40;

export type Executor = (
  ownerId: number,
  args: Record<string, unknown>,
  contexto: { operador: string; alcance: Alcance; usuarioId?: number | null },
) => Promise<unknown>;

export type FerramentaCompleta = Ferramenta & {
  /** Esquema JSON que o modelo recebe — é ele que guia os argumentos. */
  parametros: Record<string, unknown>;
  executar: Executor;
  /** A frase do cartão do "Enviar" e do "o que eu fiz" (sem ela, cada campo com o seu valor). */
  resumir?: (args: Record<string, unknown>) => string;
};

// ── Ajudantes ───────────────────────────────────────────────────────

function inteiro(v: unknown): number | null {
  const n = typeof v === "number" ? v : parseInt(String(v ?? ""), 10);
  return Number.isInteger(n) ? n : null;
}

function texto(v: unknown, max = 4000): string {
  return String(v ?? "").trim().slice(0, max);
}

/**
 * Confirma que o lead é DESTA empresa — e, para o vendedor, DELE — antes de
 * qualquer coisa.
 *
 * O modelo chuta ids — às vezes por alucinação, às vezes porque o usuário
 * ditou um número errado. Sem esta checagem, um chute que calhasse de existir
 * noutra conta (ou na carteira de um colega) seria executado. Devolve null
 * quando está fora do alcance, e quem chama transforma isso numa resposta
 * clara em vez de um erro cru.
 */
export async function leadDoDono(ownerId: number, leadId: number, alcance: Alcance) {
  const [l] = await db
    .select()
    .from(leadsTable)
    .where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, ownerId), condDoAlcance(alcance, leadsTable.sellerId)));
  return l ?? null;
}

const NAO_ACHEI = (o: string, id: unknown) =>
  ({ erro: `Não existe ${o} com id ${id} ao alcance de quem está conversando. Confira o id — ele pode ser de outra empresa, de outro vendedor ou não existir.` });

// ─────────────────────────────────────────────────────────────────────────────
// O que o agente sabe sobre a PLATAFORMA
//
// A parte mais usada de um assistente dentro de um produto não é executar
// ação — é responder "como eu faço isso aqui?". O vendedor está com o cliente
// no telefone e não vai abrir um manual.
//
// Este guia existe para o agente não inventar. Modelo sem fonte descreve
// telas que não existem e inventa botões, com uma confiança que engana — e
// no dia seguinte o vendedor liga para o suporte dizendo que "o JOE mandou
// clicar num lugar que não tem". Aqui está escrito o que o app realmente tem,
// com o nome que aparece no menu.
//
// Quando você criar uma funcionalidade nova, acrescente-a aqui. É uma linha, e
// é o que impede o assistente de envelhecer em silêncio.
// ─────────────────────────────────────────────────────────────────────────────

type Topico = { area: string; onde: string; oque: string; dicas?: string[] };

const GUIA: Topico[] = [
  {
    area: "Kanban CRM",
    onde: "menu Kanban CRM",
    oque: "O quadro de negócios. Cada card é um negócio; as colunas são as etapas que você mesmo define. Arrastar o card entre colunas muda a etapa. Clicar no card abre a ficha, com dados, timeline, propostas e reuniões.",
    dicas: [
      "Colunas podem ser marcadas como 'Ganho' ou 'Perdido' — é isso que alimenta a taxa de conversão do Analytics.",
      "Ao mover para uma coluna 'Perdido', o app pede o motivo, e é dele que sai o gráfico de Motivos de Perda.",
      "A data de fechamento é gravada na PRIMEIRA vez que o negócio entra numa coluna de ganho; reabrir e fechar de novo não sobrescreve.",
      "Na ficha do negócio, aba Histórico, o card 'Objeções do cliente' guarda o que o cliente levantou (preço, concorrente, timing, decisor...) — vindo das reuniões do Copilot, das notas ou registrado à mão — e se já foi contornado. Uma nota que pareça objeção ('achou caro') vira sugestão de um clique.",
    ],
  },
  {
    area: "Funil de Vendas",
    onde: "menu Funil de Vendas",
    oque: "O atendimento automático de topo de funil pelo WhatsApp. O JOE conversa com o lead, qualifica e entrega para o vendedor quando esquenta. O 'Modo Sombra' mostra a conversa acontecendo e permite assumir a qualquer momento.",
    dicas: [
      "Assumir a conversa ('takeover') para a automação naquele lead — a partir dali quem fala é você.",
      "O Construtor Visual de Funil monta o roteiro em blocos: mensagem, pergunta, condição, espera e nó de IA.",
    ],
  },
  {
    area: "JOE Copilot",
    onde: "menu Copilot",
    oque: "Análise de reunião. Você sobe o áudio (ou cola a transcrição) e o JOE devolve resumo, objeções, sinais de compra, próximos passos e um score. A análise fica salva na timeline do negócio.",
    dicas: [
      "Também existe o acompanhamento ao vivo, que analisa a reunião em blocos enquanto ela acontece.",
      "Cada análise consome uma reunião da cota do plano.",
    ],
  },
  {
    area: "JOE AI",
    onde: "menu JOE AI",
    oque: "O centro de inteligência do app. Na aba JOE fica o Agente — é onde você conversa comigo e eu trabalho no seu CRM. As outras abas trazem segmentação da base, geração de copy, disparo em massa por WhatsApp e análise de tráfego pago.",
    dicas: [
      "É pelo Agente (aba JOE) que dá para pedir análise do funil, mover card, anotar no negócio e escrever mensagem para cliente.",
      "Mensagem para cliente sempre para e espera a confirmação de uma pessoa antes de sair.",
      "O botão 'Nova conversa' esquece o que já foi falado — útil quando o assunto muda por completo.",
      "Módulo do plano Pro.",
    ],
  },
  {
    area: "Analytics",
    onde: "menu Analytics",
    oque: "Os números do comércio: conversão por etapa, ciclo médio de venda, ranking por vendedor, coorte por mês de entrada, gargalo por etapa, ritmo em relação à meta, motivos de perda e origem dos leads.",
    dicas: ["As metas são informadas em Configurações → Metas & Indicadores; deixar em branco faz o app calcular pelos negócios."],
  },
  {
    area: "Propostas e Contratos",
    onde: "menu Propostas",
    oque: "Criação de proposta e contrato ligados ao negócio, com anexos, status e envio por e-mail.",
    dicas: ["Propostas vêm a partir do Essential, sem limite de quantidade."],
  },
  {
    area: "Caixa de Entrada",
    onde: "menu Caixa de entrada",
    oque: "As conversas de WhatsApp da conta, com histórico, mídia e resposta direta pela tela. Também há a caixa de e-mail por IMAP, se configurada.",
    dicas: [
      "Os nomes vêm da sua agenda do WhatsApp. Se aparecerem números crus, existe um botão de ressincronizar contatos.",
      "Cada empresa tem a própria sessão de WhatsApp — uma conta nunca vê a conversa da outra.",
    ],
  },
  {
    area: "Equipe e Comissões",
    onde: "menus Equipe e Produtos",
    oque: "Cadastro de vendedores, metas individuais, ranking e cálculo de comissão por venda. O plano gratuito limita o número de vendedores.",
  },
  {
    area: "Agenda",
    onde: "menu Agenda",
    oque: "Reuniões com lembrete automático por e-mail e WhatsApp para o lead e o vendedor.",
    dicas: ["Ao agendar, dá para desmarcar 'notificar' se você preferir avisar o cliente por conta própria."],
  },
  {
    area: "Integrações",
    onde: "menu Integrações",
    oque: "Conexão do WhatsApp (leitura de QR), HubSpot, Meta Ads, Google Ads e Power BI.",
  },
  {
    area: "Configurações",
    onde: "menu Configurações",
    oque: "Metas, integração de e-mail para envio, chaves de IA e a sua própria assinatura de IA (OpenAI), planos e módulos.",
    dicas: [
      "Só administrador e gestor entram em Configurações.",
      "Segredos salvos nunca são exibidos de volta: o campo mostra a máscara e você cola um novo para trocar.",
    ],
  },
  {
    area: "Planos",
    onde: "menu Planos",
    oque: "Starter (R$ 99: Kanban, contatos, agenda e WhatsApp manual), Essential (R$ 297: JOE AI, propostas, e-mail e equipe), Pro (R$ 497: financeiro, comissões, carteira e marketing) e Scale (R$ 897: Copilot, contratos, CS, marca própria e portal do cliente); ou o Custom, montado por módulo. A tela recomenda o plano a partir do uso real da conta.",
  },
];

// ── Catálogo ────────────────────────────────────────────────────────

export const FERRAMENTAS: FerramentaCompleta[] = [
  {
    nome: "ajuda_plataforma",
    nivel: "leitura" as Nivel,
    descricao: "Consulta o guia do JOE para explicar como uma funcionalidade funciona.",
    parametros: {
      type: "object",
      properties: {
        assunto: {
          type: "string",
          description:
            "Sobre o que o usuário perguntou: kanban, funil, copilot, reunião, analytics, proposta, contrato, whatsapp, caixa de entrada, equipe, comissão, agenda, integração, configuração, plano, cota. Omita para ver o índice das áreas.",
        },
      },
    },
    executar: async (_ownerId, args) => {
      const termo = texto(args.assunto, 60).toLowerCase();
      if (!termo) return { areas: GUIA.map((t) => t.area), dica: "Chame de novo com um assunto para ver o detalhe." };
      const pontua = (t: Topico) =>
        (t.area.toLowerCase().includes(termo) ? 3 : 0) +
        (t.onde.toLowerCase().includes(termo) ? 2 : 0) +
        (t.oque.toLowerCase().includes(termo) ? 1 : 0) +
        ((t.dicas ?? []).some((d) => d.toLowerCase().includes(termo)) ? 1 : 0);
      const achados = GUIA.map((t) => ({ t, p: pontua(t) })).filter((x) => x.p > 0)
        .sort((a, b) => b.p - a.p).slice(0, 3).map((x) => x.t);
      // Nada encontrado devolve o índice, não uma resposta vazia: melhor o
      // agente dizer "não temos isso, temos estas áreas" do que inventar.
      return achados.length
        ? { topicos: achados }
        : {
            aviso: `O guia não tem nada sobre "${args.assunto}". Não invente: diga ao usuário que essa funcionalidade não existe no JOE ou que você não tem certeza, e ofereça abrir um chamado em Suporte.`,
            areas: GUIA.map((t) => t.area),
          };
    },
  },

  {
    nome: "ler_funil",
    nivel: "leitura" as Nivel,
    descricao: "Lista os negócios do funil, por coluna do Kanban.",
    parametros: {
      type: "object",
      properties: {
        coluna: { type: "string", description: "Filtra por uma coluna específica (título exato). Omita para ver todas." },
        limite: { type: "integer", description: `Quantos negócios trazer (máx. ${LIMITE_LINHAS}).` },
      },
    },
    executar: async (ownerId, args, ctx) => {
      const listas = await db
        .select({ id: boardListsTable.id, titulo: boardListsTable.title, ganho: boardListsTable.isWon, perdido: boardListsTable.isLost })
        .from(boardListsTable)
        .where(eq(boardListsTable.ownerId, ownerId))
        .orderBy(boardListsTable.position);

      const alvo = texto(args.coluna);
      const filtradas = alvo ? listas.filter((l) => l.titulo.toLowerCase() === alvo.toLowerCase()) : listas;
      if (alvo && filtradas.length === 0) {
        return { erro: `Não existe a coluna "${alvo}". As colunas desta conta são: ${listas.map((l) => l.titulo).join(", ")}.` };
      }

      const limite = Math.min(inteiro(args.limite) ?? LIMITE_LINHAS, LIMITE_LINHAS);
      const leads = await db
        .select({
          id: leadsTable.id, nome: leadsTable.nome, empresa: leadsTable.empresa,
          valor: leadsTable.valor, listId: leadsTable.listId, score: leadsTable.score,
          atualizadoEm: leadsTable.updatedAt,
        })
        .from(leadsTable)
        .where(and(eq(leadsTable.ownerId, ownerId), condDoAlcance(ctx.alcance, leadsTable.sellerId)))
        .orderBy(desc(leadsTable.updatedAt))
        .limit(limite * 2);

      const ids = new Set(filtradas.map((l) => l.id));
      const nome = new Map(listas.map((l) => [l.id, l.titulo]));
      const linhas = leads
        .filter((l) => (alvo ? l.listId != null && ids.has(l.listId) : true))
        .slice(0, limite)
        .map((l) => ({
          id: l.id, nome: l.nome, empresa: l.empresa,
          valor: Number(l.valor), score: l.score,
          coluna: l.listId != null ? nome.get(l.listId) ?? "—" : "sem coluna",
          parado_ha_dias: Math.floor((Date.now() - new Date(l.atualizadoEm).getTime()) / 86_400_000),
        }));

      return { colunas: listas.map((l) => l.titulo), total_mostrado: linhas.length, negocios: linhas };
    },
  },

  {
    nome: "ler_lead",
    nivel: "leitura" as Nivel,
    descricao: "Abre a ficha de um negócio: dados, vendedor, propostas, reuniões, as últimas anotações e as objeções que o cliente levantou (com a próxima ação para a que está em aberto).",
    parametros: {
      type: "object",
      properties: { lead_id: { type: "integer", description: "Id do negócio (aparece em ler_funil)." } },
      required: ["lead_id"],
    },
    executar: async (ownerId, args, ctx) => {
      const id = inteiro(args.lead_id);
      if (id === null) return { erro: "lead_id precisa ser um número." };
      const lead = await leadDoDono(ownerId, id, ctx.alcance);
      if (!lead) return NAO_ACHEI("negócio", args.lead_id);

      const [vendedor] = lead.sellerId
        ? await db.select({ nome: sellersTable.name }).from(sellersTable)
            .where(and(eq(sellersTable.id, lead.sellerId), eq(sellersTable.ownerId, ownerId)))
        : [];

      const historico = await db
        .select({ tipo: leadHistoryTable.tipo, titulo: leadHistoryTable.titulo, quando: leadHistoryTable.createdAt })
        .from(leadHistoryTable)
        .where(and(eq(leadHistoryTable.leadId, id), eq(leadHistoryTable.ownerId, ownerId)))
        .orderBy(desc(leadHistoryTable.createdAt))
        .limit(15);

      const propostas = await db
        .select({ id: proposalsTable.id, titulo: proposalsTable.titulo, status: proposalsTable.status, valor: proposalsTable.valor })
        .from(proposalsTable)
        .where(and(eq(proposalsTable.leadId, id), eq(proposalsTable.ownerId, ownerId)))
        .limit(10);

      const reunioes = await db
        .select({ titulo: meetingsTable.titulo, quando: meetingsTable.scheduledAt })
        .from(meetingsTable)
        .where(and(eq(meetingsTable.leadId, id), eq(meetingsTable.ownerId, ownerId)))
        .orderBy(desc(meetingsTable.scheduledAt))
        .limit(5);

      // A memória de objeções (lib/objecoes.ts): o que o cliente levantou, se
      // já foi contornado e a próxima ação — calculada, não opinião do modelo.
      const memoria = await memoriaDoLead(ownerId, id);

      return {
        id: lead.id, nome: lead.nome, empresa: lead.empresa, email: lead.email,
        telefone: lead.telefone, valor: Number(lead.valor), score: lead.score,
        segmento: lead.segmento, origem: lead.origem, decisor: lead.decisor,
        observacoes: lead.obs, vendedor: vendedor?.nome ?? null,
        criado_em: lead.dataCriacao, atualizado_em: lead.updatedAt,
        historico, propostas, reunioes,
        objecoes: memoria.grupos.map((g) => ({
          objecao: g.rotulo, situacao: g.status === "aberta" ? "em aberto" : "contornada", vezes: g.vezes,
          ultima_frase: g.ultima.texto, como_foi_contornada: g.resolucao?.contorno ?? null,
        })),
        proxima_acao_pela_objecao: memoria.acao,
      };
    },
  },

  {
    nome: "buscar_leads",
    nivel: "leitura" as Nivel,
    descricao: "Procura negócios por nome, empresa, e-mail ou telefone. Use antes de agir quando o usuário citar alguém pelo nome.",
    parametros: {
      type: "object",
      properties: { termo: { type: "string", description: "Parte do nome, empresa, e-mail ou telefone." } },
      required: ["termo"],
    },
    executar: async (ownerId, args, ctx) => {
      const termo = texto(args.termo, 80).toLowerCase();
      if (termo.length < 2) return { erro: "Informe ao menos 2 caracteres para buscar." };
      const todos = await db
        .select({ id: leadsTable.id, nome: leadsTable.nome, empresa: leadsTable.empresa,
                  email: leadsTable.email, telefone: leadsTable.telefone, valor: leadsTable.valor })
        .from(leadsTable)
        .where(and(eq(leadsTable.ownerId, ownerId), condDoAlcance(ctx.alcance, leadsTable.sellerId)));
      const so = (v: unknown) => String(v ?? "").toLowerCase();
      // O telefone só entra na busca quando o termo TEM número: um termo só de
      // letras virava "" depois de tirar o que não é dígito, e "".includes("")
      // é sempre verdade — qualquer busca devolvia o funil inteiro.
      const digitos = termo.replace(/\D/g, "");
      const achados = todos
        .filter((l) => so(l.nome).includes(termo) || so(l.empresa).includes(termo) ||
                       so(l.email).includes(termo) || (digitos.length >= 3 && so(l.telefone).replace(/\D/g, "").includes(digitos)))
        .slice(0, LIMITE_LINHAS)
        .map((l) => ({ ...l, valor: Number(l.valor) }));
      return achados.length
        ? { encontrados: achados.length, negocios: achados }
        : { encontrados: 0, aviso: `Nenhum negócio com "${args.termo}" nesta conta.` };
    },
  },

  {
    nome: "anotar_lead",
    nivel: "escrita" as Nivel,
    descricao: "Grava uma anotação na timeline do negócio.",
    parametros: {
      type: "object",
      properties: {
        lead_id: { type: "integer" },
        titulo: { type: "string", description: "Resumo curto, aparece na timeline." },
        texto: { type: "string", description: "O conteúdo da anotação." },
      },
      required: ["lead_id", "titulo"],
    },
    executar: async (ownerId, args, ctx) => {
      const id = inteiro(args.lead_id);
      if (id === null) return { erro: "lead_id precisa ser um número." };
      if (!(await leadDoDono(ownerId, id, ctx.alcance))) return NAO_ACHEI("negócio", args.lead_id);
      const titulo = texto(args.titulo, 120);
      if (!titulo) return { erro: "A anotação precisa de um título." };
      await db.insert(leadHistoryTable).values({
        ownerId, leadId: id, tipo: "nota", titulo,
        descricao: texto(args.texto) || null,
        // Fica explícito na timeline que quem escreveu foi o agente, a pedido
        // de alguém. Anotação sem autoria vira dúvida daqui a um mês.
        operador: `Agente JOE (${ctx.operador})`,
      });
      return { ok: true, mensagem: `Anotação gravada na timeline do negócio ${id}.` };
    },
  },

  {
    nome: "mover_card",
    nivel: "escrita" as Nivel,
    descricao: "Move um negócio para outra coluna do Kanban.",
    parametros: {
      type: "object",
      properties: {
        lead_id: { type: "integer" },
        coluna: { type: "string", description: "Título exato da coluna de destino (use ler_funil para ver as colunas)." },
      },
      required: ["lead_id", "coluna"],
    },
    executar: async (ownerId, args, ctx) => {
      const id = inteiro(args.lead_id);
      if (id === null) return { erro: "lead_id precisa ser um número." };
      if (!(await leadDoDono(ownerId, id, ctx.alcance))) return NAO_ACHEI("negócio", args.lead_id);

      const listas = await db
        .select({ id: boardListsTable.id, titulo: boardListsTable.title, ganho: boardListsTable.isWon, perdido: boardListsTable.isLost })
        .from(boardListsTable).where(eq(boardListsTable.ownerId, ownerId));
      const alvo = texto(args.coluna, 80).toLowerCase();
      const destino = listas.find((l) => l.titulo.toLowerCase() === alvo);
      if (!destino) {
        return { erro: `Não existe a coluna "${args.coluna}". As colunas são: ${listas.filter((l) => !l.ganho && !l.perdido).map((l) => l.titulo).join(", ")}.` };
      }
      // Fechar como ganho ou perdido é na tela do Kanban (com o valor e o Financeiro): o agente não fecha negócio.
      if (destino.ganho || destino.perdido) return { erro: "Fechar como ganho ou perdido é pela tela do Kanban. Eu só movo entre as etapas abertas." };
      const ok = await moverLeadParaLista(ownerId, id, destino.id);
      return ok
        ? { ok: true, mensagem: `Negócio ${id} movido para "${destino.titulo}".` }
        : { erro: "Não consegui mover o negócio. Ele pode ter sido apagado." };
    },
  },

  {
    nome: "atualizar_lead",
    nivel: "escrita" as Nivel,
    descricao: "Altera campos do negócio: valor, telefone, e-mail, decisor, segmento, origem ou observações.",
    parametros: {
      type: "object",
      properties: {
        lead_id: { type: "integer" },
        valor: { type: "number" }, telefone: { type: "string" }, email: { type: "string" },
        decisor: { type: "string" }, segmento: { type: "string" }, origem: { type: "string" },
        obs: { type: "string", description: "Observações sobre o negócio." },
      },
      required: ["lead_id"],
    },
    executar: async (ownerId, args, ctx) => {
      const id = inteiro(args.lead_id);
      if (id === null) return { erro: "lead_id precisa ser um número." };
      if (!(await leadDoDono(ownerId, id, ctx.alcance))) return NAO_ACHEI("negócio", args.lead_id);

      const mudancas: Record<string, unknown> = {};
      if (args.valor !== undefined) mudancas.valor = String(Number(args.valor) || 0);
      for (const c of ["telefone", "email", "decisor", "segmento", "origem", "obs"] as const) {
        if (args[c] !== undefined) mudancas[c] = texto(args[c], 500) || null;
      }
      if (Object.keys(mudancas).length === 0) return { erro: "Informe ao menos um campo para alterar." };

      await db.update(leadsTable).set(mudancas)
        .where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, ownerId), condDoAlcance(ctx.alcance, leadsTable.sellerId)));
      return { ok: true, alterados: Object.keys(mudancas), mensagem: `Negócio ${id} atualizado.` };
    },
  },

  {
    nome: "enviar_whatsapp",
    nivel: "externo" as Nivel,
    descricao: "Envia uma mensagem de WhatsApp para o contato do negócio.",
    parametros: {
      type: "object",
      properties: {
        lead_id: { type: "integer", description: "O número vem do cadastro do negócio — nunca invente um telefone." },
        mensagem: { type: "string", description: "O texto exato que a pessoa vai receber." },
      },
      required: ["lead_id", "mensagem"],
    },
    executar: async (ownerId, args, ctx) => {
      const id = inteiro(args.lead_id);
      if (id === null) return { erro: "lead_id precisa ser um número." };
      const lead = await leadDoDono(ownerId, id, ctx.alcance);
      if (!lead) return NAO_ACHEI("negócio", args.lead_id);

      // O telefone sai do CADASTRO, não dos argumentos do modelo. Deixar o
      // modelo ditar o destinatário seria o jeito mais fácil de mandar a
      // mensagem certa para a pessoa errada.
      const fone = String(lead.telefone ?? "").replace(/\D/g, "");
      if (fone.length < 10) return { erro: `O negócio ${id} não tem telefone válido cadastrado.` };
      const msg = texto(args.mensagem, 3000);
      if (!msg) return { erro: "A mensagem não pode ser vazia." };
      if (!isWppConnected(ownerId)) return { erro: "O WhatsApp desta conta não está conectado. Conecte em Integrações e tente de novo." };

      const msgId = await sendWppText(ownerId, fone, msg);
      await db.insert(leadHistoryTable).values({
        ownerId, leadId: id, tipo: "whatsapp",
        titulo: "WhatsApp enviado pelo Agente JOE",
        descricao: msg, operador: `Agente JOE (${ctx.operador})`,
      });
      logger.info({ ownerId, leadId: id, msgId }, "[agente] WhatsApp enviado");
      return { ok: true, mensagem: `Mensagem enviada para ${lead.nome} (${fone}) e registrada na timeline.` };
    },
  },
  {
    // Não mexe em dado nenhum: devolve o pedido de navegação, que a tela de
    // quem conversa executa (window.joeExecutarComandos, conferindo o acesso).
    nome: "abrir_tela",
    nivel: "leitura" as Nivel,
    descricao:
      "Abre uma tela do JOE no navegador de quem está conversando — o JOE navega sozinho, sem a pessoa tocar no mouse. "
      + "Use quando ela pedir para ver, mostrar ou abrir algo: \"me mostra o funil\", \"abre a agenda\", \"quero ver as propostas\". "
      + "Para abrir a ficha de um negócio, ache-o antes com buscar_leads e passe negocio_id.",
    parametros: {
      type: "object",
      properties: {
        destino: {
          type: "string",
          enum: Object.keys(TELAS_DO_JOE),
          description: "A tela: " + Object.entries(TELAS_DO_JOE).map(([k, v]) => `${k} (${v})`).join("; ") + ".",
        },
        negocio_id: { type: "integer", description: "Opcional: o id do negócio cuja ficha deve abrir (vai para o Kanban)." },
      },
      required: ["destino"],
    },
    executar: async (ownerId, args, contexto) => {
      const destino = texto(args.destino, 30);
      if (!Object.prototype.hasOwnProperty.call(TELAS_DO_JOE, destino)) {
        return { erro: `Tela desconhecida: "${destino}". Use uma destas: ${Object.keys(TELAS_DO_JOE).join(", ")}.` };
      }
      if (args.negocio_id !== undefined && args.negocio_id !== null && args.negocio_id !== "") {
        const id = Number(args.negocio_id);
        const [l] = Number.isSafeInteger(id) && id > 0
          ? await db.select({ id: leadsTable.id, nome: leadsTable.nome }).from(leadsTable)
            .where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, ownerId), condDoAlcance(contexto.alcance, leadsTable.sellerId))).limit(1)
          : [];
        if (!l) return { erro: "Não achei esse negócio (ou ele não é desta pessoa). Busque com buscar_leads antes." };
        return { ok: true, comando: { acao: "abrir_tela", destino: "kanban", negocio: l.id }, aviso: `A ficha de ${l.nome} abre na tela enquanto você fala.` };
      }
      return { ok: true, comando: { acao: "abrir_tela", destino }, aviso: "A tela abre no navegador da pessoa enquanto você fala." };
    },
  },
  // melhorias-114: a barbearia, o financeiro e as propostas (lib/agente/ferramentas-negocio.ts).
  ...FERRAMENTAS_DO_NEGOCIO,
];

/** Só o que a política precisa saber — nome, nível e descrição. */
export const CATALOGO: Ferramenta[] = FERRAMENTAS.map(({ nome, nivel, descricao }) => ({ nome, nivel, descricao }));

export function acharFerramenta(nome: string): FerramentaCompleta | undefined {
  return FERRAMENTAS.find((f) => f.nome === nome);
}
