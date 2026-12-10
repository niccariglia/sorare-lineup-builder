const ENDPOINT = "https://api.sorare.com/graphql";

export class SorareError extends Error {
  constructor(message: string, public code?: string) {
    super(message);
  }
}

/**
 * Minimal GraphQL client for Sorare.
 * - Sends the APIKEY header when SORARE_API_KEY is set (complexity 30000, 200 calls/min).
 * - Spaces calls to stay under the rate limit and honours 429 Retry-After.
 */
export class SorareClient {
  readonly apiKey: string | undefined;
  calls = 0;
  /** What each call asked for (first words of the query), to see where a slow load spends its calls. */
  readonly kinds: Record<string, number> = {};
  private nextSlot = 0;
  private readonly minIntervalMs: number;

  /** `slowdown` > 1 spaces calls further apart (friends' loads leave room for Nic's on the shared key). */
  constructor(apiKey = process.env.SORARE_API_KEY, slowdown = 1) {
    this.apiKey = apiKey || undefined;
    // Anonymous: 20 calls/min. With API key: 200 calls/min. Keep ~10% margin.
    this.minIntervalMs = (this.apiKey ? 600 : 3300) * slowdown;
  }

  get hasKey() {
    return !!this.apiKey;
  }

  /**
   * Max nodes per page that fit the complexity budget, given a per-node cost.
   * Never more than 100: Sorare refuses longer slug lists ("slugs is too long (maximum is 100)").
   */
  pageSize(costPerNode: number, max = 50) {
    const budget = this.apiKey ? 29000 : 480;
    return Math.max(1, Math.min(max, 100, Math.floor(budget / costPerNode)));
  }

  private async throttle() {
    const now = Date.now();
    const wait = Math.max(0, this.nextSlot - now);
    this.nextSlot = Math.max(now, this.nextSlot) + this.minIntervalMs;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }

  async query<T>(query: string, variables: Record<string, unknown> = {}, attempt = 0): Promise<T> {
    await this.throttle();
    this.calls++;
    const kind = [...query.replace(/^\s*query\([^)]*\)/, "").matchAll(/([A-Za-z]\w*)\s*[({]/g)].slice(0, 2).map((m) => m[1]).join(" ");
    this.kinds[kind] = (this.kinds[kind] ?? 0) + 1;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.apiKey) headers["APIKEY"] = this.apiKey;
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers,
      body: JSON.stringify({ query, variables }),
      cache: "no-store",
    });
    if (process.env.SORARE_DEBUG) console.log("[sorare]", this.calls, res.status, Date.now() % 1e6, query.slice(0, 70).replace(/\s+/g, " "));
    if (res.status === 429 && attempt < 4) {
      const retry = Number(res.headers.get("retry-after") ?? "10");
      await new Promise((r) => setTimeout(r, (isFinite(retry) ? retry : 10) * 1000 + 250));
      return this.query<T>(query, variables, attempt + 1);
    }
    let body: { data?: T; errors?: { message: string; extensions?: { code?: string } }[] };
    try {
      body = await res.json();
    } catch {
      throw new SorareError(`Sorare API HTTP ${res.status}`);
    }
    if (body.errors?.length && !body.data) {
      const e = body.errors[0];
      throw new SorareError(e.message, e.extensions?.code);
    }
    if (!body.data) throw new SorareError(`Sorare API HTTP ${res.status}: empty response`);
    return body.data;
  }
}
