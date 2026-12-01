import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, CornerDownLeft, Database, RefreshCw, RotateCcw, ShieldCheck, Sparkles, Wrench } from "lucide-react";
import {
  getGetAiStatusQueryKey, useAskAi, useGetAiStatus,
  type AiResearchAction, type AiResearchAnswer, type AiResearchContext, type AiResearchInputMode,
} from "@workspace/api-client-react";

const OPT_IN_KEY = "proplens-ai-preview-optin";
const STORE_PREFIX = "proplens-ai-conv:";
const MAX_INPUT = 1200;
const MAX_STORED_MESSAGES = 40;

type Message =
  | { id: string; role: "user"; text: string; mode: AiResearchInputMode }
  | { id: string; role: "assistant"; answer: AiResearchAnswer; signature: string }
  | { id: string; role: "error"; text: string };

type Stored = { conversationId: string | null; messages: Message[]; lastSignature: string | null };
const memoryStores = new Map<string,Stored>();

function readStore(key: string): Stored {
  const memory = memoryStores.get(key);
  if (memory) return memory;
  try {
    const raw = sessionStorage.getItem(STORE_PREFIX + key);
    if (raw) {
      const parsed = JSON.parse(raw) as Stored;
      if (Array.isArray(parsed.messages)) { memoryStores.set(key,parsed); return parsed; }
    }
  } catch { /* unreadable session data is ignored */ }
  return { conversationId: null, messages: [], lastSignature: null };
}
function writeStore(key: string, value: Stored) {
  const bounded = { ...value,messages: value.messages.slice(-MAX_STORED_MESSAGES) };
  memoryStores.set(key,bounded);
  try {
    sessionStorage.setItem(STORE_PREFIX + key, JSON.stringify(bounded));
  } catch { /* storage full or blocked; conversation remains in memory */ }
}
function readOptIn() {
  try { return sessionStorage.getItem(OPT_IN_KEY) === "1"; } catch { return false; }
}

function errorText(e: unknown) {
  const err = e as { status?: number; data?: { error?: string } | null; message?: string };
  if (err?.data && typeof err.data === "object" && err.data.error) return err.data.error;
  if (err?.status === 429) return "The AI rate limit was reached. Nothing was retried automatically.";
  if (err?.status === 503) return "The AI assistant is unavailable right now. Projections and calculators still work.";
  return err?.message || "The AI request failed. Nothing was retried automatically.";
}

/** Module-level so remounts (e.g. projection reloads, page navigation) never duplicate a request. */
const requestedInitial = new Set<string>();
const inflight = new Map<string, AiResearchInputMode>();
const STORE_EVENT = "proplens-ai-store";

let seq = 0;
const mid = () => `${Date.now().toString(36)}-${(seq++).toString(36)}`;

export type AiActionHandlers = {
  /** Server targetKey this panel accepts actions for. */
  targetKey: string;
  availableFactors?: string[];
  currentDisabled?: string[];
  setDisabled?: (next: string[]) => void;
  currentLastN?: number;
  setLastN?: (n: number) => void;
};

export function AiResearchPanel({
  title, contextLabel, sessionKey, context, signature, ready, notReadyReason, initialQuestion, changeNotice, actions, testid, explainLabel, suggestedQuestions = [],
}: {
  title: string;
  /** Human description of the context the assistant is bound to. */
  contextLabel: string;
  /** Identity of the conversation (player/prop/game/snapshot, or parlay legs+result). Changes reset the conversation. */
  sessionKey: string | null;
  /** Complete current context sent on explicit requests. The server re-fetches every number. */
  context: AiResearchContext | null;
  /** Signature of adjustable inputs (factors, threshold). Used only to say the explanation is out of date. */
  signature: string;
  ready: boolean;
  notReadyReason?: string;
  initialQuestion: string;
  changeNotice: string;
  actions?: AiActionHandlers;
  testid: string;
  explainLabel?: string;
  suggestedQuestions?: string[];
}) {
  const status = useGetAiStatus({ query: { queryKey: getGetAiStatusQueryKey(), staleTime: 30_000, retry: false, refetchOnWindowFocus: false } });
  const ask = useAskAi({ mutation: { retry: false } });
  const askRef = useRef(ask.mutateAsync);
  askRef.current = ask.mutateAsync;

  const [optIn, setOptIn] = useState(readOptIn);
  const [store, setStore] = useState<Stored>(() => (sessionKey ? readStore(sessionKey) : { conversationId: null, messages: [], lastSignature: null }));
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<AiResearchInputMode | null>(null);
  const [showSafeguards, setShowSafeguards] = useState(false);
  const activeKey = useRef(sessionKey);
  const listRef = useRef<HTMLDivElement>(null);

  // Swap conversation when the bound context identity changes; late responses for the old key are discarded.
  useEffect(() => {
    activeKey.current = sessionKey;
    setStore(sessionKey ? readStore(sessionKey) : { conversationId: null, messages: [], lastSignature: null });
    setPending(sessionKey ? inflight.get(sessionKey) ?? null : null);
    setInput("");
  }, [sessionKey]);

  useEffect(() => {
    const onStore = (e: Event) => {
      const key = (e as CustomEvent<string>).detail;
      if (key !== activeKey.current) return;
      setStore(readStore(key));
      setPending(inflight.get(key) ?? null);
    };
    window.addEventListener(STORE_EVENT, onStore);
    return () => window.removeEventListener(STORE_EVENT, onStore);
  }, []);

  const contextRef = useRef(context); contextRef.current = context;
  const signatureRef = useRef(signature); signatureRef.current = signature;
  const storeRef = useRef(store); storeRef.current = store;

  const commit = useCallback((key: string, updater: (s: Stored) => Stored) => {
    const next = updater(readStore(key));
    writeStore(key, next);
    window.dispatchEvent(new CustomEvent(STORE_EVENT, { detail: key }));
  }, []);

  const send = useCallback(async (mode: AiResearchInputMode, question: string) => {
    const key = activeKey.current;
    const ctx = contextRef.current;
    if (!key || !ctx || inflight.has(key)) return;
    const sig = signatureRef.current;
    const conversationId = storeRef.current.conversationId ?? undefined;
    commit(key, (s) => ({ ...s, messages: [...s.messages, { id: mid(), role: "user", text: question, mode }] }));
    inflight.set(key, mode);
    setPending(mode);
    try {
      const answer = await askRef.current({ data: { context: ctx, mode, question, ...(conversationId ? { conversationId } : {}) } });
      commit(key, (s) => ({ conversationId: answer.conversationId, lastSignature: sig, messages: [...s.messages, { id: mid(), role: "assistant", answer, signature: sig }] }));
    } catch (e) {
      commit(key, (s) => ({ ...s, messages: [...s.messages, { id: mid(), role: "error", text: errorText(e) }] }));
    } finally {
      inflight.delete(key);
      if (activeKey.current === key) setPending(null);
      status.refetch();
    }
  }, [commit]); // eslint-disable-line react-hooks/exhaustive-deps

  const st = status.data;
  // The assistant is public; only a server-side switch or an exhausted usage cap closes it.
  const available = !!st && st.enabled;
  const canSend = available && ready && !!context && !!sessionKey && pending === null;

  // One automatic initial summary per context identity, only after the user opted in for this session.
  useEffect(() => {
    if (!optIn || !available || !ready || !sessionKey || !contextRef.current) return;
    if (storeRef.current.messages.length > 0 || requestedInitial.has(sessionKey)) return;
    if (readStore(sessionKey).messages.length > 0) return;
    requestedInitial.add(sessionKey);
    void send("initial", initialQuestion);
  }, [optIn, available, ready, sessionKey, initialQuestion, send]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [store.messages.length, pending]);

  const enablePreview = () => {
    try { sessionStorage.setItem(OPT_IN_KEY, "1"); } catch { /* in-memory opt-in still applies */ }
    setOptIn(true);
  };
  const clearConversation = () => {
    if (!sessionKey || pending !== null) return;
    requestedInitial.add(sessionKey); // Clearing is free; do not automatically purchase a new summary.
    commit(sessionKey,() => ({ conversationId: null,messages: [],lastSignature: null }));
  };

  const submit = () => {
    const q = input.trim();
    if (!q || !canSend || q.length > MAX_INPUT) return;
    setInput("");
    void send("chat", q);
  };

  const outOfDate = store.lastSignature !== null && store.lastSignature !== signature;

  return (
    <section className="panel min-w-0 w-full max-w-full p-4 md:p-5" data-testid={testid} aria-labelledby={`${testid}-title`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-full flex-1">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <h2 id={`${testid}-title`} className="label-xs">{title}</h2>
          </div>
          <details className="mt-1.5 text-[10.5px] text-muted-foreground">
            <summary className="w-fit cursor-pointer select-none hover:text-foreground">Context & snapshot details</summary>
            <p className="mt-1 break-words" data-testid={`${testid}-context`}>{contextLabel}</p>
          </details>
        </div>
        <button className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1" onClick={() => setShowSafeguards((v) => !v)} aria-expanded={showSafeguards} data-testid={`${testid}-safeguards-toggle`}>
          {status.isLoading ? "Checking assistant…" : "AI safeguards"}
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showSafeguards ? "rotate-180" : ""}`} />
        </button>
      </div>

      {showSafeguards && st && (
        <dl className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11.5px]" data-testid={`${testid}-safeguards`}>
          {[["Rate limit", `${st.requestsPerMinute} / minute per session and IP`],
            ["Simultaneous requests", String(st.maxConcurrentRequests)], ["History kept", `${st.maxHistory} messages`],
            ["Output cap", `${st.maxOutputTokens} tokens`], ["Tool calls / answer", String(st.maxTools)],
            ["Usage today", `${st.requestsToday} of ${st.requestsPerDay}`]]
            .map(([k, v]) => (
              <div key={k} className="min-w-0 rounded-md border border-border bg-background/40 px-2.5 py-1.5"><dt className="label-xs !text-[9.5px]">{k}</dt><dd className="tnum mt-0.5 truncate">{v}</dd></div>
            ))}
          <ul className="col-span-full space-y-1 rounded-md border border-border bg-background/40 px-2.5 py-2 text-[11px] text-muted-foreground">
            {[
              "The AI explains existing statistics and model calculations rather than generating its own predictions.",
              "Historical statistics and projections may contain missing or outdated information.",
              "AI explanations can be incorrect.",
              "Custom projections are experimental and are not guaranteed outcomes.",
            ].map((line) => (
              <li key={line} className="flex gap-1.5"><ShieldCheck className="mt-[1px] h-3 w-3 shrink-0 text-primary" />{line}</li>
            ))}
          </ul>
          <p className="col-span-full text-[11px] text-muted-foreground">Requests use this project&apos;s AI credits. A repeat of an unchanged explanation uses no new request, and the assistant stops generating new explanations once the project&apos;s daily usage limit is reached.</p>
        </dl>
      )}

      {status.isError && (
        <p className="text-[12px] text-muted-foreground mt-3" role="status">The AI status could not be read. <button className="underline" onClick={() => status.refetch()}>Check again</button></p>
      )}
      {st && !available && (
        <div className="mt-3 rounded-lg border border-amber-300/25 bg-amber-300/5 p-3 text-[12px] text-amber-100" role="status" data-testid={`${testid}-disabled`}>
          {st.reason ?? "The AI assistant is not available right now."}
        </div>
      )}

      {!optIn && available && (
        <div className="mt-3 rounded-lg border border-primary/25 bg-primary/5 p-3.5" data-testid={`${testid}-optin`}>
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="h-4 w-4 text-primary mt-0.5 shrink-0" />
            <div className="text-[12.5px]">
              <p>Enable the AI Research Assistant for this browser session to get explanations of server-verified numbers.</p>
              <p className="text-[11.5px] text-muted-foreground mt-1">After you opt in, each new player, statistic and game can receive an initial explanation. Factor toggles and line edits never send a request. Follow-ups can retrieve verified records, and proposed changes remain yours to apply.</p>
              <p className="text-[11.5px] text-muted-foreground mt-1">Requests use this project&apos;s AI credits. Every figure in an answer is rechecked by the server.</p>
              <button className="btn-g mt-2.5" onClick={enablePreview} data-testid={`${testid}-enable`}>
                <Sparkles className="h-4 w-4" /> {explainLabel ?? "Explain this context"}
              </button>
            </div>
          </div>
        </div>
      )}

      {!ready && notReadyReason && <p className="mt-3 text-[12px] text-muted-foreground" role="status">{notReadyReason}</p>}

      {(store.messages.length > 0 || pending) && (
        <div ref={listRef} className="mt-4 space-y-3 max-h-[280px] overflow-y-auto pr-1 overscroll-contain" aria-live="polite" data-testid={`${testid}-messages`}>
          {store.messages.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className="flex justify-end">
                <div className="max-w-[85%] rounded-lg rounded-br-sm bg-primary/10 border border-primary/25 px-3 py-2 text-[12.5px] whitespace-pre-wrap break-words">
                  {m.mode !== "chat" && <span className="label-xs !text-[9.5px] !text-primary block mb-0.5">{m.mode === "refresh" ? "Explicit refresh" : "Initial summary"}</span>}
                  {m.text}
                </div>
              </div>
            ) : m.role === "error" ? (
              <div key={m.id} className="rounded-lg border border-negative/40 bg-negative/5 px-3 py-2 text-[12.5px] flex gap-2" role="alert">
                <AlertTriangle className="h-4 w-4 text-negative shrink-0 mt-0.5" />
                <span>{m.text}</span>
              </div>
            ) : (
              <AnswerBlock key={m.id} answer={m.answer} actions={actions} stale={m.signature !== signature} />
            ),
          )}
          {pending && (
            <div className="rounded-lg border border-border bg-background/40 p-3 space-y-2" role="status" aria-label="Waiting for the AI answer">
              <div className="h-2.5 w-1/3 rounded bg-muted animate-pulse" />
              <div className="h-2.5 w-11/12 rounded bg-muted animate-pulse" />
              <div className="h-2.5 w-4/5 rounded bg-muted animate-pulse" />
              <div className="text-[11px] text-muted-foreground">The server is retrieving records and verifying every number…</div>
            </div>
          )}
        </div>
      )}

      {outOfDate && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-amber-300/25 bg-amber-300/5 px-3 py-2 text-[12px] text-amber-100" role="status" data-testid={`${testid}-outdated`}>
          <span className="flex-1 min-w-[200px]">{changeNotice}</span>
          <button className="btn-o !py-1 !text-[12px]" disabled={!canSend} onClick={() => void send("refresh", "Refresh the explanation for the current inputs.")} data-testid={`${testid}-refresh`}>
            <RefreshCw className="h-3.5 w-3.5" /> Refresh explanation
          </button>
        </div>
      )}

      {optIn && available && (
        <form className="mt-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          {suggestedQuestions.length > 0 && (
            <div className="mb-2.5 flex flex-wrap gap-1.5" aria-label="Suggested questions">
              {suggestedQuestions.map((question, index) => (
                <button key={question} type="button" className="chip !rounded-md !px-2.5 !py-1.5 text-left !text-[10.5px] text-muted-foreground hover:text-foreground"
                  onClick={() => setInput(question)} data-testid={`${testid}-suggestion-${index + 1}`}>
                  {question}
                </button>
              ))}
            </div>
          )}
          {store.messages.length > 0 && <div className="flex justify-end mb-2">
            <button type="button" className="text-[11px] text-muted-foreground hover:text-foreground" disabled={pending !== null} onClick={clearConversation} data-testid={`${testid}-clear-conversation`}>Clear conversation</button>
          </div>}
          <div className="flex gap-2 items-end">
            <textarea
              className="ctl min-w-0 !h-auto min-h-[38px] max-h-40 py-2 resize-y" rows={1} maxLength={MAX_INPUT} value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }}
              placeholder={ready ? "Ask about this context, e.g. which factor moved it most?" : "Waiting for a complete context"}
              disabled={!ready || pending !== null} aria-label="Follow-up question" data-testid={`${testid}-input`}
            />
            <button className="btn-g shrink-0" type="submit" disabled={!canSend || !input.trim()} data-testid={`${testid}-send`}>
              <CornerDownLeft className="h-4 w-4" /> Ask
            </button>
          </div>
          <div className="flex flex-wrap justify-between gap-2 mt-1.5 text-[10.5px] text-muted-foreground">
            <span>Server keeps the last {st?.maxHistory ?? "few"} messages. No automatic retries. Not wagering advice.</span>
            <span className={`tnum ${input.length > MAX_INPUT * 0.9 ? "text-amber-200" : ""}`}>{input.length}/{MAX_INPUT}</span>
          </div>
          {store.messages.length === 0 && !pending && ready && (
            <button type="button" className="btn-o mt-2 !text-[12px]" disabled={!canSend} onClick={() => void send("initial", initialQuestion)} data-testid={`${testid}-explain`}>
              <Sparkles className="h-3.5 w-3.5" /> Explain this context
            </button>
          )}
        </form>
      )}
    </section>
  );
}

function AnswerBlock({ answer, actions, stale }: { answer: AiResearchAnswer; actions?: AiActionHandlers; stale: boolean }) {
  const [open, setOpen] = useState(false);
  const evidenceById = new Map(answer.evidence.map((e) => [e.id, e]));
  return (
    <article className="rounded-lg rounded-bl-sm border border-border bg-background/40 px-3.5 py-3" data-testid="ai-answer">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-1.5 text-[10.5px] uppercase tracking-wider text-muted-foreground">
        <span className="text-primary">Verified answer</span>
        {stale && <span className="text-amber-200">Earlier inputs — refresh for the current ones</span>}
      </div>
      {/* Plain text only: rendered as text nodes, never as HTML. */}
      <div className="text-[13px] leading-relaxed whitespace-pre-wrap break-words">{answer.answer}</div>

      {answer.warnings.length > 0 && (
        <ul className="mt-2.5 space-y-1">
          {answer.warnings.map((w, i) => (
            <li key={`${w}-${i}`} className="text-[11.5px] text-amber-200 flex gap-1.5"><AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-[2px]" />{w}</li>
          ))}
        </ul>
      )}

      {answer.actions.length > 0 && (
        <div className="mt-3 space-y-2">
          {answer.actions.map((a) => <ActionRow key={a.id} action={a} handlers={actions} evidence={answer.evidence} />)}
        </div>
      )}

      {(answer.evidence.length > 0 || answer.tools.length > 0) && (
        <div className="mt-3 border-t border-border/60 pt-2">
          <button className="text-[11.5px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
            <Database className="h-3.5 w-3.5" /> {answer.evidence.length} evidence record{answer.evidence.length === 1 ? "" : "s"} · {answer.tools.length} tool call{answer.tools.length === 1 ? "" : "s"}
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
          {open && (
            <div className="mt-2 space-y-3">
              {answer.tools.length > 0 && (
                <ul className="space-y-1.5">
                  {answer.tools.map((t, i) => (
                    <li key={`${t.tool}-${i}`} className="text-[11.5px] flex gap-2">
                      <Wrench className="h-3.5 w-3.5 shrink-0 mt-[2px] text-muted-foreground" />
                      <div className="min-w-0">
                        <span className="font-mono">{t.tool}</span>
                        <span className={`ml-2 text-[10px] uppercase tracking-wider ${t.status === "ok" ? "text-primary" : "text-amber-200"}`}>{t.status}</span>
                        <div className="text-muted-foreground">{t.summary}</div>
                        {t.evidenceIds.length > 0 && <div className="text-[10.5px] text-muted-foreground font-mono">{t.evidenceIds.filter((id) => evidenceById.has(id)).join(", ")}</div>}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {answer.evidence.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-[11.5px] min-w-[420px]">
                    <thead><tr className="text-left label-xs !text-[9.5px]"><th className="py-1 pr-2">Id</th><th className="py-1 pr-2">Record</th><th className="py-1 pr-2">Value</th><th className="py-1">Source · as of</th></tr></thead>
                    <tbody>
                      {answer.evidence.map((e) => (
                        <tr key={e.id} className="border-t border-border/50 align-top">
                          <td className="py-1 pr-2 font-mono text-muted-foreground">{e.id}</td>
                          <td className="py-1 pr-2">{e.label}</td>
                          <td className="py-1 pr-2 tnum">{e.display}</td>
                          <td className="py-1 text-muted-foreground">{e.source} · {e.asOf}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </article>
  );
}

function ActionRow({ action, handlers, evidence }: { action: AiResearchAction; handlers?: AiActionHandlers; evidence: AiResearchAnswer["evidence"] }) {
  const undoKey = `proplens-ai-undo:${action.targetKey}:${action.id}`;
  const [previous, setPreviousState] = useState<{ disabled?: string[]; lastN?: number } | null>(() => {
    try {
      const value = JSON.parse(sessionStorage.getItem(undoKey) ?? "null") as { disabled?: unknown; lastN?: unknown } | null;
      if (value && ((Array.isArray(value.disabled) && value.disabled.every((x) => typeof x === "string"))
        || (typeof value.lastN === "number" && value.lastN >= 1 && value.lastN <= 20))) {
        return value as { disabled?: string[]; lastN?: number };
      }
    } catch { /* Invalid or unavailable session data is not used as an action. */ }
    return null;
  });
  const setPrevious = (value: { disabled?: string[]; lastN?: number } | null) => {
    try { if (value) sessionStorage.setItem(undoKey,JSON.stringify(value)); else sessionStorage.removeItem(undoKey); } catch { /* in-memory undo remains available */ }
    setPreviousState(value);
  };
  const [showEvidence, setShowEvidence] = useState(false);
  const bound = !!handlers && handlers.targetKey === action.targetKey;

  if (action.type === "set_factors") {
    const allowed = handlers?.availableFactors ?? [];
    const invalid = action.disabledFactors.filter((f) => !allowed.includes(f));
    const valid = bound && !!handlers?.setDisabled && invalid.length === 0;
    const current = [...(handlers?.currentDisabled ?? [])].sort().join("|");
    const applied = !!previous && current === [...action.disabledFactors].sort().join("|");
    const reason = !bound ? "This proposal belongs to a different player, statistic or game and cannot be applied here."
      : invalid.length ? `Rejected: ${invalid.join(", ")} is not an available factor for this projection.` : null;
    return (
      <div className="rounded-md border border-primary/25 bg-primary/5 px-3 py-2 text-[12px] flex flex-wrap items-center gap-2" data-testid={`ai-action-${action.id}`}>
        <div className="flex-1 min-w-[180px]">
          <div className="font-medium">{action.label}</div>
          <div className="text-[11px] text-muted-foreground">
            Proposed factors off: {action.disabledFactors.length ? action.disabledFactors.join(", ") : "none (reset to default)"}. The default projection is never changed.
          </div>
          {reason && <div className="text-[11px] text-amber-200 mt-0.5">{reason}</div>}
        </div>
        {applied && previous ? (
          <button className="btn-o !py-1 !text-[12px]" disabled={!bound || (previous.disabled ?? []).some((k) => !allowed.includes(k))} onClick={() => { handlers?.setDisabled?.(previous.disabled ?? []); setPrevious(null); }} data-testid={`ai-action-undo-${action.id}`}>
            <RotateCcw className="h-3.5 w-3.5" /> Undo
          </button>
        ) : (
          <button className="btn-g !py-1 !text-[12px]" disabled={!valid} onClick={() => { setPrevious({ disabled: [...(handlers?.currentDisabled ?? [])] }); handlers?.setDisabled?.([...action.disabledFactors]); }} data-testid={`ai-action-apply-${action.id}`}>
            Apply
          </button>
        )}
      </div>
    );
  }

  const n = action.lastN;
  const canChart = bound && !!handlers?.setLastN && n !== null && n >= 1 && n <= 20;
  return (
    <div className="rounded-md border border-border bg-background/40 px-3 py-2 text-[12px]" data-testid={`ai-action-${action.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex-1 min-w-[180px]">
          <div className="font-medium">{action.label}</div>
          {!bound && <div className="text-[11px] text-amber-200">This view belongs to a different context and cannot be applied here.</div>}
        </div>
        {canChart && (previous && handlers?.currentLastN === n ? (
          <button className="btn-o !py-1 !text-[12px]" onClick={() => { handlers?.setLastN?.(previous.lastN ?? 8); setPrevious(null); }}><RotateCcw className="h-3.5 w-3.5" /> Undo</button>
        ) : (
          <button className="btn-g !py-1 !text-[12px]" onClick={() => { setPrevious({ lastN: handlers?.currentLastN ?? 8 }); handlers?.setLastN?.(n!); }}>Show last {n} in chart</button>
        ))}
        {evidence.length > 0 && <button className="btn-o !py-1 !text-[12px]" onClick={() => setShowEvidence((v) => !v)} aria-expanded={showEvidence}>{showEvidence ? "Hide" : "Show"} retrieved games</button>}
      </div>
      {showEvidence && (
        <ul className="mt-2 space-y-0.5">
          {evidence.map((e) => <li key={e.id} className="text-[11.5px] flex justify-between gap-3 border-t border-border/40 pt-0.5"><span>{e.label}</span><span className="tnum">{e.display}</span></li>)}
        </ul>
      )}
    </div>
  );
}
