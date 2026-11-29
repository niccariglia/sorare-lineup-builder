import type { Position } from "./types";

/** Optimizer input: one card already scored for a given leaderboard. */
export interface Candidate {
  id: string;
  player: string;
  positions: Position[];
  /** Points this card brings (expected × card multiplier). */
  value: number;
  /** Base expected score, used for the captain bonus. */
  score: number;
  /** Cost against the cap (L15 or L5 average). */
  cost: number;
  inSeason: boolean;
}

export interface Constraints {
  slots: Position[][];
  cap: number | null;
  minInSeason: number;
  captainBonus: number;
}

export interface Solution {
  /** Candidate per slot (same order as constraints.slots). */
  picks: Candidate[];
  captain: Candidate;
  total: number;
  capUsed: number;
  inSeasonCount: number;
}

export interface SolveStats {
  candidates: number;
  afterPruning: number;
  nodes: number;
  exact: boolean;
  ms: number;
}

const POS_BIT: Record<Position, number> = { Goalkeeper: 1, Defender: 2, Midfielder: 4, Forward: 8 };
const maskOf = (ps: Position[]) => ps.reduce((m, p) => m | POS_BIT[p], 0);

interface Node {
  c: Candidate;
  mask: number;
  pid: number;
}

/**
 * Dominance pruning. A card can be dropped when at least `keep` cards of other, distinct players
 * fit exactly the same slots and are at least as good on every axis (value, captain score, cost, in-season).
 * Any optimal lineup using it can then swap it for one of those, so the optimum is preserved
 * (keep = lineup size + extra solutions wanted, since each other lineup card blocks at most one dominator).
 */
function prune(nodes: Node[], slotMasks: number[], extra: number): Node[] {
  const sorted = [...nodes].sort((a, b) => b.c.value - a.c.value || b.c.score - a.c.score || a.c.cost - b.c.cost);
  const kept: Node[] = [];
  for (const x of sorted) {
    if (!slotMasks.some((m) => m & x.mask)) continue;
    // Up to S-1 other lineup cards can block a dominator (same slot, or another card of the same player).
    const keep = slotMasks.length + extra;
    const players = new Set<number>();
    for (const y of kept) {
      if (y.pid === x.pid || players.has(y.pid)) continue;
      if (y.mask !== x.mask) continue;
      if (y.c.value < x.c.value || y.c.score < x.c.score || y.c.cost > x.c.cost) continue;
      if (x.c.inSeason && !y.c.inSeason) continue;
      players.add(y.pid);
      if (players.size >= keep) break;
    }
    if (players.size < keep) kept.push(x);
  }
  return kept;
}

/**
 * Exact branch & bound for one lineup, returning the best `topN` distinct lineups.
 * Bound = current value + best remaining value per slot + captain bonus on the best reachable score.
 */
export function solveLineup(
  candidates: Candidate[],
  k: Constraints,
  topN = 3,
  nodeLimit = 3_000_000,
): { solutions: Solution[]; stats: SolveStats } {
  const t0 = Date.now();
  const pids = new Map<string, number>();
  const all: Node[] = candidates.map((c) => {
    if (!pids.has(c.player)) pids.set(c.player, pids.size);
    return { c, mask: maskOf(c.positions), pid: pids.get(c.player)! };
  });

  // Most constrained slots first (fewest positions), so the search fixes GK early.
  const order = k.slots
    .map((s, i) => ({ i, m: maskOf(s) }))
    .sort((a, b) => popcount(a.m) - popcount(b.m) || a.m - b.m);
  const masks = order.map((o) => o.m);
  const nodes = prune(all, masks, topN - 1);

  const perSlot = masks.map((m) => nodes.filter((n) => n.mask & m).sort((a, b) => b.c.value - a.c.value));
  const S = masks.length;
  const bestV = perSlot.map((l) => l[0]?.c.value ?? -Infinity);
  const minCost = perSlot.map((l) => (l.length ? Math.min(...l.map((n) => n.c.cost)) : Infinity));
  const sufV = new Array(S + 1).fill(0);
  const sufCost = new Array(S + 1).fill(0);
  const sufMaxScore = new Array(S + 1).fill(0);
  for (let i = S - 1; i >= 0; i--) {
    sufV[i] = sufV[i + 1] + bestV[i];
    sufCost[i] = sufCost[i + 1] + minCost[i];
    sufMaxScore[i] = Math.max(sufMaxScore[i + 1], ...perSlot[i].map((n) => n.c.score), 0);
  }

  const cap = k.cap ?? Infinity;

  // Cap-aware bound: dp[i][c] = best value of slots i..S-1 with total (floored) cost <= c,
  // ignoring player conflicts (a multiple-choice knapsack relaxation). Floored costs keep it optimistic.
  const C = Number.isFinite(cap) ? Math.max(0, Math.floor(cap)) : -1;
  const dp: Float64Array[] = [];
  if (C >= 0) {
    dp[S] = new Float64Array(C + 1);
    for (let i = S - 1; i >= 0; i--) {
      const row = new Float64Array(C + 1).fill(-Infinity);
      const next = dp[i + 1];
      for (const n of perSlot[i]) {
        const fc = Math.max(0, Math.floor(n.c.cost));
        const v = n.c.value;
        for (let c = fc; c <= C; c++) {
          const x = v + next[c - fc];
          if (x > row[c]) row[c] = x;
        }
      }
      dp[i] = row;
    }
  }
  const rest = (i: number, cost: number) => {
    if (C < 0) return sufV[i];
    const left = cap - cost;
    return left < 0 ? -Infinity : dp[i][Math.min(C, Math.floor(left + 1e-9))];
  };
  const kb = k.captainBonus;
  const best: Solution[] = [];
  const seen = new Set<string>();
  const usedPlayer = new Uint8Array(pids.size);
  const usedCard = new Set<string>();
  const pick: Node[] = new Array(S);
  let nodesVisited = 0;
  let exact = true;

  const threshold = () => (best.length < topN ? -Infinity : best[best.length - 1].total);

  function record(total: number, cost: number, ins: number) {
    const key = pick.map((p) => p.c.id).sort().join("|");
    if (seen.has(key)) return;
    seen.add(key);
    const picks: Candidate[] = new Array(S);
    order.forEach((o, j) => (picks[o.i] = pick[j].c));
    const captain = pick.reduce((a, b) => (b.c.score > a.c.score ? b : a)).c;
    best.push({ picks, captain, total, capUsed: cost, inSeasonCount: ins });
    best.sort((a, b) => b.total - a.total);
    if (best.length > topN) best.pop();
  }

  function dfs(i: number, value: number, cost: number, ins: number, maxScore: number, minIdx: number) {
    if (++nodesVisited > nodeLimit) {
      exact = false;
      return;
    }
    if (i === S) {
      if (ins >= k.minInSeason) record(value + kb * maxScore, cost, ins);
      return;
    }
    if (ins + (S - i) < k.minInSeason) return;
    if (cost + sufCost[i] > cap) return;
    const bound = value + rest(i, cost) + kb * Math.max(maxScore, sufMaxScore[i]);
    if (bound <= threshold()) return;

    const list = perSlot[i];
    // Identical consecutive slots: enforce increasing index to skip permutations.
    const start = i > 0 && masks[i] === masks[i - 1] ? minIdx : 0;
    for (let j = start; j < list.length; j++) {
      const n = list[j];
      if (usedPlayer[n.pid] || usedCard.has(n.c.id)) continue;
      const nc = cost + n.c.cost;
      if (nc + sufCost[i + 1] > cap) continue;
      // Sorted by value and the captain term doesn't depend on j: once this can't beat the threshold, stop.
      const b = value + n.c.value + sufV[i + 1] + kb * Math.max(maxScore, sufMaxScore[i]);
      if (b <= threshold()) break;
      if (C >= 0 && value + n.c.value + rest(i + 1, nc) + kb * Math.max(maxScore, sufMaxScore[i]) <= threshold()) continue;
      usedPlayer[n.pid] = 1;
      usedCard.add(n.c.id);
      pick[i] = n;
      dfs(i + 1, value + n.c.value, nc, ins + (n.c.inSeason ? 1 : 0), Math.max(maxScore, n.c.score), j + 1);
      usedPlayer[n.pid] = 0;
      usedCard.delete(n.c.id);
      if (!exact) return;
    }
  }

  dfs(0, 0, 0, 0, 0, 0);
  return {
    solutions: best,
    stats: { candidates: candidates.length, afterPruning: nodes.length, nodes: nodesVisited, exact, ms: Date.now() - t0 },
  };
}

function popcount(m: number) {
  let c = 0;
  while (m) {
    c += m & 1;
    m >>= 1;
  }
  return c;
}
