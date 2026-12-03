import { getHotStreak } from "@/lib/data";
import { setMixReport } from "@/lib/setmix";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Set "campionati misti": points gained per game day vs one league only (plain text table). */
export async function GET() {
  return new Response(setMixReport(await getHotStreak()), { headers: { "content-type": "text/plain; charset=utf-8" } });
}
