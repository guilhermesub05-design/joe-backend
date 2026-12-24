import { Router, type IRouter } from "express";
import { falaDoJoe, SemVozGratis, mesDaCobrancaDoGoogle, situacaoDaElevenLabs } from "../lib/joe_voice";
import { logger } from "../lib/logger";
import { vozDoCliente } from "../lib/voz-da-empresa";

// No boot, uma linha no log diz se a voz da ElevenLabs está ligada e por qual variável.
logger.info(situacaoDaElevenLabs());

const avisado = new Set<string>();
// A ElevenLabs que falha vai para o log uma vez a cada meia hora por motivo (não a cada fala).
const avisoDaElevenLabs = new Map<string, number>();

const router: IRouter = Router();

// ── JOE — voz (texto → áudio) ────────────────────────────────────────
// A chave do Google Cloud TTS mora no servidor (lib/joe_voice.ts); o front-end só
// manda o texto e recebe o áudio pronto em base64.
router.post("/joe/tts", async (req, res): Promise<void> => {
  const text = String(req.body?.text || "").trim();
  if (!text) {
    res.status(400).json({ error: "Nenhum texto para converter em voz." });
    return;
  }
  // Textos muito longos custam caro e demoram — corta em ~1200 caracteres (o
  // suficiente pra qualquer resposta falada do JOE) em vez de recusar de vez.
  const trimmed = text.length > 1200 ? text.slice(0, 1200) : text;
  // melhorias-101: a empresa cliente fala pela conta de IA dela; sem conta (ou com a conta falhando), a
  // tela usa a voz do aparelho. A voz "JOE" da ElevenLabs fica só para a empresa da plataforma.
  const doCliente = await vozDoCliente(trimmed, (e) => {
    const motivo = e.message.replace(/Bearer\s+\S+/g, "Bearer …").slice(0, 160);
    if (Date.now() - (avisoDaElevenLabs.get(`cliente:${motivo}`) ?? 0) < 30 * 60_000) return;
    avisoDaElevenLabs.set(`cliente:${motivo}`, Date.now());
    req.log.warn(`[voz] a conta de IA da empresa não deu a voz — ${motivo}; a tela fala com a voz do aparelho`);
  });
  if (doCliente !== "plataforma") {
    res.json(doCliente ?? { vozDoAparelho: true });
    return;
  }
  try {
    const fala = await falaDoJoe(trimmed, { premium: true }, (e) => {
      const motivo = e.message.replace(/key=[^&\s"]+/g, "key=…").slice(0, 220);
      if (Date.now() - (avisoDaElevenLabs.get(motivo) ?? 0) < 30 * 60_000) return;
      avisoDaElevenLabs.set(motivo, Date.now());
      req.log.warn(`[voz] a ElevenLabs falhou — ${motivo}; o JOE falou com a voz de reserva`);
    });
    res.json(fala);
  } catch (err) {
    if (err instanceof SemVozGratis) {
      // A cota grátis do mês acabou: a tela fala com a voz do aparelho (de graça).
      const mes = mesDaCobrancaDoGoogle();
      if (!avisado.has(mes)) { avisado.add(mes); req.log.warn("[voz] a cota grátis do Google acabou neste mês — o JOE fala com a voz do aparelho até o mês virar"); }
      res.json({ vozDoAparelho: true });
      return;
    }
    const motivo = (err instanceof Error ? err.message : String(err)).replace(/key=[^&\s"]+/g, "key=…").slice(0, 220);
    req.log.error({ err }, `Falha ao sintetizar voz do JOE — ${motivo}`);
    res.status(502).json({ error: err instanceof Error ? err.message : "Falha ao gerar áudio." });
  }
});

export default router;
