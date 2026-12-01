import { COMPLETED_TTL_MS, CREDIT_RESERVE, DEVELOPMENT_CREDIT_CEILING, MONTHLY_CREDIT_CAP, PROVIDER_BASE_URL, UPCOMING_TTL_MS } from "./catalog";

const intFromEnv = (key: string, fallback: number): number => {
  const raw = process.env[key];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
};

/**
 * Sportsbook runtime configuration.
 *
 * The provider key is read from the server environment and never leaves it. Without a key every
 * provider call is refused and the interface reports sportsbook data as unavailable, so a missing
 * secret degrades to the pre-integration behaviour instead of failing.
 */
export const sportsbookConfig = {
  apiKey: process.env.ENDZONEAPI_API_KEY?.trim() || null,
  baseUrl: process.env.PROPLENS_ENDZONE_BASE_URL?.trim() || PROVIDER_BASE_URL,
  timeoutMs: intFromEnv("PROPLENS_SPORTSBOOK_TIMEOUT_MS", 20_000),
  monthlyCap: intFromEnv("PROPLENS_SPORTSBOOK_MONTHLY_CAP", MONTHLY_CREDIT_CAP),
  reserve: intFromEnv("PROPLENS_SPORTSBOOK_RESERVE", CREDIT_RESERVE),
  /** Hard ceiling on real credits during Phase 4 development. */
  developmentCeiling: intFromEnv("PROPLENS_SPORTSBOOK_DEV_CEILING", DEVELOPMENT_CREDIT_CEILING),
  /** When unset, the refresh routes refuse every request rather than running unmetered. */
  adminKey: process.env.PROPLENS_SPORTSBOOK_ADMIN_KEY?.trim() || null,
  upcomingTtlMs: intFromEnv("PROPLENS_SPORTSBOOK_UPCOMING_TTL_MS", UPCOMING_TTL_MS),
  completedTtlMs: intFromEnv("PROPLENS_SPORTSBOOK_COMPLETED_TTL_MS", COMPLETED_TTL_MS),
};

export const providerConfigured = (): boolean => sportsbookConfig.apiKey !== null;
