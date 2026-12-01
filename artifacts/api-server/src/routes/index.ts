import { Router, type IRouter } from "express";
import healthRouter from "./health";
import researchRouter from "./research";
import nflRouter from "./nfl";
import predictionsRouter from "./predictions";
import sportsbookRouter from "./sportsbook";
import aiRouter from "./ai";

const router: IRouter = Router();

router.use(healthRouter);
router.use(nflRouter);
router.use(researchRouter);
router.use(predictionsRouter);
router.use(sportsbookRouter);
router.use(aiRouter);

export default router;
