import type { Solution } from "./optimizer";
import type { Projection } from "./scoring";
import type { PlayerInfo } from "./types";
import weights from "./model-weights.json";

/**
 * Points taken off a lineup's expected total when computing the chance of the step.
 * The lineup Gimme5 suggests is the best of many on paper, so its expected total is a little optimistic
 * ("winner's curse"): from 27 Nov to 8 Dec, at "about 50%" the step came about 1 time in 3.
 * Re-measured every week on the real results (scripts/learn/recalibrate.mts).
 */
export const STEP_SHIFT: number = (weights as { stepShift?: number }).stepShift ?? 0;

/**
 * How much a lineup's total can swing, fitted on 2 seasons of LaLiga + Premier League (scripts/backtest/fit-app.mjs):
 * - each player's score spreads around the expected one by sd = a + b × expected (forwards and midfielders swing more);
 * - players of the same match move together: keeper and defenders of the same team go up together (clean sheet),
 *   a keeper goes down when the opposing forwards score, and so on.
 */
export const SPREAD: Record<string, { a: number; b: number }> = {
  Goalkeeper: { a: 16.88, b: 0.049 },
  Defender: { a: 15.42, b: 0.052 },
  Midfielder: { a: 1.71, b: 0.278 },
  Forward: { a: 3.73, b: 0.246 },
};
const S: Record<string, string> = { Goalkeeper: "G", Defender: "D", Midfielder: "M", Forward: "F" };
export const TOGETHER: Record<string, number> = {
  "opp:DD": -0.05, "opp:DF": -0.19, "opp:DG": -0.03, "opp:DM": -0.11, "opp:FF": -0.01, "opp:FG": -0.27, "opp:FM": -0.07,
  "opp:GG": 0.01, "opp:GM": -0.13, "opp:MM": -0.09, "same:DD": 0.19, "same:DF": 0, "same:DG": 0.31, "same:DM": 0.07,
  "same:FF": 0.09, "same:FG": -0.01, "same:FM": 0.07, "same:GM": 0.09, "same:MM": 0.06,
};

const phi = (x: number) => 0.5 * (1 + Math.tanh(0.7978845608 * (x + 0.044715 * x ** 3)));

/** Expected total and spread (standard deviation) of a lineup, with card bonuses and captain. */
export function lineupRisk(sol: Solution, proj: Record<string, Projection>, captainBonus: number, players: Record<string, PlayerInfo>) {
  const parts = sol.picks.map((c) => {
    const pr = proj[c.player];
    const pl = players[c.player];
    const p = pr?.pPlay ?? 0;
    const m = pr?.ifPlays ?? 0;
    const sd = Math.max(8, (SPREAD[pl?.position ?? ""]?.a ?? 10) + (SPREAD[pl?.position ?? ""]?.b ?? 0.2) * m);
    const mult = (c.score > 0 ? c.value / c.score : 1) + (sol.captain.id === c.id ? captainBonus : 0);
    return { p, m, sd, mult, pos: S[pl?.position ?? ""] ?? "M", team: pl?.clubSlug ?? "", game: pl?.games[0]?.gameId ?? pl?.games[0]?.date ?? "" };
  });
  let mean = 0, v = 0;
  parts.forEach((a, i) => {
    mean += a.mult * a.p * a.m;
    // Plays or not × how much the score swings when he plays.
    v += a.mult ** 2 * (a.p * (a.sd ** 2 + a.m ** 2) - (a.p * a.m) ** 2);
    parts.forEach((b, j) => {
      if (j <= i || a.game !== b.game || !a.game) return;
      const rho = TOGETHER[`${a.team === b.team ? "same" : "opp"}:${[a.pos, b.pos].sort().join("")}`] ?? 0;
      v += 2 * a.mult * b.mult * rho * a.sd * b.sd * a.p * b.p;
    });
  });
  return { mean, sd: Math.sqrt(Math.max(v, 1)) };
}

/** Chance of reaching `target` for a lineup with this expected total and spread (after the optimism correction). */
export function chanceOf(mean: number, sd: number, target: number, shift = STEP_SHIFT) {
  return 1 - phi((target - (mean - shift)) / sd);
}

/** Chance that a lineup reaches the step (e.g. 440 points), from its expected total and spread. */
export function hitChance(
  sol: Solution,
  proj: Record<string, Projection>,
  captainBonus: number,
  target: number,
  players: Record<string, PlayerInfo>,
): number {
  const { mean, sd } = lineupRisk(sol, proj, captainBonus, players);
  return chanceOf(mean, sd, target);
}

/**
 * The three lineups for one match / selection, out of the best ones by expected points:
 * - "max": most expected points (as before);
 * - "aggressive": the best chance to reach the step (backtest: +3 to +4 points of steps reached at 350–400);
 * - "moderate": the steadiest total (expected − 1 spread): fewer swings, a little fewer points.
 */
export function pickStyles(
  sols: Solution[],
  proj: Record<string, Projection>,
  captainBonus: number,
  players: Record<string, PlayerInfo>,
  step: number | undefined,
) {
  if (!sols.length) return null;
  // Several cards of the same player give the same lineup: keep the best version of each set of players.
  const seen = new Set<string>();
  const uniq = sols.filter((s) => {
    const k = s.picks.map((c) => c.player).sort().join("|");
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const r = uniq.map((s) => ({ s, ...lineupRisk(s, proj, captainBonus, players) }));
  const target = step ?? r[0].mean + 40;
  const chance = (x: { mean: number; sd: number }) => chanceOf(x.mean, x.sd, target);
  const by = (f: (x: (typeof r)[number]) => number) => r.reduce((a, b) => (f(b) > f(a) ? b : a));
  const max = r[0];
  const aggressive = by(chance);
  const moderate = by((x) => x.mean - x.sd);
  const out = (x: (typeof r)[number]) => ({ sol: x.s, mean: x.mean, sd: x.sd, chance: chance(x) });
  return { target, max: out(max), aggressive: out(aggressive), moderate: out(moderate) };
}

/** Chance as shown on the page: two lineups with the same whole percentage count as equally likely to reach the step. */
const shownPct = (chance: number) => Math.round(chance * 100);

/** Order of the ways to reach the step: the most likely first and, at the same shown chance, the one with more points. */
export function byStepThenPoints(a: { chance: number; mean: number }, b: { chance: number; mean: number }) {
  return shownPct(b.chance) - shownPct(a.chance) || b.mean - a.mean;
}

/** The lineup to play for the step: the likeliest one, or the one with most points when the shown chance is the same. */
export function bestForStep(styles: NonNullable<ReturnType<typeof pickStyles>>) {
  return byStepThenPoints(styles.max, styles.aggressive) <= 0 ? styles.max : styles.aggressive;
}
