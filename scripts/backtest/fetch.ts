/**
 * Backtest, step 1: downloads every LaLiga game played this season from the Sorare API
 * and every involved player's game history, into scripts/backtest/data/laliga.json.
 *
 *   npx -y tsx scripts/backtest/fetch.ts            # anonymous: ~10 minutes
 *   SORARE_API_KEY=... npx -y tsx scripts/backtest/fetch.ts
 *
 * Raw responses are cached in scripts/backtest/data/cache, so a rerun after a crash resumes.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SorareClient, SorareError } from "../../src/lib/sorare/client";
import type { Dataset, GameRec, HistRec, PlayerRow } from "./model";

const LEAGUE = "laliga-es";
const SEASON_START = process.env.SEASON_START ?? "2026-08-01";
const HISTORY_LAST = Number(process.env.HISTORY_LAST ?? 40);
const DIR = join(__dirname, "data");
const CACHE = join(DIR, "cache");
mkdirSync(CACHE, { recursive: true });

const c = new SorareClient();
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

/** Query with a disk cache (key = query + variables). */
async function q<T>(query: string, variables: Record<string, unknown> = {}, useCache = true): Promise<T> {
  const key = createHash("sha1").update(query + JSON.stringify(variables)).digest("hex");
  const f = join(CACHE, key + ".json");
  if (useCache && existsSync(f)) return JSON.parse(readFileSync(f, "utf8"));
  const d = await c.query<T>(query, variables);
  writeFileSync(f, JSON.stringify(d));
  return d;
}

const isComplexity = (e: unknown) => e instanceof SorareError && /complexity/i.test(e.message);
async function split<T, R>(items: T[], run: (b: T[]) => Promise<R[]>): Promise<R[]> {
  try {
    return await run(items);
  } catch (e) {
    if (!isComplexity(e) || items.length < 2) throw e;
    const mid = Math.ceil(items.length / 2);
    return [...(await split(items.slice(0, mid), run)), ...(await split(items.slice(mid), run))];
  }
}
const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const stripId = (id: string) => id.replace(/^Game:/, "");

/* ---------- 1. LaLiga clubs, from the current Game Week ---------- */
async function laligaClubs(): Promise<string[]> {
  const d = await q<{ so5: { up: { slug: string; startDate: string; endDate: string } } }>(
    `{ so5 { up: so5Fixture(type: UPCOMING, sport: FOOTBALL) { slug startDate endDate } } }`, {}, false);
  const f = d.so5.up;
  const g = await q<{ so5: { so5Fixture: { games: { competition: { slug: string } | null; homeTeam: { slug: string } | null; awayTeam: { slug: string } | null }[] } } }>(
    `query($slug:String!,$from:ISO8601DateTime,$to:ISO8601DateTime){ so5 { so5Fixture(slug:$slug) {
       games(fromDate:$from, toDate:$to) { competition { slug } homeTeam { slug } awayTeam { slug } } } } }`,
    { slug: f.slug, from: f.startDate, to: f.endDate }, false);
  const clubs = new Set<string>();
  for (const x of g.so5.so5Fixture.games)
    if (x.competition?.slug === LEAGUE) for (const t of [x.homeTeam, x.awayTeam]) if (t) clubs.add(t.slug);
  return [...clubs].sort();
}

async function lastFiveIds(clubs: string[]): Promise<string[]> {
  type Raw = { slug: string; lastFiveGames: { id: string; competition: { slug: string } | null }[] };
  const res = await split(clubs, async (part) =>
    (await q<{ football: { clubs: Raw[] } }>(
      `query($s:[String!]!){ football { clubs(slugs:$s){ slug lastFiveGames { id competition { slug } } } } }`, { s: part }, false)).football.clubs);
  return res.flatMap((r) => r.lastFiveGames.filter((g) => g.competition?.slug === LEAGUE).map((g) => stripId(g.id)));
}

/* ---------- 2. game details (all players, positions, sides, minutes, scores, official XI) ---------- */
const GAME_FIELDS = `date competition { slug } homeTeam { slug name } awayTeam { slug name }
  homeFormation { startingLineupAvailable startingLineup { slug } }
  awayFormation { startingLineupAvailable startingLineup { slug } }
  playerGameScores { score positionTyped anyPlayer { slug displayName }
    anyPlayerGameStats { ... on PlayerGameStats { formationPlace minsPlayed anyTeam { slug } } } }`;

type RawGame = {
  date: string; competition: { slug: string } | null;
  homeTeam: { slug: string; name: string } | null; awayTeam: { slug: string; name: string } | null;
  homeGoals: number | null; awayGoals: number | null;
  homeFormation: { startingLineupAvailable: boolean; startingLineup: { slug: string }[][] } | null;
  awayFormation: { startingLineupAvailable: boolean; startingLineup: { slug: string }[][] } | null;
  playerGameScores: { score: number | null; positionTyped: string | null; anyPlayer: { slug: string; displayName: string } | null;
    anyPlayerGameStats: { formationPlace: number | null; minsPlayed: number | null; anyTeam: { slug: string } | null } | null }[];
};

const names: Record<string, string> = {};
async function fetchGames(ids: string[]): Promise<GameRec[]> {
  const out: GameRec[] = [];
  for (const b of chunk(ids, c.pageSize(110, 50))) {
    await split(b, async (part) => {
      const d = await q<{ football: Record<string, RawGame | null> }>(
        `{ football { ${part.map((id, i) => `g${i}: game(id:"${id}"){ ${GAME_FIELDS} }`).join(" ")} } }`);
      part.forEach((id, i) => {
        const g = d.football[`g${i}`];
        if (!g?.homeTeam || !g.awayTeam) return;
        const starters = new Set<string>();
        for (const f of [g.homeFormation, g.awayFormation])
          if (f?.startingLineupAvailable) f.startingLineup.flat().forEach((p) => starters.add(p.slug));
        const rows: PlayerRow[] = [];
        for (const s of g.playerGameScores) {
          const st = s.anyPlayerGameStats;
          if (!s.anyPlayer || !st?.anyTeam) continue;
          names[s.anyPlayer.slug] = s.anyPlayer.displayName;
          rows.push({
            player: s.anyPlayer.slug, team: st.anyTeam.slug, position: (s.positionTyped ?? "Unknown") as PlayerRow["position"],
            formationPlace: st.formationPlace ?? null, minutes: st.minsPlayed ?? 0, score: s.score ?? 0,
            starter: starters.size ? starters.has(s.anyPlayer.slug) : (st.formationPlace ?? 0) > 0 && (st.minsPlayed ?? 0) > 0,
          });
        }
        out.push({ id, date: g.date, league: g.competition?.slug ?? "", home: g.homeTeam.slug, away: g.awayTeam.slug,
          homeName: g.homeTeam.name, awayName: g.awayTeam.name, homeGoals: null, awayGoals: null,
          officialXI: starters.size > 0, rows });
      });
      return [];
    });
  }
  return out;
}

/* ---------- 3. player histories (club + national games, with dates and competitions) ---------- */
type RawHist = { slug: string; games: { score: number; anyGame: { id: string; date: string; competition: { slug: string } | null } | null }[] };
async function fetchHistories(slugs: string[], last: number): Promise<Record<string, HistRec[]>> {
  const out: Record<string, HistRec[]> = {};
  const per = Math.round(42 * (last / 25) + 4);
  for (const b of chunk(slugs, c.pageSize(per, 50))) {
    const res = await split(b, async (part) =>
      (await q<{ players: RawHist[] }>(
        `query($s:[String!]){ players(slugs:$s){ ... on Player { slug
           games: playerGameScores(last: ${last}) { ... on PlayerGameScore { score anyGame { id date competition { slug } } } } } } }`,
        { s: part })).players);
    for (const p of res)
      out[p.slug] = p.games.filter((g) => g.anyGame).map((g) => ({
        gameId: stripId(g.anyGame!.id), date: g.anyGame!.date, competition: g.anyGame!.competition?.slug ?? "", score: g.score,
      }));
    log(`  storico: ${Object.keys(out).length}/${slugs.length} giocatori`);
  }
  return out;
}

/* ---------- 4. Nic's gallery (player slugs only), for the gallery-only view ---------- */
async function galleryPlayers(user: string, clubs: string[]): Promise<string[]> {
  const set = new Set<string>();
  for (const t of chunk(clubs, 20)) {
    let after: string | null = null;
    for (let page = 0; page < 200; page++) {
      const d: { user: { cards: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: { player?: { slug: string } }[] } } } =
        await q(`query($slug:String!,$after:String,$t:[String!]){ user(slug:$slug){
          cards(first:${c.pageSize(8)}, after:$after, sport:FOOTBALL, rarities:[limited,rare,super_rare,unique], teamSlugs:$t){
            pageInfo { hasNextPage endCursor } nodes { ... on Card { player { slug } } } } } }`, { slug: user, after, t }, false);
      d.user.cards.nodes.forEach((n) => n.player && set.add(n.player.slug));
      if (!d.user.cards.pageInfo.hasNextPage) break;
      after = d.user.cards.pageInfo.endCursor;
    }
  }
  return [...set];
}

async function main() {
  const now = Date.now();
  log("Club della Liga…");
  const clubs = await laligaClubs();
  log(`${clubs.length} club`);
  const games = new Map<string, GameRec>();
  const histories: Record<string, HistRec[]> = {};
  let pending = new Set(await lastFiveIds(clubs));
  // Closure: game → players → their histories → more LaLiga games, until nothing new appears.
  for (let round = 0; pending.size && round < 6; round++) {
    log(`Giro ${round + 1}: ${pending.size} partite da scaricare`);
    for (const g of await fetchGames([...pending])) if (g.league === LEAGUE) games.set(g.id, g);
    const newPlayers = [...new Set([...games.values()].flatMap((g) => g.rows.map((r) => r.player)))].filter((p) => !histories[p]);
    log(`  ${newPlayers.length} giocatori nuovi`);
    let hist: Record<string, HistRec[]>;
    try {
      hist = await fetchHistories(newPlayers, HISTORY_LAST);
    } catch (e) {
      log("  storico lungo rifiutato, riprovo con 25 partite:", (e as Error).message);
      hist = await fetchHistories(newPlayers, 25);
    }
    Object.assign(histories, hist);
    pending = new Set();
    for (const h of Object.values(hist))
      for (const x of h)
        if (x.competition === LEAGUE && x.date >= SEASON_START && Date.parse(x.date) < now - 3 * 3600_000 && !games.has(x.gameId))
          pending.add(x.gameId);
  }
  const season = [...games.values()].filter((g) => g.date >= SEASON_START && Date.parse(g.date) < now - 3 * 3600_000);
  let gallery: string[] = [];
  try {
    log("Galleria di Nic…");
    gallery = await galleryPlayers(process.env.SORARE_USER_SLUG || "nic-cariglia", clubs);
  } catch (e) {
    log("Galleria non letta:", (e as Error).message);
  }
  const data: Dataset = { fetchedAt: new Date().toISOString(), league: LEAGUE, games: season, histories, names, gallery };
  writeFileSync(join(DIR, "laliga.json"), JSON.stringify(data));
  log(`Fatto: ${season.length} partite, ${Object.keys(histories).length} giocatori, ${gallery.length} giocatori in galleria, ${c.calls} chiamate API`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
