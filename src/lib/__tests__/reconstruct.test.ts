import { describe, expect, it } from "vitest";
import { demoGallery } from "../demo";
import { reconstructMatch } from "../reconstruct";

describe("reconstructMatch", () => {
  it("uses the Sorare projection and the official XI only, and marks the result as reconstructed", () => {
    const g = demoGallery();
    const kickoff = "2026-11-29T15:00:00Z";
    const ids = Object.keys(g.players);
    for (const p of Object.values(g.players)) p.games = [{ ...p.games[0], date: kickoff, gameId: "G1" }];
    // Official XI of Inter: only half of its players start; the others must never be picked.
    const inter = ids.filter((s) => g.players[s].clubSlug === "inter");
    const starters = inter.filter((_, i) => i % 2 === 0);
    const benched = new Set(inter.filter((_, i) => i % 2 === 1));
    // The bench players get the highest projection, so only the XI rule can keep them out.
    const projected = Object.fromEntries(ids.map((s) => [s, benched.has(s) ? 90 : 40]));
    const snap = reconstructMatch(g, "G1", projected, { gameId: "G1", starters: { inter: starters } });
    expect(snap?.reconstructed).toBe(true);
    expect(snap?.official).toBe(true);
    const picked = snap!.comps.flatMap((c) => c.lineups.flatMap((l) => l.picks.map((p) => p.player)));
    expect(picked.length).toBeGreaterThan(0);
    expect(picked.some((p) => benched.has(p))).toBe(false);
    for (const c of snap!.comps) for (const l of c.lineups) for (const p of l.picks) expect(p.expected).toBe(40);
  });
});
