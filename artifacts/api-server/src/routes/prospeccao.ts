// ─────────────────────────────────────────────────────────────────────────────
// A prospecção na rua (melhorias-53)
//
//   GET  /cnpj/:cnpj           a ficha da Receita (BrasilAPI) para preencher o
//                              lead ou o cliente: razão social, nome fantasia,
//                              endereço em partes, telefone. Para qualquer tela
//                              (Novo lead, Contatos, a prospecção).
//   GET  /prospeccao/config    o que a tela do mapa precisa: a chave do Google
//                              Maps para o NAVEGADOR (pública por natureza,
//                              presa ao domínio no Google Cloud) e se a IA ouve.
//   POST /prospeccao/ouvir     o áudio da resposta do vendedor à pergunta do
//                              JOE ("Qual o nome do contato neste local?") →
//                              { transcricao, nome, cargo }. Desconta dos
//                              créditos de IA da empresa (como o Copilot).
//
// O lead em si é gravado pelo POST /leads de sempre, com os campos da rua
// (routes/leads.ts + lib/prospeccao-regras.ts: dadosDaRua).
// /prospeccao/* tem as portas do plano e da permissão em routes/index.ts.
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter } from "express";
import { ownerId } from "../lib/tenant";
import { cnpjValido, soDigitos } from "../lib/provisionamento-regras";
import { consultarCnpjNaReceita } from "../lib/cnpj-receita";
import { ESQUEMA_DO_OUVIDO, PERGUNTA_DO_CONTATO, SISTEMA_DO_OUVIDO, fichaDoCnpj, lerOuvido, mimeDoAudio } from "../lib/prospeccao-regras";
import { generateJsonFromParts, geminiUserError, isGeminiConfigured } from "../lib/gemini";
import { chaveDoMapa, nomesParecidos } from "../lib/mapa-chave-regras";
import { logger } from "../lib/logger";
import { and, desc, eq, gte, or } from "drizzle-orm";
import { db, leadsTable, leadHistoryTable, visitasTable } from "@workspace/db";
import { alcance, condDoAlcance } from "../lib/alcance";
import { inicioDoPeriodo, lerVisita, metros, registroDaVisita } from "../lib/visitas-regras";

// No arranque, o log diz se a chave do mapa chegou (melhorias-60). Só NOMES de variáveis, nunca valores.
{
  const achada = chaveDoMapa(process.env);
  if (achada.origem === "exata") logger.info("[mapa] chave do Google Maps: ok (GOOGLE_MAPS_BROWSER_KEY)");
  else if (achada.chave) logger.warn("[mapa] chave do Google Maps achada com o nome diferente no hPanel; o certo é GOOGLE_MAPS_BROWSER_KEY");
  else logger.warn(`[mapa] sem a chave do Google Maps (GOOGLE_MAPS_BROWSER_KEY). Variáveis com GOOGLE/MAP no nome: ${nomesParecidos(process.env).join(", ") || "nenhuma"}`);
}

const router: IRouter = Router();

// ── O CNPJ na Receita ───────────────────────────────────────────────────────
// Um teto por empresa e por hora: a BrasilAPI é gratuita e tem os limites dela;
// quem digita CNPJ o dia inteiro não chega perto disto.
const LIMITE_POR_HORA = 120;
const consultas = new Map<number, number[]>();
function dentroDoLimite(oid: number, agora = Date.now()): boolean {
  const lista = (consultas.get(oid) ?? []).filter((t) => agora - t < 3_600_000);
  if (lista.length >= LIMITE_POR_HORA) { consultas.set(oid, lista); return false; }
  lista.push(agora);
  consultas.set(oid, lista);
  if (consultas.size > 5000) consultas.delete(consultas.keys().next().value!);
  return true;
}

router.get("/cnpj/:cnpj", async (req, res): Promise<void> => {
  const cnpj = soDigitos(req.params.cnpj);
  if (!cnpjValido(cnpj)) {
    res.status(400).json({ error: "CNPJ inválido: confira os números (os dois últimos são dígitos verificadores)." });
    return;
  }
  if (!dentroDoLimite(ownerId(req))) {
    res.status(429).json({ error: "Muitas consultas de CNPJ nesta hora. Tente daqui a pouco — ou preencha à mão." });
    return;
  }
  const r = await consultarCnpjNaReceita(cnpj);
  if (r.status === "nao_existe") {
    res.status(404).json({ error: "Este CNPJ não está na base da Receita Federal." });
    return;
  }
  const ficha = r.status === "ok" ? fichaDoCnpj(cnpj, r.bruto) : null;
  if (!ficha) {
    req.log?.warn?.({ err: r.status === "fora" ? r.motivo : "resposta sem razão social" }, "[cnpj] a consulta da Receita não respondeu");
    res.status(502).json({ error: "A consulta da Receita não respondeu agora. Preencha à mão — o CNPJ continua conferido pelos dígitos." });
    return;
  }
  res.json(ficha);
});

// ── A tela do mapa ──────────────────────────────────────────────────────────
// A chave do Maps JavaScript é de NAVEGADOR: ela vai no endereço do script do
// Google, então quem abre o mapa a vê — é assim que o Google a desenhou. O que a
// protege é a restrição no Google Cloud (só joeapp.com.br, só Maps JavaScript e
// Places). Por isso é uma chave SEPARADA da do Gemini e do servidor, e só sai
// para quem tem a prospecção aberta (as portas de /prospeccao em routes/index.ts).
router.get("/prospeccao/config", (_req, res): void => {
  const chave = chaveDoMapa(process.env).chave ?? "";
  const mapId = (process.env.GOOGLE_MAPS_MAP_ID ?? "").trim();
  res.json({
    mapa: chave ? { chave, map_id: mapId || null } : null,
    ia: isGeminiConfigured(),
    pergunta: PERGUNTA_DO_CONTATO,
  });
});

// ── O ouvido do JOE ─────────────────────────────────────────────────────────
// Uma chamada só: a IA transcreve a resposta e separa o nome (e o cargo). O
// áudio é curto (a tela grava até ~9 s, WAV de 16 kHz): passa inteiro, em base64.
const MINIMO_B64 = 2_000;       // ~1,5 KB: menos que isso não tem fala
const MAXIMO_B64 = 4_000_000;   // ~3 MB: muito acima do que a tela manda

router.post("/prospeccao/ouvir", async (req, res): Promise<void> => {
  const bruto = typeof req.body?.audio === "string" ? req.body.audio : "";
  const audio = bruto.replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
  const mime = mimeDoAudio(req.body?.mime);
  if (!mime) { res.status(415).json({ error: "Formato de áudio não suportado. Grave de novo pelo botão do microfone." }); return; }
  if (audio.length < MINIMO_B64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(audio)) { res.status(400).json({ error: "Não chegou áudio com fala. Fale perto do microfone e tente de novo." }); return; }
  if (audio.length > MAXIMO_B64) { res.status(413).json({ error: "O áudio ficou longo demais. Responda só o nome do contato." }); return; }
  if (!isGeminiConfigured()) { res.status(503).json({ error: "A IA da plataforma não está ligada agora. Digite o nome do contato." }); return; }
  try {
    const texto = await generateJsonFromParts(
      [{ inlineData: { mimeType: mime, data: audio } }, { text: `Pergunta do JOE: "${PERGUNTA_DO_CONTATO}" — o áudio acima é a resposta do vendedor.` }],
      SISTEMA_DO_OUVIDO,
      { temperature: 0, maxOutputTokens: 512, responseJsonSchema: ESQUEMA_DO_OUVIDO },
    );
    res.json(lerOuvido(texto));
  } catch (err) {
    const { status, error } = geminiUserError(err, "Não consegui entender o áudio. Fale de novo ou digite o nome do contato.");
    res.status(status).json(status === 402 ? { error, iaSemSaldo: true } : { error });
  }
});

// ── As visitas na rua (melhorias-65) ─────────────────────────────────────────
// "Registrar visita": o vendedor, no local do cliente, deixa a visita no Histórico do negócio com o ponto do GPS e a
// distância até o ponto do cliente (longe dele, o Histórico diz). Só no negócio que ele alcança no Kanban.
router.post("/prospeccao/visitas", async (req, res): Promise<void> => {
  const v = lerVisita(req.body as Record<string, unknown>);
  if ("erro" in v) { res.status(400).json({ error: v.erro }); return; }
  const oid = ownerId(req);
  const [l] = await db.select({ id: leadsTable.id, empresa: leadsTable.empresa, nome: leadsTable.nome, sellerId: leadsTable.sellerId, lat: leadsTable.latitude, lng: leadsTable.longitude })
    .from(leadsTable).where(and(eq(leadsTable.id, v.leadId), eq(leadsTable.ownerId, oid), condDoAlcance(alcance(req), leadsTable.sellerId))).limit(1);
  if (!l) { res.status(404).json({ error: "Negócio não encontrado." }); return; }
  const distancia = typeof l.lat === "number" && typeof l.lng === "number" ? Math.round(metros({ lat: v.lat, lng: v.lng }, { lat: l.lat, lng: l.lng })) : null;
  const quem = req.user?.name ?? "";
  const { titulo, descricao } = registroDaVisita({ resultado: v.resultado, nota: v.nota, distancia, precisao: v.precisao });
  const [visita] = await db.insert(visitasTable).values({
    ownerId: oid, leadId: l.id, sellerId: l.sellerId, userId: req.user?.userId ?? null, quem,
    latitude: v.lat, longitude: v.lng, precisao: v.precisao, distancia, resultado: v.resultado, nota: v.nota,
  }).returning({ id: visitasTable.id, criadoEm: visitasTable.criadoEm });
  await db.insert(leadHistoryTable).values({ ownerId: oid, leadId: l.id, tipo: "visita", titulo, descricao, operador: quem || "Sistema" });
  res.json({ ok: true, visita: { id: visita.id, criado_em: visita.criadoEm, distancia }, historico: { titulo, descricao }, empresa: l.empresa });
});

// O mapa das visitas: a gestão vê as da equipe; o vendedor, as dele (as que fez e as dos negócios dele).
router.get("/prospeccao/visitas", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const { periodo, desde } = inicioDoPeriodo((req.query as Record<string, unknown>).periodo);
  const a = alcance(req);
  if (a.tipo === "nada") { res.json({ periodo, visitas: [] }); return; }
  const doVendedor = a.tipo === "meus"
    ? or(eq(visitasTable.sellerId, a.sellerId), req.user?.userId ? eq(visitasTable.userId, req.user.userId) : undefined)
    : undefined;
  const linhas = await db.select({
    id: visitasTable.id, lead_id: visitasTable.leadId, quem: visitasTable.quem, lat: visitasTable.latitude, lng: visitasTable.longitude,
    distancia: visitasTable.distancia, resultado: visitasTable.resultado, nota: visitasTable.nota, criado_em: visitasTable.criadoEm,
    empresa: leadsTable.empresa, nome: leadsTable.nome,
  }).from(visitasTable).leftJoin(leadsTable, eq(leadsTable.id, visitasTable.leadId))
    .where(and(eq(visitasTable.ownerId, oid), gte(visitasTable.criadoEm, desde), doVendedor))
    .orderBy(desc(visitasTable.criadoEm)).limit(500);
  res.json({ periodo, visitas: linhas });
});

export default router;
