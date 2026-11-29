export type Position = "Goalkeeper" | "Defender" | "Midfielder" | "Forward";

export const RARITIES = ["limited", "rare", "super_rare", "unique"] as const;
export type Rarity = (typeof RARITIES)[number] | "common" | "custom_series";

/** A fixture game, as seen from the team's point of view. */
export interface TeamGame {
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
  apps5: number | null;
  apps15: number | null;
  playingStatus: string | null;
  /** Sorare projection (only filled when the API returns it). */
  projectedScore: number | null;
  /** Probabilities 0..1 from the odds provider, if available. */
  starterOdds: number | null;
  subOdds: number | null;
  injured: boolean;
  injuryNote: string | null;
  suspended: boolean;
  /** Games of the player's club inside the fixture window. */
  games: TeamGame[];
  teamRank: number | null;
  opponentRank: number | null;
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
  teamsCap: number | null;
  summary: string;
}

export interface FixtureInfo {
  slug: string;
  name: string;
  startDate: string;
  endDate: string;
}

export interface GalleryData {
  userSlug: string;
  nickname: string;
  fixture: FixtureInfo;
  leaderboards: LeaderboardRules[];
  cards: CardInfo[];
  players: Record<string, PlayerInfo>;
  fetchedAt: string;
  apiCalls: number;
  usedApiKey: boolean;
}
