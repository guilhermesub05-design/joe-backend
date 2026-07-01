import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import leadsRouter from "./leads";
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

const router: IRouter = Router();

router.use(healthRouter);
router.use(authRouter);
router.use(leadsRouter);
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

export default router;
