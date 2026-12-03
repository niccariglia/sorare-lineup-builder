import App from "./App";
import { getHotStreak, userFromParam } from "@/lib/data";
import { UserNotFound, type HotStreakData } from "@/lib/sorare/load";

// Rendered per request from cached data (never at build time: a full Sorare load takes minutes).
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Nic's gallery by default; a friend's with ?u=<Sorare username>. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { u } = await searchParams;
  const user = userFromParam(u);
  let data: HotStreakData | null = null;
  let error: string | null = null;
  let notFound = false;
  if (!user) notFound = true;
  else
    try {
      data = await getHotStreak(user);
    } catch (e) {
      notFound = e instanceof UserNotFound;
      error = e instanceof Error ? e.message : String(e);
    }
  return <App data={data} error={error} notFound={notFound ? (Array.isArray(u) ? u[0] : u) ?? "" : null} />;
}
