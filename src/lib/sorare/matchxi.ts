import { predictedStarts, type PredSource } from "../predicted";
import { SorareClient } from "./client";

/** One player of a match, as shown on the match pitch. */
export interface XiPlayer {
  slug: string;
  name: string;
  position: string;
  pic: string | null;
  /** Sorare's projected score for this game. */
  proj: number | null;
  /** Predicted starting chance 0..1 (Rotowire / FutbolFantasy), null when no source lists the team. */
  chance: number | null;
  /** Injury note, when injured for this game. */
  injury?: string;
  suspended?: boolean;
}

export interface XiTeam {
  slug: string;
  name: string;
  /** The official XI is out. */
  official: boolean;
  /** Starting XI by line, goalkeeper first (official formation, or the predicted one). */
  lines: XiPlayer[][];
  /** Injured or suspended players of the squad. */
  out: XiPlayer[];
  /** Doubtful players left out of the predicted XI (chance 25–60%). */
  doubts: XiPlayer[];
}

export interface MatchXi {
  home: XiTeam;
  away: XiTeam;
}

type RawPlayer = {
  slug: string;
  displayName: string;
  position: string;
  squaredPictureUrl: string | null;
  activeClub: { slug: string; name: string } | null;
  activeInjuries: { kind: string | null; expectedEndDate: string | null }[];
  activeSuspensions: { id: string }[];
};
type RawFormation = { startingLineupAvailable: boolean; startingLineup: { slug: string }[][] } | null;
type RawGame = {
  date: string;
  homeTeam: { slug: string; name: string } | null;
  awayTeam: { slug: string; name: string } | null;
  homeFormation: RawFormation;
  awayFormation: RawFormation;
  playerGameScores: { projectedScore: number | null; anyPlayer: RawPlayer | null }[];
};

const Q = `query($id: ID!) { football { game(id: $id) {
  date
  homeTeam { ... on Club { slug name } } awayTeam { ... on Club { slug name } }
  homeFormation { startingLineupAvailable startingLineup { slug } }
  awayFormation { startingLineupAvailable startingLineup { slug } }
  playerGameScores { ... on PlayerGameScore { projectedScore anyPlayer { slug displayName
    ... on Player { position squaredPictureUrl activeClub { slug name } activeInjuries { kind expectedEndDate } activeSuspensions { id } } } } }
} } }`;

const PLACEHOLDER = /placeholders/;
const ORDER = ["Goalkeeper", "Defender", "Midfielder", "Forward"];

export async function fetchMatchXi(id: string, sources: PredSource[]): Promise<MatchXi | null> {
  const d = await new SorareClient().query<{ football: { game: RawGame | null } }>(Q, { id });
  const g = d.football.game;
  if (!g?.homeTeam || !g.awayTeam) return null;
  const kickoff = Date.parse(g.date);
  const raw = g.playerGameScores.filter((x) => x.anyPlayer?.activeClub);
  const preds = predictedStarts(
    sources,
    Object.fromEntries(raw.map((x) => [x.anyPlayer!.slug, [x.anyPlayer!.displayName, x.anyPlayer!.activeClub!.name] as [string, string]])),
  );
  const players = raw.map(({ projectedScore, anyPlayer: p }) => {
    const inj = p!.activeInjuries.find((i) => !i.expectedEndDate || Date.parse(i.expectedEndDate) > kickoff);
    const out: XiPlayer & { club: string } = {
      slug: p!.slug,
      name: p!.displayName,
      position: p!.position,
      pic: p!.squaredPictureUrl && !PLACEHOLDER.test(p!.squaredPictureUrl) ? p!.squaredPictureUrl : null,
      proj: projectedScore,
      chance: preds[p!.slug]?.pct ?? null,
      club: p!.activeClub!.slug,
    };
    if (inj) out.injury = `${inj.kind ?? "Infortunio"}${inj.expectedEndDate ? ` · rientro ${new Date(inj.expectedEndDate).toLocaleDateString("it-IT", { day: "numeric", month: "short" })}` : ""}`;
    if (p!.activeSuspensions.length) out.suspended = true;
    return out;
  });

  const team = (t: { slug: string; name: string }, f: RawFormation): XiTeam => {
    const squad = players.filter((p) => p.club === t.slug);
    const bySlug = new Map(squad.map((p) => [p.slug, p]));
    const out = squad.filter((p) => p.injury || p.suspended);
    if (f?.startingLineupAvailable && f.startingLineup.length) {
      const lines = f.startingLineup.map((l) => l.map((x) => bySlug.get(x.slug)).filter((p): p is (typeof squad)[number] => !!p));
      const xi = new Set(lines.flat().map((p) => p.slug));
      return { slug: t.slug, name: t.name, official: true, lines, out: out.filter((p) => !xi.has(p.slug)), doubts: [] };
    }
    // Predicted XI: the goalkeeper and the 10 outfield players most likely to start (then Sorare's projection).
    const avail = squad.filter((p) => !p.injury && !p.suspended);
    const rank = (a: XiPlayer, b: XiPlayer) => (b.chance ?? -1) - (a.chance ?? -1) || (b.proj ?? 0) - (a.proj ?? 0);
    const gk = avail.filter((p) => p.position === "Goalkeeper").sort(rank).slice(0, 1);
    const field = avail.filter((p) => p.position !== "Goalkeeper").sort(rank).slice(0, 10);
    const xi = [...gk, ...field];
    const lines = ORDER.map((pos) => xi.filter((p) => p.position === pos).sort((a, b) => (b.proj ?? 0) - (a.proj ?? 0))).filter((l) => l.length);
    const inXi = new Set(xi.map((p) => p.slug));
    const doubts = avail.filter((p) => !inXi.has(p.slug) && p.chance != null && p.chance >= 0.25 && p.chance <= 0.6);
    return { slug: t.slug, name: t.name, official: false, lines, out, doubts };
  };
  return { home: team(g.homeTeam, g.homeFormation), away: team(g.awayTeam, g.awayFormation) };
}
