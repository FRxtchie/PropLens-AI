import { Router, type IRouter } from "express";
import { AskAiBody, AskAiResponse, GetAiStatusResponse, GetMethodologyResponse } from "@workspace/api-zod";
import { aiStatus, researchAI } from "../lib/ai/service";
import { methodology } from "../lib/ai/methodology";
import { AiError } from "../lib/ai/types";
import { PredictionRequestError } from "../lib/prediction/service";

const router: IRouter = Router();

router.get("/ai/status",async (_req,res): Promise<void> => {
  try { res.json(GetAiStatusResponse.parse(await aiStatus())); }
  catch { res.status(503).json({ error: "The AI usage ledger could not be verified; paid requests are disabled." }); }
});
router.get("/methodology",async (_req,res): Promise<void> => {
  res.json(GetMethodologyResponse.parse(methodology));
});
router.post("/ai/ask",async (req,res): Promise<void> => {
  const input = AskAiBody.safeParse(req.body);
  if (!input.success) { res.status(400).json({ error: "Provide a bounded question and valid research context." }); return; }
  if (!res.locals.owner) { res.status(403).json({ error: "A private browser research session is required." }); return; }
  res.setHeader("Cache-Control","no-store");
  try {
    const result = await researchAI.ask(String(res.locals.owner),req.ip ?? "unknown",input.data);
    req.log.info({ kind: input.data.context.kind,mode: input.data.mode,cached: result.cached,providerRequests: result.providerRequests,toolCount: result.tools.length },"Bounded research explanation returned");
    res.json(AskAiResponse.parse(result));
  } catch (error) {
    if (error instanceof AiError || error instanceof PredictionRequestError) {
      req.log.warn({ status: error.status,kind: input.data.context.kind },"AI research request refused");
      res.status(error.status).json({ error: error.message }); return;
    }
    req.log.warn({ kind: input.data.context.kind },"AI research unavailable");
    res.status(503).json({ error: "Verified AI context is temporarily unavailable. Existing statistics and projections remain usable." });
  }
});
export default router;
