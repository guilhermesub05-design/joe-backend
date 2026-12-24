// ─────────────────────────────────────────────────────────────────────────────
// Fazer o teste virar cliente: o banco e o envio (as regras moram em
// teste-ativacao-regras.ts).
//
//   · ativacaoDosTestes: cada empresa em teste, com os "Primeiros passos" que
//     ela já deu, quantos dias está sem entrar e as dicas que recebeu — para o
//     Command Center mostrar quem travou e você (ou um vendedor) ligar.
//   · enviarLembretesDoTeste: as dicas do 1º, 3º, 7º e 12º dia para quem se
//     cadastrou pelo site, por e-mail (a conta da plataforma) e por WhatsApp (o
//     da Matriz, para o número que a pessoa deu no cadastro). Mesma trava do
//     resumo semanal: só quem GRAVA a linha (teste, dia, canal) manda — a
//     Hostinger sobe mais de uma instância e ninguém recebe duas vezes.
// ─────────────────────────────────────────────────────────────────────────────
import { randomBytes } from "node:crypto";
import { pool } from "@workspace/db";
import { logger } from "./logger";
import { contaDaPlataforma, enviarPelaPlataforma } from "./email-plataforma";
import { linkDoApp } from "./resumo-envio";
import { sendWppText, isWppConnected } from "./whatsapp";
import { remetenteDoAlerta } from "./alerta";
import { bater, falhou } from "./batimentos";
import { soNoDono } from "./processos";
import { STATUS_ATIVA } from "./licenca";
import { planoEfetivo, matrizDePlanos } from "./plano";
import { recursoComLicenca, sobMedidaDaEmpresa } from "./licenca-sob-medida";
import type { Plano } from "./plano-regras";
import {
  DIAS_DOS_LEMBRETES, TEXTO_DO_PASSO, ativacaoDoTeste, diaDoTeste, lembreteDoDia, numeroDoWhatsapp, situacaoDoLembrete,
  type DiaDoLembrete, type Sinais,
} from "./teste-ativacao-regras";

const MAX_TENTATIVAS = 3;
export type Canal = "email" | "whatsapp";
const CANAIS: readonly Canal[] = ["email", "whatsapp"];

type Teste = {
  id: number; owner_id: number; plano: string; criado_em: Date; expira_em: Date; encerrado_em: Date | null; origem: string;
  empresa: string; status: string; dicas_do_teste: boolean; dicas_token: string | null;
  contato_id: number | null; contato_nome: string | null; contato_email: string | null; contato_telefone: string | null;
};

/** Os testes que valem agora (e os que acabaram há até `diasDepois` dias, para o painel ver quem converteu). */
async function testes(o: { soCadastro: boolean; diasDepois: number }): Promise<Teste[]> {
  const { rows } = await pool.query(`
    SELECT t.id, t.owner_id, t.plano, t.criado_em, t.expira_em, t.encerrado_em, t.origem,
      c.nome AS empresa, c.status, c.dicas_do_teste, c.dicas_token,
      u.id AS contato_id, u.name AS contato_nome, u.email AS contato_email, u.phone AS contato_telefone
    FROM plano_testes t
    JOIN companies c ON c.id = t.owner_id
    LEFT JOIN LATERAL (
      SELECT u.id, u.name, u.email, u.phone FROM users u
      WHERE u.company_id = t.owner_id AND (u.id = c.fundador_id OR u.id = t.concedido_por OR u.role = 'diretor')
      ORDER BY (u.id = c.fundador_id) DESC, (u.id = t.concedido_por) DESC, u.id
      LIMIT 1
    ) u ON true
    WHERE ($1::boolean IS FALSE OR t.origem = 'cadastro')
      AND COALESCE(t.encerrado_em, t.expira_em) > now() - ($2::int * interval '1 day')
    ORDER BY t.expira_em ASC, t.id ASC`, [o.soCadastro, o.diasDepois]);
  return rows as Teste[];
}

/** Os sinais de uso de cada empresa: os mesmos dos "Primeiros passos" do painel, e o último acesso. */
async function sinaisDasEmpresas(ids: number[]): Promise<Map<number, Sinais>> {
  const saida = new Map<number, Sinais>();
  if (!ids.length) return saida;
  const { rows } = await pool.query(`
    SELECT c.id,
      (SELECT count(*)::int FROM sellers s WHERE s.owner_id = c.id) AS vendedores,
      (SELECT count(*)::int FROM users u WHERE u.company_id = c.id) AS pessoas,
      (SELECT count(*)::int FROM contacts x WHERE x.owner_id = c.id) AS clientes,
      (SELECT count(*)::int FROM leads l WHERE l.owner_id = c.id) AS negocios,
      (SELECT st.meta_definida FROM settings st WHERE st.owner_id = c.id ORDER BY st.id DESC LIMIT 1) AS meta,
      (SELECT st.wpp_token IS NOT NULL FROM settings st WHERE st.owner_id = c.id ORDER BY st.id DESC LIMIT 1) AS wpp_token,
      (SELECT max(se.created_at) FROM sessions se JOIN users u2 ON u2.id = se.user_id WHERE u2.company_id = c.id) AS ultimo
    FROM companies c WHERE c.id = ANY($1::int[])`, [ids]);
  const matriz = await matrizDePlanos();
  for (const r of rows as { id: number; vendedores: number; pessoas: number; clientes: number; negocios: number; meta: boolean | null; wpp_token: boolean | null; ultimo: Date | null }[]) {
    // Só conta o passo do WhatsApp se o plano em vigor (o do teste) tem WhatsApp.
    const [vigor, sob] = await Promise.all([planoEfetivo(r.id), sobMedidaDaEmpresa(r.id)]);
    const temWhatsapp = recursoComLicenca("whatsapp", vigor.plano as Plano, matriz, sob);
    saida.set(r.id, {
      vendedores: r.vendedores, pessoas: r.pessoas, clientes: r.clientes, negocios: r.negocios,
      metaDefinida: r.meta === true,
      whatsapp: temWhatsapp ? isWppConnected(r.id) || r.wpp_token === true : null,
      ultimoAcesso: r.ultimo ? new Date(r.ultimo) : null,
    });
  }
  return saida;
}

/** O endereço do "não quero mais receber" (um por empresa, criado na primeira dica). */
async function linkParaSair(oid: number, token: string | null): Promise<string> {
  let t = token;
  if (!t) {
    const novo = randomBytes(18).toString("base64url");
    await pool.query(`UPDATE companies SET dicas_token = $2 WHERE id = $1 AND dicas_token IS NULL`, [oid, novo]);
    const { rows } = await pool.query(`SELECT dicas_token FROM companies WHERE id = $1`, [oid]);
    t = (rows[0] as { dicas_token: string | null } | undefined)?.dicas_token ?? novo;
  }
  return `${new URL(linkDoApp()).origin}/api/publico/dicas/sair?t=${encodeURIComponent(t!)}`;
}

function linksDoApp(): { app: string; planos: string } {
  const origem = new URL(linkDoApp()).origin;
  return { app: `${origem}/app`, planos: `${origem}/app/planos` };
}

// ── A trava: só quem grava a linha manda ─────────────────────────────────────
async function reservar(testeId: number, oid: number, dia: number, canal: Canal): Promise<number | null> {
  const { rows } = await pool.query(
    `INSERT INTO teste_lembretes (teste_id, owner_id, dia, canal) VALUES ($1, $2, $3, $4) ON CONFLICT (teste_id, dia, canal) DO NOTHING RETURNING id`,
    [testeId, oid, dia, canal]);
  if (rows[0]) return (rows[0] as { id: number }).id;
  // Já existe: só volta a tentar o que falhou, ficou "enviando" (a instância caiu
  // no meio) ou estava sem canal (a Matriz pode ter conectado o WhatsApp depois),
  // uma hora depois, até três vezes.
  const { rows: r2 } = await pool.query(`
    UPDATE teste_lembretes SET status = 'enviando', tentativas = tentativas + 1, tentativa_em = now()
    WHERE teste_id = $1 AND dia = $2 AND canal = $3 AND status IN ('erro', 'enviando', 'sem_canal')
      AND tentativas < $4 AND tentativa_em < now() - interval '1 hour'
    RETURNING id`, [testeId, dia, canal, MAX_TENTATIVAS]);
  return r2[0] ? (r2[0] as { id: number }).id : null;
}

async function marcar(id: number, status: "enviado" | "erro" | "sem_canal" | "pulado", erro: string | null = null): Promise<void> {
  await pool.query(
    `UPDATE teste_lembretes SET status = $2, erro = $3, enviado_em = CASE WHEN $2 = 'enviado' THEN now() ELSE enviado_em END WHERE id = $1`,
    [id, status, erro ? erro.slice(0, 300) : null]);
}

export type Placar = { enviados: number; sem_canal: number; erros: number; motivo?: string };

/** Manda as dicas devidas agora. Nunca lança por causa de um envio: cada um é anotado. */
export async function enviarLembretesDoTeste(agora = new Date()): Promise<Placar> {
  const placar: Placar = { enviados: 0, sem_canal: 0, erros: 0 };
  const lista = (await testes({ soCadastro: true, diasDepois: 0 }))
    .filter((t) => !t.encerrado_em && t.expira_em > agora && t.status === STATUS_ATIVA && t.dicas_do_teste);
  if (!lista.length) return { ...placar, motivo: "nenhum teste do cadastro em andamento" };
  const sinais = await sinaisDasEmpresas([...new Set(lista.map((t) => t.owner_id))]);
  const temEmail = !!(await contaDaPlataforma().catch(() => null));
  for (const t of lista) {
    for (const dia of DIAS_DOS_LEMBRETES) {
      if (situacaoDoLembrete(dia, new Date(t.criado_em), agora) !== "agora") continue;
      for (const canal of CANAIS) {
        let reserva: number | null = null;
        try {
          reserva = await reservar(t.id, t.owner_id, dia, canal);
          if (reserva === null) continue;
          const s = sinais.get(t.owner_id);
          if (!s) { await marcar(reserva, "pulado", "empresa sem dados"); continue; }
          const l = lembreteDoDia(dia as DiaDoLembrete, {
            nome: t.contato_nome ?? "", empresa: t.empresa, fim: new Date(t.expira_em), agora, sinais: s,
            ativacao: ativacaoDoTeste(s, new Date(t.criado_em), agora),
            linkApp: linksDoApp().app, linkPlanos: linksDoApp().planos, linkSair: await linkParaSair(t.owner_id, t.dicas_token),
          });
          if (canal === "email") {
            if (!temEmail) { await marcar(reserva, "sem_canal", "o e-mail da plataforma não está configurado"); placar.sem_canal++; continue; }
            if (!t.contato_email) { await marcar(reserva, "sem_canal", "a empresa não tem e-mail de contato"); placar.sem_canal++; continue; }
            await enviarPelaPlataforma({ to: [t.contato_email], subject: l.assunto, text: l.texto, html: l.html });
          } else {
            const numero = numeroDoWhatsapp(t.contato_telefone);
            if (!numero) { await marcar(reserva, "sem_canal", "sem WhatsApp no cadastro"); placar.sem_canal++; continue; }
            const remetente = await remetenteDoAlerta().catch(() => null);
            if (remetente === null) { await marcar(reserva, "sem_canal", "a Matriz não tem WhatsApp conectado"); placar.sem_canal++; continue; }
            await sendWppText(remetente, numero, l.whatsapp);
          }
          await marcar(reserva, "enviado");
          placar.enviados++;
        } catch (err) {
          placar.erros++;
          const msg = err instanceof Error ? err.message : String(err);
          logger.warn({ teste: t.id, empresa: t.owner_id, dia, canal, msg }, "[teste grátis] não consegui mandar a dica");
          if (reserva !== null) await marcar(reserva, "erro", msg).catch(() => undefined);
        }
      }
    }
  }
  if (placar.enviados || placar.erros) logger.info(placar, "[teste grátis] dicas do teste");
  return placar;
}

// ── O painel do Command Center ───────────────────────────────────────────────
export async function ativacaoDosTestes(agora = new Date()) {
  const lista = await testes({ soCadastro: false, diasDepois: 7 });
  const sinais = await sinaisDasEmpresas([...new Set(lista.map((t) => t.owner_id))]);
  const ids = lista.map((t) => t.id);
  const { rows: lembretes } = ids.length
    ? await pool.query(`SELECT teste_id, dia, canal, status, enviado_em, erro FROM teste_lembretes WHERE teste_id = ANY($1::int[]) ORDER BY dia, canal`, [ids])
    : { rows: [] };
  const { rows: contratados } = lista.length
    ? await pool.query(`SELECT owner_id, plan FROM settings WHERE owner_id = ANY($1::int[])`, [[...new Set(lista.map((t) => t.owner_id))]])
    : { rows: [] };
  const plano = new Map((contratados as { owner_id: number; plan: string | null }[]).map((c) => [c.owner_id, c.plan ?? "free"]));
  return lista.map((t) => {
    const s = sinais.get(t.owner_id)!;
    const inicio = new Date(t.criado_em), fim = new Date(t.encerrado_em ?? t.expira_em);
    const ativo = !t.encerrado_em && new Date(t.expira_em) > agora;
    const atv = ativacaoDoTeste(s, inicio, agora);
    const total = Math.max(1, Math.round((new Date(t.expira_em).getTime() - inicio.getTime()) / 86_400_000));
    return {
      id: t.id, empresa_id: t.owner_id, empresa: t.empresa, plano: t.plano, origem: t.origem, ativo,
      inicio: inicio.toISOString(), fim: fim.toISOString(), dia: Math.min(diaDoTeste(inicio, agora), total), dias: total,
      contratado: plano.get(t.owner_id) ?? "free",
      contato: t.contato_id ? { nome: t.contato_nome, email: t.contato_email, whatsapp: numeroDoWhatsapp(t.contato_telefone) } : null,
      ativacao: {
        nivel: atv.nivel, feitos: atv.feitos, total: atv.total,
        dias_sem_entrar: atv.diasSemEntrar, ultimo_acesso: s.ultimoAcesso ? s.ultimoAcesso.toISOString() : null,
        passos: atv.passos.map((p) => ({ chave: p.chave, feito: p.feito, texto: TEXTO_DO_PASSO[p.chave] })),
        numeros: { negocios: s.negocios, clientes: s.clientes, pessoas: s.pessoas, vendedores: s.vendedores },
      },
      dicas: t.dicas_do_teste,
      lembretes: (lembretes as { teste_id: number; dia: number; canal: string; status: string; enviado_em: Date | null; erro: string | null }[])
        .filter((l) => l.teste_id === t.id).map((l) => ({ dia: l.dia, canal: l.canal, status: l.status, enviado_em: l.enviado_em, erro: l.erro })),
    };
  });
}

/** O "não quero mais receber estas dicas": desliga pelo token do link. */
export async function desligarDicas(token: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const { rows } = await pool.query(`UPDATE companies SET dicas_do_teste = false WHERE dicas_token = $1 RETURNING nome`, [token]);
  return rows[0] ? (rows[0] as { nome: string }).nome : null;
}

// ── A varredura ──────────────────────────────────────────────────────────────
let varrendo = false;
export function startLembretesDoTesteScheduler(): ReturnType<typeof setInterval> {
  const rodar = (): void => {
    if (varrendo || !soNoDono("teste_lembretes")) return;
    varrendo = true;
    enviarLembretesDoTeste()
      .then(() => bater("teste_lembretes"))
      .catch((err) => { falhou("teste_lembretes", err); logger.warn({ msg: err instanceof Error ? err.message : String(err) }, "[teste grátis] a varredura falhou"); })
      .finally(() => { varrendo = false; });
  };
  setTimeout(rodar, 90_000).unref?.();
  return setInterval(rodar, 10 * 60_000);
}
