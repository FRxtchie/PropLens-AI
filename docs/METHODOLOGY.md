# Statistical methodology

## Active projection methodology

The active projection interface is **selected line + enabled paired relative adjustments**, not an absolute training-median attribution added to a line. The independent six-model bundle and its original validation remain unchanged. The separate wrapper uses up to 20 prior regular-season pregame rows, per-feature medians with at least three valid values, and exact grouped Shapley attribution across eight disjoint groups. Unavailable groups are disclosed and cannot be enabled. Excluded recent-production, market and environmental inputs remain fixed. The sum reconciles to the model's upcoming-minus-reference difference. This is exploratory, not a fitted sportsbook residual model or a demonstrated improvement over lines.

Weather, stadium-specific and turf features are retired from active research, AI, UI, APIs and
background requests. Historical weather data is preserved but is not an active projection factor.
Player Research supports historical context filters when the corresponding source data is available;
missing values are excluded and counted, and absent injury rows are never evidence of health. Recent
performance remains valid descriptive research, not a separate custom adjustment.

Do not interpret a scenario difference as causal evidence, a probability, or an established edge.

## Sample selection

Each row is one game in which the player has a statistics row in nflverse. Games are sorted
chronologically and all enabled conditions are combined with AND. **Last N is applied after the
other filters**, to the matching games. Date endpoints are inclusive. Season type (regular season or
playoffs) is a filter; they are never mixed unless the user selects no season type.

- Averages divide by games with a reported value, not by team games. Games the player did not play
  have no row and are not counted as zero. A value the source does not report is excluded and flagged;
  a reported 0 stays in the sample.
- "Previous result" is the team's result in its previous game.
- Rest days and the division-game flag come from the nflverse schedule file as published. Games with no rest value are excluded from rest filters.

Player Research applies supported historical context filters only when the relevant source value is
present. Depending on the dataset and season, those include schedule/market context, opponent
allowances, injury-report history, depth-chart history and snap counts. Missing values are excluded
and counted. A missing report is not evidence that a player was healthy or active. Performance Lab
reconstructs supported statistics from a play-by-play ledger and refuses adjustments where the
ledger does not reconcile. Historical weather data is retained but is not an active projection
factor or AI-supported adjustment.

## Independent and line-anchored projections

The independent engine contains six frozen market models: rushing yards, rushing attempts, receiving
yards, receptions, passing yards and passing attempts. The model bundle is loaded by the private
Python process and is not retrained during normal operation. Its reported interval and probabilities
belong to this independent estimate only.

The separate experimental scenario starts from the user's selected threshold and adds paired
player-specific adjustments across eight available groups: playing time and opportunities, opposing
defense, team offense, experience, depth-chart history, injury history, teammate injury history, and
home/away and rest. Recent production and market context are not added as separate factors because
they are already reflected in the line-anchored setup. With all groups switched off, the custom
scenario equals the selected threshold. Unavailable inputs are disclosed rather than silently
treated as observed zeroes.

For each changed input, the reference is that player's median from up to twenty earlier regular-season
pregame observations, requiring at least three valid values. Other inputs stay fixed. Exact grouped
Shapley attribution divides the same-model paired difference across the disjoint groups. The sum
reconciles to the scenario difference; this is an association and a research decomposition, not a
causal effect. The custom scenario has no calibrated probability, is not validated against enough
actual historical prop lines, and does not establish a betting edge.

## AI explanation safeguards

The assistant receives bounded context created by the API and may call only fixed, read-only research
tools. Numeric claims and evidence references are checked against the backend facts; an untraceable
numeric claim may receive one corrective rewrite, and an answer that still fails is withheld.
Number-free qualitative explanations are allowed. AI output does not create a projection, refresh a
sportsbook quote, or change a model. See [AI-PUBLIC-ACCESS.md](AI-PUBLIC-ACCESS.md) for access,
usage limits and their per-instance scope.

## Team figures

Record counts completed games only. Standings order by win percentage, then point differential, then points
scored; official NFL tiebreakers are not applied. League rankings compare per-game values among teams with completed games
in the selected season type. Yards allowed come from the opponent's row in the same game.

## Summaries

- Average = arithmetic mean; median = middle ordered value or mean of two middle values.
- Last five/ten are the most recent five/ten within the selected sample.
- Over = value > line; under = value < line; push = value == line.
- Historical over frequency = over / **all sampled games**, including pushes × 100.
- Empty samples return null summary values and zero counts, not invented zero averages.
- Fewer than five games triggers a very-small-sample warning; five to nine a small-sample warning.

## Sensitivity

All selected filters and no filters are always compared. With more than one
active filter, the engine also evaluates each filter individually and each
leave-one-out combination. Reconstruction settings and reference line remain
fixed across scenarios. A historical over-frequency range of at least
20 percentage points triggers a filter-sensitivity warning.
These are descriptive checks, not statistical significance tests or causal evidence.

## Interpretation

Statistics describe what happened.
Historical frequency is descriptive and is not a guaranteed future probability.
