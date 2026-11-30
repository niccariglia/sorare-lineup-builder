import { adjustProjections, type Projection } from "./scoring";
import { officialOverrides, snapshotMatch, type MatchSnapshot } from "./snapshot";
import type { GalleryData } from "./types";
import type { OfficialLineup } from "./sorare/lineups";

/**
 * Games played before predictions were saved automatically: the lineup is rebuilt with information that was
 * public before kick-off only, namely Sorare's own pre-match projection of each player and the official starting
 * XIs (out about an hour before the game). Nic's cards are today's (bonuses may have moved a little since).
 * The result is marked `reconstructed`, so it is never mistaken for a prediction saved by Gimme5.
 */
export function reconstructMatch(
  g: GalleryData,
  gameId: string,
  projected: Record<string, number>,
  lineup: OfficialLineup | null,
): MatchSnapshot | null {
  const inGame = Object.values(g.players).filter((p) => p.games.some((x) => x.gameId === gameId));
  if (!inGame.length) return null;
  const kickoff = Date.parse(inGame[0].games.find((x) => x.gameId === gameId)!.date);
  const base: Record<string, Projection> = {};
  for (const p of inGame) {
    const s = projected[p.slug];
    if (s == null || s <= 0) continue;
    base[p.slug] = { expected: s, ifPlays: s, ifStarts: s, pPlay: 1, matchFactor: 1, reasons: ["Proiezione Sorare prima della partita"] };
  }
  const overrides = lineup ? officialOverrides(g, [lineup]) : {};
  const proj = adjustProjections(base, g.players, overrides, kickoff - 60_000);
  const snap = snapshotMatch(g, proj, gameId, overrides, new Date(kickoff - 3600_000));
  return snap ? { ...snap, reconstructed: true } : null;
}
