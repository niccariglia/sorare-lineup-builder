import { describe, expect, it } from "vitest";
import { solveLineup, type Candidate, type Constraints } from "../optimizer";
import type { Position } from "../types";

const POS: Position[] = ["Goalkeeper", "Defender", "Midfielder", "Forward"];
const FIVE: Position[][] = [["Goalkeeper"], ["Defender"], ["Midfielder"], ["Forward"], ["Defender", "Midfielder", "Forward"]];
const SEVEN: Position[][] = [
  ["Goalkeeper"], ["Defender"], ["Defender"], ["Midfielder"], ["Midfielder"], ["Forward"], ["Defender", "Midfielder", "Forward"],
];

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

function randomCards(n: number, r: () => number): Candidate[] {
  return Array.from({ length: n }, (_, i) => {
    const score = 20 + r() * 60;
    return {
      id: `c${i}`,
      player: `p${Math.floor(r() * n * 0.7)}`, // some players have several cards
      positions: [POS[Math.floor(r() * 4)]],
      score,
      value: score * (1 + Math.floor(r() * 3) * 0.05),
      cost: 20 + r() * 60,
      inSeason: r() < 0.6,
    };
  });
}

/** Exhaustive reference: every assignment of distinct players to slots. */
function brute(cands: Candidate[], k: Constraints) {
  let best = -Infinity;
  const used = new Set<string>();
  const rec = (i: number, v: number, c: number, ins: number, mx: number) => {
    if (c > (k.cap ?? Infinity)) return;
    if (i === k.slots.length) {
      if (ins >= k.minInSeason) best = Math.max(best, v + k.captainBonus * mx);
      return;
    }
    for (const x of cands) {
      if (used.has(x.player) || !x.positions.some((p) => k.slots[i].includes(p))) continue;
      used.add(x.player);
      rec(i + 1, v + x.value, c + x.cost, ins + (x.inSeason ? 1 : 0), Math.max(mx, x.score));
      used.delete(x.player);
    }
  };
  rec(0, 0, 0, 0, 0);
  return best;
}

describe("solveLineup", () => {
  it("matches brute force on random 5-card instances with cap, in-season and captain", () => {
    const r = rng(42);
    for (let t = 0; t < 150; t++) {
      const cands = randomCards(18, r);
      const k: Constraints = {
        slots: FIVE,
        cap: t % 2 ? 200 + r() * 80 : null,
        minInSeason: t % 3 === 0 ? 4 : 0,
        captainBonus: t % 2 ? 0.2 : 0.5,
      };
      const ref = brute(cands, k);
      const { solutions } = solveLineup(cands, k, 1);
      if (ref === -Infinity) expect(solutions.length).toBe(0);
      else expect(solutions[0].total).toBeCloseTo(ref, 6);
    }
  });

  it("matches brute force on 7-card lineups", () => {
    const r = rng(3);
    for (let t = 0; t < 15; t++) {
      const cands = randomCards(14, r);
      const k: Constraints = { slots: SEVEN, cap: t % 2 ? 330 : null, minInSeason: t % 3 ? 0 : 4, captainBonus: 0.5 };
      const ref = brute(cands, k);
      const { solutions } = solveLineup(cands, k, 1);
      if (ref === -Infinity) expect(solutions.length).toBe(0);
      else expect(solutions[0].total).toBeCloseTo(ref, 6);
    }
  });

  it("returns distinct, valid, sorted alternatives", () => {
    const cands = randomCards(60, rng(7));
    const k: Constraints = { slots: FIVE, cap: 260, minInSeason: 0, captainBonus: 0.2 };
    const { solutions } = solveLineup(cands, k, 3);
    expect(solutions.length).toBe(3);
    const keys = solutions.map((s) => s.picks.map((p) => p.id).sort().join());
    expect(new Set(keys).size).toBe(3);
    for (const s of solutions) {
      expect(s.capUsed).toBeLessThanOrEqual(260);
      expect(new Set(s.picks.map((p) => p.player)).size).toBe(5);
    }
    expect(solutions[0].total).toBeGreaterThanOrEqual(solutions[1].total);
  });

  it("solves a large gallery (1500 cards, 7 slots, cap) quickly and exactly", () => {
    const cands = randomCards(1500, rng(99));
    const k: Constraints = { slots: SEVEN, cap: 330, minInSeason: 4, captainBonus: 0.5 };
    const { solutions, stats } = solveLineup(cands, k, 3);
    expect(solutions.length).toBe(3);
    expect(stats.exact).toBe(true);
    expect(stats.ms).toBeLessThan(2000);
  });
});
