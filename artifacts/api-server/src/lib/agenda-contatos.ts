// ─────────────────────────────────────────────────────────────────────────────
// Agenda de contatos do WhatsApp
//
// POR QUE ISTO EXISTE
//
// O nome que aparecia na Caixa de Entrada vinha de um casamento direto:
// quando chegava a lista de contatos, o código procurava a conversa por
// `contato.id` e, se achasse, trocava o nome. Três coisas quebram isso, e as
// três acontecem na prática:
//
//  1. ORDEM. A lista de contatos chega na conexão, quase sempre ANTES das
//     conversas existirem na memória. `chats.get(id)` devolvia undefined e o
//     nome era jogado fora — não havia onde guardar. Quando a conversa
//     nascia, minutos depois, ninguém mais tinha aquele nome.
//
//  2. DOIS ENDEREÇOS. No Baileys 7 o mesmo contato tem `id`, `lid` (@lid) e
//     `phoneNumber` (@s.whatsapp.net). A conversa fica gravada num espaço e o
//     contato chega identificado no outro. O casamento por `id` falha, mesmo
//     com o nome ali, na mão.
//
//  3. O NONO DÍGITO. No Brasil o mesmo celular circula como 5531_98718555 e
//     como 5531_998718555. São a mesma pessoa e chaves diferentes.
//
// A agenda resolve os três guardando o nome por TODAS as chaves conhecidas do
// contato, de forma independente de a conversa já existir ou não, e sendo
// consultada na hora de exibir. É um catálogo, não um efeito colateral.
//
// Arquivo sem nenhum import de propósito: roda nos testes em milissegundos e
// não depende de socket, de disco nem de rede.
// ─────────────────────────────────────────────────────────────────────────────

/** De onde veio o nome, em ordem de confiança. */
export type FonteDoNome = "perfil" | "verificado" | "agenda";

const PESO: Record<FonteDoNome, number> = {
  // Nome que a própria pessoa pôs no perfil dela (pushName/notify). Serve,
  // mas é o que ela quis mostrar ao mundo — pode ser apelido ou slogan.
  perfil: 1,
  // Nome verificado de conta comercial.
  verificado: 2,
  // O nome que VOCÊ salvou na sua agenda. É o que o usuário espera ver, e por
  // isso ganha de todos os outros.
  agenda: 3,
};

export type ContatoBruto = {
  id?: string | null;
  lid?: string | null;
  phoneNumber?: string | null;
  name?: string | null;
  notify?: string | null;
  verifiedName?: string | null;
};

type Entrada = { nome: string; fonte: FonteDoNome };

/** Só os dígitos da parte esquerda do JID ("5531...@s.whatsapp.net:12" → "5531..."). */
export function digitosDoJid(jid?: string | null): string | null {
  if (!jid) return null;
  const esquerda = jid.split("@")[0]?.split(":")[0] ?? "";
  const d = esquerda.replace(/\D/g, "");
  return d.length ? d : null;
}

/**
 * Chave exata do JID. Os dois espaços de endereço ficam separados de
 * propósito: o número do @lid NÃO é telefone, e tratar os dois como iguais
 * junta pessoas diferentes.
 */
export function chaveDoJid(jid?: string | null): string | null {
  if (!jid) return null;
  // Grupo, canal e lista de transmissão não são contato — têm nome próprio.
  if (/@(g\.us|newsletter|broadcast)$/.test(jid)) return null;
  const d = digitosDoJid(jid);
  if (!d) return null;
  return jid.endsWith("@lid") ? `lid:${d}` : `pn:${d}`;
}

/**
 * Chave tolerante ao nono dígito brasileiro. 5531 98718555 e 5531 998718555
 * caem na mesma chave. Vale só para o DDI 55 e só para celular — mexer em
 * número de outro país seria adivinhação.
 *
 * Usada apenas como ÚLTIMO recurso, depois da chave exata falhar, porque ela
 * é deliberadamente mais frouxa.
 */
export function chaveFrouxaBR(digitos?: string | null): string | null {
  const d = (digitos ?? "").replace(/\D/g, "");
  if (!d.startsWith("55")) return null;
  const ddd = d.slice(2, 4);
  let resto = d.slice(4);
  if (ddd.length !== 2) return null;
  if (resto.length === 9 && resto.startsWith("9")) resto = resto.slice(1);
  if (resto.length !== 8) return null;
  return `br:55${ddd}${resto}`;
}

/**
 * O nome serve? Recusa vazio, número de telefone disfarçado de nome e os
 * rótulos genéricos que o próprio app usa quando não sabe quem é — aceitar
 * qualquer um deles seria gravar o problema como se fosse a solução.
 */
export function nomeUtilizavel(bruto?: string | null): string | null {
  const n = (bruto ?? "").trim().replace(/\s+/g, " ");
  if (n.length < 1 || n.length > 60) return null;
  if (/^\+?[\d\s().-]{5,}$/.test(n)) return null; // é telefone, não nome
  const baixo = n.toLowerCase();
  if (baixo === "grupo" || baixo === "canal" || baixo === "contato") return null;
  return n;
}

export class Agenda {
  /** chave (exata ou frouxa) → melhor nome conhecido */
  private nomes = new Map<string, Entrada>();
  /** dígitos do @lid → dígitos do telefone, quando o WhatsApp revela o par */
  private lidParaPn = new Map<string, string>();
  private pnParaLid = new Map<string, string>();

  /** Registra o par @lid ↔ telefone. Vem de `lid-mapping.update` e do histórico. */
  vincular(pn?: string | null, lid?: string | null): void {
    const dPn = digitosDoJid(pn);
    const dLid = digitosDoJid(lid);
    if (!dPn || !dLid) return;
    this.lidParaPn.set(dLid, dPn);
    this.pnParaLid.set(dPn, dLid);
  }

  private gravar(chave: string | null, nome: string, fonte: FonteDoNome): void {
    if (!chave) return;
    const atual = this.nomes.get(chave);
    // Empate vai para o mais recente: um contato renomeado na agenda precisa
    // conseguir corrigir o que já estava gravado.
    if (atual && PESO[atual.fonte] > PESO[fonte]) return;
    this.nomes.set(chave, { nome, fonte });
  }

  /**
   * Guarda tudo que der do contato: o nome sob cada identidade que ele
   * apresentar, e o vínculo entre elas. Devolve true se algo mudou.
   */
  registrar(c: ContatoBruto): boolean {
    if (!c) return false;
    this.vincular(c.phoneNumber, c.lid);
    // O `id` pode ser qualquer um dos dois espaços — vincula com o irmão.
    if (c.id?.endsWith("@lid")) this.vincular(c.phoneNumber, c.id);
    else if (c.id) this.vincular(c.id, c.lid);

    const candidatos: Array<[string | null | undefined, FonteDoNome]> = [
      [c.name, "agenda"],
      [c.verifiedName, "verificado"],
      [c.notify, "perfil"],
    ];

    let mudou = false;
    for (const [bruto, fonte] of candidatos) {
      const nome = nomeUtilizavel(bruto);
      if (!nome) continue;
      const chaves = new Set<string>();
      for (const jid of [c.id, c.lid, c.phoneNumber]) {
        const k = chaveDoJid(jid);
        if (k) chaves.add(k);
        // Só telefone ganha chave frouxa: o número do @lid não é telefone e
        // normalizá-lo como se fosse inventaria vínculo que não existe.
        if (k?.startsWith("pn:")) {
          const frouxa = chaveFrouxaBR(k.slice(3));
          if (frouxa) chaves.add(frouxa);
        }
      }
      for (const k of chaves) {
        const antes = this.nomes.get(k)?.nome;
        this.gravar(k, nome, fonte);
        if (this.nomes.get(k)?.nome !== antes) mudou = true;
      }
    }
    return mudou;
  }

  /** Atalho para nome solto já associado a um JID (ex.: pushName de mensagem). */
  registrarNome(jid: string, bruto: string | null | undefined, fonte: FonteDoNome): boolean {
    const nome = nomeUtilizavel(bruto);
    const chave = chaveDoJid(jid);
    if (!nome || !chave) return false;
    const antes = this.nomes.get(chave)?.nome;
    this.gravar(chave, nome, fonte);
    if (chave.startsWith("pn:")) this.gravar(chaveFrouxaBR(chave.slice(3)), nome, fonte);
    return this.nomes.get(chave)?.nome !== antes;
  }

  /**
   * O nome deste JID, procurando em três voltas: a chave exata, a chave do
   * outro espaço de endereço (via vínculo @lid ↔ telefone) e a chave frouxa
   * do nono dígito.
   */
  nomeDe(jid: string): string | null {
    const chave = chaveDoJid(jid);
    if (!chave) return null;

    const direto = this.nomes.get(chave);
    if (direto) return direto.nome;

    const digitos = chave.slice(3);
    const irmao = chave.startsWith("lid:")
      ? this.lidParaPn.get(digitos) && `pn:${this.lidParaPn.get(digitos)}`
      : this.pnParaLid.get(digitos) && `lid:${this.pnParaLid.get(digitos)}`;
    if (irmao) {
      const porIrmao = this.nomes.get(irmao);
      if (porIrmao) return porIrmao.nome;
    }

    if (chave.startsWith("pn:")) {
      const frouxa = chaveFrouxaBR(digitos);
      const porFrouxa = frouxa ? this.nomes.get(frouxa) : undefined;
      if (porFrouxa) return porFrouxa.nome;
    }

    return null;
  }

  get tamanho(): number {
    return this.nomes.size;
  }

  /**
   * Quantos nomes vieram de cada fonte.
   *
   * O total sozinho engana: o replay do histórico registra o nome de perfil
   * (pushName) de todo mundo que já te escreveu, então a agenda fica cheia
   * sem ter um único nome que VOCÊ salvou. Quem responde "a lista de contatos
   * chegou?" é a contagem da fonte "agenda", não o total.
   */
  tamanhoPorFonte(fonte: FonteDoNome): number {
    let n = 0;
    for (const e of this.nomes.values()) if (e.fonte === fonte) n++;
    return n;
  }

  paraJSON(): { nomes: [string, Entrada][]; lidParaPn: [string, string][] } {
    return {
      nomes: Array.from(this.nomes.entries()),
      lidParaPn: Array.from(this.lidParaPn.entries()),
    };
  }

  static deJSON(data: unknown): Agenda {
    const a = new Agenda();
    const d = data as { nomes?: [string, Entrada][]; lidParaPn?: [string, string][] } | null;
    for (const [k, v] of d?.nomes ?? []) {
      if (typeof k === "string" && v && typeof v.nome === "string") {
        a.nomes.set(k, { nome: v.nome, fonte: (v.fonte in PESO ? v.fonte : "perfil") as FonteDoNome });
      }
    }
    for (const [lid, pn] of d?.lidParaPn ?? []) {
      if (typeof lid === "string" && typeof pn === "string") {
        a.lidParaPn.set(lid, pn);
        a.pnParaLid.set(pn, lid);
      }
    }
    return a;
  }

  limpar(): void {
    this.nomes.clear();
    this.lidParaPn.clear();
    this.pnParaLid.clear();
  }
}
