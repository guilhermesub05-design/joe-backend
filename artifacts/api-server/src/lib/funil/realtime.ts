// Camada de tempo real do Funil de Vendas — Socket.io anexado ao MESMO servidor
// HTTP do Express (index.ts chama initFunilSocket(server) uma vez, depois do
// app.listen). Mutações continuam indo pela API REST normal (mesmo padrão do
// resto do app); o socket serve só pra EMPURRAR eventos pro painel do vendedor
// sem precisar de polling — digitando, nova mensagem, handoff, sussurro do
// copiloto, e a confirmação de takeover.
import type { Server as HTTPServer } from "http";
import { Server as SocketIOServer } from "socket.io";
import { and, eq } from "drizzle-orm";
import { db, funilLeadsTable } from "@workspace/db";
import { getSession } from "../auth";
import { resolverAcesso } from "../tenant";
import { alcanceDe } from "../alcance";
import { conversaNoAlcance } from "../alcance-funil";

let io: SocketIOServer | null = null;

// ── AS SALAS SÃO DA EMPRESA, E A PORTA É A MESMA DO REST ──────────────────
//
// Duas brechas moravam aqui, e as duas entregavam conversa de WhatsApp de um
// cliente para outro, ao vivo:
//
//   1. A sala do portal era `portal:<id do USUÁRIO>`, mas as mensagens saem
//      para `portal:<id da EMPRESA>`. Desde que a empresa virou o inquilino,
//      esses números são contagens diferentes que se cruzam: o usuário 12 (um
//      vendedor da Acme) recebia os alertas da EMPRESA 12, que é outro cliente.
//      Agora a sala sai de resolverAcesso — a mesma decisão do attachOwner,
//      com a mesma regra de visita do admin.
//
//   2. "funil:entrar_sala" aceitava qualquer número. Qualquer pessoa logada, de
//      qualquer empresa, pedia a sala 1, 2, 3... e passava a ouvir as mensagens,
//      o "digitando" e os sussurros do copiloto daquelas conversas. Agora a
//      sala só abre se a conversa for da empresa da conexão.

/** A conversa do funil pertence a esta empresa? Falha fechado. */
export async function conversaDaEmpresa(funilLeadId: number, empresa: number): Promise<boolean> {
  if (!Number.isSafeInteger(funilLeadId) || funilLeadId <= 0) return false;
  if (!Number.isSafeInteger(empresa) || empresa <= 0) return false;
  try {
    const [f] = await db
      .select({ id: funilLeadsTable.id })
      .from(funilLeadsTable)
      .where(and(eq(funilLeadsTable.id, funilLeadId), eq(funilLeadsTable.ownerId, empresa)))
      .limit(1);
    return Boolean(f);
  } catch {
    return false;
  }
}

export function initFunilSocket(httpServer: HTTPServer): SocketIOServer {
  io = new SocketIOServer(httpServer, {
    cors: { origin: true, credentials: true },
    // Mesmo transporte que Socket.io já usa por padrão: WebSocket, com fallback
    // automático pra long-polling atrás de proxy (relevante na Hostinger).
  });
  ligarRegras(io);
  return io;
}

/**
 * As regras de autenticação e de sala. Separadas do `new Server` para o teste
 * montar um socket.io de verdade com elas, sem o resto do servidor.
 */
export function ligarRegras(servidor: SocketIOServer): void {
  // Handshake só aceita quem já tem uma sessão válida — reaproveita o MESMO
  // lib/auth.ts usado pelo REST (middlewares/require-auth.ts), sem sistema de
  // autenticação paralelo. O `portal` do handshake faz o papel do cabeçalho
  // x-portal-id: só vale para o admin, e só para uma empresa que existe.
  servidor.use(async (socket, next) => {
    const token = (socket.handshake.auth?.token as string | undefined) ?? "";
    try {
      const session = token ? await getSession(token) : undefined;
      if (!session) {
        next(new Error("unauthorized"));
        return;
      }
      const acesso = await resolverAcesso({
        usuarioId: session.userId,
        email: session.email,
        papel: session.role,
        pedidoCru: socket.handshake.auth?.portal ?? null,
      });
      socket.data.session = session;
      socket.data.empresa = acesso.empresa;
      // O mesmo alcance do REST: o vendedor só entra na sala das conversas
      // dele e da fila sem dono (lib/alcance-funil.ts).
      socket.data.alcance = alcanceDe(session.role, acesso.recorte);
      next();
    } catch (err) {
      next(err instanceof Error ? err : new Error("auth failure"));
    }
  });

  servidor.on("connection", (socket) => {
    const empresa = Number(socket.data.empresa);
    if (!socket.data.session || !Number.isSafeInteger(empresa) || empresa <= 0) {
      socket.disconnect(true);
      return;
    }
    // Sala da empresa inteira — é onde chegam os alertas de handoff (ninguém
    // ainda tem a conversa específica aberta nesse momento).
    void socket.join(`portal:${empresa}`);

    // Abriu o painel de Modo Sombra de uma conversa específica.
    socket.on("funil:entrar_sala", async (funilLeadId: unknown) => {
      const id = Number(funilLeadId);
      const a = socket.data.alcance ?? alcanceDe(undefined, undefined);
      if (await conversaNoAlcance(id, empresa, a)) void socket.join(`funil:${id}`);
    });
    socket.on("funil:sair_sala", (funilLeadId: unknown) => {
      const id = Number(funilLeadId);
      if (!Number.isNaN(id)) void socket.leave(`funil:${id}`);
    });
  });
}

function getIo(): SocketIOServer | null {
  return io;
}

/**
 * Este processo deixou de ser o dono (lib/processos.ts): fecha a conexão de
 * quem está ouvindo o tempo real por aqui. O navegador reconecta sozinho em
 * instantes — e a conexão nova vai para o dono novo, que é quem emite as
 * mensagens do WhatsApp. (Fechar a conexão, e não "desconectar o socket": um
 * desconectar pedido pelo servidor faz o navegador desistir de reconectar.)
 */
export function soltarClientesDoTempoReal(): number {
  const clientes = (io?.engine as unknown as { clients?: Record<string, { close: () => void }> } | undefined)?.clients ?? {};
  let n = 0;
  for (const c of Object.values(clientes)) {
    try { c.close(); n++; } catch { /* já fechado */ }
  }
  return n;
}

// Emite pro portal inteiro (alertas amplos, tipo o handoff) — quem ainda não
// abriu essa conversa específica também precisa saber.
export function emitToPortal(ownerId: number, event: string, payload: unknown): void {
  getIo()?.to(`portal:${ownerId}`).emit(event, payload);
}

// Emite só pra quem já abriu a conversa (Modo Sombra) — typing, sussurro
// privado, confirmação de takeover. Nunca deve vazar pro portal inteiro.
export function emitToFunil(funilLeadId: number, event: string, payload: unknown): void {
  getIo()?.to(`funil:${funilLeadId}`).emit(event, payload);
}

// Eventos relevantes nos dois níveis (ex.: nova mensagem — atualiza um badge no
// portal E a transcrição de quem está com a conversa aberta).
export function emitFunilEvent(ownerId: number, funilLeadId: number, event: string, payload: unknown): void {
  const server = getIo();
  if (!server) return;
  server.to(`portal:${ownerId}`).to(`funil:${funilLeadId}`).emit(event, payload);
}
