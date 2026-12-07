import { bestWithPlayers, projectAll } from "./plan";
import { solveLineup } from "./optimizer";
import { pickStyles } from "./hit";
import { adjustProjections, blendInput, cardMultiplier, isEligible, type BlendInput, type Override, type Projection } from "./scoring";
import type { GalleryData, LeaderboardRules, Position } from "./types";
import type { OfficialLineup } from "./sorare/lineups";

/**
 * "Previsto vs effettivo": shortly before each game the suggested lineups are saved (by a scheduled job),
 * so after the game they can be compared with the real Sorare scores without using any after-the-game data.
 */

export type SnapStyle = "max" | "aggressive" | "moderate";

export interface SnapPick {
  card: string;
  player: string;
  name: string;
  position: Position;
  slot: string;
  captain: boolean;
  /** Card multiplier (bonuses), without captain. */
  mult: number;
  /** Expected Sorare score of the player (before card bonuses). */
  expected: number;
  picture: string | null;
}

export interface SnapLineup {
  style: SnapStyle;
  total: number;
  chance: number | null;
  picks: SnapPick[];
}

/** A card of Nic's that could play this competition in this game (to find the best lineup afterwards). */
export interface PoolCard {
  card: string;
  player: string;
  name: string;
  positions: Position[];
  mult: number;
  /** Cost against the cap. */
  cost: number;
  inSeason: boolean;
}

export interface SnapComp {
  lb: string;
  /** Lineup rules and every eligible card: with the real scores they give the best lineup possible in hindsight. */
  rules?: { slots: Position[][]; cap: number | null; minInSeason: number };
  pool?: PoolCard[];
  mode: "pro" | "free";
  league: string;
  name: string;
  rarity: string;
  step: number | null;
  captainBonus: number;
  lineups: SnapLineup[];
}

/**
 * One player of the game as the model saw him before kick-off: what the blend reads (x, only when bookmaker
 * odds existed), the model's score if he starts, and what was known about him playing. After the game these
 * rows are compared with the real scores to re-fit the model every week (scripts/learn/recalibrate.mts).
 */
export interface SnapPlayer {
  p: string;
  team: string | null;
  pos: Position;
  /** Score if he starts (before card bonuses). */
  pred: number;
  /** Official line-up: "in" / "out", null when not out yet. */
  xi: "in" | "out" | null;
  /** Injured or suspended. */
  off: boolean;
  /** Number of games in the Game Week (Sorare keeps the best one). */
  games: number;
  x?: BlendInput;
}

export interface SnapTeam {
  slug: string;
  name: string;
  logo: string | null;
}

export interface MatchSnapshot {
  gameId: string;
  date: string;
  league: string;
  home: SnapTeam;
  away: SnapTeam;
  takenAt: string;
  /** Official line-ups were out when the snapshot was taken. */
  official: boolean;
  /** Rebuilt afterwards from pre-match data (Sorare projection + official XI), not saved before the game. */
  reconstructed?: boolean;
  comps: SnapComp[];
  /** Every player of the game known to the app (for the weekly re-fit). */
  players?: SnapPlayer[];
}

const COUNTRY_LEAGUE: Record<string, string> = {
  spain: "laliga-es",
  england: "premier-league-gb-eng",
  germany: "bundesliga-de",
  france: "ligue-1-fr",
  europe: "uefa-champions-league",
};
/** League of a competition from its slug ("…_spain_limited", "…-set-divination_germany_common"). */
export const leagueOfLeaderboard = (lb: LeaderboardRules) =>
  COUNTRY_LEAGUE[/_(spain|england|germany|france|europe)_/.exec(lb.slug)?.[1] ?? "england"];

const POS_SHORT: Record<Position, string> = { Goalkeeper: "POR", Defender: "DIF", Midfielder: "CEN", Forward: "ATT" };

/** "in"/"out" for each player whose team's official starting XI is out (same rule as the app). */
export function officialOverrides(g: GalleryData, lineups: OfficialLineup[]): Record<string, Override> {
  const byGame = new Map(lineups.map((x) => [x.gameId, x.starters]));
  const out: Record<string, Override> = {};
  for (const p of Object.values(g.players)) {
    const gm = p.games.find((x) => x.gameId && byGame.has(x.gameId));
    const xi = gm && p.clubSlug ? byGame.get(gm.gameId!)?.[p.clubSlug] : undefined;
    if (xi) out[p.slug] = xi.includes(p.slug) ? "in" : "out";
  }
  return out;
}

/** Projections exactly as the app shows them, with the official line-ups applied. */
export function projectionsFor(g: GalleryData, overrides: Record<string, Override>, now = Date.now()) {
  return adjustProjections(projectAll(g), g.players, overrides, now);
}

/** The lineups the app suggests for one game ("Tutta la partita"), for every competition of both modes. */
export function snapshotMatch(
  g: GalleryData,
  proj: Record<string, Projection>,
  gameId: string,
  overrides: Record<string, Override>,
  now = new Date(),
): MatchSnapshot | null {
  const inGame = Object.values(g.players).filter((p) => p.games.some((x) => x.gameId === gameId));
  if (!inGame.length) return null;
  const first = inGame[0];
  const gm = first.games.find((x) => x.gameId === gameId)!;
  const me = first.clubSlug ?? "";
  const [homeSlug, awaySlug] = gm.home ? [me, gm.opponentSlug] : [gm.opponentSlug, me];
  const team = (slug: string, fallback: string): SnapTeam => ({
    slug,
    name: g.teams?.[slug]?.name ?? fallback,
    logo: g.teams?.[slug]?.logo ?? null,
  });
  const home = team(homeSlug, gm.home ? (first.clubName ?? homeSlug) : gm.opponentName);
  const away = team(awaySlug, gm.home ? gm.opponentName : (first.clubName ?? awaySlug));
  const league = gm.competitionSlug;
  const allowed = new Set(inGame.map((p) => p.slug));

  const comps: SnapComp[] = [];
  for (const lb of g.leaderboards) {
    // The Set leaderboard covers several leagues (a lineup can mix them), Hot Streak Pro one league.
    if (lb.competitions.length ? !lb.competitions.includes(league) : leagueOfLeaderboard(lb) !== league) continue;
    const free = lb.rarityType === "common";
    // Same cards as the app's Pro / Gratis views.
    const gm2 = { ...g, cards: g.cards.filter((c) => (c.rarity === "common") === free) };
    const sols = bestWithPlayers(lb, gm2, proj, allowed, 200);
    if (!sols) continue;
    const step = g.stepTargets?.[free ? "set" : league] ?? null;
    const styles = pickStyles(sols, proj, lb.captainBonus, g.players, step ?? undefined);
    if (!styles) continue;
    const lineups: SnapLineup[] = (["max", "aggressive", "moderate"] as SnapStyle[]).map((style) => {
      const x = styles[style];
      return {
        style,
        total: Math.round(x.sol.total * 10) / 10,
        chance: step != null ? Math.round(x.chance * 1000) / 1000 : null,
        picks: x.sol.picks.map((c, i) => {
          const p = g.players[c.player];
          const card = g.cards.find((k) => k.slug === c.id);
          const slot = lb.slots[i] ?? [];
          return {
            card: c.id,
            player: c.player,
            name: p?.name ?? c.player,
            position: p?.position ?? "Midfielder",
            slot: slot.length > 1 ? "EXTRA" : POS_SHORT[slot[0] ?? "Midfielder"],
            captain: x.sol.captain.id === c.id,
            mult: c.score > 0 ? Math.round((c.value / c.score) * 1000) / 1000 : 1,
            expected: Math.round(c.score * 10) / 10,
            picture: card?.pictureUrl ?? null,
          };
        }),
      };
    });
    const pool: PoolCard[] = gm2.cards
      .filter((c) => allowed.has(c.playerSlug) && g.players[c.playerSlug] && isEligible(c, g.players[c.playerSlug], lb))
      .map((c) => {
        const p = g.players[c.playerSlug];
        return {
          card: c.slug,
          player: p.slug,
          name: p.name,
          positions: c.positions,
          mult: Math.round(cardMultiplier(c, lb) * 1000) / 1000,
          cost: lb.capAverage === "l5" ? p.l5 : p.l15,
          inSeason: c.inSeason,
        };
      });
    comps.push({
      lb: lb.slug,
      rules: { slots: lb.slots, cap: lb.cap, minInSeason: lb.minInSeason },
      pool,
      mode: free ? "free" : "pro",
      league,
      name: lb.name,
      rarity: lb.rarityType,
      step,
      captainBonus: lb.captainBonus,
      lineups,
    });
  }
  if (!comps.length) return null;
  const players: SnapPlayer[] = inGame.map((p) => {
    const o = overrides[p.slug];
    return {
      p: p.slug,
      team: p.clubSlug,
      pos: p.position,
      pred: Math.round((proj[p.slug]?.ifStarts ?? 0) * 100) / 100,
      xi: o === "in" || o === "out" ? o : null,
      off: p.injured || p.suspended,
      games: p.games.length,
      ...(p.matchModel ? { x: roundInput(blendInput(p, p.matchModel)) } : {}),
    };
  });
  return {
    gameId,
    date: gm.date,
    league,
    home,
    away,
    takenAt: now.toISOString(),
    official: inGame.some((p) => overrides[p.slug]),
    comps,
    players,
  };
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const roundInput = (x: BlendInput): BlendInput => ({ ...x, l5: r3(x.l5), l15: r3(x.l15), mm: r3(x.mm), lamOwn: r3(x.lamOwn), lamOpp: r3(x.lamOpp) });

/** Real Sorare total of a saved lineup: each score × card bonuses, plus the captain bonus. */
export function actualTotal(l: SnapLineup, captainBonus: number, scores: Record<string, number>) {
  let sum = 0;
  for (const p of l.picks) {
    const s = scores[p.player] ?? 0;
    sum += s * p.mult + (p.captain ? s * captainBonus : 0);
  }
  return Math.round(sum * 10) / 10;
}

export interface Hindsight {
  total: number;
  picks: { name: string; points: number; captain: boolean }[];
}

/** Best lineup that could have been played with Nic's cards, knowing the real scores (null without the card list). */
export function hindsightBest(c: SnapComp, scores: Record<string, number>): Hindsight | null {
  if (!c.rules || !c.pool?.length) return null;
  const cands = c.pool.map((k) => {
    const s = scores[k.player] ?? 0;
    return { id: k.card, player: k.player, positions: k.positions, value: s * k.mult, score: s, cost: k.cost, inSeason: k.inSeason };
  });
  const { solutions } = solveLineup(cands, { ...c.rules, captainBonus: c.captainBonus }, 1);
  const best = solutions[0];
  if (!best) return null;
  const byCard = new Map(c.pool.map((k) => [k.card, k]));
  return {
    total: Math.round(best.total * 10) / 10,
    picks: best.picks.map((x) => ({
      name: byCard.get(x.id)?.name ?? x.player,
      points: Math.round((x.value + (best.captain.id === x.id ? x.score * c.captainBonus : 0)) * 10) / 10,
      captain: best.captain.id === x.id,
    })),
  };
}
