import { describe, expect, it } from "vitest";
import { closestSwaps } from "../swaps";
import type { Candidate, Solution } from "../optimizer";
import type { LeaderboardRules } from "../types";

const c = (id: string, pos: Candidate["positions"], value: number, cost = 10, inSeason = true): Candidate => ({
  id, player: id, positions: pos, value, score: value, cost, inSeason,
});
const lb = { slots: [["Goalkeeper"], ["Forward"]], cap: 30, captainBonus: 0.5, minInSeason: 0 } as unknown as LeaderboardRules;

describe("closestSwaps", () => {
  const gk = c("gk", ["Goalkeeper"], 40);
  const fw = c("fw", ["Forward"], 60);
  const sol: Solution = { picks: [gk, fw], captain: fw, total: 40 + 60 + 30, capUsed: 20, inSeasonCount: 2 };
  it("ranks same-slot cards by the change of the whole total, captain included", () => {
    const pool = [gk, fw, c("fw2", ["Forward"], 59.5), c("fw3", ["Forward"], 50), c("fw4", ["Forward"], 30), c("gk2", ["Goalkeeper"], 39)];
    const s = closestSwaps(sol, lb, pool);
    expect(s[0].map((x) => [x.card.id, +x.gap.toFixed(2)])).toEqual([["gk2", -1]]);
    expect(s[1].map((x) => [x.card.id, +x.gap.toFixed(2)])).toEqual([["fw2", -0.75], ["fw3", -15]]);
  });
  it("skips cards that break the cap", () => {
    const s = closestSwaps(sol, lb, [c("fw2", ["Forward"], 59.5, 21)]);
    expect(s[1]).toEqual([]);
  });
});
