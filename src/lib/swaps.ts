import type { Candidate, Solution } from "./optimizer";
import type { LeaderboardRules } from "./types";

export interface Swap {
  card: Candidate;
  /** Lineup total after the swap minus the current total (captain recomputed). */
  gap: number;
}

/** Gaps within this many points are "a coin toss": the app highlights them so Nic can choose himself. */
export const CLOSE_GAP = 1;

/**
 * For each slot of the lineup, the best `n` cards of other players that could take that slot alone,
 * keeping every competition rule (positions, cap, In-Season minimum). The gap is the change of the whole
 * lineup total, captain included, so it can be compared with the shown points directly.
 */
export function closestSwaps(sol: Solution, lb: LeaderboardRules, pool: Candidate[], n = 2): Swap[][] {
  const inLineup = new Set(sol.picks.map((c) => c.player));
  const cap = lb.cap ?? Infinity;
  const kb = lb.captainBonus;
  const base = sol.picks.reduce((s, c) => s + c.value, 0);
  return sol.picks.map((cur, i) => {
    const slot = lb.slots[i];
    const others = sol.picks.filter((_, j) => j !== i);
    const otherMax = others.reduce((m, c) => Math.max(m, c.score), 0);
    const otherIns = others.filter((c) => c.inSeason).length;
    const best = new Map<string, Swap>();
    for (const c of pool) {
      if (inLineup.has(c.player) || !c.positions.some((p) => slot.includes(p))) continue;
      if (sol.capUsed - cur.cost + c.cost > cap + 1e-9) continue;
      if (otherIns + (c.inSeason ? 1 : 0) < lb.minInSeason) continue;
      const total = base - cur.value + c.value + kb * Math.max(otherMax, c.score);
      const gap = total - sol.total;
      const prev = best.get(c.player);
      if (!prev || gap > prev.gap) best.set(c.player, { card: c, gap });
    }
    return [...best.values()].sort((a, b) => b.gap - a.gap).slice(0, n);
  });
}
