import { isEmailConfigured, isEmailConfiguredForOwner, sendEmail, sendEmailForOwner } from "./email";
import { empresasDosAdmins } from "./tenant";
import { bater, falhou } from "./batimentos";
import { ModuloPausado, exigirModuloLigado } from "./pausas";

// ── O e-mail que sai em nome do JOE ────────────────────────────────────────
//
// Senha nova, convite para a equipe: mensagens que não são de uma empresa para
// o cliente dela, e sim da plataforma para quem usa o JOE. Saem pela conta da
// PLATAFORMA: as variáveis SMTP do servidor, se existirem; senão a conta de
// e-mail que a Matriz (a empresa de um Master Admin) conectou — em
// Configurações ou no Command Center (Ajustes & Chaves).
//
// Sem nenhuma das duas, lança "E-mail não configurado." — quem chama decide o
// que fazer (o convite devolve o link para copiar; o "esqueci minha senha"
// abre um chamado).

/**
 * Por onde a plataforma manda e-mail agora: o SMTP do servidor, a conta de
 * e-mail de uma empresa de Master Admin (a primeira que tem, na ordem de
 * empresasDosAdmins), ou nenhum. A mesma resposta para quem manda, para o
 * resumo semanal e para a luz do Command Center.
 */
export type ContaDaPlataforma = { origem: "servidor" } | { origem: "matriz"; empresa: number } | null;
export async function contaDaPlataforma(): Promise<ContaDaPlataforma> {
  if (isEmailConfigured()) return { origem: "servidor" };
  for (const empresa of await empresasDosAdmins()) {
    try {
      if (await isEmailConfiguredForOwner(empresa)) return { origem: "matriz", empresa };
    } catch { /* banco instável: tenta a próxima */ }
  }
  return null;
}

export async function enviarPelaPlataforma(msg: { to: string[]; subject: string; text: string; html: string }): Promise<void> {
  // A luz "E-mail da plataforma" do Command Center acompanha cada envio. Sem
  // conta configurada não é falha do serviço (é falta de configuração, que a
  // tela já mostra); pausado pelo interruptor também não.
  try {
    // Pausado pelo interruptor barra antes de tudo — até antes de procurar a conta.
    await exigirModuloLigado("email_envio");
    const conta = await contaDaPlataforma();
    if (!conta) throw Object.assign(new Error("E-mail não configurado."), { semConta: true });
    if (conta.origem === "servidor") await sendEmail(msg);
    else await sendEmailForOwner(conta.empresa, msg);
    bater("email");
  } catch (err) {
    const semConta = (err as { semConta?: boolean })?.semConta || /^E-mail não configurado/.test((err as Error)?.message ?? "");
    if (!semConta && !(err instanceof ModuloPausado)) falhou("email", err);
    throw err;
  }
}
