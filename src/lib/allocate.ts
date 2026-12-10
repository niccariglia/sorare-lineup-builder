import { chanceOf, lineupRisk } from "./hit";
import { solveLineup, type Candidate, type Solution } from "./optimizer";
import { candidatesFor } from "./plan";
import type { Projection } from "./scoring";
import type { GalleryData, LeaderboardRules } from "./types";

/**
 * "Piano della giornata" (Nic, 2026-12-10): every Limited card goes to ONE competition of the Game Week, in Nic's
 * order of priority:
 *   1. Pro Hot Streak (best cards, the step that pays most first),
 *   2. In Season Limited (LaLiga, Premier League),
 *   3. Stanze (uncapped Limited arena, every league),
 *   4. Classic 7 players (Champion, then All Star).
 * Each competition takes the best lineup left. When two lineups are almost equal for a competition (same chance of
 * the step in Pro, ≤1 point elsewhere), the one leaving better cards to the next competitions is taken.
 */

export type Kind = "pro" | "inseason" | "stanze" | "classic";

export interface Level {
  kind: Kind;
  lb: LeaderboardRules;
  /** Pro: step to reach. */
  target?: number;
}

export interface Allocated {
  level: Level;
  sol: Solution | null;
  /** Pro: the game day the lineup uses, its expected total, spread and chance of the step. */
  day?: string;
  mean?: number;
  chance?: number;
  /** Best total this competition would have with every card (nothing taken before it). */
  alone: number | null;
  pool: Candidate[];
}

const dayOf = (s: string) =>
  new Date(s).toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Rome" });

const COUNTRY_LEAGUE: Record<string, string> = { spain: "laliga-es", england: "premier-league-gb-eng", europe: "uefa-champions-league" };
export const leagueOf = (lb: LeaderboardRules) => COUNTRY_LEAGUE[/_(spain|england|europe)_/.exec(lb.slug)?.[1] ?? ""] ?? lb.competitions[0];

/** The competitions in Nic's order. `pro` are the Hot Streak ones (rules of the main data), `extra` the plan's. */
export function planLevels(g: GalleryData, pro: LeaderboardRules[], extra: LeaderboardRules[]): Level[] {
  const target = (lb: LeaderboardRules) => g.stepTargets?.[leagueOf(lb)];
  const proLv = pro
    .map((lb) => ({ kind: "pro" as const, lb, target: target(lb) }))
    // The step that pays most first: highest target.
    .sort((a, b) => (b.target ?? 0) - (a.target ?? 0));
  const by = (re: RegExp) => extra.filter((l) => re.test(l.slug));
  return [
    ...proLv,
    ...by(/in_season_spain_limited$/).map((lb) => ({ kind: "inseason" as const, lb })),
    ...by(/in_season_england_limited$/).map((lb) => ({ kind: "inseason" as const, lb })),
    ...by(/all_star_arena_limited_uncapped$/).map((lb) => ({ kind: "stanze" as const, lb })),
    ...by(/all_seasons_champions_limited$/).map((lb) => ({ kind: "classic" as const, lb })),
    ...by(/all_seasons_all_star_limited$/).map((lb) => ({ kind: "classic" as const, lb })),
  ];
}

interface Option {
  sol: Solution;
  /** What the competition itself cares about: chance of the step (Pro) or points. */
  primary: number;
  mean: number;
  chance?: number;
  day?: string;
}

const K = (lb: LeaderboardRules) => ({ slots: lb.slots, cap: lb.cap, minInSeason: lb.minInSeason, captainBonus: lb.captainBonus });

/** The best lineups of one competition with the cards still free, best first. */
function options(level: Level, g: GalleryData, proj: Record<string, Projection>, used: Set<string>, topN: number) {
  const cands = candidatesFor(level.lb, g.cards, g.players, proj, used);
  if (level.kind !== "pro") {
    const { solutions } = solveLineup(cands, K(level.lb), topN);
    return { cands, opts: solutions.map((s) => ({ sol: s, primary: s.total, mean: s.total })) as Option[] };
  }
  // Hot Streak: one lineup of one league's games of the same day; best chance of the step.
  const league = leagueOf(level.lb);
  const days = new Map<string, Set<string>>();
  for (const c of cands)
    for (const gm of g.players[c.player]?.games ?? [])
      if (gm.competitionSlug === league) {
        const d = dayOf(gm.date);
        if (!days.has(d)) days.set(d, new Set());
        days.get(d)!.add(c.player);
      }
  const out: Option[] = [];
  for (const [day, players] of days) {
    const pool = cands.filter((c) => players.has(c.player));
    if (pool.length < level.lb.slots.length) continue;
    const { solutions } = solveLineup(pool, K(level.lb), 12);
    if (!solutions.length) continue;
    const r = solutions.map((s) => ({ s, ...lineupRisk(s, proj, level.lb.captainBonus, g.players) }));
    const target = level.target ?? r[0].mean + 40;
    // By chance of the step: the "aggressive" lineup and the ones close to it.
    r.map((x) => ({ sol: x.s, mean: x.mean, chance: chanceOf(x.mean, x.sd, target) }))
      .sort((a, b) => b.chance - a.chance || b.mean - a.mean)
      .slice(0, topN)
      .forEach((x) => out.push({ ...x, primary: x.chance, day }));
  }
  out.sort((a, b) => b.primary - a.primary || b.mean - a.mean);
  return { cands, opts: out };
}

/** Points of the next competitions when each simply takes its best lineup (the look-ahead of a choice). */
function greedyRest(levels: Level[], g: GalleryData, proj: Record<string, Projection>, used: Set<string>) {
  const u = new Set(used);
  let total = 0;
  for (const lv of levels) {
    const best = options(lv, g, proj, u, 1).opts[0];
    if (!best) continue;
    total += best.mean;
    best.sol.picks.forEach((c) => u.add(c.id));
  }
  return total;
}

/** Near-equal lineups: the same chance of the step (within 1 point of %) in Pro, ≤1 point elsewhere. */
const near = (lv: Level, best: Option, o: Option) => (lv.kind === "pro" ? best.primary - o.primary <= 0.01 : best.primary - o.primary <= 1);

export function allocate(levels: Level[], g: GalleryData, proj: Record<string, Projection>, smart = true) {
  const used = new Set<string>();
  const out: Allocated[] = [];
  levels.forEach((lv, i) => {
    const { cands, opts } = options(lv, g, proj, used, smart ? 6 : 1);
    const alone = options(lv, g, proj, new Set(), 1).opts[0];
    let pick = opts[0];
    if (smart && pick && i < levels.length - 1) {
      const rest = levels.slice(i + 1);
      let bestScore = -Infinity;
      for (const o of opts.filter((o) => near(lv, opts[0], o)).slice(0, 6)) {
        const u = new Set(used);
        o.sol.picks.forEach((c) => u.add(c.id));
        // Tiny tie-break on the competition's own value, so a real loss here is never traded for nothing.
        const score = greedyRest(rest, g, proj, u) + (lv.kind === "pro" ? o.chance! * 100 : o.mean) * 0.01;
        if (score > bestScore) {
          bestScore = score;
          pick = o;
        }
      }
    }
    if (pick) pick.sol.picks.forEach((c) => used.add(c.id));
    out.push({
      level: lv,
      sol: pick?.sol ?? null,
      day: pick?.day,
      mean: pick?.mean,
      chance: pick?.chance,
      alone: alone?.mean ?? null,
      pool: cands,
    });
  });
  return out;
}

/** Points of the non-Pro competitions (Pro is judged on the chance of the step). */
export const pointsAfterPro = (a: Allocated[]) => a.filter((x) => x.level.kind !== "pro").reduce((s, x) => s + (x.mean ?? 0), 0);
