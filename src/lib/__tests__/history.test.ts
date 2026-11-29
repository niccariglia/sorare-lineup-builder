import { describe, expect, it } from "vitest";
import { clubForm, isNationalTeam } from "../sorare/history";

describe("clubForm", () => {
  it("recognises national-team competitions", () => {
    for (const s of ["uefa-nations-league", "fifa-world-cup", "world-cup-qualification-uefa", "uefa-euro", "international-friendlies"])
      expect(isNationalTeam(s)).toBe(true);
    for (const s of ["laliga-es", "premier-league-gb-eng", "uefa-champions-league", "uefa-europa-league", "uefa-europa-conference-league", "copa-del-rey"])
      expect(isNationalTeam(s)).toBe(false);
  });
  it("leaves national-team games out and goes further back (Cubarsí, Nov 2026)", () => {
    const g = (score: number, competition: string) => ({ score, competition });
    const f = clubForm([
      g(0, "uefa-champions-league"),
      g(0, "laliga-es"),
      g(10.96, "uefa-nations-league"),
      g(66.1, "uefa-nations-league"),
      g(54.28, "laliga-es"),
      g(65.84, "uefa-champions-league"),
      g(69.86, "laliga-es"),
    ]);
    expect(f.recent).toEqual([null, null, 54.28, 65.84, 69.86]);
    expect(f.nationalSkipped).toBe(2);
    expect(f.l5).toBeCloseTo((54.28 + 65.84 + 69.86) / 3);
  });
});
