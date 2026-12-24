// A chave do Google Maps da prospecção (melhorias-60). O nome certo no hPanel é GOOGLE_MAPS_BROWSER_KEY, mas é fácil
// errar um detalhe: espaço, minúscula, "API" no meio, o "=valor" colado no nome, aspas no valor. Estas regras acham
// a chave nesses casos — nunca a do Gemini, que também começa com AIza — e descrevem para o log só os NOMES das
// variáveis (com qualquer pedaço com cara de chave mascarado), nunca um valor.
export const NOME_DA_CHAVE = "GOOGLE_MAPS_BROWSER_KEY";
const CHAVE_GOOGLE = /AIza[0-9A-Za-z_-]{35}/;
const normal = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const limpa = (v: string | undefined): string => String(v ?? "").trim().replace(/^["'`]+|["'`]+$/g, "").trim();
const APELIDOS = new Set([
  "GOOGLEMAPSBROWSERKEY", "GOOGLEMAPSAPIKEY", "GOOGLEMAPSKEY", "GOOGLEMAPSJSKEY", "GOOGLEMAPSBROWSERAPIKEY", "GOOGLEMAPKEY",
  "GOOGLEMAPAPIKEY", "MAPSAPIKEY", "MAPSKEY", "VITEGOOGLEMAPSAPIKEY", "NEXTPUBLICGOOGLEMAPSAPIKEY", "CHAVEGOOGLEMAPS", "CHAVEDOGOOGLEMAPS",
]);
// Nomes que nunca são a chave do mapa, mesmo com uma chave do Google dentro (a IA e a voz têm as suas).
const OUTRAS = /GEMINI|TTS|VOICE|VOZ|SPEECH|VERTEX|GENAI/;

export type ChaveDoMapa = { chave: string | null; origem: "exata" | "parecida" | null };

/** A chave do mapa no ambiente: o nome certo primeiro; depois um nome parecido; por fim, o "=valor" colado no nome. */
export function chaveDoMapa(env: Record<string, string | undefined>): ChaveDoMapa {
  const exata = limpa(env[NOME_DA_CHAVE]);
  if (exata) return { chave: exata, origem: "exata" };
  const candidatos = Object.entries(env).filter(([nome]) => normal(nome).includes("MAP") && !OUTRAS.test(normal(nome)));
  for (const [nome, valor] of candidatos) {
    const v = limpa(valor);
    if (APELIDOS.has(normal(nome)) && v) return { chave: v, origem: "parecida" };
  }
  for (const [nome, valor] of candidatos) {
    const m = limpa(valor).match(CHAVE_GOOGLE) ?? nome.match(CHAVE_GOOGLE);
    if (m) return { chave: m[0], origem: "parecida" };
  }
  return { chave: null, origem: null };
}

/** Para o log do arranque: os nomes com GOOGLE ou MAP, sem valor (pedaço com cara de chave ou "=..." vira […]). */
export function nomesParecidos(env: Record<string, string | undefined>): string[] {
  return Object.keys(env).filter((n) => /GOOGLE|MAP/i.test(n))
    .map((n) => n.replace(/=.*$/s, "=[…]").replace(/AIza[0-9A-Za-z_-]*/g, "[…]").replace(/[A-Za-z0-9_-]{40,}/g, "[…]").slice(0, 60))
    .sort();
}
