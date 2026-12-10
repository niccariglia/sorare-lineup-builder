import { unstable_cache } from "next/cache";
import { DATA_TAG, getShared } from "@/lib/data";
import { pack, unpack } from "@/lib/pack";
import { loadPlanExtras, type PlanExtras } from "@/lib/sorare/load";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * "Piano della giornata" (Nic only): the In Season, Stanze and Classic competitions of a Game Week, plus Nic's Limited
 * cards of the leagues the main data leaves out. Cached 30 minutes like the main data.
 */
export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug") ?? "";
  if (!/^football-[a-z0-9-]{3,60}$/.test(slug)) return Response.json({ error: "slug" }, { status: 400 });
  try {
    const shared = await getShared().catch(() => undefined);
    const data = unpack<PlanExtras>(
      await unstable_cache(async () => pack(await loadPlanExtras(slug, undefined, shared)), ["plan-v1", slug], {
        revalidate: 1800,
        tags: [DATA_TAG],
      })(),
    );
    return Response.json(data);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
