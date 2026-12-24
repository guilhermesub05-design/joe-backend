// ─────────────────────────────────────────────────────────────────────────────
// melhorias-86: ler o site da empresa para copiar o tema (lib/marca-site-regras.ts escolhe as cores).
//
// O servidor abre um endereço que a pessoa digitou, então ele se protege: só http e https, só as portas normais,
// o endereço tem que ser de um site público (o IP é conferido em cada redirecionamento, e a conexão vai para o IP
// conferido — um DNS que muda no meio não leva o servidor para a rede interna), no máximo 4 redirecionamentos e um
// teto de tamanho por arquivo. As imagens voltam para a tela, que as converte antes de usar; nada é gravado aqui.
//
// melhorias-88: um prazo para tudo. A hospedagem corta o pedido que passa de 1 minuto (o "Erro 504"), então a
// leitura inteira cabe em 20 segundos: a página tem até 10 s, as folhas de estilo vêm todas ao mesmo tempo, e as
// imagens também; o que estoura o prazo fica de fora (a página e o CSS ficam com o que já chegou). O prazo conta do
// começo ao fim do arquivo, não só o tempo parado. O endereço IPv4 vem primeiro.
// ─────────────────────────────────────────────────────────────────────────────
import http from "node:http";
import https from "node:https";
import { lookup } from "node:dns/promises";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { ipInterno } from "./dominio-regras";
import { escolherCores, lerUrlDoSite, pistasDoHtml, type CoresDoSite, type DeOnde } from "./marca-site-regras";

export class ErroDoSite extends Error {
  constructor(public status: number, mensagem: string) { super(mensagem); }
}

/** Só nos testes: o site falso na própria máquina (127.0.0.1, qualquer porta). Nunca em produção. */
const localPermitido = (): boolean => process.env.MARCA_SITE_LOCAL_PERMITIDO === "1";
const AGENTE = "Mozilla/5.0 (compatible; JOE-Marca/1.0; +https://joeapp.com.br)";

/** Os prazos, em milissegundos. */
export const PRAZOS_DO_SITE = { total: 20_000, pagina: 10_000, arquivo: 6_000, dns: 4_000, sobraParaImagens: 3_000 } as const;
const TETO_PAGINA = 4_000_000, TETO_CSS = 1_500_000, TETO_ICONE = 512 * 1024, TETO_LOGO = 2 * 1024 * 1024;
const DEMOROU = "O site demorou demais para responder. Tente de novo daqui a pouco.";
const HTML = /^(text\/html|application\/xhtml\+xml)$/;
const CSS = /^(text\/css|text\/plain|)$/;
const IMAGEM = /^image\/(png|jpeg|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon|avif)$/;

type Ip = { address: string; family: number };

/** Os IPs do site, o IPv4 primeiro (a hospedagem pode não ter saída IPv6). Todos têm que ser públicos. */
async function ipsSeguros(host: string, ate: number): Promise<Ip[]> {
  const espera = Math.min(ate - Date.now(), PRAZOS_DO_SITE.dns);
  if (espera < 300) throw new ErroDoSite(422, DEMOROU);
  let relogio: NodeJS.Timeout | undefined;
  const todos = await Promise.race([
    lookup(host, { all: true }).catch(() => [] as Ip[]),
    new Promise<null>((ok) => { relogio = setTimeout(() => ok(null), espera); }),
  ]).finally(() => clearTimeout(relogio));
  if (todos === null) throw new ErroDoSite(422, DEMOROU);
  if (!todos.length) throw new ErroDoSite(422, "Não achei esse site. Confira o endereço.");
  const local = localPermitido() && (host === "localhost" || host === "127.0.0.1");
  if (!local && todos.some((x) => ipInterno(x.address))) throw new ErroDoSite(422, "Esse endereço não é de um site público.");
  return [...todos].sort((a, b) => (a.family === 4 ? 0 : 1) - (b.family === 4 ? 0 : 1));
}

type Resposta = { status: number; headers: http.IncomingHttpHeaders; corpo: Buffer; cortado: boolean };

/**
 * Lê a resposta já descomprimida (gzip, br, deflate). Com `cortar` (a página e o CSS — as cores da marca estão no
 * começo, e um site feito num construtor pode ter vários MB de imagens embutidas), passando do teto ou do prazo, fica
 * com o que chegou; sem `cortar` (as imagens), é erro: imagem cortada não serve.
 */
function pedir(url: URL, ips: Ip[], maximo: number, cortar: boolean, ate: number): Promise<Resposta> {
  return new Promise((ok, falhou) => {
    const restante = ate - Date.now();
    if (restante < 300) { falhou(new ErroDoSite(422, DEMOROU)); return; }
    const partes: Buffer[] = [];
    let n = 0, fim = false, resp: http.IncomingMessage | null = null, relogio: NodeJS.Timeout | undefined;
    const pronto = (cortado: boolean) => {
      if (fim) return;
      fim = true; clearTimeout(relogio);
      ok({ status: resp?.statusCode ?? 0, headers: resp?.headers ?? {}, corpo: Buffer.concat(partes), cortado });
    };
    const errar = (e: Error) => { if (fim) return; fim = true; clearTimeout(relogio); falhou(e); };
    const modulo = url.protocol === "https:" ? https : http;
    const req = modulo.request(url, {
      method: "GET",
      headers: { "User-Agent": AGENTE, Accept: "text/html,text/css,image/*,*/*;q=0.5", "Accept-Language": "pt-BR,pt;q=0.9", "Accept-Encoding": "gzip, br" },
      // A conexão vai para os IPs já conferidos (não pergunta ao DNS de novo), o IPv4 primeiro.
      lookup: ((_h: string, o: { all?: boolean } | undefined, cb: (e: Error | null, a: unknown, f?: number) => void) =>
        o && o.all ? cb(null, ips.map((x) => ({ address: x.address, family: x.family }))) : cb(null, ips[0]!.address, ips[0]!.family)) as never,
    }, (res) => {
      resp = res;
      // O redirecionamento e o erro não precisam do corpo.
      if ((res.statusCode ?? 0) >= 300) { pronto(false); req.destroy(); return; }
      const enc = String(res.headers["content-encoding"] ?? "").toLowerCase();
      const fluxo: NodeJS.ReadableStream = enc.includes("br") ? res.pipe(createBrotliDecompress())
        : enc.includes("gzip") ? res.pipe(createGunzip()) : enc.includes("deflate") ? res.pipe(createInflate()) : res;
      fluxo.on("data", (c: Buffer) => {
        if (fim) return;
        if (n + c.length > maximo) {
          if (!cortar) { errar(new ErroDoSite(422, "O arquivo do site é grande demais para ler.")); req.destroy(); return; }
          partes.push(c.subarray(0, maximo - n)); n = maximo;
          pronto(true); req.destroy(); return;
        }
        partes.push(c); n += c.length;
      });
      fluxo.on("end", () => pronto(false));
      fluxo.on("error", (e: Error) => errar(e));
      res.on("error", (e: Error) => errar(e));
    });
    relogio = setTimeout(() => {
      if (cortar && resp && n > 0) pronto(true); else errar(new ErroDoSite(422, DEMOROU));
      req.destroy();
    }, restante);
    req.on("error", (e) => errar(e)); // depois de resolvido, não muda nada
    req.end();
  });
}

async function baixar(inicio: URL, maximo: number, aceita: RegExp, cortar: boolean, ate: number): Promise<{ url: URL; tipo: string; corpo: Buffer; cortado: boolean }> {
  let url = inicio;
  for (let salto = 0; salto <= 4; salto++) {
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new ErroDoSite(422, "O site levou para um endereço que não é de site.");
    if (!localPermitido() && url.port && url.port !== "80" && url.port !== "443") throw new ErroDoSite(422, "O site levou para um endereço com número de porta.");
    const ips = await ipsSeguros(url.hostname, ate);
    const r = await pedir(url, ips, maximo, cortar, ate);
    if (r.status >= 300 && r.status < 400 && r.headers.location) { url = new URL(String(r.headers.location), url); continue; }
    if (r.status >= 300 || r.status < 200) throw new ErroDoSite(422, `O site respondeu com erro (${r.status}). Confira o endereço.`);
    const tipo = String(r.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    if (!aceita.test(tipo)) throw new ErroDoSite(422, "Esse endereço não abre uma página de site.");
    return { url, tipo, corpo: r.corpo, cortado: r.cortado };
  }
  throw new ErroDoSite(422, "O site redireciona demais.");
}

/** A primeira imagem da lista que der certo. As de fora vêm todas ao mesmo tempo, dentro do prazo. */
async function imagemDoSite(lista: string[], maximo: number, ate: number): Promise<string | undefined> {
  const tentativas = lista.slice(0, 3).map(async (href) => {
    // A imagem embutida na própria página (data:), comum em site feito num construtor: usa como está.
    const embutida = href.match(/^data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
    if (embutida) {
      const tipo = embutida[1]!.toLowerCase(), b64 = embutida[2]!.replace(/\s/g, ""), bytes = Math.floor(b64.length * 3 / 4);
      if (IMAGEM.test(tipo) && bytes > 0 && bytes <= maximo) return `data:${tipo};base64,${b64}`;
      throw new ErroDoSite(422, "imagem embutida que não serve");
    }
    const img = await baixar(new URL(href), maximo, IMAGEM, false, ate);
    return `data:${img.tipo};base64,${img.corpo.toString("base64")}`;
  });
  for (const r of await Promise.allSettled(tentativas)) if (r.status === "fulfilled") return r.value;
  return undefined;
}

export type TemaDoSite = { site: string; cores: CoresDoSite; de_onde: DeOnde; imagens: { logo?: string; icone?: string } };

/** Lê o site e devolve as 4 cores da marca e, se achar, a logo e o ícone (como data: URL, para a tela converter). */
export async function temaDoSite(cru: unknown): Promise<TemaDoSite> {
  const comeco = Date.now(), ateTudo = comeco + PRAZOS_DO_SITE.total;
  const lido = lerUrlDoSite(cru, { local: localPermitido() });
  if ("erro" in lido) throw new ErroDoSite(400, lido.erro);
  const pagina = await baixar(lido.url, TETO_PAGINA, HTML, true, comeco + PRAZOS_DO_SITE.pagina);
  const pistas = pistasDoHtml(pagina.corpo.toString("utf8"), pagina.url.href);
  // As folhas de estilo todas ao mesmo tempo, guardando um pouco do prazo para as imagens.
  const ateCss = Math.min(ateTudo - PRAZOS_DO_SITE.sobraParaImagens, Date.now() + PRAZOS_DO_SITE.arquivo);
  const folhas = await Promise.allSettled(pistas.folhas.slice(0, 5).map((href) => baixar(new URL(href), TETO_CSS, CSS, true, ateCss)));
  const css = [...pistas.estilos, ...folhas.flatMap((f) => (f.status === "fulfilled" ? [f.value.corpo.toString("utf8")] : []))];
  const escolha = escolherCores({ themeColor: pistas.themeColor, css: css.join("\n") });
  if (!escolha) throw new ErroDoSite(422, "Não achei as cores da marca neste site. Escolha as cores à mão, logo abaixo.");
  const ateImagens = Math.min(ateTudo, Date.now() + PRAZOS_DO_SITE.arquivo);
  const [icone, logo] = await Promise.all([imagemDoSite(pistas.icones, TETO_ICONE, ateImagens), imagemDoSite(pistas.logos, TETO_LOGO, ateImagens)]);
  const imagens: TemaDoSite["imagens"] = {};
  if (icone) imagens.icone = icone;
  if (logo) imagens.logo = logo;
  return { site: pagina.url.origin, cores: escolha.cores, de_onde: escolha.deOnde, imagens };
}
