# Deployment Configuration

PropLens AI is published at [prop-lens-ai.replit.app](https://prop-lens-ai.replit.app). This
document describes the current application architecture and the configuration needed to operate a
deployment. It does not authorize a new deployment, re-publication, database changes, a scheduled
job, or provider-credit use.

## Components

| Component | Runtime and role | Health/readiness |
| --- | --- | --- |
| Frontend | React/Vite static build under `artifacts/proplens` | Browser loads the research pages and calls the API under `/api`. |
| API | Express 5 on Node.js 24, started from `artifacts/api-server/dist/index.mjs` | `GET /api/healthz` |
| Prediction engine | The live deployment uses a Python 3.13 child process on loopback only; its source is omitted from the public export pending rights review. | `GET /api/predictions/readiness` through the API; engine `/health` remains private |
| Database | PostgreSQL through `DATABASE_URL` | Connection is checked by the API |
| Prediction snapshots | Versioned filesystem export read by Python, not by the browser | Readiness reports active snapshot and freshness |

The API starts and supervises the prediction engine. The engine does not query PostgreSQL. The
browser does not receive database/provider credentials or the model bundle.

## Environment variables

See [.env.example](../.env.example) for names. The current API startup requires
`DATABASE_URL`, `SESSION_SECRET`, `PORT`, `AI_INTEGRATIONS_OPENAI_API_KEY`, and
`AI_INTEGRATIONS_OPENAI_BASE_URL`. The AI integration variables are checked at module load even if
`PROPLENS_AI_DISABLED=1`; use the Replit AI Integration or another authorized compatible endpoint.

Prediction operation also requires rights-cleared engine source, the trusted model bundle, Python
interpreter/dependencies, and a valid snapshot. The engine source is omitted pending authorship
review; the bundle is excluded because redistribution rights have not been established. A public
source checkout must set `PROPLENS_PREDICTION_DISABLED=1` unless it supplies authorized engine/model
assets. Set secrets in Replit Secrets, never in frontend build variables or committed files.

Other optional values cover sportsbook credentials/limits, data sync behavior, filesystem paths,
and Python startup bounds; see the environment table in the root README and `.env.example`.
When using the sanitized source export, explicitly set `PROPLENS_DATA_DIR`,
`PROPLENS_PERFORMANCE_DIR`, `PROPLENS_ROSTER_CSV_DIR`, `PROPLENS_CONTEXT_CACHE`, and
`PROPLENS_SNAPSHOT_ROOT` to writable deployment locations; the private workspace defaults are not
part of the public source export.

## AI and sportsbook controls

The assistant is public unless the server kill switch `PROPLENS_AI_DISABLED=1` is set. Its defaults
are 300 provider calls per UTC day and 3,000 overall **per API process**, with 6 requests per minute
per browser session and per IP, a concurrency ceiling of 8, bounded conversation history, 1,400
output tokens, and at most 3 tool calls. The ledger is file-backed. Multiple API instances do not
share these counters, so they are not a deployment-wide cap.

Sportsbook refresh remains administrator-authorized and bounded by its existing ledger, reserve,
and caps. Review current provider terms before redistributing any quote data. Neither AI nor
sportsbook credentials belong in the frontend.

## Database and data initialization

- Install dependencies and initialize the development schema with the commands in the root README.
- Database schema changes are not run automatically at API startup.
- Context initialization uses additive, idempotent table setup.
- Run the updater only in the intended environment and with explicit authorization. It downloads
  source data, writes database records, and may generate/activate a new snapshot.
- A fresh export time alone does not prove every upstream dataset is current.
- Keep a validated snapshot within its 48-hour freshness guard; the API refuses stale projections.

## Build and run

```bash
pnpm install
pnpm run typecheck
pnpm --filter @workspace/api-server run build:production
env -u PORT -u BASE_PATH pnpm --filter @workspace/proplens run build
```

The API process starts from `artifacts/api-server/dist/index.mjs` and reads `PORT`. The managed
workflows provide local ports during development. Use the Replit deployment configuration for
published routing; do not expose the Python loopback port.

## Monitoring and recovery

- `GET /api/healthz` checks API liveness.
- `GET /api/predictions/readiness` reports engine and snapshot readiness.
- Update/import failures should preserve the last validated data; inspect the stage report before
  retrying.
- Use the documented snapshot status and rollback commands when a newly activated snapshot fails
  validation. Do not overwrite or delete production data as a troubleshooting shortcut.

## Updates and operating costs

An in-process scheduler only runs while its API instance is awake. A scheduled deployment can run
updates independently but may incur cost and requires owner approval. Verify actual production
settings before assuming a schedule is active. This guide does not create or change one.
