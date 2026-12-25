// Motor de voz do JOE (texto → áudio) via Google Cloud Text-to-Speech.
//
// IMPORTANTE: essa chamada ficava no FRONT-END com a chave de API exposta direto no
// código-fonte da página (visível pra qualquer um em "Ver código-fonte") — qualquer
// pessoa podia copiar a chave e gerar cobranças na conta Google Cloud do dono do app.
// Movida pra cá: o front-end chama nosso próprio endpoint (/api/joe/tts) e a chave
// nunca sai do servidor.
//
// A chave abaixo é a MESMA que já estava (e já esteve) exposta publicamente — mantida
// como fallback só pra não quebrar a função agora. O ideal é gerar uma chave NOVA no
// Google Cloud Console (a antiga deve ser considerada comprometida) e definir
// GOOGLE_TTS_API_KEY no .env — quando essa variável existir, ela tem prioridade.
const LEGACY_EXPOSED_KEY = ""; // a chave antiga saiu do código (24/12): a voz do Google usa só a GOOGLE_TTS_API_KEY

function getTtsApiKey(): string {
  return process.env.GOOGLE_TTS_API_KEY || LEGACY_EXPOSED_KEY;
}

// ── A voz de graça ──────────────────────────────────────────────────────────
// O Google dá, por mês, 1 milhão de caracteres na Chirp 3 HD e 4 milhões na
// Wavenet. A conversa com o JOE usa a melhor voz enquanto ela é grátis: a Chirp
// até perto do milhão; depois a Wavenet; acabando as duas, a resposta diz
// "vozDoAparelho" e a tela fala com a voz do próprio aparelho. O funil (os áudios
// para os clientes) segue como sempre — só entra na conta, que é a mesma no Google.
// A contagem mora no banco (lib/voz-cota.ts, ligada no boot); sem ela, sem limite.
export type FamiliaDaVoz = "azure" | "chirp" | "wavenet";
export interface CotaDaVoz {
  usado(familia: FamiliaDaVoz, mes: string): Promise<number>;
  somar(familia: FamiliaDaVoz, mes: string, caracteres: number): Promise<void>;
}
let cota: CotaDaVoz | null = null;
export function usarCotaDaVoz(c: CotaDaVoz | null): void { cota = c; }

/** O mês da cobrança do Google (o calendário do Pacífico), AAAA-MM. */
export function mesDaCobrancaDoGoogle(agora: Date = new Date()): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit" }).formatToParts(agora);
  return `${p.find((x) => x.type === "year")?.value}-${p.find((x) => x.type === "month")?.value}`;
}

/** Até onde ir de graça, com folga. JOE_VOZ_LIMITE_CHIRP / _WAVENET mudam (0 = não usar). */
export function limitesGratis(): Record<FamiliaDaVoz, number> {
  const ler = (v: string | undefined, padrao: number) => {
    const n = Number(v);
    return v !== undefined && v.trim() !== "" && Number.isFinite(n) && n >= 0 ? n : padrao;
  };
  return {
    azure: ler(process.env.JOE_VOZ_LIMITE_AZURE, 480_000), // o Azure dá 500 mil por mês no plano gratuito (F0)
    chirp: ler(process.env.JOE_VOZ_LIMITE_CHIRP, 950_000),
    wavenet: ler(process.env.JOE_VOZ_LIMITE_WAVENET, 3_900_000),
  };
}

/** A cota grátis do mês acabou nas duas vozes: quem pediu fala com a voz do aparelho. */
export class SemVozGratis extends Error {
  constructor() { super("A cota grátis de voz do mês acabou."); this.name = "SemVozGratis"; }
}

const caracteres = (t: string) => [...t].length;
async function cabe(familia: FamiliaDaVoz, mes: string, n: number, limite: number): Promise<boolean> {
  if (limite <= 0) return false;
  if (!cota) return true;
  try { return (await cota.usado(familia, mes)) + n <= limite; } catch { return false; } // na dúvida, não gasta
}
async function contar(familia: FamiliaDaVoz, mes: string, n: number): Promise<void> {
  if (cota) await cota.somar(familia, mes, n).catch(() => undefined);
}

export interface JoeVoiceOptions {
  pitch?: number;
  speakingRate?: number;
  /** A voz nova (Chirp 3 HD): só a conversa com o JOE na tela. */
  premium?: boolean;
}

// Sintetiza o texto em áudio (OGG/Opus, base64) usando uma voz Wavenet grave em PT-BR —
// tom ajustado (mais grave, ritmo levemente acelerado) pra soar mais "assistente tipo
// Jarvis" e menos robótico neutro.
// A voz do JOE desde a melhorias-32: Chirp 3 HD, a geração de vozes do Google que
// respira e entoa como gente (masculina, grave e calma, em português do Brasil). Não
// aceita o "pitch" — o tom é o da própria voz. Se ela falhar (voz indisponível na
// conta, por exemplo), cai na Wavenet de antes: o JOE nunca fica mudo por causa disso.
// JOE_VOZ troca a voz sem publicar de novo (ex.: pt-BR-Chirp3-HD-Orus; uma voz que não
// seja Chirp 3 HD, como pt-BR-Wavenet-B, volta à de antes).
// Só a conversa com o JOE na tela pede a voz nova (premium); os áudios do funil para os
// clientes continuam na Wavenet — o mesmo som e o mesmo custo de antes.
const VOZ_PADRAO = "pt-BR-Chirp3-HD-Charon";

export async function synthesizeJoeVoice(text: string, opts: JoeVoiceOptions = {}): Promise<string> {
  const mes = mesDaCobrancaDoGoogle(), n = caracteres(text);
  if (!opts.premium) {
    const audio = await synthesizeJoeVoiceWavenet(text, opts);
    await contar("wavenet", mes, n);
    return audio;
  }
  const limite = limitesGratis();
  // 1º o Azure (a voz "Antonio" do Edge, pela API oficial da Microsoft), quando configurado.
  const azure = configDoAzure();
  if (azure && (await cabe("azure", mes, n, limite.azure))) {
    try {
      const audio = await sintetizarNoAzure(text, azure, opts);
      await contar("azure", mes, n);
      return audio;
    } catch {
      /* cai no Google abaixo */
    }
  }
  const voz = (process.env.JOE_VOZ || VOZ_PADRAO).trim();
  if (/Chirp3-HD/i.test(voz) && (await cabe("chirp", mes, n, limite.chirp))) {
    try {
      const audio = await sintetizar(text, { voice: { languageCode: "pt-BR", name: voz }, audioConfig: { audioEncoding: "OGG_OPUS", sampleRateHertz: 24000, speakingRate: opts.speakingRate ?? 1.0 } });
      await contar("chirp", mes, n);
      return audio;
    } catch {
      /* cai na Wavenet abaixo */
    }
  }
  if (!(await cabe("wavenet", mes, n, limite.wavenet))) throw new SemVozGratis();
  const audio = await synthesizeJoeVoiceWavenet(text, opts);
  await contar("wavenet", mes, n);
  return audio;
}

// ── A ElevenLabs: a voz do JOE criada na conta da ElevenLabs ─────────────────
// Com ELEVENLABS_API_KEY no servidor (uma chave da conta com acesso a "Text to
// Speech"), a conversa com o JOE na tela fala com a voz dele na ElevenLabs, antes do
// Azure e do Google. JOE_VOZ_ELEVENLABS troca a voz e JOE_VOZ_ELEVENLABS_MODELO, o
// modelo (o padrão é o multilíngue, o de melhor português). Os ajustes da voz são os
// salvos nela, lá na ElevenLabs. Se ela falhar (sem crédito, chave recusada, voz
// apagada), a fala segue com a próxima voz e o motivo vai para o log.
export const VOZ_ELEVENLABS_PADRAO = "QDhxvcSL6PDvnWomK3LX";
const MODELO_ELEVENLABS_PADRAO = "eleven_multilingual_v2";
type ConfigDaElevenLabs = { chave: string; voz: string; modelo: string };
type Ambiente = Record<string, string | undefined>;
const semAspas = (v: string | undefined) => (v ?? "").trim().replace(/^["']+|["']+$/g, "").trim();

/**
 * Onde está a chave da ElevenLabs: em ELEVENLABS_API_KEY ou, se não, numa variável
 * parecida (com espaço no nome, ELEVENLABS_KEY...). As de voz, modelo e endereço não
 * contam. Aspas em volta saem. Daqui só o NOME vai para log.
 */
export function chaveDaElevenLabs(env: Ambiente = process.env): { nome: string; chave: string } | null {
  const direta = semAspas(env.ELEVENLABS_API_KEY);
  if (direta) return { nome: "ELEVENLABS_API_KEY", chave: direta };
  for (const [nome, valor] of Object.entries(env)) {
    if (!/ELEVEN/i.test(nome) || /VOZ|VOICE|MODEL|URL/i.test(nome)) continue;
    const v = semAspas(valor);
    if (v) return { nome, chave: v };
  }
  return null;
}

/** A frase do boot: se a voz da ElevenLabs está ligada e por qual variável (só nomes, nunca a chave). */
export function situacaoDaElevenLabs(env: Ambiente = process.env): string {
  const achou = chaveDaElevenLabs(env);
  const voz = semAspas(env.JOE_VOZ_ELEVENLABS) || VOZ_ELEVENLABS_PADRAO;
  if (achou) return `[voz] ElevenLabs ligada: a chave está em ${JSON.stringify(achou.nome)}, voz ${voz} — o JOE fala com a voz dele`;
  const nomes = Object.keys(env).filter((n) => /ELEVEN/i.test(n)).map((n) => JSON.stringify(n));
  if (nomes.length) return `[voz] ElevenLabs desligada: ${nomes.join(", ")} sem valor — o JOE fala com a voz de reserva`;
  return "[voz] ElevenLabs desligada: o servidor não tem a variável ELEVENLABS_API_KEY — o JOE fala com a voz de reserva";
}

function configDaElevenLabs(): ConfigDaElevenLabs | null {
  const achou = chaveDaElevenLabs();
  if (!achou) return null;
  return {
    chave: achou.chave,
    voz: semAspas(process.env.JOE_VOZ_ELEVENLABS) || VOZ_ELEVENLABS_PADRAO,
    modelo: semAspas(process.env.JOE_VOZ_ELEVENLABS_MODELO) || MODELO_ELEVENLABS_PADRAO,
  };
}

/** A ElevenLabs recusou: o status e o motivo que ela deu (a chave nunca entra). */
export class ErroDaElevenLabs extends Error {
  readonly status: number;
  constructor(status: number, motivo: string) {
    super(`ElevenLabs ${status}${motivo ? ` (${motivo})` : ""}`);
    this.name = "ErroDaElevenLabs";
    this.status = status;
  }
}

function motivoDaElevenLabs(corpo: string): string {
  try {
    const d = (JSON.parse(corpo) as { detail?: unknown })?.detail;
    if (typeof d === "string") return d.slice(0, 160);
    const o = d as { status?: string; message?: string } | undefined;
    return [o?.status, o?.message].filter(Boolean).join(": ").slice(0, 160);
  } catch {
    return corpo.replace(/\s+/g, " ").slice(0, 160);
  }
}

async function sintetizarNaElevenLabs(text: string, cfg: ConfigDaElevenLabs): Promise<string> {
  // ELEVENLABS_URL: só para os testes.
  const base = (process.env.ELEVENLABS_URL || "https://api.elevenlabs.io").replace(/\/+$/, "");
  const r = await fetch(`${base}/v1/text-to-speech/${encodeURIComponent(cfg.voz)}?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "xi-api-key": cfg.chave, "Content-Type": "application/json", Accept: "audio/mpeg" },
    body: JSON.stringify({ text, model_id: cfg.modelo }),
    signal: AbortSignal.timeout(25_000),
  });
  if (!r.ok) throw new ErroDaElevenLabs(r.status, motivoDaElevenLabs(await r.text().catch(() => "")));
  const audio = Buffer.from(await r.arrayBuffer());
  if (!audio.length) throw new ErroDaElevenLabs(r.status, "sem áudio");
  return audio.toString("base64");
}

/** O áudio de uma fala do JOE e o formato dele (a tela monta o "data:" com o mime). */
export type FalaDoJoe = { audioContent: string; mime: string };

/**
 * A voz da conversa com o JOE: a da ElevenLabs, quando configurada; senão (ou se ela
 * falhar), a de sempre — Azure, Google ou, sem cota, SemVozGratis (voz do aparelho).
 */
export async function falaDoJoe(text: string, opts: JoeVoiceOptions = {}, aoFalhar?: (err: Error) => void): Promise<FalaDoJoe> {
  const eleven = opts.premium ? configDaElevenLabs() : null;
  if (eleven) {
    try {
      return { audioContent: await sintetizarNaElevenLabs(text, eleven), mime: "audio/mpeg" };
    } catch (err) {
      aoFalhar?.(err instanceof Error ? err : new Error(String(err)));
    }
  }
  return { audioContent: await synthesizeJoeVoice(text, opts), mime: "audio/ogg" };
}

// ── O Azure (Microsoft) — a mesma voz neural do Edge, pela API oficial ────────
// AZURE_SPEECH_KEY e AZURE_SPEECH_REGION (o recurso "Speech" no portal do Azure; o
// plano gratuito F0 dá 500 mil caracteres por mês). JOE_VOZ_AZURE troca a voz.
type ConfigAzure = { chave: string; regiao: string; voz: string };
function configDoAzure(): ConfigAzure | null {
  const chave = (process.env.AZURE_SPEECH_KEY || "").trim(), regiao = (process.env.AZURE_SPEECH_REGION || "").trim();
  if (!chave || !regiao) return null;
  return { chave, regiao, voz: (process.env.JOE_VOZ_AZURE || "pt-BR-AntonioNeural").trim() };
}
const xml = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
/** O SSML que o Azure fala (exportado para os testes). */
export function ssmlDoAzure(texto: string, voz: string, velocidade = 1): string {
  const rate = `${Math.round((velocidade - 1) * 100)}%`;
  return `<speak version="1.0" xml:lang="pt-BR"><voice name="${xml(voz)}"><prosody rate="${rate}">${xml(texto)}</prosody></voice></speak>`;
}
async function sintetizarNoAzure(text: string, cfg: ConfigAzure, opts: JoeVoiceOptions): Promise<string> {
  // AZURE_TTS_URL: só para os testes; em produção, o endereço da região.
  const endereco = process.env.AZURE_TTS_URL || `https://${cfg.regiao}.tts.speech.microsoft.com/cognitiveservices/v1`;
  const response = await fetch(endereco, {
    method: "POST",
    headers: {
      "Ocp-Apim-Subscription-Key": cfg.chave,
      "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": "ogg-24khz-16bit-mono-opus",
      "User-Agent": "joeapp",
    },
    body: ssmlDoAzure(text, cfg.voz, opts.speakingRate ?? 1),
  });
  if (!response.ok) throw new Error(`Falha na síntese de voz (Azure): ${response.status}`);
  const audio = Buffer.from(await response.arrayBuffer());
  if (!audio.length) throw new Error("O Azure não devolveu áudio.");
  return audio.toString("base64");
}

// O endereço do site vai como Referer: uma chave do Google restrita ao site (criada
// para o navegador) recusa o pedido do servidor sem ele. O ideal continua sendo uma
// chave de servidor só para a Text-to-Speech (GOOGLE_TTS_API_KEY).
const SITE = () => `${(process.env.APP_URL || "https://joeapp.com.br").replace(/\/+$/, "")}/`;

async function sintetizar(text: string, corpo: { voice: Record<string, unknown>; audioConfig: Record<string, unknown> }): Promise<string> {
  // GOOGLE_TTS_URL: só para os testes (um Google de mentira); em produção, o endereço do Google.
  const endereco = process.env.GOOGLE_TTS_URL || "https://texttospeech.googleapis.com/v1/text:synthesize";
  const response = await fetch(`${endereco}?key=${getTtsApiKey()}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Referer: SITE() },
    body: JSON.stringify({ input: { text }, ...corpo }),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Falha na síntese de voz (Google TTS): ${response.status} ${detail}`.trim());
  }
  const data = (await response.json()) as { audioContent?: string };
  if (!data.audioContent) throw new Error("Google TTS não retornou áudio.");
  return data.audioContent;
}

async function synthesizeJoeVoiceWavenet(text: string, opts: JoeVoiceOptions = {}): Promise<string> {
  const apiKey = getTtsApiKey();
  const pitch = opts.pitch ?? -6.5;
  const speakingRate = opts.speakingRate ?? 1.06;

  const endereco = process.env.GOOGLE_TTS_URL || "https://texttospeech.googleapis.com/v1/text:synthesize";
  const response = await fetch(`${endereco}?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Referer: SITE() },
    body: JSON.stringify({
      input: { text },
      voice: { languageCode: "pt-BR", name: "pt-BR-Wavenet-B" },
      audioConfig: {
        audioEncoding: "OGG_OPUS",
        sampleRateHertz: 24000,
        pitch,
        speakingRate,
      },
    }),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Falha na síntese de voz (Google TTS): ${response.status} ${detail}`.trim());
  }

  const data = (await response.json()) as { audioContent?: string };
  if (!data.audioContent) throw new Error("Google TTS não retornou áudio.");
  return data.audioContent;
}
