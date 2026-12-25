// ─────────────────────────────────────────────────────────────────────────────
// Fazer o teste virar cliente — as regras, sem banco nem rede.
//
//   · a ativação: os mesmos "Primeiros passos" do painel do diretor
//     (painel.ts), contados para o Command Center ver quem travou;
//   · os lembretes: as dicas do 1º, 3º, 7º e 12º dia para quem se cadastrou
//     pelo site — quando cada um fica devido, e o que diz (por e-mail e por
//     WhatsApp), conforme o que a empresa já fez.
// ─────────────────────────────────────────────────────────────────────────────
import { passosIniciais, type ChaveDoPasso, type Passo } from "./painel.ts";

export const DIAS_DOS_LEMBRETES = [1, 3, 7, 12] as const;
export type DiaDoLembrete = (typeof DIAS_DOS_LEMBRETES)[number];

const HORA = 3_600_000;
const DIA = 24 * HORA;
/**
 * O lembrete do dia N fica devido N−1 dias depois do começo do teste (o do 1º
 * dia, logo depois do cadastro) e vale por 36 horas. Passou disso (o servidor
 * ficou fora, por exemplo), não vai mais: um "bem-vindo" no 5º dia atrapalha.
 */
export const JANELA_DO_LEMBRETE_MS = 36 * HORA;

export function situacaoDoLembrete(dia: number, inicio: Date, agora: Date): "cedo" | "agora" | "passou" {
  const devido = inicio.getTime() + (dia - 1) * DIA;
  const t = agora.getTime();
  if (t < devido) return "cedo";
  return t - devido <= JANELA_DO_LEMBRETE_MS ? "agora" : "passou";
}

/** Em que dia do teste a empresa está (1 = o dia do cadastro). */
export function diaDoTeste(inicio: Date, agora: Date): number {
  return Math.max(1, Math.floor((agora.getTime() - inicio.getTime()) / DIA) + 1);
}

/** O número do WhatsApp para mandar (só dígitos, com o 55 do Brasil); null se não parece um celular. */
export function numeroDoWhatsapp(bruto: unknown): string | null {
  if (typeof bruto !== "string") return null;
  let d = bruto.replace(/\D/g, "");
  // Número de fora (+1, +351…): as dicas só vão para WhatsApp do Brasil.
  if (bruto.trim().startsWith("+") && !d.startsWith("55")) return null;
  if (d.startsWith("0")) d = d.replace(/^0+/, "");
  if (d.length === 10 || d.length === 11) d = "55" + d;
  return /^55\d{10,11}$/.test(d) ? d : null;
}

// ── A ativação ───────────────────────────────────────────────────────────────
export type Sinais = {
  vendedores: number; pessoas: number; clientes: number; negocios: number;
  metaDefinida: boolean;
  /** null: o plano em vigor não tem WhatsApp — o passo nem conta. */
  whatsapp: boolean | null;
  ultimoAcesso: Date | null;
};

/** O que cada passo pede, do jeito que a pessoa entende — na ordem do que mais rende primeiro. */
export const TEXTO_DO_PASSO: Record<ChaveDoPasso, string> = {
  base: "Importe seus clientes (planilha ou HubSpot) ou crie o primeiro negócio no Kanban",
  whatsapp: "Conecte o WhatsApp da empresa pelo QR Code (leva um minuto)",
  equipe: "Cadastre seus vendedores na Equipe",
  convite: "Convide o seu time para entrar no JOE",
  meta: "Defina a meta de vendas do mês",
};
const ORDEM: readonly ChaveDoPasso[] = ["base", "whatsapp", "equipe", "convite", "meta"];

export type Ativacao = {
  passos: Passo[]; feitos: number; total: number;
  /** parado: não voltou ou não fez nada; comecando: fez algo; ativo: fez quase tudo. */
  nivel: "parado" | "comecando" | "ativo";
  diasSemEntrar: number | null;
};

export function ativacaoDoTeste(s: Sinais, inicio: Date, agora: Date): Ativacao {
  const passos = passosIniciais(s).sort((a, b) => ORDEM.indexOf(a.chave) - ORDEM.indexOf(b.chave));
  const feitos = passos.filter((p) => p.feito).length;
  const diasSemEntrar = s.ultimoAcesso ? Math.floor((agora.getTime() - s.ultimoAcesso.getTime()) / DIA) : null;
  const dia = diaDoTeste(inicio, agora);
  const parado = (diasSemEntrar !== null && diasSemEntrar >= 3) || (feitos === 0 && dia >= 3);
  const nivel = parado ? "parado" : feitos >= passos.length - 1 ? "ativo" : "comecando";
  return { passos, feitos, total: passos.length, nivel, diasSemEntrar };
}

// ── Os lembretes ─────────────────────────────────────────────────────────────
export type Lembrete = { assunto: string; texto: string; html: string; whatsapp: string };

const escHtml = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const dataBr = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
const primeiroNome = (n: string) => (n.trim().split(/\s+/)[0] || "tudo bem");
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

export function lembreteDoDia(dia: DiaDoLembrete, c: {
  nome: string; empresa: string; fim: Date; agora: Date; sinais: Sinais; ativacao: Ativacao;
  linkApp: string; linkPlanos: string; linkSair: string | null;
}): Lembrete {
  const nome = primeiroNome(c.nome);
  const faltam = c.ativacao.passos.filter((p) => !p.feito).map((p) => TEXTO_DO_PASSO[p.chave]);
  const restam = Math.max(0, Math.ceil((c.fim.getTime() - c.agora.getTime()) / DIA));
  let assunto: string, linhas: string[], whatsapp: string;
  switch (dia) {
    case 1: {
      const tres = (faltam.length ? faltam : Object.values(TEXTO_DO_PASSO)).slice(0, 3);
      assunto = `Bem-vindo ao JOE, ${nome}: 3 passos para ver resultado hoje`;
      linhas = [`Olá, ${nome}!`, `O teste do Pro da ${c.empresa} começou e vai até ${dataBr(c.fim)}. Para ver resultado ainda hoje:`, ...tres.map((t, i) => `${i + 1}. ${t}.`), `Abrir o JOE: ${c.linkApp}`];
      whatsapp = `Olá, ${nome}! O teste do Pro no JOE começou e vai até ${dataBr(c.fim)}. Para ver resultado hoje: ${tres[0]}. Abrir: ${c.linkApp}`;
      break;
    }
    case 3: {
      if (faltam.length) {
        assunto = `${nome}, ${faltam.length === 1 ? "falta 1 passo" : `faltam ${faltam.length} passos`} para o JOE trabalhar por você`;
        linhas = [`Olá, ${nome}!`, "O que ainda falta para o JOE trabalhar pela sua equipe:", ...faltam.map((t) => `• ${t}.`), `Abrir o JOE: ${c.linkApp}`];
        whatsapp = `Olá, ${nome}! Para o JOE trabalhar por você, o próximo passo é: ${faltam[0]}. Abrir: ${c.linkApp}`;
      } else {
        assunto = `${nome}, o seu JOE está pronto: agora é usar o Copilot`;
        linhas = [`Olá, ${nome}!`, "Você já configurou tudo. A dica de hoje: grave a sua próxima reunião no JOE Copilot e veja o resumo com os próximos passos e as objeções do cliente.", `Abrir o JOE: ${c.linkApp}`];
        whatsapp = `Olá, ${nome}! Seu JOE está pronto. Dica: grave a próxima reunião no Copilot e veja o resumo com os próximos passos. ${c.linkApp}`;
      }
      break;
    }
    case 7: {
      const s = c.sinais;
      assunto = `Metade do teste: o que a ${c.empresa} já tem no JOE`;
      linhas = [`Olá, ${nome}!`, `Uma semana de teste. Hoje o JOE tem ${plural(s.negocios, "negócio", "negócios")} no funil, ${plural(s.clientes, "cliente", "clientes")} e ${plural(s.pessoas, "pessoa", "pessoas")} no time.`,
        `Restam ${plural(restam, "dia", "dias")} do Pro. Os planos estão aqui: ${c.linkPlanos}`];
      whatsapp = `Olá, ${nome}! Metade do teste: o JOE já tem ${plural(s.negocios, "negócio", "negócios")} e ${plural(s.clientes, "cliente", "clientes")} da ${c.empresa}. Restam ${plural(restam, "dia", "dias")} do Pro. Planos: ${c.linkPlanos}`;
      break;
    }
    case 12: {
      assunto = `Faltam ${plural(restam, "dia", "dias")} do seu teste do Pro`;
      linhas = [`Olá, ${nome}!`, `O teste do Pro da ${c.empresa} termina em ${dataBr(c.fim)}. Para continuar com tudo, assine em Planos: ${c.linkPlanos}`,
        "Se não assinar, a conta volta ao Gratuito nesse dia — os seus dados continuam lá."];
      whatsapp = `Olá, ${nome}! O teste do Pro termina em ${dataBr(c.fim)}. Para continuar com tudo, assine em Planos: ${c.linkPlanos} (se não assinar, a conta volta ao Gratuito e os dados continuam lá).`;
      break;
    }
  }
  const sair = c.linkSair ? `Não quer mais receber estas dicas do teste? ${c.linkSair}` : null;
  const texto = [...linhas, "", "Qualquer dúvida, é só responder.", "— Equipe JOE", ...(sair ? ["", sair] : [])].join("\n");
  const html = `<div style="font:15px/1.55 -apple-system,Segoe UI,Arial,sans-serif;color:#0f172a;max-width:560px">${linhas.map((l) => `<p style="margin:0 0 10px">${escHtml(l).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#0891b2">$1</a>')}</p>`).join("")}`
    + `<p style="margin:16px 0 0">Qualquer dúvida, é só responder.<br>— Equipe JOE</p>`
    + (c.linkSair ? `<p style="margin:22px 0 0;font-size:12px;color:#64748b"><a href="${escHtml(c.linkSair)}" style="color:#64748b">Não quero mais receber estas dicas do teste</a></p>` : "")
    + `</div>`;
  return { assunto, texto, html, whatsapp: sair ? `${whatsapp}\n\n${c.linkSair ? `Para não receber mais: ${c.linkSair}` : ""}`.trim() : whatsapp };
}
