import { describe, expect, it } from "vitest";
import { buildData, fitShrunk, recalibrate, weekOf, type LearnGame, type LearnRow } from "../learn";
import { blendWith, type BlendInput, type BlendWeights } from "../scoring";
import type { MatchSnapshot } from "../snapshot";
import weights from "../model-weights.json";

const prior = weights.prior as BlendWeights;
// Deterministic pseudo-random numbers.
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
const POS = ["Goalkeeper", "Defender", "Midfielder", "Forward"] as const;
const input = (): BlendInput => {
  const l15 = 30 + 30 * rnd();
  return { l5: l15 + 10 * gauss(), l15, mm: l15 + 5 * gauss(), lamOwn: 0.6 + 1.5 * rnd(), lamOpp: 0.6 + 1.5 * rnd(), home: rnd() < 0.5, pos: POS[Math.floor(rnd() * 4)] };
};
const WEEKS = ["2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"];
function synth(truth: BlendWeights, perWeek: number, noise = 15) {
  const rows: LearnRow[] = [];
  for (const week of WEEKS) for (let i = 0; i < perWeek; i++) {
    const x = input();
    rows.push({ week, game: `${week}-${Math.floor(i / 22)}`, p: `${week}-p${i}`, x, y: blendWith(truth, x) + noise * gauss() });
  }
  return rows;
}
/** One competition per game: 1 slot per position + extra, Nic owns a card of every player. */
function lineupGames(rows: LearnRow[]): LearnGame[] {
  const byGame = new Map<string, LearnRow[]>();
  for (const r of rows) (byGame.get(r.game) ?? byGame.set(r.game, []).get(r.game)!).push(r);
  return [...byGame.values()].map((rs) => ({
    week: rs[0].week,
    game: rs[0].game,
    comps: [{ lb: "x", slots: [["Goalkeeper"], ["Defender"], ["Midfielder"], ["Forward"], ["Defender", "Midfielder", "Forward"]], cap: null, minInSeason: 0, captainBonus: 0.5,
      pool: rs.map((r) => ({ card: `c-${r.p}`, player: r.p, name: r.p, positions: [r.x.pos], mult: 1, cost: 0, inSeason: true })) }],
    players: Object.fromEntries(rs.map((r) => [r.p, { x: r.x, pred: 0, playable: true, games: 1 }])),
    scores: Object.fromEntries(rs.map((r) => [r.p, r.y])),
  }));
}

describe("weekOf", () => {
  it("groups by the Monday of the week", () => {
    expect(weekOf("2026-12-06T20:00:00Z")).toBe("2026-11-30");
    expect(weekOf("2026-12-07T10:00:00Z")).toBe("2026-12-07");
  });
});

describe("fitShrunk", () => {
  it("stays on the prior without data and moves toward the data as rows grow", () => {
    const truth = { ...prior, l5: 0.25, l15: 0.05 };
    const rows = synth(truth, 2000, 5);
    expect(fitShrunk([], prior, 1000)).toEqual(prior);
    const strong = fitShrunk(rows, prior, 1e7);
    expect(Math.abs(strong.l5 - prior.l5)).toBeLessThan(0.01);
    const free = fitShrunk(rows, prior, 0);
    expect(free.l5).toBeCloseTo(0.25, 1);
    const mid = fitShrunk(rows, prior, 8000);
    expect(mid.l5).toBeGreaterThan(prior.l5 + 0.02);
    expect(mid.l5).toBeLessThan(free.l5);
  });
});

describe("recalibrate", () => {
  it("waits for enough data", () => {
    const rows = synth(prior, 30);
    expect(recalibrate(rows.slice(0, 50), [], prior, prior).status).toBe("too-little-data");
  });

  it("adopts new weights when the real scores follow a different mix, and reports the points gained", () => {
    seed = 11;
    // Recent form matters much more than the prior thinks, and the match model less.
    const truth = { ...prior, l5: 0.45, l15: 0.05, matchModel: 0.05, const: 18 };
    const rows = synth(truth, 600);
    const r = recalibrate(rows, lineupGames(rows), prior, prior);
    expect(r.status).toBe("adopted");
    expect(r.test!.rmseLearned).toBeLessThan(r.test!.rmsePrior);
    expect(r.test!.ptsLearned).toBeGreaterThanOrEqual(r.test!.ptsPrior);
    expect(r.weights.l5).toBeGreaterThan(prior.l5 + 0.1);
    expect(r.changes.find((c) => c.feature === "l5")).toBeTruthy();
  });

  it("keeps the current weights when the prior is already right", () => {
    seed = 3;
    const rows = synth(prior, 150, 25);
    const r = recalibrate(rows, lineupGames(rows), prior, prior);
    if (r.status === "adopted") {
      // Allowed only if it really did better on unseen weeks; then it must stay close to the prior.
      expect(r.test!.rmseLearned).toBeLessThan(r.test!.rmsePrior);
      expect(Math.abs(r.weights.l5 - prior.l5)).toBeLessThan(0.15);
    } else expect(r.weights).toEqual(prior);
  });
});

describe("buildData", () => {
  it("uses only starters with odds-based inputs to fit, and lets out / injured players out of the lineups", () => {
    const x = input();
    const snap = {
      gameId: "g1",
      date: "2026-12-08T20:00:00Z",
      comps: [{ lb: "l", captainBonus: 0.5, rules: { slots: [["Forward"]], cap: null, minInSeason: 0 }, pool: [] }],
      players: [
        { p: "a", team: "t", pos: "Forward", pred: 50, xi: "in", off: false, games: 1, x },
        { p: "b", team: "t", pos: "Forward", pred: 40, xi: "out", off: false, games: 1, x },
        { p: "c", team: "t", pos: "Forward", pred: 40, xi: null, off: true, games: 1 },
      ],
    } as unknown as MatchSnapshot;
    const { rows, games } = buildData([snap], {
      g1: { final: true, players: { a: { score: 61, started: true }, b: { score: 12, started: false }, c: { score: 0, started: false } } },
    });
    expect(rows.map((r) => [r.p, r.y])).toEqual([["a", 61]]);
    expect(games).toHaveLength(0); // empty pool → nothing to test lineups on
    expect(buildData([snap], { g1: { final: false, players: {} } }).rows).toHaveLength(0);
  });
});
