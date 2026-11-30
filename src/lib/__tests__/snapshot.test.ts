import { describe, expect, it } from "vitest";
import { actualTotal, leagueOfLeaderboard, type SnapLineup } from "../snapshot";
import type { LeaderboardRules } from "../types";

describe("actualTotal", () => {
  it("multiplies each real score by the card bonus and adds the captain bonus", () => {
    const l: SnapLineup = {
      style: "max",
      total: 0,
      chance: null,
      picks: [
        { card: "a", player: "p1", name: "A", position: "Forward", slot: "ATT", captain: true, mult: 1.1, expected: 50, picture: null },
        { card: "b", player: "p2", name: "B", position: "Defender", slot: "DIF", captain: false, mult: 1, expected: 40, picture: null },
        { card: "c", player: "p3", name: "C", position: "Midfielder", slot: "CEN", captain: false, mult: 1, expected: 40, picture: null },
      ],
    };
    // p1: 60 × 1.1 + 60 × 0.5 = 96; p2: 30; p3 did not play: 0.
    expect(actualTotal(l, 0.5, { p1: 60, p2: 30 })).toBe(96 + 30);
  });
});

describe("leagueOfLeaderboard", () => {
  it("reads the league from the competition slug", () => {
    const lb = (slug: string) => ({ slug }) as LeaderboardRules;
    expect(leagueOfLeaderboard(lb("x-in_season_spain_limited"))).toBe("laliga-es");
    expect(leagueOfLeaderboard(lb("x-set-divination_germany_common"))).toBe("bundesliga-de");
    expect(leagueOfLeaderboard(lb("x-set-divination_france_common"))).toBe("ligue-1-fr");
  });
});
