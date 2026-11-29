import { describe, expect, it } from "vitest";
import { recentForm } from "../scoring";

describe("recentForm", () => {
  it("weighs the last 3 games more", () => {
    // Same scores, hot streak at the start (most recent) vs at the end.
    expect(recentForm([80, 80, 80, 40, 40])!).toBeGreaterThan(recentForm([40, 40, 80, 80, 80])!);
  });
  it("skips games not played", () => {
    expect(recentForm([60, null, 60, null, null])).toBe(60);
  });
  it("needs at least two games", () => {
    expect(recentForm([70, null, null, null, null])).toBeNull();
    expect(recentForm(undefined)).toBeNull();
  });
});
