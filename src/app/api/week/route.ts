import { loadWeek } from "@/lib/week";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** A later Game Week, loaded when opened from the menu. */
export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get("slug") ?? "";
  if (!/^football-[a-z0-9-]{3,60}$/.test(slug)) return Response.json({ error: "slug" }, { status: 400 });
  try {
    return Response.json(await loadWeek(slug));
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
