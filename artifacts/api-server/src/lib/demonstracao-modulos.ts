import { randomBytes } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import {
  db, leadsTable, contactsTable, boardListsTable, sellersTable, productsTable, settingsTable, leadHistoryTable, auditLogsTable,
  proposalsTable, propostaFollowupsTable, csImplantacoesTable, csRegistrosTable, cartContasTable, cartRegistrosTable,
  cartRadarTable, finRecebedoresTable, finLancamentosTable, finTrilhaTable, funilLeadsTable, funilMensagensTable,
  chatMessagesTable, salesTable, meetingsTable, metricSnapshotsTable,
} from "@workspace/db";
import { calcularSplit, reais, dataBr, type LinhaDoSplit } from "./financeiro-regras";
import { GENESE, hashDoRegistro, paraJson, textoLimpo, type AcaoDaTrilha, type ConteudoDoRegistro } from "./trilha-regras";
import { mensagemPadrao } from "./followup-regras";
import { diaBR, horaBR, emBR, noMes, diasAtras, mesAntes, diaDoMes, diaDoMesBR } from "./demonstracao-tempo";

// ─────────────────────────────────────────────────────────────────────────────
// A demonstração com TODAS as telas preenchidas (melhorias-49)
//
// O visitante que abre a demonstração precisa ver cada funcionalidade dando
// resultado, e não "Nenhum…", "R$ 0,00" ou "sem dados ainda". Os dados de
// exemplo do funil (demo.ts) e dos ganhos e anúncios (demonstracao.ts) já
// existiam; aqui entra o resto, coerente entre si: o histórico de cada negócio
// (o Gargalo por etapa e a velocidade de resposta), a atividade, as propostas e
// os contratos (com follow-ups esperando aprovação), a Implantação, a Carteira
// (com o radar), o Financeiro (seis meses, contas a pagar e a receber, um
// recebimento com split) e a trilha da Governança (com os selos encadeados de
// verdade), o funil automático, o War Room, as vendas do Ranking, a agenda
// passada, o perfil DISC da equipe e as metas.
//
// Tudo nasce com o owner_id da empresa de exemplo e sai inteiro com ela no
// vencimento (apagarEmpresa, tabela por tabela — coberto por teste). Nada daqui
// é enviado a ninguém: a demonstração não manda mensagem (demonstracao-regras).
// Nomes, empresas, e-mails (.exemplo.com.br) e documentos são inventados — os
// documentos começam com DEMO e não passam na conta do dígito.
// ─────────────────────────────────────────────────────────────────────────────

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Lead = typeof leadsTable.$inferSelect;

const H = 3_600_000;
const SITE = () => (process.env.APP_URL || "https://joeapp.com.br").replace(/\/+$/, "");
/** Um endereço de documentação (RFC 5737): não é de ninguém. */
const IP_DE_EXEMPLO = "203.0.113.24";
const centavos = (reaisInteiros: number) => Math.round(reaisInteiros * 100);
const dec = (c: number) => (c / 100).toFixed(2);
const slug = (s: string) => s.toLowerCase().normalize("NFD").replace(/[^a-z]/g, "");
const emailDe = (empresa: string) => `contato@${slug(empresa)}.exemplo.com.br`;
/** O mesmo número para a mesma entrada: a demonstração varia de negócio para negócio, mas não de uma abertura para outra. */
const sorte = (i: number, k: number) => (((i + 1) * 9301 + (k + 1) * 49297) % 233280) / 233280;
const antesDe = (t: Date, agora: Date) => new Date(Math.min(t.getTime(), agora.getTime() - 5 * 60_000));

export type PessoaDaDemonstracao = { id: number; nome: string };

/**
 * `visitante`: quem abriu a demonstração. `financeiro`: a diretora financeira de
 * exemplo (um login sem senha conhecida, da mesma empresa), que assina o caixa e a trilha.
 */
export async function semearModulos(tx: Tx, empresa: number, pessoas: { visitante: PessoaDaDemonstracao; financeiro: PessoaDaDemonstracao }, agora: Date): Promise<Record<string, number>> {
  const { visitante, financeiro } = pessoas;
  const FINANCEIRO = financeiro.nome;
  const listas = await tx.select({ id: boardListsTable.id, title: boardListsTable.title, isWon: boardListsTable.isWon, isLost: boardListsTable.isLost })
    .from(boardListsTable).where(eq(boardListsTable.ownerId, empresa)).orderBy(asc(boardListsTable.position), asc(boardListsTable.id));
  const vendedores = await tx.select({ id: sellersTable.id, name: sellersTable.name, commissionRate: sellersTable.commissionRate })
    .from(sellersTable).where(eq(sellersTable.ownerId, empresa)).orderBy(asc(sellersTable.id));
  const produtos = await tx.select({ id: productsTable.id, name: productsTable.name, price: productsTable.price })
    .from(productsTable).where(eq(productsTable.ownerId, empresa)).orderBy(asc(productsTable.id));
  const leads = await tx.select().from(leadsTable).where(eq(leadsTable.ownerId, empresa)).orderBy(asc(leadsTable.id));
  const totais: Record<string, number> = {};

  const ganha = listas.find((l) => l.isWon);
  const perdida = listas.find((l) => l.isLost);
  const abertas = listas.filter((l) => !l.isWon && !l.isLost);
  const nomeDoVendedor = (id: number | null) => vendedores.find((v) => v.id === id)?.name ?? visitante.nome;
  const leadDe = (emp: string): Lead => {
    const l = leads.find((x) => x.empresa === emp);
    if (!l) throw new Error(`[demonstração] negócio de exemplo não encontrado: ${emp}`);
    return l;
  };
  const ganhoEm = (l: Lead) => (l.closedAt ? new Date(l.closedAt) : agora);
  const ehGanho = (l: Lead) => !!ganha && l.listId === ganha.id;

  // ── 0. Os clientes (Contatos) ligados aos negócios: a base não diz mais "Sem negócios" ──
  const contatos = await tx.select({ id: contactsTable.id, empresa: contactsTable.empresa }).from(contactsTable).where(eq(contactsTable.ownerId, empresa));
  const semContato = leads.filter((l) => ehGanho(l) && !contatos.some((c) => c.empresa === l.empresa));
  if (semContato.length) {
    contatos.push(...await tx.insert(contactsTable).values(semContato.map((l, i) => ({
      ownerId: empresa, empresa: l.empresa, nome: l.nome, email: emailDe(l.empresa), telefone: null,
      cargo: ["Diretor", "Gerente de Compras", "Sócio"][i % 3]!, segmento: l.segmento, sellerId: l.sellerId,
    }))).returning({ id: contactsTable.id, empresa: contactsTable.empresa }));
  }
  for (const c of contatos) await tx.update(leadsTable).set({ contactId: c.id }).where(and(eq(leadsTable.ownerId, empresa), eq(leadsTable.empresa, c.empresa)));
  totais.contatos = contatos.length;

  // ── 1. O histórico de cada negócio e a atividade do Dashboard ─────────────
  // Uma linha "estagio" por etapa por onde o negócio passou (é o que o Gargalo
  // por etapa mede) e a primeira resposta algumas horas depois da entrada (a
  // velocidade de resposta). A Proposta é onde mais trava, de propósito: é o
  // gargalo que o relatório deve apontar.
  const PESO = [1, 2, 3.6, 2.4];
  const RESPOSTA_H = [1.2, 2.5, 0.6, 4.1, 1.8, 3.2, 0.9, 2.1, 5.4, 1.5];
  const historico: (typeof leadHistoryTable.$inferInsert)[] = [];
  const movimentos: { lead: Lead; titulo: string; em: Date; operador: string }[] = [];
  leads.forEach((l, i) => {
    const criado = new Date(l.dataCriacao).getTime();
    const operador = nomeDoVendedor(l.sellerId);
    const idx = abertas.findIndex((a) => a.id === l.listId);
    let caminho: string[];
    let fim: number;
    let aberto = false;
    if (ehGanho(l)) { caminho = [...abertas.map((a) => a.title), ganha!.title]; fim = ganhoEm(l).getTime(); }
    else if (perdida && l.listId === perdida.id) { caminho = [...abertas.slice(0, 3).map((a) => a.title), perdida.title]; fim = criado + 0.75 * (agora.getTime() - criado); }
    else if (idx >= 0) { caminho = abertas.slice(0, idx + 1).map((a) => a.title); fim = agora.getTime() - (1 + (i % 5)) * 2 * H; aberto = true; }
    else return;
    if (fim <= criado) fim = criado + Math.max(60_000, (agora.getTime() - criado) * 0.9);
    let t0 = criado + RESPOSTA_H[i % RESPOSTA_H.length]! * H;
    if (t0 >= fim) t0 = criado + (fim - criado) * 0.1;
    const pesos = caminho.map((_, k) => (PESO[Math.min(k, PESO.length - 1)] ?? 1) * (0.7 + 0.6 * sorte(i, k)));
    const ate = (k: number) => pesos.slice(0, k).reduce((s, p) => s + p, 0);
    const total = aberto ? ate(caminho.length) : ate(caminho.length - 1);
    const tempos = caminho.map((_, k) => {
      if (k === 0) return t0;
      if (!aberto && k === caminho.length - 1) return fim;
      return t0 + (fim - t0) * (ate(k) / (total || 1));
    });
    caminho.forEach((titulo, k) => {
      const em = new Date(Math.min(tempos[k]!, agora.getTime() - 60_000));
      historico.push({ ownerId: empresa, leadId: l.id, tipo: "estagio", titulo, operador: k === 0 ? "Sistema" : operador, createdAt: em });
      if (k > 0) movimentos.push({ lead: l, titulo, em, operador });
    });
    const depois = (k: number, min: number) => new Date(Math.min((tempos[k] ?? t0) + min * 60_000, agora.getTime() - 60_000));
    historico.push({
      ownerId: empresa, leadId: l.id, tipo: i % 3 === 0 ? "ligacao" : "whatsapp", titulo: "Primeiro contato",
      descricao: i % 3 === 0 ? "Ligação de apresentação: entendeu o funil e pediu uma demonstração." : "Respondeu no WhatsApp e marcou uma conversa de diagnóstico.",
      operador, createdAt: depois(0, 25),
    });
    const kProposta = caminho.indexOf("Proposta");
    if (kProposta > 0) historico.push({ ownerId: empresa, leadId: l.id, tipo: "proposta", titulo: "Proposta enviada", descricao: `Proposta de ${reais(centavos(Number(l.valor ?? 0)))} enviada por e-mail.`, operador, createdAt: depois(kProposta, 70) });
    const kNeg = caminho.indexOf("Negociação");
    if (kNeg > 0) historico.push({ ownerId: empresa, leadId: l.id, tipo: "reuniao", titulo: "Reunião de negociação", descricao: "Pediu condição de pagamento em 3x e a implantação em duas fases.", operador, createdAt: depois(kNeg, 120) });
    if (ehGanho(l)) historico.push({ ownerId: empresa, leadId: l.id, tipo: "contrato", titulo: "Contrato assinado", descricao: "Assinado pelo link do JOE. Passou para a Implantação.", operador, createdAt: new Date(Math.min(fim + 30 * 60_000, agora.getTime() - 60_000)) });
    if (perdida && l.listId === perdida.id) historico.push({ ownerId: empresa, leadId: l.id, tipo: "nota", titulo: "Negócio perdido", descricao: l.motivoPerda === "preco" ? "Achou o investimento alto para este ano." : l.motivoPerda === "concorrente" ? "Fechou com um concorrente que já usava em outra filial." : "Adiou a decisão.", operador, createdAt: new Date(fim + 15 * 60_000) });
  });
  if (historico.length) await tx.insert(leadHistoryTable).values(historico);
  totais.historico = historico.length;

  // A atividade (Dashboard) e o histórico de disparos (WhatsApp) leem o log de auditoria.
  const recentes = movimentos.filter((m) => m.em.getTime() > agora.getTime() - 12 * 24 * H).sort((a, b) => b.em.getTime() - a.em.getTime()).slice(0, 12);
  const atividade: (typeof auditLogsTable.$inferInsert)[] = recentes.map((m) => ({
    ownerId: empresa, operador: m.operador, evento: "LEAD_MOVIDO", detalhes: `Lead ${m.lead.empresa} (ID ${m.lead.id}) movido para a lista: ${m.titulo}`, timestamp: m.em,
  }));
  for (const l of leads.filter((x) => new Date(x.dataCriacao).getTime() > agora.getTime() - 5 * 24 * H)) {
    atividade.push({ ownerId: empresa, operador: "Sistema", evento: "LEAD_CRIADO", detalhes: `Lead criado: ${l.empresa} (${l.nome}) - Estágio: ${l.estagio}`, timestamp: new Date(l.dataCriacao) });
  }
  const zap = [
    { emp: "Tecelagem Aurora", tpl: "Follow-up", h: 3 }, { emp: "Klein Equipamentos", tpl: "Envio de Proposta", h: 20 },
    { emp: "Rede Bom Preço", tpl: "Follow-up", h: 27 }, { emp: "Bastos Móveis", tpl: "Reativação", h: 50 },
  ];
  for (const z of zap) {
    const l = leads.find((x) => x.empresa === z.emp);
    atividade.push({ ownerId: empresa, operador: nomeDoVendedor(l?.sellerId ?? null), evento: "WHATSAPP_ENVIADO", detalhes: `WhatsApp para ${z.emp} (telefone de exemplo) — Template: ${z.tpl}`, timestamp: new Date(agora.getTime() - z.h * H) });
  }

  // ── 2. Propostas e contratos (com follow-ups esperando aprovação) ─────────
  const CONTEUDO_PROPOSTA = (emp: string, valor: number) => [
    `Proposta para ${emp}`,
    "",
    "Escopo: licenças do JOE para a equipe comercial (CRM, Precificação e Agente de vendas com IA), implantação assistida e treinamento do time.",
    `Investimento: ${reais(centavos(valor))}, em até 3 parcelas.`,
    "Prazo de implantação: 15 dias úteis a partir do kick-off.",
    "",
    "(Proposta de exemplo da demonstração.)",
  ].join("\n");
  const CONTEUDO_CONTRATO = (emp: string) => [
    `Contrato de licença de uso — ${emp}`,
    "",
    "Cláusula 1 — Objeto: a licença de uso do JOE para a equipe comercial do CONTRATANTE, pelo prazo de 12 meses.",
    "Cláusula 2 — Implantação: kick-off em até 7 dias da assinatura; treinamento da equipe incluído.",
    "Cláusula 3 — Pagamento: mensal, por boleto ou Pix, com vencimento no dia 5.",
    "",
    "(Contrato de exemplo da demonstração — sem valor jurídico.)",
  ].join("\n");
  const PROPOSTAS = [
    { emp: "Klein Equipamentos", tipo: "proposta", titulo: "Plano Performance (25 licenças) + Integração com ERP", status: "enviado", criada: 9, aberturas: 4, abertaHa: 3, ultimaHa: 0.3, validade: 12, followups: [{ etapa: 1, status: "aguardando" }] },
    { emp: "Tecelagem Aurora", tipo: "proposta", titulo: "Plano Essencial anual — 12 licenças", status: "enviado", criada: 12, aberturas: 2, abertaHa: 6.5, ultimaHa: 2, validade: 5, followups: [{ etapa: 1, status: "enviado", ha: 4.4 }, { etapa: 2, status: "aguardando" }] },
    { emp: "Pires Hospitalar", tipo: "proposta", titulo: "Plano Essencial + Implantação assistida", status: "enviado", criada: 2, aberturas: 0, validade: 20 },
    { emp: "Lacerda Log", tipo: "proposta", titulo: "Plano Performance — 18 licenças", status: "rascunho", criada: 1 },
    { emp: "Ribeiro & Filhos", tipo: "proposta", titulo: "Plano Performance anual — 40 licenças", status: "aprovado", criada: 45, aberturas: 6, abertaHa: 43, ultimaHa: 36, validade: -15 },
    { emp: "Bastos Móveis", tipo: "proposta", titulo: "Plano Essencial — 8 licenças", status: "rejeitado", criada: 52, aberturas: 3, abertaHa: 50, ultimaHa: 46, validade: -22 },
    { emp: "Ribeiro & Filhos", tipo: "contrato", titulo: "Contrato de licença de uso — 12 meses", status: "aprovado", criada: 35, aberturas: 2, abertaHa: 34, ultimaHa: 33, validade: -20 },
    { emp: "Dantas Materiais", tipo: "contrato", titulo: "Contrato de licença + implantação", status: "aprovado", criada: 50, aberturas: 3, abertaHa: 49, ultimaHa: 48, validade: -30 },
    { emp: "PH Tecnologia", tipo: "contrato", titulo: "Contrato de licença de uso — 12 meses", status: "enviado", criada: 4, aberturas: 1, abertaHa: 2.6, ultimaHa: 2.6, validade: 10, followups: [{ etapa: 1, status: "aguardando" }] },
    { emp: "Castro Embalagens", tipo: "contrato", titulo: "Contrato de licença de uso — 12 meses", status: "rascunho", criada: 0.4 },
  ] as const;
  let nPropostas = 0, nFollowups = 0;
  for (const p of PROPOSTAS) {
    const l = leadDe(p.emp);
    const valor = Number(l.valor ?? 0);
    const criada = new Date(agora.getTime() - p.criada * 24 * H);
    const enviada = p.status !== "rascunho";
    const token = enviada ? randomBytes(18).toString("base64url") : null;
    const aberturas = "aberturas" in p ? p.aberturas : 0;
    const operador = nomeDoVendedor(l.sellerId);
    const [linha] = await tx.insert(proposalsTable).values({
      ownerId: empresa, leadId: l.id, titulo: p.titulo, empresa: p.emp, contato: l.nome, tipo: p.tipo, status: p.status,
      valor: dec(centavos(valor)), validade: "validade" in p ? diaBR(new Date(agora.getTime() + p.validade * 24 * H)) : null,
      conteudo: p.tipo === "contrato" ? CONTEUDO_CONTRATO(p.emp) : CONTEUDO_PROPOSTA(p.emp, valor),
      operador, linkToken: token, aberturas,
      abertaEm: aberturas && "abertaHa" in p ? new Date(agora.getTime() - p.abertaHa * 24 * H) : null,
      ultimaAberturaEm: aberturas && "ultimaHa" in p ? new Date(agora.getTime() - p.ultimaHa * 24 * H) : null,
      avisoAberturaEm: aberturas && "abertaHa" in p ? new Date(agora.getTime() - p.abertaHa * 24 * H) : null,
      createdAt: criada, updatedAt: criada,
    }).returning({ id: proposalsTable.id });
    nPropostas++;
    atividade.push({ ownerId: empresa, operador, evento: "PROPOSTA_CRIADA", detalhes: `${p.tipo === "contrato" ? "Contrato criado" : "Proposta criada"} para ${p.emp}: ${p.titulo}`, timestamp: criada });
    if ("followups" in p && token) {
      for (const f of p.followups) {
        const msg = mensagemPadrao({ etapa: f.etapa, total: 2, canal: "email", contato: l.nome, titulo: p.titulo, link: `${SITE()}/proposta/${token}`, vendedor: operador.replace(/\s*\(exemplo\)$/, ""), validade: "validade" in p ? diaBR(new Date(agora.getTime() + p.validade * 24 * H)) : null });
        const ha = "ha" in f ? f.ha : 0.2;
        await tx.insert(propostaFollowupsTable).values({
          ownerId: empresa, proposalId: linha!.id, etapa: f.etapa, canal: "email", para: emailDe(p.emp), assunto: msg.assunto, mensagem: msg.texto,
          status: f.status, criadoEm: new Date(agora.getTime() - ha * 24 * H - 2 * H),
          ...(f.status === "enviado" ? { decididoEm: new Date(agora.getTime() - ha * 24 * H), decididoPor: operador, enviadoEm: new Date(agora.getTime() - ha * 24 * H) } : {}),
        });
        nFollowups++;
      }
    }
  }
  totais.propostas = nPropostas;
  totais.followups = nFollowups;

  // ── 3. Implantação (CS): cada ganho recente numa fase, com o health score variando ──
  const csDesde = diaBR(diasAtras(agora, 60));
  const CS = [
    { emp: "PH Tecnologia", fase: "kickoff", faseHa: null, kickoff: 2, sentimento: "positivo", contatoHa: 0.4, meu: true },
    { emp: "Castro Embalagens", fase: "kickoff", faseHa: null, kickoff: 1, sentimento: "positivo", contatoHa: 0.6, meu: true },
    { emp: "Duarte Distribuição", fase: "kickoff", faseHa: null, kickoff: null, sentimento: null, contatoHa: null, meu: false },
    { emp: "Moura Agro", fase: "configuracao", faseHa: 9, kickoff: -17, sentimento: "positivo", contatoHa: 3, meu: true },
    { emp: "Ribeiro & Filhos", fase: "treinamento", faseHa: 18, kickoff: -26, sentimento: "neutro", contatoHa: 14, meu: true },
    { emp: "Dantas Materiais", fase: "treinamento", faseHa: 24, kickoff: -40, sentimento: "negativo", contatoHa: 16, meu: false },
    { emp: "Lopes Farma", fase: "adocao", faseHa: null, kickoff: -52, sentimento: "positivo", contatoHa: 5, meu: true },
  ] as const;
  const FASE_NOME: Record<string, string> = { kickoff: "Aguardando Kick-off", treinamento: "Em Treinamento", configuracao: "Em Configuração", adocao: "Adoção Concluída" };
  const csRegistros: (typeof csRegistrosTable.$inferInsert)[] = [];
  for (const c of CS) {
    const l = leads.find((x) => x.empresa === c.emp);
    if (!l || !ehGanho(l)) continue;
    const ganho = ganhoEm(l);
    const concluida = c.fase === "adocao" ? noMes(agora, 0.4) : null;
    const faseDesde = c.fase === "kickoff" ? ganho : concluida ?? new Date(Math.max(ganho.getTime() + H, agora.getTime() - (c.faseHa ?? 1) * 24 * H));
    const contato = c.contatoHa === null ? null : new Date(Math.max(ganho.getTime() + 30 * 60_000, agora.getTime() - c.contatoHa * 24 * H));
    const [imp] = await tx.insert(csImplantacoesTable).values({
      ownerId: empresa, leadId: l.id, cliente: l.empresa, contato: l.nome, valor: dec(centavos(Number(l.valor ?? 0))), vendedorId: l.sellerId,
      responsavelId: c.meu ? visitante.id : null, fase: c.fase, faseDesde,
      kickoffEm: c.kickoff === null ? null : diaBR(new Date(agora.getTime() + c.kickoff * 24 * H)),
      sentimento: c.sentimento, ultimoContatoEm: contato, ganhoEm: ganho, concluidaEm: concluida,
      notas: c.fase === "treinamento" && c.sentimento === "negativo" ? "Equipe do cliente faltou a dois treinamentos; o gestor reclamou da demora. (exemplo)" : null,
      createdAt: ganho, updatedAt: faseDesde,
    }).returning({ id: csImplantacoesTable.id });
    const reg = (tipo: string, texto: string, em: Date, canal: string | null = null, porVisitante = false) =>
      csRegistros.push({ ownerId: empresa, implantacaoId: imp!.id, tipo, canal, texto, userId: porVisitante ? visitante.id : null, userNome: porVisitante ? visitante.nome : nomeDoVendedor(l.sellerId), createdAt: antesDe(em, agora) });
    reg("criada", "Negócio ganho: a implantação começou em Aguardando Kick-off.", ganho);
    if (c.fase !== "kickoff") {
      const kick = new Date(Math.max(ganho.getTime() + 2 * H, faseDesde.getTime() - 10 * 24 * H));
      if (c.fase !== "configuracao") reg("fase", `Fase: ${FASE_NOME.kickoff} → ${FASE_NOME.configuracao}.`, kick, null, c.meu);
      reg("fase", c.fase === "configuracao" ? `Fase: ${FASE_NOME.kickoff} → ${FASE_NOME.configuracao}.` : c.fase === "treinamento" ? `Fase: ${FASE_NOME.configuracao} → ${FASE_NOME.treinamento}.` : `Fase: ${FASE_NOME.treinamento} → ${FASE_NOME.adocao}.`, faseDesde, null, c.meu);
    }
    if (contato) reg("contato", c.sentimento === "negativo" ? "Ligação: o gestor pediu para remarcar o treinamento de novo." : c.fase === "kickoff" ? "Boas-vindas por WhatsApp e kick-off agendado." : "Reunião de acompanhamento: o time já usa o funil todo dia.", contato, c.sentimento === "negativo" ? "ligacao" : c.fase === "kickoff" ? "whatsapp" : "reuniao", c.meu);
    if (c.sentimento) reg("sentimento", `Sentimento: ${c.sentimento}.`, contato ?? ganho, null, c.meu);
  }
  if (csRegistros.length) await tx.insert(csRegistrosTable).values(csRegistros);
  totais.implantacoes = CS.length;

  // ── 4. Carteira: o MRR de cada cliente, a renovação, o churn do mês e o radar ─
  const CARTEIRA: Record<string, { mrr: number; sentimento: "positivo" | "neutro" | "negativo" | null; contatoHa: number | null; renova?: number; cancelado?: string; nota?: string; upgrade?: number }> = {
    "Ribeiro & Filhos": { mrr: 9600, sentimento: "neutro", contatoHa: 14 },
    "Teixeira Têxtil": { mrr: 5600, sentimento: "positivo", contatoHa: 9, renova: 12, nota: "Quer abrir licenças para a fábrica de Blumenau. (exemplo)" },
    "Moura Agro": { mrr: 4200, sentimento: "positivo", contatoHa: 3 },
    "PH Tecnologia": { mrr: 3800, sentimento: "positivo", contatoHa: 0.4 },
    "Dantas Materiais": { mrr: 3450, sentimento: "negativo", contatoHa: 16 },
    "Lopes Farma": { mrr: 3150, sentimento: "positivo", contatoHa: 5 },
    "Prado Logística": { mrr: 2740, sentimento: "neutro", contatoHa: 41, renova: 25 },
    "Reis Autopeças": { mrr: 2280, sentimento: "positivo", contatoHa: 12, upgrade: 1980 },
    "Duarte Distribuição": { mrr: 2100, sentimento: "positivo", contatoHa: 0.3 },
    "Castro Embalagens": { mrr: 1850, sentimento: "positivo", contatoHa: 0.6 },
    "Melo Cosméticos": { mrr: 1590, sentimento: "negativo", contatoHa: 20, cancelado: "Reduziu a equipe comercial e voltou para a planilha." },
  };
  const contas: { id: number; emp: string }[] = [];
  const cartRegistros: (typeof cartRegistrosTable.$inferInsert)[] = [];
  let mrrAtivo = 0;
  for (const l of leads.filter(ehGanho)) {
    const d = CARTEIRA[l.empresa] ?? { mrr: Math.max(500, Math.round(Number(l.valor ?? 0) / 10 / 10) * 10), sentimento: null, contatoHa: null };
    const ganho = ganhoEm(l);
    const contato = d.contatoHa === null ? null : new Date(Math.max(ganho.getTime() + 20 * 60_000, agora.getTime() - d.contatoHa * 24 * H));
    const cancelado = d.cancelado ? noMes(agora, 0.5) : null;
    if (!d.cancelado) mrrAtivo += centavos(d.mrr);
    const [conta] = await tx.insert(cartContasTable).values({
      ownerId: empresa, leadId: l.id, cliente: l.empresa, contato: l.nome, mrr: dec(centavos(d.mrr)),
      responsavelId: d.contatoHa !== null && d.contatoHa < 15 ? visitante.id : null,
      renovacaoEm: d.renova ? diaBR(new Date(agora.getTime() + d.renova * 24 * H)) : null,
      sentimento: d.sentimento, status: d.cancelado ? "cancelado" : "ativo", canceladoEm: cancelado, motivoCancelamento: d.cancelado ?? null,
      ultimoContatoEm: contato, notas: d.nota ?? null, ganhoEm: ganho, createdAt: ganho, updatedAt: cancelado ?? contato ?? ganho,
    }).returning({ id: cartContasTable.id });
    contas.push({ id: conta!.id, emp: l.empresa });
    const reg = (tipo: string, texto: string, em: Date, canal: string | null = null) =>
      cartRegistros.push({ ownerId: empresa, contaId: conta!.id, tipo, canal, texto, userId: null, userNome: nomeDoVendedor(l.sellerId), createdAt: antesDe(em, agora) });
    reg("criada", "Cliente ganho: entrou na carteira.", ganho);
    if (d.upgrade) reg("mrr", `MRR: ${reais(centavos(d.upgrade))} → ${reais(centavos(d.mrr))} (mais 3 licenças).`, new Date(agora.getTime() - 20 * 24 * H));
    if (contato) reg("contato", d.sentimento === "negativo" ? "Ligação: reclamou do tempo de resposta do suporte." : "Conversa de acompanhamento: usa o JOE todo dia e indicou um parceiro.", contato, d.sentimento === "negativo" ? "ligacao" : "reuniao");
    if (cancelado) reg("status", `Cancelado: ${d.cancelado}`, cancelado);
  }
  if (cartRegistros.length) await tx.insert(cartRegistrosTable).values(cartRegistros);
  const contaDe = (emp: string) => contas.find((c) => c.emp === emp)?.id;
  const item = (emp: string, motivo: string, acao: string) => { const id = contaDe(emp); return id ? [{ conta_id: id, motivo, acao }] : []; };
  await tx.insert(cartRadarTable).values({
    ownerId: empresa, geradoEm: new Date(agora.getTime() - 26 * H), geradoPor: null, geradoPorNome: "JOE (exemplo)", contas: contas.length,
    resultado: {
      resumo: `Carteira saudável no geral: ${reais(mrrAtivo)} de MRR em ${contas.length - 1} clientes ativos. Dois pedem atenção agora (Dantas Materiais e Prado Logística) e três têm espaço claro para crescer.`,
      churn: [
        ...item("Dantas Materiais", "Insatisfeito, 16 dias sem contato e a implantação parada no treinamento.", "Ligar hoje com a gerente de implantação e propor um plano de recuperação de duas semanas."),
        ...item("Prado Logística", "Renova em 25 dias e ninguém fala com ele há mais de um mês.", "Marcar a conversa de renovação esta semana, levando o relatório de uso do time."),
      ],
      upsell: [
        ...item("Teixeira Têxtil", "Satisfeito, renova em 12 dias e quer licenças para a fábrica de Blumenau.", "Renovar já com o upgrade para o Plano Performance e as licenças da fábrica."),
        ...item("Reis Autopeças", "Satisfeito, contato em dia e MRR abaixo da mediana da carteira.", "Oferecer o Motor de Precificação para o time de compras."),
        ...item("Lopes Farma", "Implantação concluída e cliente satisfeito.", "Propor as licenças da filial de Campinas."),
      ],
    },
  });
  totais.carteira = contas.length;

  // ── 5. Financeiro: seis meses de caixa, o mês corrente, um split e a trilha ─
  const { dia } = diaDoMesBR(agora);
  const recebedores = await tx.insert(finRecebedoresTable).values([
    { ownerId: empresa, nome: "Agência Pulso Digital", razaoSocial: "Pulso Digital Marketing Ltda. (exemplo)", documento: "DEMO0001000100", documentoTipo: "cnpj", pixTipo: "email", pixChave: "financeiro@pulsodigital.exemplo.com.br", repassePadrao: "15.00", pixAlteradoEm: new Date(agora.getTime() - 10 * 24 * H), pixAlteradoPorNome: FINANCEIRO, criadoPor: financeiro.id, createdAt: new Date(agora.getTime() - 41 * 24 * H) },
    { ownerId: empresa, nome: "Rafael Martins — representante", razaoSocial: "Rafael Martins Representações (exemplo)", documento: "DEMO0002000100", documentoTipo: "cnpj", pixTipo: "email", pixChave: "rafael@martinsrep.exemplo.com.br", repassePadrao: null, criadoPor: financeiro.id, createdAt: new Date(agora.getTime() - 40 * 24 * H) },
  ]).returning({ id: finRecebedoresTable.id, nome: finRecebedoresTable.nome, documento: finRecebedoresTable.documento });
  const [agencia, rafael] = recebedores as [typeof recebedores[number], typeof recebedores[number]];

  type Lanc = typeof finLancamentosTable.$inferInsert;
  const lanc: Lanc[] = [];
  const base = { ownerId: empresa, origem: "manual", criadoPor: financeiro.id, criadoPorNome: FINANCEIRO } as const;
  const lancar = (tipo: "receita" | "despesa", descricao: string, categoria: string, valorReais: number, vencimento: string, pago: boolean) =>
    lanc.push({ ...base, tipo, descricao, categoria, valor: dec(centavos(valorReais)), vencimento, status: pago ? "liquidado" : "pendente", liquidadoEm: pago ? vencimento : null, liquidadoPor: pago ? financeiro.id : null, liquidadoPorNome: pago ? FINANCEIRO : null });
  for (let j = 5; j >= 1; j--) {
    const ym = mesAntes(agora, j);
    const k = 5 - j;
    lancar("receita", "Mensalidades — clientes da carteira", "Mensalidades", 34000 + k * 1200, diaDoMes(ym, 5), true);
    lancar("receita", "Implantações e treinamentos", "Serviços", [6500, 9700, 3200, 12800, 6500][k]!, diaDoMes(ym, 18), true);
    lancar("despesa", "Folha de pagamento", "Pessoal", 21000, diaDoMes(ym, 5), true);
    lancar("despesa", "Aluguel do escritório", "Estrutura", 4800, diaDoMes(ym, 10), true);
    lancar("despesa", "Ferramentas e softwares", "Estrutura", j >= 3 ? 1190 : 1290, diaDoMes(ym, 8), true);
    lancar("despesa", "Google Ads", "Marketing", 7400 + Math.round(sorte(j, 1) * 600), diaDoMes(ym, 15), true);
    lancar("despesa", "Meta Ads", "Marketing", 3600 + Math.round(sorte(j, 2) * 500), diaDoMes(ym, 20), true);
    lancar("despesa", "Impostos (DAS)", "Impostos", Math.round((34000 + k * 1200) * 0.06), diaDoMes(ym, 20), true);
  }
  const ym0 = mesAntes(agora, 0);
  const noDia = (d: number) => diaDoMes(ym0, d);
  lancar("receita", "Mensalidades — clientes da carteira", "Mensalidades", Math.round(mrrAtivo / 100) - 1850, noDia(5), dia >= 5);
  lancar("receita", "Implantação — PH Tecnologia", "Serviços", 6500, diaBR(noMes(agora, 0.6)), true);
  lancar("receita", "Mensalidade — Castro Embalagens", "Mensalidades", 1850, diaBR(new Date(agora.getTime() + 5 * 24 * H)), false);
  lancar("receita", "Treinamento — Lopes Farma", "Serviços", 3200, dia < 14 ? noDia(14) : diaBR(new Date(agora.getTime() + 6 * 24 * H)), false);
  lancar("receita", "Mensalidade — Prado Logística", "Mensalidades", 2740, diaDoMes(mesAntes(agora, 1), 25), false);
  lancar("despesa", "Folha de pagamento", "Pessoal", 21000, noDia(5), dia >= 5);
  lancar("despesa", "Ferramentas e softwares", "Estrutura", 1290, noDia(8), dia >= 8);
  lancar("despesa", "Aluguel do escritório", "Estrutura", 4800, noDia(10), dia >= 10);
  lancar("despesa", "Google Ads", "Marketing", 7800, noDia(15), dia >= 15);
  lancar("despesa", "Meta Ads", "Marketing", 3900, noDia(20), dia >= 20);
  lancar("despesa", "Impostos (DAS)", "Impostos", 2330, noDia(20), dia >= 20);
  lancar("despesa", "Café e material de escritório", "Estrutura", 380, diaBR(noMes(agora, 0.5)), true);
  const criados = await tx.insert(finLancamentosTable).values(lanc.map((l) => ({ ...l, createdAt: antesDe(new Date(`${l.vencimento}T12:00:00Z`), agora) })))
    .returning({ id: finLancamentosTable.id, tipo: finLancamentosTable.tipo, descricao: finLancamentosTable.descricao, valor: finLancamentosTable.valor, status: finLancamentosTable.status, liquidadoEm: finLancamentosTable.liquidadoEm });

  // O recebimento com split (a mesma conta da tela: calcularSplit).
  const recebidoEm = diaBR(noMes(agora, 0.35));
  const linhas: LinhaDoSplit[] = [
    { recebedor: agencia.id, modo: "pct", parte: 1500, taxa: 0, quem: "parceiro" },
    { recebedor: rafael.id, modo: "fixo", parte: 120000, taxa: 290, quem: "empresa" },
  ];
  const total = 1840000;
  const split = calcularSplit(total, linhas);
  if (!split.ok) throw new Error("[demonstração] o split de exemplo não fechou");
  const retrato = {
    versao: 1 as const, total,
    linhas: linhas.map((l, i) => {
      const c = split.linhas[i]!, r = i === 0 ? agencia : rafael;
      return { recebedor_id: r.id, nome: r.nome, documento: r.documento, modo: l.modo, parte: l.parte!, fatia: c.fatia!, taxa: c.taxa, quem: l.quem, liquido: c.liquido!, lancamento_id: null as number | null };
    }),
    soma_liquido: split.somaLiquido, soma_taxas: split.somaTaxas, retido: split.retido!,
  };
  const DESC_SPLIT = "Licenças adicionais — Reis Autopeças";
  const [receitaSplit] = await tx.insert(finLancamentosTable).values({
    ownerId: empresa, tipo: "receita", origem: "split", descricao: DESC_SPLIT, categoria: "Recebimento com split",
    valor: dec(total), taxa: "0", vencimento: recebidoEm, status: "liquidado", liquidadoEm: recebidoEm, liquidadoPor: financeiro.id, liquidadoPorNome: FINANCEIRO,
    split: retrato, criadoPor: financeiro.id, criadoPorNome: FINANCEIRO, createdAt: antesDe(new Date(`${recebidoEm}T14:00:00Z`), agora),
  }).returning({ id: finLancamentosTable.id });
  const pagoEm = diaBR(noMes(agora, 0.7));
  const repasses = await tx.insert(finLancamentosTable).values(linhas.map((l, i) => {
    const c = split.linhas[i]!, r = i === 0 ? agencia : rafael, paga = i === 0;
    return {
      ownerId: empresa, tipo: "despesa", origem: "split", descricao: `Repasse para ${r.nome}`, categoria: "Repasse a parceiro",
      valor: dec(c.liquido!), taxa: dec(c.taxa), taxaQuem: l.quem, fatia: dec(c.fatia!),
      vencimento: paga ? pagoEm : diaBR(new Date(agora.getTime() + 3 * 24 * H)), status: paga ? "liquidado" : "pendente",
      liquidadoEm: paga ? pagoEm : null, liquidadoPor: paga ? financeiro.id : null, liquidadoPorNome: paga ? FINANCEIRO : null,
      recebedorId: r.id, recebimentoId: receitaSplit!.id, criadoPor: financeiro.id, criadoPorNome: FINANCEIRO, createdAt: antesDe(new Date(`${recebidoEm}T14:00:00Z`), agora),
    };
  })).returning({ id: finLancamentosTable.id });
  retrato.linhas.forEach((x, i) => { x.lancamento_id = repasses[i]?.id ?? null; });
  await tx.update(finLancamentosTable).set({ split: retrato }).where(eq(finLancamentosTable.id, receitaSplit!.id));
  totais.lancamentos = criados.length + 1 + repasses.length;

  // A trilha da Governança: as mesmas ações, com o selo encadeado (a conferência passa).
  type Passo = { em: Date; acao: AcaoDaTrilha; descricao: string; alvoTipo: "lancamento" | "recebedor" | "caixa" | null; alvoId: number | null; valor: number | null; alerta?: boolean; antes?: unknown; depois?: unknown };
  const passos: Passo[] = [];
  const saldoInicialEm = diaDoMes(mesAntes(agora, 5), 1);
  passos.push({ em: new Date(`${saldoInicialEm}T12:20:00Z`), acao: "SALDO_INICIAL_ALTERADO", descricao: `definiu o saldo inicial do caixa em ${reais(4800000)} (${dataBr(saldoInicialEm)})`, alvoTipo: "caixa", alvoId: null, valor: 4800000, depois: { valor_centavos: 4800000, data: saldoInicialEm } });
  passos.push({ em: new Date(agora.getTime() - 41 * 24 * H), acao: "CADASTRO_FORNECEDOR", descricao: `cadastrou o recebedor ${agencia.nome} (CNPJ, PIX por e-mail)`, alvoTipo: "recebedor", alvoId: agencia.id, valor: null });
  passos.push({ em: new Date(agora.getTime() - 40 * 24 * H), acao: "CADASTRO_FORNECEDOR", descricao: `cadastrou o recebedor ${rafael.nome} (CNPJ, PIX por e-mail)`, alvoTipo: "recebedor", alvoId: rafael.id, valor: null });
  const ferramentas = criados.find((c) => c.descricao === "Ferramentas e softwares" && c.liquidadoEm === diaDoMes(mesAntes(agora, 2), 8));
  if (ferramentas) passos.push({ em: new Date(`${diaDoMes(mesAntes(agora, 2), 7)}T13:05:00Z`), acao: "EDICAO_LANCAMENTO", descricao: `alterou “Ferramentas e softwares”: valor de ${reais(119000)} para ${reais(129000)}`, alvoTipo: "lancamento", alvoId: ferramentas.id, valor: 129000, alerta: true, antes: { valor_centavos: 119000 }, depois: { valor_centavos: 129000 } });
  passos.push({ em: new Date(agora.getTime() - 10 * 24 * H), acao: "EDICAO_FORNECEDOR", descricao: `alterou a chave PIX do recebedor ${agencia.nome}`, alvoTipo: "recebedor", alvoId: agencia.id, valor: null, alerta: true, antes: { pix: "pix@pulsodigital.exemplo.com.br" }, depois: { pix: "financeiro@pulsodigital.exemplo.com.br" } });
  const limite = agora.getTime() - 35 * 24 * H;
  for (const c of criados) {
    if (c.status !== "liquidado" || !c.liquidadoEm) continue;
    const em = new Date(`${c.liquidadoEm}T${c.tipo === "receita" ? "13" : "17"}:${String(10 + (c.id % 40)).padStart(2, "0")}:00Z`);
    if (em.getTime() < limite) continue;
    const v = centavos(Number(c.valor));
    passos.push(c.tipo === "despesa"
      ? { em, acao: "PAGAMENTO_CONTA", descricao: `pagou a conta “${c.descricao}” — ${reais(v)}`, alvoTipo: "lancamento", alvoId: c.id, valor: v }
      : { em, acao: "RECEBIMENTO_CONTA", descricao: `confirmou o recebimento de “${c.descricao}” — ${reais(v)}`, alvoTipo: "lancamento", alvoId: c.id, valor: v });
  }
  passos.push({ em: new Date(`${recebidoEm}T14:00:00Z`), acao: "SPLIT_REGISTRADO", descricao: `registrou o recebimento “${DESC_SPLIT}” de ${reais(total)}, com split para 2 parceiro(s): a empresa retém ${reais(split.retido!)}`, alvoTipo: "lancamento", alvoId: receitaSplit!.id, valor: total, depois: { total_centavos: total, recebido_em: recebidoEm, retido_centavos: split.retido, taxas_centavos: split.somaTaxas } });
  const liq0 = split.linhas[0]!.liquido!;
  passos.push({ em: new Date(`${pagoEm}T16:30:00Z`), acao: "SPLIT_APROVADO", descricao: `aprovou e pagou o repasse para ${agencia.nome} — ${reais(liq0)}`, alvoTipo: "lancamento", alvoId: repasses[0]?.id ?? null, valor: liq0 });
  passos.forEach((p) => { p.em = antesDe(p.em, agora); });
  passos.sort((a, b) => a.em.getTime() - b.em.getTime());
  let anterior = GENESE;
  const trilha: (typeof finTrilhaTable.$inferInsert)[] = passos.map((p, i) => {
    const conteudo: ConteudoDoRegistro = {
      ownerId: empresa, seq: i + 1, timestamp: p.em.toISOString(),
      userId: financeiro.id, userNome: textoLimpo(FINANCEIRO), userEmail: null, userPapel: "diretor_financeiro", ipAddress: IP_DE_EXEMPLO,
      actionType: p.acao, alvoTipo: p.alvoTipo, alvoId: p.alvoId, descricao: textoLimpo(p.descricao), valorCentavos: p.valor,
      alerta: p.alerta === true, oldValue: paraJson(p.antes), newValue: paraJson(p.depois),
    };
    const hash = hashDoRegistro(anterior, conteudo);
    const linha = { ...conteudo, timestamp: p.em, oldValue: conteudo.oldValue as object | null, newValue: conteudo.newValue as object | null, hashAnterior: anterior, hash };
    anterior = hash;
    return linha;
  });
  if (trilha.length) await tx.insert(finTrilhaTable).values(trilha);
  totais.trilha = trilha.length;

  // ── 6. O funil automático (o bot de atendimento e o handoff) ───────────────
  const FUNIL = [
    { emp: "Amaral Alimentos", stage: "tofu_novo", canal: "texto", calor: 18, origem: "Site", h: 5, msgs: [["lead", "Oi, queria saber o preço do sistema."], ["bot", "Oi, Cristina! Tudo bem? Para eu te passar o plano certo: quantas pessoas vendem na Amaral Alimentos hoje?"]] },
    { emp: "Toledo Transportes", stage: "tofu_nutricao", canal: "texto", calor: 34, origem: "WhatsApp", h: 30, msgs: [["lead", "Vocês têm algo para transportadora?"], ["bot", "Temos sim, Fábio! Separei um caso de uma transportadora que reduziu o tempo de resposta pela metade. Posso te mandar?"], ["lead", "Pode mandar."], ["bot", "Aqui está o resumo do caso. Na sexta te pergunto o que achou. 👍"]] },
    { emp: "Almeida Ferragens", stage: "tofu_nutricao", canal: "voz", calor: 41, origem: "Google Ads", h: 52, msgs: [["lead", "(áudio) Quero entender como funciona o funil de vocês."], ["bot", "Claro, Sérgio! Em 1 minuto: o JOE recebe o lead, responde na hora e só te chama quando ele está pronto para comprar."]] },
    { emp: "Nunes Contabilidade", stage: "mofu_aquecimento", canal: "texto", calor: 63, origem: "Indicação", h: 20, msgs: [["lead", "O João, da Klein, me indicou vocês."], ["bot", "Que bom, Alberto! O João usa o JOE há alguns meses. O que mais pesa hoje: a organização do funil ou o tempo de resposta?"], ["lead", "O tempo de resposta. Perdemos cliente por demora."]] },
    { emp: "Rocha Alimentos", stage: "mofu_handoff", canal: "texto", calor: 84, origem: "Meta Ads", h: 2, handoff: true, msgs: [["lead", "Oi! Vi o anúncio. Vocês atendem distribuidora com 3 vendedores?"], ["bot", "Oi, Tatiane! Atendemos sim — o JOE foi feito para times assim. Hoje vocês controlam o funil em planilha ou em algum sistema?"], ["lead", "Planilha. E perco pedido por demora no retorno."], ["bot", "Entendi. Quer ver o funil de vocês no JOE numa conversa de 20 minutos com um especialista?"], ["lead", "Quero sim. Pode ser amanhã à tarde?"], ["sistema", "Lead quente (84°): aguardando um vendedor assumir."]] },
    { emp: "Clínica Vitalis", stage: "bofu_humano", canal: "texto", calor: 77, origem: "Instagram", h: 8, vend: 1, msgs: [["lead", "Preciso de algo simples para a recepção vender os pacotes."], ["sistema", "Ana Souza assumiu a conversa."], ["vendedor", "Oi, Simone! Aqui é a Ana. Separei uma demonstração com o funil de pacotes. Quinta às 11h funciona?"], ["lead", "Funciona!"]] },
    { emp: "Rede Bom Preço", stage: "fechado_agendado", canal: "voz", calor: 90, origem: "WhatsApp", h: 26, reuniao: true, msgs: [["lead", "(áudio) Quero fechar a parte das lojas novas."], ["bot", "Ótimo, Patrícia! Marquei com a Ana amanhã às 15h para alinhar os detalhes."], ["sistema", "Reunião agendada."]] },
    { emp: "Meireles Seguros", stage: "perdido", canal: "texto", calor: 12, origem: "Site", h: 200, msgs: [["bot", "Oi, Otávio! Ainda faz sentido conversarmos sobre o funil da corretora?"], ["lead", "Por agora não, obrigado."]] },
  ] as const;
  let nFunil = 0;
  const mensagens: (typeof funilMensagensTable.$inferInsert)[] = [];
  for (const f of FUNIL) {
    const l = leads.find((x) => x.empresa === f.emp);
    if (!l) continue;
    const ultima = new Date(agora.getTime() - f.h * H);
    const [fl] = await tx.insert(funilLeadsTable).values({
      ownerId: empresa, leadId: l.id, channel: f.canal, stage: f.stage, warmthScore: f.calor, origem: f.origem,
      contextSummary: f.stage === "mofu_handoff" ? "Distribuidora com 3 vendedores, funil em planilha, perde pedidos por demora no retorno. Quer uma conversa amanhã à tarde." : null,
      assignedSellerId: "vend" in f ? vendedores[f.vend]?.id ?? null : null,
      handoffAt: "handoff" in f || "vend" in f ? ultima : null,
      meetingScheduledAt: "reuniao" in f ? emBR(agora, 1, 15) : null,
      lastMessageAt: ultima, createdAt: new Date(ultima.getTime() - f.msgs.length * 7 * 60_000 - H), updatedAt: ultima,
    }).returning({ id: funilLeadsTable.id });
    nFunil++;
    f.msgs.forEach(([remetente, texto], k) => {
      mensagens.push({ ownerId: empresa, funilLeadId: fl!.id, remetente, canal: f.canal, texto, criadoEm: new Date(ultima.getTime() - (f.msgs.length - 1 - k) * 6 * 60_000) });
    });
  }
  if (mensagens.length) await tx.insert(funilMensagensTable).values(mensagens);
  totais.funil = nFunil;

  // ── 7. O War Room (o canal da equipe) ─────────────────────────────────────
  const carlos = vendedores[0]?.name ?? "Carlos Silva (exemplo)";
  const ana = vendedores[1]?.name ?? "Ana Souza (exemplo)";
  const CHAT: [string, string, number, number][] = [
    [carlos, "Bom dia, time! A Klein Equipamentos abriu a proposta de novo hoje cedo — é a 4ª vez. Ligo às 10h.", 8, 42],
    [ana, "Boa! A Clínica Vitalis topou a demonstração de quinta às 11h. Já está na agenda.", 9, 5],
    ["JOE", "🔥 Tatiane Rocha (Rocha Alimentos) esquentou no funil: 84°. Quem assume?", 10, 31],
    [carlos, "Assumo a Rocha Alimentos.", 10, 33],
    [ana, "Fechamos a Castro Embalagens! Contrato vai para assinatura hoje 🎉", 11, 20],
    [carlos, "Grande, Ana! A Lacerda Log pediu a proposta com 18 licenças — rascunho pronto para revisar.", 11, 48],
  ];
  const diaDoChat = emBR(agora, 0, 12).getTime() <= agora.getTime() ? 0 : -1;
  await tx.insert(chatMessagesTable).values(CHAT.map(([user, text, hh, mm]) => {
    const em = emBR(agora, diaDoChat, hh, mm);
    return { ownerId: empresa, user, text, time: horaBR(em), createdAt: em };
  }));
  totais.chat = CHAT.length;

  // ── 8. As vendas (Ranking e Fechamento de comissões) ─────────────────────
  // Somam a receita de cada vendedor (sellers.revenue), como o registro de venda faz.
  const produto = (nome: string) => produtos.find((p) => p.name.startsWith(nome)) ?? null;
  const VENDAS: [number, string, number, number | "mes"][] = [
    [0, "Plano Performance", 24900, 74], [0, "Integração com ERP", 12800, 61], [0, "Plano Essencial", 9900, 47], [0, "Implantação assistida", 6500, 40],
    [0, "Plano Performance", 24900, 33], [0, "Treinamento da equipe", 3200, 19], [0, "Plano Essencial", 7300, "mes"], [0, "Implantação assistida", 6500, "mes"],
    [1, "Plano Essencial", 9900, 66], [1, "Implantação assistida", 5000, 38], [1, "Treinamento da equipe", 3200, 22], [1, "Plano Essencial", 9900, 12], [1, "Implantação assistida", 6500, "mes"],
  ];
  const vendas = VENDAS.flatMap(([v, nome, valor, quando], i) => {
    const vend = vendedores[v];
    if (!vend) return [];
    const p = produto(nome);
    const taxa = Number(vend.commissionRate ?? 0);
    const em = quando === "mes" ? noMes(agora, 0.25 + 0.3 * (i % 3)) : diasAtras(agora, quando);
    return [{ ownerId: empresa, sellerId: vend.id, sellerName: vend.name, productId: p?.id ?? null, productName: p?.name ?? nome, quantity: 1, value: dec(centavos(valor)), commissionRate: taxa.toFixed(2), commissionValue: dec(Math.round(centavos(valor) * taxa / 100)), createdAt: em }];
  });
  if (vendas.length) await tx.insert(salesTable).values(vendas);
  for (const v of vendas.filter((x) => x.createdAt.getTime() > agora.getTime() - 8 * 24 * H)) {
    atividade.push({ ownerId: empresa, operador: v.sellerName, evento: "VENDA_REGISTRADA", detalhes: `Venda registrada: ${v.productName} — ${reais(centavos(Number(v.value)))} (${v.sellerName})`, timestamp: v.createdAt });
  }
  totais.vendas = vendas.length;

  // ── 9. A agenda passada e a de hoje ───────────────────────────────────────
  const hojeAtarde = emBR(agora, 0, 16);
  const reuniaoDeHoje = hojeAtarde.getTime() > agora.getTime() + H ? hojeAtarde : emBR(agora, 1, 9);
  const vendDe = (emp: string) => leads.find((x) => x.empresa === emp)?.sellerId ?? null;
  const idDe = (emp: string) => leads.find((x) => x.empresa === emp)?.id ?? null;
  await tx.insert(meetingsTable).values([
    { ownerId: empresa, leadId: idDe("Tecelagem Aurora"), sellerId: vendDe("Tecelagem Aurora"), titulo: "Reunião de diagnóstico — Tecelagem Aurora (exemplo)", local: "Google Meet", scheduledAt: emBR(agora, -3, 10), status: "concluida", descricao: "Mapeamos o funil e as dores do time de vendas. Próximo passo: proposta." },
    { ownerId: empresa, leadId: idDe("Ribeiro & Filhos"), sellerId: vendDe("Ribeiro & Filhos"), titulo: "Kick-off — Ribeiro & Filhos (exemplo)", local: "Escritório do cliente", scheduledAt: emBR(agora, -26, 14), status: "concluida" },
    { ownerId: empresa, leadId: idDe("Rede Bom Preço"), sellerId: vendDe("Rede Bom Preço"), titulo: "Alinhamento da proposta — Rede Bom Preço (exemplo)", local: "Telefone", scheduledAt: reuniaoDeHoje, status: "agendada" },
    { ownerId: empresa, leadId: idDe("Bastos Móveis"), sellerId: vendDe("Bastos Móveis"), titulo: "Demonstração — Bastos Móveis (exemplo)", local: "Google Meet", scheduledAt: emBR(agora, -9, 11), status: "cancelada", descricao: "O cliente desmarcou: decisão adiada para o ano que vem." },
  ]);
  atividade.push({ ownerId: empresa, operador: ana, evento: "REUNIAO_AGENDADA", detalhes: "Reunião agendada: Alinhamento da proposta — Rede Bom Preço (exemplo)", timestamp: new Date(agora.getTime() - 26 * H) });

  // ── 10. A equipe (perfil DISC) e as metas ─────────────────────────────────
  const DISC = ["D", "I", "S", "C"];
  for (const [i, v] of vendedores.entries()) await tx.update(sellersTable).set({ discProfile: DISC[i % DISC.length]! }).where(eq(sellersTable.id, v.id));

  if (atividade.length) await tx.insert(auditLogsTable).values(atividade.map((a) => ({ ...a, timestamp: antesDe(a.timestamp as Date, agora) })));
  totais.atividade = atividade.length;

  await tx.update(settingsTable).set({
    mrr: dec(mrrAtivo), custoMarketing: "42000", custoDefinido: true, churnRate: "2.40", metaLeads: 40, metaReunioes: 16,
    csDesde, finSaldoInicial: dec(4800000), finSaldoInicialEm: saldoInicialEm,
  }).where(eq(settingsTable.ownerId, empresa));

  // O retrato do mês passado: os selos de "comparado ao mês anterior" do Dashboard.
  const ganhos = leads.filter(ehGanho);
  const receitaGanha = ganhos.reduce((s, l) => s + Number(l.valor ?? 0), 0);
  const cac = ganhos.length ? 42000 / ganhos.length : 0;
  const ltv = ganhos.length ? (receitaGanha / ganhos.length) * 3 : 0;
  const cacAntes = cac * 1.12, ltvAntes = ltv * 0.94;
  await tx.insert(metricSnapshotsTable).values({
    ownerId: empresa, yearMonth: mesAntesUTC(agora), mrr: dec(Math.round(mrrAtivo * 0.95)), cac: cacAntes.toFixed(2), ltv: ltvAntes.toFixed(2),
    roi: (cacAntes > 0 ? ltvAntes / cacAntes : 0).toFixed(2), churnRate: "3.10", receita: (receitaGanha * 0.9).toFixed(2),
  });
  return totais;
}

/** O mês anterior como o Analytics o calcula (em UTC): é a chave do retrato que ele compara. */
function mesAntesUTC(agora: Date): string {
  const d = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth() - 1, 1));
  return d.toISOString().slice(0, 7);
}
