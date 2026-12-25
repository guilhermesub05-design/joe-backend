// ─────────────────────────────────────────────────────────────────────────────
// A memória do JOE (prompt mestre + treinos): as REGRAS de leitura e escrita
//
// POR QUE ISTO SAIU DO NAVEGADOR
//
// A tela "Treinar JOE" lia e gravava a tabela `joe_memoria` DIRETO no Supabase,
// com a chave pública que ia escrita no index.html. Chave pública é pública: a
// mesma chave, copiada da página por qualquer visitante, abre a API REST do
// banco inteiro para toda tabela sem RLS. E a memória é UMA só para todos os
// clientes — é a personalidade do JOE em todas as empresas. Qualquer pessoa na
// internet podia reescrever o que o agente de todos os seus clientes pensa e
// diz, e qualquer gestor de qualquer cliente fazia isso pela própria tela.
//
// Agora o navegador fala com o NOSSO servidor, que confere a sessão; ler é de
// quem está logado (o chat do JOE precisa do prompt), gravar é só do dono da
// plataforma, no portal dele.
//
// Sem import nenhum, como os outros arquivos de regra: o que chega do corpo da
// requisição é texto de fora, e é aqui que ele vira (ou não) algo gravável.
// ─────────────────────────────────────────────────────────────────────────────

export const ID_PROMPT_MESTRE = "prompt_mestre";
export const CATEGORIA_TREINO = "treinamento";

/** Um treino ou um prompt maior que isto é colagem acidental, não ensino. */
export const LIMITE_CONTEUDO = 20_000;
export const LIMITE_CATEGORIA = 60;
/** O lote da tela manda um bloco por vez; cem por envio já é folga. */
export const MAX_ITENS_POR_ENVIO = 100;

export type ItemDeTreino = { categoria: string; conteudo: string };
export type Lido<T> = { ok: true; valor: T } | { ok: false; erro: string };

function texto(v: unknown): string | null {
  return typeof v === "string" ? v.trim() : null;
}

function item(v: unknown): Lido<ItemDeTreino> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, erro: "Cada treino precisa de categoria e conteúdo." };
  const o = v as Record<string, unknown>;
  const categoria = texto(o.categoria);
  const conteudo = texto(o.conteudo);
  if (!categoria || !conteudo) return { ok: false, erro: "Cada treino precisa de categoria e conteúdo." };
  if (categoria.length > LIMITE_CATEGORIA) return { ok: false, erro: `A categoria passa de ${LIMITE_CATEGORIA} caracteres.` };
  if (conteudo.length > LIMITE_CONTEUDO) return { ok: false, erro: `Um treino passa de ${LIMITE_CONTEUDO} caracteres.` };
  return { ok: true, valor: { categoria, conteudo } };
}

/**
 * O corpo de POST /joe/memoria/treinos. Aceita um treino (`{categoria,
 * conteudo}`) ou um lote (`{itens: [...]}`). Um item ruim recusa o lote
 * inteiro: gravar metade e dizer "ok" deixaria a pessoa sem saber o que ficou.
 */
export function lerTreinos(corpo: unknown): Lido<ItemDeTreino[]> {
  const c = (corpo && typeof corpo === "object" ? corpo : {}) as Record<string, unknown>;
  const lista = Array.isArray(c.itens) ? c.itens : [c];
  if (lista.length === 0) return { ok: false, erro: "Nenhum treino no pedido." };
  if (lista.length > MAX_ITENS_POR_ENVIO) return { ok: false, erro: `Mande no máximo ${MAX_ITENS_POR_ENVIO} treinos por vez.` };
  const itens: ItemDeTreino[] = [];
  for (const v of lista) {
    const r = item(v);
    if (!r.ok) return r;
    itens.push(r.valor);
  }
  return { ok: true, valor: itens };
}

/** O corpo de PUT /joe/memoria/prompt-mestre. */
export function lerPromptMestre(corpo: unknown): Lido<string> {
  const c = (corpo && typeof corpo === "object" ? corpo : {}) as Record<string, unknown>;
  const conteudo = texto(c.conteudo);
  if (!conteudo) return { ok: false, erro: "O prompt não pode estar vazio." };
  if (conteudo.length > LIMITE_CONTEUDO) return { ok: false, erro: `O prompt passa de ${LIMITE_CONTEUDO} caracteres.` };
  return { ok: true, valor: conteudo };
}

/**
 * O texto gravado: "[CATEGORIA] conteúdo" — o mesmo formato que a tela gravava
 * direto no Supabase, para os treinos antigos e os novos lerem igual.
 */
export function textoDoTreino(i: ItemDeTreino): string {
  return `[${i.categoria.toUpperCase()}] ${i.conteudo}`;
}

/** Mesmo formato de id que a tela usava ("treino_<ms>_<n>"). */
export function idDoTreino(agoraMs: number, k: number): string {
  return `treino_${agoraMs}_${k}`;
}

/** Quantos treinos a leitura devolve: 50 por padrão, entre 1 e 200. */
export function limiteDeLeitura(v: unknown): number {
  const bruto = Array.isArray(v) ? v[0] : v;
  if (bruto === undefined || bruto === null || String(bruto).trim() === "") return 50;
  const n = Number(bruto);
  if (!Number.isFinite(n)) return 50;
  return Math.min(200, Math.max(1, Math.trunc(n)));
}
