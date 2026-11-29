import { SorareClient, SorareError } from "./client";
import type {
  CardInfo,
  FixtureInfo,
  GalleryData,
  LeaderboardRules,
  PlayerInfo,
  Position,
  Rarity,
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

async function loadUser(c: SorareClient, slug: string) {
  const d = await c.query<{ user: { slug: string; nickname: string } }>(
    `query($slug:String!){ user(slug:$slug){ slug nickname } }`,
    { slug },
  );
  return d.user;
}

/* --------------------------------------------------------------- fixture */

interface RawTeam {
  slug: string;
  name: string;
  domesticLeagueRanking?: number | null;
}
interface RawGame {
  date: string;
  competition: { slug: string } | null;
  homeTeam: RawTeam | null;
  awayTeam: RawTeam | null;
}

async function loadFixture(c: SorareClient) {
  const d = await c.query<{
    so5: {
      so5Fixture: {
        slug: string;
        displayName: string;
        startDate: string;
        endDate: string;
        so5Leaderboards: { slug: string }[];
      } | null;
    };
  }>(`{ so5 { so5Fixture(type: UPCOMING, sport: FOOTBALL) {
        slug displayName startDate endDate so5Leaderboards { slug } } } }`);
  const f = d.so5.so5Fixture;
  if (!f) throw new SorareError("Nessuna Game Week in arrivo trovata su Sorare.");
  const fixture: FixtureInfo = {
    slug: f.slug,
    name: f.displayName,
    startDate: f.startDate,
    endDate: f.endDate,
  };
  return { fixture, leaderboardSlugs: f.so5Leaderboards.map((l) => l.slug) };
}

const TEAM = `slug name ... on Club { domesticLeagueRanking }`;

/** Fetch the fixture games, splitting the date window when it exceeds the complexity budget. */
async function loadGames(c: SorareClient, slug: string, from: string, to: string): Promise<RawGame[]> {
  try {
    const d = await c.query<{ so5: { so5Fixture: { games: RawGame[] } } }>(
      `query($slug:String!,$from:ISO8601DateTime,$to:ISO8601DateTime){ so5 { so5Fixture(slug:$slug) {
          games(fromDate:$from, toDate:$to) { date competition { slug } homeTeam { ${TEAM} } awayTeam { ${TEAM} } } } } }`,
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

function gamesByTeam(games: RawGame[]) {
  const map = new Map<string, { games: TeamGame[]; rank: number | null; oppRank: number | null }>();
  for (const g of games) {
    if (!g.homeTeam || !g.awayTeam) continue;
    for (const [me, opp, home] of [
      [g.homeTeam, g.awayTeam, true],
      [g.awayTeam, g.homeTeam, false],
    ] as const) {
      const e = map.get(me.slug) ?? { games: [], rank: me.domesticLeagueRanking ?? null, oppRank: null };
      e.games.push({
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
  engineConfiguration { captain season grade collection }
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
  pb?: { seasonBasisPoints: number; xpBasisPoints: number; collectionBasisPoints: number };
  player?: { slug: string; activeClub: { slug: string } | null };
}

const CARD_FIELDS = `slug rarityTyped seasonYear inSeasonEligible ... on Card {
  anyPositions pictureUrl
  pb: powerBreakdown { seasonBasisPoints xpBasisPoints collectionBasisPoints }
  player { slug activeClub { slug } } }`;

async function loadCards(c: SorareClient, userSlug: string, rarities: string[]) {
  // Measured: ~14 complexity points per card.
  let size = c.pageSize(15);
  const cards: RawCard[] = [];
  let after: string | null = null;
  for (let page = 0; page < 400; page++) {
    let d: {
      user: { cards: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: RawCard[] } };
    };
    try {
      d = await c.query(
        `query($slug:String!,$after:String,$r:[Rarity!]){ user(slug:$slug){
           cards(first:${size}, after:$after, sport:FOOTBALL, rarities:$r){
             pageInfo { hasNextPage endCursor } nodes { ${CARD_FIELDS} } } } }`,
        { slug: userSlug, after, r: rarities },
      );
    } catch (e) {
      if (isComplexity(e) && size > 1) {
        size = Math.max(1, Math.floor(size / 2));
        continue;
      }
      throw e;
    }
    cards.push(...d.user.cards.nodes);
    if (!d.user.cards.pageInfo.hasNextPage) break;
    after = d.user.cards.pageInfo.endCursor;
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
  apps5: number | null;
  apps15: number | null;
  proj: number | null;
  odds: { starterOddsBasisPoints: number; substituteOddsBasisPoints: number } | null;
  playingStatus: string | null;
  activeInjuries: { kind: string | null; expectedEndDate: string | null }[];
  activeSuspensions: { id: string }[];
}

const PLAYER_FIELDS = `... on Player { slug displayName position age
  activeClub { slug name domesticLeague { slug } }
  l5: averageScore(type: LAST_FIVE_SO5_AVERAGE_SCORE)
  l15: averageScore(type: LAST_FIFTEEN_SO5_AVERAGE_SCORE)
  apps5: lastFiveSo5Appearances apps15: lastFifteenSo5Appearances
  proj: nextClassicFixtureProjectedScore
  odds: nextClassicFixturePlayingStatusOdds { starterOddsBasisPoints substituteOddsBasisPoints }
  playingStatus activeInjuries { kind expectedEndDate } activeSuspensions { id } }`;

async function loadPlayers(c: SorareClient, slugs: string[]) {
  // Measured: ~23 complexity points per player.
  const res = await Promise.all(
    chunk(slugs, c.pageSize(24, 200)).map((b) =>
      splitOnComplexity(b, async (part) =>
        (await c.query<{ players: RawPlayer[] }>(`query($s:[String!]){ players(slugs:$s){ ${PLAYER_FIELDS} } }`, { s: part }))
          .players,
      ),
    ),
  );
  return res.flat();
}

/* ------------------------------------------------------------------ main */

export interface LoadOptions {
  rarities?: string[];
  onProgress?: (msg: string) => void;
}

export async function loadGallery(input: string, opts: LoadOptions = {}): Promise<GalleryData> {
  const c = new SorareClient();
  const log = opts.onProgress ?? (() => {});
  const userSlug = toUserSlug(input);
  const rarities = opts.rarities?.length ? opts.rarities : ["limited", "rare", "super_rare", "unique"];

  log("Profilo e Game Week…");
  const [user, fx] = await Promise.all([loadUser(c, userSlug), loadFixture(c)]);

  log("Partite, competizioni e carte…");
  const [games, leaderboards, rawCards] = await Promise.all([
    loadGames(c, fx.fixture.slug, fx.fixture.startDate, fx.fixture.endDate),
    loadLeaderboards(c, fx.leaderboardSlugs),
    loadCards(c, user.slug, rarities),
  ]);
  const teamMap = gamesByTeam(games);

  // Only players whose club plays in this Game Week can score: fetch details for those only.
  const playing = new Set<string>();
  for (const rc of rawCards) {
    const club = rc.player?.activeClub?.slug;
    if (rc.player && club && teamMap.has(club)) playing.add(rc.player.slug);
  }
  log(`Statistiche di ${playing.size} giocatori…`);
  const rawPlayers = await loadPlayers(c, [...playing]);

  const now = Date.now();
  const players: Record<string, PlayerInfo> = {};
  for (const p of rawPlayers) {
    const team = p.activeClub ? teamMap.get(p.activeClub.slug) : undefined;
    const firstGame = team?.games.map((g) => Date.parse(g.date)).sort()[0] ?? now;
    const injury = p.activeInjuries.find((i) => !i.expectedEndDate || Date.parse(i.expectedEndDate) > firstGame);
    players[p.slug] = {
      slug: p.slug,
      name: p.displayName,
      position: p.position,
      age: p.age,
      clubSlug: p.activeClub?.slug ?? null,
      clubName: p.activeClub?.name ?? null,
      leagueSlug: p.activeClub?.domesticLeague?.slug ?? null,
      l5: p.l5 ?? 0,
      l15: p.l15 ?? 0,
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
    };
  }

  const cards: CardInfo[] = rawCards
    .filter((rc) => rc.player && players[rc.player.slug])
    .map((rc) => ({
      slug: rc.slug,
      playerSlug: rc.player!.slug,
      rarity: rc.rarityTyped,
      seasonYear: rc.seasonYear,
      inSeason: rc.inSeasonEligible,
      positions: (rc.anyPositions?.length ? rc.anyPositions : [players[rc.player!.slug].position]).filter((p) =>
        POSITIONS.includes(p),
      ),
      seasonBonus: (rc.pb?.seasonBasisPoints ?? 0) / 10000,
      xpBonus: (rc.pb?.xpBasisPoints ?? 0) / 10000,
      collectionBonus: (rc.pb?.collectionBasisPoints ?? 0) / 10000,
      pictureUrl: rc.pictureUrl ?? null,
    }));

  return {
    userSlug: user.slug,
    nickname: user.nickname,
    fixture: fx.fixture,
    leaderboards,
    cards,
    players,
    fetchedAt: new Date().toISOString(),
    apiCalls: c.calls,
    usedApiKey: c.hasKey,
  };
}
