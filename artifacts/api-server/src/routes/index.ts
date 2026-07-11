import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import leadsRouter from "./leads";
import boardRouter from "./board";
import sellersRouter from "./sellers";
import chatRouter from "./chat";
import settingsRouter from "./settings";
import analyticsRouter from "./analytics";
import integrationsRouter from "./integrations";
import auditRouter from "./audit";
import leadHistoryRouter from "./lead_history";
import privateMessagesRouter from "./private_messages";
import proposalsRouter from "./proposals";
import meetingsRouter from "./meetings";
import notificationsRouter from "./notifications";
import usersRouter from "./users";
import productsRouter from "./products";
import salesRouter from "./sales";
import commissionsRouter from "./commissions";
import contactsRouter from "./contacts";
import pushRouter from "./push";
import aiRouter from "./ai";
import geminiRouter from "./gemini";
import b2bAiRouter from "./b2b_ai";
import b2bGestorRouter from "./b2b_gestor";
import portalsRouter from "./portals";
import supportRouter from "./support";
import { requireAuth } from "../middlewares/require-auth";
import { attachOwner } from "../lib/tenant";

const router: IRouter = Router();

// Public routes (no authentication required).
router.use(healthRouter);
router.use(authRouter);

// Everything below requires a valid session token.
router.use(requireAuth);
// Resolve the effective portal (tenant) for every authed request.
router.use(attachOwner);

router.use(portalsRouter);
router.use(supportRouter);
router.use(leadsRouter);
router.use(boardRouter);
router.use(sellersRouter);
router.use(chatRouter);
router.use(settingsRouter);
router.use(analyticsRouter);
router.use(integrationsRouter);
router.use(auditRouter);
router.use(leadHistoryRouter);
router.use(privateMessagesRouter);
router.use(proposalsRouter);
router.use(meetingsRouter);
router.use(notificationsRouter);
router.use(usersRouter);
router.use(productsRouter);
router.use(salesRouter);
router.use(commissionsRouter);
router.use(contactsRouter);
router.use(pushRouter);
router.use(aiRouter);
router.use(geminiRouter);
router.use(b2bAiRouter);
router.use(b2bGestorRouter);

export default router;
