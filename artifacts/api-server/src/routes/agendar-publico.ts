// ───────────────────────────────────────────────────────────
// melhorias-110 — A página para o cliente marcar sozinho (joeapp.com.br/agendar/<endereço>): sem login.
//
//   GET  /publico/agendar/:endereco                              a barbearia, os serviços, os barbeiros e a janela
//   GET  /publico/agendar/:endereco/dias?servico=&barbeiro=      os dias com horário livre (barbeiro 0 = tanto faz)
//   GET  /publico/agendar/:endereco/horarios?servico=&barbeiro=&data=   os horários livres do dia
//   POST /publico/agendar/:endereco                              marca (devolve o código do horário e, se for o caso, o Pix do sinal)
//   GET  /publico/agendar/:endereco/horario/:codigo              o horário do cliente (e o sinal, conferido no Asaas)
//   POST /publico/agendar/:endereco/horario/:codigo/desmarcar    desmarca (antes da antecedência e sem sinal pago)
//   melhorias-111, a fila de espera relâmpago:
//   POST /publico/agendar/:endereco/espera                       entra na lista do dia (devolve o código do cliente)
//   GET  /publico/agendar/:endereco/espera/:codigo               a entrada na lista;  POST .../sair   sai da lista
//   GET  /publico/agendar/:endereco/vaga/:codigo                 a vaga oferecida pelo WhatsApp;  POST   fica com ela
//
// Só sai o que a página mostra: nada de nomes ou telefones de outros clientes (os horários vêm só como livres).
// Os tetos (contra quem enche a agenda de mentira): os pedidos por endereço de internet; os horários marcados por
// endereço de internet em cada barbearia e no total de cada barbearia, por hora; e, por WhatsApp, 2 horários
// marcados pelo link ainda por vir (lib/barbearia-link.ts).
// ───────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { ErroDaAgenda } from "../lib/barbearia-agenda";
import { desmarcarPeloLink, diasDoLink, horarioDoLink, horariosDoLink, marcarPeloLink, vitrineDoLink } from "../lib/barbearia-link";
import { aceitarVaga, entrarPeloLink, esperaDoLink, sairPeloLink, vagaDoLink } from "../lib/barbearia-espera"; // melhorias-111
import { Limitador } from "../lib/esqueci-senha";
import { ipDoPedido } from "../lib/trilha-regras";

const router: IRouter = Router();
const leituras = new Limitador(300, 10 * 60_000);
const tentativas = new Limitador(40, 60 * 60_000);
const desmarques = new Limitador(20, 60 * 60_000);
const MUITOS = "Muitos pedidos agora. Espere alguns minutos e tente de novo.";
/**
 * Os horários marcados de verdade (o erro de digitação não conta): por endereço de internet em cada barbearia
 * (no celular, muita gente sai pelo mesmo endereço da operadora) e no total de cada barbearia, por hora.
 */
class Cota {
  private marcas = new Map<string, number[]>();
  private max: number;
  constructor(max: number) { this.max = max; }
  private recentes(chave: string, agora: number): number[] {
    const l = (this.marcas.get(chave) ?? []).filter((x) => x > agora - 60 * 60_000);
    this.marcas.set(chave, l);
    return l;
  }
  cabe(chave: string, agora = Date.now()): boolean { return this.recentes(chave, agora).length < this.max; }
  anotar(chave: string, agora = Date.now()): void {
    this.recentes(chave, agora).push(agora);
    if (this.marcas.size > 5000) for (const [k, v] of this.marcas) if (!v.some((x) => x > agora - 60 * 60_000)) this.marcas.delete(k);
  }
}
const porEnderecoDeInternet = new Cota(10);
const porBarbearia = new Cota(60);
const esperasPorEnderecoDeInternet = new Cota(10); // melhorias-111
const ipDe = (req: Request): string => ipDoPedido({ remoto: req.socket?.remoteAddress ?? null, encaminhado: req.headers["x-forwarded-for"] }) ?? "?";

const responder = (fn: (req: Request, res: Response) => Promise<void>, teto: Limitador = leituras) => async (req: Request, res: Response): Promise<void> => {
  res.set("Cache-Control", "no-store");
  if (!teto.permite(ipDe(req))) { res.status(429).json({ error: MUITOS }); return; }
  try { await fn(req, res); } catch (err) {
    if (err instanceof ErroDaAgenda) { if (!res.headersSent) res.status(err.status).json({ error: err.message }); return; }
    req.log.error({ err }, "[agendar] falha");
    if (!res.headersSent) res.status(503).json({ error: "Não consegui agora. Tente de novo em instantes." });
  }
};

router.get("/publico/agendar/:endereco", responder(async (req, res) => {
  res.json(await vitrineDoLink(req.params.endereco));
}));
router.get("/publico/agendar/:endereco/dias", responder(async (req, res) => {
  res.json(await diasDoLink(req.params.endereco, req.query.servico, req.query.barbeiro));
}));
router.get("/publico/agendar/:endereco/horarios", responder(async (req, res) => {
  res.json(await horariosDoLink(req.params.endereco, req.query.servico, req.query.barbeiro, req.query.data));
}));
router.post("/publico/agendar/:endereco", responder(async (req, res) => {
  const barbearia = String(req.params.endereco ?? "").toLowerCase(), ip = `${ipDe(req)}|${barbearia}`;
  if (!porEnderecoDeInternet.cabe(ip) || !porBarbearia.cabe(barbearia)) { res.status(429).json({ error: MUITOS }); return; }
  const feito = await marcarPeloLink(barbearia, req.body);
  porEnderecoDeInternet.anotar(ip); porBarbearia.anotar(barbearia);
  res.status(201).json(feito);
}, tentativas));
// melhorias-111: a fila de espera relâmpago.
router.post("/publico/agendar/:endereco/espera", responder(async (req, res) => {
  const ip = `${ipDe(req)}|${String(req.params.endereco ?? "").toLowerCase()}`;
  if (!esperasPorEnderecoDeInternet.cabe(ip)) { res.status(429).json({ error: MUITOS }); return; }
  const feito = await entrarPeloLink(req.params.endereco, req.body);
  esperasPorEnderecoDeInternet.anotar(ip);
  res.status(201).json(feito);
}, tentativas));
router.get("/publico/agendar/:endereco/espera/:codigo", responder(async (req, res) => {
  res.json(await esperaDoLink(req.params.endereco, req.params.codigo));
}));
router.post("/publico/agendar/:endereco/espera/:codigo/sair", responder(async (req, res) => {
  res.json(await sairPeloLink(req.params.endereco, req.params.codigo));
}, desmarques));
router.get("/publico/agendar/:endereco/vaga/:codigo", responder(async (req, res) => {
  res.json(await vagaDoLink(req.params.endereco, req.params.codigo));
}));
router.post("/publico/agendar/:endereco/vaga/:codigo", responder(async (req, res) => {
  res.status(201).json(await aceitarVaga(req.params.endereco, req.params.codigo));
}, tentativas));
router.get("/publico/agendar/:endereco/horario/:codigo", responder(async (req, res) => {
  res.json(await horarioDoLink(req.params.endereco, req.params.codigo));
}));
router.post("/publico/agendar/:endereco/horario/:codigo/desmarcar", responder(async (req, res) => {
  res.json(await desmarcarPeloLink(req.params.endereco, req.params.codigo));
}, desmarques));

export default router;
