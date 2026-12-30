// ─────────────────────────────────────────────────────────────────────────────
// O freio do login (issue #1): tentativa repetida trava; quem acerta a senha, não.
//
// Conta só as FALHAS, em duas chaves:
//   · e-mail + IP: 5 falhas em 15 minutos travam aquele e-mail daquele IP até a
//     janela passar. Quem erra a própria senha 5 vezes espera; um atacante em
//     outro IP não tranca o dono da conta para fora.
//   · IP: 30 falhas em 15 minutos (vários e-mails) travam o IP — é o "testar uma
//     lista de senhas vazadas".
// Acertar a senha limpa a falha daquele e-mail naquele IP. A conferência vem
// ANTES da senha: quem está travado nem chega a gastar o bcrypt do servidor.
// Fica na memória do processo (cada processo da hospedagem conta o seu).
// ─────────────────────────────────────────────────────────────────────────────

export const FALHAS_POR_EMAIL = 5;
export const FALHAS_POR_IP = 30;
export const JANELA_MS = 15 * 60_000;

export class FreioDeLogin {
  private falhas = new Map<string, number[]>();
  private porEmail: number;
  private porIp: number;
  private janelaMs: number;
  constructor(porEmail = FALHAS_POR_EMAIL, porIp = FALHAS_POR_IP, janelaMs = JANELA_MS) {
    this.porEmail = porEmail; this.porIp = porIp; this.janelaMs = janelaMs;
  }
  private recentes(chave: string, agora: number): number[] {
    const l = (this.falhas.get(chave) ?? []).filter((t) => t > agora - this.janelaMs);
    if (l.length) this.falhas.set(chave, l); else this.falhas.delete(chave);
    return l;
  }
  /** Pode tentar agora? Se não, em quantos minutos (arredondado para cima). */
  pode(email: string, ip: string, agora = Date.now()): { ok: true } | { ok: false; minutos: number } {
    const ke = `e|${email.trim().toLowerCase()}|${ip}`, ki = `i|${ip}`;
    const e = this.recentes(ke, agora), i = this.recentes(ki, agora);
    const travaE = e.length >= this.porEmail ? e[e.length - this.porEmail]! + this.janelaMs : 0;
    const travaI = i.length >= this.porIp ? i[i.length - this.porIp]! + this.janelaMs : 0;
    const ate = Math.max(travaE, travaI);
    return ate > agora ? { ok: false, minutos: Math.max(1, Math.ceil((ate - agora) / 60_000)) } : { ok: true };
  }
  falhou(email: string, ip: string, agora = Date.now()): void {
    for (const k of [`e|${email.trim().toLowerCase()}|${ip}`, `i|${ip}`]) {
      const l = this.recentes(k, agora); l.push(agora); this.falhas.set(k, l);
    }
    if (this.falhas.size > 20_000) for (const k of [...this.falhas.keys()]) this.recentes(k, agora);
  }
  acertou(email: string, ip: string): void {
    this.falhas.delete(`e|${email.trim().toLowerCase()}|${ip}`);
  }
}

export function recadoDoFreio(minutos: number): string {
  return `Muitas tentativas de entrar com senha errada. Por segurança, espere ${minutos} ${minutos === 1 ? "minuto" : "minutos"} e tente de novo (ou use "Esqueci a senha").`;
}
