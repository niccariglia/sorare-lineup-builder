import { unstable_cache } from "next/cache";
import { DATA_TAG } from "./data";
import { loadHotStreak } from "./sorare/load";

/** One Game Week's data (cards, players, competitions), cached 30 minutes like the main data. */
export const loadWeek = (slug: string) =>
  unstable_cache(async () => (await loadHotStreak({ fixtureSlug: slug })).weeks[0] ?? null, ["week-v2", slug], {
    revalidate: 1800,
    tags: [DATA_TAG],
  })();
