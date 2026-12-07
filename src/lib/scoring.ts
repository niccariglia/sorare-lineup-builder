import type { CardInfo, LeaderboardRules, PlayerInfo, Position } from "./types";
import weights from "./model-weights.json";
import { toRole } from "./sorare/matchups";

export interface Projection {
  /** Expected SO5 score before card bonuses (already weighted by play probability). */
  expected: number;
  /** Score if the player plays. */
  ifPlays: number;
  /** Probability of playing (0..1). */
  pPlay: number;
  reasons: string[];
  /** Score if the player is confirmed in the starting XI (full game, no bench discount). */
  ifStarts: number;
  /** Total match factor (home/away × what the opponent concedes to this role). */
  matchFactor: number;
  /** Sorare's predicted starting chance (0..1), shown next to the player; it does not change his points. */
  startPct?: number | null;
}

/** Sorare playing status → [probability of playing, share of a full-game score when playing]. */
const STATUS: Record<string, [number, number, string]> = {
  STARTER: [0.9, 1, "Titolare fisso"],
  REGULAR: [0.75, 0.95, "Gioca spesso"],
  SUPER_SUBSTITUTE: [0.55, 0.75, "Subentra spesso"],
  SUBSTITUTE: [0.3, 0.7, "Riserva"],
  NOT_PLAYING: [0.05, 0.7, "Non gioca"],
};

/** Weights of the last 5 scores, most recent first: the last 3 games count 75%. */
const RECENT_WEIGHTS = [0.3, 0.25, 0.2, 0.15, 0.1];

/** Weighted average of the games actually played among the last 5 (null when fewer than 2). */
export function recentForm(recent: (number | null)[] | undefined) {
  if (!recent) return null;
  let sum = 0;
  let w = 0;
  let n = 0;
  recent.slice(0, 5).forEach((x, i) => {
    if (x == null) return;
    sum += x * RECENT_WEIGHTS[i];
    w += RECENT_WEIGHTS[i];
    n++;
  });
  return n >= 2 && w > 0 ? sum / w : null;
}

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

/**
 * "Strongest manager" weights. First fitted on 2 seasons of LaLiga + Premier League starters (ridge regression,
 * scripts/backtest/fit-app.mjs with NO_PROJ=1): +3.0 points per stack in LaLiga, +1.1 in the Premier League.
 * Since 2026-12 they live in model-weights.json and are re-fitted every week on the real scores of the games
 * Gimme5 predicted (scripts/learn/recalibrate.mts, .github/workflows/learn.yml), only when that helps on unseen games.
 */
export const BLEND_FEATURES = ["const", "l5", "l15", "matchModel", "lamOwn", "lamOpp", "home", "Goalkeeper", "Defender", "Midfielder", "Forward"] as const;
export type BlendWeights = Record<(typeof BLEND_FEATURES)[number], number>;
export const BLEND_WEIGHTS: BlendWeights = weights.active;

/** What the blend reads from a player (also saved with every prediction, so the weights can be re-fitted later). */
export interface BlendInput {
  l5: number;
  l15: number;
  mm: number;
  lamOwn: number;
  lamOpp: number;
  home: boolean;
  pos: Position;
}

export function blendInput(p: PlayerInfo, mm: { total: number; lamOwn: number; lamOpp: number }): BlendInput {
  const l15 = p.clubL15 || p.l15 || mm.total;
  const l5 = p.clubL5 || p.l5 || l15;
  return { l5, l15, mm: mm.total, lamOwn: mm.lamOwn, lamOpp: mm.lamOpp, home: !!p.games[0]?.home, pos: p.position };
}

export function blendWith(w: BlendWeights, x: BlendInput): number {
  return (
    w.const + w.l5 * x.l5 + w.l15 * x.l15 + w.matchModel * x.mm + w.lamOwn * x.lamOwn + w.lamOpp * x.lamOpp + w.home * (x.home ? 1 : 0) + (w[x.pos] ?? 0)
  );
}

export function blendScore(p: PlayerInfo, mm: { total: number; lamOwn: number; lamOpp: number }): number {
  return blendWith(BLEND_WEIGHTS, blendInput(p, mm));
}

/** Backtest LaLiga 2026-27 (scripts/backtest): weight of the long average (L40) in the score-if-plays. */
export const LONG_AVG_WEIGHT = 0.4;
/** Score change per goal of difference between the two teams' recent goal difference per game. */
export const TEAM_STRENGTH_PER_GOAL = 0.04;
/** Share of the "conceded by role and side" effect that is kept (it overlaps with team strength). */
export const MATCHUP_STRENGTH = 0.5;
/** Bonus for heavy set-piece takers (≥4 set pieces + corners per 90'). */
export const SET_PIECE_BONUS = 3;
export const SET_PIECE_MIN_90 = 4;
const r1 = (x: number) => Math.round(x * 10) / 10;

/**
 * Expected score for the player's Game Week.
 * expected = P(play) × score-if-plays × matchup, with multi-game bonus.
 * Pure and cheap: computed once per player, then reused by every leaderboard.
 */
export function projectPlayer(p: PlayerInfo): Projection {
  const reasons: string[] = [];
  if (!p.games.length) return { expected: 0, ifPlays: 0, pPlay: 0, reasons: ["Nessuna partita in questa GW"], matchFactor: 1, ifStarts: 0 };

  let full = 0;
  // 1) Score if the player plays: Sorare projection when present, otherwise form (L5) blended with consistency (L15).
  let ifPlays: number;
  const mm = p.matchModel;
  if (mm) {
    // "Understand the match": expected goals from the bookmakers → decisive level, plus all-around vs this opponent.
    // It already contains home edge, team strength and the opponent, so no extra matchup factor is applied below.
    // Then the "strongest manager" mix: match model + averages + expected goals, with the weights that worked best
    // on two seasons of LaLiga and Premier League (scripts/backtest/fit-app.mjs): about +2.5 points per stack.
    ifPlays = blendScore(p, mm);
    reasons.push(
      `Partita (quote bookmaker): gol attesi ${r1(mm.lamOwn)}–${r1(mm.lamOpp)}` +
        (p.position === "Goalkeeper" ? ` · porta inviolata ${Math.round(mm.pCleanSheet * 100)}%` : ` · gol ${Math.round(mm.goals * 100)}% · assist ${Math.round(mm.assists * 100)}%`) +
        ` · decisive ${r1(mm.decisive)} + all-around ${r1(mm.aa)}`,
    );
    reasons.push(`Mix con le medie (L15 ${r1(p.clubL15 || p.l15)}) e i gol attesi: ${r1(ifPlays)}`);
  } else if (p.projectedScore != null && p.projectedScore > 0) {
    ifPlays = p.projectedScore;
    reasons.push(`Proiezione Sorare ${r1(p.projectedScore)}`);
  } else if ((p.dnpStreak ?? 0) >= 2 && (p.l40 || p.clubL15 || p.l15)) {
    // Back after missing 2+ club games: recent form says little, the long average is the best guide
    // (backtest: these players scored ~5 points more than the form-based figure).
    ifPlays = p.l40 || p.clubL15 || p.l15;
    reasons.push(`Assente nelle ultime ${p.dnpStreak} partite di club: se rientra, vale la media lunga ${r1(ifPlays)}`);
  } else {
    const form = recentForm(p.recent);
    // Club-only averages when available (national-team games left out), else Sorare's official ones.
    const cl15 = p.clubL15 || p.l15;
    const cl5 = p.clubL5 || p.l5;
    const l15 = cl15 > 0 ? cl15 : cl5;
    if (form != null) {
      // Moving form: the last 3 games weigh 75% of the last-5 figure, then blended with L15 for stability.
      // Fewer games played among the last 5 → less trust in the recent figure, more in L15.
      const played = (p.recent ?? []).slice(0, 5).filter((x) => x != null).length;
      const wL15 = l15 ? Math.min(0.6, 0.3 + 0.1 * (5 - played)) : 0;
      ifPlays = (1 - wL15) * form + wL15 * l15;
      const last = (p.recent ?? []).map((x) => (x == null ? "–" : String(Math.round(x)))).join(" · ");
      const nat = p.nationalSkipped ? ` · ${p.nationalSkipped} gar${p.nationalSkipped > 1 ? "e" : "a"} con la nazionale esclus${p.nationalSkipped > 1 ? "e" : "a"}` : "";
      reasons.push(`Forma di club ${r1(form)} (ultime: ${last}) · L15 club ${r1(l15)}${nat}`);
    } else {
      const l5 = cl5 > 0 ? cl5 : l15;
      ifPlays = 0.55 * l5 + 0.45 * l15;
      reasons.push(`Forma L5 ${r1(l5)} · L15 ${r1(l15)}`);
    }
    // Long average for stability (the backtest's single clearest improvement).
    if (p.l40 && p.l40 > 0) {
      ifPlays = (1 - LONG_AVG_WEIGHT) * ifPlays + LONG_AVG_WEIGHT * p.l40;
      reasons.push(`Media lunga L40 ${r1(p.l40)} (peso ${Math.round(LONG_AVG_WEIGHT * 100)}%)`);
    }
  }
  if (!mm && p.setPieces90 != null && p.setPieces90 >= SET_PIECE_MIN_90) {
    ifPlays += SET_PIECE_BONUS;
    reasons.push(`Batte i piazzati (${r1(p.setPieces90)} ogni 90'): +${SET_PIECE_BONUS}`);
  }
  full = ifPlays;

  // 2) Probability of playing.
  let pPlay: number;
  if (p.starterOdds != null) {
    pPlay = clamp(p.starterOdds + 0.35 * (p.subOdds ?? 0), 0, 1);
    reasons.push(`Titolare al ${Math.round(p.starterOdds * 100)}%`);
  } else if (p.playingStatus && STATUS[p.playingStatus]) {
    const [prob, share, label] = STATUS[p.playingStatus];
    pPlay = prob;
    ifPlays *= share;
    reasons.push(label);
  } else {
    const apps = p.apps15 != null ? p.apps15 / 15 : p.apps5 != null ? p.apps5 / 5 : 0.5;
    pPlay = clamp(0.15 + 0.75 * apps, 0.1, 0.9);
    reasons.push(`${p.apps15 ?? "?"}/15 presenze recenti`);
  }
  // Regularity: recent appearances temper status-based guesses.
  if (p.starterOdds == null && p.apps5 != null) pPlay = clamp(pPlay * (0.8 + 0.2 * (p.apps5 / 5)), 0, 1);
  if (p.injured) {
    pPlay = Math.min(pPlay, 0.05);
    reasons.push(`Infortunato: ${p.injuryNote}`);
  }
  if (p.suspended) {
    pPlay = Math.min(pPlay, 0.02);
    reasons.push("Squalificato");
  }

  // 3) Matchup. With recent data: what this opponent concedes to the player's role and side
  //    (e.g. left backs) compared with the league average, plus a small home edge.
  //    Without it: home advantage and table gap. Capped to keep single-game noise in check.
  const g = p.games[0];
  let matchup = g.home ? 1.02 : 0.98;
  const m = p.matchup;
  if (mm) {
    matchup = 1;
    reasons.push(`${g.home ? "Casa" : "Trasferta"} vs ${g.opponentName}`);
  } else if (m) {
    matchup *= 1 + MATCHUP_STRENGTH * (m.factor - 1);
    const pct = Math.round((m.conceded / m.baseline - 1) * 100);
    reasons.push(
      `${g.home ? "Casa" : "Trasferta"} vs ${g.opponentName}: concede ${toRole(m.key)} ${r1(m.conceded)} pt di media (${pct >= 0 ? "+" : ""}${pct}% vs media campionato, ${m.games} partite)`,
    );
  } else {
    if (p.teamRank && p.opponentRank && (p.teamGd == null || p.opponentGd == null)) matchup += clamp((p.opponentRank - p.teamRank) * 0.004, -0.05, 0.05);
    reasons.push(`${g.home ? "Casa" : "Trasferta"} vs ${g.opponentName}`);
  }
  if (!mm && p.teamGd != null && p.opponentGd != null) {
    const diff = p.teamGd - p.opponentGd;
    const strength = clamp(1 + TEAM_STRENGTH_PER_GOAL * diff, 0.85, 1.15);
    matchup *= strength;
    if (Math.abs(diff) >= 0.5)
      reasons.push(`Forza squadre: differenza reti ${diff > 0 ? "+" : ""}${r1(diff)} a partita rispetto all'avversario (${strength >= 1 ? "+" : ""}${Math.round((strength - 1) * 100)}%)`);
  }
  matchup = clamp(matchup, 0.75, 1.3);

  // 4) Two games in the GW: Sorare keeps the best one → higher chance to play and higher expected best.
  let multi = 1;
  if (p.games.length > 1) {
    pPlay = 1 - (1 - pPlay) * (1 - pPlay * 0.9);
    multi = 1.12;
    reasons.push(`${p.games.length} partite nella GW`);
  }

  const score = ifPlays * matchup * multi;
  return { expected: pPlay * score, ifPlays: score, pPlay, reasons, matchFactor: matchup, ifStarts: full * matchup * multi };
}

/** Card multiplier for a given leaderboard (power without captain). */
export function cardMultiplier(card: CardInfo, lb: LeaderboardRules) {
  let m = 1;
  if (lb.useSeasonBonus) m += card.seasonBonus;
  if (lb.useXpBonus) m += card.xpBonus;
  if (lb.useCollectionBonus) m += card.collectionBonus;
  if (card.edition && lb.editionBonus) m += lb.editionBonus[card.edition] ?? 0;
  return m;
}

export function isEligible(card: CardInfo, p: PlayerInfo, lb: LeaderboardRules) {
  if (!lb.rarities.includes(card.rarity)) return false;
  // The player's league, or the competition of one of his games (Champions League: Inter, PSV… of any league).
  if (lb.competitions.length && !(p.leagueSlug && lb.competitions.includes(p.leagueSlug)) && !p.games.some((g) => lb.competitions.includes(g.competitionSlug)))
    return false;
  if (lb.maxAge != null && p.age != null && p.age > lb.maxAge) return false;
  return true;
}

/** Minimum predicted starting chance (Sorare's) to be suggested before the official line-ups. */
export const MIN_START = 0.4;

/** Predicted starting chance: predicted line-ups (Rotowire, FutbolFantasy) when they list the club, else Sorare's starter odds, else its playing status (Titolare fisso 90%…). */
export function sorareStart(p: PlayerInfo | undefined): number | null {
  if (!p) return null;
  if (p.predStart != null) return p.predStart;
  if (p.starterOdds != null) return p.starterOdds;
  if (p.playingStatus && STATUS[p.playingStatus]) return STATUS[p.playingStatus][0];
  return null;
}

/**
 * Nic's rule (2026-12-03): the starting chance is NOT part of a player's points. Before the official line-ups only
 * players Sorare gives at least 40% to start are suggested, each valued as if he starts; under 40% he is left out.
 * The official line-ups (adjustProjections) then keep the starters and drop the others.
 * Injured or suspended players keep the model's (near zero) chance.
 */
export function assumeStarters(proj: Record<string, Projection>, players: Record<string, PlayerInfo>): Record<string, Projection> {
  const out: Record<string, Projection> = {};
  for (const [slug, pr] of Object.entries(proj)) {
    const p = players[slug];
    const start = sorareStart(p);
    if (!p || pr.ifStarts <= 0) out[slug] = { ...pr, startPct: start };
    else if (p.injured || p.suspended)
      // Out for Sorare (injury or ban): 0% and never suggested, unless the official XI says he starts.
      out[slug] = {
        ...pr,
        expected: 0,
        pPlay: 0,
        startPct: 0,
        reasons: [p.injured ? `Infortunato: ${p.injuryNote ?? ""}` : "Squalificato", ...pr.reasons],
      };
    else if (start != null && start < MIN_START)
      out[slug] = {
        ...pr,
        expected: 0,
        ifPlays: pr.ifStarts,
        pPlay: 0,
        startPct: start,
        reasons: [
          `Titolarità prevista ${Math.round(start * 100)}%${p.predSources?.length ? ` (${[...new Set(p.predSources)].join(" + ")})` : ""}: sotto il 40%, lo consiglio solo se esce titolare`,
          ...pr.reasons,
        ],
      };
    else
      out[slug] = {
        ...pr,
        expected: pr.ifStarts,
        ifPlays: pr.ifStarts,
        pPlay: 1,
        startPct: start,
        reasons: [
          `Punti come se giocasse${start != null ? ` (titolarità prevista ${Math.round(start * 100)}%${p.predSources?.length ? ` da ${[...new Set(p.predSources)].join(" + ")}` : " da Sorare"}, non conta nei punti)` : ""}`,
          ...pr.reasons,
        ],
      };
  }
  return out;
}

/** "in"/"out" from the official line-ups (or Nic's ✓/✗), or a starting chance 0–100 typed by Nic. */
export type Override = "in" | "out" | number;

/**
 * Applies what the user knows from the official line-ups (starter for sure / not playing)
 * and drops players whose games have all kicked off already.
 */
export function adjustProjections(
  proj: Record<string, Projection>,
  players: Record<string, PlayerInfo>,
  overrides: Record<string, Override>,
  now = Date.now(),
): Record<string, Projection> {
  const out: Record<string, Projection> = {};
  for (const [slug, pr] of Object.entries(proj)) {
    const p = players[slug];
    const o = overrides[slug];
    if (p && p.games.length && p.games.every((g) => Date.parse(g.date) <= now))
      out[slug] = { ...pr, expected: 0, pPlay: 0, reasons: ["Partita già iniziata", ...pr.reasons] };
    else if (o === "in") out[slug] = { ...pr, expected: pr.ifStarts, ifPlays: pr.ifStarts, pPlay: 1, reasons: ["Titolare (formazione ufficiale)", ...pr.reasons] };
    else if (o === "out") out[slug] = { ...pr, expected: 0, pPlay: 0, reasons: ["Non gioca (formazione ufficiale)", ...pr.reasons] };
    else if (typeof o === "number") {
      // Nic's own starting chance replaces the model's: score if he starts × the chance he starts.
      const q = Math.max(0, Math.min(100, o)) / 100;
      out[slug] = { ...pr, expected: q * pr.ifStarts, ifPlays: pr.ifStarts, pPlay: q, reasons: [`Titolarità scelta da te: ${Math.round(q * 100)}%`, ...pr.reasons] };
    }
    else out[slug] = pr;
  }
  return out;
}
