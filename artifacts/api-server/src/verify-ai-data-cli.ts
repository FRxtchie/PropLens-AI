/**
 * Read-only verification of the actual AI tool dispatcher, without any AI/provider calls.
 * No source rows or private datasets are printed: only sample summaries and verification results.
 */
import assert from "node:assert/strict";
import { db, pool } from "@workspace/db";
import { executeTool } from "./lib/ai/tools";
import { EvidenceBook } from "./lib/ai/evidence";
import type { RunContext } from "./lib/ai/context";
import type { AiAction } from "./lib/ai/types";
void db;

const base = { playerId: "00-0033537",prop: "passing_yards",line: 200.25 };
const calls: [string,unknown][] = [
  ["search_players",{ search: "Watson" }],
  ["get_player_stats",{ ...base,filters: { season: 2026,lastN: 5 } }],
  ["get_game_log",{ ...base,filters: { lastN: 5 } }],
  ["compare_home_away",{ ...base,filters: { season: 2026 } }],
  ["filter_historical_games",{ ...base,filters: { season: 2026,oppDefenseTier: "top10" } }],
  ["compare_players",{ playerIds: ["00-0033537","00-0036389"],prop: "passing_yards",line: 200.25,filters: { season: 2026 } }],
  ["get_team_stats",{ team: "LV",season: 2026 }],
  ["get_injury_reports",{ playerId: base.playerId }],
  ["get_weather_context",{ gameId: "2026_12_LV_CLE" }],
  ["get_depth_workload",{ playerId: base.playerId,season: 2026 }],
  ["get_cached_lines",{ playerId: base.playerId,prop: base.prop,gameId: "2026_12_LV_CLE" }],
  ["get_historical_hit_rates",{ ...base,filters: { season: 2026 } }],
  ["get_model_reliability",{ prop: "passing_yards",cohort: "rookie" }],
  ["explain_performance_lab",{ ...base,season: 2026,removeLongest: 1,excludeOvertime: true }],
  ["raw_sql",{ sql: "SELECT secrets" }],
];
try {
  for (const [name,args] of calls) {
    // Different tools receive independent bounded evidence books, just as their raw adapters are tested.
    const context: RunContext = {
      input: { kind: "research",researchSettings: { playerId: base.playerId,stat: base.prop,line: base.line } },
      key: "read-only-verification",cacheStamp: "",targetKey: "",projection: null,book: new EvidenceBook(),
    };
    const actions: AiAction[] = [];
    const result = await executeTool(name,args,{ context,question: "Read-only developer verification",actions });
    assert.equal(result.status,name === "raw_sql" ? "invalid" : "ok",`${name} failed the actual data-adapter verification`);
    assert.equal(actions.length,0);
    const summary = context.book.items.filter((e) => /\.summary\.(sampleSize|average|hitRate|over|under|pushes)$|\.unavailable$/.test(e.label));
    process.stdout.write(`${JSON.stringify({ tool: name,status: result.status,evidenceRecords: result.evidenceIds.length,summary })}\n`);
  }
} finally { await pool.end(); }
