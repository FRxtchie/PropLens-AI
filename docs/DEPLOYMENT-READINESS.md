# Deployment and operational notes

This guide describes the application's deployment architecture and checks. It does not authorize
publishing or re-publishing the website, changing a production database, or enabling paid scheduled
jobs. For the public source-code decision, use [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md).

## Runtime architecture

| Component | Role |
| --- | --- |
| React/Vite application | Browser UI for research, projection, and analysis pages. |
| Express API | Validates requests, reads PostgreSQL, constructs research context, and supervises the inference process. |
| PostgreSQL | Historical and contextual data plus browser-scoped saved research. |
| Python prediction engine | Live deployment uses a private loopback process reading an exported snapshot, not PostgreSQL. Engine source is not included in the public export pending rights review. |
| Snapshot directory | Versioned prediction inputs, validated before activation and subject to a 48-hour freshness guard. |
| nflverse updater | Imports source releases and refreshes the prediction snapshot when explicitly run or scheduled. |

The published site is separate from the local development workflows. Confirm the actual deployment
settings, secrets, database, file persistence, and health checks in Replit before relying on any
deployment-specific assumption.

## Required configuration

See [.env.example](../.env.example) for variable names. The API needs `DATABASE_URL`, `SESSION_SECRET`,
`PORT`, `AI_INTEGRATIONS_OPENAI_API_KEY`, and `AI_INTEGRATIONS_OPENAI_BASE_URL` with the current
startup imports. Prediction requires the trusted model bundle, Python dependencies, and a valid
snapshot in the live deployment. The public source export omits the prediction-engine source pending
rights review and omits the model bundle because its redistribution rights are unverified. Set
`PROPLENS_PREDICTION_DISABLED=1` when running the export without separately authorized assets.
Provider credentials must be server-side and must never be placed in frontend configuration or
committed files.

AI access is public unless `PROPLENS_AI_DISABLED=1`. The defaults are 300 provider calls per UTC day
and 3,000 overall **per API process**, with session/IP rate limits, concurrency limits, context and
token bounds. Its usage ledger is file-backed; multiple API instances do not share a cap. Set
deployment scale and persistence accordingly, and do not describe those limits as a cross-instance
global budget.

Sportsbook refresh remains administrator-authorized and subject to the provider key, monthly cap,
reserve, and development ceiling. Review the current provider agreement before public data
redistribution.

## Data and schema setup

- Install the database schema in the intended environment using the documented Drizzle command.
- Initialize contextual tables with the additive context initialization command.
- Run the documented update/import command to ingest permitted nflverse data. Use `--no-snapshot`
  when the separately authorized prediction engine and model are unavailable. This can download
  large source files and may require time and network access.
- No production database DDL, import, reset, or update should be run without explicit owner
  authorization.
- Keep a fresh, validated snapshot; projections refuse when their freshness guard is exceeded.

## Health and recovery

- `GET /api/healthz` reports API liveness.
- `GET /api/predictions/readiness` reports the Python engine and snapshot readiness.
- The Python service binds to loopback; do not expose its port through public routing.
- A bad snapshot should not replace a validated one. Follow the documented snapshot status and
  rollback commands before changing the active pointer.

## Updates and costs

The in-process update scheduler only runs while an API process is awake. A scheduled deployment can
provide a separate refresh cadence, but it has operating cost and must be created only with owner
approval. Review current Replit deployment settings and provider usage before scheduling updates.
This document does not change an existing schedule or request a new one.
