// ─────────────────────────────────────────────────────────────────────────────
// Onde este servidor está rodando — e se o banco dele é o de produção
//
// O JOE do computador do Leandro (localhost:8080) usava o MESMO banco do site
// (joeapp.com.br): um teste de importação, um "apagar todos os leads" ou uma
// demonstração criados ali iam direto para os clientes de verdade, sem nenhum
// aviso na tela.
//
// O servidor público anota no banco o domínio que atende (lib/ambiente.ts).
// Um servidor aberto pelo próprio computador (localhost, sem proxy na frente)
// que encontra essa anotação recente sabe que está ligado à produção — e a
// tela avisa, em vermelho, o tempo todo.
//
// Puro, sem banco nem rede: testado em milissegundos.
// ─────────────────────────────────────────────────────────────────────────────

const NOMES_LOCAIS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const SEM_PORTA = (h: string) => (h || "").trim().toLowerCase().replace(/^\[([^\]]+)\](:\d+)?$/, "[$1]").replace(/^([^:[\]]+):\d+$/, "$1");

/** localhost, 127.0.0.1, ::1 ou *.localhost (com ou sem porta). */
export function hostLocal(host: string): boolean {
  const h = SEM_PORTA(host);
  return NOMES_LOCAIS.has(h) || h.endsWith(".localhost");
}

/** O endereço de quem abriu a conexão é a própria máquina? */
export function enderecoLocal(ip: string | undefined | null): boolean {
  const x = String(ip ?? "").replace(/^::ffff:/, "");
  return x === "127.0.0.1" || x === "::1";
}

/**
 * O pedido veio do navegador do próprio computador onde o servidor roda:
 * endereço local, nome local e nenhum proxy no meio (um proxy acrescenta
 * X-Forwarded-For — é assim que chegam os pedidos do site na hospedagem).
 */
export function ehPedidoLocal(p: { hostname: string; remoto?: string | null; encaminhado?: string | string[] | null }): boolean {
  const encaminhado = Array.isArray(p.encaminhado) ? p.encaminhado.join(",") : (p.encaminhado ?? "");
  return hostLocal(p.hostname) && enderecoLocal(p.remoto) && !encaminhado.trim();
}

/** Um domínio público de verdade (joeapp.com.br) — não IP, não nome de máquina, não rede interna. */
export function dominioPublico(host: string): string | null {
  const h = SEM_PORTA(host).replace(/\.$/, "");
  if (!h || hostLocal(h)) return null;
  if (h.includes(":") || h.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return null;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(h)) return null;
  if (/\.(local|lan|internal|intranet|home|corp|test|example|invalid)$/.test(h)) return null;
  return h;
}

/** A anotação vale por um mês: um banco que atendia o site há um ano pode ter virado banco de teste. */
export const MARCA_VALE_DIAS = 30;

export function bancoDeProducao(
  marca: { valor: string; atualizadoEm: Date } | null | undefined,
  agora: Date,
): { dominio: string; visto_em: string } | null {
  if (!marca?.valor) return null;
  if (agora.getTime() - marca.atualizadoEm.getTime() > MARCA_VALE_DIAS * 86_400_000) return null;
  return { dominio: marca.valor, visto_em: marca.atualizadoEm.toISOString() };
}
