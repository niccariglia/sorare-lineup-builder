import { describe, expect, it } from "vitest";
import { teamsAndLogos } from "../sorare/load";

describe("teamsAndLogos", () => {
  it("keeps short names and logos of both teams and the league logo", () => {
    const r = teamsAndLogos([
      {
        id: "g1",
        date: "2026-12-02T19:30:00Z",
        competition: { slug: "premier-league-gb-eng", pictureUrl: "https://x/pl.png" },
        homeTeam: { slug: "chelsea-london", name: "Chelsea FC", shortName: "Chelsea", pictureUrl: "https://x/che.png" },
        awayTeam: { slug: "crystal-palace-london", name: "Crystal Palace FC", shortName: null, pictureUrl: null },
      },
    ]);
    expect(r.teams["chelsea-london"]).toEqual({ name: "Chelsea", logo: "https://x/che.png" });
    expect(r.teams["crystal-palace-london"]).toEqual({ name: "Crystal Palace FC", logo: null });
    expect(r.leagueLogos["premier-league-gb-eng"]).toBe("https://x/pl.png");
  });
});
