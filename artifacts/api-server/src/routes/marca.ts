// ─────────────────────────────────────────────────────────────────────────────
// melhorias-82: a marca própria (White-Label) da empresa.
//   GET  /marca                 a marca e se ela vale (todos da empresa: é o que o app aplica ao abrir)
//   PUT  /marca                 salvar e publicar (a gestão; publicar pede o direito — Enterprise ou o módulo)
//   GET  /marca/imagem/:tipo    logo_clara | logo_escura | favicon (o ?v= troca a cada mudança)
// Quem não tem o direito monta a marca na prévia da tela (o simulador); o "Publicar" leva para os planos.
// melhorias-84: o domínio próprio — PUT /marca/dominio (salvar ou tirar) e POST /marca/dominio/verificar.
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter } from "express";
import { db, auditLogsTable } from "@workspace/db";
import { ownerId, isAdmin } from "../lib/tenant";
import type { alcance } from "../lib/alcance";
import { marcaParaATela, imagemDaMarca, salvarMarca, marcaLiberada, ErroDaMarca, IMAGENS, SEM_DIREITO, type TipoDaImagem } from "../lib/marca";
import { estadoDoDominio, salvarDominio, verificarDominio, subdominioDa, dominioDisponivel } from "../lib/dominio";
import { cloudflareLigada } from "../lib/cloudflare-saas";
import { temaDoSite, ErroDoSite } from "../lib/marca-site";
import { Limitador } from "../lib/esqueci-senha";

const router: IRouter = Router();
// A marca é da diretoria (como Planos e Configurações): o diretor e o Master Admin.
const daGestao = (req: Parameters<typeof alcance>[0]) => req.user?.role === "diretor" || req.user?.role === "admin";
// O domínio próprio e o subdomínio (este só quando o domínio neutro já responde — lib/dominio.ts). Sem o domínio
// neutro configurado no servidor, a tela nem mostra a parte do domínio próprio.
async function extrasDoDominio(empresa: number, endereco: unknown): Promise<Record<string, unknown>> {
  return {
    dominio: await estadoDoDominio(empresa).catch(() => null),
    subdominio: subdominioDa(endereco),
    dominio_disponivel: dominioDisponivel(),
    ligacao_automatica: cloudflareLigada(),
  };
}

router.get("/marca", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  const tela = await marcaParaATela(ownerId(req));
  res.json({ ...tela, ...(await extrasDoDominio(ownerId(req), tela.endereco)), pode_editar: daGestao(req), pode_publicar: daGestao(req) && (tela.liberada === true || isAdmin(req)), sem_direito: tela.liberada ? null : SEM_DIREITO });
});

router.put("/marca", async (req, res): Promise<void> => {
  if (!daGestao(req)) { res.status(403).json({ error: "Só a diretoria muda a marca da empresa." }); return; }
  const empresa = ownerId(req);
  if (!isAdmin(req) && !(await marcaLiberada(empresa))) { res.status(403).json({ error: SEM_DIREITO, upgrade: true }); return; }
  try {
    const corpo = (req.body ?? {}) as Record<string, unknown>;
    await salvarMarca(empresa, req.user?.name ?? "Sistema", corpo);
    const o_que = typeof corpo.publicada === "boolean" ? (corpo.publicada ? "publicada" : "tirada do ar (o app volta ao tema do JOE)") : "salva";
    await db.insert(auditLogsTable).values({ ownerId: empresa, operador: req.user?.name ?? "Sistema", evento: "MARCA_ATUALIZADA", detalhes: `Marca própria ${o_que}` });
    const tela = await marcaParaATela(empresa);
    res.json({ ...tela, ...(await extrasDoDominio(empresa, tela.endereco)), pode_editar: true, pode_publicar: true, sem_direito: tela.liberada ? null : SEM_DIREITO });
  } catch (err) {
    if (err instanceof ErroDaMarca) { res.status(err.status).json({ error: err.message }); return; }
    req.log?.error?.({ err }, "[marca] não salvou");
    res.status(500).json({ error: "Não deu para salvar a marca. Tente de novo." });
  }
});

// ── melhorias-84: o domínio próprio ──
router.put("/marca/dominio", async (req, res): Promise<void> => {
  if (!daGestao(req)) { res.status(403).json({ error: "Só a diretoria muda o domínio da empresa." }); return; }
  const empresa = ownerId(req);
  if (!isAdmin(req) && !(await marcaLiberada(empresa))) { res.status(403).json({ error: SEM_DIREITO, upgrade: true }); return; }
  try {
    await salvarDominio(empresa, req.user?.name ?? "Sistema", (req.body ?? {}).dominio);
    // O DNS pode já estar pronto: confere na hora.
    const estado = (await verificarDominio(empresa).catch(() => null)) ?? (await estadoDoDominio(empresa));
    await db.insert(auditLogsTable).values({ ownerId: empresa, operador: req.user?.name ?? "Sistema", evento: "DOMINIO_ATUALIZADO", detalhes: estado ? `Domínio próprio: ${estado.dominio}` : "Domínio próprio tirado" });
    const tela = await marcaParaATela(empresa);
    res.json({ dominio: estado, subdominio: (await extrasDoDominio(empresa, tela.endereco)).subdominio });
  } catch (err) {
    if (err instanceof ErroDaMarca) { res.status(err.status).json({ error: err.message }); return; }
    req.log?.error?.({ err }, "[marca] o domínio não salvou");
    res.status(500).json({ error: "Não deu para salvar o domínio. Tente de novo." });
  }
});

// Cada conferência lê o DNS e abre o domínio: no máximo 30 por hora por empresa (o JOE também confere sozinho).
const conferencias = new Limitador(30, 60 * 60_000);
router.post("/marca/dominio/verificar", async (req, res): Promise<void> => {
  if (!daGestao(req)) { res.status(403).json({ error: "Só a diretoria confere o domínio da empresa." }); return; }
  const empresa = ownerId(req);
  if (!conferencias.permite(`e${empresa}`)) { res.status(429).json({ error: "Muitas conferências seguidas. Espere alguns minutos: o JOE também confere sozinho a cada 30 minutos." }); return; }
  const estado = await verificarDominio(empresa);
  if (!estado) { res.status(404).json({ error: "Nenhum domínio cadastrado." }); return; }
  res.json({ dominio: estado });
});

// melhorias-86: copiar o tema do site da empresa (as cores e, se achar, a logo e o ícone). Só a diretoria; vale também
// no simulador (é só a prévia: publicar continua pedindo o direito). Vinte leituras por hora por empresa.
const leiturasDeSite = new Limitador(20, 60 * 60_000);
router.post("/marca/do-site", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  if (!daGestao(req)) { res.status(403).json({ error: "Só a diretoria muda a marca da empresa." }); return; }
  if (!leiturasDeSite.permite(String(ownerId(req)))) { res.status(429).json({ error: "Muitas leituras de site nesta hora. Tente de novo mais tarde." }); return; }
  // melhorias-88: o tempo vai no texto do log (o painel da hospedagem mostra só o texto). E o erro esperado volta como
  // 4xx com a explicação: um 5xx a hospedagem pode trocar pela página de erro dela.
  const comeco = Date.now(), segundos = () => ((Date.now() - comeco) / 1000).toFixed(1);
  try {
    const tema = await temaDoSite((req.body ?? {}).url);
    req.log?.info?.(`[marca] tema lido do site em ${segundos()} s (${new URL(tema.site).host})`);
    res.json(tema);
  } catch (err) {
    if (err instanceof ErroDoSite) {
      req.log?.info?.(`[marca] não li o site em ${segundos()} s: ${err.message.slice(0, 80)}`);
      res.status(err.status >= 500 ? 422 : err.status).json({ error: err.message });
      return;
    }
    req.log?.warn?.({ msg: (err as Error)?.message?.slice(0, 160) }, `[marca] não consegui ler o site em ${segundos()} s`);
    res.status(422).json({ error: "Não consegui abrir o site agora. Confira o endereço e tente de novo." });
  }
});

router.get("/marca/imagem/:tipo", async (req, res): Promise<void> => {
  const tipo = String(req.params.tipo) as TipoDaImagem;
  if (!(IMAGENS as readonly string[]).includes(tipo)) { res.status(404).end(); return; }
  const img = await imagemDaMarca(ownerId(req), tipo);
  if (!img) { res.status(404).end(); return; }
  res.setHeader("Content-Type", img.tipo);
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(img.bytes);
});

export default router;
