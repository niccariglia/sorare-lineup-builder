import { unstable_cache } from "next/cache";
import { DATA_TAG, userKey } from "./data";
import { pack, unpack } from "./pack";
import { loadHotStreak, OWNER_SLUG } from "./sorare/load";

/** One Game Week's data (cards, players, competitions) of one user, cached 30 minutes like the main data. */
export const loadWeek = async (slug: string, userSlug = OWNER_SLUG) =>
  unpack<WeekData | null>(
    await unstable_cache(
      async () => pack((await loadHotStreak({ fixtureSlug: slug, userSlug })).weeks[0] ?? null),
      ["week-v4", slug, ...userKey(userSlug)],
      { revalidate: 1800, tags: [DATA_TAG] },
    )(),
  );

type WeekData = Awaited<ReturnType<typeof loadHotStreak>>["weeks"][number];
