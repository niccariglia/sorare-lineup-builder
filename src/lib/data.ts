import { unstable_cache } from "next/cache";
import { demoHotStreak } from "./demo";
import { pack, unpack } from "./pack";
import { loadHotStreak, OWNER_SLUG, toUserSlug, UserNotFound, type HotStreakData } from "./sorare/load";

export const DATA_TAG = "hot-streak";

/**
 * The gallery to show: Nic's by default, a friend's when the link carries ?u=<Sorare username>.
 * Returns null for a value that cannot be a Sorare username.
 */
export function userFromParam(u: string | string[] | undefined | null): string | null {
  const raw = Array.isArray(u) ? u[0] : u;
  if (!raw?.trim()) return OWNER_SLUG;
  const slug = toUserSlug(raw.slice(0, 120));
  return /^[a-z0-9][a-z0-9-]{1,59}$/.test(slug) ? slug : null;
}

/** Cache key part per user: Nic's keeps the old key, so his cached data survives this change. */
export const userKey = (slug: string) => (slug === OWNER_SLUG ? [] : ["u", slug]);

/**
 * Sorare data, cached in the Next.js data cache for 30 minutes (one entry per user). After that the cached copy is
 * still served instantly while a fresh one is built in the background, so visits never wait
 * (except the very first one after a deploy, or a friend's first visit).
 */
export const getHotStreak: (userSlug?: string) => Promise<HotStreakData> =
  process.env.DEMO_DATA === "1"
    ? async (userSlug = OWNER_SLUG) => {
        // Demo data dressed as a friend's gallery (?u=…), to preview that view without Sorare.
        const d = demoHotStreak();
        if (userSlug === OWNER_SLUG) return d;
        if (userSlug === "nessuno") throw new UserNotFound(userSlug);
        const f = { userSlug, nickname: userSlug, isOwner: false };
        return { ...d, ...f, weeks: d.weeks.map((w) => ({ ...w, ...f })) };
      }
    : async (userSlug = OWNER_SLUG) =>
        unpack<HotStreakData>(
          await unstable_cache(async () => pack(await loadHotStreak({ userSlug })), ["hot-streak-v15", ...userKey(userSlug)], {
            revalidate: 1800,
            tags: [DATA_TAG],
          })(),
        );
