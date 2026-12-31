import { unstable_cache } from "next/cache";
import { userFromParam, userKey } from "@/lib/data";
import { loadBalance, TooManyOps } from "@/lib/sorare/balance";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** A user's season balance (market spending/earnings, estimated prizes): Nic's, or ?u=<username>'s. Cached 6 hours per user. */
export async function GET(req: Request) {
  const user = userFromParam(new URL(req.url).searchParams.get("u"));
  if (!user) return Response.json({ error: "u" }, { status: 400 });
  try {
    const cached = unstable_cache(async () => loadBalance(user), ["balance-v4", ...userKey(user)], { revalidate: 6 * 3600, tags: ["balance"] });
    return Response.json(await cached());
  } catch (e) {
    if (e instanceof TooManyOps) return Response.json({ error: "too-many" }, { status: 422 });
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
