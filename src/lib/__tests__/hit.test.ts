import { describe, expect, it } from "vitest";
import { STEP_SHIFT, bestForStep, byStepThenPoints, chanceOf, hitChance, lineupRisk, pickStyles } from "../hit";
import type { Solution } from "../optimizer";
import type { Projection } from "../scoring";
import type { PlayerInfo } from "../types";

const pick = (id: string, score: number) => ({ id, player: id, positions: [], value: score, score, cost: 0, inSeason: true });
const proj = (ifPlays: number, pPlay: number): Projection => ({ expected: ifPlays * pPlay, ifPlays, pPlay, reasons: [], ifStarts: ifPlays, matchFactor: 1 });
const pl = (slug: string, position: string, club: string) =>
  ({ slug, position, clubSlug: club, games: [{ gameId: "g1", date: "d", home: true, opponentSlug: "", opponentName: "", competitionSlug: "" }] }) as unknown as PlayerInfo;

const roles = ["Goalkeeper", "Defender", "Midfielder", "Forward", "Forward"];
const picks = ["a", "b", "c", "d", "e"].map((x) => pick(x, 60));
const sol = { picks, captain: picks[4], total: 330 } as unknown as Solution;
const p = Object.fromEntries(picks.map((c) => [c.player, proj(60, 1)]));
const same = Object.fromEntries(picks.map((c, i) => [c.player, pl(c.player, roles[i], "team-a")]));

describe("hit", () => {
  it("is about 50% at the expected total minus the optimism correction and falls for higher steps", () => {
    const { mean } = lineupRisk(sol, p, 0.5, same);
    expect(mean).toBeCloseTo(330);
    expect(hitChance(sol, p, 0.5, 330 - STEP_SHIFT, same)).toBeCloseTo(0.5, 2);
    expect(hitChance(sol, p, 0.5, 330, same)).toBeLessThanOrEqual(0.5);
    expect(hitChance(sol, p, 0.5, 440, same)).toBeLessThan(0.15);
  });
  it("a keeper and defender of the same team swing together more than across teams", () => {
    const mixed = { ...same, a: pl("a", "Goalkeeper", "team-b") };
    expect(lineupRisk(sol, p, 0.5, same).sd).toBeGreaterThan(lineupRisk(sol, p, 0.5, mixed).sd);
  });
  it("the optimism correction lowers the chance", () => {
    expect(chanceOf(330, 50, 350, 10)).toBeLessThan(chanceOf(330, 50, 350, 0));
    expect(chanceOf(330, 50, 320, 10)).toBeCloseTo(0.5, 5);
  });
  it("returns the three styles", () => {
    const st = pickStyles([sol], p, 0.5, same, 400)!;
    expect(st.max.sol).toBe(sol);
    expect(st.target).toBe(400);
  });
});

describe("pickStyles", () => {
  it("picks a correlated stack as aggressive when the step is far above the best total", () => {
    const mk = (ids: string[], total: number) => {
      const ps = ids.map((x) => pick(x, 66));
      return { picks: ps, captain: ps[0], total } as unknown as Solution;
    };
    // A: players of two teams (steadier). B: all five from one team (they swing together).
    const players: Record<string, PlayerInfo> = {
      g1: pl("g1", "Goalkeeper", "x"), d1: pl("d1", "Defender", "y"), d2: pl("d2", "Defender", "x"), m1: pl("m1", "Midfielder", "y"), f1: pl("f1", "Forward", "x"),
      g2: pl("g2", "Goalkeeper", "z"), d3: pl("d3", "Defender", "z"), d4: pl("d4", "Defender", "z"), m2: pl("m2", "Midfielder", "z"), f2: pl("f2", "Forward", "z"),
    };
    const pr = Object.fromEntries(Object.keys(players).map((k) => [k, proj(["g2", "d3", "d4", "m2", "f2"].includes(k) ? 65 : 66, 1)]));
    const A = mk(["f1", "g1", "d1", "m1", "d2"], 363);
    const B = mk(["f2", "g2", "d3", "m2", "d4"], 357);
    const st = pickStyles([A, B], pr, 0.5, players, 440)!;
    expect(st.max.sol).toBe(A);
    expect(st.aggressive.sol).toBe(B);
    expect(st.aggressive.chance).toBeGreaterThan(st.max.chance);
  });
});

describe("order of the ways to reach the step", () => {
  const way = (chance: number, mean: number) => ({ chance, mean, sd: 50, sol });

  it("puts the likeliest first and more points first at the same shown percentage", () => {
    const list = [way(0.991, 427), way(0.6, 450), way(0.988, 444)].sort(byStepThenPoints);
    expect(list.map((x) => x.mean)).toEqual([444, 427, 450]);
  });

  it("plays the most points unless another lineup is visibly likelier", () => {
    const styles = (max: number, aggressive: number) => ({ target: 300, max: way(max, 444), aggressive: way(aggressive, 440), moderate: way(max, 430) });
    expect(bestForStep(styles(0.988, 0.991)).mean).toBe(444);
    expect(bestForStep(styles(0.4, 0.45)).mean).toBe(440);
  });
});
