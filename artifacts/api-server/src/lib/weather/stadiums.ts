/**
 * Verified stadium reference data for the NFL venues used from 2020 onwards, including shared,
 * international and neutral-site venues. Coordinates, IANA timezones and roof types are static facts;
 * every game resolves to its actual stadium by matching the nflverse schedule `stadium` string first,
 * then falling back to the home team's regular venue.
 *
 * `roof` is outdoor | indoor | retractable. `indoor` is true only for a permanent roof; retractable
 * venues keep `indoor = false` because their roof state varies by game, so the app never assumes it.
 */

export type RoofType = "outdoor" | "indoor" | "retractable";

export type Stadium = {
  id: string;
  name: string;
  city: string;
  homeTeams: string[];
  latitude: number;
  longitude: number;
  timezone: string;
  roof: RoofType;
  capacity: number | null;
  country: string;
  aliases: string[];
};

/** Current and international venues. Coordinates are stadium centroids in decimal degrees. */
export const STADIUMS: Stadium[] = [
  { id: "state-farm-stadium", name: "State Farm Stadium", city: "Glendale, AZ", homeTeams: ["ARI"], latitude: 33.5276, longitude: -112.2626, timezone: "America/Phoenix", roof: "retractable", capacity: 63400, country: "US", aliases: ["State Farm Stadium", "University of Phoenix Stadium"] },
  { id: "mercedes-benz-stadium", name: "Mercedes-Benz Stadium", city: "Atlanta, GA", homeTeams: ["ATL"], latitude: 33.7554, longitude: -84.4008, timezone: "America/New_York", roof: "retractable", capacity: 71000, country: "US", aliases: ["Mercedes-Benz Stadium"] },
  { id: "mt-bank-stadium", name: "M&T Bank Stadium", city: "Baltimore, MD", homeTeams: ["BAL"], latitude: 39.278, longitude: -76.6227, timezone: "America/New_York", roof: "outdoor", capacity: 71008, country: "US", aliases: ["M&T Bank Stadium"] },
  { id: "highmark-stadium", name: "Highmark Stadium", city: "Orchard Park, NY", homeTeams: ["BUF"], latitude: 42.7738, longitude: -78.787, timezone: "America/New_York", roof: "outdoor", capacity: 71608, country: "US", aliases: ["Highmark Stadium", "Bills Stadium", "New Era Field"] },
  { id: "bank-of-america-stadium", name: "Bank of America Stadium", city: "Charlotte, NC", homeTeams: ["CAR"], latitude: 35.2258, longitude: -80.8528, timezone: "America/New_York", roof: "outdoor", capacity: 74867, country: "US", aliases: ["Bank of America Stadium"] },
  { id: "soldier-field", name: "Soldier Field", city: "Chicago, IL", homeTeams: ["CHI"], latitude: 41.8623, longitude: -87.6167, timezone: "America/Chicago", roof: "outdoor", capacity: 61500, country: "US", aliases: ["Soldier Field"] },
  { id: "paycor-stadium", name: "Paycor Stadium", city: "Cincinnati, OH", homeTeams: ["CIN"], latitude: 39.0955, longitude: -84.516, timezone: "America/New_York", roof: "outdoor", capacity: 65515, country: "US", aliases: ["Paycor Stadium", "Paul Brown Stadium"] },
  { id: "cleveland-browns-stadium", name: "Cleveland Browns Stadium", city: "Cleveland, OH", homeTeams: ["CLE"], latitude: 41.5061, longitude: -81.6995, timezone: "America/New_York", roof: "outdoor", capacity: 67895, country: "US", aliases: ["Cleveland Browns Stadium", "FirstEnergy Stadium", "Huntington Bank Field"] },
  { id: "att-stadium", name: "AT&T Stadium", city: "Arlington, TX", homeTeams: ["DAL"], latitude: 32.7473, longitude: -97.0945, timezone: "America/Chicago", roof: "retractable", capacity: 80000, country: "US", aliases: ["AT&T Stadium", "Cowboys Stadium"] },
  { id: "empower-field", name: "Empower Field at Mile High", city: "Denver, CO", homeTeams: ["DEN"], latitude: 39.7439, longitude: -105.0201, timezone: "America/Denver", roof: "outdoor", capacity: 76125, country: "US", aliases: ["Empower Field at Mile High", "Sports Authority Field at Mile High", "Broncos Stadium at Mile High"] },
  { id: "ford-field", name: "Ford Field", city: "Detroit, MI", homeTeams: ["DET"], latitude: 42.34, longitude: -83.0456, timezone: "America/Detroit", roof: "indoor", capacity: 65000, country: "US", aliases: ["Ford Field"] },
  { id: "lambeau-field", name: "Lambeau Field", city: "Green Bay, WI", homeTeams: ["GB"], latitude: 44.5013, longitude: -88.0622, timezone: "America/Chicago", roof: "outdoor", capacity: 81441, country: "US", aliases: ["Lambeau Field"] },
  { id: "nrg-stadium", name: "NRG Stadium", city: "Houston, TX", homeTeams: ["HOU"], latitude: 29.6847, longitude: -95.4107, timezone: "America/Chicago", roof: "retractable", capacity: 72220, country: "US", aliases: ["NRG Stadium", "Reliant Stadium"] },
  { id: "lucas-oil-stadium", name: "Lucas Oil Stadium", city: "Indianapolis, IN", homeTeams: ["IND"], latitude: 39.7601, longitude: -86.1639, timezone: "America/Indiana/Indianapolis", roof: "retractable", capacity: 67000, country: "US", aliases: ["Lucas Oil Stadium"] },
  { id: "everbank-stadium", name: "EverBank Stadium", city: "Jacksonville, FL", homeTeams: ["JAX"], latitude: 30.3239, longitude: -81.6373, timezone: "America/New_York", roof: "outdoor", capacity: 67814, country: "US", aliases: ["EverBank Stadium", "TIAA Bank Field", "TIAA Bank Stadium", "EverBank Field"] },
  { id: "arrowhead-stadium", name: "GEHA Field at Arrowhead Stadium", city: "Kansas City, MO", homeTeams: ["KC"], latitude: 39.0489, longitude: -94.4839, timezone: "America/Chicago", roof: "outdoor", capacity: 76416, country: "US", aliases: ["GEHA Field at Arrowhead Stadium", "Arrowhead Stadium"] },
  { id: "allegiant-stadium", name: "Allegiant Stadium", city: "Paradise, NV", homeTeams: ["LV"], latitude: 36.0909, longitude: -115.1833, timezone: "America/Los_Angeles", roof: "indoor", capacity: 65000, country: "US", aliases: ["Allegiant Stadium"] },
  { id: "sofi-stadium", name: "SoFi Stadium", city: "Inglewood, CA", homeTeams: ["LAC", "LAR"], latitude: 33.9535, longitude: -118.3392, timezone: "America/Los_Angeles", roof: "indoor", capacity: 70240, country: "US", aliases: ["SoFi Stadium"] },
  { id: "hard-rock-stadium", name: "Hard Rock Stadium", city: "Miami Gardens, FL", homeTeams: ["MIA"], latitude: 25.958, longitude: -80.2389, timezone: "America/New_York", roof: "outdoor", capacity: 64767, country: "US", aliases: ["Hard Rock Stadium", "Sun Life Stadium"] },
  { id: "us-bank-stadium", name: "U.S. Bank Stadium", city: "Minneapolis, MN", homeTeams: ["MIN"], latitude: 44.9738, longitude: -93.2575, timezone: "America/Chicago", roof: "indoor", capacity: 66860, country: "US", aliases: ["U.S. Bank Stadium"] },
  { id: "gillette-stadium", name: "Gillette Stadium", city: "Foxborough, MA", homeTeams: ["NE"], latitude: 42.0909, longitude: -71.2643, timezone: "America/New_York", roof: "outdoor", capacity: 65878, country: "US", aliases: ["Gillette Stadium"] },
  { id: "caesars-superdome", name: "Caesars Superdome", city: "New Orleans, LA", homeTeams: ["NO"], latitude: 29.9511, longitude: -90.0812, timezone: "America/Chicago", roof: "indoor", capacity: 73208, country: "US", aliases: ["Caesars Superdome", "Mercedes-Benz Superdome", "Louisiana Superdome"] },
  { id: "metlife-stadium", name: "MetLife Stadium", city: "East Rutherford, NJ", homeTeams: ["NYG", "NYJ"], latitude: 40.8135, longitude: -74.0745, timezone: "America/New_York", roof: "outdoor", capacity: 82500, country: "US", aliases: ["MetLife Stadium"] },
  { id: "lincoln-financial-field", name: "Lincoln Financial Field", city: "Philadelphia, PA", homeTeams: ["PHI"], latitude: 39.9008, longitude: -75.1675, timezone: "America/New_York", roof: "outdoor", capacity: 69796, country: "US", aliases: ["Lincoln Financial Field"] },
  { id: "acrisure-stadium", name: "Acrisure Stadium", city: "Pittsburgh, PA", homeTeams: ["PIT"], latitude: 40.4468, longitude: -80.0158, timezone: "America/New_York", roof: "outdoor", capacity: 68400, country: "US", aliases: ["Acrisure Stadium", "Heinz Field"] },
  { id: "levis-stadium", name: "Levi's Stadium", city: "Santa Clara, CA", homeTeams: ["SF"], latitude: 37.4033, longitude: -121.9694, timezone: "America/Los_Angeles", roof: "outdoor", capacity: 68500, country: "US", aliases: ["Levi's Stadium", "Levis Stadium"] },
  { id: "lumen-field", name: "Lumen Field", city: "Seattle, WA", homeTeams: ["SEA"], latitude: 47.5952, longitude: -122.3316, timezone: "America/Los_Angeles", roof: "outdoor", capacity: 68740, country: "US", aliases: ["Lumen Field", "CenturyLink Field"] },
  { id: "raymond-james-stadium", name: "Raymond James Stadium", city: "Tampa, FL", homeTeams: ["TB"], latitude: 27.9759, longitude: -82.5033, timezone: "America/New_York", roof: "outdoor", capacity: 65618, country: "US", aliases: ["Raymond James Stadium"] },
  { id: "nissan-stadium", name: "Nissan Stadium", city: "Nashville, TN", homeTeams: ["TEN"], latitude: 36.1665, longitude: -86.7713, timezone: "America/Chicago", roof: "outdoor", capacity: 69143, country: "US", aliases: ["Nissan Stadium", "LP Field"] },
  { id: "northwest-stadium", name: "Northwest Stadium", city: "Landover, MD", homeTeams: ["WAS"], latitude: 38.9077, longitude: -76.8645, timezone: "America/New_York", roof: "outdoor", capacity: 67817, country: "US", aliases: ["Northwest Stadium", "FedExField"] },
  // International and neutral-site venues used by the NFL schedule.
  { id: "estadio-azteca", name: "Estadio Azteca", city: "Mexico City, MX", homeTeams: [], latitude: 19.3029, longitude: -99.1505, timezone: "America/Mexico_City", roof: "outdoor", capacity: 87523, country: "MX", aliases: ["Estadio Azteca", "Estadio Banorte", "Azteca Stadium"] },
  { id: "wembley-stadium", name: "Wembley Stadium", city: "London, GB", homeTeams: [], latitude: 51.556, longitude: -0.2795, timezone: "Europe/London", roof: "outdoor", capacity: 90000, country: "GB", aliases: ["Wembley Stadium"] },
  { id: "tottenham-hotspur-stadium", name: "Tottenham Hotspur Stadium", city: "London, GB", homeTeams: [], latitude: 51.6043, longitude: -0.0665, timezone: "Europe/London", roof: "outdoor", capacity: 62850, country: "GB", aliases: ["Tottenham Hotspur Stadium", "Tottenham Stadium"] },
  { id: "neo-quimica-arena", name: "Neo Química Arena", city: "São Paulo, BR", homeTeams: [], latitude: -23.5456, longitude: -46.4744, timezone: "America/Sao_Paulo", roof: "outdoor", capacity: 49000, country: "BR", aliases: ["Neo Química Arena", "Arena Corinthians"] },
  { id: "bmo-field", name: "BMO Field", city: "Toronto, CA", homeTeams: [], latitude: 43.6332, longitude: -79.4185, timezone: "America/Toronto", roof: "outdoor", capacity: 45736, country: "CA", aliases: ["BMO Field"] },
  { id: "allianz-arena", name: "Allianz Arena", city: "Munich, DE", homeTeams: [], latitude: 48.2188, longitude: 11.6247, timezone: "Europe/Berlin", roof: "outdoor", capacity: 75000, country: "DE", aliases: ["Allianz Arena", "FC Bayern Munich Stadium"] },
  { id: "deutsche-bank-park", name: "Deutsche Bank Park", city: "Frankfurt, DE", homeTeams: [], latitude: 49.0207, longitude: 8.6455, timezone: "Europe/Berlin", roof: "outdoor", capacity: 51500, country: "DE", aliases: ["Deutsche Bank Park", "Waldstadion", "Frankfurt Stadium"] },
  { id: "estadio-do-maracana", name: "Estádio do Maracanã", city: "Rio de Janeiro, BR", homeTeams: [], latitude: -22.9121, longitude: -43.2302, timezone: "America/Sao_Paulo", roof: "outdoor", capacity: 78000, country: "BR", aliases: ["Estadio do Maracana", "Maracana Stadium", "Maracanã"] },
  { id: "stade-de-france", name: "Stade de France", city: "Saint-Denis, FR", homeTeams: [], latitude: 48.9244, longitude: 2.3601, timezone: "Europe/Paris", roof: "outdoor", capacity: 81000, country: "FR", aliases: ["Stade de France"] },
  { id: "santiago-bernabeu", name: "Estadio Santiago Bernabéu", city: "Madrid, ES", homeTeams: [], latitude: 40.4531, longitude: -3.6883, timezone: "Europe/Madrid", roof: "outdoor", capacity: 78000, country: "ES", aliases: ["Santiago Bernabeu", "Bernabeu", "Estadio Santiago Bernabeu"] },
  { id: "melbourne-cricket-ground", name: "Melbourne Cricket Ground", city: "Melbourne, AU", homeTeams: [], latitude: -37.82, longitude: 144.9834, timezone: "Australia/Melbourne", roof: "outdoor", capacity: 100024, country: "AU", aliases: ["Melbourne Cricket Ground", "MCG"] },
];

const BY_ID = new Map(STADIUMS.map((s) => [s.id, s]));

/** Normalises a stadium or venue string for matching: lower-case, alphanumerics only. */
export function normalizeStadiumName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const BY_NAME = new Map<string, Stadium>();
for (const s of STADIUMS) {
  BY_NAME.set(normalizeStadiumName(s.name), s);
  for (const a of s.aliases) BY_NAME.set(normalizeStadiumName(a), s);
}

/** The primary home stadium for a team abbreviation, if one is defined. */
const BY_TEAM = new Map<string, Stadium>();
for (const s of STADIUMS) for (const t of s.homeTeams) if (!BY_TEAM.has(t)) BY_TEAM.set(t, s);

export const stadiumById = (id: string): Stadium | undefined => BY_ID.get(id);
export const stadiumByTeam = (team: string): Stadium | undefined => BY_TEAM.get(team.toUpperCase());
export const stadiumByName = (name: string | null | undefined): Stadium | undefined => (name ? BY_NAME.get(normalizeStadiumName(name)) : undefined);

/**
 * Resolves a game to its actual stadium. The schedule `stadium` string wins when it matches a known
 * venue (international and neutral-site games included); otherwise the home team's regular venue is
 * used. Never guesses a coordinate when neither resolves.
 */
export function resolveStadium(input: { stadium?: string | null; homeTeam: string }): { stadium: Stadium | null; resolvedFrom: "stadium-name" | "home-team" | "unknown" } {
  const supplied = input.stadium?.trim();
  // An explicit but unrecognised venue is left unresolved rather than silently pointed at another stadium.
  if (supplied) {
    const byName = stadiumByName(supplied);
    return byName ? { stadium: byName, resolvedFrom: "stadium-name" } : { stadium: null, resolvedFrom: "unknown" };
  }
  const byTeam = stadiumByTeam(input.homeTeam);
  return byTeam ? { stadium: byTeam, resolvedFrom: "home-team" } : { stadium: null, resolvedFrom: "unknown" };
}

/** Plain, honest description of how a roof affects whether outdoors weather applies. */
export function roofDescription(roof: string): string {
  if (roof === "indoor") return "Indoors: the roof is closed year-round, so outdoor weather does not apply.";
  if (roof === "retractable") return "Retractable roof: conditions depend on whether the roof is open for this game, which is not known in advance.";
  if (roof === "outdoor") return "Outdoors: the game is played in the open, so the forecast applies.";
  return "Unknown venue type: outdoor weather may or may not apply.";
}
