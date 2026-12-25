// ─────────────────────────────────────────────────────────────────────────────
// Os caminhos que continuam abertos numa empresa suspensa (lib/licenca.ts)
//
// Puro, sem banco: a lista e a comparação, testadas em milissegundos.
//
// O BUG QUE ESTE ARQUIVO CONSERTA (outubro/2026)
//
// A porta da licença comparava esta lista com req.originalUrl, que traz o
// "/api" da montagem (app.ts monta o roteador em /api). "/api/me" nunca é
// igual a "/me", então NENHUM caminho livre ficava livre: a empresa suspensa
// levava 402 também em /me, /support e /plano. Na tela, "Falar com o suporte"
// reabria o bloqueio na hora — o cliente não conseguia nem abrir um chamado,
// e com a cobrança automática não conseguiria pagar para voltar.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Caminhos que continuam respondendo numa empresa suspensa.
 *
 * A comparação é por SEGMENTO, não por prefixo de texto: "/plano" abre
 * "/plano" e "/plano/upgrade", mas não abre "/planoXYZ". Um prefixo solto aqui
 * seria a diferença entre liberar a tela de cobrança e liberar uma rota que só
 * começa com as mesmas letras.
 */
export const LIVRES = ["/me", "/logout", "/portals", "/plano", "/support", "/suporte", "/health"] as const;

/** O caminho dentro da API, sem a query e sem o "/api" da montagem. */
export function caminhoNaApi(url: string): string {
  const caminho = (url || "").split("?")[0]!.split("#")[0]!;
  return caminho.replace(/^\/api(?=\/|$)/, "") || "/";
}

export function caminhoLivre(url: string): boolean {
  const caminho = caminhoNaApi(url).replace(/\/+$/, "") || "/";
  return LIVRES.some((l) => caminho === l || caminho.startsWith(l + "/"));
}
