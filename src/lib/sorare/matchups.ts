import type { Matchup, Position, Side } from "../types";

/** One player's appearance in a past game. */
export interface Appearance {
  gameId: string;
  player: string;
  team: string;
  opponent: string;
  league: string;
  position: Position;
  formationPlace: number | null;
  minutes: number;
  score: number;
}

/**
 * Opta formation places: 2/7 play on the right, 3/11 on the left (full-backs and wide players)
 * in almost every formation; everything else is central.
 */
export function sideOf(place: number | null | undefined): Side | null {
  if (!place) return null;
  if (place === 2 || place === 7) return "R";
  if (place === 3 || place === 11) return "L";
  return "C";
}

/** Goalkeepers have no side; outfield roles are split by side. */
export const roleKey = (pos: Position, side: Side | null) => (pos === "Goalkeeper" ? pos : `${pos}-${side ?? "C"}`);

export const ROLE_LABEL: Record<string, string> = {
  Goalkeeper: "portieri",
  "Defender-L": "terzini sinistri",
  "Defender-R": "terzini destri",
  "Defender-C": "difensori centrali",
  "Midfielder-L": "esterni sinistri",
  "Midfielder-R": "esterni destri",
  "Midfielder-C": "centrocampisti centrali",
  "Forward-L": "ali sinistre",
  "Forward-R": "ali destre",
  "Forward-C": "attaccanti centrali",
};

/** "ai terzini sinistri", "alle ali destre": role label with the right Italian preposition. */
export const toRole = (key: string) => {
  const l = ROLE_LABEL[key] ?? key;
  return l.startsWith("ali") ? `alle ${l}` : l.startsWith("attaccanti") ? `agli ${l}` : `ai ${l}`;
};

export interface MatchupModel {
  /** Most frequent side for each player (from games they started). */
  sideOf(player: string): Side | null;
  /** How much `opponent` concedes to `key` compared with its league. */
  vs(opponent: string, opponentName: string, key: string): Matchup | null;
  /** All roles for one team: what it concedes to each role/side. */
  table(opponent: string, opponentName: string): Record<string, Matchup>;
}

/** Prior strength (in games) pulling small samples toward the league average. */
const PRIOR_GAMES = 3;
const MIN_MINUTES = 45;

export function buildMatchupModel(apps: Appearance[]): MatchupModel {
  const starters = apps.filter((a) => a.minutes >= MIN_MINUTES && a.formationPlace);

  // Usual side per player.
  const sideVotes = new Map<string, Record<Side, number>>();
  for (const a of starters) {
    const s = sideOf(a.formationPlace);
    if (!s) continue;
    const v = sideVotes.get(a.player) ?? { L: 0, C: 0, R: 0 };
    v[s]++;
    sideVotes.set(a.player, v);
  }

  // Per opponent+role: score sum per game, then averaged over games (several starters can share a role).
  const perGame = new Map<string, { sum: number; n: number }>(); // opponent|key|game
  const leagueOf = new Map<string, string>();
  for (const a of starters) {
    const key = roleKey(a.position, sideOf(a.formationPlace));
    const k = `${a.opponent}|${key}|${a.gameId}`;
    const e = perGame.get(k) ?? { sum: 0, n: 0 };
    e.sum += a.score;
    e.n++;
    perGame.set(k, e);
    leagueOf.set(a.opponent, a.league);
  }
  const conceded = new Map<string, { total: number; games: number }>(); // opponent|key
  const league = new Map<string, { total: number; games: number }>(); // league|key
  for (const [k, e] of perGame) {
    const [opp, key] = k.split("|");
    const avg = e.sum / e.n;
    const c = conceded.get(`${opp}|${key}`) ?? { total: 0, games: 0 };
    c.total += avg;
    c.games++;
    conceded.set(`${opp}|${key}`, c);
    const lk = `${leagueOf.get(opp)}|${key}`;
    const l = league.get(lk) ?? { total: 0, games: 0 };
    l.total += avg;
    l.games++;
    league.set(lk, l);
  }

  const model: MatchupModel = {
    table(opponent, opponentName) {
      const out: Record<string, Matchup> = {};
      for (const key of Object.keys(ROLE_LABEL)) {
        const m = model.vs(opponent, opponentName, key);
        if (m) out[key] = m;
      }
      return out;
    },
    sideOf(player) {
      const v = sideVotes.get(player);
      if (!v) return null;
      return (Object.entries(v) as [Side, number][]).sort((a, b) => b[1] - a[1])[0][0];
    },
    vs(opponent, opponentName, key) {
      const c = conceded.get(`${opponent}|${key}`);
      const l = league.get(`${leagueOf.get(opponent)}|${key}`);
      if (!c || !l || l.games < 5) return null;
      const avg = c.total / c.games;
      const base = l.total / l.games;
      if (base <= 0) return null;
      const shrunk = (avg * c.games + base * PRIOR_GAMES) / (c.games + PRIOR_GAMES);
      const factor = Math.min(1.2, Math.max(0.85, shrunk / base));
      return { opponentName, key, conceded: avg, baseline: base, games: c.games, factor };
    },
  };
  return model;
}
