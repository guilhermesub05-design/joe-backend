// Feature flags por conta — deixa o admin ligar/desligar funcionalidades
// novas conta por conta enquanto testa, antes de liberar geral. Ver
// lib/db/src/schema/feature_flags.ts pro shape das tabelas e
// routes/feature_flags.ts pelos endpoints que usam isto.
import { eq, and, desc } from "drizzle-orm";
import { db, featureFlagsTable, featureFlagOverridesTable, featureFlagEmpresasTable, usersTable } from "@workspace/db";
import { logger } from "./logger";

// Catálogo inicial. Toda funcionalidade nova em teste entra aqui — nasce com
// ativoPadrao: false (ninguém vê até o admin liberar a conta na tela
// /admin-funcionalidades.html); quando já estiver validada em produção, o
// admin promove o padrão geral pra true direto na tela, sem precisar de
// deploy. seedFeatureFlags() (chamado 1x no boot) insere só as chaves que
// ainda não existem — nunca sobrescreve um ativo_padrao que o admin já
// tenha mudado manualmente.
export const FEATURE_FLAGS_SEED: { key: string; nome: string; descricao: string; autoLigarPraAdmins?: boolean }[] = [
  {
    key: "funil_ask_origem",
    nome: "Perguntar Origem",
    descricao: "Nó do Construtor Visual que pergunta ao lead de onde ele veio e grava o canal de origem.",
  },
  {
    key: "funil_painel_controle",
    nome: "Painel de Controle",
    descricao: "Analytics de conversão por nó e por canal de origem, dentro do Construtor Visual.",
  },
  {
    key: "funil_whatsapp_lateral",
    nome: "Painel de WhatsApp lateral",
    descricao: "Conversa do WhatsApp embutida na lateral do Construtor Visual.",
  },
  {
    key: "funil_auto_inicio_contato_novo",
    nome: "Auto-início pra contato novo",
    descricao: "Cria o lead e inicia o fluxo automaticamente quando um número sem lead cadastrado manda a primeira mensagem.",
  },
  {
    key: "funil_reinicia_apos_concluido",
    nome: "Reinicia o fluxo pra quem já terminou",
    descricao: "Quando um lead que já concluiu (ou deu erro) o fluxo e manda uma nova mensagem no WhatsApp, reinicia o fluxo do zero em vez de ficar em silêncio.",
  },
  {
    key: "funil_exige_aprovacao",
    nome: "Exige aprovação antes de iniciar",
    descricao: "Antes de iniciar (ou reiniciar) o fluxo automático pra um lead, cria um pedido em \"Aprovações pendentes\" e só entra depois que você aprovar manualmente.",
    // Diferente das outras: essa muda o comportamento pra TODO mundo que
    // manda mensagem (passa a segurar até você aprovar), então nem admin
    // nasce com ela ligada — só entra em vigor quando alguém liga na mão.
    autoLigarPraAdmins: false,
  },
  {
    key: "funil_horario_comercial",
    nome: "Respeitar horário comercial",
    descricao: "Represa o envio de mensagem automática do Funil de Vendas fora do horário comercial (08h–20h, horário de Brasília) até abrir o expediente, em vez de mandar de madrugada.",
  },
];

// Roda 1x no boot, depois de ensureSchema(). Insere as flags que ainda não
// existem no catálogo, e dá override "ligado" pras contas admin já
// existentes — assim quem já estava usando as funcionalidades continua
// vendo tudo depois do deploy; só contas não-admin nascem desligadas até
// serem liberadas manualmente.
export async function seedFeatureFlags(): Promise<void> {
  for (const f of FEATURE_FLAGS_SEED) {
    const [existente] = await db.select({ key: featureFlagsTable.key }).from(featureFlagsTable).where(eq(featureFlagsTable.key, f.key));
    if (!existente) {
      await db.insert(featureFlagsTable).values({ key: f.key, nome: f.nome, descricao: f.descricao, ativoPadrao: false });
    }
  }

  const admins = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.role, "admin"));
  for (const f of FEATURE_FLAGS_SEED) {
    if (f.autoLigarPraAdmins === false) continue;
    for (const admin of admins) {
      const [existente] = await db
        .select({ id: featureFlagOverridesTable.id })
        .from(featureFlagOverridesTable)
        .where(and(eq(featureFlagOverridesTable.flagKey, f.key), eq(featureFlagOverridesTable.ownerId, admin.id)));
      if (!existente) {
        await db.insert(featureFlagOverridesTable).values({ flagKey: f.key, ownerId: admin.id, habilitado: true });
      }
    }
  }

  logger.info("Feature flags verificadas/seedadas.");
}

// Resolve se `key` está ligada para a EMPRESA `ownerId` (o id que o funil e as telas usam), nesta ordem:
//   1. a escolha da própria empresa (feature_flag_empresas: o quadro do Funil de Vendas);
//   2. a escolha mais recente feita para uma pessoa dela (feature_flag_overrides: a tela de Funcionalidades e os
//      admins semeados — ela é por USUÁRIO; até a melhorias-81 era lida como se fosse por empresa, e só valia quando
//      os dois números coincidiam);
//   3. o padrão geral da flag; 4. desligada, se a flag nem existe no catálogo.
export async function isFeatureEnabled(ownerId: number, key: string): Promise<boolean> {
  const [daEmpresa] = await db
    .select({ habilitado: featureFlagEmpresasTable.habilitado })
    .from(featureFlagEmpresasTable)
    .where(and(eq(featureFlagEmpresasTable.flagKey, key), eq(featureFlagEmpresasTable.empresaId, ownerId)));
  if (daEmpresa) return daEmpresa.habilitado;

  const [daPessoa] = await db
    .select({ habilitado: featureFlagOverridesTable.habilitado })
    .from(featureFlagOverridesTable)
    .innerJoin(usersTable, eq(usersTable.id, featureFlagOverridesTable.ownerId))
    .where(and(eq(featureFlagOverridesTable.flagKey, key), eq(usersTable.companyId, ownerId)))
    .orderBy(desc(featureFlagOverridesTable.updatedAt), desc(featureFlagOverridesTable.id))
    .limit(1);
  if (daPessoa) return daPessoa.habilitado;

  const [flag] = await db.select({ ativoPadrao: featureFlagsTable.ativoPadrao }).from(featureFlagsTable).where(eq(featureFlagsTable.key, key));
  return flag?.ativoPadrao ?? false;
}

// Todas as flags efetivas para uma empresa, de uma vez, na mesma ordem do isFeatureEnabled — usado pelo endpoint
// que o frontend consulta para decidir o que mostrar (GET /feature-flags/effective em routes/feature_flags.ts).
export async function effectiveFlagsForOwner(ownerId: number): Promise<Record<string, boolean>> {
  const flags = await db.select({ key: featureFlagsTable.key, ativoPadrao: featureFlagsTable.ativoPadrao }).from(featureFlagsTable);
  const daEmpresa = await db
    .select({ flagKey: featureFlagEmpresasTable.flagKey, habilitado: featureFlagEmpresasTable.habilitado })
    .from(featureFlagEmpresasTable)
    .where(eq(featureFlagEmpresasTable.empresaId, ownerId));
  const dasPessoas = await db
    .select({ flagKey: featureFlagOverridesTable.flagKey, habilitado: featureFlagOverridesTable.habilitado })
    .from(featureFlagOverridesTable)
    .innerJoin(usersTable, eq(usersTable.id, featureFlagOverridesTable.ownerId))
    .where(eq(usersTable.companyId, ownerId))
    .orderBy(desc(featureFlagOverridesTable.updatedAt), desc(featureFlagOverridesTable.id));
  const empresa = new Map(daEmpresa.map((o) => [o.flagKey, o.habilitado]));
  const pessoa = new Map<string, boolean>();
  for (const o of dasPessoas) if (!pessoa.has(o.flagKey)) pessoa.set(o.flagKey, o.habilitado); // a mais recente
  const result: Record<string, boolean> = {};
  for (const f of flags) result[f.key] = empresa.get(f.key) ?? pessoa.get(f.key) ?? f.ativoPadrao;
  return result;
}

// A escolha da própria empresa (o quadro do Funil de Vendas). Vale acima da escolha por pessoa.
export async function gravarFlagDaEmpresa(empresaId: number, key: string, habilitado: boolean): Promise<void> {
  await db
    .insert(featureFlagEmpresasTable)
    .values({ flagKey: key, empresaId, habilitado })
    .onConflictDoUpdate({ target: [featureFlagEmpresasTable.flagKey, featureFlagEmpresasTable.empresaId], set: { habilitado, atualizadoEm: new Date() } });
}
