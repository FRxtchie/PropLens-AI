import { randomUUID } from "node:crypto";
import type { RunContext } from "./context";
import { AI_SYSTEM, AI_UNVERIFIED_MESSAGE, correctionInstruction, verifyAnswer } from "./evidence";
import { aiConfig, RequestLimiter, unsupportedRequest, type UsageLedger } from "./controls";
import { toolDefinitions } from "./tool-schemas";
import { AiError, type AiInput, type AiAnswer, type AiAction, type AiToolResult } from "./types";

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type Message = { role: "system" | "user" | "assistant"; content: string; tool_calls?: ToolCall[] }
  | { role: "tool"; content: string; tool_call_id: string };
export type ProviderReply = { content: string; toolCalls: ToolCall[]; inputTokens: number; outputTokens: number };
export type AiDependencies = {
  buildContext: (input: AiInput["context"]) => Promise<RunContext>;
  provider: (messages: Message[], tools: boolean) => Promise<ProviderReply>;
  executeTool: (name: string,args: unknown,env: {context: RunContext;question: string;actions: AiAction[]}) => Promise<AiToolResult>;
  budget: Pick<UsageLedger,"reserve"|"record">;
  config?: typeof aiConfig;
  /** Optional diagnostic sink. The orchestration module stays free of the logger dependency. */
  diagnose?: (fields: Record<string, unknown>, message: string) => void;
};
type Conversation = { owner: string; key: string; at: number; messages: Message[] };
type Cached = { at: number; value: Omit<AiAnswer,"conversationId"> };

/** Provider-independent orchestration. Automated tests inject mocked providers and read-only tools. */
export class ResearchAI {
  private config: typeof aiConfig;
  private diagnose: (fields: Record<string, unknown>, message: string) => void;
  private limiter = new RequestLimiter();
  private conversations = new Map<string,Conversation>();
  private cache = new Map<string,Cached>();
  private pending = new Map<string,Promise<AiAnswer>>();
  constructor(private deps: AiDependencies) { this.config = deps.config ?? aiConfig; this.diagnose = deps.diagnose ?? (() => {}); }
  ask(owner: string, ip: string, input: AiInput): Promise<AiAnswer> {
    if (!this.config.enabled) return Promise.reject(new AiError(403,"AI is disabled in production or by the development kill switch. Numerical research remains available."));
    if (input.question.length > 1200 || !input.question.trim()) return Promise.reject(new AiError(400,"Provide a question between one and 1200 characters."));
    const requestKey = JSON.stringify([owner,input]);
    const existing = this.pending.get(requestKey);
    if (existing) return existing;
    try { this.limiter.take([`session:${owner}`,`network:${ip}`]); }
    catch (error) { return Promise.reject(error); }
    if (this.pending.size >= this.config.maxConcurrentRequests) return Promise.reject(new AiError(429,"The AI assistant is busy. Please try again later."));
    const promise = this.run(owner,input).finally(() => this.pending.delete(requestKey));
    this.pending.set(requestKey,promise);
    return promise;
  }
  private trim(now: number) {
    for (const [id,c] of this.conversations) if (now - c.at > 2 * 60 * 60_000) this.conversations.delete(id);
    for (const [id,c] of this.cache) if (now - c.at > 30 * 60_000) this.cache.delete(id);
    while (this.conversations.size > 200) this.conversations.delete(this.conversations.keys().next().value!);
    while (this.cache.size > 100) this.cache.delete(this.cache.keys().next().value!);
  }
  private async run(owner: string, input: AiInput): Promise<AiAnswer> {
    const now = Date.now();
    this.trim(now);
    const ctx = await this.deps.buildContext(input.context);
    let id = input.conversationId ?? randomUUID();
    let conversation = this.conversations.get(id);
    if (conversation && conversation.owner !== owner) throw new AiError(403,"That conversation does not belong to this browser.");
    if (conversation && conversation.key !== ctx.key) throw new AiError(409,"The player, category, matchup or model snapshot changed. Start a new explanation for this context.");
    const warnings: string[] = [];
    if (!conversation) {
      if (input.conversationId) warnings.push("The earlier session history expired or the server restarted; this conversation starts with the current verified context.");
      id = randomUUID();
      conversation = { owner,key: ctx.key,at: now,messages: [] };
    }
    const refusal = unsupportedRequest(input.question);
    if (refusal) {
      const boundary = ctx.book.items.filter((f) => f.label === "unavailable" || f.label.startsWith("limitations.")).slice(0,2);
      const answer: AiAnswer = {
        answer: refusal,conversationId: id,contextKey: ctx.key,model: "PropLens research boundary (no AI request)",
        cached: false,providerRequests: 0,evidence: boundary,tools: [],actions: [],warnings,
      };
      this.remember(id,conversation,input.question,answer.answer);
      return answer;
    }
    const cacheKey = `${this.config.model}|${ctx.cacheStamp}`;
    const hit = input.mode !== "chat" ? this.cache.get(cacheKey) : undefined;
    if (hit) {
      const answer = { ...hit.value,conversationId: id,cached: true,providerRequests: 0,warnings: [...hit.value.warnings,...warnings.filter((w) => !hit.value.warnings.includes(w))] };
      this.remember(id,conversation,input.question,answer.answer);
      return answer;
    }
    const actions: AiAction[] = [];
    const tools: AiToolResult[] = [];
    const messages: Message[] = [
      { role: "system",content: AI_SYSTEM },
      { role: "user",content: JSON.stringify({ kind: input.context.kind,selectedContext: ctx.key,EVIDENCE: ctx.book.prompt() }) },
      ...conversation.messages.slice(-this.config.maxHistory),
      { role: "user",content: input.question },
    ];
    let requests = 0;
    const call = async (withTools: boolean) => {
      if (Buffer.byteLength(JSON.stringify(messages),"utf8") > this.config.maxContextChars) throw new AiError(400,"This request exceeds the bounded AI context. Ask a narrower question or start a fresh explanation.");
      if (Buffer.byteLength(JSON.stringify({ messages,tools: withTools ? toolDefinitions : [] }),"utf8") > 52_000) throw new AiError(400,"The complete AI input exceeds the bounded byte/token budget. Ask a narrower question.");
      // Reserve durably BEFORE every actual provider call. No automatic retries or uncounted calls.
      await this.deps.budget.reserve();
      requests++;
      let reply: ProviderReply;
      try { reply = await this.deps.provider(messages,withTools); }
      catch (error) {
        if (error instanceof AiError) throw error;
        throw new AiError(503,"AI explanations are temporarily unavailable. No automatic retry was made; numerical research still works.");
      }
      await this.deps.budget.record(reply.inputTokens,reply.outputTokens);
      return reply;
    };
    let remainingTools = this.config.maxTools;
    let reply = await call(input.mode === "chat");
    while (reply.toolCalls.length) {
      if (input.mode !== "chat") throw new AiError(503,"The initial explanation requested an unavailable operation and was discarded.");
      if (!remainingTools) throw new AiError(503,"The AI exceeded its bounded tool round; no explanation was displayed.");
      const calls = reply.toolCalls.slice(0,remainingTools);
      remainingTools -= calls.length;
      messages.push({ role: "assistant",content: "",tool_calls: calls });
      if (reply.toolCalls.length > calls.length) warnings.push("Extra requested tools were not executed because the per-answer tool limit was reached.");
      for (const t of calls) {
        let result: AiToolResult;
        try {
          const args: unknown = JSON.parse(t.function.arguments);
          result = await this.deps.executeTool(t.function.name,args,{ context: ctx,question: input.question,actions });
        } catch {
          result = { tool: t.function.name.slice(0,60),status: "invalid",summary: "Invalid bounded tool request; no replacement values may be invented.",evidenceIds: [] };
        }
        tools.push(result);
        const ids = new Set(result.evidenceIds);
        const facts = ctx.book.prompt().filter((f) => ids.has(f.id));
        messages.push({ role: "tool",tool_call_id: t.id,content: JSON.stringify({ ...result,EVIDENCE: facts }) });
      }
      reply = await call(remainingTools > 0);
    }
    const verified = await this.verifyDraft(reply,messages,call,warnings,ctx);
    if (ctx.book.truncated) warnings.push("The bounded evidence limit was reached. Only the supplied subset was available to the assistant; ask a narrower question for additional records.");
    const answer: AiAnswer = {
      ...verified,conversationId: id,contextKey: ctx.key,model: this.config.model,cached: false,providerRequests: requests,tools,actions,warnings,
    };
    // Initial explanations are shared only by verified numerical context, never chat history/actions.
    if (input.mode !== "chat" && !actions.length) this.cache.set(cacheKey,{ at: now,value: answer });
    this.remember(id,conversation,input.question,answer.answer);
    this.trim(Date.now());
    return answer;
  }
  /**
   * Verifies a draft against backend evidence.
   *
   * A draft that only failed evidence validation gets exactly one corrective rewrite, charged through
   * the same durable reservation as any other provider call. A draft that still fails is withheld and
   * the user sees a plain message; the technical reason is logged, never shown in the conversation.
   */
  private async verifyDraft(
    draft: ProviderReply,
    messages: Message[],
    call: (withTools: boolean) => Promise<ProviderReply>,
    warnings: string[],
    ctx: RunContext,
  ): Promise<ReturnType<typeof verifyAnswer>> {
    let reply = draft;
    for (let attempt = 0; ; attempt++) {
      try {
        return verifyAnswer(reply.content,ctx.book);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "unknown";
        // One corrective rewrite only, and never for a rule the model cannot fix by rewriting.
        if (attempt > 0 || !(error instanceof AiError) || !error.repairable) {
          this.diagnose({ reason,attempt },"AI explanation failed evidence verification");
          throw new AiError(503,AI_UNVERIFIED_MESSAGE);
        }
        this.diagnose({ reason },"AI explanation requested one corrective rewrite");
        messages.push({ role: "assistant",content: reply.content.slice(0,2500) },{ role: "user",content: correctionInstruction(error.offenders,error.message) });
        reply = await call(false);
        warnings.push("The first draft was discarded because a number could not be traced to the project's data; the corrected explanation is shown.");
      }
    }
  }
  private remember(id: string, conversation: Conversation, question: string, answer: string) {
    conversation.messages.push({ role: "user",content: question.slice(0,1200) },{ role: "assistant",content: answer.slice(0,1800) });
    conversation.messages = conversation.messages.slice(-this.config.maxHistory);
    conversation.at = Date.now();
    this.conversations.set(id,conversation);
  }
}
