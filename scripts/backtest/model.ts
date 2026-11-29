/**
 * Backtest, pure part: rebuilds each prediction with only what was known before kick-off
 * and scores it against what really happened. No network here.
 */
import { clubForm, isNationalTeam } from "../../src/lib/sorare/history";
import { buildMatchupModel, roleKey, type Appearance, type MatchupModel } from "../../src/lib/sorare/matchups";
import { projectPlayer } from "../../src/lib/scoring";
import type { PlayerInfo, Position } from "../../src/lib/types";

export interface PlayerRow {
  player: string;
  team: string;
  position: Position | "Unknown";
  formationPlace: number | null;
  minutes: number;
  score: number;
  starter: boolean;
}
export interface GameRec {
  id: string;
  date: string;
  league: string;
  home: string;
  away: string;
  homeName: string;
  awayName: string;
  homeGoals: number | null;
  awayGoals: number | null;
  officialXI: boolean;
  rows: PlayerRow[];
}
export interface HistRec {
  gameId: string;
  date: string;
  competition: string;
  score: number;
}
export interface Dataset {
  fetchedAt: string;
  league: string;
  games: GameRec[];
  histories: Record<string, HistRec[]>;
  names: Record<string, string>;
  gallery: string[];
}

/* ------------------------------------------------------------ parameters */

export interface Params {
  name: string;
  recentWeights: number[];
  l15Base: number;
  l15PerMiss: number;
  l15Max: number;
  /** 1 = matchup factor as in the app, 0 = ignored, 2 = doubled effect. */
  matchupStrength: number;
  homeEdge: number;
  excludeNational: boolean;
}

export const CURRENT: Params = {
  name: "Regole attuali",
  recentWeights: [0.3, 0.25, 0.2, 0.15, 0.1],
  l15Base: 0.3,
  l15PerMiss: 0.1,
  l15Max: 0.6,
  matchupStrength: 1,
  homeEdge: 0.02,
  excludeNational: true,
};

export const VARIANTS: Params[] = [
  CURRENT,
  { ...CURRENT, name: "Senza avversario (solo forma)", matchupStrength: 0, homeEdge: 0 },
  { ...CURRENT, name: "Avversario pesato il doppio", matchupStrength: 2 },
  { ...CURRENT, name: "Avversario pesato metà", matchupStrength: 0.5 },
  { ...CURRENT, name: "Ultime 5 tutte uguali", recentWeights: [0.2, 0.2, 0.2, 0.2, 0.2] },
  { ...CURRENT, name: "Ultime 3 ancora più pesanti", recentWeights: [0.4, 0.3, 0.2, 0.07, 0.03] },
  { ...CURRENT, name: "Più L15 (50% base)", l15Base: 0.5, l15Max: 0.8 },
  { ...CURRENT, name: "Meno L15 (10% base)", l15Base: 0.1, l15Max: 0.4 },
  { ...CURRENT, name: "Nazionale inclusa", excludeNational: false },
];

/* ------------------------------------------------------------ predictions */

export interface Pred {
  gameId: string;
  date: string;
  player: string;
  team: string;
  opponent: string;
  home: boolean;
  position: Position;
  side: string;
  predicted: number;
  formOnly: number;
  l15: number;
  l5: number;
  matchFactor: number;
  actual: number;
  minutes: number;
  priorGames: number;
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

/** Matchup model as the app would have built it on `date`: last 5 league games of each club before kick-off. */
export function matchupAt(games: GameRec[], date: string, clubs: string[]): MatchupModel {
  const before = games.filter((g) => g.date < date).sort((a, b) => b.date.localeCompare(a.date));
  const chosen = new Map<string, GameRec>();
  for (const club of clubs) before.filter((g) => g.home === club || g.away === club).slice(0, 5).forEach((g) => chosen.set(g.id, g));
  const apps: Appearance[] = [];
  for (const g of chosen.values())
    for (const r of g.rows) {
      if (r.position === "Unknown" || r.minutes < 45 || !r.formationPlace) continue;
      apps.push({ gameId: g.id, player: r.player, team: r.team, opponent: r.team === g.home ? g.away : g.home, league: g.league,
        position: r.position, formationPlace: r.formationPlace, minutes: r.minutes, score: r.score });
    }
  return buildMatchupModel(apps);
}

/** Same maths as src/lib/scoring.ts for a confirmed starter, with tunable parameters. */
export function predictOne(hist: HistRec[], position: Position, home: boolean, factor: number | null, P: Params) {
  const games = P.excludeNational ? hist : hist.map((h) => ({ ...h, competition: "club" }));
  const cf = clubForm(games.map((h) => ({ score: h.score, competition: h.competition })));
  const recent = cf.recent;
  let sum = 0, w = 0, n = 0;
  recent.slice(0, 5).forEach((x, i) => {
    if (x == null) return;
    sum += x * P.recentWeights[i];
    w += P.recentWeights[i];
    n++;
  });
  const form = n >= 2 && w > 0 ? sum / w : null;
  const l15 = cf.l15 > 0 ? cf.l15 : cf.l5;
  let ifPlays: number;
  if (form != null) {
    const wL15 = l15 ? Math.min(P.l15Max, P.l15Base + P.l15PerMiss * (5 - n)) : 0;
    ifPlays = (1 - wL15) * form + wL15 * l15;
  } else {
    const l5 = cf.l5 > 0 ? cf.l5 : l15;
    ifPlays = 0.55 * l5 + 0.45 * l15;
  }
  let m = home ? 1 + P.homeEdge : 1 - P.homeEdge;
  if (factor != null) m *= 1 + P.matchupStrength * (factor - 1);
  m = clamp(m, 0.82 - 0.2 * Math.max(0, P.matchupStrength - 1), 1.25 + 0.25 * Math.max(0, P.matchupStrength - 1));
  return { predicted: ifPlays * m, formOnly: ifPlays, l15: cf.l15, l5: cf.l5, matchFactor: m, played: n };
}

/** The app's own function, used to check that predictOne(CURRENT) matches production exactly. */
export function appPrediction(hist: HistRec[], position: Position, home: boolean, model: MatchupModel, player: string, opp: string) {
  const cf = clubForm(hist.map((h) => ({ score: h.score, competition: h.competition })));
  const side = position === "Goalkeeper" ? null : model.sideOf(player);
  const p: PlayerInfo = {
    slug: player, name: player, position, age: null, clubSlug: null, clubName: null, leagueSlug: null,
    l5: cf.l5, l15: cf.l15, recent: cf.recent, clubL5: cf.l5, clubL15: cf.l15, nationalSkipped: cf.nationalSkipped,
    apps5: null, apps15: null, playingStatus: null, projectedScore: null, starterOdds: null, subOdds: null,
    injured: false, injuryNote: null, suspended: false,
    games: [{ date: "", home, opponentSlug: opp, opponentName: opp, competitionSlug: "" }],
    teamRank: null, opponentRank: null, side, matchup: model.vs(opp, opp, roleKey(position, side)),
  };
  return projectPlayer(p).ifStarts;
}

/** Predictions for every official starter of every game, for one parameter set. */
export function predictAll(d: Dataset, P: Params, opts: { checkApp?: boolean } = {}) {
  const preds: Pred[] = [];
  let maxDiff = 0;
  const histOf = new Map(Object.entries(d.histories).map(([k, v]) => [k, [...v].sort((a, b) => b.date.localeCompare(a.date))]));
  const modelCache = new Map<string, MatchupModel>();
  for (const g of d.games) {
    const key = `${g.date}|${g.home}|${g.away}`;
    let model = modelCache.get(key);
    if (!model) {
      model = matchupAt(d.games, g.date, [g.home, g.away]);
      modelCache.set(key, model);
    }
    for (const r of g.rows) {
      if (!r.starter || r.position === "Unknown") continue;
      const hist = (histOf.get(r.player) ?? []).filter((h) => h.date < g.date && h.gameId !== g.id);
      if (!hist.length) continue;
      const home = r.team === g.home;
      const opp = home ? g.away : g.home;
      const side = r.position === "Goalkeeper" ? null : model.sideOf(r.player);
      const mu = model.vs(opp, opp, roleKey(r.position, side));
      const x = predictOne(hist, r.position, home, mu?.factor ?? null, P);
      if (opts.checkApp) maxDiff = Math.max(maxDiff, Math.abs(appPrediction(hist, r.position, home, model, r.player, opp) - x.predicted));
      preds.push({ gameId: g.id, date: g.date, player: r.player, team: r.team, opponent: opp, home, position: r.position,
        side: side ?? "C", predicted: x.predicted, formOnly: x.formOnly, l15: x.l15, l5: x.l5, matchFactor: x.matchFactor,
        actual: r.score, minutes: r.minutes, priorGames: hist.filter((h) => !isNationalTeam(h.competition)).length });
    }
  }
  return { preds, maxDiff };
}

/* ------------------------------------------------------------ metrics */

export function pearson(x: number[], y: number[]) {
  const mx = avg(x), my = avg(y);
  let a = 0, b = 0, c = 0;
  for (let i = 0; i < x.length; i++) {
    a += (x[i] - mx) * (y[i] - my);
    b += (x[i] - mx) ** 2;
    c += (y[i] - my) ** 2;
  }
  return b && c ? a / Math.sqrt(b * c) : 0;
}
const ranks = (x: number[]) => {
  const idx = x.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const r = new Array(x.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2;
    i = j + 1;
  }
  return r as number[];
};
export const spearman = (x: number[], y: number[]) => pearson(ranks(x), ranks(y));

export function errorStats(preds: Pred[], f: (p: Pred) => number = (p) => p.predicted) {
  const e = preds.map((p) => f(p) - p.actual);
  return {
    n: preds.length,
    mae: avg(e.map(Math.abs)),
    rmse: Math.sqrt(avg(e.map((x) => x * x))),
    bias: avg(e),
    pearson: pearson(preds.map(f), preds.map((p) => p.actual)),
    spearman: spearman(preds.map(f), preds.map((p) => p.actual)),
    meanPred: avg(preds.map(f)),
    meanActual: avg(preds.map((p) => p.actual)),
  };
}

/** Average Spearman correlation inside each game: does the model order the players of one match right? */
export function withinGameSpearman(preds: Pred[], f: (p: Pred) => number = (p) => p.predicted) {
  const by = groupBy(preds, (p) => p.gameId);
  const r = [...by.values()].filter((g) => g.length >= 8).map((g) => spearman(g.map(f), g.map((p) => p.actual)));
  return avg(r);
}

export function groupBy<T>(xs: T[], k: (x: T) => string) {
  const m = new Map<string, T[]>();
  for (const x of xs) {
    const key = k(x);
    const a = m.get(key) ?? [];
    a.push(x);
    m.set(key, a);
  }
  return m;
}

/* ------------------------------------------------------------ lineups (Hot Streak: GK, DEF, MID, FWD, Extra) */

export interface Lineup {
  picks: Pred[];
  captain: Pred;
  total: number;
}
const SLOTS: Position[] = ["Goalkeeper", "Defender", "Midfielder", "Forward"];

/** Best lineup for a value function: sum + captainBonus × captain. Exact (captain enumerated, slots greedy). */
export function bestLineup(pool: Pred[], val: (p: Pred) => number, captainBonus = 0.5): Lineup | null {
  let best: Lineup | null = null;
  const sorted = [...pool].sort((a, b) => val(b) - val(a));
  for (const cap of sorted) {
    const picks: Pred[] = [cap];
    const used = new Set([cap.player]);
    const filled = new Set<Position>([cap.position]);
    for (const pos of SLOTS) {
      if (filled.has(pos)) continue;
      const p = sorted.find((x) => x.position === pos && !used.has(x.player));
      if (!p) break;
      picks.push(p);
      used.add(p.player);
      filled.add(pos);
    }
    if (filled.size < 4) continue;
    const extra = sorted.find((x) => x.position !== "Goalkeeper" && !used.has(x.player));
    if (!extra) continue;
    // If the captain is a goalkeeper the extra slot is the 5th; otherwise the captain may itself be the "extra".
    picks.push(extra);
    const total = picks.reduce((s, p) => s + val(p), 0) + captainBonus * val(cap);
    if (!best || total > best.total) best = { picks, captain: cap, total };
  }
  return best;
}

export const actualTotal = (l: Lineup, captainBonus = 0.5) => l.picks.reduce((s, p) => s + p.actual, 0) + captainBonus * l.captain.actual;

/** Average real score of random valid lineups (captain random) for comparison. */
export function randomLineupAvg(pool: Pred[], rnd: () => number, n = 300, captainBonus = 0.5) {
  let sum = 0, ok = 0;
  for (let t = 0; t < n; t++) {
    const noise = new Map(pool.map((p) => [p.player, rnd()]));
    const l = bestLineup(pool, (p) => noise.get(p.player)!, 0);
    if (!l) continue;
    const cap = l.picks[Math.floor(rnd() * l.picks.length)];
    sum += l.picks.reduce((s, p) => s + p.actual, 0) + captainBonus * cap.actual;
    ok++;
  }
  return ok ? sum / ok : 0;
}

export function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface StackResult {
  pools: number;
  /** Real points of the suggested lineup / best possible lineup with hindsight. */
  meanRatio: number;
  exact: number;
  over90: number;
  over80: number;
  randomRatio: number;
  captainBestOfFive: number;
  captainTopOfPool: number;
  captainAvg: number;
}

/** Evaluates "full stack" suggestions over pools (one pool = one match, or one team in one match). */
export function evalStacks(pools: Pred[][], val: (p: Pred) => number, seed = 1): StackResult {
  const rnd = mulberry32(seed);
  let n = 0, ratio = 0, exact = 0, o90 = 0, o80 = 0, rr = 0, capBest = 0, capTop = 0, capAvg = 0;
  for (const pool of pools) {
    const s = bestLineup(pool, val);
    const o = bestLineup(pool, (p) => p.actual);
    if (!s || !o || o.total <= 0) continue;
    const r = actualTotal(s) / o.total;
    n++;
    ratio += r;
    if (r > 0.999) exact++;
    if (r >= 0.9) o90++;
    if (r >= 0.8) o80++;
    rr += randomLineupAvg(pool, rnd, 200) / o.total;
    if (s.picks.every((p) => p.actual <= s.captain.actual)) capBest++;
    if (pool.every((p) => p.actual <= s.captain.actual)) capTop++;
    capAvg += s.captain.actual;
  }
  return { pools: n, meanRatio: ratio / n, exact: exact / n, over90: o90 / n, over80: o80 / n, randomRatio: rr / n,
    captainBestOfFive: capBest / n, captainTopOfPool: capTop / n, captainAvg: capAvg / n };
}
