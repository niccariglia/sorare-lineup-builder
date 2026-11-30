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

import { expectedDecisive, lambdasFromOdds, parseOddsCsv, playerRates, projectMatch, slugForTeam } from "../match";

describe("match model", () => {
  it("turns bookmaker odds into expected goals", () => {
    // Strong home favourite.
    const [h, a] = lambdasFromOdds({ h: 1.4, d: 4.8, a: 8, over: 1.6, under: 2.4 });
    expect(h).toBeGreaterThan(1.8);
    expect(a).toBeLessThan(1);
  });
  it("gives 35 decisive points with no actions and more with expected goals", () => {
    expect(expectedDecisive(0, 0)).toBeCloseTo(35, 5);
    expect(expectedDecisive(0.5, 0)).toBeGreaterThan(40);
  });
  it("scores a striker higher against a weak defence", () => {
    const r = playerRates("Forward", [], 10);
    expect(projectMatch(r, false, 2.5, 0.8, 0).total).toBeGreaterThan(projectMatch(r, false, 0.8, 2.5, 0).total);
  });
  it("gives goalkeepers a clean-sheet chance", () => {
    const r = playerRates("Goalkeeper", [], 9);
    expect(projectMatch(r, true, 1.5, 0.5, 0).decisive).toBeGreaterThan(projectMatch(r, true, 1.5, 2.5, 0).decisive);
  });
  it("parses the football-data CSV and maps team names", () => {
    const csv = "Div,Date,Time,HomeTeam,AwayTeam,AvgH,AvgD,AvgA,Avg>2.5,Avg<2.5\nSP1,05/12/2026,18:30,Ath Madrid,Getafe,1.5,4.2,7.0,1.9,1.95";
    const [row] = parseOddsCsv(csv);
    expect(row.date).toBe("2026-12-05");
    expect(slugForTeam(row.home, ["atletico-madrid-madrid", "getafe-getafe-madrid"])).toBe("atletico-madrid-madrid");
    expect(slugForTeam("Girona", ["girona-girona", "getafe-getafe-madrid"])).toBe("girona-girona");
  });
});
