import { getHotStreak } from "@/lib/data";
import { fetchLineups } from "@/lib/sorare/lineups";
import { officialOverrides, projectionsFor, snapshotMatch, type MatchSnapshot } from "@/lib/snapshot";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * The lineups the app suggests right now for every game that has not kicked off yet (next 48 hours).
 * A scheduled GitHub Action saves this every 30 minutes; the last save before kick-off is the "previsto"
 * that the "Giocate" tab compares with the real scores.
 */
export async function GET() {
  const data = await getHotStreak();
  const now = Date.now();
  const games: MatchSnapshot[] = [];
  const seen = new Set<string>();
  for (const g of data.weeks) {
    const ids = new Set<string>();
    for (const p of Object.values(g.players))
      for (const gm of p.games) {
        const t = Date.parse(gm.date);
        if (gm.gameId && t > now && t < now + 48 * 3600_000 && !seen.has(gm.gameId)) ids.add(gm.gameId);
      }
    if (!ids.size) continue;
    // Official line-ups are only out about an hour before kick-off: ask only for games within 3 hours.
    const soon = [...ids].filter((id) =>
      Object.values(g.players).some((p) => p.games.some((x) => x.gameId === id && Date.parse(x.date) < now + 3 * 3600_000)),
    );
    const lineups = soon.length ? await fetchLineups(soon).catch(() => []) : [];
    const overrides = officialOverrides(g, lineups);
    const proj = projectionsFor(g, overrides, now);
    for (const id of ids) {
      const s = snapshotMatch(g, proj, id, overrides, new Date(now));
      if (s) {
        games.push(s);
        seen.add(id);
      }
    }
  }
  return Response.json({ takenAt: new Date(now).toISOString(), games });
}
