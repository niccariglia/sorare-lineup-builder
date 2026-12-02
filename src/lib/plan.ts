import { solveLineup, type Candidate, type Solution, type SolveStats } from "./optimizer";
import { cardMultiplier, isEligible, projectPlayer, type Projection } from "./scoring";
import type { CardInfo, GalleryData, LeaderboardRules, PlayerInfo } from "./types";

export interface PlannedLineup {
  leaderboard: LeaderboardRules;
  best: Solution | null;
  alternatives: Solution[];
  stats: SolveStats;
  /** Next best unused cards per slot, for manual swaps. */
  bench: Candidate[][];
  /** Cards this lineup could use (for the closest alternatives of each card). */
  pool: Candidate[];
  error?: string;
}

export function projectAll(data: GalleryData) {
  const out: Record<string, Projection> = {};
  for (const p of Object.values(data.players)) out[p.slug] = projectPlayer(p);
  return out;
}

export function candidatesFor(
  lb: LeaderboardRules,
  cards: CardInfo[],
  players: Record<string, PlayerInfo>,
  proj: Record<string, Projection>,
  exclude: Set<string>,
): Candidate[] {
  const out: Candidate[] = [];
  for (const card of cards) {
    if (exclude.has(card.slug)) continue;
    const p = players[card.playerSlug];
    if (!p || !isEligible(card, p, lb)) continue;
    const pr = proj[p.slug];
    if (!pr || pr.expected <= 0) continue;
    out.push({
      id: card.slug,
      player: p.slug,
      positions: card.positions,
      value: pr.expected * cardMultiplier(card, lb),
      score: pr.expected,
      cost: lb.capAverage === "l5" ? p.l5 : p.l15,
      inSeason: card.inSeason,
    });
  }
  return out;
}

/**
 * Builds lineups in priority order: each one is solved exactly, and its cards are then
 * locked so the next competitions only use what is left (a card plays in one lineup per GW).
 */
export function planLineups(
  data: GalleryData,
  ordered: LeaderboardRules[],
  proj = projectAll(data),
  topN = 3,
): PlannedLineup[] {
  const used = new Set<string>();
  const res: PlannedLineup[] = [];
  for (const lb of ordered) {
    const cands = candidatesFor(lb, data.cards, data.players, proj, used);
    const { solutions, stats } = solveLineup(cands, {
      slots: lb.slots,
      cap: lb.cap,
      minInSeason: lb.minInSeason,
      captainBonus: lb.captainBonus,
    }, topN);
    const best = solutions[0] ?? null;
    if (best) best.picks.forEach((c) => used.add(c.id));
    const inLineup = new Set(best?.picks.map((c) => c.player));
    const bench = lb.slots.map((slot) => {
      const seen = new Set<string>();
      return cands
        .filter((c) => !used.has(c.id) && !inLineup.has(c.player) && c.positions.some((p) => slot.includes(p)))
        .sort((a, b) => b.value - a.value)
        .filter((c) => !seen.has(c.player) && !!seen.add(c.player))
        .slice(0, 3);
    });
    res.push({
      leaderboard: lb,
      best,
      alternatives: solutions.slice(1),
      stats,
      bench,
      pool: cands,
      error: best ? undefined : cands.length < lb.slots.length ? "Carte idonee insufficienti" : "Nessuna combinazione rispetta i vincoli",
    });
  }
  return res;
}

/** Best lineups for one leaderboard using only the given players (e.g. the two teams of one match). */
export function bestWithPlayers(
  lb: LeaderboardRules,
  data: GalleryData,
  proj: Record<string, Projection>,
  allowed: Set<string>,
  topN = 3,
) {
  const cands = candidatesFor(lb, data.cards, data.players, proj, new Set()).filter((c) => allowed.has(c.player));
  if (cands.length < lb.slots.length) return null;
  const { solutions } = solveLineup(
    cands,
    { slots: lb.slots, cap: lb.cap, minInSeason: lb.minInSeason, captainBonus: lb.captainBonus },
    topN,
  );
  return solutions.length ? solutions : null;
}
