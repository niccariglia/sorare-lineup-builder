import { unstable_cache } from "next/cache";
import { SorareClient } from "@/lib/sorare/client";

export interface OfficialLineup {
  gameId: string;
  /** Team slug → starting XI player slugs (only teams whose line-up is out). */
  starters: Record<string, string[]>;
}

const F = `homeTeam { slug } awayTeam { slug }
  homeFormation { startingLineupAvailable startingLineup { slug } }
  awayFormation { startingLineupAvailable startingLineup { slug } }`;

type RawFormation = { startingLineupAvailable: boolean; startingLineup: { slug: string }[][] };
type RawGame = { homeTeam: { slug: string } | null; awayTeam: { slug: string } | null; homeFormation: RawFormation; awayFormation: RawFormation };

async function fetchLineups(ids: string[]): Promise<OfficialLineup[]> {
  const c = new SorareClient();
  const out: OfficialLineup[] = [];
  // Small query (~15 points per game): 10 games per call even without an API key.
  for (let i = 0; i < ids.length; i += 10) {
    const part = ids.slice(i, i + 10);
    const d = await c.query<{ football: Record<string, RawGame | null> }>(
      `{ football { ${part.map((id, k) => `g${k}: game(id:"${id}"){ ${F} }`).join(" ")} } }`,
    );
    part.forEach((id, k) => {
      const g = d.football[`g${k}`];
      if (!g) return;
      const starters: Record<string, string[]> = {};
      for (const [team, f] of [
        [g.homeTeam, g.homeFormation],
        [g.awayTeam, g.awayFormation],
      ] as const)
        if (team && f?.startingLineupAvailable) starters[team.slug] = f.startingLineup.flat().map((p) => p.slug);
      out.push({ gameId: id, starters });
    });
  }
  return out;
}

/** Official starting XIs for the given games (Sorare publishes them about an hour before kick-off). Cached 2 minutes. */
export async function GET(req: Request) {
  const ids = (new URL(req.url).searchParams.get("ids") ?? "")
    .split(",")
    .filter((x) => /^[0-9a-f-]{36}$/.test(x))
    .slice(0, 30)
    .sort();
  if (!ids.length) return Response.json([]);
  const data = await unstable_cache(() => fetchLineups(ids), ["lineups-v1", ids.join(",")], { revalidate: 120 })();
  return Response.json(data);
}
