import { revalidateTag } from "next/cache";
import { DATA_TAG } from "@/lib/data";
import { GALLERY_TAG } from "@/lib/sorare/load";

/**
 * Drops the cached Sorare data. The page reload that follows rebuilds it (a couple of minutes).
 * The rebuild must happen in a later request: an entry written in the same request as
 * revalidateTag would count as stale and be rebuilt again.
 * With `?gallery=1` Nic's cards are read again too (otherwise they are kept for 6 hours).
 */
export async function POST(req: Request) {
  if (new URL(req.url).searchParams.get("gallery") === "1") revalidateTag(GALLERY_TAG);
  revalidateTag(DATA_TAG);
  return Response.json({ ok: true });
}
