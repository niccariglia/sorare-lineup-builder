import { describe, expect, it } from "vitest";
import { hitChance } from "../hit";
import type { Solution } from "../optimizer";
import type { Projection } from "../scoring";

const pick = (id: string, score: number) => ({ id, player: id, positions: [], value: score, score, cost: 0, inSeason: true });
const proj = (ifPlays: number, pPlay: number): Projection => ({ expected: ifPlays * pPlay, ifPlays, pPlay, reasons: [], ifStarts: ifPlays, matchFactor: 1 });

const picks = ["a", "b", "c", "d", "e"].map((x) => pick(x, 60));
const sol = { picks, captain: picks[0], total: 330 } as unknown as Solution;
const p = Object.fromEntries(picks.map((c) => [c.player, proj(60, 1)]));

describe("hitChance", () => {
  it("is about 50% at the expected total and falls for higher steps", () => {
    const mid = hitChance(sol, p, 0.5, 330, 20000);
    expect(mid).toBeGreaterThan(0.4);
    expect(mid).toBeLessThan(0.6);
    expect(hitChance(sol, p, 0.5, 440, 20000)).toBeLessThan(0.1);
  });
  it("is 0 when nobody plays", () => {
    const none = Object.fromEntries(picks.map((c) => [c.player, proj(60, 0)]));
    expect(hitChance(sol, none, 0.5, 1)).toBe(0);
  });
});
