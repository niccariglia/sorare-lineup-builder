import type { Solution } from "./optimizer";
import type { Projection } from "./scoring";

/**
 * Chance that a lineup reaches the step (e.g. 440 points), by simulation.
 * Each player plays with his probability of playing; when he plays his score varies around the expected one
 * (Sorare scores swing a lot: spread ≈ 40% of the expected score, at least 15 points, between 0 and 100).
 * Players are treated as independent, so a full stack of one team is a bit more swingy than this says.
 */
export function hitChance(
  sol: Solution,
  proj: Record<string, Projection>,
  captainBonus: number,
  target: number,
  runs = 4000,
  rand: () => number = Math.random,
): number {
  const parts = sol.picks.map((c) => {
    const pr = proj[c.player];
    const pPlay = pr?.pPlay ?? 0;
    const ifPlays = pr?.ifPlays ?? 0;
    // Card multiplier (bonuses) and captain bonus, applied to the raw score.
    const mult = (c.score > 0 ? c.value / c.score : 1) + (sol.captain.id === c.id ? captainBonus : 0);
    return { pPlay, ifPlays, sd: Math.max(15, 0.4 * ifPlays), mult };
  });
  const normal = () => {
    const u = Math.max(rand(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
  };
  let hits = 0;
  for (let r = 0; r < runs; r++) {
    let total = 0;
    for (const p of parts) {
      if (rand() >= p.pPlay) continue;
      total += Math.min(100, Math.max(0, p.ifPlays + p.sd * normal())) * p.mult;
    }
    if (total >= target) hits++;
  }
  return hits / runs;
}
