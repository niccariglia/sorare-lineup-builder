import { unstable_cache } from "next/cache";
import { demoHotStreak } from "./demo";
import { pack, unpack } from "./pack";
import { loadHotStreak, type HotStreakData } from "./sorare/load";

export const DATA_TAG = "hot-streak";

/**
 * Sorare data, cached in the Next.js data cache for 30 minutes. After that the cached copy is
 * still served instantly while a fresh one is built in the background, so visits never wait
 * (except the very first one after a deploy).
 */
export const getHotStreak: () => Promise<HotStreakData> =
  process.env.DEMO_DATA === "1"
    ? async () => demoHotStreak()
    : async () =>
        unpack<HotStreakData>(
          await unstable_cache(async () => pack(await loadHotStreak()), ["hot-streak-v10"], { revalidate: 1800, tags: [DATA_TAG] })(),
        );
