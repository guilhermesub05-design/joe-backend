// ─────────────────────────────────────────────────────────────────────────────
// Registrar uma falha nunca pode virar outra falha
//
// O index.ts segura exceções e promises rejeitadas soltas para o servidor não
// cair por causa de uma conexão instável. Só que o handler escreve no logger —
// e, se o próprio logger quebrar (a saída fechou, a thread de log morreu), o
// handler lança de novo, o que dispara o handler outra vez, e assim por
// diante. Foi o que travou o JOE no PC: dezenas de milhares de exceções por
// segundo, o servidor parado e nenhuma linha no terminal.
//
// Daqui não sai exceção nenhuma: se o logger falhar, a falha vai para a
// reserva (console.error); se a reserva também falhar, desiste em silêncio. E
// uma falha que acontece ENQUANTO outra está sendo registrada é ignorada, em
// vez de entrar em laço.
// ─────────────────────────────────────────────────────────────────────────────

export type Registro = (mensagem: string, err: unknown) => void;

export function criarRegistroDeFalha(o: {
  log: Registro;
  alertar: Registro;
  reserva?: Registro;
}): (mensagem: string, tituloDoAlerta: string, err: unknown) => void {
  const reserva: Registro = o.reserva ?? ((mensagem, err) => console.error(mensagem, err));
  let registrando = false;
  return (mensagem, tituloDoAlerta, err) => {
    if (registrando) return;
    registrando = true;
    try {
      try {
        o.log(mensagem, err);
      } catch {
        try { reserva(mensagem, err); } catch { /* sem saída nenhuma: desiste */ }
      }
      try { o.alertar(tituloDoAlerta, err); } catch { /* o alerta é um extra */ }
    } finally {
      registrando = false;
    }
  };
}
