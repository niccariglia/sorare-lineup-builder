import { describe, expect, it } from "vitest";
import { projectPlayer } from "../scoring";
import { clubForm } from "../sorare/history";
import type { PlayerInfo } from "../types";

const base: PlayerInfo = {
  slug: "p", name: "P", position: "Midfielder", age: 25, clubSlug: "a", clubName: "A", leagueSlug: "laliga-es",
  l5: 50, l15: 50, recent: [50, 50, 50, 50, 50], clubL5: 50, clubL15: 50, apps5: 5, apps15: 15,
  playingStatus: "STARTER", projectedScore: null, starterOdds: null, subOdds: null, injured: false, injuryNote: null, suspended: false,
  games: [{ date: "2030-01-01T00:00:00Z", home: true, opponentSlug: "b", opponentName: "B" }] as PlayerInfo["games"],
  teamRank: null, opponentRank: null, side: null, matchup: null,
};

describe("model v3 (backtest changes)", () => {
  it("blends in the long average", () => {
    expect(projectPlayer({ ...base, l40: 70 }).ifStarts).toBeGreaterThan(projectPlayer(base).ifStarts);
  });
  it("uses the long average for players back after missing games", () => {
    const back = projectPlayer({ ...base, recent: [null, null, 30, 30, 30], dnpStreak: 2, l40: 60 });
    expect(back.ifStarts).toBeCloseTo(60 * 1.02, 1);
  });
  it("adds a bonus for set-piece takers", () => {
    expect(projectPlayer({ ...base, setPieces90: 6 }).ifStarts - projectPlayer({ ...base, setPieces90: 1 }).ifStarts).toBeCloseTo(3 * 1.02, 1);
  });
  it("favours the stronger team", () => {
    expect(projectPlayer({ ...base, teamGd: 1.5, opponentGd: -1 }).ifStarts).toBeGreaterThan(projectPlayer({ ...base, teamGd: -1, opponentGd: 1.5 }).ifStarts);
  });
});

describe("clubForm dnpStreak", () => {
  it("counts club games missed in a row, ignoring national-team games", () => {
    const g = (score: number, competition = "laliga-es") => ({ score, competition });
    expect(clubForm([g(0), g(60, "uefa-nations-league"), g(0), g(55)]).dnpStreak).toBe(2);
    expect(clubForm([g(40), g(0)]).dnpStreak).toBe(0);
  });
});
