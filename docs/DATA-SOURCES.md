# Data sources, attribution, and redistribution

This page identifies the sources used by the current application and separates application code
licensing from data and third-party asset rights. It is not legal advice; verify current terms before
redistributing any source data or making commercial use.

## NFL statistics and context: nflverse

- **Source:** [nflverse-data](https://github.com/nflverse/nflverse-data) releases and the datasets
  identified by the ingestion code.
- **Attribution:** “Statistics provided by nflverse and its contributors, licensed under CC BY 4.0.
  Changes were made. No endorsement is implied.”
- **License:** Creative Commons Attribution 4.0 International (CC BY 4.0), subject to the terms and
  attribution for the specific dataset. The full license text is included in
  [NFLVERSE-LICENSE.txt](NFLVERSE-LICENSE.txt).
- **Data used:** schedules and results, player/team game statistics, rosters, and supported
  contextual releases such as injury reports, depth charts, snap counts, and play-by-play. File
  availability varies by season and source release.
- **Coverage:** the application is designed to ingest seasons beginning in 2020 and to keep regular
  season and postseason data distinguishable. The locally published database is not part of the
  public source export.

PropLens stores reported source values without treating missing values as zero. Joins use source
player/game identifiers where available. The application computes summaries, records, rankings,
filters, research comparisons, and supported play-by-play reconstructions. These are derived
application results; they do not change the source's license or attribution obligations.

### Reproducibility and data distribution

Use the documented sync/import commands to obtain data from the upstream release sources. Do not
commit production database exports, private snapshots, or generated caches. A small compressed
play-by-play fixture is retained for tests; its nflverse attribution is covered above. If you copy or
redistribute any additional data, independently confirm that the specific source file is licensed
for that use and retain its required notices.

## Sportsbook lines: EndzoneAPI

Sportsbook information is obtained through EndzoneAPI and is separate from nflverse. Provider
credentials are server-side only. The application displays a line only when the selected quote and
its source/timestamp are available; it does not substitute a game spread for a player prop or invent
a quote. Refresh is administrator-authorized and subject to the existing usage ledger, reserve, and
spending guardrails.

Sportsbook quotes, account data, and cached quote collections are **not covered by the MIT license**
and are excluded from the proposed public source export. The provider's terms may restrict storage,
display, and redistribution. Review the current provider agreement and account-specific terms before
public release or any reuse; this repository does not grant permission to redistribute raw or bulk
quotes. No quote database or production export is included.

Historical quote coverage is limited and does not establish a validated sportsbook-anchored model.
The line-anchored scenario is experimental and must not be described as a proven advantage.

## Weather

Weather records and dormant collection code may be present in the development history, but current
weather controls, forecasts, active AI weather research, and weather adjustments are not part of the
active product. Retained historical weather is not evidence of a current forecast or a validated
projection factor. If such data is separately redistributed, review the source's license and
attribution for that dataset first.

## Third-party software and visual assets

- JavaScript and Python dependencies retain their own licenses; `pnpm-lock.yaml` and
  `prediction-service/engine/requirements.txt` record package versions.
- The Python prediction-engine source and trained model are not included in the public export.
  Engine-source ownership is not confirmed; the model's redistribution rights are unverified. Obtain
  rights-cleared copies from their owners if available. Neither can be reconstructed from this repo.
- Team names and marks are third-party identifiers. Some images are referenced from an external
  ESPN CDN; they are not included as original PropLens assets, and this project does not claim a
  license to redistribute them.
- The MIT license does not apply to the prediction engine, model file, third-party data, quotes,
  software, team marks, or images.

## Ownership and release checks

The root MIT license is approved for original PropLens source code owned by the team. Before
publication, verify that all included code is team-owned, confirm current provider and third-party
asset terms, and ensure the exported repository contains no private datasets or credentials. See
[RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md).
