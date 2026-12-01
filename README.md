# PropLens AI

PropLens AI is an NFL research and projection workbench. It combines historical player and team statistics, six frozen independent player-prop models, an experimental line-anchored scenario, and an AI assistant that explains server-verified evidence.

**Live application:** [https://prop-lens-ai.replit.app](https://prop-lens-ai.replit.app)

> **For research and education, not betting advice.** Projections are uncertain estimates, not guarantees. PropLens does not accept wagers, recommend stakes, or claim demonstrated profitability.

## The problem and the approach

NFL statistics and player-prop estimates are often presented without clear sources, sample sizes, uncertainty, or a way to inspect the context behind them. PropLens puts the inputs and limitations alongside the results: users can explore historical performance, see a separate independent projection, inspect an experimental line-anchored scenario, and request a plain-English explanation of evidence the server supplied.

## Features

- **Player Research:** historical player performance with filters, thresholds, sample sizes, and missing-data disclosure.
- **Team Research:** team offense and defense summaries, season and recent-form views, and transparent rank denominators.
- **Projection Lab:** six frozen markets—rushing yards, rushing attempts, receiving yards, receptions, passing yards, and passing attempts—with a separate independent projection and optional custom scenario.
- **Performance Lab:** reversible, play-by-play-based reconstruction of supported completed games; unreliable adjustments are blocked.
- **AI Research Assistant:** opt-in explanations and bounded read-only research tools. Every numeric claim is checked against backend evidence.
- **Sources and How It Works:** methodology, data provenance, attribution, and known limitations.

Best Bets and Parlay Builder are not part of the current application interface. Sportsbook refresh remains an administrator-authorized operation; cached quotes are not bundled in the public source release.

## Methodology at a glance

The **independent projection** comes from the supplied, frozen `holdout-v1` model bundle. Its six markets are trained, calibrated, and held out as documented in [docs/METHODOLOGY.md](docs/METHODOLOGY.md). The model is not retrained by the application. The independent model's interval and probabilities are not transferred to a custom scenario.

The **experimental sportsbook-anchored scenario** starts from the user's selected line and adds available player-specific paired adjustments across eight factor groups. With every factor disabled it equals the selected line. This is exploratory, has no calibrated probability, and is not evidence of an edge: the market may already reflect the same information. Manual values are not sportsbook quotes; cached provider quotes retain their source and timestamp.

The AI assistant receives bounded, server-built context and may use only fixed research tools. The server validates numeric claims and evidence references, allows one corrective rewrite, and otherwise withholds an unverified answer. It does not create a projection or fetch sportsbook data. Its default provider-call caps are 300 per UTC day and 3,000 overall **per API process**; see [docs/AI-PUBLIC-ACCESS.md](docs/AI-PUBLIC-ACCESS.md). On multi-instance deployments those file-ledger limits are per instance, not a shared global cap.

## Architecture and technology

This is a pnpm workspace monorepo using Node.js 24, TypeScript, React, Vite, and PostgreSQL.
Development tools and libraries include Express 5, Drizzle ORM, Zod, OpenAPI, Orval, Recharts, and
the Python scientific stack listed in `prediction-service/engine/requirements.txt`.

```text
artifacts/proplens/       React + Vite browser application
artifacts/api-server/     Express API, research logic, ingestion and supervision
lib/api-spec/             OpenAPI contract and generated client/schema packages
lib/db/                   Drizzle schema and PostgreSQL access
prediction-service/       inference documentation and Python dependency list
docs/                     Data attribution, methodology and operating guidance
```

The published application uses a Python inference process on loopback. Its source and trained model
bundle are **not included in this GitHub export**: source ownership/redistribution has not been
confirmed, and model-file redistribution rights are unknown. The public code alone cannot reproduce
the site's projections. The licensed source data can be downloaded separately as described below.
The production engine reads a versioned snapshot, not PostgreSQL; provider credentials and model
files remain server-side.

## Data and attribution

NFL data is sourced from [nflverse](https://github.com/nflverse/nflverse-data) and its contributors. The applicable nflverse datasets are attributed under **CC BY 4.0**; see [docs/DATA-SOURCES.md](docs/DATA-SOURCES.md) and [docs/NFLVERSE-LICENSE.txt](docs/NFLVERSE-LICENSE.txt). Data is not included as a full production database export.

Sportsbook data comes from EndzoneAPI and is governed by its own terms. It is not covered by the MIT license and raw/bulk quotes are excluded from the public source package. Team and league marks are not claimed as PropLens property; the application references external image assets descriptively.

### Recreating data and obtaining the prediction engine

- **NFL data:** the updater retrieves eligible releases from nflverse; see
  [docs/DATA-SOURCES.md](docs/DATA-SOURCES.md) for attribution and the root setup commands. The
  public export includes no production database, private snapshot, or generated cache.
- **Prediction engine source:** omitted until the project owner confirms it may be redistributed.
  It cannot be reconstructed from the published repository; request a rights-cleared copy from the
  project owner if available.
- **Trained model:** the `.joblib` bundle is omitted because redistribution rights are unverified.
  It is not reproducible from this repository. Use only a trusted copy supplied through an
  authorized channel, if the model owner permits it. Do not load an untrusted joblib/pickle file.
- **Sportsbook quotes:** not included and not recreated by this repository; access and any use are
  subject to the provider's current terms.

## Run locally

You will need Node.js 24, pnpm, and PostgreSQL for the included research application. Python 3.13,
the prediction-engine source, and the model bundle are not included in this export. Run research
without projections by setting `PROPLENS_PREDICTION_DISABLED=1`. Projections require rights-cleared
engine source and a trusted model bundle provided separately by their owner; neither is recreated
by this repository.

1. Clone the **sanitized source export** described in [docs/RELEASE-CHECKLIST.md](docs/RELEASE-CHECKLIST.md), not this development repository's Git history.
2. Install workspace dependencies and prepare local environment variables:

   ```bash
   pnpm install
   cp .env.example .env  # template only; load values through your shell or environment manager
   ```

3. Set `DATABASE_URL`, `SESSION_SECRET`, `AI_INTEGRATIONS_OPENAI_API_KEY`, and
   `AI_INTEGRATIONS_OPENAI_BASE_URL` in your local environment. The current API imports the AI
   integration at startup, so both AI variables are required even when the AI kill switch is set.
   Use the Replit AI Integration or a compatible authorized endpoint. Also set
   `PROPLENS_PREDICTION_DISABLED=1`; the export has no prediction engine or model. Add the sportsbook
   key only if you have authorized provider access.
4. Choose writable data/cache locations; for example:

   ```bash
   export PROPLENS_DATA_DIR="$HOME/.local/share/proplens/context"
   export PROPLENS_PERFORMANCE_DIR="$HOME/.local/share/proplens/performance"
   export PROPLENS_ROSTER_CSV_DIR="$HOME/.local/share/proplens/roster-csv"
   export PROPLENS_CONTEXT_CACHE="$HOME/.cache/proplens/nflverse-context"
   export PROPLENS_SNAPSHOT_ROOT="$HOME/.local/share/proplens/snapshots"
   ```

5. Create the development schema and import historical data:

   ```bash
   pnpm --filter @workspace/db run push
   pnpm --filter @workspace/api-server run build
   pnpm --filter @workspace/api-server run import:context:init
   pnpm --filter @workspace/api-server run update:dev -- --all-seasons --no-snapshot
   ```

   The public export does not include the private development handoff. The initial update downloads
   source data and can take time. This recreates eligible nflverse-derived datasets, not the
   production database or private prediction snapshot. The updater may need to run with prediction
   disabled because the engine and model are not part of this export.
6. Start the API and web app in separate terminals:

   ```bash
   pnpm --filter @workspace/api-server run dev
   pnpm --filter @workspace/proplens run dev
   ```

Use the commands from your local shell rather than committing `.env`. Required and optional variable **names** are listed in [.env.example](.env.example); no secret values belong in Git.

## Environment variables

| Names | Purpose |
| --- | --- |
| `DATABASE_URL`, `SESSION_SECRET`, `PORT` | API database connection, browser-scoped saved-study signing, and API port |
| `AI_INTEGRATIONS_OPENAI_API_KEY`, `AI_INTEGRATIONS_OPENAI_BASE_URL` | Required when starting the current API process; server-side Replit AI Integration connection |
| `PROPLENS_AI_DISABLED`, `PROPLENS_AI_DAILY_REQUEST_LIMIT`, `PROPLENS_AI_TOTAL_REQUEST_LIMIT` | AI kill switch and provider-call ceilings |
| `ENDZONEAPI_API_KEY`, `PROPLENS_SPORTSBOOK_ADMIN_KEY` | Optional provider credential and server-side refresh authorization |
| `PROPLENS_SPORTSBOOK_MONTHLY_CAP`, `PROPLENS_SPORTSBOOK_RESERVE`, `PROPLENS_SPORTSBOOK_DEV_CEILING` | Existing sportsbook spending guardrails |
| `NFLVERSE_SYNC_INTERVAL_HOURS`, `NFLVERSE_SYNC_DISABLED`, `PROPLENS_UPDATE_DISABLED`, `PROPLENS_CORRECTION_WEEKDAY` | Data-update behavior |
| `PROPLENS_PREDICTION_DISABLED`, `PROPLENS_PYTHON`, `PROPLENS_ENGINE_ENTRY`, `PROPLENS_PREDICTION_PORT`, `PROPLENS_SNAPSHOT_ROOT` | Python engine and snapshot configuration |
| `PROPLENS_DATA_DIR`, `PROPLENS_PERFORMANCE_DIR`, `PROPLENS_ROSTER_CSV_DIR`, `PROPLENS_CONTEXT_CACHE` | Local data, performance-ledger, roster staging, and cache directories; set these when the private development handoff is absent |
| `GITHUB_TOKEN` | Optional GitHub release-metadata rate-limit increase for data synchronization |

The `.env.example` file lists additional optional settings. Put real values in Replit Secrets or a local, untracked environment file.

## Tests and checks

```bash
pnpm run typecheck
pnpm --filter @workspace/api-server run test
pnpm run test:ui-data
pnpm --filter @workspace/proplens run build
```

The Python engine and its replay tests are not included pending source-rights review. Prediction
parity tests also require the separately authorized model and snapshot; see
[prediction-service/README.md](prediction-service/README.md).

## Known limitations and responsible use

- Model output is limited to supported positions, markets, fixtures, and a fresh validated snapshot; unavailable or stale inputs are refused rather than fabricated.
- Custom line-anchored scenarios are experimental, have no calibrated probabilities, and may double-count information already reflected in a market line.
- Historical hit rates describe completed appearances against the selected threshold; they are not future probabilities and do not necessarily use each game's historical quote.
- Context coverage and source timestamps vary. Missing data is disclosed and is not treated as zero or as proof of player health.
- The AI assistant can make mistakes despite numeric evidence checks. It is bounded, does not make wagers, and should not be used as medical or financial advice.
- Sportsbook data is limited, proprietary, and subject to provider terms. Do not redistribute raw quotes or cached datasets.

## Course project and team

PropLens AI was developed for **ENTI 333 — Generative AI and Prompting** at the **University of
Calgary**, taught by **Dr. Mohammad Keyhani**.

Team members:

- Fynn Ritchie
- Cooper King
- Tanner Gorrell
- Jack Angus
- Connor Cunningham
- Owen Sykes

## License

The MIT License is approved for original PropLens source code owned by the team. It does not grant
rights to third-party data, the omitted prediction-engine source or model, sportsbook quotes,
dependencies, team marks, external images, or other material owned by others. nflverse data remains
under CC BY 4.0 with attribution. See [LICENSE](LICENSE) and [docs/DATA-SOURCES.md](docs/DATA-SOURCES.md).
