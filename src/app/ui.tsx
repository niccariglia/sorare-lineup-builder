"use client";

/** Shared bits of the match lists (to play and played). */

export const hhmm = (s: string) => new Date(s).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" });
export const COUNTRY: Record<string, string> = {
  "laliga-es": "Spagna",
  "premier-league-gb-eng": "Inghilterra",
  "bundesliga-de": "Germania",
  "ligue-1-fr": "Francia",
  "uefa-champions-league": "Europa",
};
export const dayShort = (s: string) =>
  new Date(s).toLocaleDateString("it-IT", { weekday: "short", day: "numeric", timeZone: "Europe/Rome" });
/** Leagues in a fixed order (LaLiga, Premier League), then any other. */
export const leaguesOf = (ms: { league: string }[]) => {
  const present = [...new Set(ms.map((m) => m.league))];
  return [...Object.keys(COUNTRY).filter((l) => present.includes(l)), ...present.filter((l) => !(l in COUNTRY))];
};
export function TeamLogo({ url }: { url: string | null | undefined }) {
  if (!url) return <span className="tlogo none" aria-hidden />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="tlogo" src={url} alt="" width={20} height={20} loading="lazy" />;
}
export const LEAGUE_NAME: Record<string, string> = {
  "laliga-es": "LaLiga",
  "premier-league-gb-eng": "Premier League",
  "bundesliga-de": "Bundesliga",
  "ligue-1-fr": "Ligue 1",
  "uefa-champions-league": "Champions League",
};
