// Issue #6 (B4): a trava de canal do WhatsApp, no servidor. Quem dispara diz
// que tipo de envio é (comTipoDeEnvio: agente, campanha, lembrete); o que não
// diz é conversa manual. Os envios passam por lib/whatsapp.ts, que pergunta
// aqui antes de usar o QR. As regras estão em whatsapp-canal-regras.ts.

import { AsyncLocalStorage } from "node:async_hooks";
import { db, auditLogsTable } from "@workspace/db";
import { planoEfetivo } from "./plano-banco";
import { sobMedidaDaEmpresa } from "./licenca-sob-medida";
import { empresasDosAdmins } from "./tenant";
import { logger } from "./logger";
import { decidirEnvio, qrPermitido, ritmoPermite, type Decisao, type TipoDeEnvio } from "./whatsapp-canal-regras";

export { AVISO_RISCO_QR, type TipoDeEnvio } from "./whatsapp-canal-regras";

const contexto = new AsyncLocalStorage<TipoDeEnvio>();
/** Roda `fn` marcando os envios de WhatsApp dentro dela como deste tipo. */
export function comTipoDeEnvio<T>(tipo: TipoDeEnvio, fn: () => T): T { return contexto.run(tipo, fn); }
export function tipoDoEnvio(): TipoDeEnvio { return contexto.getStore() ?? "manual"; }

export class ErroDoCanal extends Error {
  codigo: string; status: number; oficialNecessaria: boolean;
  constructor(d: Exclude<Decisao, { ok: true }>) {
    super(d.mensagem);
    this.codigo = d.codigo;
    this.status = d.codigo === "ritmo" ? 429 : 409;
    this.oficialNecessaria = d.codigo === "precisa_oficial" || d.codigo === "qr_fora_do_plano";
  }
}
export const ehErroDoCanal = (e: unknown): e is ErroDoCanal => e instanceof ErroDoCanal;

const VALIDADE_MS = 60_000;
const lembrados = new Map<number, { qr: boolean; em: number }>();
export function esquecerCanal(empresa?: number): void { if (empresa) lembrados.delete(empresa); else lembrados.clear(); }

/** O QR é permitido para esta empresa? (o plano em vigor; o Custom sim; a empresa da plataforma, sempre: é dela o número dos alertas). */
export async function qrNoPlano(empresa: number): Promise<boolean> {
  const c = lembrados.get(empresa);
  if (c && Date.now() - c.em < VALIDADE_MS) return c.qr;
  let qr = true;
  try {
    const [vigor, sob, admins] = await Promise.all([planoEfetivo(empresa), sobMedidaDaEmpresa(empresa).catch(() => null), empresasDosAdmins().catch(() => [] as number[])]);
    qr = (admins as number[]).includes(empresa) || qrPermitido(vigor.plano, !!sob?.personalizado);
  } catch (err) {
    // Sem banco não dá para saber o plano: não derruba a conversa manual de quem já está conectado.
    logger.warn({ msg: err instanceof Error ? err.message : String(err) }, "[whatsapp canal] não consegui ler o plano");
  }
  lembrados.set(empresa, { qr, em: Date.now() });
  return qr;
}

// O ritmo dos lembretes pelo QR, por número (por empresa).
const enviosDeLembrete = new Map<number, number[]>();
function ritmoOk(empresa: number, agora = Date.now()): boolean {
  const lista = (enviosDeLembrete.get(empresa) ?? []).filter((t) => agora - t < 3_600_000);
  enviosDeLembrete.set(empresa, lista);
  return ritmoPermite(lista, agora);
}
function anotarLembrete(empresa: number, agora = Date.now()): void {
  enviosDeLembrete.set(empresa, [...(enviosDeLembrete.get(empresa) ?? []), agora]);
}
/** Só para os testes. */
export function zerarRitmo(): void { enviosDeLembrete.clear(); }

// Registro do envio barrado na auditoria (no máximo um por empresa e motivo a cada 10 min, para não lotar).
const ultimoRegistro = new Map<string, number>();
async function registrarBloqueio(empresa: number, tipo: TipoDeEnvio, d: Exclude<Decisao, { ok: true }>): Promise<void> {
  const chave = `${empresa}:${d.codigo}:${tipo}`;
  if (Date.now() - (ultimoRegistro.get(chave) ?? 0) < 10 * 60_000) return;
  ultimoRegistro.set(chave, Date.now());
  await db.insert(auditLogsTable).values({ ownerId: empresa, operador: "Sistema", evento: "WHATSAPP_ENVIO_BARRADO", detalhes: `${tipo}: ${d.mensagem}` }).catch(() => undefined);
}

/**
 * A conferência antes de um envio. `oficial`: a API oficial está ligada (aí
 * tudo pode). `jaConversou`: o contato já mandou mensagem à empresa (só
 * importa para lembrete pelo QR). Lança ErroDoCanal quando não pode.
 */
export async function conferirEnvio(o: { empresa: number; oficial: boolean; jaConversou: () => boolean }): Promise<void> {
  const tipo = tipoDoEnvio();
  if (o.oficial) return;
  const qr = await qrNoPlano(o.empresa);
  const d = decidirEnvio({ tipo, oficial: false, qrNoPlano: qr, jaConversou: tipo === "lembrete" ? o.jaConversou() : undefined, ritmoOk: tipo === "lembrete" ? ritmoOk(o.empresa) : undefined });
  if (!d.ok) {
    await registrarBloqueio(o.empresa, tipo, d);
    throw new ErroDoCanal(d);
  }
  if (tipo === "lembrete") anotarLembrete(o.empresa);
}

/** Para as telas: o que esta empresa pode fazer no WhatsApp. */
export async function canalDaEmpresa(empresa: number, oficial: boolean): Promise<{ oficial: boolean; qrPermitido: boolean; agenteECampanha: boolean }> {
  return { oficial, qrPermitido: await qrNoPlano(empresa), agenteECampanha: oficial };
}
