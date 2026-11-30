/** One past game score of a player, most recent first, with its competition. */
export interface PastScore {
  score: number;
  competition: string;
}

/** National-team competitions (Nations League, World Cup and qualifiers, Euros, friendlies, continental cups). */
const NATIONAL =
  /nations-league|world-cup|wc-|euro(?!pa)|qualif|friendl|copa-america|africa-cup|african-nations|gold-cup|asian-cup|international/;

export const isNationalTeam = (competition: string) => NATIONAL.test(competition);

export interface ClubForm {
  /** Last 5 club games, most recent first (null = did not play). */
  recent: (number | null)[];
  /** Average over the club games played among the last 5 / 15 club games (0 when none). */
  l5: number;
  l15: number;
  /** National-team games skipped among the most recent ones. */
  nationalSkipped: number;
  /** Club games in a row without playing, right before now (≥2 = coming back from injury or exclusion). */
  dnpStreak: number;
}

const avgPlayed = (xs: (number | null)[]) => {
  const p = xs.filter((x): x is number => x != null);
  return p.length ? p.reduce((a, b) => a + b, 0) / p.length : 0;
};

/**
 * Form for club competitions: national-team games are left out and the window goes further back
 * to fill it with club games. A score of 0 means the player did not play.
 */
export function clubForm(games: PastScore[]): ClubForm {
  const club = games.filter((g) => !isNationalTeam(g.competition)).map((g) => (g.score > 0 ? g.score : null));
  // National games inside the span covered by the last 5 club games.
  let seen = 0, span = 0;
  while (span < games.length && seen < 5) if (!isNationalTeam(games[span++].competition)) seen++;
  return {
    recent: club.slice(0, 5),
    l5: avgPlayed(club.slice(0, 5)),
    l15: avgPlayed(club.slice(0, 15)),
    nationalSkipped: games.slice(0, span).filter((g) => isNationalTeam(g.competition)).length,
    dnpStreak: Math.max(0, club.findIndex((x) => x != null)) + (club.every((x) => x == null) ? club.length : 0),
  };
}
