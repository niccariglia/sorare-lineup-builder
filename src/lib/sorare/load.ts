import { loadFutbolFantasy, loadRotowire, predictedStarts, type PredSource } from "../predicted";
import { unstable_cache } from "next/cache";
import { SorareClient, SorareError } from "./client";
import { clubForm, type ClubForm } from "./history";
import { buildMatchupModel, roleKey, type Appearance, type MatchupModel } from "./matchups";
import { lambdasFromOdds, parseOddsCsv, playerRates, projectMatch, slugForTeam, type AppearanceStats, type OddsRow } from "../match";
import type {
  CardInfo,
  FixtureInfo,
  GalleryData,
  LeaderboardRules,
  PlayerInfo,
  Position,
  Rarity,
  TeamBadge,
  TeamDefence,
  TeamGame,
} from "../types";

const POSITIONS: Position[] = ["Goalkeeper", "Defender", "Midfielder", "Forward"];

export function toUserSlug(input: string) {
  return input
    .trim()
    .replace(/^https?:\/\/[^/]+\//, "")
    .split("/")
    .filter(Boolean)
    .pop()!
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

const isComplexity = (e: unknown) => e instanceof SorareError && /complexity/i.test(e.message);

/** Runs a batched query; if Sorare rejects it as too complex, splits the batch in two and retries. */
async function splitOnComplexity<T, R>(items: T[], run: (b: T[]) => Promise<R[]>): Promise<R[]> {
  try {
    return await run(items);
  } catch (e) {
    if (!isComplexity(e) || items.length < 2) throw e;
    const mid = Math.ceil(items.length / 2);
    const [a, b] = await Promise.all([splitOnComplexity(items.slice(0, mid), run), splitOnComplexity(items.slice(mid), run)]);
    return [...a, ...b];
  }
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/* ------------------------------------------------------------------ user */

/** The Sorare username typed in the link (?u=…) does not exist. */
export class UserNotFound extends Error {
  constructor(public slug: string) {
    super(`Utente Sorare "${slug}" non trovato`);
  }
}

async function loadUser(c: SorareClient, slug: string) {
  const d = await c.query<{ user: { slug: string; nickname: string } | null }>(
    `query($slug:String!){ user(slug:$slug){ slug nickname } }`,
    { slug },
  ).catch((e) => {
    if (e instanceof SorareError && /not found|could not find/i.test(e.message)) return { user: null };
    throw e;
  });
  if (!d.user) throw new UserNotFound(slug);
  return d.user;
}

/**
 * Current Hot Streak step of each league (e.g. 440 points), from the user's Sorare Pro track. Public data, no login:
 * the step the user is playing is the first one neither won nor locked.
 */
async function loadStepTargets(c: SorareClient, slug: string): Promise<{ current: Record<string, number>; lists: Record<string, number[]> }> {
  const d = await c.query<{
    user: { boards: { configSlug?: string; rarities?: string[]; so5Competition?: { slug: string } | null; steps?: { target: number; state: string }[] }[] };
  }>(
    `query($slug:String!){ user(slug:$slug){ boards(mode: CAREER, sport: FOOTBALL){ ... on CareerBoard { configSlug rarities so5Competition { slug } steps { ... on CareerProStep { target state } } } } } }`,
    { slug },
  );
  const league: Record<string, string> = { "seasonal-spain": "laliga-es", "seasonal-england": "premier-league-gb-eng" };
  const out: Record<string, number> = {};
  const lists: Record<string, number[]> = {};
  for (const b of d.user.boards) {
    // The Champions League Hot Streak ("European Champions") has no so5Competition: found by its config slug, the
    // Limited one (a Rare-only twin exists too).
    const l =
      league[b.so5Competition?.slug ?? ""] ??
      (/^football-no_periodic-fantasy-european-champions/.test(b.configSlug ?? "") && b.rarities?.includes("limited") ? CHAMPIONS : undefined);
    if (!l) continue;
    // The step being played: neither won already nor still locked (PLAYABLE, LINEUP_SET, LIVE…).
    const step = b.steps?.find((x) => x.state !== "CLAIMED" && x.state !== "LOCKED");
    if (step) out[l] = step.target;
    lists[l] = stepList(b.steps);
  }
  return { current: out, lists };
}

/** All the step thresholds of a track, ascending, without duplicates. */
function stepList(steps: { target?: number }[] | undefined): number[] {
  return [...new Set((steps ?? []).map((x) => x.target).filter((t): t is number => typeof t === "number" && t > 0))].sort((a, b) => a - b);
}

/** The free "Set" career track (common cards of the current set, e.g. Divination): which set, its step and captain. */
export interface FreeSet {
  slug: string;
  name: string;
  step: number | null;
  /** Every step threshold of the track (ascending). */
  steps: number[];
  captain: number;
  competitions: string[];
  /** Bonus per special card edition (Holo, Shiny, Full Art…) on this track. */
  editionBonus: Record<string, number>;
}

type SpecialEditions = { editions?: { bonus: number; edition_names: string[] }[] } | null | undefined;

/** engineConfiguration.specialEditionCards → { edition name: bonus fraction }. */
export function editionBonusOf(x: SpecialEditions): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of x?.editions ?? []) for (const n of e.edition_names ?? []) out[n] = Math.max(out[n] ?? 0, Number(e.bonus) || 0);
  return out;
}

async function loadFreeSet(c: SorareClient, slug: string): Promise<FreeSet | null> {
  const d = await c.query<{
    cardSets: { nodes: { slug: string; name: string; lastGameDate: string | null; availableCompetitions: { slug: string }[] }[] };
    user: {
      setBoard: {
        rarities?: string[];
        steps?: { target?: number; state?: string; engineConfiguration?: { captain: number | null; specialEditionCards?: SpecialEditions } }[];
      } | null;
    };
  }>(
    `query($slug:String!){ cardSets(active: true, first: 3) { nodes { slug name lastGameDate availableCompetitions { slug } } }
       user(slug:$slug){ setBoard(mode: CAREER, sport: FOOTBALL){ ... on CareerBoard { rarities }
         steps { ... on CareerStep { target state engineConfiguration { captain specialEditionCards } } } } } }`,
    { slug },
  );
  const set = d.cardSets.nodes.find((x) => !x.lastGameDate || Date.parse(x.lastGameDate) > Date.now());
  if (!set) return null;
  const steps = d.user.setBoard?.steps ?? [];
  const cur = steps.find((x) => x.state && x.state !== "CLAIMED" && x.state !== "LOCKED") ?? null;
  return {
    slug: set.slug,
    name: set.name,
    step: cur?.target ?? null,
    steps: stepList(steps),
    captain: cur?.engineConfiguration?.captain ?? steps[0]?.engineConfiguration?.captain ?? 0.5,
    competitions: set.availableCompetitions.map((x) => x.slug),
    // Only the current set's editions (the table lists every past set too).
    editionBonus: Object.fromEntries(
      Object.entries(editionBonusOf((cur ?? steps[0])?.engineConfiguration?.specialEditionCards)).filter(([k]) => k.startsWith(`${set.slug}_`)),
    ),
  };
}

/* --------------------------------------------------------------- fixture */

interface RawTeam {
  slug: string;
  name: string;
  domesticLeagueRanking?: number | null;
  domesticLeague?: { slug: string } | null;
  pictureUrl?: string | null;
  shortName?: string | null;
}
interface RawGame {
  id: string;
  date: string;
  competition: { slug: string; pictureUrl?: string | null } | null;
  homeTeam: RawTeam | null;
  awayTeam: RawTeam | null;
}

interface RawFixture {
  slug: string;
  displayName: string;
  startDate: string;
  endDate: string;
  so5Leaderboards: { slug: string }[];
}

/**
 * Game Weeks still open for lineups: the live one (games not started yet can still be played)
 * and the upcoming one. With no live week, the upcoming one and the next.
 */
async function loadFixtures(c: SorareClient, only?: string) {
  const F = `slug displayName startDate endDate so5Leaderboards { slug }`;
  if (only) {
    // One later Game Week (opened from the menu). Its competitions are often not published yet:
    // the upcoming week's ones serve as rules templates.
    const d = await c.query<{ so5: { t: RawFixture | null; up: RawFixture | null } }>(
      `query($s:String!){ so5 { t: so5Fixture(slug: $s) { ${F} } up: so5Fixture(type: UPCOMING, sport: FOOTBALL) { ${F} } } }`,
      { s: only },
    );
    const t = d.so5.t;
    if (!t) throw new SorareError("Game Week non trovata su Sorare.");
    return {
      list: [{ fixture: { slug: t.slug, name: t.displayName, startDate: t.startDate, endDate: t.endDate, live: false } as FixtureInfo, leaderboardSlugs: t.so5Leaderboards.map((l) => l.slug) }],
      templates: d.so5.up?.so5Leaderboards.map((l) => l.slug) ?? [],
    };
  }
  const d = await c.query<{
    so5: { live: RawFixture | null; up: (RawFixture & { next: RawFixture | null }) | null };
  }>(`{ so5 { live: so5Fixture(type: LIVE, sport: FOOTBALL) { ${F} } up: so5Fixture(type: UPCOMING, sport: FOOTBALL) { ${F} next { ${F} } } } }`);
  const { live, up } = d.so5;
  const live2 = live && Date.parse(live.endDate) > Date.now() ? live : null;
  const list = live2 ? [live2, up] : [up, up?.next];
  const out = list.filter((x): x is RawFixture => !!x).map((x) => ({
    fixture: {
      slug: x.slug,
      name: x.displayName,
      startDate: x.startDate,
      endDate: x.endDate,
      live: x === live2,
    } as FixtureInfo,
    leaderboardSlugs: x.so5Leaderboards.map((l) => l.slug),
  }));
  if (!out.length) throw new SorareError("Nessuna Game Week aperta trovata su Sorare.");
  return { list: out, templates: [] as string[] };
}

/** The Game Weeks after the given one, up to a date (for the menu; their data loads when opened). */
async function loadLaterFixtures(c: SorareClient, fromSlug: string, until: number): Promise<FixtureInfo[]> {
  type N = { slug: string; displayName: string; startDate: string; endDate: string; next?: N | null };
  const F = `slug displayName startDate endDate`;
  const out: FixtureInfo[] = [];
  let slug = fromSlug;
  for (let i = 0; i < 6; i++) {
    const d = await c.query<{ so5: { f: { next: N | null } | null } }>(
      `query($s:String!){ so5 { f: so5Fixture(slug: $s) { next { ${F} next { ${F} next { ${F} } } } } } }`,
      { s: slug },
    );
    let n = d.so5.f?.next ?? null;
    if (!n) break;
    while (n) {
      if (Date.parse(n.startDate) > until) return out;
      out.push({ slug: n.slug, name: n.displayName, startDate: n.startDate, endDate: n.endDate, live: false });
      slug = n.slug;
      n = n.next ?? null;
    }
  }
  return out;
}

const TEAM = `slug name ... on Club { domesticLeagueRanking pictureUrl shortName domesticLeague { slug } }`;

/** Fetch the fixture games, splitting the date window when it exceeds the complexity budget. */
async function loadGames(c: SorareClient, slug: string, from: string, to: string): Promise<RawGame[]> {
  try {
    const d = await c.query<{ so5: { so5Fixture: { games: RawGame[] } } }>(
      `query($slug:String!,$from:ISO8601DateTime,$to:ISO8601DateTime){ so5 { so5Fixture(slug:$slug) {
          games(fromDate:$from, toDate:$to) { id date competition { slug pictureUrl } homeTeam { ${TEAM} } awayTeam { ${TEAM} } } } } }`,
      { slug, from, to },
    );
    return d.so5.so5Fixture.games;
  } catch (e) {
    const tooBig = isComplexity(e);
    const a = Date.parse(from);
    const b = Date.parse(to);
    if (!tooBig || b - a < 3600_000) throw e;
    const mid = new Date(Math.floor((a + b) / 2)).toISOString();
    const [x, y] = await Promise.all([loadGames(c, slug, from, mid), loadGames(c, slug, mid, to)]);
    const seen = new Set<string>();
    return [...x, ...y].filter((g) => {
      const k = `${g.date}|${g.homeTeam?.slug}|${g.awayTeam?.slug}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
}

interface TeamEntry {
  games: TeamGame[];
  rank: number | null;
  oppRank: number | null;
}

function gamesByTeam(games: RawGame[]) {
  const map = new Map<string, TeamEntry>();
  for (const g of games) {
    if (!g.homeTeam || !g.awayTeam) continue;
    for (const [me, opp, home] of [
      [g.homeTeam, g.awayTeam, true],
      [g.awayTeam, g.homeTeam, false],
    ] as const) {
      const e = map.get(me.slug) ?? { games: [], rank: me.domesticLeagueRanking ?? null, oppRank: null };
      e.games.push({
        gameId: g.id.replace(/^Game:/, ""),
        date: g.date,
        home,
        opponentSlug: opp.slug,
        opponentName: opp.name,
        competitionSlug: g.competition?.slug ?? "",
      });
      e.oppRank = opp.domesticLeagueRanking ?? e.oppRank;
      map.set(me.slug, e);
    }
  }
  return map;
}

/** Short name and logo of every club playing, plus the league logos, for the match list. */
export function teamsAndLogos(games: RawGame[]) {
  const teams: Record<string, TeamBadge> = {};
  const leagueLogos: Record<string, string> = {};
  for (const g of games) {
    for (const t of [g.homeTeam, g.awayTeam])
      if (t) teams[t.slug] ??= { name: t.shortName || t.name, logo: t.pictureUrl ?? null };
    if (g.competition?.pictureUrl) leagueLogos[g.competition.slug] ??= g.competition.pictureUrl;
  }
  return { teams, leagueLogos };
}

/* ---------------------------------------------------------- leaderboards */

interface RawLeaderboard {
  slug: string;
  displayName: string;
  rarityType: string;
  teamsCap: number | null;
  rulesSummary: string;
  defaultAverageScore: string | null;
  engineConfiguration: {
    captain: number | null;
    season: number | null;
    grade: number | null;
    collection: boolean | null;
    specialEditionCards?: SpecialEditions;
  };
  rules: {
    rarities: string[] | null;
    competitions: { slug: string }[] | null;
    age: { max: number | null } | null;
    sumOfAverageScores: number | null;
    averageScores: { averageType: string | null; max: number } | null;
    appearances: { positions: Position[] }[] | null;
  } | null;
  displayedTypedRules: { key: string; descriptions: { title: string }[] }[];
}

const LB_FIELDS = `slug displayName rarityType teamsCap rulesSummary defaultAverageScore
  engineConfiguration { captain season grade collection specialEditionCards }
  rules { rarities competitions { slug } age { max } sumOfAverageScores averageScores { averageType max } appearances { positions } }
  displayedTypedRules { key descriptions { title } }`;

export function normalizeLeaderboard(l: RawLeaderboard): LeaderboardRules | null {
  const r = l.rules;
  const slots = (r?.appearances ?? []).map((a) => a.positions.filter((p) => POSITIONS.includes(p)));
  if (!slots.length) return null;
  const seasonRule = l.displayedTypedRules.find((x) => x.key === "SeasonBonus");
  const minInSeason = Number(seasonRule?.descriptions.map((d) => d.title).join(" ").match(/\d+/)?.[0] ?? 0);
  const avgType = r?.averageScores?.averageType ?? l.defaultAverageScore ?? "";
  const cap = r?.sumOfAverageScores ?? r?.averageScores?.max ?? null;
  const ec = l.engineConfiguration;
  return {
    slug: l.slug,
    name: l.displayName,
    rarityType: l.rarityType,
    rarities: r?.rarities ?? [l.rarityType],
    competitions: (r?.competitions ?? []).map((x) => x.slug),
    maxAge: r?.age?.max ?? null,
    cap,
    capAverage: /FIVE/.test(avgType) ? "l5" : "l15",
    slots,
    minInSeason,
    captainBonus: ec.captain ?? 0,
    useSeasonBonus: ec.season != null,
    useXpBonus: ec.grade != null,
    useCollectionBonus: ec.collection !== false && (ec.season != null || ec.grade != null),
    editionBonus: editionBonusOf(ec.specialEditionCards),
    teamsCap: l.teamsCap,
    summary: l.rulesSummary,
  };
}

async function loadLeaderboards(c: SorareClient, slugs: string[]) {
  // Measured: ~53 complexity points per leaderboard with these fields.
  const batches = chunk(slugs, c.pageSize(56, 100));
  const raw = await Promise.all(
    batches.map((b) =>
      splitOnComplexity(b, async (part) => {
        const d = await c.query<{ so5: Record<string, RawLeaderboard> }>(
          `{ so5 { ${part.map((s, i) => `l${i}: so5Leaderboard(slug: ${JSON.stringify(s)}) { ${LB_FIELDS} }`).join("\n")} } }`,
        );
        return Object.values(d.so5);
      }),
    ),
  );
  return raw
    .flat()
    .map(normalizeLeaderboard)
    .filter((x): x is LeaderboardRules => !!x);
}

/* ----------------------------------------------------------------- cards */

interface RawCard {
  slug: string;
  rarityTyped: Rarity;
  seasonYear: number;
  inSeasonEligible: boolean;
  anyPositions?: Position[];
  pictureUrl?: string | null;
  cardEditionName?: string | null;
  pb?: { seasonBasisPoints: number; xpBasisPoints: number; collectionBasisPoints: number };
  player?: { slug: string; activeClub: { slug: string } | null };
  cardSet?: { slug: string } | null;
}

const CARD_FIELDS = `slug rarityTyped seasonYear inSeasonEligible pictureUrl ... on Card {
  anyPositions
  pb: powerBreakdown { seasonBasisPoints xpBasisPoints collectionBasisPoints }
  player { slug activeClub { slug } } }`;

/** Sorare accepts at most 20 teamSlugs per query, so larger lists are split. */
/**
 * The user's cards of these clubs. Sorare accepts at most 20 teamSlugs per `cards` field, so each group of 20 clubs
 * is one alias of the same query: one call for all of them (most galleries fit in the first page), then more pages
 * only for the groups that have them.
 */
async function loadCards(c: SorareClient, userSlug: string, rarities: string[], teamSlugs: string[], withSet = false) {
  // Measured: ~14 complexity points per card (a bit more with the card set).
  const per = withSet ? 18 : 15;
  // Set cards also need their edition (Holo, Shiny… get a bonus on the Set track).
  const fields = withSet ? `${CARD_FIELDS} ... on Card { cardSet { slug } cardEditionName }` : CARD_FIELDS;
  type Page = { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: RawCard[] };
  let open = chunk(teamSlugs, 20).map((t) => ({ t, after: null as string | null }));
  const cards: RawCard[] = [];
  let size = c.pageSize(per * open.length);
  for (let round = 0; round < 400 && open.length; round++) {
    let d: { user: Record<string, Page> };
    try {
      d = await c.query(
        `query($slug:String!,$r:[Rarity!]${open.map((_, i) => `,$t${i}:[String!],$a${i}:String`).join("")}){ user(slug:$slug){
           ${open.map((_, i) => `c${i}: cards(first:${size}, after:$a${i}, sport:FOOTBALL, rarities:$r, teamSlugs:$t${i}){ pageInfo { hasNextPage endCursor } nodes { ${fields} } }`).join("\n")} } }`,
        Object.fromEntries([["slug", userSlug], ["r", rarities], ...open.flatMap((o, i) => [[`t${i}`, o.t], [`a${i}`, o.after]])]),
      );
    } catch (e) {
      if (isComplexity(e) && size > 1) {
        size = Math.max(1, Math.floor(size / 2));
        continue;
      }
      throw e;
    }
    const next: typeof open = [];
    open.forEach((o, i) => {
      const pg = d.user[`c${i}`];
      cards.push(...pg.nodes);
      if (pg.pageInfo.hasNextPage) next.push({ t: o.t, after: pg.pageInfo.endCursor });
    });
    // Groups with more cards: bigger pages for each, now that fewer share the budget.
    if (next.length < open.length && next.length) size = Math.max(size, c.pageSize(per * next.length));
    open = next;
  }
  return cards;
}

/* --------------------------------------------------------------- players */

interface RawPlayer {
  slug: string;
  displayName: string;
  position: Position;
  age: number | null;
  activeClub: { slug: string; name: string; domesticLeague: { slug: string } | null } | null;
  l5: number | null;
  l15: number | null;
  l40: number | null;
  aaL15: number | null;
  apps5: number | null;
  apps15: number | null;
  proj: number | null;
  odds: { starterOddsBasisPoints: number; substituteOddsBasisPoints: number } | null;
  playingStatus: string | null;
  activeInjuries: { kind: string | null; expectedEndDate: string | null }[];
  activeSuspensions: { id: string }[];
}

interface RawHistory {
  slug: string;
  games: { score: number; anyGame: { competition: { slug: string } | null } | null }[];
}

const PLAYER_FIELDS = `... on Player { slug displayName position age
  activeClub { slug name domesticLeague { slug } }
  l5: averageScore(type: LAST_FIVE_SO5_AVERAGE_SCORE)
  l15: averageScore(type: LAST_FIFTEEN_SO5_AVERAGE_SCORE)
  l40: averageScore(type: LAST_FORTY_SO5_AVERAGE_SCORE)
  aaL15: averageScore(type: LAST_FIFTEEN_AVERAGE_ALL_AROUND_SCORE)
  apps5: lastFiveSo5Appearances apps15: lastFifteenSo5Appearances
  proj: nextClassicFixtureProjectedScore
  odds: nextClassicFixturePlayingStatusOdds { starterOddsBasisPoints substituteOddsBasisPoints }
  playingStatus activeInjuries { kind expectedEndDate } activeSuspensions { id } }`;

async function loadPlayers(c: SorareClient, slugs: string[]) {
  // Measured: ~24 complexity points per player.
  const res = await Promise.all(
    chunk(slugs, c.pageSize(25, 200)).map((b) =>
      splitOnComplexity(b, async (part) =>
        (await c.query<{ players: RawPlayer[] }>(`query($s:[String!]){ players(slugs:$s){ ${PLAYER_FIELDS} } }`, { s: part }))
          .players,
      ),
    ),
  );
  return res.flat();
}

const HISTORY_FIELDS = `... on Player { slug
  games: playerGameScores(last: 25) { ... on PlayerGameScore { score anyGame { competition { slug } } } } }`;

/**
 * Stats and club history of each player in the same call (before: two calls per 100 players). Sorare takes at most
 * 100 slugs per list and one `players` field per query, so one call per 100 players (~67 complexity points each).
 */
async function loadPlayersAndHistory(c: SorareClient, slugs: string[]): Promise<{ players: RawPlayer[]; history: RawHistory[] }> {
  const res = await Promise.all(
    chunk(slugs, c.pageSize(67, 100)).map((b) =>
      splitOnComplexity(b, async (part) =>
        (await c.query<{ players: (RawPlayer & RawHistory)[] }>(`query($s:[String!]){ players(slugs:$s){ ${PLAYER_FIELDS} ${HISTORY_FIELDS} } }`, { s: part }))
          .players,
      ),
    ),
  );
  const all = res.flat();
  return {
    players: all as RawPlayer[],
    history: all.map((p) => ({ slug: p.slug, games: p.games ?? [] })),
  };
}

/** Last 25 games with their competition, to leave national-team games out of club form. */
async function loadHistory(c: SorareClient, slugs: string[]) {
  // Measured: ~42 complexity points per player (the competition per game is the expensive part).
  const res = await Promise.all(
    chunk(slugs, c.pageSize(45, 200)).map((b) =>
      splitOnComplexity(b, async (part) =>
        (
          await c.query<{ players: RawHistory[] }>(
            `query($s:[String!]){ players(slugs:$s){ ... on Player { slug
               games: playerGameScores(last: 25) { ... on PlayerGameScore { score anyGame { competition { slug } } } } } } }`,
            { s: part },
          )
        ).players,
      ),
    ),
  );
  return res.flat();
}


/* ------------------------------------------------------ recent games (matchups) */

interface ClubGameRef {
  id: string;
  date: string;
  league: string;
}

/** Last five games of each club, keeping only league games. Measured: ~17 complexity points per club. */
async function loadRecentLeagueGames(c: SorareClient, clubs: string[], leagues: string[]) {
  type Raw = {
    slug: string;
    lastFiveGames: { id: string; date: string; competition: { slug: string } | null; homeTeam: { slug: string } | null; homeGoals: number | null; awayGoals: number | null }[];
  };
  const res = await Promise.all(
    chunk(clubs, c.pageSize(18, 100)).map((b) =>
      splitOnComplexity(b, async (part) =>
        (
          await c.query<{ football: { clubs: Raw[] } }>(
            `query($s:[String!]!){ football { clubs(slugs:$s){ slug lastFiveGames { id date competition { slug } homeTeam { slug } homeGoals awayGoals } } } }`,
            { s: part },
          )
        ).football.clubs,
      ),
    ),
  );
  const games = new Map<string, ClubGameRef>();
  // Team strength: goal difference per game over the club's last league games.
  const gd = new Map<string, number>();
  for (const club of res.flat()) {
    let sum = 0, n = 0;
    for (const g of club.lastFiveGames) {
      const league = g.competition?.slug ?? "";
      if (!leagues.includes(league)) continue;
      games.set(g.id, { id: g.id.replace(/^Game:/, ""), date: g.date, league });
      if (g.homeGoals == null || g.awayGoals == null || Date.parse(g.date) > Date.now()) continue;
      sum += g.homeTeam?.slug === club.slug ? g.homeGoals - g.awayGoals : g.awayGoals - g.homeGoals;
      n++;
    }
    if (n) gd.set(club.slug, sum / n);
  }
  return { refs: [...games.values()], gd };
}

/** Last 15 games of each club (league games only), for the match model's player rates. One alias per club (API rule). */
async function loadLeagueHistory(c: SorareClient, clubs: string[], leagues: string[]) {
  type Raw = { latestGames: { nodes: { id: string; date: string; competition: { slug: string } | null }[] } } | null;
  const res = await Promise.all(
    // Measured: ~76 complexity points per club.
    chunk(clubs, c.pageSize(80, 20)).map((b) =>
      splitOnComplexity(b, async (part) => {
        const d = await c.query<{ football: Record<string, Raw> }>(
          `{ football { ${part.map((s, i) => `c${i}: club(slug:"${s}"){ latestGames(first:15){ nodes { id date competition { slug } } } }`).join(" ")} } }`,
        );
        return part.map((_, i) => d.football[`c${i}`]?.latestGames.nodes ?? []);
      }),
    ),
  );
  const games = new Map<string, ClubGameRef>();
  for (const g of res.flat(2)) {
    const league = g.competition?.slug ?? "";
    if (leagues.includes(league) && Date.parse(g.date) < Date.now()) games.set(g.id, { id: g.id.replace(/^Game:/, ""), date: g.date, league });
  }
  return [...games.values()];
}

/** Compact starter line of a past game: [player, team, position, formationPlace, minutes, score]. */
type GameRow = [string, string, Position, number, number, number];
interface GameDetail {
  home: string;
  away: string;
  rows: GameRow[];
  /** [player, set pieces + corners taken, minutes] for everyone who played. */
  sp: [string, number, number][];
  /** [player, team, position, started, minutes, AA, goals, assists, shots, big chances created] for everyone who played. */
  ap?: [string, string, Position, 0 | 1, number, number, number, number, number, number][];
}

const GAME_FIELDS = `homeTeam { slug } awayTeam { slug }
  playerGameScores { score positionTyped anyPlayer { slug } ... on PlayerGameScore { allAroundScore }
    anyPlayerGameStats { ... on PlayerGameStats { formationPlace minsPlayed gameStarted setPieceTaken cornerTaken goals goalAssist totalScoringAtt bigChanceCreated anyTeam { slug } } } }`;

/** Fetches past games in aliased batches. Measured: ~93 complexity points per game (5 per call anonymously). */
async function fetchGames(c: SorareClient, ids: string[]): Promise<Record<string, GameDetail>> {
  type Raw = {
    homeTeam: { slug: string } | null;
    awayTeam: { slug: string } | null;
    playerGameScores: {
      score: number | null;
      allAroundScore?: number | null;
      positionTyped: Position | null;
      anyPlayer: { slug: string } | null;
      anyPlayerGameStats: {
        formationPlace: number | null;
        minsPlayed: number | null;
        gameStarted: number | null;
        goals: number | null;
        goalAssist: number | null;
        totalScoringAtt: number | null;
        bigChanceCreated: number | null;
        setPieceTaken: number | null;
        cornerTaken: number | null;
        anyTeam: { slug: string } | null;
      } | null;
    }[];
  };
  const out: Record<string, GameDetail> = {};
  await Promise.all(
    chunk(ids, c.pageSize(200, 100)).map((b) =>
      splitOnComplexity(b, async (part) => {
        const q = `{ football { ${part.map((id, i) => `g${i}: game(id:"${id}"){ ${GAME_FIELDS} }`).join(" ")} } }`;
        const d = await c.query<{ football: Record<string, Raw | null> }>(q);
        part.forEach((id, i) => {
          const g = d.football[`g${i}`];
          if (!g?.homeTeam || !g.awayTeam) return;
          const rows: GameRow[] = [];
          const sp: [string, number, number][] = [];
          const ap: NonNullable<GameDetail["ap"]> = [];
          for (const s of g.playerGameScores) {
            const st = s.anyPlayerGameStats;
            if (s.anyPlayer && st && (st.minsPlayed ?? 0) > 0) sp.push([s.anyPlayer.slug, (st.setPieceTaken ?? 0) + (st.cornerTaken ?? 0), st.minsPlayed ?? 0]);
            if (s.anyPlayer && st?.anyTeam && s.positionTyped && (st.minsPlayed ?? 0) > 0 && s.allAroundScore != null)
              ap.push([s.anyPlayer.slug, st.anyTeam.slug, s.positionTyped, st.gameStarted ? 1 : 0, st.minsPlayed ?? 0, s.allAroundScore,
                st.goals ?? 0, st.goalAssist ?? 0, st.totalScoringAtt ?? 0, st.bigChanceCreated ?? 0]);
            if (!s.anyPlayer || !st?.anyTeam || !s.positionTyped) continue;
            if ((st.minsPlayed ?? 0) < 45 || !st.formationPlace) continue;
            rows.push([s.anyPlayer.slug, st.anyTeam.slug, s.positionTyped, st.formationPlace, st.minsPlayed ?? 0, s.score ?? 0]);
          }
          out[id] = { home: g.homeTeam.slug, away: g.awayTeam.slug, rows, sp, ap };
        });
        return [];
      }),
    ),
  );
  return out;
}

/** Collects ids requested in the same moment and fetches them together (debounced). */
function gameBatcher(c: SorareClient) {
  let queue: { id: string; resolve: (g: GameDetail | null) => void; reject: (e: unknown) => void }[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = async () => {
    timer = null;
    const items = queue;
    queue = [];
    try {
      const got = await fetchGames(
        c,
        items.map((x) => x.id),
      );
      for (const x of items) x.resolve(got[x.id] ?? null);
    } catch (e) {
      for (const x of items) x.reject(e);
    }
  };
  return (id: string) =>
    new Promise<GameDetail | null>((resolve, reject) => {
      queue.push({ id, resolve, reject });
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, 150);
    });
}

/**
 * Past games never change once settled, so each one is cached forever in the Next.js data cache
 * (only when running inside Next). Games from the last 2 days are always refetched.
 */
async function loadGameDetails(c: SorareClient, refs: ClubGameRef[]) {
  const fetchOne = gameBatcher(c);
  const inNext = !!process.env.NEXT_RUNTIME;
  const settled = (r: ClubGameRef) => Date.parse(r.date) < Date.now() - 2 * 86400_000;
  const entries = await Promise.all(
    refs.map(async (r) => {
      const g =
        inNext && settled(r)
          ? await unstable_cache(() => fetchOne(r.id), ["game-v3", r.id], { revalidate: false })()
          : await fetchOne(r.id);
      return [r, g] as const;
    }),
  );
  return entries.filter((e): e is readonly [ClubGameRef, GameDetail] => !!e[1]);
}

interface MatchContext {
  model: MatchupModel;
  /** Goal difference per game over each club's last league games. */
  gd: Map<string, number>;
  /** Set pieces + corners taken per 90' by each player in those games (only with ≥90' played). */
  setPieces90: Map<string, number>;
  /** Each player's recent league appearances (for the match model). */
  apps: Map<string, AppearanceStats[]>;
  /** How much more (or less) AA a club concedes to a position than the league average, shrunk. */
  aaConceded: (club: string, position: string) => number;
}

/** What the match model needs, in plain arrays so it can be cached (Maps and functions cannot). */
export interface MatchRaw {
  gd: [string, number][];
  setPieces90: [string, number][];
  apps: [string, AppearanceStats[]][];
  /** AA conceded: [club|position, sum, n] and league average per position: [position, sum, n]. */
  conc: [string, number, number][];
  lg: [string, number, number][];
  rows: Appearance[];
}

/** Turns past games into appearances and builds the "conceded by role and side" model, team strength and set pieces. */
export function buildMatchContext(raw: MatchRaw): MatchContext {
  const conc = new Map(raw.conc.map(([k, sum, n]) => [k, { sum, n }]));
  const lg = new Map(raw.lg.map(([k, sum, n]) => [k, { sum, n }]));
  const aaConceded = (club: string, position: string) => {
    const c = conc.get(`${club}|${position}`), l = lg.get(position);
    if (!c || !l || l.n < 20) return 0;
    const base = l.sum / l.n;
    return (c.sum + base * 8) / (c.n + 8) - base;
  };
  return {
    model: buildMatchupModel(raw.rows),
    gd: new Map(raw.gd),
    setPieces90: new Map(raw.setPieces90),
    apps: new Map(raw.apps),
    aaConceded,
  };
}

async function loadMatchRaw(c: SorareClient, clubs: string[], leagues: string[]): Promise<MatchRaw> {
  const { refs, gd } = await loadRecentLeagueGames(c, clubs, leagues);
  const games = await loadGameDetails(c, refs);
  const spTot = new Map<string, [number, number]>();
  for (const [, g] of games)
    for (const [player, sp, mins] of g.sp ?? []) {
      const t = spTot.get(player) ?? [0, 0];
      spTot.set(player, [t[0] + sp, t[1] + mins]);
    }
  const setPieces90 = new Map([...spTot].filter(([, [, m]]) => m >= 90).map(([p, [sp, m]]) => [p, (sp / m) * 90]));
  // Match model inputs: each club's last 15 league games (cached forever once played) → player rates over
  // their last 15 appearances, and AA conceded by each club to each position over its last 6 games.
  const histRefs = await loadLeagueHistory(c, clubs, leagues).catch((e) => {
    console.error("league history", e);
    return refs;
  });
  const hist = (await loadGameDetails(c, histRefs)).sort((a, b) => b[0].date.localeCompare(a[0].date)); // newest first
  const pApps = new Map<string, AppearanceStats[]>();
  const conc = new Map<string, { sum: number; n: number }>(); // club|position
  const lg = new Map<string, { sum: number; n: number }>(); // position
  const clubGamesSeen = new Map<string, number>();
  for (const [, g] of hist) {
    const recent = new Set<string>();
    for (const club of [g.home, g.away]) {
      const n = (clubGamesSeen.get(club) ?? 0) + 1;
      clubGamesSeen.set(club, n);
      if (n <= 6) recent.add(club);
    }
    for (const [player, team, position, started, minutes, aa, goals, assists, shots, bigChances] of g.ap ?? []) {
      const list = pApps.get(player) ?? pApps.set(player, []).get(player)!;
      if (list.length < 15) list.push({ minutes, started: !!started, aa, goals, assists, shots, bigChances });
      if (!started) continue;
      const opp = team === g.home ? g.away : g.home;
      if (!recent.has(opp)) continue;
      const c = conc.get(`${opp}|${position}`) ?? { sum: 0, n: 0 };
      c.sum += aa; c.n++; conc.set(`${opp}|${position}`, c);
      const l = lg.get(position) ?? { sum: 0, n: 0 };
      l.sum += aa; l.n++; lg.set(position, l);
    }
  }
  const apps: Appearance[] = [];
  for (const [ref, g] of games)
    for (const [player, team, position, formationPlace, minutes, score] of g.rows)
      apps.push({
        gameId: ref.id,
        player,
        team,
        opponent: team === g.home ? g.away : g.home,
        league: ref.league,
        position,
        formationPlace,
        minutes,
        score,
      });
  return {
    gd: [...gd],
    setPieces90: [...setPieces90],
    apps: [...pApps],
    conc: [...conc].map(([k, v]) => [k, v.sum, v.n]),
    lg: [...lg].map(([k, v]) => [k, v.sum, v.n]),
    rows: apps,
  };
}

/* ------------------------------------------------------------------ odds */

/** Upcoming games with bookmaker odds (free CSV, updated before each round). Leagues: SP1 = LaLiga, E0 = Premier League. */
async function loadOdds(): Promise<OddsRow[]> {
  const res = await fetch("https://www.football-data.co.uk/fixtures.csv", { cache: "no-store", signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`odds HTTP ${res.status}`);
  return parseOddsCsv(await res.text()).filter((r) => r.div === "SP1" || r.div === "E0");
}

/** Expected goals [home, away] for each upcoming game, keyed by "home|away" club slugs (closest date wins). */
function oddsIndex(rows: OddsRow[], clubs: string[]) {
  const idx = new Map<string, { date: string; lam: [number, number] }[]>();
  for (const r of rows) {
    const h = slugForTeam(r.home, clubs), a = slugForTeam(r.away, clubs);
    if (!h || !a) continue;
    (idx.get(`${h}|${a}`) ?? idx.set(`${h}|${a}`, []).get(`${h}|${a}`)!).push({ date: r.date, lam: lambdasFromOdds(r) });
  }
  return (home: string, away: string, date: string): [number, number] | null => {
    const c = (idx.get(`${home}|${away}`) ?? []).filter((x) => Math.abs(Date.parse(x.date) - Date.parse(date.slice(0, 10))) <= 2 * 86400_000);
    return c[0]?.lam ?? null;
  };
}

/* ------------------------------------------------------------------ cache */

function hash(s: string) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** Next.js data cache when running inside Next, plain call otherwise (tests, scripts). */
/** Cache tag of Nic's cards: dropped by the scheduled gallery update (Tuesday and Friday, 13:00 Rome). */
export const GALLERY_TAG = "gallery";

function cached<T>(key: string[], revalidate: number, fn: () => Promise<T>, tags?: string[]): Promise<T> {
  if (!process.env.NEXT_RUNTIME) return fn();
  return unstable_cache(fn, key, { revalidate, tags })();
}

/** Predicted line-ups (Rotowire for the 4 leagues and the Champions League, FutbolFantasy for LaLiga), refreshed every 30 minutes. */
export function loadPredSources(): Promise<PredSource[]> {
  return cached(["pred-xi-v2"], 1800, async () =>
    Promise.all([loadRotowire([...SET_LEAGUES.map(([, l]) => l as string), CHAMPIONS]), loadFutbolFantasy()]),
  ).catch((e) => {
    console.error("predicted lineups", e);
    return [] as PredSource[];
  });
}

/* ------------------------------------------------------------------ main */

/** Nic's gallery: the default user. Friends open the app with ?u=<their Sorare username>. */
export const OWNER_SLUG = process.env.SORARE_USER_SLUG || "nic-cariglia";

/** Hot Streak (In-Season) competitions of LaLiga and Premier League (not the Championship). */
export const HOT_STREAK_RE = /-in_season_(spain|england)_(limited|rare|super_rare|unique)$/;
export const TARGET_LEAGUES = ["laliga-es", "premier-league-gb-eng"];
/** Champions League: its own Hot Streak ("European Champions", 5 Limited, captain +50%, min 4 In-Season). */
export const CHAMPIONS = "uefa-champions-league";
/** Competitions of the Pro (Hot Streak) mode. */
export const PRO_COMPETITIONS = [...TARGET_LEAGUES, CHAMPIONS];
/** Leagues the free Set can cover (the current set says which ones it actually allows). */
export const SET_LEAGUES = [
  ["spain", "laliga-es"],
  ["england", "premier-league-gb-eng"],
  ["germany", "bundesliga-de"],
  ["france", "ligue-1-fr"],
] as const;

export interface HotStreakData {
  userSlug: string;
  /** False for a friend's gallery (opened with ?u=…): Nic-only parts, like the "Giocate" history, are hidden. */
  isOwner?: boolean;
  nickname: string;
  weeks: GalleryData[];
  /** Later Game Weeks (about a month), loaded on demand through /api/week. */
  later?: FixtureInfo[];
  fetchedAt: string;
  apiCalls: number;
  apiCallKinds?: Record<string, number>;
  usedApiKey: boolean;
}

type OddsLookup = (home: string, away: string, date: string) => [number, number] | null;

function toPlayer(p: RawPlayer, team: TeamEntry | undefined, ctx: MatchContext | null, form: ClubForm | undefined, odds: OddsLookup | null): PlayerInfo {
  const model = ctx?.model ?? null;
  const firstGame = team?.games.map((g) => Date.parse(g.date)).sort()[0] ?? Date.now();
  const side = p.position === "Goalkeeper" ? null : (model?.sideOf(p.slug) ?? null);
  const opp = team?.games[0];
  // Match model: needs bookmaker odds for the next game.
  let matchModel: PlayerInfo["matchModel"] = null;
  if (opp && odds && p.activeClub) {
    const club = p.activeClub.slug;
    const lam = opp.home ? odds(club, opp.opponentSlug, opp.date) : odds(opp.opponentSlug, club, opp.date);
    if (lam) {
      const [own, against] = opp.home ? lam : [lam[1], lam[0]];
      const rates = playerRates(p.position, ctx?.apps.get(p.slug) ?? [], p.aaL15);
      matchModel = projectMatch(rates, p.position === "Goalkeeper", own, against, ctx?.aaConceded(opp.opponentSlug, p.position) ?? 0);
    }
  }
  const injury = p.activeInjuries.find((i) => !i.expectedEndDate || Date.parse(i.expectedEndDate) > firstGame);
  return {
    slug: p.slug,
    name: p.displayName,
    position: p.position,
    age: p.age,
    clubSlug: p.activeClub?.slug ?? null,
    clubName: p.activeClub?.name ?? null,
    leagueSlug: p.activeClub?.domesticLeague?.slug ?? null,
    l5: p.l5 ?? 0,
    l15: p.l15 ?? 0,
    recent: form?.recent ?? [],
    clubL5: form?.l5,
    clubL15: form?.l15,
    nationalSkipped: form?.nationalSkipped,
    l40: p.l40 ?? undefined,
    matchModel,
    dnpStreak: form?.dnpStreak,
    setPieces90: ctx?.setPieces90.get(p.slug) ?? null,
    teamGd: p.activeClub ? (ctx?.gd.get(p.activeClub.slug) ?? null) : null,
    opponentGd: opp ? (ctx?.gd.get(opp.opponentSlug) ?? null) : null,
    apps5: p.apps5,
    apps15: p.apps15,
    playingStatus: p.playingStatus,
    projectedScore: p.proj,
    starterOdds: p.odds ? p.odds.starterOddsBasisPoints / 10000 : null,
    subOdds: p.odds ? p.odds.substituteOddsBasisPoints / 10000 : null,
    injured: !!injury,
    injuryNote: injury
      ? `${injury.kind ?? "Infortunio"}${injury.expectedEndDate ? ` (rientro ${injury.expectedEndDate.slice(0, 10)})` : ""}`
      : null,
    suspended: p.activeSuspensions.length > 0,
    games: team?.games ?? [],
    teamRank: team?.rank ?? null,
    opponentRank: team?.oppRank ?? null,
    side,
    matchup: opp && model ? model.vs(opp.opponentSlug, opp.opponentName, roleKey(p.position, side)) : null,
  };
}

function toCard(rc: RawCard, fallback: Position, bonusEditions: Set<string>): CardInfo {
  return {
    slug: rc.slug,
    playerSlug: rc.player!.slug,
    rarity: rc.rarityTyped,
    seasonYear: rc.seasonYear,
    inSeason: rc.inSeasonEligible,
    positions: (rc.anyPositions?.length ? rc.anyPositions : [fallback]).filter((p) => POSITIONS.includes(p)),
    seasonBonus: (rc.pb?.seasonBasisPoints ?? 0) / 10000,
    xpBonus: (rc.pb?.xpBasisPoints ?? 0) / 10000,
    collectionBonus: (rc.pb?.collectionBasisPoints ?? 0) / 10000,
    // Only editions with a bonus are kept: the cached data must stay under Vercel's 2 MB limit.
    ...(rc.cardEditionName && bonusEditions.has(rc.cardEditionName) ? { edition: rc.cardEditionName } : {}),
    pictureUrl: rc.pictureUrl ?? null,
  };
}

/**
 * Hot Streak is now also a Sorare "Pro" track (career board) where any LaLiga / Premier League game can be picked,
 * day by day, with the same rules as the weekly In-Season competition (5 cards, captain +50%, min 4 In-Season,
 * Limited or Rare). Some midweek Game Weeks have no weekly In-Season competition for a league even though its games
 * are playable on the Pro track: for those, the rules of the other Game Week's competition of that league are reused.
 */
export function weekLeaderboards(
  fixtureSlug: string,
  all: LeaderboardRules[],
  own: Set<string>,
  games: { competition?: { slug: string } | null }[],
  /** Champions League Hot Streak only when the user has that track. */
  champions = true,
): LeaderboardRules[] {
  const out = all.filter((l) => own.has(l.slug));
  for (const [country, league] of [["spain", "laliga-es"], ["england", "premier-league-gb-eng"], ["europe", CHAMPIONS]] as const) {
    if (!games.some((g) => g.competition?.slug === league)) continue;
    if (league === CHAMPIONS && !champions) continue;
    if (out.some((l) => l.slug.includes(`-in_season_${country}_`))) continue;
    for (const rarity of ["limited", "rare"]) {
      // Same league if available, else the other league's rules with this league's players.
      const tpl =
        all.find((l) => l.slug.endsWith(`-in_season_${country}_${rarity}`)) ??
        all.find((l) => /-in_season_(spain|england)_/.test(l.slug) && l.slug.endsWith(`_${rarity}`));
      if (tpl) out.push({ ...tpl, competitions: [league], slug: `${fixtureSlug}-pro-in_season_${country}_${rarity}` });
    }
  }
  return out;
}

/**
 * The free Set track (common cards of the current set) as ONE leaderboard covering every league of the set with games
 * this week: on Sorare the Set board is not tied to a league (so5Competition null), a lineup can mix players of
 * LaLiga, Premier League, Bundesliga and Ligue 1, as long as they all play on the same day (pickableDays).
 * 5 cards like Hot Streak, captain bonus from the track, no XP/season bonuses but special editions (Holo, Shiny,
 * Full Art…) get the track's edition bonus, no In-Season minimum.
 */
export function setLeaderboards(
  fixtureSlug: string,
  week: LeaderboardRules[],
  games: { competition?: { slug: string } | null }[],
  set: FreeSet | null,
): LeaderboardRules[] {
  if (!set) return [];
  const leagues = SET_LEAGUES.map(([, league]) => league as string).filter(
    (league) => (!set.competitions.length || set.competitions.includes(league)) && games.some((g) => g.competition?.slug === league),
  );
  // The Set also takes the Champions League games of its clubs' players (Sorare: Tuesday/Wednesday are pickable days).
  if (games.some((g) => g.competition?.slug === CHAMPIONS)) leagues.push(CHAMPIONS);
  const tpl = week[0];
  if (!leagues.length || !tpl) return [];
  return [
    {
      ...tpl,
      slug: `${fixtureSlug}-set-${set.slug}_common`,
      name: set.name,
      rarityType: "common",
      rarities: ["common"],
      competitions: leagues,
      maxAge: null,
      cap: null,
      minInSeason: 0,
      captainBonus: set.captain,
      useSeasonBonus: false,
      useXpBonus: false,
      useCollectionBonus: false,
      editionBonus: set.editionBonus,
      teamsCap: null,
      summary: `Set ${set.name}: carte gratuite`,
    },
  ];
}

/**
 * Loads everything the app needs for the next two Game Weeks, keeping API calls to a minimum:
 * only LaLiga / Premier League Hot Streak rules, only cards of clubs of those leagues
 * (server-side teamSlugs filter), and player stats once per player for both weeks.
 */
/** The part of a load that is the same for every user: built once and cached for all of them (data.ts). */
export interface SharedData {
  fixtures: { fixture: FixtureInfo; leaderboardSlugs: string[] }[];
  gamesPerFixture: RawGame[][];
  leaderboards: LeaderboardRules[];
  later: FixtureInfo[];
  /** Match model inputs for every club of the Pro and Set leagues (null if Sorare failed). */
  match: MatchRaw | null;
  oddsRows: OddsRow[];
  predSources: PredSource[];
}

export async function loadShared(c = new SorareClient(), fixtureSlug?: string): Promise<SharedData> {
  const { list: fixtures, templates } = await loadFixtures(c, fixtureSlug);
  const lbSlugs = [...new Set([...fixtures.flatMap((f) => f.leaderboardSlugs), ...templates].filter((s) => HOT_STREAK_RE.test(s)))];
  const [gamesPerFixture, leaderboards, oddsRows, predSources, later] = await Promise.all([
    Promise.all(fixtures.map((f) => loadGames(c, f.fixture.slug, f.fixture.startDate, f.fixture.endDate))),
    loadLeaderboards(c, lbSlugs),
    loadOdds().catch((e) => {
      console.error("odds", e);
      return [] as OddsRow[];
    }),
    loadPredSources(),
    fixtureSlug
      ? Promise.resolve([] as FixtureInfo[])
      : loadLaterFixtures(c, fixtures[fixtures.length - 1].fixture.slug, Date.parse(fixtures[fixtures.length - 1].fixture.startDate) + 31 * 86400_000).catch(
          (e) => {
            console.error("later fixtures", e);
            return [] as FixtureInfo[];
          },
        ),
  ]);
  // Match model over every club a user can play: Pro leagues, Champions League, Set leagues, and the domestic
  // leagues of Champions League clubs from elsewhere (Inter, PSV…).
  const leagues = [...TARGET_LEAGUES, CHAMPIONS, ...SET_LEAGUES.map(([, l]) => l as string).filter((l) => !TARGET_LEAGUES.includes(l))];
  const inLeague = gamesPerFixture.flat().filter((x) => leagues.includes(x.competition?.slug ?? ""));
  const clubs = [...new Set(inLeague.flatMap((x) => [x.homeTeam?.slug, x.awayTeam?.slug]).filter((x): x is string => !!x))].sort();
  const matchupLeagues = [
    ...new Set([
      ...leagues,
      ...inLeague
        .filter((x) => x.competition?.slug === CHAMPIONS)
        .flatMap((x) => [x.homeTeam?.domesticLeague?.slug, x.awayTeam?.domesticLeague?.slug])
        .filter((x): x is string => !!x),
    ]),
  ];
  const match = await loadMatchRaw(c, clubs, matchupLeagues).catch((e) => {
    console.error("matchups", e);
    return null;
  });
  return { fixtures, gamesPerFixture, leaderboards, later, match, oddsRows, predSources };
}

export async function loadHotStreak(
  opts: { onProgress?: (m: string) => void; fixtureSlug?: string; userSlug?: string; shared?: SharedData } = {},
): Promise<HotStreakData> {
  const owner = opts.userSlug || OWNER_SLUG;
  const isOwner = owner === OWNER_SLUG;
  const c = new SorareClient();
  const log = opts.onProgress ?? (() => {});
  log("Game Week e competizioni…");
  // The part every user shares (Game Weeks, games, competitions, match model, odds, predicted line-ups) usually
  // comes ready from its own cache (see getShared in data.ts): then only the user's own data is read here.
  const [user, shared, proSteps, freeSet] = await Promise.all([
    loadUser(c, owner),
    opts.shared ?? loadShared(c, opts.fixtureSlug),
    loadStepTargets(c, owner).catch((e) => {
      console.error("steps", e);
      return { current: {} as Record<string, number>, lists: {} as Record<string, number[]> };
    }),
    loadFreeSet(c, owner).catch((e) => {
      console.error("free set", e);
      return null;
    }),
  ]);
  const stepTargets = freeSet?.step != null ? { ...proSteps.current, set: freeSet.step } : proSteps.current;
  const stepLists = freeSet?.steps.length ? { ...proSteps.lists, set: freeSet.steps } : proSteps.lists;

  const { fixtures, gamesPerFixture, leaderboards } = shared;
  // Pro: LaLiga and Premier League. Free Set: also the other leagues the current set allows (Bundesliga, Ligue 1).
  const setOnly = SET_LEAGUES.map(([, l]) => l as string).filter(
    (l) => !TARGET_LEAGUES.includes(l) && !!freeSet && (!freeSet.competitions.length || freeSet.competitions.includes(l)),
  );
  // Champions League: Pro only for a user who has its Hot Streak track (Nic does); the free Set takes them for everyone.
  const hasChampions = proSteps.current[CHAMPIONS] != null || !!proSteps.lists[CHAMPIONS]?.length;
  const leagues = [...TARGET_LEAGUES, ...(hasChampions || freeSet ? [CHAMPIONS] : []), ...setOnly];
  const inLeague = gamesPerFixture.map((g) => g.filter((x) => leagues.includes(x.competition?.slug ?? "")));
  const teamsOf = (pred: (league: string) => boolean) =>
    [
      ...new Set(
        inLeague
          .flat()
          .filter((x) => pred(x.competition?.slug ?? ""))
          .flatMap((x) => [x.homeTeam?.slug, x.awayTeam?.slug])
          .filter((x): x is string => !!x),
      ),
    ].sort();
  const proTeams = teamsOf((l) => TARGET_LEAGUES.includes(l) || (hasChampions && l === CHAMPIONS));
  // Free Set cards: clubs of the set's leagues, also those in the Champions League (Inter, PSV… have no Set cards).
  const setLeagueSet = new Set(SET_LEAGUES.map(([, l]) => l as string).filter((l) => !freeSet?.competitions.length || freeSet.competitions.includes(l)));
  const setTeams = [
    ...new Set(
      inLeague.flat().flatMap((x) =>
        [x.homeTeam, x.awayTeam]
          .filter((t) => t && (x.competition?.slug !== CHAMPIONS || setLeagueSet.has(t.domesticLeague?.slug ?? "")))
          .map((t) => t!.slug),
      ),
    ),
  ].sort();
  // …but in the live week only games not started yet can still be played.
  const now = Date.now();
  const teamMaps = inLeague.map((g, i) => gamesByTeam(fixtures[i].fixture.live ? g.filter((x) => Date.parse(x.date) > now) : g));

  log("Carte, statistiche e partite recenti…");
  // Cards change rarely: cached 6 hours. Player stats: 30 minutes. Each piece is cached on its own,
  // so a slow run that gets cut off still leaves the finished pieces for the next one.
  const rawCards = proTeams.length
    ? (
        await cached(["cards-v2", user.slug, hash(proTeams.join(","))], 6 * 3600, () =>
          loadCards(c, user.slug, ["limited", "rare", "super_rare", "unique"], proTeams),
          [GALLERY_TAG],
        )
      ).filter((rc) => rc.player)
    : [];
  // Free Set cards (commons of the current set only): cached 6 hours too.
  const setCards =
    freeSet && setTeams.length
      ? (
          await cached(["cards-set-v2", user.slug, freeSet.slug, hash(setTeams.join(","))], 6 * 3600, () =>
            loadCards(c, user.slug, ["common"], setTeams, true),
            [GALLERY_TAG],
          ).catch((e) => {
            console.error("set cards", e);
            return [] as RawCard[];
          })
        ).filter((rc) => rc.player && rc.cardSet?.slug === freeSet.slug)
      : [];
  rawCards.push(...setCards);
  const bonusEditions = new Set(Object.keys(freeSet?.editionBonus ?? {}));
  const playerSlugs = [...new Set(rawCards.map((rc) => rc.player!.slug))].sort();
  // Player stats and club form (national-team games left out), together in a few calls. If the combined query fails,
  // the two are read separately as before (without club form if that part fails).
  const { players: rawPlayers, history } = await loadPlayersAndHistory(c, playerSlugs).catch(async (e) => {
    console.error("players+history", e);
    return {
      players: await loadPlayers(c, playerSlugs),
      history: await loadHistory(c, playerSlugs).catch((e2) => {
        console.error("history", e2);
        return [] as RawHistory[];
      }),
    };
  });
  const formOf = new Map(
    history.map((h) => [h.slug, clubForm(h.games.map((g) => ({ score: g.score, competition: g.anyGame?.competition?.slug ?? "" })))]),
  );
  const ctx = shared.match ? buildMatchContext(shared.match) : null;
  // Bookmaker odds for the match model; without them the form-based model is used.
  const oddsRows = shared.oddsRows;
  const odds = oddsRows.length ? oddsIndex(oddsRows, proTeams) : null;
  const model = ctx?.model ?? null;
  const byPlayer = new Map(rawPlayers.map((p) => [p.slug, p]));
  // Predicted line-ups (Rotowire for the 4 leagues, FutbolFantasy for LaLiga), refreshed every 30 minutes.
  const predSources = shared.predSources;
  // Competition of each club's next game: its predicted XI for that game (LaLiga and Champions League ones differ).
  const nextComp = new Map<string, string>();
  for (const tm of teamMaps)
    for (const [club, t] of tm)
      for (const gm of t.games) {
        const cur = nextComp.get(club);
        if (Date.parse(gm.date) > now && (!cur || gm.date < cur.split("|")[0])) nextComp.set(club, `${gm.date}|${gm.competitionSlug}`);
      }
  const preds = predictedStarts(
    predSources,
    Object.fromEntries(
      rawPlayers
        .filter((p) => p.activeClub?.name)
        .map((p) => [p.slug, [p.displayName, p.activeClub!.name, nextComp.get(p.activeClub!.slug)?.split("|")[1]] as [string, string, string | undefined]]),
    ),
  );

  const weeks: GalleryData[] = fixtures.map((f, i) => {
    const lbSet = new Set(f.leaderboardSlugs);
    const players: Record<string, PlayerInfo> = {};
    for (const p of rawPlayers) {
      const team = p.activeClub ? teamMaps[i].get(p.activeClub.slug) : undefined;
      if (team) {
        const pl = toPlayer(p, team, ctx, formOf.get(p.slug), odds);
        const pr = preds[p.slug];
        players[p.slug] = pr ? { ...pl, predStart: pr.pct, predSources: pr.sources } : pl;
      }
    }
    const defences: Record<string, TeamDefence> = {};
    if (model)
      for (const t of teamMaps[i].values())
        for (const g of t.games)
          defences[g.opponentSlug] ??= { slug: g.opponentSlug, name: g.opponentName, table: model.table(g.opponentSlug, g.opponentName) };
    return {
      userSlug: user.slug,
      nickname: user.nickname,
      isOwner,
      fixture: f.fixture,
      defences,
      stepTargets,
      stepLists,
      ...teamsAndLogos(inLeague[i]),
      leaderboards: (() => {
        const week = weekLeaderboards(f.fixture.slug, leaderboards, lbSet, inLeague[i], hasChampions);
        return [...week, ...setLeaderboards(f.fixture.slug, week, inLeague[i], freeSet)];
      })(),
      cards: rawCards
        .filter((rc) => players[rc.player!.slug])
        .map((rc) => toCard(rc, byPlayer.get(rc.player!.slug)!.position, bonusEditions)),
      players,
      fetchedAt: new Date().toISOString(),
      apiCalls: c.calls,
      usedApiKey: c.hasKey,
    };
  });

  // Later Game Weeks for the menu: up to a month after the next one.
  const later = opts.fixtureSlug ? [] : shared.later;

  return {
    userSlug: user.slug,
    nickname: user.nickname,
    isOwner,
    weeks,
    later,
    fetchedAt: new Date().toISOString(),
    apiCalls: c.calls,
    apiCallKinds: c.kinds,
    usedApiKey: c.hasKey,
  };
}

/* ------------------------------------------------------- piano della giornata */

/**
 * Competitions of the "Piano della giornata" (Nic, 2026-12-10), besides the Pro Hot Streak:
 * weekly In Season Limited of LaLiga / Premier League, the uncapped Limited "Stanze" (ex Arena, every league) and the
 * two 7-card Classic Limited competitions (Champion: top 5 leagues; All Star: any league).
 */
export const PLAN_LB_RE =
  /-(in_season_(spain|england)_limited|all_seasons_all_star_arena_limited_uncapped|all_seasons_champions_limited|all_seasons_all_star_limited)$/;

export interface PlanExtras {
  fixtureSlug: string;
  leaderboards: LeaderboardRules[];
  /** Limited cards of clubs outside LaLiga / Premier League / Champions League (those are in the main data). */
  cards: CardInfo[];
  players: Record<string, PlayerInfo>;
  apiCalls: number;
}

/** What the plan needs on top of the main data: its competitions and Nic's Limited cards of every other league. */
export async function loadPlanExtras(fixtureSlug: string, userSlug = OWNER_SLUG, shared?: SharedData): Promise<PlanExtras> {
  const c = new SorareClient();
  const known = shared?.fixtures.findIndex((f) => f.fixture.slug === fixtureSlug) ?? -1;
  let fixture: FixtureInfo;
  let lbSlugs: string[];
  let games: RawGame[];
  if (known >= 0) {
    fixture = shared!.fixtures[known].fixture;
    lbSlugs = shared!.fixtures[known].leaderboardSlugs;
    games = shared!.gamesPerFixture[known];
  } else {
    const { list } = await loadFixtures(c, fixtureSlug);
    fixture = list[0].fixture;
    lbSlugs = list[0].leaderboardSlugs;
    games = await loadGames(c, fixture.slug, fixture.startDate, fixture.endDate);
  }
  const now = Date.now();
  const playable = fixture.live ? games.filter((x) => Date.parse(x.date) > now) : games;
  const teamMap = gamesByTeam(playable);
  // Clubs whose cards the main data already has (LaLiga, Premier League, Champions League games).
  const main = new Set(
    games.filter((x) => PRO_COMPETITIONS.includes(x.competition?.slug ?? "")).flatMap((x) => [x.homeTeam?.slug, x.awayTeam?.slug]),
  );
  const clubs = [...teamMap.keys()].filter((s) => !main.has(s)).sort();
  const [leaderboards, rawCards] = await Promise.all([
    loadLeaderboards(c, lbSlugs.filter((s) => PLAN_LB_RE.test(s))),
    clubs.length ? loadCards(c, userSlug, ["limited"], clubs) : Promise.resolve([] as RawCard[]),
  ]);
  const owned = rawCards.filter((rc) => rc.player);
  const slugs = [...new Set(owned.map((rc) => rc.player!.slug))].sort();
  const { players: rawPlayers, history } = slugs.length
    ? await loadPlayersAndHistory(c, slugs)
    : { players: [] as RawPlayer[], history: [] as RawHistory[] };
  const formOf = new Map(
    history.map((h) => [h.slug, clubForm(h.games.map((g) => ({ score: g.score, competition: g.anyGame?.competition?.slug ?? "" })))]),
  );
  const players: Record<string, PlayerInfo> = {};
  for (const p of rawPlayers) {
    const team = p.activeClub ? teamMap.get(p.activeClub.slug) : undefined;
    if (team) players[p.slug] = toPlayer(p, team, null, formOf.get(p.slug), null);
  }
  const byPlayer = new Map(rawPlayers.map((p) => [p.slug, p]));
  const cards = owned.filter((rc) => players[rc.player!.slug]).map((rc) => toCard(rc, byPlayer.get(rc.player!.slug)!.position, new Set()));
  return { fixtureSlug, leaderboards, cards, players, apiCalls: c.calls };
}
