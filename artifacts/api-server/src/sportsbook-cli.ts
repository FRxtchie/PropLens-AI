/**
 * Sportsbook operator CLI.
 *
 * This is the only place a live provider call can be started by a person rather than by an API
 * request, and a live call has to be named explicitly with --authorized. Running any refresh without
 * that flag prints what the call would cost and changes nothing, so the development credit ceiling
 * cannot be crossed by accident.
 *
 *   pnpm --filter @workspace/api-server run sportsbook -- --status
 *   pnpm --filter @workspace/api-server run sportsbook -- --refresh-props --game 2026_12_BUF_PHI --estimate-only
 *   pnpm --filter @workspace/api-server run sportsbook -- --refresh-props --game 2026_12_BUF_PHI --authorized
 */
import { pool } from "@workspace/db";
import { clearBlock, ensureSportsbookSchema, recordProviderBalance } from "./lib/sportsbook/budget";
import { refreshGameOdds, refreshGameProps, refreshPlayerHistory } from "./lib/sportsbook/refresh";
import { getBudgetStatus, recentRequests } from "./lib/sportsbook/views";

const argv = process.argv.slice(2);
const takesValue = ["--game", "--player", "--prop", "--limit", "--note", "--balance", "--from", "--to", "--bookmaker", "--kickoff", "--snapshot"];
const flag = (name: string): boolean => argv.includes("--" + name);
const value = (name: string): string | null => {
  const i = argv.indexOf("--" + name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1]! : null;
};
const positional = (): string[] => {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      if (takesValue.includes(a)) i += 1;
      continue;
    }
    out.push(a);
  }
  return out;
};

const print = (label: string, payload: unknown): void => {
  console.log("");
  console.log("=== " + label + " ===");
  console.log(JSON.stringify(payload, null, 2));
};

async function main(): Promise<void> {
  if (flag("init-schema")) {
    await ensureSportsbookSchema();
    print("Schema", { ok: true, note: "Additive sportsbook tables created or already present." });
    return;
  }
  const authorized = flag("authorized");
  const estimateOnly = flag("estimate-only") || !authorized;
  const args = positional();

  if (argv.length === 0 || flag("status")) {
    print("Credit ledger", await getBudgetStatus("owner"));
    print("Recent provider requests", await recentRequests(10));
    if (args.length === 0 && !authorized) console.log("Refreshes without --authorized are estimates only.");
    return;
  }
  if (flag("clear-block")) {
    print("Credit ledger", await clearBlock(value("note") ?? "Cleared from the sportsbook CLI."));
    return;
  }
  if (value("balance") !== null) {
    print("Credit ledger", await recordProviderBalance(Number(value("balance"))));
    return;
  }
  if (flag("refresh-props")) {
    const gameId = value("game") ?? args[0];
    if (!gameId) throw new Error("--refresh-props needs a game id: --game 2026_12_BUF_PHI");
    print("Prop lines", await refreshGameProps(gameId, {
      estimateOnly,
      snapshotType: value("snapshot") === "opening" ? "opening" : "closing",
      bookmaker: value("bookmaker") ?? undefined,
      kickoff: value("kickoff"),
    }));
    return;
  }
  if (flag("refresh-odds")) {
    const gameId = value("game") ?? args[0];
    if (!gameId) throw new Error("--refresh-odds needs a game id");
    print("Game market", await refreshGameOdds(gameId, { estimateOnly }));
    return;
  }
  if (flag("history")) {
    const playerId = value("player") ?? args[0];
    const prop = value("prop") ?? args[1];
    if (!playerId || !prop) throw new Error("--history needs a GSIS player id and a statistic: --player 00-0038452 --prop receiving_yards");
    print("Prop history", await refreshPlayerHistory(playerId, prop, {
      estimateOnly,
      limit: value("limit") ? Number(value("limit")) : undefined,
      fromDate: value("from"),
      toDate: value("to"),
      bookmaker: value("bookmaker") ?? undefined,
    }));
    return;
  }
  throw new Error("Unknown command. Use --status, --refresh-props, --refresh-odds, --history, --clear-block or --balance.");
}

main()
  .then(async () => { await pool.end(); })
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await pool.end().catch(() => undefined);
    process.exitCode = 1;
  });
