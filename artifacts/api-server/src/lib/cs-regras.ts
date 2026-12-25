// ─────────────────────────────────────────────────────────────────────────────
// Implantação (Customer Success) — as regras, sem banco: as fases, o health
// score e a leitura do que a tela manda.
//
// O health score é uma conta simples e explicada: começa em 100 e perde pontos
// por motivos que a pessoa vê no card (parada na fase além do prazo, dias sem
// falar com o cliente, kick-off sem data, cliente insatisfeito). Sem caixa-preta:
// cada ponto perdido tem uma frase.
// ─────────────────────────────────────────────────────────────────────────────

export const FASES = [
  { id: "kickoff", nome: "Aguardando Kick-off", prazoDias: 7, dica: "Marcar a reunião de abertura com o cliente e alinhar o que foi vendido." },
  { id: "treinamento", nome: "Em Treinamento", prazoDias: 14, dica: "Ensinar o time do cliente a usar o que ele comprou." },
  { id: "configuracao", nome: "Em Configuração", prazoDias: 21, dica: "Deixar tudo configurado para o dia a dia do cliente." },
  { id: "adocao", nome: "Adoção Concluída", prazoDias: null, dica: "O cliente usa sozinho: a implantação terminou." },
] as const;
export type Fase = (typeof FASES)[number]["id"];
export const ehFase = (v: unknown): v is Fase => FASES.some((f) => f.id === v);
export const nomeDaFase = (f: string) => FASES.find((x) => x.id === f)?.nome ?? f;

export const SENTIMENTOS = { positivo: "Positivo", neutro: "Neutro", negativo: "Negativo" } as const;
export type Sentimento = keyof typeof SENTIMENTOS;
export const ehSentimento = (v: unknown): v is Sentimento => typeof v === "string" && Object.hasOwn(SENTIMENTOS, v);

export const CANAIS_CONTATO = { reuniao: "Reunião", ligacao: "Ligação", whatsapp: "WhatsApp", email: "E-mail", outro: "Outro" } as const;
export type CanalContato = keyof typeof CANAIS_CONTATO;
const ehCanalContato = (v: unknown): v is CanalContato => typeof v === "string" && Object.hasOwn(CANAIS_CONTATO, v);

const DIA = 86_400_000;
export const diasEntre = (de: Date, ate: Date) => Math.max(0, Math.floor((ate.getTime() - de.getTime()) / DIA));
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

/** Sem contato por mais que isto, o score começa a cair. */
export const DIAS_SEM_CONTATO = 7;
/** Na fase de kick-off por mais que isto sem data marcada, o score cai. */
export const DIAS_PARA_MARCAR_KICKOFF = 3;

export type Nivel = "saudavel" | "atencao" | "risco";
export type Saude = { score: number; nivel: Nivel; motivos: { texto: string; pontos: number }[]; dias_na_fase: number; dias_sem_contato: number };

export function nivelDoScore(score: number): Nivel {
  return score >= 70 ? "saudavel" : score >= 40 ? "atencao" : "risco";
}

export function saudeDaImplantacao(
  i: { fase: string; faseDesde: Date; ganhoEm: Date; ultimoContatoEm: Date | null; sentimento: string | null; kickoffEm: string | null },
  agora: Date,
): Saude {
  const motivos: { texto: string; pontos: number }[] = [];
  const fase = FASES.find((f) => f.id === i.fase) ?? FASES[0];
  const naFase = diasEntre(i.faseDesde, agora);
  const semContato = diasEntre(i.ultimoContatoEm ?? i.ganhoEm, agora);
  if (fase.id !== "adocao") {
    if (fase.prazoDias !== null && naFase > fase.prazoDias) {
      motivos.push({ texto: `Há ${plural(naFase, "dia", "dias")} em ${fase.nome} — o prazo é de ${fase.prazoDias}.`, pontos: Math.min(40, 3 * (naFase - fase.prazoDias)) });
    }
    if (semContato > DIAS_SEM_CONTATO) {
      motivos.push({
        texto: i.ultimoContatoEm ? `${plural(semContato, "dia", "dias")} sem contato com o cliente.` : `Nenhum contato registrado desde a venda (${plural(semContato, "dia", "dias")}).`,
        pontos: Math.min(30, 2 * (semContato - DIAS_SEM_CONTATO)),
      });
    }
    if (fase.id === "kickoff" && !i.kickoffEm && naFase >= DIAS_PARA_MARCAR_KICKOFF) {
      motivos.push({ texto: "Kick-off sem data marcada.", pontos: 15 });
    }
  }
  if (i.sentimento === "negativo") motivos.push({ texto: "O cliente está insatisfeito (sentimento negativo).", pontos: 30 });
  else if (i.sentimento === "neutro") motivos.push({ texto: "O cliente está morno (sentimento neutro).", pontos: 10 });
  const score = Math.max(0, 100 - motivos.reduce((s, m) => s + m.pontos, 0));
  return { score, nivel: nivelDoScore(score), motivos, dias_na_fase: naFase, dias_sem_contato: semContato };
}

type Lido<T> = { ok: true; valor: T } | { ok: false; erro: string };
const DATA = /^(\d{4})-(\d{2})-(\d{2})$/;
function dataValida(s: string): boolean {
  const m = DATA.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}
const vazio = (v: unknown) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

export type Atualizacao = Partial<{ fase: Fase; responsavelId: number | null; kickoffEm: string | null; sentimento: Sentimento | null; notas: string | null }>;

/** O que a tela manda para mudar uma implantação: só os campos que vieram. */
export function lerAtualizacao(b: Record<string, unknown>, hoje: string): Lido<Atualizacao> {
  const v: Atualizacao = {};
  if ("fase" in b) {
    if (!ehFase(b.fase)) return { ok: false, erro: "Fase desconhecida." };
    v.fase = b.fase;
  }
  if ("responsavel_id" in b) {
    if (vazio(b.responsavel_id) || b.responsavel_id === 0) v.responsavelId = null;
    else {
      const n = Number(b.responsavel_id);
      if (!Number.isInteger(n) || n <= 0) return { ok: false, erro: "Responsável inválido." };
      v.responsavelId = n;
    }
  }
  if ("kickoff_em" in b) {
    if (vazio(b.kickoff_em)) v.kickoffEm = null;
    else {
      const s = String(b.kickoff_em).trim();
      if (!dataValida(s)) return { ok: false, erro: "Data do kick-off inválida." };
      const ano = Number(hoje.slice(0, 4));
      if (Math.abs(Number(s.slice(0, 4)) - ano) > 2) return { ok: false, erro: "A data do kick-off está longe demais de hoje." };
      v.kickoffEm = s;
    }
  }
  if ("sentimento" in b) {
    if (vazio(b.sentimento)) v.sentimento = null;
    else if (!ehSentimento(b.sentimento)) return { ok: false, erro: "Sentimento desconhecido." };
    else v.sentimento = b.sentimento;
  }
  if ("notas" in b) {
    if (vazio(b.notas)) v.notas = null;
    else {
      const t = String(b.notas).trim();
      if (t.length > 4000) return { ok: false, erro: "As notas passam de 4.000 caracteres." };
      v.notas = t;
    }
  }
  if (!Object.keys(v).length) return { ok: false, erro: "Nada para salvar." };
  return { ok: true, valor: v };
}

/** Um contato com o cliente: o canal e o que foi conversado. */
export function lerContato(b: Record<string, unknown>): Lido<{ canal: CanalContato; texto: string }> {
  const canal = vazio(b.canal) ? "outro" : b.canal;
  if (!ehCanalContato(canal)) return { ok: false, erro: "Canal desconhecido." };
  const texto = typeof b.texto === "string" ? b.texto.trim() : "";
  if (!texto) return { ok: false, erro: "Escreva o que foi conversado." };
  if (texto.length > 2000) return { ok: false, erro: "O registro passa de 2.000 caracteres." };
  return { ok: true, valor: { canal, texto } };
}

/** Os números do topo do quadro. `concluidaDia` vem em AAAA-MM-DD (horário de Brasília). */
export function resumoDasImplantacoes(lista: { fase: string; kickoffEm: string | null; concluidaDia: string | null; saude: Saude }[], hoje: string) {
  const ativas = lista.filter((i) => i.fase !== "adocao");
  return {
    ativas: ativas.length,
    risco: ativas.filter((i) => i.saude.nivel === "risco").length,
    atencao: ativas.filter((i) => i.saude.nivel === "atencao").length,
    aguardando_kickoff: ativas.filter((i) => i.fase === "kickoff").length,
    kickoff_sem_data: ativas.filter((i) => i.fase === "kickoff" && !i.kickoffEm).length,
    concluidas_mes: lista.filter((i) => i.fase === "adocao" && i.concluidaDia?.slice(0, 7) === hoje.slice(0, 7)).length,
  };
}
