import { test } from "node:test";
import assert from "node:assert/strict";
import { Descansos, type Falha } from "./falhas.ts";
import { alvoDaFalha, type Plano, type Tentativa } from "./revezamento.ts";
import { avisosDeFora, mensagemDePrazo, problemasDasTentativas, problemasGuardados } from "./avisos.ts";

const NOMES = { claude: "Claude (Anthropic)", gemini: "Gemini (Google)", openai: "OpenAI" };
const plano = (provedor: string, rotuloChave: "principal" | "reserva", modelo = "m1"): Plano =>
  ({ provedor, modelo, chave: "x", idChave: `${provedor}-${rotuloChave}`, rotuloChave });
const falha = (tipo: Falha["tipo"], extra: Partial<Falha> = {}): Falha => ({ tipo, status: 400, frase: "", ...extra });
const tentou = (p: Plano, f: Falha): Tentativa => ({ plano: p, falha: f, ms: 300 });
const SEM_CREDITO = "A Claude (Anthropic) está sem crédito ou com a cota do dia esgotada. Respondi com a Gemini (Google).";

test("Claude sem crédito e a Gemini respondeu: o aviso diz o motivo e quem respondeu", () => {
  const t = [tentou(plano("claude", "principal"), falha("cota-dia"))];
  assert.deepEqual(avisosDeFora(problemasDasTentativas(t), { provedor: "gemini", rotuloChave: "reserva" }, NOMES), [SEM_CREDITO]);
});

test("na pergunta seguinte o Claude sai da fila calado, e o aviso continua", () => {
  const d = new Descansos(() => 1_000);
  const c = plano("claude", "principal");
  d.marcar(alvoDaFalha(c, falha("cota-dia")), 3_600_000, "cota-dia");
  const probs = problemasGuardados([c, plano("gemini", "reserva")], d);
  assert.equal(probs.length, 1);
  assert.deepEqual(avisosDeFora(probs, { provedor: "gemini", rotuloChave: "reserva" }, NOMES), [SEM_CREDITO]);
});

test("falha passageira não vira aviso; cota grátis e chave recusada dizem o motivo certo", () => {
  const t = [
    tentou(plano("gemini", "principal"), falha("sobrecarga", { status: 503 })),
    tentou(plano("gemini", "principal", "m2"), falha("cota-dia", { status: 429, gratuito: true })),
    tentou(plano("openai", "principal"), falha("chave", { status: 401 })),
  ];
  assert.deepEqual(avisosDeFora(problemasDasTentativas(t), { provedor: "gemini", rotuloChave: "reserva" }, NOMES), [
    "A chave principal da Gemini (Google) está com a cota grátis do dia esgotada. Respondi com a chave reserva.",
    "A OpenAI teve a chave recusada (confira em Minha IA). Respondi com a Gemini (Google).",
  ]);
});

test("a mesma chave respondeu com outro modelo: sem aviso; ninguém respondeu: sem o 'respondi'", () => {
  const t = [tentou(plano("gemini", "reserva", "m1"), falha("cota-dia"))];
  assert.deepEqual(avisosDeFora(problemasDasTentativas(t), { provedor: "gemini", rotuloChave: "reserva" }, NOMES), []);
  assert.deepEqual(avisosDeFora(problemasDasTentativas(t), null, NOMES), ["A Gemini (Google) está sem crédito ou com a cota do dia esgotada."]);
});

test("o prazo: com o tempo cheio, fala dos 45s; no fim da pergunta, fala do tempo da pergunta", () => {
  assert.equal(mensagemDePrazo("Gemini (Google)", 50_000, 45_000, 50_000), "A Gemini (Google) não respondeu dentro do prazo (45s por tentativa).");
  assert.equal(mensagemDePrazo("Gemini (Google)", 8_900, 45_000, 50_000),
    "A Gemini (Google) está lenta agora e esta pergunta passou do tempo que eu espero (50s). Tente de novo em instantes.");
});

test("AvisoDaPergunta: um aviso só e honesto nos três desfechos", async () => {
  const { AvisoDaPergunta } = await import("./avisos.ts");
  const N = { gemini: "Gemini (Google)", claude: "Claude (Anthropic)" };
  // 1) o escolhido respondeu: nenhum aviso
  const a = new AvisoDaPergunta(); a.registrar([], { provedor: "gemini", rotuloChave: "principal" });
  assert.deepEqual(a.texto(N), []);
  // 2) o escolhido caiu e a reserva respondeu: UM aviso, dizendo quem respondeu (mesmo com duas voltas)
  const b = new AvisoDaPergunta();
  b.registrar([{ provedor: "gemini", rotuloChave: "principal", tipo: "sobrecarga" }], { provedor: "claude", rotuloChave: "principal" });
  b.registrar([{ provedor: "gemini", rotuloChave: "principal", tipo: "tempo" }], { provedor: "claude", rotuloChave: "principal" });
  assert.deepEqual(b.texto(N), ["A Gemini (Google) estava sobrecarregada. Quem respondeu foi a Claude (Anthropic)."]);
  const r = new AvisoDaPergunta();
  r.registrar([{ provedor: "gemini", rotuloChave: "principal", tipo: "sobrecarga" }], { provedor: "gemini", rotuloChave: "reserva" });
  assert.deepEqual(r.texto(N), ["A chave principal da Gemini (Google) estava sobrecarregada. Quem respondeu foi a chave reserva da Gemini (Google)."]);
  // 3) a reserva também falhou (ou passou do tempo): nenhum "respondeu", mesmo depois de uma volta que deu certo
  const c = new AvisoDaPergunta();
  c.registrar([{ provedor: "gemini", rotuloChave: "principal", tipo: "sobrecarga" }], { provedor: "claude", rotuloChave: "principal" });
  c.falha([{ provedor: "claude", rotuloChave: "principal", tipo: "tempo" }]);
  assert.deepEqual(c.texto(N), []);
  const d = new AvisoDaPergunta(); d.falha(); assert.deepEqual(d.texto(N), []);
});
