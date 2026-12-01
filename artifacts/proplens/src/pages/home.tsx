import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Info, Layers, UserRound, X } from "lucide-react";
import {
  analyzeResearch, getGetPlayerPredictionsQueryKey, getGetPlayerProfileQueryKey, getGetSportsbookPropQueryKey, getGetWeekQueryKey, projectProp, useGetPlayerPredictions, useGetPlayerProfile, useGetSportsbookProp, useGetWeek,
  type PlayerSummary, type PredictionProp, type WeekGame,
} from "@workspace/api-client-react";
import { PlayerPicker } from "@/components/player-picker";
import { WeekCarousel } from "@/components/week-carousel";
import { FactorList, ProjectionOverview, RecentForm } from "@/components/projection";
import { SportsbookPanel } from "@/components/sportsbook-panel";
import { fmt } from "@/lib/projection-format";
import { useParlay } from "@/lib/parlay-context";
import { AiResearchPanel } from "@/components/ai-research-panel";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** The server's own wording is used for refusals, so the reason a projection is unavailable is never invented. */
function readError(e: unknown) {
  const err = e as { status?: number; data?: { error?: string }; message?: string };
  const status = err?.status ?? null;
  const message = err?.data?.error ?? err?.message ?? "The prediction service did not respond.";
  const fallback =
    status === 503 ? "The prediction service is unavailable right now. Historical research pages still work."
    : status === 404 ? "That player is not in the database, or has no recorded game statistics."
    : status === 409 ? "There is no upcoming game to project for this player."
    : "Something went wrong while building this projection.";
  return { status, message: message && message !== "" ? message : fallback };
}

/**
 * The engine answers 503 with code STARTING while it is still loading after the site wakes up.
 * Those requests are retried for a few minutes; every other failure is shown at once.
 */
const ENGINE_STARTING_RETRIES = 12;
function isEngineStarting(e: unknown) {
  const err = e as { status?: number; data?: { code?: string } };
  return err?.status === 503 && err?.data?.code === "STARTING";
}
const retryWhileEngineStarts = (failureCount: number, error: unknown) => isEngineStarting(error) && failureCount < ENGINE_STARTING_RETRIES;
const engineRetryDelay = () => 4_000;

function Headshot({ src, name, size = 64 }: { src: string | null | undefined; name: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  const initials = name.split(" ").map((p) => p[0]).filter(Boolean).slice(0, 2).join("");
  return src && !failed ? (
    <img src={src} alt={`${name} headshot`} width={size} height={size} className="rounded-lg object-cover bg-muted shrink-0" style={{ width: size, height: size }} loading="lazy" onError={() => setFailed(true)} data-testid="img-player-headshot" />
  ) : (
    <div className="rounded-lg bg-muted grid place-items-center text-muted-foreground shrink-0" style={{ width: size, height: size }} data-testid="headshot-fallback">
      <span className="font-display font-bold" style={{ fontSize: size / 2.6 }}>{initials || <UserRound className="h-5 w-5" />}</span>
    </div>
  );
}

export default function Home() {
  const { projectionIntent, consumeProjectionIntent, openProjection } = useParlay();
  const [player, setPlayer] = useState<PlayerSummary | null>(null);
  const [prop, setProp] = useState<PredictionProp | null>(null);
  const [lineInput, setLineInput] = useState("");
  const [selectedQuote, setSelectedQuote] = useState<{ bookmaker: string; label: string; capturedAt: string } | null>(null);
  const enterLine = (value: string) => { setSelectedQuote(null); setLineInput(value); };
  const [disabled, setDisabled] = useState<string[]>([]);
  const [game, setGame] = useState<WeekGame | null>(null);
  const [showDashboard, setShowDashboard] = useState(false);
  const [intentGameId, setIntentGameId] = useState<string | null>(null);
  const [queryIntentHandled, setQueryIntentHandled] = useState(false);
  const preserveIncomingSelection = useRef(false);
  const weeklySchedule = useGetWeek(undefined, { query: { queryKey: getGetWeekQueryKey(), staleTime: 5 * 60_000 } });

  const line = lineInput.trim() === "" ? null : Number(lineInput);
  const validLine = line !== null && Number.isFinite(line) && line >= 0 && line <= 10000;

  useEffect(() => {
    if (queryIntentHandled || projectionIntent) return;
    const params = new URLSearchParams(window.location.search);
    const playerId = params.get("playerId") || params.get("player");
    const candidateProp = params.get("prop") || params.get("category");
    const rawThreshold = params.get("line") ?? params.get("threshold");
    const threshold = rawThreshold === null || rawThreshold.trim() === "" ? Number.NaN : Number(rawThreshold);
    const side = params.get("side");
    const allowed: PredictionProp[] = ["rushing_yards", "carries", "receiving_yards", "receptions", "passing_yards", "attempts"];
    if (playerId && candidateProp && allowed.includes(candidateProp as PredictionProp) && Number.isFinite(threshold) && (side === "over" || side === "under")) {
      openProjection({ playerId, prop: candidateProp as PredictionProp, line: threshold, side, gameId: params.get("gameId") ?? undefined });
    }
    setQueryIntentHandled(true);
  }, [queryIntentHandled, projectionIntent, openProjection]);

  const boardParams = { id: player?.id ?? "" };
  const board = useGetPlayerPredictions(boardParams, {
    query: { queryKey: getGetPlayerPredictionsQueryKey(boardParams), enabled: !!player, retry: retryWhileEngineStarts, retryDelay: engineRetryDelay, staleTime: 5 * 60_000 },
  });

  const supported = useMemo(() => (board.data?.props ?? []).filter((p) => p.supported), [board.data]);
  const unsupported = useMemo(() => (board.data?.props ?? []).filter((p) => !p.supported), [board.data]);

  // A new player invalidates any previous choice, scenario and threshold.
  useEffect(() => {
    if (preserveIncomingSelection.current) {
      preserveIncomingSelection.current = false;
      return;
    }
    setProp(null);
    setDisabled([]);
    setShowDashboard(false);
    setLineInput("");
    setSelectedQuote(null);
  }, [player?.id]);

  const profileParams = { id: projectionIntent?.playerId ?? player?.id ?? "" };
  const profile = useGetPlayerProfile(profileParams, {
    query: { queryKey: getGetPlayerProfileQueryKey(profileParams), enabled: !!profileParams.id && (!!projectionIntent || showDashboard) },
  });
  useEffect(() => {
    if (!projectionIntent || !profile.data || profile.data.player.id !== projectionIntent.playerId) return;
    const detail = profile.data.player;
    const seasons = profile.data.seasons.map(s => s.season);
    setPlayer({
      id: detail.id, name: detail.name, team: detail.team, position: detail.position, headshot: detail.headshot,
      firstSeason: seasons.length ? Math.min(...seasons) : 0, lastSeason: seasons.length ? Math.max(...seasons) : 0,
      games: profile.data.seasons.reduce((n, s) => n + s.games, 0),
    });
    setProp(projectionIntent.prop);
    setLineInput(String(projectionIntent.line));
    setIntentGameId(projectionIntent.gameId ?? null);
    setDisabled([]);
    setShowDashboard(true);
    preserveIncomingSelection.current = true;
    consumeProjectionIntent();
  }, [projectionIntent, profile.data, consumeProjectionIntent]);

  useEffect(() => {
    if (!prop && supported.length) setProp(supported[0]!.prop);
  }, [supported, prop]);

  const canGenerate = !!player && !!prop && !board.isLoading && !board.isError && supported.some((s) => s.prop === prop) && (lineInput.trim() === "" || validLine);

  useEffect(() => { setDisabled([]); setSelectedQuote(null); }, [prop, game?.gameId]);
  const projectionKey = ["prop-projection", player?.id, prop, intentGameId ?? game?.gameId ?? null, validLine ? line : null, selectedQuote] as const;
  const projection = useQuery({
    queryKey: projectionKey,
    queryFn: () => projectProp({ playerId: player!.id, prop: prop!, gameId: intentGameId ?? game?.gameId, line: validLine ? line! : undefined, lineSource: selectedQuote ? "sportsbook" : "manual", bookmaker: selectedQuote?.bookmaker, capturedAt: selectedQuote?.capturedAt }),
    enabled: showDashboard && canGenerate && (lineInput.trim() === "" || validLine),
    retry: retryWhileEngineStarts,
    retryDelay: engineRetryDelay,
    staleTime: 5 * 60_000,
  });

  const boardError = board.isError ? readError(board.error) : null;
  const predictionError = projection.isError ? readError(projection.error) : null;
  const p = projection.data;
  const custom = p?.custom ?? null;
  const enabledFactors = p?.factors.filter(f => f.available && !disabled.includes(f.key)) ?? [];
  const customProjection = custom && validLine ? enabledFactors.length ? line! + enabledFactors.reduce((sum, f) => sum + f.contribution, 0) : line! : null;
  const filterTeams = game ? [game.away.abbr, game.home.abbr] : undefined;
  const sportsbookParams = { gameId: p?.matchup.gameId ?? "", playerId: player?.id ?? "", prop: p?.request.prop ?? "", projection: p?.default.projection, established: p?.sample.established ?? false };
  const sportsbook = useGetSportsbookProp(sportsbookParams, {
    query: { queryKey: getGetSportsbookPropQueryKey(sportsbookParams), enabled: !!p && !!player && showDashboard, retry: false, staleTime: 60_000 },
  });
  const aiTargetKey = p && player ? `${player.id}|${p.request.prop}|${p.matchup.gameId}` : "";
  const [chartLastN, setChartLastN] = useState(5);
  // The profile contains only the selected season. Last 20 must cross season boundaries.
  // Only recorded game values are used here; the API's placeholder-threshold summary is ignored.
  const chartHistory = useQuery({
    queryKey: ["projection-history", player?.id, prop],
    enabled: !!player && !!prop, staleTime: 5 * 60_000, retry: false,
    queryFn: () => analyzeResearch({ playerId: player!.id, stat: prop!, line: 0, filters: { lastN: 20, seasonType: "REG" } }),
  });
  useEffect(() => { setChartLastN(5); }, [aiTargetKey]);
  const projectedWeekParams = p ? { season: p.matchup.season, week: p.matchup.week } : undefined;
  const projectedWeek = useGetWeek(projectedWeekParams, {
    query: { queryKey: getGetWeekQueryKey(projectedWeekParams), enabled: !!projectedWeekParams, staleTime: 5 * 60_000 },
  });
  const providerLine = sportsbook.data?.available ? sportsbook.data.consensusLine : null;
  const comparisonLine = validLine ? line : null;
  const comparisonLineLabel = selectedQuote ? `${selectedQuote.label} · ${p?.request.lineSource ?? "Cached quote"} · ${new Date(selectedQuote.capturedAt).toLocaleString()}` : validLine ? "Manual line — not a sportsbook quote" : "No selected line";
  const projectedGame = p
    ? projectedWeek.data?.games.find((g) => g.gameId === p.matchup.gameId) ?? weeklySchedule.data?.games.find((g) => g.gameId === p.matchup.gameId) ?? null
    : null;
  const playerTeamInfo = projectedGame ? (p?.matchup.isHome ? projectedGame.home : projectedGame.away) : null;
  const opponentTeamInfo = projectedGame ? (p?.matchup.isHome ? projectedGame.away : projectedGame.home) : null;
  const rosterStatus = profile.data?.player.status;

  const selectGame = (g: WeekGame | null) => {
    setGame(g);
    setIntentGameId(null);
    setPlayer(null);
  };
  const pickPlayer = (next: PlayerSummary | null) => {
    if (player?.id !== next?.id) {
      setIntentGameId(null);
    }
    setPlayer(next);
  };

  return (
    <>
      <WeekCarousel selectedId={game?.gameId ?? null} onSelect={selectGame} compact={showDashboard} />

      {projectionIntent && profile.isLoading && <section className="panel p-4 mb-5" role="status">Opening the full projection dashboard for this player…</section>}
      {projectionIntent && profile.isError && <section className="panel p-4 mb-5 border-negative/40" role="alert"><div className="font-semibold text-negative">The player profile could not be loaded</div><p className="text-sm text-muted-foreground mt-1">{readError(profile.error).message}</p><button className="btn-o mt-3" onClick={() => profile.refetch()}>Retry profile</button></section>}

      {!showDashboard ? (
        <>
          <section className="mb-5">
            <div className="label-xs !text-primary">Projection Lab</div>
            <h1 className="font-display text-3xl md:text-4xl font-extrabold mt-2 leading-[1.04]">NFL Player Projections</h1>
            <p className="font-display text-lg font-semibold mt-2">Go Beyond the Box Score</p>
            <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
              Explore data-driven NFL projections, understand the factors behind every prediction, and customize your analysis.
            </p>
          </section>
          <SelectorPanel
            player={player} setPlayer={pickPlayer} teams={filterTeams} game={game}
             prop={prop} setProp={setProp} lineInput={lineInput} setLineInput={enterLine}
            supported={supported} unsupported={unsupported} board={board} boardError={boardError}
            canGenerate={canGenerate} onGenerate={() => setShowDashboard(true)}
          />
        </>
      ) : (
        <>
          <SelectorPanel
            player={player} setPlayer={pickPlayer} teams={filterTeams} game={game}
             prop={prop} setProp={setProp} lineInput={lineInput} setLineInput={enterLine}
            supported={supported} unsupported={unsupported} board={board} boardError={boardError}
            canGenerate={canGenerate} onGenerate={() => setShowDashboard(true)} compact
            onClear={() => { setShowDashboard(false); setDisabled([]); }}
          />

          {lineInput.trim() !== "" && !validLine ? <section className="panel p-4 text-negative" role="alert">Enter a finite line between 0 and 10,000.</section> : predictionError || boardError ? (
            <ErrorPanel error={(predictionError ?? boardError)!} />
          ) : projection.isLoading || !p ? (
            <div className="space-y-3">
              <div className="h-36 rounded-xl border border-border bg-card animate-pulse" />
              <div className="grid md:grid-cols-2 gap-3">
                <div className="h-64 rounded-xl border border-border bg-card animate-pulse" />
                <div className="h-64 rounded-xl border border-border bg-card animate-pulse" />
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <section className="panel p-3 md:p-3.5" data-testid="panel-player">
                <div className="grid gap-3 xl:grid-cols-[minmax(320px,0.95fr)_minmax(420px,1.65fr)_minmax(158px,auto)] xl:items-center">
                  <div className="flex min-w-0 items-center gap-3">
                    <Headshot src={player?.headshot} name={p.player.name} size={112} />
                    <div className="min-w-0 flex-1">
                      <h1 className="font-display text-2xl md:text-[28px] font-extrabold leading-tight truncate" data-testid="text-player-name">{p.player.name}</h1>
                      <div className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
                        {playerTeamInfo?.logo && <img src={playerTeamInfo.logo} alt="" className="h-5 w-5 object-contain" loading="lazy" />}
                        <span>{player?.team ?? playerTeamInfo?.abbr ?? "—"} · {p.player.position} · {p.player.experienceYears > 0 ? `${p.player.experienceYears} ${p.player.experienceYears === 1 ? "season" : "seasons"}` : "first season"}</span>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[12px]">
                        <span className="text-muted-foreground">Upcoming matchup</span>
                        {opponentTeamInfo?.logo && <img src={opponentTeamInfo.logo} alt="" className="h-5 w-5 object-contain" loading="lazy" />}
                        <span className="font-semibold">{p.matchup.isHome ? "vs" : "at"} {p.matchup.opponent}</span>
                        {playerTeamInfo?.logo && <img src={playerTeamInfo.logo} alt="" className="h-5 w-5 object-contain" loading="lazy" />}
                        <span className="text-muted-foreground">· Week {p.matchup.week} · {new Date(p.matchup.kickoff).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
                      </div>
                      {rosterStatus && <div className="mt-1 text-[10px] text-muted-foreground" data-testid="text-roster-status">
                        Roster status: {rosterStatus === "ACT" ? "Active" : rosterStatus}
                      </div>}
                      <div className={`mt-1 text-[10px] ${p.model.stale ? "text-negative" : "text-muted-foreground"}`} data-testid="text-snapshot-age" role={p.model.stale ? "alert" : undefined}>
                        {p.model.stale ? "Projection data is out of date" : `Projection data last updated ${p.model.ageHours.toFixed(1)}h ago`}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2" data-testid="row-projection-metrics">
                    <MetricTile label="Sportsbook Line" value={comparisonLine === null ? "—" : fmt(comparisonLine, 1)}
                      hint={comparisonLine === null ? "Unavailable" : comparisonLineLabel}
                      tone={comparisonLine !== null && comparisonLineLabel.toLowerCase().includes("stale") ? "warning" : "muted"} />
                      <MetricTile label="Independent Model" value={fmt(p.default.projection, 1)} hint={p.request.propLabel} tone="primary" />
                    <MetricTile label="Custom Projection" value={customProjection === null ? "Unavailable" : fmt(customProjection, 1)}
                       hint={customProjection !== null && validLine ? `Experimental · ${(customProjection - line!).toFixed(2)} from line` : "Enter a line to anchor"} tone="custom" className="col-span-2 sm:col-span-1" />
                  </div>
                </div>
                {validLine && <p className="mt-2 text-[10.5px] text-muted-foreground">
                  {comparisonLineLabel}
                </p>}
                {validLine && !p.default.probabilities && <p className="mt-1 text-[10.5px] text-amber-200" role="status">
                  The default model did not return over, under and push probabilities for this line.
                </p>}
              </section>

              {(p.warnings.length > 0 || p.missingFeatures.length > 0) && (
                <section className="panel flex gap-2.5 border-amber-300/30 bg-amber-300/5 p-3" data-testid="panel-warnings" role="status">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                  <div>
                    <h2 className="text-xs font-semibold">Data and eligibility notes</h2>
                    <ul className="mt-1 space-y-1">
                      {p.warnings.map((w) => <li key={w} className="text-[11px] text-muted-foreground">{w}</li>)}
                      {p.missingFeatures.length > 0 && <li className="text-[11px] text-muted-foreground">Missing inputs: {p.missingFeatures.join(", ")}.</li>}
                    </ul>
                  </div>
                </section>
              )}

              <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 items-start">
                <div className="min-w-0 space-y-3">
                  <ProjectionOverview
                    defaultProjection={p.default.projection}
                    customProjection={customProjection}
                    neutralBaseline={p.neutralBaseline}
                    line={comparisonLine}
                    lineLabel={comparisonLineLabel}
                    propLabel={p.request.propLabel}
                    probabilities={validLine ? p.default.probabilities : null}
                  />
                  <FactorList
                    factors={p.factors}
                    disabled={disabled}
                    onToggle={(key) => setDisabled((d) => (d.includes(key) ? d.filter((k) => k !== key) : [...d, key]))}
                    onReset={() => setDisabled([])}
                    onDisableAll={() => setDisabled(p.availableFactors)}
                    line={comparisonLine}
                    unit={p.request.propLabel.toLowerCase()}
                  />
                </div>

                <div className="min-w-0 space-y-3">
                  <AiResearchPanel
                    testid="panel-ai-analysis"
                    title="AI Research Assistant"
                    explainLabel="Explain this projection"
                    suggestedQuestions={[
                      "Which factor has the greatest impact?",
                      "How does the opposing defense affect this projection?",
                      "How consistent has this player been recently?",
                    ]}
                    contextLabel={`${p.request.playerName} · ${p.request.propLabel} · Week ${p.matchup.week} ${p.matchup.isHome ? "vs" : "at"} ${p.matchup.opponent}`}
                    sessionKey={`projection|${aiTargetKey}|${p.model.snapshotAt}`}
                    context={{ kind: "projection", projectionRequest: { playerId: player!.id, prop: p.request.prop, gameId: p.matchup.gameId, ...(validLine ? { line: line! } : {}), lineSource: selectedQuote ? "sportsbook" : "manual", bookmaker: selectedQuote?.bookmaker, capturedAt: selectedQuote?.capturedAt, disabledFactors: disabled } }}
                    signature={JSON.stringify({ line: validLine ? line : null, disabled: [...disabled].sort() })}
                    ready={!projection.isFetching}
                    notReadyReason="Waiting for the current projection to finish loading."
                    initialQuestion="Explain the experimental sportsbook-anchored scenario, selected line source, enabled relative adjustments, independent model comparison, historical hit rates and limitations. Do not attach a probability to the scenario."
                    changeNotice="Factors or the line changed since this explanation. The projection above is current; refresh the explanation to discuss these inputs."
                    actions={{ targetKey: aiTargetKey, availableFactors: p.availableFactors, currentDisabled: disabled, setDisabled, currentLastN: chartLastN, setLastN: setChartLastN }}
                  />

                  {chartHistory.isError ? <p role="alert" className="text-sm text-muted-foreground">Historical appearances could not be loaded. Retry the page; no hit rate has been invented.</p> : chartHistory.isLoading ? <p className="text-sm text-muted-foreground">Loading historical appearances…</p> : <RecentForm
                    games={(chartHistory.data?.games ?? []).map((g) => ({ gameId: g.id, week: g.week, opponent: g.opponent, stats: { [p.request.prop]: g.value } }))}
                    statKey={p.request.prop}
                    label={p.request.propLabel}
                    projection={p.default.projection}
                    line={comparisonLine}
                    lineLabel={comparisonLineLabel}
                    limit={chartLastN}
                    onLimitChange={setChartLastN}
                  />}

                  <SportsbookPanel
                    playerId={player!.id}
                    gameId={p.matchup.gameId}
                    prop={p.request.prop}
                    projection={p.default.projection}
                    established={p.sample.established}
                    onUseLine={(l, quote) => { setLineInput(String(l)); setSelectedQuote(quote ?? null); }}
                  />
                </div>
              </div>

              <details className="panel group" data-testid="details-model-reliability">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-3.5 [&::-webkit-details-marker]:hidden">
                  <span className="flex items-center gap-2 text-sm font-semibold">
                    <Layers className="h-4 w-4 text-primary" />
                    Model Reliability &amp; Data Limitations
                  </span>
                  <span className="text-[11px] text-muted-foreground group-open:hidden">Show details</span>
                  <span className="hidden text-[11px] text-muted-foreground group-open:inline">Hide details</span>
                </summary>
                <div className="grid gap-4 border-t border-border px-3.5 py-3 md:grid-cols-2" data-testid="panel-sample">
                  <dl className="text-[11.5px]">
                    <Row label="Recorded prior games" value={String(p.sample.priorGames)} />
                    <Row label="Historical testing sample" value={String(p.sample.calibrationN)} />
                    <Row label="Regular playing role" value={p.sample.established ? "yes" : "no"} />
                    <Row label="Usage class" value={p.player.workloadClass.replace(/_/g, " ")} />
                    <Row label="Reliability level" value={p.reliability.level} />
                    <Row label="Model version" value={p.model.version} />
                    <Row label="Projection data timestamp" value={new Date(p.model.snapshotAt).toLocaleString()} />
                  </dl>
                  <ul className="space-y-1.5">
                    {p.reliability.notes.map((n) => <li key={n} className="flex gap-2 text-[11px] text-muted-foreground"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />{n}</li>)}
                    <li className="text-[11px] text-muted-foreground">Over, under and push probabilities are available for the default model only; customized projections do not carry them.</li>
                    <li className="text-[11px] text-muted-foreground">Model-to-market differences are descriptive comparisons, not evidence of profitable betting opportunities.</li>
                  </ul>
                </div>
              </details>
            </div>
          )}
        </>
      )}
    </>
  );
}

function MetricTile({ label, value, hint, tone = "muted", className = "" }: {
  label: string; value: string; hint: string; tone?: "primary" | "custom" | "warning" | "muted"; className?: string;
}) {
  const valueTone = tone === "primary" ? "text-primary" : tone === "custom" ? "text-sky-300" : tone === "warning" ? "text-amber-300" : "text-foreground";
  return (
    <div className={`min-w-0 rounded-lg border px-2.5 py-2 ${className} ${tone === "primary" ? "border-primary/35 bg-primary/5" : "border-border bg-background/45"}`} data-testid={`metric-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}>
      <div className="label-xs !text-[9px] !tracking-[.08em] min-h-[22px] whitespace-normal leading-tight">{label}</div>
      <div className={`tnum mt-1 whitespace-nowrap text-lg md:text-xl font-bold leading-none ${valueTone}`}>{value}</div>
      <div className="mt-1 truncate text-[9.5px] text-muted-foreground" title={hint}>{hint}</div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3 py-1 border-b border-border/50 last:border-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tnum capitalize">{value}</dd>
    </div>
  );
}

function ErrorPanel({ error }: { error: { status: number | null; message: string } }) {
  return (
    <section className="panel p-5" data-testid="panel-projection-error">
      <div className="flex items-center gap-2 text-primary">
        <AlertTriangle className="h-4 w-4" />
        <h2 className="label-xs !text-primary">No projection produced</h2>
      </div>
      <p className="text-[13px] text-muted-foreground mt-2">{error.message}</p>
      <p className="text-[11.5px] text-muted-foreground mt-2">
        Nothing is estimated when the model refuses a request. Missing game results require a data synchronization; changing the statistic will not bypass that safeguard. Historical research remains available.
      </p>
    </section>
  );
}

function SelectorPanel({
  player, setPlayer, teams, game, prop, setProp, lineInput, setLineInput, supported, unsupported, board, boardError, canGenerate, onGenerate, compact, onClear,
}: {
  player: PlayerSummary | null;
  setPlayer: (p: PlayerSummary | null) => void;
  teams?: string[];
  game: WeekGame | null;
  prop: PredictionProp | null;
  setProp: (p: PredictionProp) => void;
  lineInput: string;
  setLineInput: (v: string) => void;
  supported: { prop: PredictionProp; propLabel: string }[];
  unsupported: { prop: PredictionProp; propLabel: string; unsupportedReason: string | null }[];
  board: { isLoading: boolean; isError: boolean; refetch: () => unknown; failureCount: number; failureReason: unknown };
  boardError: { status: number | null; message: string } | null;
  canGenerate: boolean;
  onGenerate: () => void;
  compact?: boolean;
  onClear?: () => void;
}) {
  return (
    <section className="panel p-4 md:p-5 mb-5" data-testid="panel-selectors">
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_150px_auto] lg:items-end">
        <div>
          <label className="label-xs block">Player</label>
          <div className="mt-1.5">
            <PlayerPicker valueLabel={player?.name} autoFocus={!compact} teams={teams}
              positions={["QB", "RB", "FB", "WR", "TE"]}
              onPick={(pl) => setPlayer(pl)} testid="input-player-search" />
          </div>
          {teams && (
            <div className="text-[11px] text-muted-foreground mt-1.5">
              Filtered to {game?.away.abbr} and {game?.home.abbr}
            </div>
          )}
        </div>

        <div>
          <label className="label-xs block">Statistic</label>
          <div className="flex min-h-[34px] flex-wrap content-center gap-1.5 mt-1.5">
            {!player ? (
              <span className="text-[12px] text-muted-foreground">Choose a player first.</span>
            ) : board.isLoading ? (
              <span className="text-[12px] text-muted-foreground" data-testid="board-loading">
                {board.failureCount > 0 && isEngineStarting(board.failureReason) ? "The prediction engine is starting up after a quiet period. This usually takes a minute or two…" : "Checking which statistics are modelled…"}
              </span>
            ) : board.isError ? (
              <span className="text-[12px] text-muted-foreground">Projection unavailable — see the matchup or eligibility reason below.</span>
            ) : supported.length ? (
              supported.map((s) => (
                <button key={s.prop} className="chip" aria-pressed={prop === s.prop} data-on={prop === s.prop} onClick={() => { if(prop !== s.prop) setLineInput(""); setProp(s.prop); }} data-testid={`chip-prop-${s.prop}`}>
                  {s.propLabel}
                </button>
              ))
            ) : (
              <span className="text-[12px] text-muted-foreground">No statistic is modelled for this position.</span>
            )}
          </div>
        </div>

        <div>
          <div className="flex items-center gap-1.5">
            <label htmlFor="input-sportsbook-line" className="label-xs">Sportsbook Line (Optional)</label>
            <Tooltip>
              <TooltipTrigger asChild>
                <button type="button" className="text-muted-foreground hover:text-primary" aria-label="About Sportsbook Line">
                  <Info className="h-3.5 w-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-[280px] text-xs leading-relaxed">
                Enter an actual sportsbook line or your own hypothetical line. The default model will use it to calculate over, under and push probabilities; hypothetical lines are clearly labeled.
              </TooltipContent>
            </Tooltip>
          </div>
          <input className="ctl tnum mt-1.5" inputMode="decimal" placeholder="e.g. 250.5" value={lineInput}
            id="input-sportsbook-line" min="0" type="number" step="any"
            onChange={(e) => setLineInput(e.target.value)} data-testid="input-threshold" />
        </div>

        <div className="flex gap-2">
          <button className="btn-g w-full justify-center" disabled={!canGenerate} onClick={onGenerate} data-testid="button-generate">
            Generate Projection
          </button>
          {onClear && (
            <button className="btn-o" onClick={onClear} data-testid="button-clear-projection" aria-label="Clear projection">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {player && unsupported.length > 0 && (
        <div className="mt-3 pt-3 border-t border-border" data-testid="unsupported-props">
          <div className="label-xs mb-1.5">Not modelled for this position</div>
          <ul className="space-y-1">
            {unsupported.map((u) => (
              <li key={u.prop} className="text-[11.5px] text-muted-foreground">
                <span className="text-foreground">{u.propLabel}</span>
                {u.unsupportedReason ? ` — ${u.unsupportedReason}` : " — not modelled for this position."}
              </li>
            ))}
          </ul>
        </div>
      )}

      {boardError && (
        <div className="mt-3 pt-3 border-t border-border text-[12.5px] text-muted-foreground" data-testid="board-error">
          {boardError.message}
          <button type="button" className="btn-o mt-3 block" onClick={() => { void board.refetch(); }} data-testid="button-recheck-availability">
            Recheck projection availability
          </button>
        </div>
      )}
    </section>
  );
}
