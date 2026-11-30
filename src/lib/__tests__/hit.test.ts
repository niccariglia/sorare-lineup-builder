import { describe, expect, it } from "vitest";
import { hitChance, lineupRisk, pickStyles } from "../hit";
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
  it("is about 50% at the expected total and falls for higher steps", () => {
    const { mean } = lineupRisk(sol, p, 0.5, same);
    expect(mean).toBeCloseTo(330);
    expect(hitChance(sol, p, 0.5, 330, same)).toBeCloseTo(0.5, 1);
    expect(hitChance(sol, p, 0.5, 440, same)).toBeLessThan(0.15);
  });
  it("a keeper and defender of the same team swing together more than across teams", () => {
    const mixed = { ...same, a: pl("a", "Goalkeeper", "team-b") };
    expect(lineupRisk(sol, p, 0.5, same).sd).toBeGreaterThan(lineupRisk(sol, p, 0.5, mixed).sd);
  });
  it("returns the three styles", () => {
    const st = pickStyles([sol], p, 0.5, same, 400)!;
    expect(st.max.sol).toBe(sol);
    expect(st.target).toBe(400);
  });
});
