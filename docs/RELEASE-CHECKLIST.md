# Public GitHub Release Checklist

This is a preparation guide, not authorization to create a repository or push. The MIT license is
approved for original PropLens source code owned by the team. Do not publish the development
repository or reuse its Git history.

## Export and exclusions

Build the export from the development workspace, not from a clone of the export. The local
`scripts/build-release.mjs` tool is intentionally omitted from the public ZIP.

```bash
node scripts/build-release.mjs --out=generated-artifacts/github-release/proplens-ai-final
```

Review the generated `RELEASE-MANIFEST.txt` and file list. The allow-list excludes Git history,
Replit and mockup development scaffolding, local release tooling, build outputs, environment
secrets, database exports, private snapshots, provider quote/test files, the prediction-engine
implementation, the trained model, and row-level model/replay artifacts. It retains source tests
and one openly licensed nflverse test fixture with CC BY 4.0 attribution.

The README identifies the live website, team, course, instructor, MIT scope, and how permitted
nflverse data can be downloaded again. It also states that the prediction-engine source and model
are absent and cannot be recreated from the public source. Obtain them separately only if their
owners provide rights-cleared copies.

## Reviewed path-only references

The scanner previously reported five path-only matches in four files. They were reviewed and are
classified in the generated manifest, not treated as unresolved warnings:

- `.gitignore` has two ignore patterns that protect local-only directories. Ignore rules do not
  mean those directories or their contents are included.
- `artifacts/api-server/src/import-context-cli.ts` and
  `artifacts/api-server/src/lib/update/scheduled.ts` contain fallback path strings only. The README
  explains how to use the supported CLI/environment overrides; no local directory contents are
  copied.
- `artifacts/api-server/src/lib/performance/engine.test.ts` checks for the included CC BY 4.0
  nflverse test fixture first. The old local path is only a fallback if that fixture is absent.

The archive includes none of the referenced private-directory contents.

## Rights and attribution still requiring review

- The MIT license does not cover nflverse data; retain its CC BY 4.0 attribution and license text.
- The prediction-engine source is omitted until its authorship/redistribution rights are confirmed.
- The trained model bundle is omitted because redistribution rights have not been established. It
  cannot be recreated from this repository.
- EndzoneAPI terms may restrict provider access, quote storage, display, or redistribution. No
  credentials or quote cache is included; confirm current terms before publishing or using the API.
- Team/league marks and externally referenced player images are not claimed as PropLens property.
  They are referenced externally rather than bundled; confirm permitted use for any future assets.
- Third-party software dependencies retain their own licenses. The ZIP contains dependency
  manifests/lockfiles, not installed package binaries; retain required notices when redistributing
  built products.

## Final owner action

1. Review the ZIP and manifest.
2. Confirm that every included source file is owned by the team or separately licensed. If any
   included file is not, remove it or obtain permission before publication.
3. Confirm EndzoneAPI and external-image usage terms for the intended publication.
4. Create a new empty GitHub repository and push only the approved ZIP contents as a fresh initial
   commit. This document does not authorize that action.

The published website is separate. This checklist does not authorize publishing or re-publishing
the website, changing its database, scheduling jobs, or spending provider credits.
