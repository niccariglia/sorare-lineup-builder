import { cookies } from "next/headers";
import App from "./App";
import { Login } from "./Login";
import { getHotStreak, userFromParam } from "@/lib/data";
import { UserNotFound, type HotStreakData } from "@/lib/sorare/load";
import { USER_COOKIE } from "@/lib/user";

// Rendered per request from cached data (never at build time: a full Sorare load takes minutes).
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * The gallery of the Sorare user who signed in (cookie, 30 days with "Ricordami"), or of ?u=<username>
 * (a link for a friend, and what the scheduled workflows open). Without either: the sign-in screen.
 */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { u } = await searchParams;
  const typed = (Array.isArray(u) ? u[0] : u) || decodeURIComponent((await cookies()).get(USER_COOKIE)?.value ?? "");
  if (!typed.trim()) return <Login />;
  const user = userFromParam(typed);
  let data: HotStreakData | null = null;
  let error: string | null = null;
  let notFound = !user;
  if (user)
    try {
      data = await getHotStreak(user);
    } catch (e) {
      notFound = e instanceof UserNotFound;
      error = e instanceof Error ? e.message : String(e);
    }
  return <App data={data} error={error} notFound={notFound ? typed : null} />;
}
