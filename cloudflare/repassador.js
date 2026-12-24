// JOE · o repassador do domínio neutro (Cloudflare Worker) — melhorias-84.
//
// Fica na Cloudflare, no domínio neutro (ex.: portaldaempresa.com.br), com a rota */* (tudo o que chega à zona,
// inclusive os domínios próprios das empresas, que entram pelo Cloudflare for SaaS). Repassa cada pedido ao JOE
// contando o endereço original (X-JOE-Host), o IP de quem pediu (X-JOE-IP) e o segredo combinado (X-JOE-Proxy).
// O JOE só acredita nesses cabeçalhos com o segredo certo (a variável MARCA_PROXY_SEGREDO no hPanel).
//
// Variáveis do Worker (Settings › Variables and Secrets):
//   ORIGEM   https://joeapp.com.br                              (Text)
//   SEGREDO  o mesmo texto de MARCA_PROXY_SEGREDO do hPanel     (Secret)
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origem = new URL(env.ORIGEM);
    const pedido = new Request(new URL(url.pathname + url.search, origem), request);
    pedido.headers.set("X-JOE-Host", url.host);
    pedido.headers.set("X-JOE-Proxy", env.SEGREDO);
    pedido.headers.set("X-JOE-IP", request.headers.get("CF-Connecting-IP") || "");
    const resposta = await fetch(pedido, { redirect: "manual" });
    // Um redirecionamento para o endereço do JOE volta para o endereço da empresa.
    const local = resposta.headers.get("Location");
    if (local && local.startsWith(origem.origin)) {
      const nova = new Response(resposta.body, resposta);
      nova.headers.set("Location", url.origin + local.slice(origem.origin.length));
      return nova;
    }
    return resposta;
  },
};
