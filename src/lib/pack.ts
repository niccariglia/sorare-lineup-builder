import { gunzipSync, gzipSync } from "node:zlib";

/**
 * Vercel's data cache refuses entries over 2 MB (the page then rebuilds the Sorare data on every visit).
 * Cached values are therefore stored gzipped (JSON compresses about 10×): pack before caching, unpack after.
 */
export function pack<T>(value: T): string {
  return gzipSync(JSON.stringify(value)).toString("base64");
}

export function unpack<T>(packed: string): T {
  return JSON.parse(gunzipSync(Buffer.from(packed, "base64")).toString("utf8")) as T;
}
