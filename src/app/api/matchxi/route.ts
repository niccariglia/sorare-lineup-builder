import { unstable_cache } from "next/cache";
import { loadPredSources } from "@/lib/sorare/load";
import { fetchMatchXi } from "@/lib/sorare/matchxi";

export const maxDuration = 60;

/** Both teams of a game for the match pitch: predicted (then official) XI, projections, injured and suspended. Cached 2 minutes. */
export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(id)) return Response.json(null, { status: 400 });
  try {
    const data = await unstable_cache(async () => fetchMatchXi(id, await loadPredSources()), ["matchxi-v2", id], { revalidate: 120 })();
    return Response.json(data);
  } catch (e) {
    console.error("matchxi", e);
    return Response.json(null, { status: 502 });
  }
}
