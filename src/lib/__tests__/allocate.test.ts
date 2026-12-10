import { describe, expect, it } from "vitest";
import { demoHotStreak } from "../demo";
import { allocate, planLevels } from "../allocate";
import { projectAll } from "../plan";
import { assumeStarters } from "../scoring";

describe("piano della giornata", () => {
  const g = demoHotStreak().weeks[0];
  const proj = assumeStarters(projectAll(g), g.players);
  const lbs = g.leaderboards.filter((l) => l.rarityType === "limited");
  // The same rules used as In Season and Classic-like competitions after the Pro one.
  const extra = [
    { ...lbs[0], slug: "x-in_season_spain_limited" },
    { ...lbs[0], slug: "x-all_seasons_all_star_arena_limited_uncapped", minInSeason: 0, competitions: [] },
  ];
  const levels = planLevels(g, [], extra);

  it("never uses a card twice", () => {
    for (const smart of [true, false]) {
      const ids = allocate(levels, g, proj, smart).flatMap((a) => a.sol?.picks.map((c) => c.id) ?? []);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it("the smart choice never makes the first competition worse by more than 1 point", () => {
    const [a] = allocate(levels, g, proj, true);
    const [b] = allocate(levels, g, proj, false);
    expect((b.mean ?? 0) - (a.mean ?? 0)).toBeLessThanOrEqual(1);
  });
});
