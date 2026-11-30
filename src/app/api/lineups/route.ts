import { unstable_cache } from "next/cache";
import { fetchLineups } from "@/lib/sorare/lineups";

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
