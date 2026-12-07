import { chanceOf, matchClub, predictedStarts, type PredSource, type PredTeam } from "../predicted";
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
  competition?: { slug: string } | null;
  homeTeam: { slug: string; name: string } | null;
  awayTeam: { slug: string; name: string } | null;
  homeFormation: RawFormation;
  awayFormation: RawFormation;
  playerGameScores: { projectedScore: number | null; anyPlayer: RawPlayer | null }[];
};

const Q = `query($id: ID!) { football { game(id: $id) {
  date competition { slug }
  homeTeam { ... on Club { slug name } } awayTeam { ... on Club { slug name } }
  homeFormation { startingLineupAvailable startingLineup { slug } }
  awayFormation { startingLineupAvailable startingLineup { slug } }
  playerGameScores { ... on PlayerGameScore { projectedScore anyPlayer { slug displayName
    ... on Player { position squaredPictureUrl activeClub { slug name } activeInjuries { kind expectedEndDate } activeSuspensions { id } } } } }
} } }`;

const PLACEHOLDER = /placeholders/;

/** Row on the pitch for a Rotowire role: 0 GK, 1 defence, 2 holding mid / wing-backs, 3 midfield, 4 attacking mid, 5 forwards. */
function rowOf(pos: string) {
  if (pos === "GK") return 0;
  if (pos.startsWith("DM") || pos.startsWith("WB")) return 2;
  if (pos.startsWith("D")) return 1;
  if (pos.startsWith("AM")) return 4;
  if (pos.startsWith("M")) return 3;
  return 5;
}
const SIDE: Record<string, number> = { L: 0, C: 1, R: 2 };
const sideOf = (pos: string) => SIDE[pos.length > 2 || /^(D|M|FW)[LR]$/.test(pos) ? pos.slice(-1) : "C"] ?? 1;
const DEFAULT_POS: Record<string, string> = { Goalkeeper: "GK", Defender: "DC", Midfielder: "MC", Forward: "FW" };

/** Rotowire's role for each player of a club (predicted or confirmed XI), by Sorare slug. */
function rolesFor(clubName: string, squad: { slug: string; name: string }[], sources: PredSource[], comp?: string) {
  const rws = (sources.find((s) => s.source === "Rotowire")?.teams ?? []).filter((t) => t.pos && matchClub(t.team, [clubName]) === clubName);
  const rw = rws.find((t) => t.league === comp) ?? rws.find((t) => !t.league);
  if (!rw?.pos) return {};
  const names = Object.keys(rw.pos);
  const idx: PredTeam = { team: rw.team, confirmed: false, unlisted: -1, players: Object.fromEntries(names.map((n, i) => [n, i])) };
  const out: Record<string, string> = {};
  for (const p of squad) {
    const i = chanceOf(p.name, idx);
    if (i != null && i >= 0) out[p.slug] = rw.pos[names[i]];
  }
  return out;
}

/** XI laid out by role: lines from goalkeeper to forwards, each line from left to right. */
function byRole<T extends { slug: string; position: string }>(xi: T[], roles: Record<string, string>): T[][] {
  const rows: { p: T; side: number }[][] = [[], [], [], [], [], []];
  for (const p of xi) {
    const pos = roles[p.slug] ?? DEFAULT_POS[p.position] ?? "MC";
    rows[rowOf(pos)].push({ p, side: sideOf(pos) });
  }
  return rows.filter((r) => r.length).map((r) => r.sort((a, b) => a.side - b.side).map((x) => x.p));
}
const ORDER = ["Goalkeeper", "Defender", "Midfielder", "Forward"];

export async function fetchMatchXi(id: string, sources: PredSource[]): Promise<MatchXi | null> {
  const d = await new SorareClient().query<{ football: { game: RawGame | null } }>(Q, { id });
  const g = d.football.game;
  if (!g?.homeTeam || !g.awayTeam) return null;
  const kickoff = Date.parse(g.date);
  const raw = g.playerGameScores.filter((x) => x.anyPlayer?.activeClub);
  const preds = predictedStarts(
    sources,
    Object.fromEntries(raw.map((x) => [x.anyPlayer!.slug, [x.anyPlayer!.displayName, x.anyPlayer!.activeClub!.name, g.competition?.slug] as [string, string, string | undefined]])),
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
    const roles = rolesFor(t.name, squad, sources, g.competition?.slug);
    // Rotowire's roles place each player where he plays (full-backs on the wings…) when they cover most of the XI.
    const layout = <P extends (typeof squad)[number]>(xi: P[], fallback: P[][]) =>
      xi.filter((p) => roles[p.slug]).length >= 8 ? byRole(xi, roles) : fallback;
    const bySlug = new Map(squad.map((p) => [p.slug, p]));
    const out = squad.filter((p) => p.injury || p.suspended);
    if (f?.startingLineupAvailable && f.startingLineup.length) {
      const sorareLines = f.startingLineup.map((l) => l.map((x) => bySlug.get(x.slug)).filter((p): p is (typeof squad)[number] => !!p));
      const lines = layout(sorareLines.flat(), sorareLines);
      const xi = new Set(lines.flat().map((p) => p.slug));
      return { slug: t.slug, name: t.name, official: true, lines, out: out.filter((p) => !xi.has(p.slug)), doubts: [] };
    }
    // Predicted XI: the goalkeeper and the 10 outfield players most likely to start (then Sorare's projection).
    const avail = squad.filter((p) => !p.injury && !p.suspended);
    const rank = (a: XiPlayer, b: XiPlayer) => (b.chance ?? -1) - (a.chance ?? -1) || (b.proj ?? 0) - (a.proj ?? 0);
    const gk = avail.filter((p) => p.position === "Goalkeeper").sort(rank).slice(0, 1);
    const field = avail.filter((p) => p.position !== "Goalkeeper").sort(rank).slice(0, 10);
    const xi = [...gk, ...field];
    const lines = layout(
      xi,
      ORDER.map((pos) => xi.filter((p) => p.position === pos).sort((a, b) => (b.proj ?? 0) - (a.proj ?? 0))).filter((l) => l.length),
    );
    const inXi = new Set(xi.map((p) => p.slug));
    const doubts = avail.filter((p) => !inXi.has(p.slug) && p.chance != null && p.chance >= 0.25 && p.chance <= 0.6);
    return { slug: t.slug, name: t.name, official: false, lines, out, doubts };
  };
  return { home: team(g.homeTeam, g.homeFormation), away: team(g.awayTeam, g.awayFormation) };
}
