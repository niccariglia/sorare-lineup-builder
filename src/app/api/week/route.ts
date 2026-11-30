import { unstable_cache } from "next/cache";
import { DATA_TAG } from "@/lib/data";
import { loadHotStreak } from "@/lib/sorare/load";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** A later Game Week, loaded when opened from the menu. Cached 30 minutes like the main data. */
export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug") ?? "";
  if (!/^football-[a-z0-9-]{3,60}$/.test(slug)) return Response.json({ error: "slug" }, { status: 400 });
  try {
    const data = await unstable_cache(() => loadHotStreak({ fixtureSlug: slug }), ["week-v1", slug], {
      revalidate: 1800,
      tags: [DATA_TAG],
    })();
    return Response.json(data.weeks[0] ?? null);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
