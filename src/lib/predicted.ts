/**
 * Predicted line-ups from outside Sorare (Sorare's own per-game starting odds are not given to outside apps):
 * - Rotowire (Premier League, LaLiga, Bundesliga, Ligue 1): predicted XI of every game of the round, "confirmed"
 *   once official, plus injured (OUT) and doubtful (GTD) players;
 * - FutbolFantasy (LaLiga): a starting percentage for each player of each game of the round.
 * Turned into a starting chance per player; Sorare's playing status stays the fallback.
 */

export interface PredTeam {
  team: string;
  /** Line-up confirmed by the source (official XI). */
  confirmed: boolean;
  /** Player name → starting chance 0..1. */
  players: Record<string, number>;
  /** Chance for a squad player the source does not list. */
  unlisted: number;
  /** Rotowire: role on the pitch of each XI player (GK, DL, DC, DR, DMC, ML, AMR, FW…). */
  pos?: Record<string, string>;
  /** Competition of the game this line-up is for (a club can be listed for its league and the Champions League). */
  league?: string;
}

export interface PredSource {
  source: "Rotowire" | "FutbolFantasy";
  teams: PredTeam[];
}

/** Lower case, no accents, letters and spaces only. */
export function normName(s: string) {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ø/g, "o")
    .replace(/ß/g, "ss")
    .toLowerCase()
    .replace(/[^a-z ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const CLUB_NOISE = new Set(["fc", "cf", "afc", "sc", "ac", "rc", "rcd", "ud", "cd", "sd", "ca", "club", "de", "real", "deportivo", "the", "hotspur", "city", "united", "town", "and", "hove", "albion", "fk", "vfl", "vfb", "tsg", "sv", "bv", "borussia", "olympique", "stade", "as", "ogc", "losc", "rb", "1", "04", "05", "1899", "1846", "07"]);
function clubWords(s: string) {
  const w = normName(s).split(" ").filter((x) => x.length >= 3);
  const core = w.filter((x) => !CLUB_NOISE.has(x));
  return core.length ? core : w;
}

/** Source names that don't share a word with Sorare's club name. */
const CLUB_ALIAS: Record<string, string> = { deportivo: "deportivo la coruna", "man utd": "manchester united", "man city": "manchester city", psg: "paris saint germain", "wolves": "wolverhampton" };

/** Best matching club name (Sorare) for a source's team name, or null. */
export function matchClub(name: string, clubs: string[]): string | null {
  const alias = CLUB_ALIAS[normName(name)];
  const src = alias ?? name;
  const a = clubWords(src);
  const all = normName(src).split(" ");
  let best: string | null = null, bestScore = 0;
  for (const c of clubs) {
    const b = clubWords(c);
    // Same word, or the same 5-letter start on words of similar length ("Atletico" / "Atlético", "Mönchengladbach"),
    // never a short word inside a longer one: "Villa" is not "Villarreal" (Aston Villa got Villarreal's line-up).
    const hits = a.filter((x) => b.some((y) => y === x || (x.length >= 5 && y.length >= 5 && Math.abs(x.length - y.length) <= 3 && y.startsWith(x.slice(0, 5))))).length;
    const core = hits / Math.max(1, Math.min(a.length, b.length));
    if (core < 0.99) continue;
    // Tie-break on every word ("Manchester United" vs "Manchester City").
    const cw = normName(c).split(" ");
    const score = core + all.filter((x) => cw.includes(x)).length / 10 - Math.abs(cw.length - all.length) / 100;
    if (score > bestScore) [best, bestScore] = [c, score];
  }
  return best;
}

/** Starting chance of a player (Sorare display name) in a source's team, or null when the name is not found. */
export function chanceOf(name: string, t: PredTeam): number | null {
  const n = normName(name);
  const parts = n.split(" ");
  const last = parts[parts.length - 1];
  const entries = Object.entries(t.players).map(([k, v]) => [normName(k), v] as const);
  const exact = entries.find(([k]) => k === n);
  if (exact) return exact[1];
  // "J. van Hecke" vs "Jan Paul Van Hecke", "Vinicius Junior" vs "Vinícius Júnior": same last word and first letter.
  const same = entries.filter(([k]) => {
    const kp = k.split(" ");
    return kp[kp.length - 1] === last && (kp.length === 1 || parts.length === 1 || kp[0][0] === parts[0][0]);
  });
  if (same.length === 1) return same[0][1];
  // One-word names ("Jonny", "Pedri") or the other way round.
  const contains = entries.filter(([k]) => k.split(" ").includes(last) || parts.includes(k));
  return contains.length === 1 ? contains[0][1] : null;
}

/* -------------------------------------------------------------- Rotowire */

const strip = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const decode = (s: string) =>
  s
    .replace(/&([a-zA-Z])(?:acute|grave|tilde|uml|cedil|circ|ring|slash);/g, "$1")
    .replace(/&szlig;/g, "ss")
    .replace(/&amp;/g, "&")
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&quot;/g, '"');

/** Rotowire lineups page → one entry per team. */
export function parseRotowire(html: string): PredTeam[] {
  const out: PredTeam[] = [];
  const games = html.split('<div class="lineup__matchup">').slice(1);
  for (const g of games) {
    const names = [...g.matchAll(/lineup__mteam is-(home|visit)">\s*([^<]+)/g)].map((m) => decode(m[2].trim()));
    const lists = [...g.matchAll(/<ul class="lineup__list is-(home|visit)">([\s\S]*?)<\/ul>/g)];
    lists.forEach((l, i) => {
      const team = names[i];
      if (!team) return;
      const body = l[2];
      const confirmed = /lineup__status is-confirmed/.test(body);
      const [xi, rest] = body.split(/lineup__title[^>]*>\s*Injuries/);
      const players: Record<string, number> = {};
      const pos: Record<string, string> = {};
      for (const m of xi.matchAll(/(?:lineup__pos[^"]*">\s*([A-Z]{1,4})\s*<\/div>\s*)?<a title="([^"]+)"/g)) {
        players[decode(m[2])] = confirmed ? 1 : 0.85;
        if (m[1]) pos[decode(m[2])] = m[1];
      }
      for (const m of (rest ?? "").matchAll(/<a title="([^"]+)"[^>]*>[\s\S]*?<span class="lineup__inj">([^<]*)<\/span>/g)) {
        const tag = strip(m[2]).toUpperCase();
        players[decode(m[1])] = tag === "OUT" || tag === "SUS" ? 0 : 0.35;
      }
      if (Object.keys(players).length >= 11) out.push({ team, confirmed, players, unlisted: confirmed ? 0 : 0.15, pos });
    });
  }
  return out;
}

const RW_LEAGUES: Record<string, string> = {
  "premier-league-gb-eng": "EPL",
  "laliga-es": "LIGA",
  "bundesliga-de": "BUND",
  "ligue-1-fr": "FRAN",
  "uefa-champions-league": "UCL",
};

async function getText(url: string) {
  const r = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
    headers: { "user-agent": "Mozilla/5.0 (compatible; Gimme5/1.0)" },
  });
  if (!r.ok) throw new Error(`${url} HTTP ${r.status}`);
  return r.text();
}

export async function loadRotowire(leagues: string[]): Promise<PredSource> {
  const teams: PredTeam[] = [];
  for (const lg of leagues) {
    const code = RW_LEAGUES[lg];
    if (!code) continue;
    try {
      const base = `https://www.rotowire.com/soccer/lineups.php?league=${code}`;
      // Today's page and the next days (Rotowire lists the round; "tomorrow" adds games not yet shown).
      for (const url of [base, `${base}&date=tomorrow`]) {
        for (const t of parseRotowire(await getText(url)))
          if (!teams.some((x) => x.team === t.team && x.league === lg)) teams.push({ ...t, league: lg });
      }
    } catch (e) {
      console.error("rotowire", lg, e);
    }
  }
  return { source: "Rotowire", teams };
}

/* --------------------------------------------------------- FutbolFantasy */

const FF_CHANCE: Record<string, number> = { titular: 0.85, duda: 0.5, suplente: 0.15 };

/** FutbolFantasy game page → both teams. */
export function parseFutbolFantasyGame(html: string): PredTeam[] {
  const name = (side: string) => decode(new RegExp(`equipo ${side}[\\s\\S]*?class="nombre[^"]*">([^<]+)<`).exec(html)?.[1]?.trim() ?? "");
  const teams: PredTeam[] = [
    { team: name("local"), confirmed: false, players: {}, unlisted: 0.15 },
    { team: name("visitante"), confirmed: false, players: {}, unlisted: 0.15 },
  ];
  if (!teams[0].team || !teams[1].team) return [];
  // Bench blocks are marked "…suplentes-side local|visitante"; the pitch lists the home XI first, then the away XI.
  const marks = [...html.matchAll(/suplentes-side\s+(local|visitante)/g)].map((m) => ({ at: m.index ?? 0, side: m[1] === "local" ? 0 : 1 }));
  const benchStart = marks[0]?.at ?? Infinity;
  let pitch = 0;
  const seen = new Set<string>();
  for (const m of html.matchAll(/data-probabilidad="([^"]*)"[^>]*?data-lesion="([^"]*)"[^>]*?href="https:\/\/www\.futbolfantasy\.com\/jugadores\/([^/"]+)/g)) {
    const at = m.index ?? 0;
    if (seen.has(m[3])) continue;
    seen.add(m[3]);
    let side: number;
    if (at < benchStart) side = pitch++ < 11 ? 0 : 1;
    else side = [...marks].reverse().find((x) => x.at < at)?.side ?? 0;
    const lesion = m[2] !== "-1" && m[2] !== "";
    const pct = /^(\d{1,3})\s*%$/.exec(m[1].trim());
    // Upcoming games carry a real percentage ("70%"); played ones only "Titular" / "Suplente".
    teams[side].players[m[3].replace(/-\d+$/, "").replace(/-/g, " ")] = lesion ? 0 : pct ? Math.min(1, Number(pct[1]) / 100) : (FF_CHANCE[normName(m[1])] ?? 0.15);
  }
  return teams.filter((t) => Object.keys(t.players).length >= 11);
}

export async function loadFutbolFantasy(): Promise<PredSource> {
  const teams: PredTeam[] = [];
  try {
    const index = await getText("https://www.futbolfantasy.com/laliga/posibles-alineaciones");
    const links = [...new Set([...index.matchAll(/href="(https:\/\/www\.futbolfantasy\.com\/partidos\/\d+-[a-z0-9-]+)"/g)].map((m) => m[1]))].slice(0, 12);
    for (const url of links) {
      try {
        teams.push(...parseFutbolFantasyGame(await getText(url)).map((t) => ({ ...t, league: "laliga-es" })));
      } catch (e) {
        console.error("futbolfantasy game", url, e);
      }
    }
  } catch (e) {
    console.error("futbolfantasy", e);
  }
  return { source: "FutbolFantasy", teams };
}

/**
 * Starting chance per player slug from every source that lists his club: average of the sources.
 * `players`: slug → [display name, club name, competition of his next game]. With the competition, a source's
 * line-up for another competition is not used (Real Madrid's LaLiga XI is not its Champions League XI).
 */
export function predictedStarts(sources: PredSource[], players: Record<string, [string, string] | [string, string, string | undefined]>) {
  const clubs = [...new Set(Object.values(players).map((x) => x[1]))];
  // club → source → line-ups (one per competition; a team can be listed twice, this round and the next: first = nearest).
  const byClub = new Map<string, Map<string, PredTeam[]>>();
  for (const s of sources) {
    for (const t of s.teams) {
      const c = matchClub(t.team, clubs);
      if (!c) continue;
      const bySrc = byClub.get(c) ?? byClub.set(c, new Map()).get(c)!;
      const arr = bySrc.get(s.source) ?? bySrc.set(s.source, []).get(s.source)!;
      if (!arr.some((x) => x.league === t.league)) arr.push(t);
    }
  }
  const out: Record<string, { pct: number; sources: string[]; confirmed: boolean }> = {};
  for (const [slug, [name, club, comp]] of Object.entries(players)) {
    const bySrc = byClub.get(club);
    if (!bySrc) continue;
    const list: { src: string; t: PredTeam }[] = [];
    for (const [src, ts] of bySrc) {
      const t = comp ? (ts.find((x) => x.league === comp) ?? ts.find((x) => !x.league)) : ts[0];
      if (t) list.push({ src, t });
    }
    if (!list.length) continue;
    const vals = list.map(({ src, t }) => ({ src, v: chanceOf(name, t) ?? t.unlisted, confirmed: t.confirmed }));
    out[slug] = {
      pct: vals.reduce((a, x) => a + x.v, 0) / vals.length,
      sources: vals.map((x) => x.src),
      confirmed: vals.some((x) => x.confirmed),
    };
  }
  return out;
}
