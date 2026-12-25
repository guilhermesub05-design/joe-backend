import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { synthesizeJoeVoice, usarCotaDaVoz, mesDaCobrancaDoGoogle, SemVozGratis, ssmlDoAzure, falaDoJoe, VOZ_ELEVENLABS_PADRAO, chaveDaElevenLabs, situacaoDaElevenLabs, type CotaDaVoz } from "./joe_voice.ts";

// Um Google de mentira na porta livre: anota a voz pedida; com "falhar", a Chirp responde 400.
// Também faz o Azure (/azure): anota "azure:<voz>"; com falharAzure, responde 401.
const referers: string[] = [];
async function comGoogleDeMentira(falharChirp: boolean, fn: (vozes: string[]) => Promise<void>, falharAzure = false) {
  const vozes: string[] = [];
  const srv = http.createServer(async (req, res) => {
    let corpo = ""; for await (const c of req) corpo += c;
    if (req.url?.startsWith("/azure")) {
      vozes.push(`azure:${(corpo.match(/<voice name="([^"]+)"/) || [])[1]}`);
      if (falharAzure || req.headers["ocp-apim-subscription-key"] !== "chave-azure") { res.writeHead(401); res.end(); return; }
      res.writeHead(200, { "Content-Type": "audio/ogg" }); res.end(Buffer.from("OggS-azure")); return;
    }
    referers.push(String(req.headers.referer ?? ""));
    const voz = JSON.parse(corpo).voice?.name ?? "";
    vozes.push(voz);
    if (falharChirp && /Chirp3/.test(voz)) { res.writeHead(400); res.end("{}"); return; }
    res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ audioContent: "AAAA" }));
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const antes = { url: process.env.GOOGLE_TTS_URL, voz: process.env.JOE_VOZ };
  const porta = (srv.address() as { port: number }).port;
  process.env.GOOGLE_TTS_URL = `http://127.0.0.1:${porta}/tts`;
  process.env.AZURE_TTS_URL = `http://127.0.0.1:${porta}/azure`;
  delete process.env.JOE_VOZ;
  try { await fn(vozes); } finally {
    srv.close();
    if (antes.url === undefined) delete process.env.GOOGLE_TTS_URL; else process.env.GOOGLE_TTS_URL = antes.url;
    if (antes.voz !== undefined) process.env.JOE_VOZ = antes.voz;
  }
}

test("a voz nova (Chirp 3 HD) só na conversa com o JOE; o funil continua na Wavenet", async () => {
  await comGoogleDeMentira(false, async (vozes) => {
    assert.equal(await synthesizeJoeVoice("Imediatamente, Chefe.", { premium: true }), "AAAA");
    assert.equal(await synthesizeJoeVoice("Olá! Aqui é o JOE."), "AAAA");
    assert.deepEqual(vozes, ["pt-BR-Chirp3-HD-Charon", "pt-BR-Wavenet-B"]);
  });
});

test("se a Chirp falhar, a Wavenet fala no lugar; JOE_VOZ fora da Chirp volta à voz de antes", async () => {
  await comGoogleDeMentira(true, async (vozes) => {
    assert.equal(await synthesizeJoeVoice("Tudo em ordem.", { premium: true }), "AAAA");
    process.env.JOE_VOZ = "pt-BR-Wavenet-B";
    try { assert.equal(await synthesizeJoeVoice("Tudo em ordem.", { premium: true }), "AAAA"); } finally { delete process.env.JOE_VOZ; }
    assert.deepEqual(vozes, ["pt-BR-Chirp3-HD-Charon", "pt-BR-Wavenet-B", "pt-BR-Wavenet-B"]);
  });
});

// A contagem em memória (no app, é o banco): mês|voz → caracteres.
function cotaNaMemoria(quebrada = false) {
  const m = new Map<string, number>();
  const cota: CotaDaVoz = {
    async usado(f, mes) { if (quebrada) throw new Error("banco fora"); return m.get(`${mes}|${f}`) ?? 0; },
    async somar(f, mes, n) { m.set(`${mes}|${f}`, (m.get(`${mes}|${f}`) ?? 0) + n); },
  };
  return { m, cota };
}
async function comLimites(chirp: string, wavenet: string, fn: () => Promise<void>) {
  process.env.JOE_VOZ_LIMITE_CHIRP = chirp; process.env.JOE_VOZ_LIMITE_WAVENET = wavenet;
  try { await fn(); } finally { delete process.env.JOE_VOZ_LIMITE_CHIRP; delete process.env.JOE_VOZ_LIMITE_WAVENET; usarCotaDaVoz(null); }
}

test("de graça: a Chirp até o limite do mês, depois a Wavenet, depois a voz do aparelho (sem chamar o Google); o funil só conta", async () => {
  const { m, cota } = cotaNaMemoria();
  usarCotaDaVoz(cota);
  await comLimites("30", "40", () => comGoogleDeMentira(false, async (vozes) => {
    const mes = mesDaCobrancaDoGoogle();
    await synthesizeJoeVoice("Imediatamente, Chefe.", { premium: true });   // 21 → Chirp (21 de 30)
    await synthesizeJoeVoice("Tudo em ordem.", { premium: true });          // 14 → não cabe na Chirp (35) → Wavenet (14 de 40)
    await synthesizeJoeVoice("Abri o Kanban, Chefe.", { premium: true });   // 21 → Wavenet (35 de 40)
    await assert.rejects(synthesizeJoeVoice("Mais alguma coisa?", { premium: true }), SemVozGratis); // 18: não cabe em nenhuma
    assert.deepEqual(vozes, ["pt-BR-Chirp3-HD-Charon", "pt-BR-Wavenet-B", "pt-BR-Wavenet-B"]);
    await synthesizeJoeVoice("Olá! Aqui é o JOE.");                         // o funil: fala mesmo passando do limite, e conta
    assert.equal(vozes.at(-1), "pt-BR-Wavenet-B");
    assert.deepEqual(Object.fromEntries(m), { [`${mes}|chirp`]: 21, [`${mes}|wavenet`]: 53 });
  }));
});

test("a Chirp que falha não entra na conta; sem conseguir ler a conta, não gasta (voz do aparelho)", async () => {
  const a = cotaNaMemoria();
  usarCotaDaVoz(a.cota);
  await comLimites("100", "100", () => comGoogleDeMentira(true, async (vozes) => {
    const mes = mesDaCobrancaDoGoogle();
    await synthesizeJoeVoice("Tudo em ordem.", { premium: true });
    assert.deepEqual(vozes, ["pt-BR-Chirp3-HD-Charon", "pt-BR-Wavenet-B"]);
    assert.deepEqual(Object.fromEntries(a.m), { [`${mes}|wavenet`]: 14 });
  }));
  usarCotaDaVoz(cotaNaMemoria(true).cota);
  await comLimites("100", "100", () => comGoogleDeMentira(false, async (vozes) => {
    await assert.rejects(synthesizeJoeVoice("Tudo em ordem.", { premium: true }), SemVozGratis);
    assert.deepEqual(vozes, []);
  }));
});

test("o mês da conta é o do Google (o calendário do Pacífico)", () => {
  assert.equal(mesDaCobrancaDoGoogle(new Date("2026-11-01T05:00:00Z")), "2026-10"); // 22h do dia 31 na Califórnia
  assert.equal(mesDaCobrancaDoGoogle(new Date("2026-11-01T09:30:00Z")), "2026-11");
});

async function comAzure(fn: () => Promise<void>) {
  process.env.AZURE_SPEECH_KEY = "chave-azure"; process.env.AZURE_SPEECH_REGION = "brazilsouth";
  try { await fn(); } finally { delete process.env.AZURE_SPEECH_KEY; delete process.env.AZURE_SPEECH_REGION; delete process.env.AZURE_TTS_URL; usarCotaDaVoz(null); }
}

test("com o Azure configurado, a conversa fala primeiro com o Antonio (a voz do Edge, pela API oficial), dentro da cota grátis", async () => {
  const { m, cota } = cotaNaMemoria();
  usarCotaDaVoz(cota);
  await comAzure(() => comGoogleDeMentira(false, async (vozes) => {
    const mes = mesDaCobrancaDoGoogle();
    assert.equal(await synthesizeJoeVoice("Imediatamente, Chefe.", { premium: true }), Buffer.from("OggS-azure").toString("base64"));
    assert.deepEqual(vozes, ["azure:pt-BR-AntonioNeural"]);
    assert.deepEqual(Object.fromEntries(m), { [`${mes}|azure`]: 21 });
    await synthesizeJoeVoice("Olá! Aqui é o JOE.");                         // o funil não usa o Azure
    assert.equal(vozes.at(-1), "pt-BR-Wavenet-B");
  }));
});

test("o Azure que falha (ou sem cota) passa a vez para o Google; o Google recebe o endereço do site como Referer", async () => {
  referers.length = 0;
  await comAzure(() => comGoogleDeMentira(false, async (vozes) => {
    await synthesizeJoeVoice("Tudo em ordem.", { premium: true });
    assert.deepEqual(vozes, ["azure:pt-BR-AntonioNeural", "pt-BR-Chirp3-HD-Charon"]);
  }, true));
  process.env.JOE_VOZ_LIMITE_AZURE = "0";
  try {
    await comAzure(() => comGoogleDeMentira(false, async (vozes) => {
      await synthesizeJoeVoice("Tudo em ordem.", { premium: true });
      assert.deepEqual(vozes, ["pt-BR-Chirp3-HD-Charon"]);
    }));
  } finally { delete process.env.JOE_VOZ_LIMITE_AZURE; }
  assert.ok(referers.length >= 2 && referers.every((r) => r === "https://joeapp.com.br/"), JSON.stringify(referers));
});

test("o SSML do Azure escapa o texto e leva a velocidade", () => {
  assert.equal(ssmlDoAzure('R&D <ok> "já"', "pt-BR-AntonioNeural", 1.1),
    '<speak version="1.0" xml:lang="pt-BR"><voice name="pt-BR-AntonioNeural"><prosody rate="10%">R&amp;D &lt;ok&gt; &quot;já&quot;</prosody></voice></speak>');
});

test("com a ElevenLabs configurada, a conversa fala com a voz do JOE de lá; se ela falhar, passa a vez e conta o motivo; o funil não usa", async () => {
  usarCotaDaVoz(null);
  const pedidos: { voz: string; modelo: string; chave: string; formato: string }[] = [];
  let falhar = false;
  const srv = http.createServer(async (req, res) => {
    let corpo = ""; for await (const c of req) corpo += c;
    const u = new URL(req.url ?? "/", "http://x");
    pedidos.push({ voz: decodeURIComponent(u.pathname.split("/").pop() ?? ""), modelo: JSON.parse(corpo).model_id,
      chave: String(req.headers["xi-api-key"] ?? ""), formato: u.searchParams.get("output_format") ?? "" });
    if (falhar) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: { status: "quota_exceeded", message: "This request exceeds your quota." } }));
      return;
    }
    res.writeHead(200, { "Content-Type": "audio/mpeg" }); res.end(Buffer.from("ID3-eleven"));
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  process.env.ELEVENLABS_URL = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  process.env.ELEVENLABS_API_KEY = "chave-eleven";
  try {
    await comGoogleDeMentira(false, async (vozes) => {
      assert.deepEqual(await falaDoJoe("Imediatamente, Chefe.", { premium: true }),
        { audioContent: Buffer.from("ID3-eleven").toString("base64"), mime: "audio/mpeg" });
      assert.deepEqual(pedidos[0], { voz: VOZ_ELEVENLABS_PADRAO, modelo: "eleven_multilingual_v2", chave: "chave-eleven", formato: "mp3_44100_128" });
      assert.equal(vozes.length, 0);
      assert.deepEqual(await falaDoJoe("Olá! Aqui é o JOE."), { audioContent: "AAAA", mime: "audio/ogg" });
      assert.equal(pedidos.length, 1);
      falhar = true;
      const motivos: string[] = [];
      assert.deepEqual(await falaDoJoe("De novo.", { premium: true }, (e) => motivos.push(e.message)), { audioContent: "AAAA", mime: "audio/ogg" });
      assert.match(motivos[0] ?? "", /401.*quota_exceeded/);
      falhar = false;
      process.env.JOE_VOZ_ELEVENLABS = "outraVoz123";
      await falaDoJoe("Outra.", { premium: true });
      assert.equal(pedidos.at(-1)?.voz, "outraVoz123");
    });
  } finally {
    srv.close();
    delete process.env.ELEVENLABS_URL; delete process.env.ELEVENLABS_API_KEY; delete process.env.JOE_VOZ_ELEVENLABS;
  }
});

test("a chave da ElevenLabs: o nome certo, um nome com espaço e aspas em volta; o log do boot diz só o nome", () => {
  assert.deepEqual(chaveDaElevenLabs({ ELEVENLABS_API_KEY: " sk_abc " }), { nome: "ELEVENLABS_API_KEY", chave: "sk_abc" });
  assert.deepEqual(chaveDaElevenLabs({ "ELEVENLABS_API_KEY ": '"sk_abc"' }), { nome: "ELEVENLABS_API_KEY ", chave: "sk_abc" });
  assert.deepEqual(chaveDaElevenLabs({ ELEVENLABS_KEY: "sk_xyz", JOE_VOZ_ELEVENLABS: "voz1" }), { nome: "ELEVENLABS_KEY", chave: "sk_xyz" });
  assert.equal(chaveDaElevenLabs({ JOE_VOZ_ELEVENLABS: "voz1", ELEVENLABS_URL: "http://x" }), null);
  assert.equal(chaveDaElevenLabs({ ELEVENLABS_API_KEY: "  " }), null);
  const ligada = situacaoDaElevenLabs({ ELEVENLABS_API_KEY: "sk_segredo123" });
  assert.match(ligada, /ligada: a chave está em "ELEVENLABS_API_KEY", voz QDhxvcSL6PDvnWomK3LX/);
  assert.ok(!ligada.includes("sk_segredo123"));
  assert.match(situacaoDaElevenLabs({ ELEVENLABS_API_KEY: "" }), /desligada: "ELEVENLABS_API_KEY" sem valor/);
  assert.match(situacaoDaElevenLabs({ PATH: "/bin" }), /não tem a variável ELEVENLABS_API_KEY/);
});
