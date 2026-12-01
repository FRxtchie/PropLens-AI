# Prediction service and omitted assets

The live application uses a Python inference process on loopback, backed by a versioned data
snapshot and a frozen model bundle. The API supervises that process; the browser does not connect
to it or to PostgreSQL directly.

## What the public source export contains

The export includes this guide, the engine's dependency list, and documentation only. It omits the
Python inference implementation because its ownership and redistribution rights have not been
confirmed. It also omits the trained `proplens_holdout_v1_models.joblib` bundle because its rights
are unverified, along with private snapshots and row-level model/replay artifacts.

The public source therefore does **not** include a runnable prediction engine and cannot reproduce
the six independent projections or the line-anchored scenario. The missing source and model cannot
be recreated from this repository. Obtain a rights-cleared engine and trusted model separately from
their owner, if authorized. Do not use an untrusted joblib/pickle file.

The root [MIT License](../LICENSE) covers only original PropLens code owned by the team. It grants
no rights to the omitted engine, model, data, quotes, dependencies, team marks, or images.

## Data and snapshots

The API exports eligible database tables to a versioned snapshot for the private inference process.
Neither the production database nor a prediction snapshot is included. The public source's data
instructions describe how to fetch eligible nflverse releases under CC BY 4.0; those sources can
recreate the licensed historical research tables, not the production database or private model
inputs.

Prediction readiness uses a 48-hour snapshot freshness guard. A new export timestamp alone does not
prove each upstream source is current; check source status as well. Data imports and production
database changes require the appropriate owner authorization.

## Configuration reference

These names document the live service; they do not make an engine or model available in the public
source export.

| Variable | Purpose |
| --- | --- |
| `PROPLENS_PREDICTION_DISABLED` | Set to `1` when running the public source without an authorized engine. |
| `PROPLENS_PYTHON` | Python interpreter used by an authorized engine. |
| `PROPLENS_PYTHONPATH`, `PROPLENS_ENGINE_DEPS_DIR` | Optional locations for staged Python dependencies. |
| `PROPLENS_ENGINE_ENTRY` | Authorized Python process entry point. |
| `PROPLENS_PREDICTION_PORT` | Private loopback port; do not expose it publicly. |
| `PROPLENS_SNAPSHOT_ROOT` | Location for generated versioned snapshots. |
| `PROPLENS_SNAPSHOT_BOOTSTRAP` | Set to `0` to disable first-snapshot export at startup. |
| `PROPLENS_PREDICTION_TIMEOUT_MS` | Per-request timeout. |
| `PROPLENS_PREDICTION_STARTUP_MS`, `PROPLENS_PREDICTION_STARTUP_CEILING_MS` | Engine startup warning and maximum wait bounds. |

`engine/requirements.txt` records the Python dependency versions associated with the omitted
implementation. Do not install or treat the requirements list as proof that the source/model may be
redistributed.

## Verification limits

The public source includes API tests and the openly licensed nflverse test fixture described in
[docs/DATA-SOURCES.md](../docs/DATA-SOURCES.md). Python engine/replay tests are omitted with the
engine source. The live service's model-parity tests require separately authorized source, model,
and snapshot assets. Prior test parity is not evidence of future predictive performance.
