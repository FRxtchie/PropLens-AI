# Manual Application Verification

Run these checks against a local or authorized deployment after its data import and prediction
snapshot are ready. Do not run any test that spends AI or sportsbook credits unless an owner has
approved that use. Automated unit tests use mocked providers.

## 1. Application and navigation

- Open the Projection Lab, Player Research, Team Research, Performance Lab, How It Works, and Sources.
- Confirm the site shell loads and no page shows an error state when its required data is available.
- Check a narrow mobile viewport for horizontal overflow and controls that are difficult to reach.

## 2. Player Research

- Search for a player with historical statistics and open their profile/research view.
- Change a supported filter and threshold. Confirm counts and denominators update.
- Confirm unavailable observations are disclosed rather than treated as zero.
- Verify context filters only use rows with the corresponding source data.

## 3. Team Research

- Select a team and season. Confirm offense/defense summaries and rank denominators are visible.
- Compare season and recent-form summaries; ensure empty samples are not shown as zero averages.

## 4. Performance Lab

- Open a completed game that has a reconciled play-by-play ledger.
- Apply and reverse a supported reconstruction adjustment.
- Confirm the official result remains distinct from the reconstructed value.
- Confirm unsupported or unreconciled adjustments are blocked.

## 5. Projection Lab

- Request a supported player/market projection with an eligible upcoming fixture.
- Confirm the independent projection is distinct from the experimental line-anchored scenario.
- Enter a manual threshold and verify it is labelled as user-entered, not a live sportsbook quote.
- Disable every available scenario factor and confirm the custom scenario equals its selected line.
- Confirm the independent model's interval/probabilities are not applied to the custom scenario.
- Request an unsupported market, ineligible player, or stale snapshot and confirm the API refuses
  rather than returning an invented value.

## 6. AI Research Assistant

- Use the session opt-in, then ask for an explanation of the displayed context.
- Check that an unchanged explanation is reused, and that factor/line edits alone do not call the
  metered provider.
- Ask a follow-up that needs historical records; confirm any tool result is bounded and sourced.
- Confirm numeric claims correspond to displayed backend evidence. An unsupported numeric answer
  should be corrected once or withheld with a friendly message.
- Check `/api/ai/status` for the configured usage ceilings. Do not make genuine provider requests
  unless AI credit use has been authorized.

## 7. Saved research and data refresh

- Save and reopen a study in the same browser; confirm another browser cannot access it by guessing
  the identifier.
- Verify admin authorization is required for sportsbook refresh.
- Do not trigger an import/update against production or alter production data as part of this manual
  checklist.
