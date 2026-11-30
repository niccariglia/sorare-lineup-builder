import { SorareClient } from "@/lib/sorare/client";
import { fetchLineups } from "@/lib/sorare/lineups";
import { reconstructMatch } from "@/lib/reconstruct";
import type { MatchSnapshot } from "@/lib/snapshot";
import { loadWeek } from "@/lib/week";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const LEAGUES = ["laliga-es", "premier-league-gb-eng", "bundesliga-de", "ligue-1-fr"];

type Raw = { playerGameScores: { anyPlayer: { slug: string } | null; projectedScore: number | null }[] };

/** Sorare's pre-match projection of every player of each game. */
async function fetchProjected(ids: string[]) {
  const c = new SorareClient();
  const out: Record<string, Record<string, number>> = {};
  for (let i = 0; i < ids.length; i += 4) {
    const part = ids.slice(i, i + 4);
    const d = await c.query<{ football: Record<string, Raw | null> }>(
      `{ football { ${part.map((id, k) => `g${k}: game(id:"${id}"){ playerGameScores { anyPlayer { slug } projectedScore } }`).join(" ")} } }`,
    );
    part.forEach((id, k) => {
      const m: Record<string, number> = {};
      for (const s of d.football[`g${k}`]?.playerGameScores ?? []) if (s.anyPlayer && s.projectedScore != null) m[s.anyPlayer.slug] = s.projectedScore;
      out[id] = m;
    });
  }
  return out;
}

/** Reconstructed predictions for the finished games of a Game Week (used once, by .github/workflows/reconstruct.yml). */
export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug") ?? "";
  if (!/^football-[a-z0-9-]{3,60}$/.test(slug)) return Response.json({ error: "slug" }, { status: 400 });
  try {
    const g = await loadWeek(slug);
    if (!g) return Response.json({ games: [] });
    const done = Date.now() - 3 * 3600_000;
    const ids = [
      ...new Set(
        Object.values(g.players).flatMap((p) =>
          p.games.filter((x) => x.gameId && LEAGUES.includes(x.competitionSlug) && Date.parse(x.date) < done).map((x) => x.gameId!),
        ),
      ),
    ];
    const [projected, lineups] = await Promise.all([fetchProjected(ids), fetchLineups(ids)]);
    const games: MatchSnapshot[] = [];
    for (const id of ids) {
      const s = reconstructMatch(g, id, projected[id] ?? {}, lineups.find((l) => l.gameId === id) ?? null);
      if (s) games.push(s);
    }
    games.sort((a, b) => a.date.localeCompare(b.date));
    return Response.json({ takenAt: new Date().toISOString(), games });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
