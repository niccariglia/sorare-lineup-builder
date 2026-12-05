import { unstable_cache } from "next/cache";
import { loadBalance } from "@/lib/sorare/balance";
import { OWNER_SLUG } from "@/lib/sorare/load";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Nic's season balance (market spending/earnings, estimated prizes, essence, XP). Cached 6 hours. */
const cached = unstable_cache(async () => loadBalance(OWNER_SLUG), ["balance-v4"], { revalidate: 6 * 3600, tags: ["balance"] });

export async function GET() {
  try {
    return Response.json(await cached());
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
