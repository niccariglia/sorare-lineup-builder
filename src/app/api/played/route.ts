import { unstable_cache } from "next/cache";
import { SorareClient } from "@/lib/sorare/client";
import { hindsightBest, type Hindsight, type MatchSnapshot } from "@/lib/snapshot";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Saved "previsto" lineups live on the repository's `predictions` branch (written by .github/workflows/snapshot.yml). */
const RAW = "https://raw.githubusercontent.com/niccariglia/sorare-lineup-builder/refs/heads/predictions";

export interface IndexEntry {
  gameId: string;
  date: string;
  league: string;
  home: string;
  away: string;
}

export interface GameResult {
  status: string;
  homeGoals: number | null;
  awayGoals: number | null;
  /** Player slug → Sorare score (0 when he did not play). */
  scores: Record<string, number>;
  /** Every score is final (no more reviews). */
  final: boolean;
}

export interface PlayedGame {
  snapshot: MatchSnapshot;
  result: GameResult | null;
  /** Best lineup possible in hindsight per competition (by leaderboard slug), from the real scores. */
  best: Record<string, Hindsight | null>;
}

async function getJson<T>(path: string): Promise<T | null> {
  const r = await fetch(`${RAW}/${path}`, { cache: "no-store", signal: AbortSignal.timeout(10000) });
  return r.ok ? ((await r.json()) as T) : null;
}

const loadIndex = unstable_cache(() => getJson<IndexEntry[]>("index.json"), ["pred-index-v1"], { revalidate: 300 });
// The saved lineups never change once the game has kicked off; the card list for the hindsight lineup may be added later.
const loadSnapshot = (id: string) => unstable_cache(() => getJson<MatchSnapshot>(`games/${id}.json`), ["pred-game-v2", id], { revalidate: 3600 })();

type RawResult = {
  statusTyped: string;
  homeGoals: number | null;
  awayGoals: number | null;
  playerGameScores: { anyPlayer: { slug: string } | null; score: number; scoreStatus: string }[];
};

async function fetchResults(ids: string[]): Promise<Record<string, GameResult>> {
  const c = new SorareClient();
  const out: Record<string, GameResult> = {};
  for (let i = 0; i < ids.length; i += 4) {
    const part = ids.slice(i, i + 4);
    const d = await c.query<{ football: Record<string, RawResult | null> }>(
      `{ football { ${part
        .map((id, k) => `g${k}: game(id:"${id}"){ statusTyped homeGoals awayGoals playerGameScores { anyPlayer { slug } score scoreStatus } }`)
        .join(" ")} } }`,
    );
    part.forEach((id, k) => {
      const g = d.football[`g${k}`];
      if (!g) return;
      const scores: Record<string, number> = {};
      for (const s of g.playerGameScores) if (s.anyPlayer) scores[s.anyPlayer.slug] = s.score ?? 0;
      out[id] = {
        status: g.statusTyped,
        homeGoals: g.homeGoals,
        awayGoals: g.awayGoals,
        scores,
        final: g.statusTyped === "played" && g.playerGameScores.every((s) => s.scoreStatus === "FINAL" || s.scoreStatus === "DID_NOT_PLAY"),
      };
    });
  }
  return out;
}

/** Games of the last 10 days (at most 80) that kicked off, with the lineups saved before kick-off and the real scores. */
export async function GET() {
  const now = Date.now();
  const index = (await loadIndex().catch(() => null)) ?? [];
  const started = index
    .filter((e) => Date.parse(e.date) < now && Date.parse(e.date) > now - 10 * 86400_000)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 80);
  if (!started.length) return Response.json([] as PlayedGame[]);
  const ids = started.map((e) => e.gameId);
  const [snaps, results] = await Promise.all([
    Promise.all(ids.map((id) => loadSnapshot(id).catch(() => null))),
    // Scores move during the game and get reviewed for a while after: 5 minutes.
    unstable_cache(() => fetchResults(ids), ["results-v1", ids.join(",")], { revalidate: 300 })().catch(() => ({}) as Record<string, GameResult>),
  ]);
  const out: PlayedGame[] = [];
  snaps.forEach((s, i) => {
    if (!s) return;
    const result = results[ids[i]] ?? null;
    const best: Record<string, Hindsight | null> = {};
    if (result) for (const c of s.comps) best[c.lb] = hindsightBest(c, result.scores);
    // The card list and the per-player model inputs only serve the hindsight lineup and the weekly re-fit: not sent to the page.
    out.push({ snapshot: { ...s, players: undefined, comps: s.comps.map((c) => ({ ...c, pool: undefined, rules: undefined })) }, result, best });
  });
  return Response.json(out);
}
