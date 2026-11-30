/**
 * "Understand the match" model, built on how Sorare scores: score = decisive level + all-around (AA).
 * - Match: each team's expected goals from bookmaker odds (1X2 + over/under 2.5) → clean-sheet probability.
 * - Decisive: player's goal/assist rates (shrunk to the position average) scaled by the team's expected goals,
 *   turned into the probability of each decisive level (35 → 60 → 70 …, 15 / 5 for negative actions).
 * - AA: player's recent AA average + what the opponent concedes in AA to that position.
 * Backtest LaLiga 2026-27 (scripts/backtest/match-model.mjs): best of all tested models.
 */

export interface OddsRow {
  div: string;
  /** YYYY-MM-DD */
  date: string;
  home: string;
  away: string;
  h: number;
  d: number;
  a: number;
  over: number;
  under: number;
}

/** Parses a football-data.co.uk CSV (fixtures.csv or a season file). */
export function parseOddsCsv(text: string): OddsRow[] {
  const [head, ...lines] = text.trim().split(/\r?\n/);
  if (!head) return [];
  const cols = head.replace(/^﻿/, "").split(",");
  const ix = (k: string) => cols.indexOf(k);
  const out: OddsRow[] = [];
  for (const l of lines) {
    const v = l.split(",");
    const [dd, mm, yy] = (v[ix("Date")] ?? "").split("/");
    if (!dd || !mm || !yy) continue;
    const num = (k: string) => Number(v[ix(k)]);
    const row = {
      div: v[ix("Div")] ?? "",
      date: `${yy.length === 2 ? "20" + yy : yy}-${mm}-${dd}`,
      home: v[ix("HomeTeam")] ?? "",
      away: v[ix("AwayTeam")] ?? "",
      h: num("AvgH"), d: num("AvgD"), a: num("AvgA"), over: num("Avg>2.5"), under: num("Avg<2.5"),
    };
    if ([row.h, row.d, row.a, row.over, row.under].every((x) => x > 1)) out.push(row);
  }
  return out;
}

/** football-data.co.uk team names → Sorare club slugs (LaLiga + Premier League). Unknown names fall back to fuzzy matching. */
export const TEAM_NAME: Record<string, string> = {
  Alaves: "deportivo-alaves-vitoria-gasteiz", "Ath Bilbao": "athletic-club-bilbao", "Ath Madrid": "atletico-madrid-madrid", Barcelona: "barcelona-barcelona",
  Betis: "real-betis-sevilla", Celta: "celta-de-vigo-vigo", Elche: "elche-elche", Espanol: "espanyol-barcelona", Getafe: "getafe-getafe-madrid",
  "La Coruna": "deportivo-la-coruna-a-coruna", Levante: "levante-valencia", Malaga: "malaga-malaga", Osasuna: "osasuna-pamplona-irunea",
  "Real Madrid": "real-madrid-madrid", Santander: "racing-santander-santander", Sevilla: "sevilla-sevilla-1890", Sociedad: "real-sociedad-donostia-san-sebastian",
  Valencia: "valencia-valencia", Vallecano: "rayo-vallecano-madrid", Villarreal: "villarreal-villarreal",
  Arsenal: "arsenal-london", "Aston Villa": "aston-villa-birmingham", Bournemouth: "afc-bournemouth-bournemouth-dorset", Brentford: "brentford-brentford-middlesex",
  Brighton: "brighton-hove-albion-brighton-east-sussex", Chelsea: "chelsea-london", Coventry: "coventry-city-coventry", "Crystal Palace": "crystal-palace-london",
  Everton: "everton-liverpool", Fulham: "fulham-london", Hull: "hull-city-hull", Ipswich: "ipswich-town-ipswich-suffolk", Leeds: "leeds-united-leeds-west-yorkshire",
  Liverpool: "liverpool-liverpool", "Man City": "manchester-city-manchester", "Man United": "manchester-united-manchester",
  Newcastle: "newcastle-united-newcastle-upon-tyne", "Nott'm Forest": "nottingham-forest-nottingham", Sunderland: "sunderland-sunderland",
  Tottenham: "tottenham-hotspur-london",
};

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z ]/g, " ");

/** Sorare slug for a CSV team name, among the clubs we know about. */
export function slugForTeam(name: string, slugs: string[]): string | null {
  const mapped = TEAM_NAME[name];
  if (mapped && slugs.includes(mapped)) return mapped;
  const words = norm(name).split(/\s+/).filter((w) => w.length >= 3);
  const hits = slugs.filter((s) => words.every((w) => s.includes(w)));
  return hits.length === 1 ? hits[0] : null;
}

const POIS_MAX = 10;
function poisRow(l: number) {
  const r = [Math.exp(-l)];
  for (let k = 1; k <= POIS_MAX; k++) r.push((r[k - 1] * l) / k);
  return r;
}
const pois = (l: number, k: number) => poisRow(l)[k];

/** Poisson goal rates [home, away] matching the bookmaker 1X2 and over/under 2.5 probabilities (margin removed). */
export function lambdasFromOdds(o: Pick<OddsRow, "h" | "d" | "a" | "over" | "under">): [number, number] {
  const s1 = 1 / o.h + 1 / o.d + 1 / o.a, s2 = 1 / o.over + 1 / o.under;
  const pH = 1 / o.h / s1, pA = 1 / o.a / s1, pO = 1 / o.over / s2;
  const grid: number[] = [];
  for (let l = 0.2; l <= 4.001; l += 0.02) grid.push(l);
  const rows = grid.map(poisRow);
  let best: [number, number] = [1.4, 1.1], bestErr = Infinity;
  for (let i = 0; i < grid.length; i++)
    for (let j = 0; j < grid.length; j++) {
      const a = rows[i], b = rows[j];
      let ph = 0, pa = 0, pu = 0;
      for (let x = 0; x <= POIS_MAX; x++)
        for (let y = 0; y <= POIS_MAX; y++) {
          const p = a[x] * b[y];
          if (x > y) ph += p;
          else if (y > x) pa += p;
          if (x + y <= 2) pu += p;
        }
      const err = (ph - pH) ** 2 + (pa - pA) ** 2 + (1 - pu - pO) ** 2;
      if (err < bestErr) {
        bestErr = err;
        best = [grid[i], grid[j]];
      }
    }
  return best;
}

const LEVEL_PTS: Record<number, number> = { [-2]: 5, [-1]: 15, 0: 35, 1: 60, 2: 70, 3: 80, 4: 90, 5: 100 };

/** Expected decisive points: positive actions ~ Poisson(muP), negative ~ Poisson(muN), level = positive − negative. */
export function expectedDecisive(muP: number, muN: number) {
  let e = 0;
  for (let a = 0; a <= 8; a++)
    for (let b = 0; b <= 4; b++) e += pois(muP, Math.min(a, POIS_MAX)) * pois(muN, b) * LEVEL_PTS[Math.max(-2, Math.min(5, a - b))];
  return e;
}

/** Per-90 rates of a player, already shrunk to the position average. */
export interface PlayerRates {
  aa: number;
  goals90: number;
  assists90: number;
  /** Expected minutes as a starter. */
  minutes: number;
  /** Other positive decisive actions per game (last-man tackle, clearance off the line, penalty won…). */
  misc: number;
  /** Negative decisive actions per game (red card, error leading to goal, own goal, penalty conceded). */
  neg: number;
}

export interface MatchProjection {
  total: number;
  aa: number;
  decisive: number;
  lamOwn: number;
  lamOpp: number;
  pCleanSheet: number;
  goals: number;
  assists: number;
}

/** Expected score if the player starts. `leagueGoals` = average goals per team per game in the league. */
export function projectMatch(r: PlayerRates, isGoalkeeper: boolean, lamOwn: number, lamOpp: number, aaOpp: number, leagueGoals = 1.35): MatchProjection {
  const share = r.minutes / 90;
  const scale = lamOwn / leagueGoals;
  const goals = r.goals90 * share * scale, assists = r.assists90 * share * scale;
  const pCleanSheet = Math.exp(-lamOpp);
  const decisive = expectedDecisive(goals + assists + (isGoalkeeper ? pCleanSheet : 0) + r.misc, r.neg);
  const aa = r.aa + aaOpp;
  return { total: aa + decisive, aa, decisive, lamOwn, lamOpp, pCleanSheet, goals, assists };
}

/** Position averages used to shrink small samples (LaLiga 2026-27 starters, per game / per 90). */
export const POSITION_PRIOR: Record<string, PlayerRates> = {
  Goalkeeper: { aa: 9.0, goals90: 0, assists90: 0.002, minutes: 90, misc: 0.039, neg: 0.062 },
  Defender: { aa: 11.8, goals90: 0.048, assists90: 0.043, minutes: 84, misc: 0.073, neg: 0.063 },
  Midfielder: { aa: 10.8, goals90: 0.088, assists90: 0.099, minutes: 78, misc: 0.014, neg: 0.033 },
  Forward: { aa: 7.6, goals90: 0.306, assists90: 0.163, minutes: 76, misc: 0.017, neg: 0.017 },
};

/** One league appearance, as loaded from recent games. */
export interface AppearanceStats {
  minutes: number;
  started: boolean;
  aa: number;
  goals: number;
  assists: number;
  shots: number;
  bigChances: number;
}

/**
 * Rates from recent league games, shrunk to the position average (like the backtest):
 * goals = half real goals + half shot volume (×0.1), assists = half real + half big chances created (×0.3).
 * `aaL15` (Sorare's L15 all-around average) is used when there are no loaded games.
 */
export function playerRates(position: string, apps: AppearanceStats[], aaL15: number | null, shrinkGames = 4): PlayerRates {
  const pr = POSITION_PRIOR[position] ?? POSITION_PRIOR.Midfielder;
  const n = apps.length, mins = apps.reduce((s, a) => s + a.minutes, 0), km = shrinkGames * 80;
  const sum = (f: (a: AppearanceStats) => number) => apps.reduce((s, a) => s + f(a), 0);
  const goals = 0.5 * sum((a) => a.goals) + 0.5 * 0.1 * sum((a) => a.shots);
  const assists = 0.5 * sum((a) => a.assists) + 0.5 * 0.3 * sum((a) => a.bigChances);
  const aaObs = n ? sum((a) => a.aa) / n : aaL15 ?? pr.aa;
  const nAa = n || (aaL15 != null ? 5 : 0);
  const starts = apps.filter((a) => a.started);
  return {
    aa: (aaObs * nAa + pr.aa * shrinkGames) / (nAa + shrinkGames),
    goals90: ((goals + (pr.goals90 * km) / 90) / (mins + km)) * 90,
    assists90: ((assists + (pr.assists90 * km) / 90) / (mins + km)) * 90,
    minutes: starts.length ? starts.reduce((s, a) => s + a.minutes, 0) / starts.length : pr.minutes,
    misc: pr.misc,
    neg: pr.neg,
  };
}
