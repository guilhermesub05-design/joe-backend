import express, { type Express } from "express";
import { servirPaginaComCabeca, servirTextoComCabeca, type Troca } from "./lib/pagina-servidor";
import { marcaDoHost, ehHostDeCliente, ehHostNeutro } from "./lib/dominio";
import { lerRepassador } from "./lib/dominio-regras";
import { marcaPublicaPorEndereco, marcaPublicaDaProposta } from "./lib/marca";
import { paginaDeEntradaComMarca, propostaComMarca, PAGINA_NEUTRA } from "./lib/marca-pagina";
import { enderecoDoLink } from "./lib/esqueci-senha";
import { nomeDoAgendar } from "./lib/barbearia-link"; // melhorias-110
import { paginaDoAgendar } from "./lib/barbearia-link-regras"; // melhorias-110
import cors from "cors";
import path from "path";
import { existsSync } from "node:fs";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { ehRestoPublico } from "./lib/restos-publicos";
import { assetLinksDaPlataforma } from "./lib/loja-google";
import { contarErros500 } from "./lib/saude";
import { anotarDominioPublico } from "./lib/ambiente";
import { comprimirJson, prepararPagina, servirArquivoDaPagina, servirTexto, servirTextosDaPasta } from "./lib/pagina-servidor";
import { medirTrafego } from "./lib/maquina";
import { medirVelocidade } from "./lib/velocidade";
import { describeDbError } from "./lib/db-error";
import { apresentacaoAtual } from "./lib/demonstracao";
import { anotarEnderecoParaAcordar, ehPedidoDeAcordar } from "./lib/manter-acordado";

const workspaceRoot = process.cwd().endsWith(path.join("artifacts", "api-server"))
  ? path.resolve(process.cwd(), "../..")
  : process.cwd();

const publicDir = path.resolve(workspaceRoot, "artifacts/api-server/public");

// ── Aviso de pasta errada ──────────────────────────────────────────────────
//
// publicDir sai do process.cwd(), então subir o servidor da pasta errada não
// gera erro nenhum no arranque: ele sobe feliz e só depois devolve 500 em
// TODA requisição, porque o sendFile não acha o index.html. O sintoma — "Erro
// interno no servidor" em tudo, inclusive no favicon — não aponta pra causa,
// e isso já custou horas mais de uma vez.
//
// Com isto, o problema aparece no arranque, dizendo onde procurou e o que
// fazer. Não derruba o processo de propósito: o servidor precisa responder ao
// health check da plataforma mesmo mal configurado. O que ele não pode é
// falhar em silêncio.
if (!existsSync(path.join(publicDir, "index.html"))) {
  logger.error(
    { publicDir, cwd: process.cwd() },
    "[app] NÃO achei o index.html — o site vai responder 500 em TODA requisição.\n" +
      `       Procurei em: ${publicDir}\n` +
      `       Rodando de:  ${process.cwd()}\n` +
      "       Suba de dentro de artifacts/api-server:\n" +
      "         cd .../joe-backend/artifacts/api-server && node --env-file=.env ./dist/index.mjs",
  );
}

const app: Express = express();
const paginaDoApp = path.join(publicDir, "index.html");

// ── melhorias-84: o repassador da Cloudflare (o domínio neutro e os domínios próprios das empresas) ─────────────
// O Worker (cloudflare/repassador.js) manda o pedido ao joeapp.com.br contando o endereço original, o IP de quem pediu
// e o segredo combinado (MARCA_PROXY_SEGREDO). Com o segredo certo, daqui em diante o pedido é do endereço original:
// req.get("host") e o IP (X-Forwarded-For) passam a ser os de quem abriu crm.suaempresa.com.br. Sem o segredo, os
// cabeçalhos saem e não valem nada.
type ComRepassador = express.Request & { viaRepassador?: boolean };
app.use((req, _res, next) => {
  const r = lerRepassador({ proxy: req.headers["x-joe-proxy"], host: req.headers["x-joe-host"], ip: req.headers["x-joe-ip"] }, process.env.MARCA_PROXY_SEGREDO);
  delete req.headers["x-joe-proxy"]; delete req.headers["x-joe-host"]; delete req.headers["x-joe-ip"];
  if (r) {
    req.headers.host = r.host;
    if (r.ip) req.headers["x-forwarded-for"] = r.ip;
    (req as ComRepassador).viaRepassador = true;
  }
  next();
});
// A página fatiada e comprimida fica pronta no arranque (lib/pagina-servidor.ts):
// o primeiro visitante depois do deploy não espera a compressão.
prepararPagina(paginaDoApp);

// O tráfego (Command Center › Infraestrutura): o primeiro de todos, para medir
// cada pedido inteiro e os bytes depois da compressão (lib/maquina.ts).
app.use(medirTrafego);

app.use(
  pinoHttp({
    logger,
    // melhorias-96: o JOE se chamando a cada 2 minutos (lib/manter-acordado.ts) não entra no log.
    autoLogging: { ignore: (req) => ehPedidoDeAcordar(req as unknown as { headers: Record<string, unknown> }) },
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(anotarEnderecoParaAcordar);
app.use(cors());
// O aviso da API oficial do WhatsApp é assinado sobre o corpo cru (X-Hub-Signature-256):
// para ele, o corpo exato fica guardado ao lado do JSON lido.
const jsonPadrao = express.json({
  limit: "10mb",
  verify: (req, _res, buf) => {
    const u = (req as { url?: string }).url ?? "";
    if (u.startsWith("/api/webhooks/whatsapp/") || u.startsWith("/api/meta/webhook")) (req as { corpoCru?: Buffer }).corpoCru = Buffer.from(buf);
  },
});
// O e-mail com anexos (aba E-mail, melhorias-55): até 18 MB de arquivos, que viajam
// em base64 (~37% maiores) — só esses dois caminhos aceitam o corpo maior.
const jsonDoEmail = express.json({ limit: "26mb" });
app.use((req, res, next) => (/^\/api\/inbox\/(send|rascunhos|agendados)\b/.test(req.url) ? jsonDoEmail : jsonPadrao)(req, res, next));
app.use(express.urlencoded({ extended: true }));

// A velocidade de cada pedido da API (lib/velocidade.ts): o tempo no servidor e
// no banco, no cabeçalho Server-Timing e no Command Center. Antes de tudo em
// /api, para contar o pedido inteiro — autenticação, empresa, plano e rota.
app.use("/api", medirVelocidade);
// As respostas grandes da API (listas de negócios, contatos, histórico) vão
// comprimidas — ver lib/pagina-servidor.ts.
app.use("/api", comprimirJson());
// A saúde (lib/saude.ts): os erros 500 das últimas 24 h, para o Command Center.
// E a anotação "este banco atende joeapp.com.br" (lib/ambiente.ts), que deixa um
// JOE aberto no computador perceber que está ligado à produção.
// melhorias-84: o endereço de uma empresa (subdomínio ou domínio próprio) não é anotado como o domínio do JOE.
app.use("/api", contarErros500, (req, res, next) => {
  if ((req as ComRepassador).viaRepassador || ehHostDeCliente(req.hostname) || ehHostNeutro(req.hostname)) { next(); return; }
  anotarDominioPublico(req, res, next);
});
app.use("/api", router);

// Fora da API, "no-cache" quer dizer "pergunte antes de usar o que guardou":
// sempre atualizado, mas um arquivo que não mudou volta como 304, sem corpo.
// Antes era "no-store" — o navegador não podia guardar nada, e baixava de novo
// a página de 1 MB, o logo de 500 KB e os ícones em toda abertura do app.
app.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-cache");
  next();
});

// ── Restos na pasta pública não são servidos ──────────────────────────────
//
// Cópias velhas do app e um dump de código com a chave do Supabase e a senha
// padrão do admin estavam em public/, e o express.static serve tudo o que está
// lá. Até alguém apagar os arquivos, o servidor responde como se não
// existissem (ver lib/restos-publicos.ts).
app.use((req, res, next) => {
  if (ehRestoPublico(req.path)) { res.status(404).end(); return; }
  next();
});

// ── melhorias-84: o endereço da empresa (o subdomínio <endereço>.<domínio neutro> ou o domínio próprio) ──────
// Chega com a marca. A raiz e as páginas que são do JOE (o site, a demonstração, o /e/) levam para a tela de
// entrar dela; a tela de entrar e o app já saem do servidor com a marca (lib/dominio.ts, lib/marca-pagina.ts).
// No domínio neutro sem empresa (a raiz, ou um endereço que ninguém escolheu) — e em todo pedido do repassador
// sem marca — a página é neutra: nada do JOE aparece.
const baseDoHost = (req: express.Request): string => {
  const h = String(req.get("host") ?? "");
  return `${/:\d+$/.test(h) ? req.protocol : "https"}://${h}`;
};
async function trocaDoHost(req: express.Request): Promise<Troca> {
  const d = await marcaDoHost(req.get("host"));
  if (!d) return null;
  const base = baseDoHost(req);
  return { chave: `h|${d.host}|${d.marca.versao}|${base}`, aplicar: (h) => paginaDeEntradaComMarca(h, d.marca, base, { entrada: "/login", link: `${base}/`, appInteiro: true }) };
}
const SO_DO_JOE = new Set(["/", "/landing", "/landing.html", "/demo", "/demonstracao", "/apresentacao", "/agente"]);
app.use(async (req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") { next(); return; }
  const d = await marcaDoHost(req.get("host")).catch(() => null);
  if (d) {
    if (SO_DO_JOE.has(req.path) || req.path.startsWith("/e/")) { res.redirect(302, "/login"); return; }
    next(); return;
  }
  if ((req as ComRepassador).viaRepassador || ehHostNeutro(req.get("host"))) {
    // A proposta pelo link tem a marca de quem mandou (mesmo sem a empresa ter subdomínio); o resto é neutro.
    if (req.path.startsWith("/proposta/") || req.path.startsWith("/api/") || /^\/assets\//.test(req.path)) { next(); return; }
    res.status(req.path === "/" ? 200 : 404).setHeader("Cache-Control", "no-cache");
    res.type("html").send(PAGINA_NEUTRA);
    return;
  }
  next();
});

// A página do app, fatiada: o JavaScript e o CSS grandes em /assets/<hash>,
// guardados por um ano no navegador; a página pequena, revalidada sempre.
app.get("/assets/:nome", servirArquivoDaPagina(paginaDoApp));
// melhorias-47: joeapp.com.br é o site; o app (a tela de entrar) mora em /login.
// A landing desvia para /login o que era do app: #redefinir, #convite, #cadastro,
// #demonstracao, ?evento, o app instalado e o das lojas (ver o <head> dela).
// melhorias-83: /login?marca=<endereço> chega com a marca da empresa (título, ícone, logo, cores e o card do link).
const baseDoLink = (req: express.Request): string => enderecoDoLink({ appUrl: process.env.APP_URL, host: req.get("host"), protocolo: req.protocol });
const paginaNoLogin = servirPaginaComCabeca(paginaDoApp, async (req) => {
  const doHost = await trocaDoHost(req);
  if (doHost) return doHost;
  const e = typeof req.query.marca === "string" ? req.query.marca : "";
  if (!e) return null;
  const m = await marcaPublicaPorEndereco(e);
  if (!m) return null;
  const base = baseDoLink(req);
  return { chave: `${m.endereco}|${m.versao}|${base}`, aplicar: (h) => paginaDeEntradaComMarca(h, m, base) };
});
app.get(["/login", "/index.html"], (req, res, next) => {
  // Com a barra no fim (/login/), os caminhos relativos da página (o logo, o sw.js,
  // o manifest) apontariam para /login/...: volta para /login, com a mesma busca.
  const i = req.originalUrl.indexOf("?");
  const caminho = i >= 0 ? req.originalUrl.slice(0, i) : req.originalUrl;
  if (caminho.length > 1 && caminho.endsWith("/")) { res.redirect(302, `/login${i >= 0 ? req.originalUrl.slice(i) : ""}`); return; }
  paginaNoLogin(req, res, next);
});
app.get("/", servirTexto(path.join(publicDir, "landing.html")));
// O endereço antigo do site (e o arquivo direto) agora é a raiz, com a mesma busca (?utm_...).
app.get(["/landing", "/landing.html"], (req, res) => {
  const i = req.originalUrl.indexOf("?");
  res.redirect(301, `/${i >= 0 ? req.originalUrl.slice(i) : ""}`);
});
// O assetlinks.json (o app do Google Play provando que é deste site): o do
// arquivo mais as impressões digitais guardadas no Command Center — a do Google
// (assinatura do Play) entra sem publicar o app de novo (lib/loja-google.ts).
app.get("/.well-known/assetlinks.json", async (_req, res, next) => {
  try {
    const j = await assetLinksDaPlataforma(path.join(publicDir, ".well-known", "assetlinks.json"));
    if (!j) { next(); return; }
    res.setHeader("Cache-Control", "no-cache");
    res.json(j);
  } catch { next(); }
});
// Os outros textos (landing, CSS, sw.js, manifest, .well-known) comprimidos;
// imagens e o resto pelo express.static, que responde 304 pela ETag.
app.use(servirTextosDaPasta(publicDir));
app.use(express.static(publicDir, { index: false }));

// A página de exclusão de conta (o endereço que vai no Google Play): joeapp.com.br/excluir-conta.
app.get("/excluir-conta", servirTexto(path.join(publicDir, "excluir-conta.html")));
// Issue #12: o suporte fora do app (para quem não consegue entrar): joeapp.com.br/suporte.
app.get("/suporte", servirTexto(path.join(publicDir, "suporte.html")));
// A proposta para o cliente (o link que vai no e-mail e no WhatsApp): joeapp.com.br/proposta/<token>.
app.get("/proposta/:token", servirTextoComCabeca(path.join(publicDir, "proposta.html"), async (req) => {
  // melhorias-83: o card do link no WhatsApp com o nome e a logo da empresa que mandou (marca própria publicada).
  const token = String(req.params.token ?? "");
  const m = await marcaPublicaDaProposta(token);
  if (!m) return null;
  const base = (await marcaDoHost(req.get("host")).catch(() => null)) ? baseDoHost(req) : baseDoLink(req);
  return { chave: `p|${token}|${m.versao}|${base}`, aplicar: (h) => propostaComMarca(h, m, base, token) };
}));
// melhorias-110: a página para o cliente marcar sozinho (o link da bio da barbearia): joeapp.com.br/agendar/<endereço>.
app.get("/agendar/:endereco", servirTextoComCabeca(path.join(publicDir, "agendar.html"), async (req) => {
  const e = String(req.params.endereco ?? "").toLowerCase();
  const nome = await nomeDoAgendar(e);
  return nome ? { chave: `ag|${e}|${nome}`, aplicar: (h) => paginaDoAgendar(h, nome) } : null;
}));
// melhorias-83: o endereço de entrada da empresa (o link que ela manda para a equipe e põe no WhatsApp).
app.get("/e/:endereco", (req, res) => {
  const e = String(req.params.endereco ?? "").toLowerCase();
  res.redirect(302, /^[a-z0-9-]{3,40}$/.test(e) ? `/login?marca=${encodeURIComponent(e)}` : "/login");
});
// O endereço curto da demonstração sem cadastro (para anúncio, WhatsApp, cartão):
// joeapp.com.br/demo abre o app já montando a empresa de exemplo.
app.get(["/demo", "/demonstracao"], (_req, res) => { res.redirect(302, "/login#demonstracao"); });
// A apresentação ao vivo (melhorias-45): joeapp.com.br/apresentacao (o QR code do
// slide). Com uma aberta no Command Center, leva o link dela, que dispensa o teto
// por rede; sem nenhuma (ou lotada), é a demonstração de sempre.
app.get("/apresentacao", async (_req, res) => {
  res.set("Cache-Control", "no-store");
  const a = await apresentacaoAtual().catch(() => null);
  res.redirect(302, a && a.usados < a.maximo ? `/login?evento=${encodeURIComponent(a.token)}#demonstracao` : "/login#demonstracao");
});

// Demo do Agente JOE conectado a backend Java externo (túnel ngrok).
app.get("/agente", servirTexto(path.join(publicDir, "agente.html")));

// ── Os dois mundos do app: /master-admin e /app ──────────────────────────
//
// O Command Center do Master Admin e o portal das empresas são a mesma página
// (index.html), e quem decide o que cada um vê é o servidor, rota a rota. Com
// uma barra a mais no fim (/app/...), os caminhos relativos da página — o
// logo, o sw.js, o manifest — passariam a apontar para /app/joe-logo.png, e o
// servidor responderia o HTML no lugar da imagem. Volta para o endereço certo.
//
// O resto do caminho não se perde: /app/configuracoes vira /app?aba=configuracoes,
// e a página decide — abre a aba se a pessoa pode, ou avisa "Acesso restrito" e
// abre a dela (index.html, enterApp). Só letras, números e hífen passam.
app.get(/^\/(app|master-admin|login)\/.*/, (req, res) => {
  const [, mundo, ...resto] = req.path.split("/");
  const i = req.originalUrl.indexOf("?");
  const q = new URLSearchParams(i >= 0 ? req.originalUrl.slice(i + 1) : "");
  const aba = resto.filter(Boolean).join("-").toLowerCase();
  if (aba && /^[a-z0-9_-]{1,40}$/.test(aba) && !q.has("aba")) q.set("aba", aba);
  const qs = q.toString();
  res.redirect(302, `/${mundo}${qs ? `?${qs}` : ""}`);
});

// melhorias-89: joeapp.com.br/<endereço>, o endereço curto da empresa (o mesmo do /e/<endereço>): a tela de entrar com a
// marca e, para quem já entrou, o app com o endereço da empresa lá em cima. Só chega aqui o que nenhuma rota pegou.
async function trocaDoEnderecoCurto(req: express.Request): Promise<Troca> {
  const e = /^\/([A-Za-z0-9-]{3,40})$/.exec(req.path)?.[1]?.toLowerCase();
  if (!e) return null;
  const m = await marcaPublicaPorEndereco(e);
  if (!m) return null;
  const base = baseDoLink(req);
  return { chave: `c|${m.endereco}|${m.versao}|${base}`, aplicar: (h) => paginaDeEntradaComMarca(h, m, base, { entrada: `/${m.endereco}`, link: `${base}/${m.endereco}` }) };
}
// melhorias-84: no endereço de uma empresa, o app já sai com a marca dela (sem o JOE piscar antes).
app.get("/{*splat}", servirPaginaComCabeca(paginaDoApp, async (req) => (await trocaDoHost(req)) ?? trocaDoEnderecoCurto(req)));

// Error handler global: garante que erros não tratados nas rotas /api sempre
// retornem JSON (e não uma página HTML de erro), para o frontend conseguir ler
// a mensagem em vez de mostrar apenas "Erro de conexão".
app.use(
  (
    err: unknown,
    req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    // A causa vai no próprio texto da linha: o registro da Hostinger mostra só
    // a mensagem, e "Erro não tratado" sozinho não diz nada. Sem o SQL nem os
    // valores da consulta (o "Failed query" do Drizzle): só a causa-raiz.
    const causa = describeDbError(err).messages.filter((m) => !/^failed query/i.test(m)).pop();
    logger.error({ err, url: req.originalUrl }, `Erro não tratado na requisição${causa ? `: ${causa.slice(0, 160)}` : ""}`);
    if (res.headersSent) return;
    if (req.path.startsWith("/api")) {
      res
        .status(500)
        .json({ error: "Erro interno no servidor. Tente novamente em instantes." });
      return;
    }
    res.status(500).send("Erro interno no servidor.");
  },
);

export default app;
