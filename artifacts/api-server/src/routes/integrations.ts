import { Router, type IRouter } from "express";
import { db, leadsTable, auditLogsTable } from "@workspace/db";

const router: IRouter = Router();

const MOCK_HUBSPOT_LEADS = [
  { nome: "Carlos Mendes [HubSpot API]", empresa: "TechBrasil Corp System", email: "carlos@techbrasil.com", valor: 28000, score: 90, estagio: "qualificado" as const },
  { nome: "Ana Ferreira [HubSpot API]", empresa: "Inova Soluções HubSpot", email: "ana@inova.com", valor: 14500, score: 75, estagio: "qualificado" as const },
  { nome: "Roberto Lima [HubSpot API]", empresa: "Grupo Nexus HubSpot", email: "roberto@nexus.com", valor: 42000, score: 95, estagio: "negociacao" as const },
  { nome: "Mariana Costa [HubSpot API]", empresa: "Digital Corp System", email: "mariana@digital.com", valor: 9800, score: 65, estagio: "prospeccao" as const },
  { nome: "Paulo Silva [HubSpot API]", empresa: "Inovatech Hub", email: "paulo@inovatech.com", valor: 18200, score: 80, estagio: "qualificado" as const },
];

router.post("/integrations/pull", async (req, res): Promise<void> => {
  const { token } = req.body;

  let importedLeads = MOCK_HUBSPOT_LEADS;
  let imported = 0;

  if (token && token.length > 10) {
    try {
      const response = await fetch("https://api.hubapi.com/crm/v3/objects/deals?limit=20&properties=dealname,amount,dealstage,closedate", {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      });

      if (response.ok) {
        const data = await response.json() as {
          results?: Array<{
            properties?: {
              dealname?: string;
              amount?: string;
              dealstage?: string;
            };
          }>;
        };

        if (data.results && data.results.length > 0) {
          for (const deal of data.results.slice(0, 20)) {
            const props = deal.properties;
            if (!props) continue;

            const estagioMap: Record<string, "prospeccao" | "qualificado" | "negociacao" | "ganho"> = {
              "appointmentscheduled": "qualificado",
              "qualifiedtobuy": "qualificado",
              "presentationscheduled": "negociacao",
              "decisionmakerboughtin": "negociacao",
              "contractsent": "negociacao",
              "closedwon": "ganho",
              "closedlost": "prospeccao",
            };

            const estagio = estagioMap[props.dealstage ?? ""] ?? "prospeccao";

            await db.insert(leadsTable).values({
              nome: `${props.dealname ?? "Lead"} [HubSpot API]`,
              empresa: `${props.dealname ?? "Empresa"} HubSpot`,
              email: null,
              valor: String(parseFloat(props.amount ?? "0") || 5000),
              score: estagio === "ganho" ? 95 : estagio === "negociacao" ? 80 : 70,
              estagio,
              segmento: "Tecnologia",
            });
            imported++;
          }

          await db.insert(auditLogsTable).values({
            operador: "Sistema",
            evento: "HUBSPOT_SYNC",
            detalhes: `${imported} negócios importados da API real do HubSpot`,
          });

          res.json({ success: true, imported, message: `${imported} negócios importados do HubSpot com sucesso!` });
          return;
        }
      }
    } catch {
      // Fall through to mock data
    }
  }

  for (const lead of importedLeads) {
    await db.insert(leadsTable).values({
      nome: lead.nome,
      empresa: lead.empresa,
      email: lead.email,
      valor: String(lead.valor),
      score: lead.score,
      estagio: lead.estagio,
      segmento: "Tecnologia",
    });
    imported++;
  }

  await db.insert(auditLogsTable).values({
    operador: "Sistema",
    evento: "HUBSPOT_SIMULACAO",
    detalhes: `${imported} leads simulados injetados via integração HubSpot`,
  });

  res.json({ success: true, imported, message: `${imported} leads HubSpot importados (modo simulação)!` });
});

// POST /whatsapp/log — registrar disparo WhatsApp para auditoria
router.post("/whatsapp/log", async (req, res): Promise<void> => {
  const { lead_id, empresa, telefone, template, operador } = req.body;
  await db.insert(auditLogsTable).values({
    operador: operador || "Sistema",
    evento: "WHATSAPP_ENVIADO",
    detalhes: `WhatsApp enviado para ${empresa || "—"} (${telefone || "—"}) — Template: ${template || "custom"}`,
  });
  const phone = String(telefone || "").replace(/\D/g, "");
  res.json({ success: true, whatsapp_url: phone ? `https://wa.me/${phone}` : null });
});

export default router;
