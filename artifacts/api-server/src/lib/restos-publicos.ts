// ─────────────────────────────────────────────────────────────────────────────
// Restos na pasta pública que o servidor não serve
//
// O express.static serve TUDO o que está em public/. Lá ficaram cópias velhas
// do app (index-1.html, index-2.html, index.html.bak) e um dump de código
// (ialead_api_codigo.txt) — com a chave do Supabase e a senha padrão do admin
// escritas. Qualquer pessoa abria joeapp.com.br/index-1.html.
//
// O lugar desses arquivos é o lixo. Até alguém apagar, o servidor responde
// como se não existissem. Puro e sem import para dar para testar os disfarces
// de caminho: o static DECODIFICA o caminho antes de ler o disco, então
// "/index%2D1.html" é o mesmo arquivo que "/index-1.html" — conferir o texto
// cru deixaria a porta aberta para quem soubesse disso.
// ─────────────────────────────────────────────────────────────────────────────

const RESTOS = /^(?:index-\d+\.html|.*\.bak|ialead_api_codigo\.txt)$/i;

/** O caminho pedido aponta para um resto que não deve ser servido? */
export function ehRestoPublico(caminho: string): boolean {
  let c = String(caminho ?? "");
  // Decodifica até estabilizar: "%252D" vira "%2D" e depois "-".
  for (let i = 0; i < 3; i++) {
    let d: string;
    try { d = decodeURIComponent(c); } catch { break; }
    if (d === c) break;
    c = d;
  }
  const partes = c.replace(/\\/g, "/").split("/").filter(Boolean);
  const nome = (partes[partes.length - 1] ?? "").replace(/[.\s]+$/, "");
  return RESTOS.test(nome);
}
