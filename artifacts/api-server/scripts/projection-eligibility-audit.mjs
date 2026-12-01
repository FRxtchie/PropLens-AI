/**
 * Read-only cross-position API audit. No AI calls, ingestion, provider refreshes or model changes.
 * Run after syncing and activating a snapshot; failures remain explicit in the report.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const base = "http://127.0.0.1:80/api";
const samples = [
  ["Fernando Mendoza","passing_yards"], ["Patrick Mahomes","passing_yards"], ["Josh Allen","passing_yards"],
  ["Baker Mayfield","passing_yards"], ["Bryce Young","passing_yards"],
  ["Jahmyr Gibbs","rushing_yards"], ["Christian McCaffrey","rushing_yards"], ["Saquon Barkley","rushing_yards"],
  ["Bucky Irving","rushing_yards"], ["Chuba Hubbard","rushing_yards"],
  ["Mike Evans","receiving_yards"], ["Amon-Ra St. Brown","receiving_yards"], ["Justin Jefferson","receiving_yards","00-0036322"],
  ["CeeDee Lamb","receiving_yards"], ["Chris Godwin Jr.","receiving_yards"],
  ["Travis Kelce","receiving_yards"], ["George Kittle","receiving_yards"], ["Trey McBride","receiving_yards"],
  ["Cade Otton","receiving_yards"], ["Darren Waller","receiving_yards"],
];
async function request(url, body) {
  const response = await fetch(`${base}${url}`, {
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  return { status: response.status, data: await response.json() };
}
const results = [];
for (const [name, prop, expectedId] of samples) {
  const search = await request(`/nfl/players?search=${encodeURIComponent(name)}`);
  const matches = search.data.filter(p => p.name.toLowerCase() === name.toLowerCase());
  const resolved = expectedId ? matches.filter(p => p.id === expectedId) : matches;
  if (resolved.length !== 1) throw new Error(`${name}: could not resolve the intended GSIS identity uniquely`);
  const player = resolved[0];
  const board = await request(`/predictions/player?id=${encodeURIComponent(player.id)}`);
  const projection = await request("/predictions/project", { playerId: player.id, prop, line: 50.5 });
  if (board.status !== projection.status) throw new Error(`${name}: board/project availability disagrees`);
  if (projection.status === 200 && !Number.isFinite(projection.data.default.projection)) throw new Error(`${name}: non-finite projection`);
  if (projection.status !== 200 && !projection.data.code) throw new Error(`${name}: unexplained failure`);
  results.push({
    name, id: player.id, position: player.position, team: player.team, recordedGames: player.games,
    searchIdentities: matches.map(({ id, position, team }) => ({ id, position, team })),
    boardStatus: board.status, projectionStatus: projection.status, prop,
    code: projection.data.code ?? "OK", reason: projection.data.error ?? null,
    matchup: projection.data.matchup?.gameId ?? null, projection: projection.data.default?.projection ?? null,
    sample: projection.data.sample ?? null, warnings: projection.data.warnings ?? [],
  });
}
const output = {
  at: new Date().toISOString(), readOnly: true, readiness: (await request("/predictions/readiness")).data,
  status: (await request("/nfl/status")).data,
  summary: results.reduce((counts, row) => ({ ...counts, [row.code]: (counts[row.code] ?? 0) + 1 }), {}),
  teams: [...new Set(results.map(row => row.team))].sort(), results,
};
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const outputDir = path.join(root, "generated-artifacts/projection-eligibility");
await mkdir(outputDir, { recursive: true });
await writeFile(path.join(outputDir, "api-audit.json"), JSON.stringify(output, null, 2));
console.log(JSON.stringify({ at: output.at, summary: output.summary, teams: output.teams, results: results.map(({ warnings, sample, ...row }) => row) }, null, 2));
