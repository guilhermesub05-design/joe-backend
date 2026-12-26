import { Router, type IRouter } from "express";
import express from "express";
import { eq, and, desc, sql } from "drizzle-orm";
import { db, leadsTable, leadHistoryTable, reunioesTable, productsTable } from "@workspace/db";
import { generateJsonFromParts, generateTextFromParts, geminiUserError, isGeminiConfigured, type GenPart } from "../lib/gemini";
import { ownerId } from "../lib/tenant";
import { cotasComSobMedida, recursoComLicenca, sobMedidaDoPedido } from "../lib/licenca-sob-medida";
import { alcance, condDoAlcance } from "../lib/alcance";
import { normalizaAnalise } from "../lib/copilot-analise";
import { guardarDoCopilot } from "../lib/objecoes-banco";
import {
  COPILOT_SYSTEM_PROMPT,
  COPILOT_TEXT_HINT,
  COPILOT_TRANSCRICAO_PROMPT,
} from "../lib/copilot-prompt";
import { COPILOT_VIVO_ESQUEMA, COPILOT_VIVO_PROMPT, montarEstadoVivo } from "../lib/copilot-vivo-prompt";
import {
  formatarCatalogo, linhaJaAvisado, mesclarBant, mesclarTemperatura, pareceEsquemaRecusado,
  resumoDoNegocio, selecionarAlertas, type Alerta, type Temperatura,
} from "../lib/copilot-vivo-regras";
import { randomUUID } from "node:crypto";
import { comBatimento } from "../lib/batimentos";
import {
  NOME_PLANO, RECURSOS, cotasEfetivas, diasAteRenovar, exigeRecurso, matrizDePlanos,
  planoParaLiberar, planoDaRequisicao, usoDoDono,
} from "../lib/plano";
import { ofertaDeCota, caminhoDaCota, ofertaDeUpgrade, fraseDoBloqueio } from "../lib/gating-regras";

// Cota de reuniões: checada ANTES de gastar com o modelo, não depois. É a
// única trava do app que protege custo real (cada análise é áudio enviado pro
// Gemini), então ela vale por dinheiro, não por embalagem de plano.
//
// Contamos reuniões SALVAS no mês, não análises disparadas. É uma leitura
// generosa de propósito: quem analisa duas vezes porque o áudio estava ruim
// não é punido, e "10 reuniões" no card significa 10 reuniões que entraram no
// CRM — que é como o cliente conta. O abuso possível (analisar sem salvar) não
// compensa atacar: o caminho caro de verdade, o ao vivo, é exclusivo do Pro.
async function verificaCotaReunioes(req: any, res: any): Promise<boolean> {
  const [plano, matriz, sob] = await Promise.all([planoDaRequisicao(req), matrizDePlanos(), sobMedidaDoPedido(req)]);

  // A PORTA vem antes da cota. Antes desta linha o Copilot não tinha porta
  // nenhuma: só a cota barrava — e com a matriz editável pelo painel isso
  // mentia nos dois sentidos (ver cotasEfetivas no plano-regras.ts). Plano sem
  // o Copilot leva "faz parte do plano X", não "você usou 0 de 0".
  const minimo = planoParaLiberar(plano, "copilot", matriz);
  if (!recursoComLicenca("copilot", plano, matriz, sob)) {
    res.status(403).json(sob.recursos.copilot === false
      ? { error: `${RECURSOS.copilot.nome} não está liberado na licença da sua empresa. Fale com o suporte do JOE.`, recurso: "copilot", plano_atual: plano, bloqueado_na_licenca: true }
      : (() => { const upgrade = ofertaDeUpgrade({ plano, recurso: "copilot", matriz, personalizado: !!sob.personalizado }); return { error: fraseDoBloqueio("copilot", upgrade), recurso: "copilot", plano_atual: plano, plano_minimo: minimo, upgrade }; })());
    return false;
  }

  const limite = cotasComSobMedida(plano, matriz, sob).reunioes;
  if (limite === null) return true;
  const { reunioes } = await usoDoDono(ownerId(req));
  if (reunioes < limite) return true;
  const upgrade = ofertaDeCota({ plano, cota: "reunioes", matriz, personalizado: !!sob.personalizado });
  res.status(402).json({
    error: `Você já analisou ${reunioes} ${reunioes === 1 ? "reunião" : "reuniões"} este mês — o limite do plano ${NOME_PLANO[plano]} é ${limite}. Renova em ${diasAteRenovar()} dia(s).` + caminhoDaCota(upgrade),
    recurso: "copilot",
    plano_atual: plano,
    cota: { usado: reunioes, limite, renova_em_dias: diasAteRenovar() }, upgrade,
  });
  return false;
}

const router: IRouter = Router();

// ── JOE Copilot — Fase 1: análise assíncrona pós-reunião ───────────────────
//
// DECISÃO DE ARQUITETURA: uma chamada, não duas.
// O plano original previa Speech-to-Text (Whisper/Deepgram) e depois LLM. O
// Gemini aceita áudio nativamente, então o passo de transcrição sai: menos
// uma chave, menos um contrato, menos um ponto de falha, e a análise enxerga
// tom e hesitação que a transcrição jogaria fora.
// O custo dessa escolha: o arquivo trafega inteiro pro modelo, e o limite de
// requisição inline do Gemini é ~20MB. Acima disso o caminho correto é a
// Files API do Google (upload primeiro, referência depois) — está mapeado
// como próximo passo em LIMITE_INLINE_MB.

const LIMITE_INLINE_MB = 18;
const LIMITE_BYTES = LIMITE_INLINE_MB * 1024 * 1024;

const TIPOS_AUDIO = [
  "audio/mpeg", "audio/mp3", "audio/mp4", "audio/m4a", "audio/x-m4a",
  "audio/wav", "audio/x-wav", "audio/webm", "audio/ogg", "audio/opus", "audio/aac", "audio/flac",
];
const TIPOS_VIDEO = ["video/mp4", "video/webm", "video/quicktime", "video/x-matroska"];

function mimeSuportado(mime: string): boolean {
  return TIPOS_AUDIO.includes(mime) || TIPOS_VIDEO.includes(mime);
}

// O Gemini aceita vídeo, mas processar vídeo custa muito mais token que áudio
// pelo mesmo conteúdo falado. Avisamos o usuário na interface; aqui só
// normalizamos o mime pro que o modelo espera.
function normalizaMime(mime: string, nome: string): string {
  if (mime && mime !== "application/octet-stream") return mime;
  const ext = (nome.split(".").pop() || "").toLowerCase();
  const mapa: Record<string, string> = {
    mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg",
    opus: "audio/opus", webm: "audio/webm", aac: "audio/aac", flac: "audio/flac",
    mp4: "video/mp4", mov: "video/quicktime", mkv: "video/x-matroska",
  };
  return mapa[ext] || "";
}

// O modelo às vezes devolve o JSON dentro de bloco markdown, mesmo instruído a
// não fazer isso. Em vez de falhar a requisição inteira por causa de três
// crases, limpamos e tentamos de novo antes de desistir.
function extrairJson(texto: string): unknown {
  const limpo = texto
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(limpo);
  } catch {
    // Última tentativa: pega do primeiro { até o último } do texto.
    const i = limpo.indexOf("{");
    const j = limpo.lastIndexOf("}");
    if (i >= 0 && j > i) return JSON.parse(limpo.slice(i, j + 1));
    throw new Error("A IA não devolveu um JSON válido.");
  }
}

// Acesso ao modelo fica concentrado em lib/gemini (mesma fila de chaves e
// mesmo tratamento de cota do resto do app).
// O batimento "JOE Copilot — análises" do Command Center acompanha cada chamada.
async function analisar(parts: GenPart[]): Promise<string> {
  if (!isGeminiConfigured()) throw new Error("Nenhuma chave Gemini configurada.");
  return comBatimento("copilot", () => generateJsonFromParts(parts, COPILOT_SYSTEM_PROMPT));
}

// Passo 1 do fluxo de áudio: transcrição literal, com orçamento de saída só
// pra ela (ver a justificativa em lib/copilot-prompt.ts).
async function transcrever(mime: string, base64: string): Promise<string> {
  if (!isGeminiConfigured()) throw new Error("Nenhuma chave Gemini configurada.");
  return comBatimento("copilot", () => generateTextFromParts(
    [{ inlineData: { mimeType: mime, data: base64 } }],
    COPILOT_TRANSCRICAO_PROMPT,
    { maxOutputTokens: 32768, temperature: 0 },
  ));
}

// ── POST /copilot/analisar ────────────────────────────────────────────────
// Corpo binário (application/octet-stream) com o arquivo cru. Metadados vão
// na query string. Escolhemos binário em vez de base64-em-JSON porque base64
// infla ~33% e o limite global de JSON do app é 10MB — mandar o arquivo cru
// evita inflar e evita mexer no parser do resto do sistema.
router.post(
  "/copilot/analisar",
  express.raw({ type: () => true, limit: `${LIMITE_INLINE_MB + 4}mb` }),
  async (req, res): Promise<void> => {
    try {
      if (!(await verificaCotaReunioes(req, res))) return;
      const nome = String(req.query.nome || "gravacao");
      const mime = normalizaMime(String(req.query.mime || ""), nome);
      const buf = req.body as Buffer;

      if (!Buffer.isBuffer(buf) || buf.length === 0) {
        res.status(400).json({ error: "Nenhum arquivo recebido." });
        return;
      }
      if (buf.length > LIMITE_BYTES) {
        res.status(413).json({
          error: `Arquivo de ${(buf.length / 1024 / 1024).toFixed(1)}MB — o limite atual é ${LIMITE_INLINE_MB}MB. Exporte só o áudio da reunião (m4a/mp3): costuma ficar 10x menor que o vídeo.`,
        });
        return;
      }
      if (!mime || !mimeSuportado(mime)) {
        res.status(415).json({
          error: `Formato não suportado (${mime || "desconhecido"}). Envie áudio (mp3, m4a, wav, ogg, webm) ou vídeo (mp4, mov, webm).`,
        });
        return;
      }

      // Dois passos: transcreve o áudio e depois analisa o TEXTO. Além de não
      // truncar (ver copilot-prompt.ts), isso deixa a transcrição literal
      // disponível pra salvar no histórico do lead — é ela que faz o produto
      // virar fonte única de verdade, não o resumo.
      const base64 = buf.toString("base64");
      const transcricao = (await transcrever(mime, base64)).trim();
      if (transcricao.length < 60) {
        res.status(422).json({
          error: "Não consegui extrair fala suficiente da gravação. Confira se o arquivo tem áudio audível.",
        });
        return;
      }
      const texto = await analisar([{ text: `${COPILOT_TEXT_HINT}\n\n---\n${transcricao}\n---` }]);
      res.json({ ...normalizaAnalise(extrairJson(texto)), transcricao, fonte: "audio" });
    } catch (err) {
      const { status, error } = geminiUserError(err, "Não consegui analisar a gravação.");
      res.status(status).json({ error });
    }
  },
);

// ── POST /copilot/analisar-texto ──────────────────────────────────────────
// Caminho para transcrição já pronta (colada ou .txt/.vtt/.srt). Mesmo prompt,
// mesmo schema — o front renderiza os dois do mesmo jeito.
router.post("/copilot/analisar-texto", async (req, res): Promise<void> => {
  try {
    if (!(await verificaCotaReunioes(req, res))) return;
    const transcricao = String((req.body as any)?.transcricao || "").trim();
    if (transcricao.length < 120) {
      res.status(400).json({ error: "Transcrição muito curta para análise (mínimo ~120 caracteres)." });
      return;
    }
    const texto = await analisar([{ text: `${COPILOT_TEXT_HINT}\n\n---\n${transcricao}\n---` }]);
    res.json({ ...normalizaAnalise(extrairJson(texto)), transcricao, fonte: "texto" });
  } catch (err) {
    const { status, error } = geminiUserError(err, "Não consegui analisar a transcrição.");
    res.status(status).json({ error });
  }
});

// ── POST /copilot/salvar ──────────────────────────────────────────────────
// Grava a reunião em DOIS lugares, de propósito:
//   1. reunioes  → o artefato completo (transcrição + JSON da análise). É a
//      memória de longo prazo: quem assumir o negócio depois lê daqui.
//   2. lead_history → um evento curto, pra reunião aparecer na mesma linha do
//      tempo das ligações, e-mails e mudanças de etapa. Sem isso, a reunião
//      viraria uma ilha fora do histórico.
router.post("/copilot/salvar", async (req, res): Promise<void> => {
  try {
    const { lead_id, resumo, score, titulo, transcricao, analise, fonte } = req.body as Record<string, unknown>;
    const leadId = parseInt(String(lead_id), 10);
    if (!leadId || !resumo) {
      res.status(400).json({ error: "lead_id e resumo são obrigatórios." });
      return;
    }
    // O negócio tem de estar no alcance de quem salva: o vendedor grava
    // reunião só nos negócios dele (lib/alcance.ts).
    const [lead] = await db
      .select()
      .from(leadsTable)
      .where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, ownerId(req)), condDoAlcance(alcance(req), leadsTable.sellerId)));
    if (!lead) {
      res.status(404).json({ error: "Lead não encontrado." });
      return;
    }

    const analiseObj = (analise && typeof analise === "object" ? analise : null) as Record<string, unknown> | null;
    const scoreNum = parseInt(String(score), 10);
    const scoreOk = Number.isFinite(scoreNum) && scoreNum >= 0 && scoreNum <= 100 ? scoreNum : null;

    // O resumo salvo é o do CORPO da requisição, não o do JSON: o vendedor
    // pode ter editado o texto antes de salvar, e a versão dele é a que vale.
    const analiseFinal = analiseObj ? { ...analiseObj, resumo_crm: String(resumo) } : null;

    // Tudo numa transação: a reunião, o evento na timeline, o score e as
    // objeções que ela trouxe para a memória do negócio (lib/objecoes.ts).
    // Ou entra tudo, ou nada — e a importação das reuniões antigas (no boot)
    // nunca vê uma reunião pela metade.
    const { reuniao, objecoes } = await db.transaction(async (tx) => {
      const [reuniao] = await tx
        .insert(reunioesTable)
        .values({
          ownerId: ownerId(req),
          leadId,
          titulo: String(titulo || "Reunião analisada pelo JOE Copilot"),
          transcricao: transcricao ? String(transcricao) : null,
          analise: analiseFinal,
          score: scoreOk,
          classificacao: analiseObj?.temperatura && typeof analiseObj.temperatura === "object"
            ? String((analiseObj.temperatura as Record<string, unknown>).classificacao ?? "")
            : null,
          fonte: fonte === "texto" || fonte === "vivo" ? String(fonte) : "audio",
          operador: req.user?.name || "JOE Copilot",
        })
        .returning();

      await tx.insert(leadHistoryTable).values({
        ownerId: ownerId(req),
        leadId,
        tipo: "reuniao",
        titulo: String(titulo || "Reunião analisada pelo JOE Copilot"),
        descricao: String(resumo),
        operador: req.user?.name || "JOE Copilot",
      });

      if (scoreOk !== null) {
        await tx.update(leadsTable).set({ score: scoreOk }).where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, ownerId(req))));
      }

      const objecoes = reuniao
        ? await guardarDoCopilot(tx, {
            ownerId: ownerId(req), leadId, reuniaoId: reuniao.id,
            operador: req.user?.name || "JOE Copilot", userId: req.user?.userId ?? null,
          }, analiseObj?.objecoes)
        : 0;
      return { reuniao, objecoes };
    });

    res.json({ success: true, reuniao_id: reuniao?.id, objecoes });
  } catch (err) {
    console.error("copilot/salvar:", err);
    res.status(500).json({ error: "Não consegui salvar no CRM." });
  }
});

// ══ FASE 2 — ACOMPANHAMENTO QUASE-AO-VIVO ═════════════════════════════════
//
// O navegador captura o áudio da aba da reunião misturado com o microfone do
// vendedor, corta em blocos de ~60s e manda cada bloco pra cá. Cada bloco vira
// UMA chamada curta ao modelo, que devolve a transcrição do trecho, a
// temperatura do lead e no máximo dois alertas (gap, expansão, BANT, SPIN) —
// cada um vira um pop-up de 8 segundos na tela do vendedor. No fim, a
// transcrição acumulada passa pela MESMA análise da Fase 1 — ou seja, o ao
// vivo também produz o relatório pós-call, sem o vendedor subir gravação.
//
// POR QUE O ESTADO FICA EM MEMÓRIA, E NÃO NO BANCO:
// a sessão só existe entre "iniciar" e "encerrar" — minutos, não dias. Gravar
// cada bloco no Postgres criaria escrita por minuto por vendedor pra um dado
// que é descartado no fim (o que importa, a transcrição inteira e a análise,
// é salvo uma vez só, na tabela reunioes). O custo dessa escolha é honesto:
// se o processo reiniciar no meio de uma reunião, a sessão se perde e o
// vendedor recomeça. Num processo único isso é aceitável; no dia em que o app
// rodar em mais de uma instância, isso precisa virar Redis (ou sticky session),
// senão o bloco 7 cai numa instância que nunca viu os blocos 1 a 6.

type AlertaEmitido = Alerta & { minuto: number; temperatura_atual: Temperatura | null };

type SessaoVivo = {
  id: string;
  dono: number;
  leadId: number | null;
  criadaEm: number;
  tocadaEm: number;
  blocos: number;
  transcricao: string[];
  bant: Record<string, string>;
  /** null até o primeiro bloco: antes de ouvir, não há temperatura a mostrar. */
  temperatura: Temperatura | null;
  /** As linhas de "JÁ AVISADO" que vão no prompt do próximo bloco. */
  jaAvisado: string[];
  /** As chaves de assunto já emitidas: é por elas que o servidor barra repetição. */
  chaves: string[];
  alertas: AlertaEmitido[];
  /** O negócio e o catálogo, lidos UMA vez no início: cada bloco não vai ao banco. */
  negocio: string;
  catalogo: string;
};

// Se o modelo recusar o esquema JSON (versão de API que não o aceita), o
// processo segue só com as regras do prompt — que o servidor valida de
// qualquer jeito — em vez de perder todos os blocos de todas as reuniões.
let esquemaVivoRecusado = false;
async function gerarBlocoVivo(partes: GenPart[]): Promise<string> {
  return comBatimento("copilot", () => gerarBlocoVivoSemBatimento(partes));
}
async function gerarBlocoVivoSemBatimento(partes: GenPart[]): Promise<string> {
  const opcoes = { temperature: 0.1, maxOutputTokens: 2048 };
  if (!esquemaVivoRecusado) {
    try {
      return await generateJsonFromParts(partes, COPILOT_VIVO_PROMPT, { ...opcoes, responseJsonSchema: COPILOT_VIVO_ESQUEMA });
    } catch (err) {
      if (!pareceEsquemaRecusado(err)) throw err;
      esquemaVivoRecusado = true;
      console.warn("[copilot ao vivo] o modelo recusou o esquema JSON; seguindo só com o prompt:", err instanceof Error ? err.message : err);
    }
  }
  return generateJsonFromParts(partes, COPILOT_VIVO_PROMPT, opcoes);
}

const sessoesVivo = new Map<string, SessaoVivo>();
const VIVO_TTL_MS = 3 * 60 * 60 * 1000; // reunião de 3h já é caso extremo
const VIVO_BLOCO_MB = 8;

// Varredura preguiçosa: roda junto com as requisições em vez de um setInterval
// eterno. Sessão abandonada (aba fechada sem encerrar) não vaza memória.
function limparSessoesVivo(): void {
  const agora = Date.now();
  for (const [id, s] of sessoesVivo) {
    if (agora - s.tocadaEm > VIVO_TTL_MS) sessoesVivo.delete(id);
  }
}

function pegarSessao(req: any, id: string): SessaoVivo | null {
  const s = sessoesVivo.get(id);
  if (!s || s.dono !== ownerId(req)) return null;
  s.tocadaEm = Date.now();
  return s;
}

// ── POST /copilot/vivo/iniciar ────────────────────────────────────────────
router.post("/copilot/vivo/iniciar", exigeRecurso("copilot_vivo"), async (req, res): Promise<void> => {
  limparSessoesVivo();
  if (!isGeminiConfigured()) {
    res.status(503).json({ error: "Nenhuma chave Gemini configurada — o acompanhamento ao vivo não pode começar." });
    return;
  }
  const bruto = parseInt(String((req.body as any)?.lead_id ?? ""), 10);
  const leadId = Number.isFinite(bruto) && bruto > 0 ? bruto : null;
  const dono = ownerId(req);

  // O negócio entra no prompt de todo bloco — então só o desta empresa. Um id
  // de outra empresa não pode virar contexto (nem existência confirmada).
  let lead: { nome: string; empresa: string; segmento: string | null; estagio: string; valor: string } | null = null;
  if (leadId !== null) {
    [lead] = await db
      .select({ nome: leadsTable.nome, empresa: leadsTable.empresa, segmento: leadsTable.segmento, estagio: leadsTable.estagio, valor: leadsTable.valor })
      .from(leadsTable)
      .where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, dono), condDoAlcance(alcance(req), leadsTable.sellerId)));
    if (!lead) {
      res.status(404).json({ error: "Negócio não encontrado. Escolha de novo o negócio desta reunião." });
      return;
    }
  }
  // O catálogo é o ÚNICO que o Copilot pode oferecer num gap ou numa expansão.
  const produtos = await db
    .select({ name: productsTable.name, category: productsTable.category, price: productsTable.price })
    .from(productsTable)
    .where(and(eq(productsTable.ownerId, dono), eq(productsTable.active, true)))
    .limit(200);

  const sessao: SessaoVivo = {
    id: randomUUID(),
    dono,
    leadId,
    criadaEm: Date.now(),
    tocadaEm: Date.now(),
    blocos: 0,
    transcricao: [],
    bant: { budget: "ausente", authority: "ausente", need: "ausente", timeline: "ausente" },
    temperatura: null,
    jaAvisado: [],
    chaves: [],
    alertas: [],
    negocio: resumoDoNegocio(lead),
    catalogo: formatarCatalogo(produtos),
  };
  sessoesVivo.set(sessao.id, sessao);
  res.json({ sessao_id: sessao.id, produtos_no_catalogo: produtos.length });
});

// ── POST /copilot/vivo/bloco?sessao=... ───────────────────────────────────
// Corpo binário: WAV mono 16kHz montado no navegador. Escolhemos WAV cru em
// vez do WebM/Opus do MediaRecorder porque o MediaRecorder só põe cabeçalho no
// primeiro pedaço — a partir do segundo bloco o arquivo seria indecodificável
// isoladamente. Um minuto de WAV 16k mono são ~1,9MB, que sobem em segundos.
router.post(
  "/copilot/vivo/bloco",
  express.raw({ type: () => true, limit: `${VIVO_BLOCO_MB}mb` }),
  async (req, res): Promise<void> => {
    try {
      const sessao = pegarSessao(req, String(req.query.sessao || ""));
      if (!sessao) {
        res.status(404).json({ error: "Sessão ao vivo não encontrada (ou expirada). Recomece o acompanhamento." });
        return;
      }
      const buf = req.body as Buffer;
      if (!Buffer.isBuffer(buf) || buf.length < 2048) {
        res.status(400).json({ error: "Bloco de áudio vazio." });
        return;
      }

      sessao.blocos += 1;
      const estado = montarEstadoVivo({
        minuto: sessao.blocos,
        temperatura: sessao.temperatura,
        bant: sessao.bant,
        jaAvisado: sessao.jaAvisado,
        // Só a cauda da conversa: o suficiente pro modelo emendar a frase
        // cortada na virada do bloco, sem pagar a reunião inteira de novo.
        ultimasFalas: sessao.transcricao.slice(-2).join("\n\n").slice(-1200),
        negocio: sessao.negocio,
        catalogo: sessao.catalogo,
      });

      const texto = await gerarBlocoVivo(
        [{ text: estado }, { inlineData: { mimeType: "audio/wav", data: buf.toString("base64") } }],
      );
      const bruto = extrairJson(texto) as any;

      const trecho = String(bruto?.transcricao || "").trim();
      if (trecho) sessao.transcricao.push(trecho);
      sessao.bant = mesclarBant(sessao.bant, bruto?.bant);
      sessao.temperatura = mesclarTemperatura(sessao.temperatura, bruto?.temperatura_atual);

      // Só assunto novo, só o que é válido, no máximo dois (copilot-vivo-regras).
      const novos = selecionarAlertas(bruto?.alertas, sessao.chaves, { minuto: sessao.blocos });
      const emitidos: AlertaEmitido[] = novos.map((a) => ({ ...a, minuto: sessao.blocos, temperatura_atual: sessao.temperatura }));
      for (const a of emitidos) {
        sessao.chaves.push(a.chave);
        sessao.jaAvisado.push(linhaJaAvisado(a));
        sessao.alertas.push(a);
      }
      // A lista de "já avisado" é o que impede repetição, mas ela também entra
      // no prompt do próximo bloco — deixá-la crescer sem limite encareceria o
      // que essa arquitetura existe pra manter barato. 30 é bem mais do que
      // uma reunião real produz. As chaves (curtas) ficam todas: é o servidor
      // que barra a repetição, e ele não esquece.
      if (sessao.jaAvisado.length > 30) sessao.jaAvisado = sessao.jaAvisado.slice(-30);

      res.json({
        bloco: sessao.blocos,
        bant: sessao.bant,
        temperatura_atual: sessao.temperatura,
        alertas: emitidos,
      });
    } catch (err) {
      // Um bloco que falha NÃO derruba o acompanhamento: a reunião continua e o
      // próximo minuto tenta de novo. Por isso 200 com aviso, e não 5xx — o
      // front trata erro como "parar tudo", que seria a reação errada aqui.
      const { error } = geminiUserError(err, "Não consegui analisar este trecho.");
      res.json({ alertas: [], aviso: error });
    }
  },
);

// ── POST /copilot/vivo/encerrar ───────────────────────────────────────────
// Fecha a sessão e devolve a análise COMPLETA, no mesmo formato de /analisar.
// Não salva: o front mostra o relatório no mesmo painel da Fase 1 e o vendedor
// revisa o resumo antes de mandar pro CRM por /copilot/salvar. Um caminho de
// gravação só, para os dois modos.
router.post("/copilot/vivo/encerrar", async (req, res): Promise<void> => {
  const sessao = pegarSessao(req, String((req.body as any)?.sessao_id || ""));
  if (!sessao) {
    res.status(404).json({ error: "Sessão ao vivo não encontrada." });
    return;
  }
  const transcricao = sessao.transcricao.join("\n\n").trim();
  sessoesVivo.delete(sessao.id);

  if (transcricao.length < 120) {
    res.status(422).json({
      error: "A reunião foi curta demais (ou não capturei áudio audível) para gerar uma análise. Confira se o compartilhamento de aba estava com o som marcado.",
    });
    return;
  }
  try {
    const texto = await analisar([{ text: `${COPILOT_TEXT_HINT}\n\n---\n${transcricao}\n---` }]);
    res.json({
      ...normalizaAnalise(extrairJson(texto)),
      transcricao,
      fonte: "vivo",
      lead_id: sessao.leadId,
      blocos: sessao.blocos,
      alertas: sessao.alertas,
      temperatura_final: sessao.temperatura,
    });
  } catch (err) {
    const { status, error } = geminiUserError(err, "Não consegui fechar a análise da reunião.");
    // A transcrição vai junto mesmo no erro: ela é o registro primário e o
    // vendedor não pode perdê-la só porque a análise final falhou.
    res.status(status).json({ error, transcricao });
  }
});

// ── GET /leads/:id/reunioes ───────────────────────────────────────────────
// Alimenta a Timeline do perfil do lead. A transcrição NÃO vem nesta lista:
// são milhares de caracteres por reunião e a timeline mostra só o resumo.
// Quem clica em "ver transcrição" busca uma reunião específica na rota abaixo.
router.get("/leads/:id/reunioes", async (req, res): Promise<void> => {
  const leadId = parseInt(String(req.params.id), 10);
  if (!leadId) {
    res.status(400).json({ error: "lead inválido" });
    return;
  }
  // As reuniões de um negócio são de quem pode ver o negócio.
  const [lead] = await db
    .select({ id: leadsTable.id })
    .from(leadsTable)
    .where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, ownerId(req)), condDoAlcance(alcance(req), leadsTable.sellerId)));
  if (!lead) {
    res.status(404).json({ error: "Negócio não encontrado." });
    return;
  }
  const rows = await db
    .select({
      id: reunioesTable.id,
      titulo: reunioesTable.titulo,
      analise: reunioesTable.analise,
      score: reunioesTable.score,
      classificacao: reunioesTable.classificacao,
      fonte: reunioesTable.fonte,
      operador: reunioesTable.operador,
      createdAt: reunioesTable.createdAt,
      temTranscricao: sql<boolean>`${reunioesTable.transcricao} is not null`,
    })
    .from(reunioesTable)
    .where(and(eq(reunioesTable.leadId, leadId), eq(reunioesTable.ownerId, ownerId(req))))
    .orderBy(desc(reunioesTable.createdAt));
  res.json(rows);
});

// ── GET /reunioes/:id/transcricao ─────────────────────────────────────────
router.get("/reunioes/:id/transcricao", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (!Number.isSafeInteger(id) || id <= 0) {
    res.status(400).json({ error: "Reunião inválida." });
    return;
  }
  // A transcrição é do negócio: o vendedor lê só a dos negócios dele.
  const a = alcance(req);
  const [r] = await db
    .select({ transcricao: reunioesTable.transcricao })
    .from(reunioesTable)
    .leftJoin(leadsTable, eq(leadsTable.id, reunioesTable.leadId))
    .where(and(eq(reunioesTable.id, id), eq(reunioesTable.ownerId, ownerId(req)), condDoAlcance(a, leadsTable.sellerId)));
  if (!r) {
    res.status(404).json({ error: "Reunião não encontrada." });
    return;
  }
  res.json({ transcricao: r.transcricao || "" });
});

export default router;
