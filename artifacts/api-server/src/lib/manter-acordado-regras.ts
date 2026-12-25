// melhorias-96 — as regras do "manter acordado" (lib/manter-acordado.ts), sem dependência, para dar para testar.
const HOSTS_DO_JOE = new Set(["joeapp.com.br", "www.joeapp.com.br"]);
export const CABECALHO_ACORDADO = "x-joe-acordado";

/** O endereço a chamar, dado o host de um pedido que chegou (null = não é o do JOE: computador, testes, domínio de cliente). */
export function enderecoParaAcordar(host: string | undefined): string | null {
  const h = String(host || "").trim().toLowerCase().split(":")[0]!;
  return HOSTS_DO_JOE.has(h) ? `https://${h}` : null;
}

/** O pedido é o do próprio JOE se chamando? (fica fora do log de requisições) */
export function ehPedidoDeAcordar(req: { headers: Record<string, unknown> }): boolean {
  return req.headers[CABECALHO_ACORDADO] === "1";
}
