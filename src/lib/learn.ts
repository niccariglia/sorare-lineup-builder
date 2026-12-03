import { solveLineup, type Candidate } from "./optimizer";
import { BLEND_FEATURES, blendWith, type BlendInput, type BlendWeights } from "./scoring";
import type { MatchSnapshot, PoolCard } from "./snapshot";
import type { Position } from "./types";

/**
 * Weekly self-recalibration ("il modello impara dai risultati veri").
 *
 * Every game Gimme5 predicted is saved before kick-off with what the model read for each player.
 * After the games, the blend weights are re-fitted on the real scores of the starters, but pulled toward the
 * original 2-season weights (the prior): a few weeks of data move them only a little, so one odd week cannot
 * wreck the model. How strongly they are pulled is chosen by testing on weeks the fit has not seen
 * (fit on the weeks before, test on the next one), and the new weights are adopted only if that test says
 * they predict the real scores better AND pick lineups that make at least as many real points.
 */

/** One starter of a predicted game: what the blend read before kick-off, and his real Sorare score. */
export interface LearnRow {
  week: string;
  game: string;
  p: string;
  x: BlendInput;
  y: number;
}

/** A predicted game with real scores: Nic's card pools per competition, to measure the points a set of weights makes. */
export interface LearnGame {
  week: string;
  game: string;
  comps: { lb: string; slots: Position[][]; cap: number | null; minInSeason: number; captainBonus: number; pool: PoolCard[] }[];
  players: Record<string, { x?: BlendInput; pred: number; playable: boolean; games: number }>;
  scores: Record<string, number>;
}

/** Real outcome of one game: Sorare score and whether he started, per player. */
export interface GameOutcome {
  final: boolean;
  players: Record<string, { score: number; started: boolean }>;
}

/** Monday (UTC) of the week of a date: games are grouped by week to test on weeks not used to learn. */
export function weekOf(date: string) {
  const d = new Date(date);
  const day = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
}

/** Turns saved snapshots + real outcomes into fitting rows (starters with odds-based inputs) and lineup tests. */
export function buildData(snaps: MatchSnapshot[], outcomes: Record<string, GameOutcome>) {
  const rows: LearnRow[] = [];
  const games: LearnGame[] = [];
  for (const s of snaps) {
    const o = outcomes[s.gameId];
    if (!o?.final || !s.players?.length) continue;
    const week = weekOf(s.date);
    const players: LearnGame["players"] = {};
    const scores: Record<string, number> = {};
    for (const p of s.players) {
      const r = o.players[p.p];
      scores[p.p] = r?.score ?? 0;
      // What the app does: everyone starts at 100%, except official "out" and injured / suspended players.
      players[p.p] = { x: p.x, pred: p.pred, playable: p.xi !== "out" && !p.off, games: p.games };
      if (p.x && r?.started) rows.push({ week, game: s.gameId, p: p.p, x: p.x, y: r.score });
    }
    const comps = s.comps
      .filter((c) => c.rules && c.pool?.length)
      .map((c) => ({ lb: c.lb, ...c.rules!, captainBonus: c.captainBonus, pool: c.pool! }));
    if (comps.length) games.push({ week, game: s.gameId, comps, players, scores });
  }
  return { rows, games };
}

const vec = (x: BlendInput) => BLEND_FEATURES.map((f) =>
  f === "const" ? 1 : f === "l5" ? x.l5 : f === "l15" ? x.l15 : f === "matchModel" ? x.mm : f === "lamOwn" ? x.lamOwn : f === "lamOpp" ? x.lamOpp : f === "home" ? (x.home ? 1 : 0) : x.pos === f ? 1 : 0,
);
const toVec = (w: BlendWeights) => BLEND_FEATURES.map((f) => w[f]);
const fromVec = (v: number[]) => Object.fromEntries(BLEND_FEATURES.map((f, i) => [f, v[i]])) as BlendWeights;

/** Solves A·w = b (Gauss-Jordan with partial pivoting). */
function solve(A: number[][], b: number[]) {
  const k = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < k; i++) {
    let m = i;
    for (let j = i + 1; j < k; j++) if (Math.abs(M[j][i]) > Math.abs(M[m][i])) m = j;
    [M[i], M[m]] = [M[m], M[i]];
    for (let j = 0; j < k; j++)
      if (j !== i) {
        const f = M[j][i] / M[i][i];
        for (let c = i; c <= k; c++) M[j][c] -= f * M[i][c];
      }
  }
  return M.map((r, i) => r[k] / r[i]);
}

/**
 * Weights re-fitted on the new rows, pulled toward the prior as if the prior were worth `n0` rows like these
 * (plus a tiny ridge so collinear inputs stay stable). n0 = 0 → only the new data; n0 → ∞ → the prior.
 */
export function fitShrunk(rows: LearnRow[], prior: BlendWeights, n0: number, ridge = 1): BlendWeights {
  if (!rows.length) return { ...prior };
  const k = BLEND_FEATURES.length;
  const XtX = Array.from({ length: k }, () => Array(k).fill(0));
  const Xty = Array(k).fill(0);
  for (const r of rows) {
    const x = vec(r.x);
    for (let i = 0; i < k; i++) {
      Xty[i] += x[i] * r.y;
      for (let j = 0; j < k; j++) XtX[i][j] += x[i] * x[j];
    }
  }
  const w0 = toVec(prior);
  const f = n0 / rows.length;
  // Prior precision P = f·XᵀX + ridge·I; solve (XᵀX + P) w = Xᵀy + P·w0.
  const A = XtX.map((row, i) => row.map((v, j) => v * (1 + f) + (i === j ? ridge : 0)));
  const b = Xty.map((v, i) => v + XtX[i].reduce((a, x, j) => a + (f * x + (i === j ? ridge : 0)) * w0[j], 0));
  return fromVec(solve(A, b));
}

export function sse(rows: LearnRow[], w: BlendWeights) {
  return rows.reduce((a, r) => a + (r.y - blendWith(w, r.x)) ** 2, 0);
}

/** Real points of the lineup each competition would get with these weights (one entry per competition). */
export function lineupPoints(g: LearnGame, w: BlendWeights): number[] {
  const out: number[] = [];
  for (const c of g.comps) {
    const cands: Candidate[] = [];
    for (const k of c.pool) {
      const p = g.players[k.player];
      if (!p?.playable) continue;
      // Players without bookmaker inputs keep the score saved before the game (the weights do not touch them).
      const score = p.x ? blendWith(w, p.x) * (p.games > 1 ? 1.12 : 1) : p.pred;
      if (!(score > 0)) continue;
      cands.push({ id: k.card, player: k.player, positions: k.positions, value: score * k.mult, score, cost: k.cost, inSeason: k.inSeason });
    }
    const best = solveLineup(cands, c, 1).solutions[0];
    if (!best) continue;
    let real = 0;
    for (const x of best.picks) {
      const s = g.scores[x.player] ?? 0;
      const mult = x.score > 0 ? x.value / x.score : 1;
      real += s * mult + (x.id === best.captain.id ? s * c.captainBonus : 0);
    }
    out.push(real);
  }
  return out;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export interface Change {
  feature: string;
  from: number;
  to: number;
  /** Real points per lineup gained on unseen weeks when only this weight changes. */
  points: number;
}

export interface LearnResult {
  status: "adopted" | "kept" | "too-little-data";
  reason: string;
  rows: number;
  weeks: string[];
  lineups: number;
  /** Weight of the prior, in rows, chosen on unseen weeks. */
  n0: number | null;
  /** On unseen weeks: typical error (points) and real points per lineup, before (prior) and with learning. */
  test: { rows: number; lineups: number; rmsePrior: number; rmseLearned: number; ptsPrior: number; ptsLearned: number } | null;
  weights: BlendWeights;
  changes: Change[];
}

export const N0_GRID = [500, 1000, 2000, 4000, 8000];
export const MIN_ROWS = 200;
export const MIN_WEEKS = 2;

/**
 * Re-fits the blend on all collected rows and decides whether to adopt it.
 * Test: for every week after the first, fit only on the earlier weeks and measure that week
 * (error on every starter + real points of the lineups picked from Nic's cards).
 */
export function recalibrate(rows: LearnRow[], games: LearnGame[], prior: BlendWeights, active: BlendWeights): LearnResult {
  const weeks = [...new Set([...rows.map((r) => r.week), ...games.map((g) => g.week)])].sort();
  const base = { rows: rows.length, weeks, lineups: sum(games.map((g) => g.comps.length)) };
  if (rows.length < MIN_ROWS || weeks.length < MIN_WEEKS)
    return {
      ...base,
      status: "too-little-data",
      reason: `Servono almeno ${MIN_ROWS} titolari e ${MIN_WEEKS} settimane: per ora ${rows.length} titolari in ${weeks.length} settiman${weeks.length === 1 ? "a" : "e"}.`,
      n0: null,
      test: null,
      weights: active,
      changes: [],
    };

  const testWeeks = weeks.slice(1);
  const priorPts: number[] = [];
  let priorSse = 0;
  let nTest = 0;
  for (const wk of testWeeks) {
    priorSse += sse(rows.filter((r) => r.week === wk), prior);
    nTest += rows.filter((r) => r.week === wk).length;
    for (const g of games.filter((g) => g.week === wk)) priorPts.push(...lineupPoints(g, prior));
  }
  // Pick how strongly to trust the prior by the error on unseen weeks.
  let bestN0 = N0_GRID[N0_GRID.length - 1];
  let bestSse = Infinity;
  const fitted = new Map<number, Map<string, BlendWeights>>();
  for (const n0 of N0_GRID) {
    let e = 0;
    const per = new Map<string, BlendWeights>();
    for (const wk of testWeeks) {
      const w = fitShrunk(rows.filter((r) => r.week < wk), prior, n0);
      per.set(wk, w);
      e += sse(rows.filter((r) => r.week === wk), w);
    }
    fitted.set(n0, per);
    if (e < bestSse) {
      bestSse = e;
      bestN0 = n0;
    }
  }
  const per = fitted.get(bestN0)!;
  const pointsWith = (pick: (w: BlendWeights) => BlendWeights) => {
    const pts: number[] = [];
    for (const wk of testWeeks) for (const g of games.filter((g) => g.week === wk)) pts.push(...lineupPoints(g, pick(per.get(wk)!)));
    return pts;
  };
  const learnedPts = pointsWith((w) => w);
  const n = Math.max(1, priorPts.length);
  const test = {
    rows: nTest,
    lineups: priorPts.length,
    rmsePrior: Math.sqrt(priorSse / Math.max(1, nTest)),
    rmseLearned: Math.sqrt(bestSse / Math.max(1, nTest)),
    ptsPrior: sum(priorPts) / n,
    ptsLearned: sum(learnedPts) / n,
  };
  const weights = fitShrunk(rows, prior, bestN0);
  // Points of each single change, on the same unseen weeks.
  const changes: Change[] = BLEND_FEATURES.map((f) => ({
    feature: f,
    from: active[f],
    to: weights[f],
    points: (sum(pointsWith((w) => ({ ...prior, [f]: w[f] }))) - sum(priorPts)) / n,
  })).filter((c) => Math.abs(c.to - c.from) > 1e-4);

  const better = test.rmseLearned < test.rmsePrior && test.ptsLearned >= test.ptsPrior;
  return {
    ...base,
    status: better ? "adopted" : "kept",
    reason: better
      ? "Sulle settimane non usate per imparare sbaglia meno e sceglie formazioni che fanno almeno gli stessi punti."
      : test.rmseLearned >= test.rmsePrior
        ? "Sulle settimane non usate per imparare non sbaglia meno dei pesi iniziali: resto con quelli attuali."
        : "Sbaglia meno sui singoli giocatori ma le formazioni scelte fanno meno punti veri: resto con quelli attuali.",
    n0: bestN0,
    test,
    weights: better ? weights : active,
    changes: better ? changes : [],
  };
}
