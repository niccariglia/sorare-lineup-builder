import { describe, expect, it } from "vitest";
import { hindsightBest, type SnapComp } from "../snapshot";

const card = (id: string, pos: "Goalkeeper" | "Defender" | "Midfielder" | "Forward", mult = 1) => ({
  card: id,
  player: id,
  name: id.toUpperCase(),
  positions: [pos],
  mult,
  cost: 40,
  inSeason: true,
});

describe("hindsightBest", () => {
  const comp: SnapComp = {
    lb: "lb",
    mode: "pro",
    league: "laliga-es",
    name: "x",
    rarity: "limited",
    step: null,
    captainBonus: 0.5,
    lineups: [],
    rules: { slots: [["Goalkeeper"], ["Defender"], ["Midfielder"], ["Forward"], ["Defender", "Midfielder", "Forward"]], cap: null, minInSeason: 0 },
    pool: [card("g", "Goalkeeper"), card("d", "Defender"), card("m", "Midfielder"), card("f", "Forward", 1.1), card("f2", "Forward"), card("m2", "Midfielder")],
  };
  it("picks the best five by real points, with captain and bonuses", () => {
    const b = hindsightBest(comp, { g: 50, d: 40, m: 30, f: 80, f2: 20, m2: 60 })!;
    // f 80×1.1 + captain 40, m2 60, g 50, d 40, m 30 (m2 takes the extra slot over f2 20).
    expect(b.total).toBeCloseTo(88 + 40 + 60 + 50 + 40 + 30, 1);
    expect(b.picks.find((p) => p.captain)!.name).toBe("F");
  });
  it("is null without the card list", () => {
    expect(hindsightBest({ ...comp, pool: undefined }, {})).toBeNull();
  });
});
