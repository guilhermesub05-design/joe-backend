import { souDono } from "./processos";
import { remetenteDoAlerta } from "./alerta";
import { retratoNoBanco } from "./whatsapp-ponte";
import { escolherRemetenteDoAlerta } from "./command-center-regras";
import { empresasDosAdmins } from "./tenant";

// ─────────────────────────────────────────────────────────────────────────────
// "A Matriz tem WhatsApp conectado?" — a pergunta das telas, de QUALQUER processo.
//
// A conexão do WhatsApp mora no processo dono (lib/processos.ts). Perguntada a
// um processo que não é o dono, a conta feita só com as conexões dele dizia
// "não conectado" mesmo com a Matriz conectada — e a tela acendia um aviso
// falso metade das vezes. O dono olha a conexão na mão; os outros, o espelho
// que o dono mantém no banco (whatsapp-ponte.ts). Quem MANDA a mensagem
// continua sendo só o dono, com remetenteDoAlerta.
// ─────────────────────────────────────────────────────────────────────────────
export async function remetenteVistoDaqui(): Promise<number | null> {
  if (souDono()) return remetenteDoAlerta();
  const retrato = await retratoNoBanco();
  return escolherRemetenteDoAlerta(retrato.conectadas, await empresasDosAdmins());
}
