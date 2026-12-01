# Public AI Research Assistant Access

The assistant is public to every visitor; it no longer uses a demonstration access code.

## How access works now

The conversational assistant is metered, public, and interprets numbers the server already computed.

1. Any browser (including anonymous visitors) may use the assistant; no access code or login is
   required. The API automatically issues its ordinary signed browser-session cookie, used to scope
   saved studies and conversations.
2. `GET /api/ai/status` reports `enabled: true` unless the server-side kill switch is set. It also
   reports `requestsToday`, `requestsPerDay` and `requestsRemainingToday`.
3. `PROPLENS_DEMO_ACCESS_CODE` is no longer read by any code path and may be deleted.

## What stays constrained

- **Per-process usage cap** — the assistant stops generating explanations once this API process's daily
  provider-call ceiling (`PROPLENS_AI_DAILY_REQUEST_LIMIT`, default 300) or overall ceiling
  (`PROPLENS_AI_TOTAL_REQUEST_LIMIT`, default 3000) is reached, and says so in plain language. The
  counters are stored in a server-side file and written through one queue, so simultaneous
  requests handled by the same process cannot each pass the cap. The counter is not shared between
  multiple API instances; a multi-instance deployment can therefore exceed these values.
- **Per-session and per-IP rate limiting** — a `RequestLimiter` allows 6 requests per minute per
  browser session and per IP, independently of the per-process daily/overall caps.
- **Concurrency cap** — at most 8 provider calls are in flight at once.
- **Token and scope caps** — bounded history (8 messages), output-token (1400) and tool-call (3)
  ceilings; the assistant is read-only and can only call the fixed research tools.
- **No automatic retries** — a failed provider call is charged as an attempt and never repeated.
  The single evidence-correction rewrite is charged through the same reservation.
- **Kill switch** — `PROPLENS_AI_DISABLED=1` disables the assistant entirely without a code change.
- **Credentials stay server-side** — the provider key and base URL are read only by the API process.

## Configuration

```
PROPLENS_AI_DISABLED=                                  # assistant available (default)
PROPLENS_AI_DAILY_REQUEST_LIMIT=300                    # per-process provider calls per UTC day
PROPLENS_AI_TOTAL_REQUEST_LIMIT=3000                   # provider calls per API process lifetime
```

Set `PROPLENS_AI_DISABLED=1` to close the assistant without a code change.

## Not enabled by this document

No allowance increase, no `usage.json` reset, no provider fetch and no credit spent by this change.
