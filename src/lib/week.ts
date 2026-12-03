import { unstable_cache } from "next/cache";
import { DATA_TAG } from "./data";
import { pack, unpack } from "./pack";
import { loadHotStreak } from "./sorare/load";

/** One Game Week's data (cards, players, competitions), cached 30 minutes like the main data. */
export const loadWeek = async (slug: string) =>
  unpack<WeekData | null>(
    await unstable_cache(async () => pack((await loadHotStreak({ fixtureSlug: slug })).weeks[0] ?? null), ["week-v4", slug], {
      revalidate: 1800,
      tags: [DATA_TAG],
    })(),
  );

type WeekData = Awaited<ReturnType<typeof loadHotStreak>>["weeks"][number];
