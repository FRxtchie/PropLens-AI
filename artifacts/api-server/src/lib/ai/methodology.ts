import { GetMethodologyResponse } from "@workspace/api-zod";

// Reviewed aggregate results, not the private prediction rows or model coefficients.
// Copied without rounding from the supplied proplens_holdout_v1_results.csv.
const rows: [string, string, number, number, number, number, number, number, number][] = [
  ["rushing_yards","established",846,22.78680063041765,21.75236387020473,0.2436926595281305,0.8262411347517731,67.2872340425532,0.23266980180011385],
  ["rushing_yards","rookie",163,8.316728705465222,7.12354014866237,0.9097608429874434,0.8588957055214724,22.257668711656443,0.21392210016549115],
  ["rushing_yards","all_appearances",2959,8.886210701555814,9.079675836328438,0.12884265269163775,0.8665089557282866,27.278472456911118,0.20788444416293828],
  ["carries","established",846,3.81418439716312,3.679432867994168,-0.06643489502993602,0.8628841607565012,11.618203309692671,0.23091117166895275],
  ["carries","rookie",163,1.646060578532156,1.2372690211701056,0.028432310220149346,0.9202453987730062,3.4171779141104293,0.12554146450120898],
  ["carries","all_appearances",2959,1.5504689844946895,1.5002502415520913,-0.014520483787927417,0.9138222372423116,4.538357553227442,0.15658588111618757],
  ["receiving_yards","established",1940,22.509037800687288,21.2906908585267,-0.7272265181183278,0.7917525773195876,60.848453608247425,0.22991650664069208],
  ["receiving_yards","rookie",196,17.57192466210128,12.257478755442722,-1.4412018824670727,0.7653061224489796,29.489795918367346,0.1623231848999746],
  ["receiving_yards","all_appearances",3413,16.970667168845672,15.989272959732457,-0.9394837102705278,0.799296806328743,44.5209493114562,0.22545778862910246],
  ["receptions","established",1940,1.6168213058419243,1.5375188162819926,-0.03728989681481865,0.9206185567010309,5.384536082474227,0.22836791077854815],
  ["receptions","rookie",196,1.489848811649432,0.98740945508344,-0.07282790478310198,0.8826530612244898,2.693877551020408,0.1747776928723892],
  ["receptions","all_appearances",3413,1.2887215219224724,1.2058663736822377,-0.04275256968268941,0.9273366539701142,4.049809551714034,0.21942784770562215],
  ["passing_yards","established",359,69.82400185701022,64.2641671295765,6.841432475715949,0.807799442896936,202.83844011142062,0.2302714057565096],
  ["passing_yards","rookie",12,86.61783029554113,55.36307758486612,-33.365260236482335,0.8333333333333334,212.08333333333334,0.09163737155219039],
  ["passing_yards","all_appearances",393,69.88839189209372,64.08235627724557,6.670933229681396,0.811704834605598,203.6386768447837,0.2272615714133618],
  ["attempts","established",359,8.75464252553389,8.001107125103877,0.9626222373740319,0.8523676880222841,26.050139275766018,0.22641718526268165],
  ["attempts","rookie",12,10.193022088353414,9.225560029804843,-6.252078037641983,0.9166666666666666,30.916666666666668,0.25267036235803136],
  ["attempts","all_appearances",393,8.799536568666523,8.066169528932226,0.8579468026440656,0.8575063613231552,26.35114503816794,0.22850163808055343],
];

const factor = (key: string, label: string, measures: string, calculation: string, limitations: string, inModel = true) => ({
  key, label, measures, calculation, limitations, inModel,
  contribution: inModel
    ? "For the experimental scenario, compare the same frozen model under this player's typical prior pregame inputs and upcoming inputs. Exact grouped Shapley attribution splits that paired difference across disjoint supported groups. Excluded inputs are held constant. The selected line plus enabled differences is the custom scenario, not a calibrated probability or causal effect."
    : "Not included in the independently tested model. No numerical adjustment or calibrated hypothetical probability is assigned.",
});

export const methodology = GetMethodologyResponse.parse({
  modelVersion: "holdout-v1",
  validationSource: "Supplied proplens_holdout_v1_results.csv and frozen holdout code; original independent 2026 test, not a new live evaluation",
  trainSeasons: "2020–2024",
  calibrationSeason: 2025,
  holdoutSeason: 2026,
  metrics: rows.map(([prop,cohort,n,baselineMae,modelMae,bias,coverage,meanWidth,brier]) => ({ prop,cohort,n,baselineMae,modelMae,bias,coverage,meanWidth,brier })),
  factors: [
    factor("playing_time_opportunities","Playing time and opportunities","Prior carries, targets, attempts and snap usage describe recorded opportunity.","Lagged usage and prior snap-count features for the supported position and category.","Past use does not establish a current role. Missing mappings and source timing reduce reliability."),
    factor("experience","Experience","Prior appearances and years of NFL experience distinguish history-rich and history-poor players.","Prior-game counts and bounded years since the recorded rookie season; position fixed effects stay fixed.","A rookie label is not an independent guarantee of accuracy. Limited-history models pool information."),
    factor("team_offense","Team offense","Historical offensive production is associated with a player's environment.","Prior team game production and usage aggregates, excluding the target game.","Does not model individual offensive-line health or assume the same current personnel."),
    factor("opposing_defense","Opposing defense","Prior opposing-team allowances provide matchup context.","Lagged opponent defensive production/allowance features, not an invented individual-defender rating.","Regression associations are not causal. Research defense tiers use season-to-date stored yards allowed, a separate retrospective definition."),
    factor("home_away_rest","Home/away and rest","Home/away, rest and division context may be associated with output.","Schedule-derived home/away and rest inputs available before the fixture.","Not a verified travel or individual fatigue adjustment."),
    factor("injury_history","Historical injury reports","Previously recorded report and practice statuses are retrospective availability proxies.","Lagged encoded report history assembled by the frozen feature pipeline.","Not a verified current injury impact. Report status is not participation or a medical diagnosis; archive timing is imperfect."),
    factor("teammate_injury_history","Teammate injury history","Historical teammate report patterns may correlate with opportunity.","Lagged team-level injury history supplied by the context pipeline.","Cannot predict hypothetical teammate absence or claim a quantified present-week role change."),
    factor("depth_chart_history","Depth chart history","Historical role and depth-chart history describe recorded team organization.","Prior depth/roster snapshots and lagged role proxies; unavailable fields remain disclosed.","Daily and weekly source formats differ; timestamps may not establish point-in-time availability."),
    factor("market","Market and spread context","Stored thresholds, prices, spreads and timestamps describe a source-specific market observation.","Read-only sportsbook cache and historical schedule spread/total fields; discrepancy is projection minus threshold divided by validation MAE.","A stale quote is not executable. Synthetic-line validation does not demonstrate sportsbook profitability.",false),
  ],
  limitations: [
    "The sportsbook-anchored scenario is experimental, not validated against sufficient historical sportsbook quotes. Sportsbooks may already incorporate the same information, so double counting is possible.",
    "Typical conditions use per-input medians from up to 20 earlier regular-season pregame rows, with at least three nonmissing observations per changed input. Other inputs stay fixed. No arbitrary percentage weights are assigned.",
    "Recent Performance is retained as historical research and inside the frozen independent model, but is not a standalone scenario adjustment.",
    "Regular-season outcomes conditional on recorded statistical appearance, not a guarantee of active status or participation.",
    "The supplied independent test covers the available 2026 snapshot, not a completed season or ongoing live track record.",
    "The benchmark uses recent historical averages with position-mean shrinkage for little history. Not every cohort beats it: all-appearance rushing yards does not.",
    "Probability backtests use synthetic thresholds derived from the historical baseline, not actual sportsbook closing lines. No demonstrated wagering profitability.",
    "The nominal 80% interval has varying empirical coverage by cohort. Coverage is a population frequency, not a guarantee for a player.",
    "Only 12 rookie quarterback test appearances underlie the supplied rookie passing categories; low samples and calibration differences limit generalization.",
    "Retrospective injury/depth proxies can contain source timing limitations. Weather, spreads and hypothetical injury effects are not independently validated adjustments.",
    "Default probabilities and intervals do not apply to factor-disabled custom scenarios. Count floors are separate from additive factor contributions.",
  ],
});
