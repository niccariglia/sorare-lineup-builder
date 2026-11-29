import { revalidateTag } from "next/cache";
import { DATA_TAG } from "@/lib/data";

/**
 * Drops the cached Sorare data. The page reload that follows rebuilds it (a couple of minutes).
 * The rebuild must happen in a later request: an entry written in the same request as
 * revalidateTag would count as stale and be rebuilt again.
 */
export async function POST() {
  revalidateTag(DATA_TAG);
  return Response.json({ ok: true });
}
