import path from "node:path";
import { openai } from "@workspace/integrations-openai-ai-server";
import { WORKSPACE_ROOT } from "../prediction/config";
import { logger } from "../logger";
import { ResearchAI } from "./core";
import { aiConfig, UsageLedger } from "./controls";
import { buildContext } from "./context";
import { executeTool } from "./tools";
import { toolDefinitions } from "./tool-schemas";
import { AiError, type AiStatus } from "./types";

export const aiUsageLedger = new UsageLedger(path.join(WORKSPACE_ROOT,"private-data","ai","usage.json"));
export const researchAI = new ResearchAI({
  buildContext,executeTool,budget: aiUsageLedger,
  diagnose: (fields,message) => logger.warn(fields,message),
  provider: async (messages,withTools) => {
    // A UTF-8 byte ceiling also conservatively bounds tokens without shipping another tokenizer.
    // Includes schemas as well as history/evidence; JSON overhead is deliberately counted.
    const inputBytes = Buffer.byteLength(JSON.stringify({ messages,tools: withTools ? toolDefinitions : [] }),"utf8");
    if (inputBytes > 52_000) {
      throw new AiError(400,"The complete AI input exceeds the bounded byte/token budget. Ask a narrower question.");
    }
    type SdkMessages = Parameters<typeof openai.chat.completions.create>[0]["messages"];
    logger.info({ model: aiConfig.model,inputBytes,withTools },"Bounded AI provider request started");
    const response = await openai.chat.completions.create({
      model: aiConfig.model,
      messages: messages as SdkMessages,
      max_completion_tokens: aiConfig.maxOutputTokens,
      response_format: { type: "json_object" },
      ...(withTools ? { tools: toolDefinitions,tool_choice: "auto" as const,parallel_tool_calls: false } : {}),
    },{ maxRetries: 0,timeout: 30_000 }).catch((error: unknown) => {
      const e = error as { status?: unknown;code?: unknown;param?: unknown };
      const safe = (v: unknown) => typeof v === "string" && /^[a-zA-Z_.[\]\d-]{1,80}$/.test(v) ? v : undefined;
      logger.warn({ status: typeof e.status === "number" ? e.status : undefined,code: safe(e.code),param: safe(e.param) },"AI provider request failed; no prompt, response, credentials or raw error logged");
      if (e.status === 402 || e.code === "insufficient_quota") throw new AiError(503,"The AI provider reports an exhausted account allowance. PropLens has no cumulative development request cap. Numerical projections and historical research remain available; no automatic retry was made.");
      if (e.status === 429) throw new AiError(503,"The AI provider is rate-limiting this account. This is separate from PropLens's per-minute safeguard. Try later; no automatic retry was made.");
      throw error;
    });
    const message = response.choices[0]?.message;
    logger.info({
      model: response.model,inputTokens: response.usage?.prompt_tokens ?? 0,
      outputTokens: response.usage?.completion_tokens ?? 0,finishReason: response.choices[0]?.finish_reason,
      toolCount: message?.tool_calls?.length ?? 0,
    },"Bounded AI provider request completed");
    return {
      content: message?.content ?? "",
      toolCalls: (message?.tool_calls ?? []).filter((t) => t.type === "function").map((t) => ({ id: t.id,type: "function" as const,function: t.function })),
      inputTokens: response.usage?.prompt_tokens ?? 0,outputTokens: response.usage?.completion_tokens ?? 0,
    };
  },
});
export async function aiStatus(): Promise<AiStatus> {
  const ledger = await aiUsageLedger.status();
  const enabled = aiConfig.enabled;
  return {
    enabled,
    reason: enabled ? null : "The AI assistant is switched off on this server. Numerical projections and historical research remain available.",
    model: aiConfig.model, provider: "OpenAI via Replit AI Integrations; requests use project credits",
    requestsPerMinute: aiConfig.requestsPerMinute, maxConcurrentRequests: aiConfig.maxConcurrentRequests,
    maxHistory: aiConfig.maxHistory, maxOutputTokens: aiConfig.maxOutputTokens, maxTools: aiConfig.maxTools,
    requestsToday: ledger.dayUsed, requestsPerDay: aiConfig.maxRequestsPerDay,
    requestsRemainingToday: Math.max(0, aiConfig.maxRequestsPerDay - ledger.dayUsed),
  };
}
