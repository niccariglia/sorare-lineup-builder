import { revalidateTag } from "next/cache";
import { DATA_TAG, getHotStreak } from "@/lib/data";

export const maxDuration = 300;

/** Drops the cached Sorare data and rebuilds it right away, so the next visit gets fresh numbers. */
export async function POST() {
  revalidateTag(DATA_TAG);
  const d = await getHotStreak();
  return Response.json({ ok: true, fetchedAt: d.fetchedAt });
}
