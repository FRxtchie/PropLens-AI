import { z } from "zod";
import { AskAiBody, AskAiResponse, GetAiStatusResponse } from "@workspace/api-zod";

export type AiInput = z.infer<typeof AskAiBody>;
export type AiContext = AiInput["context"];
export type AiAnswer = z.infer<typeof AskAiResponse>;
export type AiEvidence = AiAnswer["evidence"][number];
export type AiAction = AiAnswer["actions"][number];
export type AiToolResult = AiAnswer["tools"][number];
export type AiStatus = z.infer<typeof GetAiStatusResponse>;
export class AiError extends Error {
  /** `repairable` marks an evidence-validation failure the orchestrator may spend one rewrite on. */
  constructor(readonly status: number, message: string, readonly repairable = false, readonly offenders: string[] = []) { super(message); }
}
