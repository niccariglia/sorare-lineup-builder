import type { Candidate, Solution } from "./optimizer";
import { cardMultiplier, isEligible, type Projection } from "./scoring";
import { ROLE_LABEL, toRole } from "./sorare/matchups";
import type { GalleryData, LeaderboardRules, Matchup, TeamDefence } from "./types";

const f1 = (x: number) => x.toFixed(1);
export const pctOf = (m: Matchup) => Math.round((m.conceded / m.baseline - 1) * 100);
export const signed = (n: number) => `${n > 0 ? "+" : ""}${n}%`;

const SIDE_LABEL = { L: "sinistra", C: "centro", R: "destra" } as const;
const SIDE_SHORT = { L: "sx", C: "c", R: "dx" } as const;

/** Short role label for a player, e.g. "DIF dx", "ATT centro", "POR". */
export function roleShort(position: string, side: "L" | "C" | "R" | null) {
  const p = { Goalkeeper: "POR", Defender: "DIF", Midfielder: "CEN", Forward: "ATT" }[position] ?? position;
  return position === "Goalkeeper" || !side ? p : `${p} ${SIDE_SHORT[side]}`;
}

function matchupPhrase(name: string, m: Matchup) {
  const pct = pctOf(m);
  return `${name}: ${m.opponentName} concede ${toRole(m.key)} ${f1(m.conceded)} pt di media (${signed(pct)} rispetto al campionato)`;
}

/** A few plain sentences on why this lineup is the best one. */
export function explainLineup(sol: Solution, lb: LeaderboardRules, data: GalleryData, proj: Record<string, Projection>) {
  const out: string[] = [];
  const name = (c: Candidate) => data.players[c.player]?.name ?? c.player;
  out.push(
    `Capitano ${name(sol.captain)}: ha il punteggio atteso più alto (${f1(sol.captain.score)}), e il capitano vale +${Math.round(lb.captainBonus * 100)}%.`,
  );
  const withMatch = sol.picks
    .map((c) => ({ c, m: data.players[c.player]?.matchup }))
    .filter((x): x is { c: Candidate; m: Matchup } => !!x.m);
  const good = withMatch.filter((x) => pctOf(x.m) >= 8).sort((a, b) => pctOf(b.m) - pctOf(a.m));
  for (const { c, m } of good.slice(0, 3)) out.push(`${matchupPhrase(name(c), m)}.`);
  const bad = withMatch.filter((x) => pctOf(x.m) <= -10).sort((a, b) => pctOf(a.m) - pctOf(b.m));
  for (const { c, m } of bad.slice(0, 2))
    out.push(`${name(c)} resta dentro nonostante l'avversario difficile (${signed(pctOf(m))} ${toRole(m.key)}): le alternative valgono meno.`);
  const risky = sol.picks.filter((c) => (proj[c.player]?.pPlay ?? 1) < 0.65);
  if (risky.length)
    out.push(
      `Attenzione: ${risky.map((c) => `${name(c)} (${Math.round((proj[c.player]?.pPlay ?? 0) * 100)}% gioca)`).join(", ")} potrebbe non giocare, controlla le formazioni ufficiali.`,
    );
  if (lb.cap != null && sol.capUsed > lb.cap - 5)
    out.push(`Il limite di ${lb.cap} punti è quasi tutto usato (${f1(sol.capUsed)}): per questo mancano i giocatori più cari.`);
  if (lb.minInSeason > 0 && sol.inSeasonCount === lb.minInSeason)
    out.push(`Servono almeno ${lb.minInSeason} carte In-Season: la formazione ne usa esattamente ${lb.minInSeason}.`);
  return out;
}

/** What changes in an alternative compared with the best lineup, and why it scores less. */
export function compareWithBest(best: Solution, alt: Solution, data: GalleryData) {
  const name = (c: Candidate) => data.players[c.player]?.name ?? c.player;
  const inBest = new Set(best.picks.map((c) => c.id));
  const inAlt = new Set(alt.picks.map((c) => c.id));
  const added = alt.picks.filter((c) => !inBest.has(c.id));
  const removed = best.picks.filter((c) => !inAlt.has(c.id));
  const diff = best.total - alt.total;
  const parts: string[] = [];
  if (added.length || removed.length)
    parts.push(
      `Entra ${added.map((c) => `${name(c)} (${f1(c.value)})`).join(", ")} al posto di ${removed.map((c) => `${name(c)} (${f1(c.value)})`).join(", ")}`,
    );
  if (best.captain.id !== alt.captain.id) parts.push(`capitano ${name(alt.captain)}`);
  let why = "";
  const a = added[0] && data.players[added[0].player];
  const r = removed[0] && data.players[removed[0].player];
  if (a?.matchup && r?.matchup && a.matchup.key !== r.matchup.key)
    why = ` ${a.matchup.opponentName} concede ${signed(pctOf(a.matchup))} ${toRole(a.matchup.key)}, ${r.matchup.opponentName} ${signed(pctOf(r.matchup))} ${toRole(r.matchup.key)}.`;
  return `${f1(diff)} punti in meno. ${parts.join(", ")}.${why}`;
}

/** One sentence on where a defence is weakest and strongest, e.g. "concede di più a sinistra". */
export function defenceSummary(d: TeamDefence) {
  const rows = Object.values(d.table);
  if (!rows.length) return null;
  const bySide = { L: [] as number[], C: [] as number[], R: [] as number[] };
  for (const m of rows) {
    const s = m.key.split("-")[1] as "L" | "C" | "R" | undefined;
    if (s) bySide[s].push(m.conceded / m.baseline - 1);
  }
  const avg = (x: number[]) => (x.length ? x.reduce((a, b) => a + b, 0) / x.length : 0);
  const L = avg(bySide.L);
  const R = avg(bySide.R);
  const worst = [...rows].sort((a, b) => pctOf(b) - pctOf(a))[0];
  const sideTxt =
    Math.abs(L - R) < 0.05
      ? "concede in modo simile sulle due fasce"
      : `concede di più sulla ${L > R ? SIDE_LABEL.L : SIDE_LABEL.R} (fascia ${L > R ? "sx" : "dx"} ${signed(Math.round((L > R ? L : R) * 100))}, ${L > R ? "dx" : "sx"} ${signed(Math.round((L > R ? R : L) * 100))})`;
  return `${d.name} ${sideTxt}; il ruolo che soffre di più: ${ROLE_LABEL[worst.key]} (${signed(pctOf(worst))}).`;
}

/**
 * Why one card is in the lineup, in plain words: expected points and where they come from, the opponent,
 * the chance of playing, the card bonus and the captaincy.
 */
export function explainCard(c: Candidate, sol: Solution, lb: LeaderboardRules, data: GalleryData, proj: Record<string, Projection>) {
  const p = data.players[c.player];
  const pr = proj[c.player];
  const out: string[] = [];
  if (!p || !pr) return out;
  const captain = sol.captain.id === c.id;
  const pts = c.value + (captain ? lb.captainBonus * c.score : 0);
  out.push(`Punti attesi ${f1(pts)}: ${f1(pr.ifPlays)} se gioca × ${Math.round(pr.pPlay * 100)}% di probabilità che giochi${c.score > 0 && c.value / c.score > 1.001 ? ` × bonus carta +${Math.round((c.value / c.score - 1) * 100)}%` : ""}${captain ? ` + capitano +${Math.round(lb.captainBonus * 100)}%` : ""}.`);
  for (const r of pr.reasons) out.push(`${r}.`);
  if (p.matchup) {
    const m = pctOf(p.matchup);
    if (m >= 8) out.push(`${matchupPhrase(p.name, p.matchup)}.`);
    else if (m <= -10) out.push(`L'avversario concede poco a questo ruolo (${signed(m)}): resta dentro perché le alternative valgono meno.`);
  }
  if (captain) out.push(`È il capitano: tra i cinque ha il punteggio atteso più alto, e il capitano vale +${Math.round(lb.captainBonus * 100)}%.`);
  if (c.inSeason && lb.minInSeason > 0) out.push("Carta In-Season: conta per il minimo richiesto dalla competizione.");
  const classic = classicReason(c, sol, lb, data);
  if (classic) out.push(classic);
  return out;
}

const POS_SHORT = { Goalkeeper: "POR", Defender: "DIF", Midfielder: "CEN", Forward: "ATT" } as const;
const posList = (ps: readonly (keyof typeof POS_SHORT)[]) => ps.map((x) => POS_SHORT[x]).join("/");

/**
 * Why a Classic card is used when the same player also has an In-Season card that could play here:
 * usually the two cards have different positions (a card keeps the position of its season), or the Classic has
 * the bigger bonus.
 */
export function classicReason(c: Candidate, sol: Solution, lb: LeaderboardRules, data: GalleryData): string | null {
  if (c.inSeason) return null;
  const p = data.players[c.player];
  if (!p) return null;
  const others = data.cards.filter((x) => x.playerSlug === c.player && x.inSeason && x.slug !== c.id && isEligible(x, p, lb));
  if (!others.length) return null;
  const card = data.cards.find((x) => x.slug === c.id);
  const own = card?.positions ?? c.positions;
  const idx = sol.picks.findIndex((x) => x.id === c.id);
  const slot = idx >= 0 ? lb.slots[idx] : own;
  const fits = others.filter((x) => x.positions.some((q) => slot.includes(q)));
  const label = slot.length > 1 ? "EXTRA" : POS_SHORT[slot[0]];
  const room = lb.minInSeason > 0 && sol.inSeasonCount >= lb.minInSeason ? ` Le altre carte bastano per il minimo di ${lb.minInSeason} In-Season, quindi una Classic è permessa.` : "";
  if (!fits.length) {
    const is = others[0];
    return `Usa la carta Classic perché è ${posList(own)}, mentre la tua In-Season di ${p.name} è ${posList(is.positions)} e non può stare nel posto ${label}. Ogni carta tiene il ruolo della sua stagione.${room}`;
  }
  const best = fits.reduce((a, b) => (cardMultiplier(b, lb) > cardMultiplier(a, lb) ? b : a));
  if (card && cardMultiplier(card, lb) >= cardMultiplier(best, lb)) {
    const pc = (m: number) => `+${Math.round((m - 1) * 100)}%`;
    return `Usa la carta Classic perché ha più bonus (${pc(cardMultiplier(card, lb))} contro ${pc(cardMultiplier(best, lb))} della In-Season).${room}`;
  }
  return null;
}
