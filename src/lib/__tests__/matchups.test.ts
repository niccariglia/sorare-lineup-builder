import { describe, expect, it } from "vitest";
import { buildMatchupModel, sideOf, type Appearance } from "../sorare/matchups";

const app = (o: Partial<Appearance>): Appearance => ({
  gameId: "g", player: "p", team: "t", opponent: "o", league: "laliga-es",
  position: "Defender", formationPlace: 3, minutes: 90, score: 50, ...o,
});

describe("matchups", () => {
  it("maps formation places to sides", () => {
    expect(sideOf(2)).toBe("R");
    expect(sideOf(3)).toBe("L");
    expect(sideOf(11)).toBe("L");
    expect(sideOf(9)).toBe("C");
    expect(sideOf(0)).toBeNull();
  });

  it("finds a defence that concedes more on the left", () => {
    const apps: Appearance[] = [];
    for (let g = 0; g < 5; g++) {
      // "depor" concedes 70 to left backs and 40 to right backs; another team concedes 50 to both.
      apps.push(app({ gameId: `d${g}`, opponent: "depor", formationPlace: 3, score: 70, player: `l${g}` }));
      apps.push(app({ gameId: `d${g}`, opponent: "depor", formationPlace: 2, score: 40, player: `r${g}` }));
      apps.push(app({ gameId: `x${g}`, opponent: "other", formationPlace: 3, score: 50, player: "cancelo" }));
      apps.push(app({ gameId: `x${g}`, opponent: "other", formationPlace: 2, score: 50, player: "garcia" }));
    }
    const m = buildMatchupModel(apps);
    const left = m.vs("depor", "Deportivo", "Defender-L")!;
    const right = m.vs("depor", "Deportivo", "Defender-R")!;
    expect(left.conceded).toBe(70);
    expect(left.factor).toBeGreaterThan(1);
    expect(right.factor).toBeLessThan(1);
    expect(m.sideOf("cancelo")).toBe("L");
    expect(m.sideOf("garcia")).toBe("R");
    expect(Object.keys(m.table("depor", "Deportivo"))).toEqual(expect.arrayContaining(["Defender-L", "Defender-R"]));
  });

  it("ignores substitutes and short appearances", () => {
    const m = buildMatchupModel([app({ minutes: 20 }), app({ formationPlace: 0 })]);
    expect(m.sideOf("p")).toBeNull();
  });
});
