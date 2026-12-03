export type Position = "Goalkeeper" | "Defender" | "Midfielder" | "Forward";

export const RARITIES = ["limited", "rare", "super_rare", "unique"] as const;
export type Rarity = (typeof RARITIES)[number] | "common" | "custom_series";

/** A fixture game, as seen from the team's point of view. */
export interface TeamGame {
  gameId?: string;
  date: string;
  home: boolean;
  opponentSlug: string;
  opponentName: string;
  competitionSlug: string;
}

/** Player data, deduplicated: several cards can point to the same player. */
export interface PlayerInfo {
  slug: string;
  name: string;
  position: Position;
  age: number | null;
  clubSlug: string | null;
  clubName: string | null;
  leagueSlug: string | null;
  l5: number;
  l15: number;
  /** Last 5 club scores, most recent first (null = did not play); national-team games left out. */
  recent?: (number | null)[];
  /** L5/L15 over club games only (the official l5/l15 stay for the cap). */
  clubL5?: number;
  clubL15?: number;
  /** National-team games left out of the recent form. */
  nationalSkipped?: number;
  /** "Understand the match" projection (decisive + all-around from bookmaker expected goals), when odds exist. */
  matchModel?: import("./match").MatchProjection | null;
  /** Sorare average over the last 40 games (long, stable reference). */
  l40?: number;
  /** Club games missed in a row right before this one. */
  dnpStreak?: number;
  /** Set pieces + corners taken per 90' in the club's recent league games (null = no data). */
  setPieces90?: number | null;
  /** Goal difference per game over the last league games: own club and next opponent. */
  teamGd?: number | null;
  opponentGd?: number | null;
  apps5: number | null;
  apps15: number | null;
  playingStatus: string | null;
  /** Sorare projection (only filled when the API returns it). */
  projectedScore: number | null;
  /** Probabilities 0..1 from the odds provider, if available. */
  starterOdds: number | null;
  subOdds: number | null;
  /** Starting chance 0..1 from predicted line-ups (Rotowire, FutbolFantasy), and which sources gave it. */
  predStart?: number | null;
  predSources?: string[];
  injured: boolean;
  injuryNote: string | null;
  suspended: boolean;
  /** Games of the player's club inside the fixture window. */
  games: TeamGame[];
  teamRank: number | null;
  opponentRank: number | null;
  /** Usual side on the pitch from recent formation places. */
  side: Side | null;
  /** How much the next opponent concedes to this role/side vs the league average. */
  matchup: Matchup | null;
}

export type Side = "L" | "C" | "R";

export interface Matchup {
  opponentName: string;
  /** Role key, e.g. "Defender-L". */
  key: string;
  /** Average score the opponent conceded to starters in this role. */
  conceded: number;
  /** League average for this role. */
  baseline: number;
  games: number;
  /** Multiplier applied to the expected score (shrunk toward 1). */
  factor: number;
}

export interface CardInfo {
  slug: string;
  playerSlug: string;
  rarity: Rarity;
  seasonYear: number;
  inSeason: boolean;
  positions: Position[];
  /** Bonus fractions, e.g. 0.05 = +5% */
  seasonBonus: number;
  xpBonus: number;
  collectionBonus: number;
  /** Card edition (e.g. "divination_holo_base"): some competitions give special editions a bonus. */
  edition?: string | null;
  pictureUrl: string | null;
}

export interface LeaderboardRules {
  slug: string;
  name: string;
  rarityType: string;
  rarities: string[];
  competitions: string[];
  maxAge: number | null;
  /** Sum of averages limit (cap), null when uncapped. */
  cap: number | null;
  /** Which average the cap uses: "l15" (default) or "l5". */
  capAverage: "l5" | "l15";
  /** Slots, each one a set of accepted positions. */
  slots: Position[][];
  minInSeason: number;
  captainBonus: number;
  useSeasonBonus: boolean;
  useXpBonus: boolean;
  useCollectionBonus: boolean;
  /** Bonus per card edition (special edition cards, e.g. Holo +10% in the free Set track). */
  editionBonus?: Record<string, number>;
  teamsCap: number | null;
  summary: string;
}

export interface FixtureInfo {
  slug: string;
  name: string;
  startDate: string;
  endDate: string;
  /** Already started: only games not kicked off yet are still playable. */
  live?: boolean;
}

/** What a team concedes to each role/side (key → matchup), from its recent league games. */
export interface TeamDefence {
  slug: string;
  name: string;
  table: Record<string, Matchup>;
}

export interface GalleryData {
  userSlug: string;
  nickname: string;
  /** False for a friend's gallery (opened with ?u=…). */
  isOwner?: boolean;
  fixture: FixtureInfo;
  leaderboards: LeaderboardRules[];
  cards: CardInfo[];
  players: Record<string, PlayerInfo>;
  /** Defence tables for the teams playing this Game Week (empty when recent data is unavailable). */
  defences: Record<string, TeamDefence>;
  /** Nic's current Hot Streak step (points to reach) per league slug, read from the Sorare Pro track. */
  stepTargets?: Record<string, number>;
  /** Every step threshold (ascending) per league slug, plus "set" for the free Set track: the step buttons. */
  stepLists?: Record<string, number[]>;
  /** Short club name and logo by club slug (for the match list). */
  teams?: Record<string, TeamBadge>;
  /** League logo by competition slug. */
  leagueLogos?: Record<string, string>;
  fetchedAt: string;
  apiCalls: number;
  usedApiKey: boolean;
}

export interface TeamBadge {
  name: string;
  logo: string | null;
}
