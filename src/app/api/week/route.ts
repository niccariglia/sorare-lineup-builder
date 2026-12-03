import { userFromParam } from "@/lib/data";
import { loadWeek } from "@/lib/week";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** A later Game Week, loaded when opened from the menu (?u= for a friend's gallery). */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const slug = params.get("slug") ?? "";
  const user = userFromParam(params.get("u"));
  if (!/^football-[a-z0-9-]{3,60}$/.test(slug) || !user) return Response.json({ error: "slug" }, { status: 400 });
  try {
    return Response.json(await loadWeek(slug, user));
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
