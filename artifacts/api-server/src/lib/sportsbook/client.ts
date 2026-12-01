import { TOOLS, type ToolName } from "./catalog";
import { providerConfigured, sportsbookConfig } from "./config";

/**
 * Server-side EndzoneAPI REST client.
 *
 * The provider key is read from the server environment and sent only on these requests; it is never
 * logged, never returned and never reaches the browser. A timeout is reported as a timeout and the
 * call is not repeated: the provider takes its credits before the request runs, so a blind retry can
 * spend twice for one answer.
 */

export type ProviderFailureKind = "not_configured" | "timeout" | "network" | "http" | "invalid_response";

export class ProviderError extends Error {
  constructor(readonly kind: ProviderFailureKind, message: string, readonly tool: ToolName, readonly status?: number) {
    super(message);
    this.name = "ProviderError";
  }
}

export type ProviderCall<T> = {
  tool: ToolName;
  data: T;
  creditsUsed: number | null;
  creditsRemaining: number | null;
  httpStatus: number;
  durationMs: number;
};

export const TOOL_VALUES: readonly ToolName[] = Object.values(TOOLS);
export const isToolName = (value: string): value is ToolName => (TOOL_VALUES as readonly string[]).includes(value);

/** A provider credit header, or null when it is missing or not a non-negative integer. */
export function parseCreditHeader(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export type CallOptions = { timeoutMs?: number; fetchImpl?: typeof fetch };

export async function callTool<T = unknown>(tool: ToolName, body: Record<string, unknown>, options: CallOptions = {}): Promise<ProviderCall<T>> {
  if (!providerConfigured()) {
    throw new ProviderError("not_configured", "The sportsbook provider key is not configured on this server.", tool);
  }
  const timeoutMs = options.timeoutMs ?? sportsbookConfig.timeoutMs;
  const doFetch = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const res = await doFetch(`${sportsbookConfig.baseUrl}/v1/${tool}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", "x-api-key": sportsbookConfig.apiKey as string },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const durationMs = Date.now() - started;
    const creditsUsed = parseCreditHeader(res.headers.get("x-credits-used"));
    const creditsRemaining = parseCreditHeader(res.headers.get("x-credits-remaining"));
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new ProviderError("http", `Provider responded ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`, tool, res.status);
    }
    let data: T;
    try {
      data = (await res.json()) as T;
    } catch {
      throw new ProviderError("invalid_response", "The provider response was not valid JSON.", tool, res.status);
    }
    if (data === null || typeof data !== "object") {
      throw new ProviderError("invalid_response", "The provider response was empty.", tool, res.status);
    }
    return { tool, data, creditsUsed, creditsRemaining, httpStatus: res.status, durationMs };
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    if ((e as { name?: string })?.name === "AbortError") {
      throw new ProviderError("timeout", `The provider did not answer within ${timeoutMs} ms. The call was not retried.`, tool);
    }
    throw new ProviderError("network", e instanceof Error ? e.message : "The provider could not be reached.", tool);
  } finally {
    clearTimeout(timer);
  }
}
