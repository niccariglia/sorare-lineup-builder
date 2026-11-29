import { loadGallery, toUserSlug } from "@/lib/sorare/load";
import { SorareError } from "@/lib/sorare/client";
import type { GalleryData } from "@/lib/types";
import { demoGallery } from "@/lib/demo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Warm-instance cache: same user + rarities within 10 minutes reuse the data (zero API calls).
const TTL = 10 * 60 * 1000;
const cache = new Map<string, { at: number; data: GalleryData }>();
const inflight = new Map<string, Promise<GalleryData>>();

/**
 * Streams NDJSON lines: {type:"progress",message} … then {type:"data",data} or {type:"error",message}.
 * Anonymous Sorare access is limited to 20 calls/min, so progress keeps the UI informative.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const user = url.searchParams.get("user") ?? "";
  const rarities = (url.searchParams.get("rarities") ?? "").split(",").filter(Boolean);
  const fresh = url.searchParams.get("fresh") === "1";
  if (!toUserSlug(user)) return Response.json({ error: "Username mancante" }, { status: 400 });
  const key = `${toUserSlug(user)}|${[...rarities].sort().join(",")}`;

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(ctrl) {
      const send = (o: unknown) => ctrl.enqueue(enc.encode(JSON.stringify(o) + "\n"));
      try {
        if (toUserSlug(user) === "demo") {
          send({ type: "data", data: demoGallery() });
          return;
        }
        const hit = cache.get(key);
        if (!fresh && hit && Date.now() - hit.at < TTL) {
          send({ type: "data", data: hit.data, cached: true });
          return;
        }
        let p = inflight.get(key);
        if (!p) {
          p = loadGallery(user, { rarities, onProgress: (message) => send({ type: "progress", message }) });
          inflight.set(key, p);
        } else send({ type: "progress", message: "Caricamento già in corso…" });
        const data = await p;
        cache.set(key, { at: Date.now(), data });
        send({ type: "data", data });
      } catch (e) {
        const msg =
          e instanceof SorareError && e.code === "NOT_FOUND"
            ? "Utente Sorare non trovato. Usa lo username del profilo (es. nic.cariglia)."
            : e instanceof Error
              ? e.message
              : String(e);
        send({ type: "error", message: msg });
      } finally {
        inflight.delete(key);
        ctrl.close();
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
}
