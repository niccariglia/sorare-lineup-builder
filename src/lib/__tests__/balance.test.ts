import { describe, expect, it } from "vitest";
import { makeTrack, winsValue } from "../sorare/balance";

const won = [{ level: 2, count: 3 }];
const steps = [
  { level: 0, rewardConfigs: [] },
  { level: 1, rewardConfigs: [{ __typename: "MonetaryRewardConfig", amount: { eurCents: null, usdCents: 1000 } }] },
];

describe("makeTrack", () => {
  it("counts every win at its normal value without a known launch boost (friends)", () => {
    const [s] = makeTrack("football-pro-27-spain", "LaLiga", "laliga", won, steps, 0.9).steps;
    expect(s).toMatchObject({ step: 1, count: 3, boosted: 0, eur: 9 });
    expect(s.eur * winsValue(s)).toBe(27);
  });
  it("multiplies only the boosted runs (Nic)", () => {
    const [s] = makeTrack("football-pro-27-spain", "LaLiga", "laliga", won, steps, 0.9, { runs: 1, multiplier: 3 }).steps;
    expect(winsValue(s)).toBe(5);
  });
});
