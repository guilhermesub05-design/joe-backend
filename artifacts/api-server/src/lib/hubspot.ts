// ─────────────────────────────────────────────────────────────────────────────
// O cliente da API do HubSpot (CRM v3), para a migração
//
// O token é o de um Aplicativo Privado do HubSpot do cliente (Configurações →
// Integrações → Aplicativos privados), com os escopos de leitura de contatos,
// empresas, negócios e proprietários. Ele fica nas configurações da empresa
// (settings.hubspot_token), nunca volta para o navegador, e só sai daqui para
// api.hubapi.com.
//
// O HubSpot limita cada aplicativo a 100 pedidos a cada 10 segundos (190 nos
// planos pagos). Aqui o ritmo fica abaixo disso por conta própria, e um 429
// ("vá mais devagar") espera e tenta de novo — a migração de 50 mil registros
// leva alguns minutos, mas não cai.
// ─────────────────────────────────────────────────────────────────────────────

export type ObjetoDoHubspot = "contacts" | "companies" | "deals";

export class ErroDoHubspot extends Error {
  constructor(readonly status: number, readonly tipo: "token" | "escopo" | "limite" | "rede" | "outro", mensagem: string) {
    super(mensagem);
  }
}

export const ESCOPO_DE: Readonly<Record<ObjetoDoHubspot | "owners", string>> = {
  contacts: "crm.objects.contacts.read",
  companies: "crm.objects.companies.read",
  deals: "crm.objects.deals.read",
  owners: "crm.objects.owners.read",
};

const NOME_DE: Readonly<Record<ObjetoDoHubspot | "owners", string>> = {
  contacts: "contatos", companies: "empresas", deals: "negócios", owners: "proprietários",
};

const baseDaApi = (): string => (process.env.HUBSPOT_API_URL || "https://api.hubapi.com").replace(/\/+$/, "");
const dorme = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export type Propriedade = { name: string; label: string; type?: string; fieldType?: string; hidden?: boolean; calculated?: boolean; groupName?: string };
export type Registro = { id: string; properties?: Record<string, unknown>; associations?: Record<string, { results?: { id: string; type?: string }[] }> };
export type Pagina = { registros: Registro[]; depois: string | null };

export function clienteDoHubspot(token: string, o: { esperar?: (ms: number) => Promise<void>; intervaloMinimoMs?: number } = {}) {
  const esperar = o.esperar ?? dorme;
  // Uns 8 pedidos por segundo, no máximo: abaixo do limite de 10 s de qualquer plano.
  const intervalo = o.intervaloMinimoMs ?? 125;
  let ultimo = 0;

  async function pedir<T>(metodo: "GET" | "POST", caminho: string, corpo?: unknown, objeto?: ObjetoDoHubspot | "owners"): Promise<T> {
    for (let tentativa = 0; ; tentativa++) {
      const falta = ultimo + intervalo - Date.now();
      if (falta > 0) await esperar(falta);
      ultimo = Date.now();
      let r: Response;
      try {
        r = await fetch(baseDaApi() + caminho, {
          method: metodo,
          headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(corpo === undefined ? {} : { "content-type": "application/json" }) },
          body: corpo === undefined ? undefined : JSON.stringify(corpo),
          signal: AbortSignal.timeout(25_000),
        });
      } catch {
        if (tentativa < 3) { await esperar(1500 * (tentativa + 1)); continue; }
        throw new ErroDoHubspot(0, "rede", "O HubSpot não respondeu. Confira a conexão e tente de novo em instantes.");
      }
      if (r.status === 429) {
        if (tentativa >= 8) throw new ErroDoHubspot(429, "limite", "O HubSpot pediu para ir mais devagar várias vezes seguidas (limite de uso da conta). A importação continua sozinha mais tarde: tente de novo em alguns minutos.");
        const espera = Number(r.headers.get("retry-after"));
        await esperar(Number.isFinite(espera) && espera > 0 ? Math.min(espera * 1000, 30_000) : Math.min(2000 * (tentativa + 1), 15_000));
        continue;
      }
      if (r.status >= 500 && tentativa < 3) { await esperar(2000 * (tentativa + 1)); continue; }
      if (r.status === 401) {
        throw new ErroDoHubspot(401, "token", "O HubSpot recusou o token. Confira se ele foi copiado inteiro e se o aplicativo privado ainda existe na conta.");
      }
      if (r.status === 403) {
        const escopo = objeto ? ESCOPO_DE[objeto] : "de leitura";
        throw new ErroDoHubspot(403, "escopo", `O token não tem permissão para ler ${objeto ? NOME_DE[objeto] : "esses dados"}. No HubSpot, abra o aplicativo privado → Escopos e marque ${escopo}.`);
      }
      if (!r.ok) {
        const j = (await r.json().catch(() => ({}))) as { message?: string };
        throw new ErroDoHubspot(r.status, "outro", j.message ? `HubSpot: ${String(j.message).slice(0, 200)}` : `O HubSpot respondeu ${r.status}.`);
      }
      return (await r.json()) as T;
    }
  }

  return {
    /** Quantos registros existem (para a barra de progresso). */
    async total(objeto: ObjetoDoHubspot): Promise<number> {
      const j = await pedir<{ total?: number }>("POST", `/crm/v3/objects/${objeto}/search`, { limit: 1, properties: ["hs_object_id"], filterGroups: [] }, objeto);
      return Number(j.total ?? 0) || 0;
    },

    /** Uma página (até 100) de registros, com as propriedades e os ids associados. */
    async pagina(objeto: ObjetoDoHubspot, propriedades: readonly string[], depois: string | null, associacoes: readonly string[] = [], limite = 100): Promise<Pagina> {
      const q = new URLSearchParams({ limit: String(limite), archived: "false" });
      if (propriedades.length) q.set("properties", propriedades.join(","));
      if (associacoes.length) q.set("associations", associacoes.join(","));
      if (depois) q.set("after", depois);
      const j = await pedir<{ results?: Registro[]; paging?: { next?: { after?: string } } }>("GET", `/crm/v3/objects/${objeto}?${q}`, undefined, objeto);
      return { registros: j.results ?? [], depois: j.paging?.next?.after ?? null };
    },

    /** Vários registros pelo id (de 100 em 100). */
    async lerVarios(objeto: ObjetoDoHubspot, ids: readonly string[], propriedades: readonly string[]): Promise<Map<string, Record<string, unknown>>> {
      const saida = new Map<string, Record<string, unknown>>();
      const unicos = [...new Set(ids.filter(Boolean))];
      for (let i = 0; i < unicos.length; i += 100) {
        const parte = unicos.slice(i, i + 100);
        const j = await pedir<{ results?: Registro[] }>("POST", `/crm/v3/objects/${objeto}/batch/read`, { properties: propriedades, inputs: parte.map((id) => ({ id })) }, objeto);
        for (const r of j.results ?? []) saida.set(String(r.id), { ...(r.properties ?? {}), id: String(r.id) });
      }
      return saida;
    },

    async propriedades(objeto: ObjetoDoHubspot): Promise<Propriedade[]> {
      const j = await pedir<{ results?: Propriedade[] }>("GET", `/crm/v3/properties/${objeto}`, undefined, objeto);
      return j.results ?? [];
    },

    async pipelines(): Promise<{ id: string; label: string; displayOrder?: number; stages?: { id: string; label: string; displayOrder?: number; archived?: boolean; metadata?: Record<string, unknown> }[] }[]> {
      const j = await pedir<{ results?: [] }>("GET", "/crm/v3/pipelines/deals", undefined, "deals");
      return j.results ?? [];
    },

    /** Os proprietários (vendedores) da conta. Sem o escopo, null — a migração segue sem eles. */
    async donos(): Promise<{ id: string; email?: string | null; firstName?: string | null; lastName?: string | null }[] | null> {
      const todos: { id: string; email?: string | null; firstName?: string | null; lastName?: string | null }[] = [];
      let depois: string | null = null;
      try {
        for (let i = 0; i < 50; i++) {
          const q = new URLSearchParams({ limit: "100" });
          if (depois) q.set("after", depois);
          const j: { results?: { id: string; email?: string; firstName?: string; lastName?: string }[]; paging?: { next?: { after?: string } } } =
            await pedir("GET", `/crm/v3/owners?${q}`, undefined, "owners");
          for (const d of j.results ?? []) todos.push({ id: String(d.id), email: d.email ?? null, firstName: d.firstName ?? null, lastName: d.lastName ?? null });
          depois = j.paging?.next?.after ?? null;
          if (!depois) break;
        }
      } catch (err) {
        if (err instanceof ErroDoHubspot && err.tipo === "escopo") return null;
        throw err;
      }
      return todos;
    },

    /** O token serve? Para cada objeto, se ele lê ou não (sem derrubar por um escopo faltando). */
    async conferir(): Promise<{ contatos: boolean; empresas: boolean; negocios: boolean; donos: boolean }> {
      const pode = async (objeto: ObjetoDoHubspot | "owners"): Promise<boolean> => {
        try {
          await pedir("GET", objeto === "owners" ? "/crm/v3/owners?limit=1" : `/crm/v3/objects/${objeto}?limit=1`, undefined, objeto);
          return true;
        } catch (err) {
          if (err instanceof ErroDoHubspot && err.tipo === "escopo") return false;
          throw err;
        }
      };
      // Um de cada vez: se o token for recusado (401), o primeiro já diz.
      const contatos = await pode("contacts");
      const empresas = await pode("companies");
      const negocios = await pode("deals");
      const donos = await pode("owners");
      return { contatos, empresas, negocios, donos };
    },
  };
}

export type ClienteDoHubspot = ReturnType<typeof clienteDoHubspot>;

// ── As propriedades que a migração lê, e as que aparecem no mapeamento ───────
// As padrão de cada objeto; mais as propriedades personalizadas cujo nome
// lembra um campo do JOE (CNPJ, segmento, origem...), que o cliente criou e
// quer trazer.
export const PROPRIEDADES_PADRAO: Readonly<Record<"contatos" | "negocios", readonly string[]>> = {
  contatos: ["firstname", "lastname", "email", "phone", "mobilephone", "company", "jobtitle", "industry", "address", "city", "state", "createdate", "hubspot_owner_id", "lifecyclestage", "hs_lead_status", "website"],
  negocios: ["dealname", "amount", "dealstage", "pipeline", "createdate", "closedate", "hubspot_owner_id", "closed_lost_reason", "description", "hs_analytics_source", "dealtype"],
};

export const PROPRIEDADES_DA_EMPRESA = ["name", "domain", "industry", "city", "state", "phone"];
export const PROPRIEDADES_DO_CONTATO_ASSOCIADO = ["firstname", "lastname", "email", "phone", "mobilephone", "jobtitle"];

/** As propriedades personalizadas que valem oferecer (o nome ou o rótulo lembra algo do JOE). */
export function propriedadesExtras(lista: readonly Propriedade[], jaPadrao: readonly string[]): Propriedade[] {
  const util = /(cnpj|cpf|documento|segmento|setor|ramo|origem|fonte|canal|motivo|observa|nota|cargo|regiao|cidade|estado|uf\b)/i;
  return lista.filter((p) => !jaPadrao.includes(p.name) && !p.hidden && (util.test(p.name) || util.test(p.label ?? ""))).slice(0, 25);
}
