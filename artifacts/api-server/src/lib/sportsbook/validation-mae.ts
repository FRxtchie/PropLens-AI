/**
 * Frozen 2025 validation metrics, copied from the supplied holdout report
 * (prediction/proplens_holdout_v1_results.csv).
 *
 * These are the reference error scales used to normalise a model-versus-market gap into units of the
 * model own typical error. They record what was measured; they are not tunable settings and must not
 * be edited to make a gap look large or small.
 */

export type Cohort = "established" | "rookie" | "all_appearances";

export const VALIDATION_MAE: Record<string, Record<Cohort, number>> = {
  rushing_yards: { established: 21.75236387020473, rookie: 7.12354014866237, all_appearances: 9.079675836328438 },
  carries: { established: 3.679432867994168, rookie: 1.2372690211701056, all_appearances: 1.5002502415520913 },
  receiving_yards: { established: 21.2906908585267, rookie: 12.257478755442722, all_appearances: 15.989272959732457 },
  receptions: { established: 1.5375188162819926, rookie: 0.98740945508344, all_appearances: 1.2058663736822377 },
  passing_yards: { established: 64.2641671295765, rookie: 55.36307758486612, all_appearances: 64.08235627724557 },
  attempts: { established: 8.001107125103877, rookie: 9.225560029804843, all_appearances: 8.066169528932226 },
};

/**
 * The reference error for a prop. An established player is normalised against the established cohort
 * because that is the cohort the model was assessed on for them; everyone else uses the
 * all-appearances figure. A prop with no recorded validation returns null rather than a guess, and the
 * caller must then present the raw gap without a normalised score.
 */
export function validationMaeFor(prop: string, established: boolean): number | null {
  const row = VALIDATION_MAE[prop];
  if (!row) return null;
  return established ? row.established : row.all_appearances;
}
