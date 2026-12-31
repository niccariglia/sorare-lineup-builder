import { SorareClient, SorareError } from "./client";
import { OWNER_SLUG } from "../user";

/**
 * Balance of a Sorare football account for the current season, from the public API only (no login):
 * - money spent (market buys, auctions won, Sorare's own sales) and earned (market sales, net of Sorare's fee), exact;
 * - prizes and essence of the Hot Streak Pro tracks (the free Set is left out), ESTIMATED as
 *   "times each step was won" × "what the step gives today" (Sorare's public API has no prize history);
 * - XP: the XP gathered by the cards the user owns now.
 * Every amount is attributed to a competition: a card to its player's league, a prize to its track's league.
 */

/** 2026-27 season: the Pro tracks (football-pro-27-*) and the season's market activity. */
export const SEASON_START = "2026-07-01T00:00:00Z";
export const SEASON_LABEL = "Stagione 2026/27";

export type CompKey = "laliga" | "premier" | "europa" | "set" | "altro";
export const COMP_LABEL: Record<CompKey, string> = {
  laliga: "LaLiga",
  premier: "Premier League",
  europa: "Coppe europee",
  set: "Set gratis",
  altro: "Altri campionati",
};
const COMP_ORDER: CompKey[] = ["laliga", "premier", "europa", "set", "altro"];

export interface StepWin {
  /** Step number as Sorare's board numbers it (0 = first step, e.g. LaLiga step 4 = 440 points). */
  step: number;
  count: number;
  /** Wins of this step during a launch boost, and that boost's multiplier (they count `boost` times). */
  boosted: number;
  boost: number;
  /** Euros, essence and gems that one win of this step gives today. */
  eur: number;
  essence: { rarity: string; qty: number }[];
  gems: number;
}

export interface Track {
  slug: string;
  label: string;
  comp: CompKey;
  steps: StepWin[];
}

/** A collection: the cards of one club and one season (e.g. Bournemouth 26/27). */
export interface CollectionBalance {
  team: string;
  season: string;
  spent: number;
  sold: number;
  /** sold − spent (prizes are per league, not per club). */
  net: number;
  boughtCount: number;
  soldCount: number;
}

export interface CompBalance {
  key: CompKey;
  label: string;
  /** Euros. */
  spent: number;
  sold: number;
  prizes: number;
  /** Essence won per rarity ("limited", "common"…). */
  essence: Record<string, number>;
  gems: number;
  xp: number;
  /** Cards bought / sold. */
  boughtCount: number;
  soldCount: number;
  /** (sold + prizes − spent) / spent, null without spending. */
  roi: number | null;
  net: number;
  tracks: Track[];
  /** Market money per collection, the most costly first. */
  collections: CollectionBalance[];
}

export interface BalanceData {
  userSlug: string;
  fetchedAt: string;
  since: string;
  seasonLabel: string;
  usdToEur: number;
  comps: CompBalance[];
  total: CompBalance;
}

/** One market operation (kept out of the result: thousands for a busy trader, too big for the cache). */
interface Op {
  date: string;
  kind: "buy" | "auction" | "primary" | "sell";
  eur: number;
  comp: CompKey;
  players: string[];
  /** Collection of each card ("team|season"), the price split evenly between them. */
  colls: string[];
}

type Money = { eurCents: number | null; usdCents?: number | null; wei?: string | null; referenceCurrency?: string };
type CardRef = { rarityTyped: string; seasonYear?: number; anyTeam?: { slug: string; name: string } | null; anyPlayer: { slug: string } | null };
interface Page<T> {
  nodes: T[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

const isComplexity = (e: unknown) => e instanceof SorareError && /complexity|depth/i.test(e.message);
/** Sorare sometimes takes over 30 s for a page of a busy account and answers 502-504: a smaller page gets through. */
const isTimeout = (e: unknown) => e instanceof SorareError && /HTTP 50[234]/.test(e.message);

/** A professional trader's season does not fit the 5 minutes a request may last: stop, and say why. */
export class TooManyOps extends Error {}

/** Pages through a `user { <field>(first, after, sport) }` connection, newest first, until `stop(node)` says older than the season. */
async function pageUser<T>(c: SorareClient, slug: string, field: string, nodeFields: string, cost: number, deadline: number, stop: (n: T) => boolean) {
  let size = c.pageSize(cost);
  const out: T[] = [];
  let after: string | null = null;
  let timeouts = 0;
  for (;;) {
    if (Date.now() > deadline) throw new TooManyOps(`${slug}: ${out.length} ${field} and counting`);
    let d: { user: Record<string, Page<T>> };
    try {
      d = await c.query(
        `query($slug:String!,$after:String){ user(slug:$slug){ ${field}(first:${size}, after:$after, sport:[FOOTBALL]){
          pageInfo { hasNextPage endCursor } nodes { ${nodeFields} } } } }`,
        { slug, after },
      );
    } catch (e) {
      if ((isComplexity(e) && size > 1) || (isTimeout(e) && ++timeouts <= 4)) {
        size = Math.max(1, Math.floor(size / 2));
        continue;
      }
      throw e;
    }
    const p = d.user[field];
    let old = false;
    for (const n of p.nodes) {
      if (stop(n)) old = true;
      else out.push(n);
    }
    if (old || !p.pageInfo.hasNextPage) break;
    after = p.pageInfo.endCursor;
  }
  return out;
}

const LEAGUE_COMP: Record<string, CompKey> = { "laliga-es": "laliga", "premier-league-gb-eng": "premier" };

/** Player slug → competition of his current club's league. */
async function playerComps(c: SorareClient, slugs: string[]) {
  const map = new Map<string, CompKey>();
  const uniq = [...new Set(slugs)];
  for (let i = 0; i < uniq.length; i += 50) {
    const part = uniq.slice(i, i + 50);
    const d = await c.query<{ players: { slug: string; activeClub: { domesticLeague: { slug: string } | null } | null }[] }>(
      `query($s:[String!]){ players(slugs:$s){ ... on Player { slug activeClub { domesticLeague { slug } } } } }`,
      { s: part },
    );
    for (const p of d.players) if (p?.slug) map.set(p.slug, LEAGUE_COMP[p.activeClub?.domesticLeague?.slug ?? ""] ?? "altro");
  }
  return map;
}

function trackInfo(configSlug: string): { label: string; comp: CompKey } | null {
  const pro = /^football-pro-\d+-(.+)$/.exec(configSlug)?.[1];
  if (pro === "spain") return { label: "Hot Streak LaLiga", comp: "laliga" };
  if (pro === "england") return { label: "Hot Streak Premier League", comp: "premier" };
  if (pro) return { label: `Hot Streak ${pro.replace(/_/g, " ")}`, comp: "altro" };
  if (/european-champions/.test(configSlug)) return { label: "Champions", comp: "europa" };
  if (/europa/.test(configSlug)) return { label: "Europa", comp: "europa" };
  return null;
}

type RewardCfg = {
  __typename: string;
  amount?: Money | number;
  quantity?: number;
  rarity?: string;
  currency?: string;
};
/**
 * Launch boosts Sorare gave on top of the normal step prizes (not in the public API).
 * LaLiga 2026/27: "Boosted Streaks from MD1 to MD4", prizes ×3 ($8000 last step shown as $24000). Nic (2026-12-04)
 * climbed one full run (step 0 → 5, the ~3900 € step) during it: that run's cash prizes count ×3.
 * Sorare gives only how many times a step was won, not when, so this is known for Nic alone: everyone else's prizes
 * count at their normal value (and the page says so).
 */
const BOOSTS: Record<string, { runs: number; multiplier: number }> = {
  "football-pro-27-spain": { runs: 1, multiplier: 3 },
};
/** How many wins of a step a boosted value applies to. */
export const winsValue = (s: Pick<StepWin, "count" | "boosted" | "boost">) => s.count + s.boosted * (s.boost - 1);

const REWARDS = `rewardConfigs { __typename
  ... on MonetaryRewardConfig { amount { eurCents usdCents } }
  ... on CardShardRewardConfig { quantity rarity }
  ... on InGameCurrencyRewardConfig { amount currency } }`;

function stepReward(cfgs: RewardCfg[], usdToEur: number) {
  let eur = 0;
  let gems = 0;
  const essence: { rarity: string; qty: number }[] = [];
  for (const r of cfgs) {
    if (r.__typename === "MonetaryRewardConfig" && r.amount && typeof r.amount === "object") {
      const a = r.amount as Money;
      eur += a.eurCents != null ? a.eurCents / 100 : ((a.usdCents ?? 0) / 100) * usdToEur;
    } else if (r.__typename === "CardShardRewardConfig" && r.quantity) {
      essence.push({ rarity: r.rarity ?? "?", qty: r.quantity });
    } else if (r.__typename === "InGameCurrencyRewardConfig" && typeof r.amount === "number" && /GEM/.test(r.currency ?? "")) {
      gems += r.amount;
    }
  }
  return { eur, gems, essence };
}

async function loadTracks(c: SorareClient, slug: string, usdToEur: number, boosts: typeof BOOSTS): Promise<Track[]> {
  const boards = await c.query<{ user: { boards: { configSlug?: string }[] } }>(
    `query($slug:String!){ user(slug:$slug){ boards(mode:CAREER, sport:FOOTBALL){ ... on CareerBoard { configSlug } } } }`,
    { slug },
  );
  const tracks: Track[] = [];
  for (const b of boards.user.boards) {
    const info = b.configSlug ? trackInfo(b.configSlug) : null;
    if (!info) continue;
    const d = await c.query<{
      user: { won: { count: number; level: number }[]; board: { steps: { level: number; rewardConfigs: RewardCfg[] }[] } };
    }>(
      `query($slug:String!,$cfg:String!){ user(slug:$slug){
        won: hotStreakStepsWon(gameMode:PRO, sport:FOOTBALL, configSlug:$cfg){ count level }
        board(configSlug:$cfg){ ... on CareerBoard { steps { ... on CareerProStep { level ${REWARDS} } } } } } }`,
      { slug, cfg: b.configSlug },
    );
    tracks.push(makeTrack(b.configSlug!, info.label, info.comp, d.user.won, d.user.board?.steps ?? [], usdToEur, boosts[b.configSlug!]));
  }
  // The free Set track is left out (Nic 2026-12-04): its gem purchases are not visible in the public API.
  return tracks.filter((t) => t.steps.some((x) => x.count > 0));
}

export function makeTrack(
  slug: string,
  label: string,
  comp: CompKey,
  won: { count: number; level: number }[],
  steps: { level: number; rewardConfigs: RewardCfg[] }[],
  usdToEur: number,
  boost?: { runs: number; multiplier: number },
): Track {
  // hotStreakStepsWon levels start at 1, the board's steps at 0.
  const sorted = [...steps].sort((a, b) => a.level - b.level);
  return {
    slug,
    label,
    comp,
    steps: won
      .filter((w) => sorted[w.level - 1])
      .map((w) => ({
        step: w.level - 1,
        count: w.count,
        boosted: boost ? Math.min(w.count, boost.runs) : 0,
        boost: boost?.multiplier ?? 1,
        ...stepReward(sorted[w.level - 1].rewardConfigs, usdToEur),
      })),
  };
}

export async function loadBalance(userSlug: string, c = new SorareClient(), maxMs = 230_000): Promise<BalanceData> {
  const deadline = Date.now() + maxMs;
  const since = Date.parse(SEASON_START);
  const old = (iso: string | null | undefined) => !!iso && Date.parse(iso) < since;
  const cards = `anyCards { rarityTyped seasonYear anyTeam { slug name } anyPlayer { slug } }`;

  const rates = await c.query<{ config: { exchangeRate: { rates: { eth: { eur: number; usd: number } } } } }>(
    `{ config { exchangeRate { rates } } }`,
  );
  const usdToEur = rates.config.exchangeRate.rates.eth.eur / rates.config.exchangeRate.rates.eth.usd || 0.92;

  type Offer = {
    transactionDate: string | null;
    endDate: string;
    receiverSide: { amounts: Money };
    senderSide: { anyCards: CardRef[] };
    marketFeeAmounts: Money | null;
  };
  const offerFields = `transactionDate endDate receiverSide { amounts { eurCents } } senderSide { ${cards} } marketFeeAmounts { eurCents }`;
  const offerDate = (o: Offer) => o.transactionDate ?? o.endDate;
  type Auction = { endDate: string; bestBid: { amounts: Money } | null; anyCards: CardRef[] };
  type Primary = { transactionDate: string | null; settledAt: string | null; endDate: string; price: Money | null; anyCards: CardRef[] };
  // Together: the client still spaces the calls, but a busy trader's pages do not wait for each other.
  const [bought, sold, auctions, primary] = await Promise.all([
    pageUser<Offer>(c, userSlug, "boughtSingleSaleTokenOffers", offerFields, 20, deadline, (o) => old(offerDate(o))),
    pageUser<Offer>(c, userSlug, "soldSingleSaleTokenOffers", offerFields, 20, deadline, (o) => old(offerDate(o))),
    pageUser<Auction>(c, userSlug, "wonTokenAuctions", `endDate bestBid { amounts { eurCents } } ${cards}`, 16, deadline, (a) => old(a.endDate)),
    pageUser<Primary>(c, userSlug, "boughtPrimaryOffers", `transactionDate settledAt endDate price { eurCents } ${cards}`, 14, deadline, (p) =>
      old(p.transactionDate ?? p.settledAt),
    ),
  ]);

  // Essence and XP are not shown (Nic 2026-12-04: only money): the owned cards are not loaded.
  const owned: { xp: number; anyPlayer: { slug: string } | null }[] = [];

  const tracks = await loadTracks(c, userSlug, usdToEur, userSlug === OWNER_SLUG ? BOOSTS : {});

  const allCards = [...bought.flatMap((o) => o.senderSide.anyCards), ...sold.flatMap((o) => o.senderSide.anyCards), ...auctions.flatMap((a) => a.anyCards), ...primary.flatMap((p) => p.anyCards)];
  const pslugs = [...allCards, ...owned].map((x) => x.anyPlayer?.slug).filter((s): s is string => !!s);
  const comps = await playerComps(c, pslugs);
  // A card belongs to its collection's league (the club on the card), even if the player moved since: each club's
  // league is the one most of its players are in now.
  const votes = new Map<string, Map<CompKey, number>>();
  for (const x of allCards) {
    const team = x.anyTeam?.slug;
    const k = comps.get(x.anyPlayer?.slug ?? "");
    if (!team || !k) continue;
    const v = votes.get(team) ?? new Map<CompKey, number>();
    v.set(k, (v.get(k) ?? 0) + 1);
    votes.set(team, v);
  }
  const teamComp = new Map([...votes].map(([t, v]) => [t, [...v].sort((a, b) => b[1] - a[1])[0][0]] as const));
  const cardComp = (x: CardRef): CompKey => teamComp.get(x.anyTeam?.slug ?? "") ?? comps.get(x.anyPlayer?.slug ?? "") ?? "altro";
  const compOf = (cs: CardRef[]) => (cs[0] ? cardComp(cs[0]) : "altro");

  const seasonLabel = (y?: number) => (y ? `${String(y % 100).padStart(2, "0")}/${String((y + 1) % 100).padStart(2, "0")}` : "?");
  const collOf = (c: CardRef) => `${c.anyTeam?.name ?? "?"}|${seasonLabel(c.seasonYear)}`;
  const ops: Op[] = [];
  const eur = (m: Money | null | undefined) => (m?.eurCents ?? 0) / 100;
  for (const o of bought) ops.push({ date: offerDate(o), kind: "buy", eur: eur(o.receiverSide.amounts), comp: compOf(o.senderSide.anyCards), players: o.senderSide.anyCards.map((x) => x.anyPlayer?.slug ?? ""), colls: o.senderSide.anyCards.map(collOf) });
  for (const a of auctions) ops.push({ date: a.endDate, kind: "auction", eur: eur(a.bestBid?.amounts), comp: compOf(a.anyCards), players: a.anyCards.map((x) => x.anyPlayer?.slug ?? ""), colls: a.anyCards.map(collOf) });
  for (const p of primary) ops.push({ date: p.transactionDate ?? p.settledAt ?? p.endDate, kind: "primary", eur: eur(p.price), comp: compOf(p.anyCards), players: p.anyCards.map((x) => x.anyPlayer?.slug ?? ""), colls: p.anyCards.map(collOf) });
  // A sale earns the price minus Sorare's market fee.
  for (const o of sold)
    ops.push({ date: offerDate(o), kind: "sell", eur: eur(o.receiverSide.amounts) - eur(o.marketFeeAmounts), comp: compOf(o.senderSide.anyCards), players: o.senderSide.anyCards.map((x) => x.anyPlayer?.slug ?? ""), colls: o.senderSide.anyCards.map(collOf) });

  const blank = (key: CompKey): CompBalance => ({
    key,
    label: COMP_LABEL[key],
    spent: 0,
    sold: 0,
    prizes: 0,
    essence: {},
    gems: 0,
    xp: 0,
    boughtCount: 0,
    soldCount: 0,
    roi: null,
    net: 0,
    tracks: [],
    collections: [],
  });
  const by = new Map<CompKey, CompBalance>(COMP_ORDER.map((k) => [k, blank(k)]));
  const colls = new Map<CompKey, Map<string, CollectionBalance>>();
  for (const op of ops) {
    const b = by.get(op.comp)!;
    const cm = colls.get(op.comp) ?? new Map<string, CollectionBalance>();
    colls.set(op.comp, cm);
    for (const k of op.colls.length ? op.colls : ["?|?"]) {
      const [team, season] = k.split("|");
      const c = cm.get(k) ?? { team, season, spent: 0, sold: 0, net: 0, boughtCount: 0, soldCount: 0 };
      cm.set(k, c);
      const share = op.eur / Math.max(1, op.colls.length);
      if (op.kind === "sell") {
        c.sold += share;
        c.soldCount++;
      } else {
        c.spent += share;
        c.boughtCount++;
      }
      c.net = c.sold - c.spent;
    }
    if (op.kind === "sell") {
      b.sold += op.eur;
      b.soldCount++;
    } else {
      b.spent += op.eur;
      b.boughtCount++;
    }
  }
  for (const t of tracks) {
    const b = by.get(t.comp)!;
    b.tracks.push(t);
    for (const s of t.steps) {
      const n = winsValue(s);
      b.prizes += s.eur * n;
      // The boost multiplied the cash prizes only.
      b.gems += s.gems * s.count;
      for (const e of s.essence) b.essence[e.rarity] = (b.essence[e.rarity] ?? 0) + e.qty * s.count;
    }
  }
  for (const card of owned) by.get(comps.get(card.anyPlayer?.slug ?? "") ?? "altro")!.xp += card.xp;

  const total = blank("altro");
  total.label = "Totale";
  for (const b of by.values()) {
    b.collections = [...(colls.get(b.key)?.values() ?? [])].sort((x, y) => x.net - y.net);
    b.net = b.sold + b.prizes - b.spent;
    b.roi = b.spent > 0 ? b.net / b.spent : null;
    total.spent += b.spent;
    total.sold += b.sold;
    total.prizes += b.prizes;
    total.gems += b.gems;
    total.xp += b.xp;
    total.boughtCount += b.boughtCount;
    total.soldCount += b.soldCount;
    for (const [r, q] of Object.entries(b.essence)) total.essence[r] = (total.essence[r] ?? 0) + q;
  }
  total.net = total.sold + total.prizes - total.spent;
  total.roi = total.spent > 0 ? total.net / total.spent : null;

  return {
    userSlug,
    fetchedAt: new Date().toISOString(),
    since: SEASON_START,
    seasonLabel: SEASON_LABEL,
    usdToEur,
    comps: [...by.values()].filter((b) => b.spent || b.sold || b.prizes || b.xp || b.tracks.length),
    total,
  };
}
