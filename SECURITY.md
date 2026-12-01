# Security Policy

## Reporting a vulnerability

Report suspected vulnerabilities privately to the project owner rather than in a public issue. Include the affected route or file, a reproduction, and the impact.

## Secrets and public releases

Real values belong in Replit Secrets or an untracked local environment file. `.env.example` lists
variable names without values.

The development repository and its Git history are not a public release: they contain tracked
development-only files and assets with unresolved redistribution rights. Do not publish or push
this repository or reuse its history. The separate sanitized export excludes the original history,
Replit/mockup/release scaffolding, private/provider/model assets, and generated outputs. Its
manifest reports configured credential-pattern checks, reviewed path-only references, and GitHub's
per-file size limit; it cannot establish legal rights or guarantee that all sensitive information
has been found.

## Data and third-party assets

The sanitized export excludes the prediction-engine source pending rights confirmation, the
trained model bundle, local sportsbook tests and cached quotes, private handoff material, database
exports, generated snapshots, Replit/mockup/release scaffolding, and development Git history.
nflverse data requires CC BY 4.0 attribution; see `docs/NFLVERSE-LICENSE.txt`. Sportsbook quotes,
third-party software, and external visual assets retain their own terms and are not covered by the
PropLens MIT license.

## Supported scope

This is an academic research project. It does not accept wagers, process payments, or store personal data beyond a signed, HTTP-only cookie that scopes private saved studies to the browser.
