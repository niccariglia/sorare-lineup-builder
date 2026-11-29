import App from "./App";
import { getHotStreak } from "@/lib/data";
import type { HotStreakData } from "@/lib/sorare/load";

// Rendered per request from cached data (never at build time: a full Sorare load takes minutes).
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export default async function Page() {
  let data: HotStreakData | null = null;
  let error: string | null = null;
  try {
    data = await getHotStreak();
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  return <App data={data} error={error} />;
}
