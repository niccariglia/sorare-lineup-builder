"use client";

import { useEffect, useMemo, useState } from "react";
import { bestWithPlayers, candidatesFor } from "@/lib/plan";
import type { Solution } from "@/lib/optimizer";
import type { Override, Projection } from "@/lib/scoring";
import { defenceSummary, explainLineup, pctOf, roleShort, signed } from "@/lib/explain";
import { toRole } from "@/lib/sorare/matchups";
import { InfoButton, LineupPitch } from "./Pitch";
import { MatchXiView } from "./MatchXi";
import { Played } from "./Played";
import { Trust, lightOf } from "./Trust";
import { COUNTRY, LEAGUE_NAME, TeamLogo, dayShort, hhmm, leaguesOf } from "./ui";
import { bestForStep, byStepThenPoints, pickStyles } from "@/lib/hit";
import type { GalleryData, LeaderboardRules, PlayerInfo, TeamDefence } from "@/lib/types";

const RARITY_LABEL: Record<string, string> = { limited: "Limited", rare: "Rare", super_rare: "Super Rare", unique: "Unique", common: "Gratis" };
const RARITY_ORDER = ["limited", "rare", "super_rare", "unique", "common"];
/** Lineups kept per competition, best first: the aggressive and moderate ones are picked among them. */
const TOP_N = 200;
/** Players shown per team before "Mostra tutti": the best by expected points. */
const SHORT_LIST = 8;
type Style = "max" | "aggressive" | "moderate";
const STYLE_LABEL: Record<Style, string> = { max: "Massimi punti", aggressive: "Aggressiva", moderate: "Moderata" };
const STYLE_HELP: Record<Style, string> = {
  max: "La formazione con più punti attesi.",
  aggressive: "Più probabilità di superare lo step: punta su giocatori che vanno bene insieme (es. portiere e difesa della stessa squadra). Più rischio.",
  moderate: "Il totale più stabile: meno sorprese, ma anche meno probabilità di fare un punteggio molto alto.",
};
const fmt = (x: number) => x.toFixed(1);
const dayOf = (s: string) => new Date(s).toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Rome" });

function countdown(date: string, now: number) {
  const m = Math.round((Date.parse(date) - now) / 60000);
  if (m <= 0) return "iniziata";
  if (m < 60) return `tra ${m} min`;
  if (m < 24 * 60) return `tra ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
  return null;
}

/** "FC Barcelona" → "Barcelona", "Chelsea FC" → "Chelsea": shorter match headers on the phone. */
export const shortTeam = (n: string) => n.replace(/^(AFC|FC|CF|RC|RCD|CA|SD|UD|CD)\s+/, "").replace(/\s+(FC|AFC|CF)$/, "");
const COUNTRY_LEAGUE: Record<string, string> = {
  spain: "laliga-es",
  england: "premier-league-gb-eng",
  germany: "bundesliga-de",
  france: "ligue-1-fr",
  europe: "uefa-champions-league",
};
/** League of a competition from its slug ("…_spain_limited", "…-set-divination_germany_common"). */
/** Hot Streak Pro steps, used only if Sorare's track can't be read. */
const DEFAULT_PRO_STEPS = [320, 360, 380, 420, 440, 470, 550];
const leagueOfLb = (lb: LeaderboardRules) => COUNTRY_LEAGUE[/_(spain|england|germany|france|europe)_/.exec(lb.slug)?.[1] ?? "england"];
/** Whether a game of this league can go in this competition's lineup (the Set takes every league of the set). */
const covers = (lb: LeaderboardRules, league: string) => (lb.competitions.length ? lb.competitions.includes(league) : leagueOfLb(lb) === league);
/** "Hot Streak LaLiga", "Set Divination" (one lineup for all its leagues). */
const lbTitle = (lb: LeaderboardRules) =>
  lb.rarityType === "common"
    ? `Set ${lb.name}${lb.competitions.length === 1 ? ` ${LEAGUE_NAME[lb.competitions[0]] ?? ""}` : " · campionati misti"}`
    : `Hot Streak ${LEAGUE_NAME[leagueOfLb(lb)]}`;

interface Team {
  slug: string;
  name: string;
}
interface Match {
  key: string;
  date: string;
  league: string;
  home: Team;
  away: Team;
  players: string[];
  /** Sorare game id (for the match pitch). */
  id?: string;
}

/** An on/off choice remembered on this device. */
function useStoredFlag(key: string) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    try {
      setOn(localStorage.getItem(key) === "1");
    } catch {}
  }, [key]);
  const set = (v: boolean) => {
    setOn(v);
    try {
      localStorage.setItem(key, v ? "1" : "0");
    } catch {}
  };
  return [on, set] as const;
}

/** Wide screens get the two-column layout: fixed match list on the left, the chosen match on the right. */
function useDesktop() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const q = window.matchMedia("(min-width: 1000px)");
    const f = () => setOn(q.matches);
    f();
    q.addEventListener("change", f);
    return () => q.removeEventListener("change", f);
  }, []);
  return on;
}

/** Step target per leaderboard, remembered on this device. */
function useTargets() {
  const [targets, setTargets] = useState<Record<string, number>>({});
  useEffect(() => {
    try {
      setTargets(JSON.parse(localStorage.getItem("hs-targets") ?? "{}"));
    } catch {}
  }, []);
  const set = (key: string, v: number | null) =>
    setTargets((t) => {
      const n = { ...t };
      if (v == null || !isFinite(v)) delete n[key];
      else n[key] = v;
      try {
        localStorage.setItem("hs-targets", JSON.stringify(n));
      } catch {}
      return n;
    });
  return [targets, set] as const;
}

export function Matches({
  g,
  proj,
  overrides,
  auto,
  manual,
  setOverride,
  mode,
}: {
  g: GalleryData;
  proj: Record<string, Projection>;
  overrides: Record<string, Override>;
  auto: Record<string, Override>;
  manual: Record<string, Override>;
  setOverride: (slug: string, o: Override | null) => void;
  mode: "pro" | "free";
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  const matches = useMemo(() => {
    const owned = new Set(g.cards.map((c) => c.playerSlug));
    const map = new Map<string, Match>();
    for (const p of Object.values(g.players)) {
      if (!owned.has(p.slug)) continue;
      for (const gm of p.games) {
        // Only games some competition of this mode takes (the free Set has no Champions League games).
        if (!g.leaderboards.some((lb) => covers(lb, gm.competitionSlug))) continue;
        const me = { slug: p.clubSlug ?? "", name: g.teams?.[p.clubSlug ?? ""]?.name ?? shortTeam(p.clubName ?? "") };
        const opp = { slug: gm.opponentSlug, name: g.teams?.[gm.opponentSlug]?.name ?? shortTeam(gm.opponentName) };
        const [home, away] = gm.home ? [me, opp] : [opp, me];
        const key = `${gm.date}|${home.slug}|${away.slug}`;
        const m = map.get(key) ?? { key, date: gm.date, league: gm.competitionSlug, home, away, players: [], id: gm.gameId };
        m.id ??= gm.gameId;
        m.players.push(p.slug);
        map.set(key, m);
      }
    }
    return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
  }, [g]);

  // Same array until a game kicks off: the 30-second clock must not re-run the heavy step plans (it froze scrolling).
  const startedCount = matches.filter((m) => Date.parse(m.date) <= now).length;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const future = useMemo(() => matches.filter((m) => Date.parse(m.date) > Date.now()), [matches, startedCount]);
  // Official XIs are out for a game when any of Nic's players in it has an automatic in/out from Sorare.
  const isOfficial = (m: Match) => m.players.some((s) => auto[s]);
  const [onlyOfficial, setOnlyOfficial] = useStoredFlag("hs-only-official");
  const upcoming = useMemo(
    () => (onlyOfficial ? future.filter((m) => m.players.some((s) => auto[s])) : future),
    [onlyOfficial, future, auto],
  );
  const [open, setOpen] = useState<string | null>(null);
  const openKey = open;
  const [targets, setTarget] = useTargets();
  const desktop = useDesktop();

  const [tab, setTab] = useState<"next" | "played" | null>(null);
  // The "Giocate" history is Nic's only: a friend's gallery always shows the games to play.
  const shown = g.isOwner === false ? "next" : (tab ?? (future.length ? "next" : "played"));
  const tabs = (
    <div className="seg tabseg">
      <button className={shown === "next" ? "on" : ""} onClick={() => setTab("next")}>
        Da giocare <small>{future.length}</small>
      </button>
      {g.isOwner !== false && (
        <button className={shown === "played" ? "on" : ""} onClick={() => setTab("played")}>
          Giocate <small>previsto / effettivo</small>
        </button>
      )}
    </div>
  );
  if (shown === "played")
    return (
      <>
        {tabs}
        <Played mode={mode} week={g.fixture.slug} />
      </>
    );
  if (!future.length)
    return (
      <>
        {tabs}
        <p className="muted">Nessuna partita ancora da giocare con i tuoi giocatori in questa Game Week.</p>
      </>
    );

  const body = (m: Match) => (
    <MatchBody
      m={m}
      g={g}
      proj={proj}
      overrides={overrides}
      auto={auto}
      manual={manual}
      setOverride={setOverride}
      targets={targets}
      setTarget={setTarget}
    />
  );
  const filter = (
    <label className="only-official">
      <input type="checkbox" checked={onlyOfficial} onChange={(e) => setOnlyOfficial(e.target.checked)} />
      Solo partite con formazioni ufficiali
      <span className="muted small">
        {" "}
        ({future.filter(isOfficial).length} su {future.length})
      </span>
    </label>
  );
  const noOfficial = onlyOfficial && !upcoming.length && (
    <p className="muted">Nessuna formazione ufficiale ancora: escono circa un&apos;ora prima del calcio d&apos;inizio. La pagina si aggiorna da sola ogni 2 minuti.</p>
  );
  // On desktop something is always shown on the right: the step plan unless a match (or "Più partite") is picked.
  const deskSel = openKey === "combo" || upcoming.some((m) => m.key === openKey) ? openKey! : "plan";
  const leagueList = (pick: (m: Match, el: HTMLElement) => void, isOpen: (m: Match) => boolean, withBody: boolean) =>
    leaguesOf(upcoming).map((lg) => {
      const ms = upcoming.filter((m) => m.league === lg);
      const logo = g.leagueLogos?.[lg];
      return (
        <section key={lg} className="lgroup">
          <header className="lghead">
            {logo && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logo} alt="" width={28} height={28} />
            )}
            <div>
              <b>{LEAGUE_NAME[lg] ?? lg}</b>
              <small>{COUNTRY[lg] ?? ""}</small>
            </div>
            <span className="lgcount">{ms.length} partite</span>
          </header>
          {ms.map((m) => {
            const open = isOpen(m);
            const cd = countdown(m.date, now);
            const off = isOfficial(m);
            return (
              <article key={m.key} className={`mrow ${open ? "open" : ""}`}>
                <button className="mline" onClick={(e) => pick(m, e.currentTarget)} aria-expanded={open}>
                  <span className="mtime">
                    <small>{dayShort(m.date)}</small>
                    <b>{hhmm(m.date)}</b>
                  </span>
                  <span className="mteams">
                    {[m.home, m.away].map((t) => (
                      <span key={t.slug} className="tm">
                        <TeamLogo url={g.teams?.[t.slug]?.logo} />
                        {t.name}
                      </span>
                    ))}
                  </span>
                  <span className="mstatus">
                    {off ? <em className="official">✓ ufficiali</em> : cd ? <em className="soon">{cd}</em> : null}
                    {!withBody ? null : <span className="chev" aria-hidden>{open ? "▴" : "▾"}</span>}
                  </span>
                </button>
                {withBody && open && body(m)}
              </article>
            );
          })}
        </section>
      );
    });

  // Desktop: a new pick starts at the top of the right pane instead of halfway down the previous one.
  const deskPick = (key: string) => {
    setOpen(key);
    const top = document.querySelector(".mlayout")?.getBoundingClientRect().top ?? 0;
    if (top < 0) window.scrollBy({ top: top - 8 });
  };

  if (desktop) {
    const selMatch = upcoming.find((m) => m.key === deskSel);
    return (
      <div className="mlayout">
        <aside className="mside">
          {tabs}
          {filter}
          <nav className="snav">
            <button className={deskSel === "plan" ? "on" : ""} onClick={() => deskPick("plan")}>
              <span className="league l-combo">Step</span> Come prendo lo step
            </button>
            <button className={deskSel === "combo" ? "on" : ""} onClick={() => deskPick("combo")}>
              <span className="league l-combo">Più</span> Formazione tra più partite
            </button>
          </nav>
          {noOfficial}
          {leagueList((m) => deskPick(m.key), (m) => m.key === deskSel, false)}
        </aside>
        <section className="mmain">
          {deskSel === "plan" && (
            <StepPlan upcoming={upcoming} g={g} proj={proj} targets={targets} setTarget={setTarget} open setOpen={() => {}} />
          )}
          {deskSel === "combo" && (
            <Combos upcoming={upcoming} g={g} proj={proj} auto={auto} targets={targets} setTarget={setTarget} open setOpen={() => {}} mix={mode === "free"} />
          )}
          {selMatch && (
            <article className="mcard open mpane">
              <header className="mpane-head">
                <span className="mpane-when">
                  {dayShort(selMatch.date)} {hhmm(selMatch.date)}
                </span>
                {[selMatch.home, selMatch.away].map((t, k) => (
                  <span key={t.slug} className="mpane-team">
                    {k === 1 && <span className="muted">–</span>}
                    <TeamLogo url={g.teams?.[t.slug]?.logo} />
                    {t.name}
                  </span>
                ))}
                <span className="lgname muted small">{LEAGUE_NAME[selMatch.league] ?? selMatch.league}</span>
              </header>
              {body(selMatch)}
            </article>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="matches">
      {tabs}
      {filter}
      {noOfficial}
      <StepPlan
        upcoming={upcoming}
        g={g}
        proj={proj}
        targets={targets}
        setTarget={setTarget}
        open={openKey === null || openKey === "plan"}
        setOpen={(o) => setOpen(o ? "plan" : "")}
      />
      <Combos
        upcoming={upcoming}
        g={g}
        proj={proj}
        auto={auto}
        targets={targets}
        setTarget={setTarget}
        open={openKey === "combo"}
        setOpen={(o) => setOpen(o ? "combo" : "")}
        mix={mode === "free"}
      />
      {leagueList(
        (m, el) => {
          const opening = openKey !== m.key;
          setOpen(opening ? m.key : "");
          // The match that just opened starts at the top of the screen (another one closing above made it jump away).
          if (opening) requestAnimationFrame(() => el.scrollIntoView({ block: "start" }));
        },
        (m) => openKey === m.key,
        true,
      )}
    </div>
  );
}

function MatchBody({
  m,
  g,
  proj,
  overrides,
  auto,
  manual,
  setOverride,
  targets,
  setTarget,
}: {
  m: Match;
  g: GalleryData;
  proj: Record<string, Projection>;
  overrides: Record<string, Override>;
  auto: Record<string, Override>;
  manual: Record<string, Override>;
  setOverride: (slug: string, o: Override | null) => void;
  targets: Record<string, number>;
  setTarget: (key: string, v: number | null) => void;
}) {
  const lbs = useMemo(
    () =>
      g.leaderboards
        .filter((lb) => covers(lb, m.league))
        .sort((a, b) => RARITY_ORDER.indexOf(a.rarityType) - RARITY_ORDER.indexOf(b.rarityType)),
    [g, m.league],
  );
  const scopes = useMemo(
    () => [
      { key: "all", label: "Tutta la partita", players: new Set(m.players) },
      { key: m.home.slug, label: `Solo ${m.home.name}`, players: new Set(m.players.filter((s) => g.players[s]?.clubSlug === m.home.slug)) },
      { key: m.away.slug, label: `Solo ${m.away.name}`, players: new Set(m.players.filter((s) => g.players[s]?.clubSlug === m.away.slug)) },
    ],
    [m, g],
  );
  const results = useMemo(
    () =>
      lbs.map((lb) => ({
        lb,
        byScope: scopes.map((s) => ({ scope: s, sols: bestWithPlayers(lb, g, proj, s.players, TOP_N) })),
      })),
    [lbs, scopes, g, proj],
  );
  const playable = results.filter((r) => r.byScope.some((x) => x.sols));
  const official = m.players.some((s) => auto[s]);
  const [showAll, setShowAll] = useState<Record<string, boolean>>({});

  const mine = useMemo(() => Object.fromEntries(m.players.map((s) => [s, proj[s]?.expected ?? 0])), [m.players, proj]);

  return (
    <div className="mbody">
      <MatchXiView gameId={m.id} mine={mine} />
      <p className={`xi-note ${official ? "on" : ""}`}>
        {official
          ? "✓ Formazioni ufficiali uscite: il calcolo usa i titolari."
          : "Formazioni ufficiali non ancora uscite (escono circa 1 ora prima)."}
      </p>
      {playable.length === 0 && (
        <p className="muted">
          Con le tue carte non riesci a fare una formazione solo con i giocatori di questa partita (servono portiere, difensore,
          centrocampista, attaccante ed extra).
        </p>
      )}
      {playable.map(({ lb, byScope }) => (
        <LbBlock key={lb.slug} lb={lb} byScope={byScope} g={g} proj={proj} target={targets[lb.slug]} setTarget={(v) => setTarget(lb.slug, v)} />
      ))}

      <div className="mplayers-wrap">
        <h4>I tuoi giocatori in questa partita</h4>
        <p className="muted small">
          Segna chi gioca: <b>✓</b> titolare, <b>✗</b> fuori. Con le formazioni ufficiali lo faccio da solo.
        </p>
        <div className="sides">
          {[m.home, m.away].map((team) => {
            const opp = team.slug === m.home.slug ? m.away : m.home;
            const mine = m.players
              .map((s) => g.players[s])
              .filter((p): p is PlayerInfo => !!p && p.clubSlug === team.slug)
              .sort((a, b) => (proj[b.slug]?.expected ?? 0) - (proj[a.slug]?.expected ?? 0));
            const all = showAll[team.slug];
            const shown = all ? mine : mine.filter((p, i) => i < SHORT_LIST || manual[p.slug]);
            return (
              <section key={team.slug}>
                <h5>{team.name}</h5>
                {mine.length ? (
                  <ul className="plist">
                    {shown.map((p) => (
                      <PlayerRow
                        key={p.slug}
                        p={p}
                        pr={proj[p.slug]}
                        o={overrides[p.slug]}
                        official={!manual[p.slug] && !!auto[p.slug]}
                        setO={(o) => setOverride(p.slug, o)}
                      />
                    ))}
                  </ul>
                ) : (
                  <p className="muted small">Nessuna tua carta.</p>
                )}
                {mine.length > shown.length && (
                  <button className="link more" onClick={() => setShowAll((c) => ({ ...c, [team.slug]: true }))}>
                    Mostra tutti ({mine.length})
                  </button>
                )}
                {all && mine.length > SHORT_LIST && (
                  <button className="link more" onClick={() => setShowAll((c) => ({ ...c, [team.slug]: false }))}>
                    Mostra meno
                  </button>
                )}
                <Defence d={g.defences[opp.slug]} />
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * Match-day groups: games of the same day (Italian time), even at different kick-off times, e.g. Real Sociedad–Real
 * Madrid and Athletic–Barcelona on Wednesday, to see whether one lineup can reach the step. Hot Streak Pro keeps one
 * league per lineup; the Set mixes leagues (mixLeagues), e.g. Premier + LaLiga + Bundesliga of the same Saturday.
 */
function dayGroups(ms: Match[], mixLeagues = false) {
  const groups: Match[][] = [];
  for (const m of [...ms].sort((a, b) => a.date.localeCompare(b.date))) {
    const g = groups.find((x) => (mixLeagues || x[0].league === m.league) && dayOf(x[0].date) === dayOf(m.date));
    if (g) g.push(m);
    else groups.push([m]);
  }
  return groups;
}

/**
 * Best lineup across several games at once (e.g. Premier League Saturday 16:00 with 3 games at the same time):
 * pick the games, and the optimizer uses every eligible card of those teams, official starters included.
 */
function Combos({
  upcoming,
  g,
  proj,
  auto,
  targets,
  setTarget,
  open,
  setOpen,
  mix,
}: {
  upcoming: Match[];
  g: GalleryData;
  proj: Record<string, Projection>;
  auto: Record<string, Override>;
  targets: Record<string, number>;
  setTarget: (key: string, v: number | null) => void;
  open: boolean;
  setOpen: (o: boolean) => void;
  /** Set: games of different leagues can go in the same lineup. */
  mix: boolean;
}) {
  const groups = useMemo(() => dayGroups(upcoming, mix), [upcoming, mix]);
  const firstMulti = groups.find((x) => x.length > 1) ?? groups[0] ?? [];
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const sel = picked ?? new Set(firstMulti.map((m) => m.key));
  const chosen = upcoming.filter((m) => sel.has(m.key));
  const league = chosen[0]?.league ?? firstMulti[0]?.league;
  const toggle = (m: Match) => {
    const n = new Set(sel);
    if (n.has(m.key)) n.delete(m.key);
    else {
      // Any games of the Game Week, even on different days (Nic's choice, though Sorare wants the 5 players on the
      // same day: a warning says so). A Hot Streak Pro lineup is still one league (the Set mixes leagues).
      for (const k of [...n]) {
        const x = upcoming.find((y) => y.key === k);
        if (!x || (!mix && x.league !== m.league)) n.delete(k);
      }
      n.add(m.key);
    }
    setPicked(n);
  };
  const players = useMemo(() => new Set(chosen.flatMap((m) => m.players)), [chosen]);
  const lbs = useMemo(
    () => g.leaderboards.filter((lb) => league != null && chosen.every((m) => covers(lb, m.league)) && covers(lb, league)).sort((a, b) => RARITY_ORDER.indexOf(a.rarityType) - RARITY_ORDER.indexOf(b.rarityType)),
    [g, league, chosen],
  );
  const label = `${chosen.length} partit${chosen.length === 1 ? "a" : "e"} insieme`;
  const results = useMemo(
    () => lbs.map((lb) => ({ lb, byScope: [{ scope: { key: "combo", label, players }, sols: chosen.length ? bestWithPlayers(lb, g, proj, players, TOP_N) : null }] })),
    [lbs, g, proj, players, chosen.length, label],
  );
  const playable = results.filter((r) => r.byScope[0].sols);
  const days = new Set(chosen.map((m) => dayOf(m.date))).size;
  const official = chosen.filter((m) => m.players.some((s) => auto[s])).length;
  if (upcoming.length < 2) return null;

  return (
    <article className={`mcard combo ${open ? "open" : ""}`}>
      <button className="mhead" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="league l-combo">Più partite</span>
        <span className="teams">Miglior formazione tra più partite</span>
        <span className="when">{chosen.length ? `${chosen.length} scelte` : "scegli"}</span>
      </button>
      {open && (
        <div className="mbody">
          <p className="muted small">
            {mix
              ? "Scegli le partite che vuoi della Game Week, anche di giorni e campionati diversi."
              : "Scegli le partite che vuoi della Game Week, anche di giorni diversi (stesso campionato)."}
          </p>
          {groups.map((grp) => (
            <div key={grp[0].key} className="kgroup">
              <div className="kgroup-head">
                {!mix && <span className={`league l-${grp[0].league}`}>{LEAGUE_NAME[grp[0].league] ?? grp[0].league}</span>} {dayOf(grp[0].date)}
                {grp.length > 1 && (
                  <button className="link" onClick={() => setPicked(new Set(grp.map((m) => m.key)))}>
                    scegli tutte ({grp.length})
                  </button>
                )}
              </div>
              <div className="chips">
                {grp.map((m) => (
                  <label key={m.key} className={`chip ${sel.has(m.key) ? "on" : ""}`}>
                    <input type="checkbox" checked={sel.has(m.key)} onChange={() => toggle(m)} />
                    <small>{hhmm(m.date)}</small> {mix && <small className="chip-lg">{LEAGUE_NAME[m.league] ?? m.league}</small>} {m.home.name} – {m.away.name}
                  </label>
                ))}
              </div>
            </div>
          ))}
          {days > 1 && (
            <p className="xi-note recon">
              Partite di {days} giorni diversi: su Sorare i 5 giocatori devono giocare lo stesso giorno, quindi questa formazione
              ti serve per confrontare, ma Sorare potrebbe non accettarla.
            </p>
          )}
          {chosen.length > 0 && (
            <p className={`xi-note ${official === chosen.length ? "on" : ""}`}>
              {official === chosen.length
                ? "Formazioni ufficiali uscite per tutte le partite scelte: il calcolo usa i titolari."
                : `Formazioni ufficiali uscite per ${official} partite su ${chosen.length}: per le altre il calcolo usa la probabilità di giocare.`}
            </p>
          )}
          {chosen.length > 0 && playable.length === 0 && (
            <p className="muted">Con le tue carte non riesci a fare una formazione con queste partite.</p>
          )}
          {playable.map(({ lb, byScope }) => (
            <LbBlock
              key={`${lb.slug}|${[...sel].sort().join(",")}`}
              lb={lb}
              byScope={byScope}
              g={g}
              proj={proj}
              target={targets[lb.slug]}
              setTarget={(v) => setTarget(lb.slug, v)}
            />
          ))}
        </div>
      )}
    </article>
  );
}

/** Players of a lineup not yet confirmed starters by the official XI and under 90% predicted starting chance. */
const unsureOf = (sol: Solution, proj: Record<string, Projection>) =>
  sol.picks.filter((c) => {
    const pr = proj[c.player];
    return pr && !pr.reasons[0]?.startsWith("Titolare (formazione ufficiale)") && (pr.startPct ?? 1) < 0.9;
  }).length;

const PLAN_TOP_N = 80;

type PlanOption = {
  key: string;
  day: string;
  kind: "week" | "mix" | "match" | "team";
  label: string;
  players: Set<string>;
  sol: Solution;
  mean: number;
  sd: number;
  chance: number;
};

/**
 * "Come prendo lo step": for the chosen step, every way to build the lineup in this Game Week (every game of the week,
 * even on different days; several games of the same day; one whole game; one team) ranked by the chance to reach the
 * step, then by expected points.
 */
function StepPlan({
  upcoming,
  g,
  proj,
  targets,
  setTarget,
  open,
  setOpen,
}: {
  upcoming: Match[];
  g: GalleryData;
  proj: Record<string, Projection>;
  targets: Record<string, number>;
  setTarget: (key: string, v: number | null) => void;
  open: boolean;
  setOpen: (o: boolean) => void;
}) {
  const lbs = useMemo(
    () =>
      g.leaderboards
        .filter((lb) => upcoming.some((m) => covers(lb, m.league)))
        .sort((a, b) => a.slug.localeCompare(b.slug) || RARITY_ORDER.indexOf(a.rarityType) - RARITY_ORDER.indexOf(b.rarityType)),
    [g, upcoming],
  );
  if (!lbs.length) return null;
  return (
    <article className={`mcard stepplan ${open ? "open" : ""}`}>
      <button className="mhead" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="league l-combo">Step</span>
        <span className="teams">Come prendo lo step</span>
        <span className="when">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div className="mbody">
          <p className="muted small">
            Scegli lo step: provo tutte le combinazioni della Game Week, anche tra giorni diversi, e ti metto in cima la formazione con
            più probabilità di arrivarci (a parità di probabilità, quella con più punti). Sotto trovi anche le migliori di un solo giorno.
            {lbs.some((lb) => lb.competitions.length > 1) && " Nel Set puoi mischiare campionati diversi: provo anche i mix tra Premier, LaLiga, Bundesliga, Ligue 1 e Champions League."}
          </p>
          {lbs.filter((lb) => bestWithPlayers(lb, g, proj, new Set(upcoming.filter((m) => covers(lb, m.league)).flatMap((m) => m.players)), 1)).map((lb) => (
            <PlanBlock
              key={lb.slug}
              lb={lb}
              upcoming={upcoming.filter((m) => covers(lb, m.league))}
              g={g}
              proj={proj}
              target={targets[lb.slug]}
              setTarget={(v) => setTarget(lb.slug, v)}
            />
          ))}
        </div>
      )}
    </article>
  );
}

function PlanBlock({
  lb,
  upcoming,
  g,
  proj,
  target,
  setTarget,
}: {
  lb: LeaderboardRules;
  upcoming: Match[];
  g: GalleryData;
  proj: Record<string, Projection>;
  target: number | undefined;
  setTarget: (v: number | null) => void;
}) {
  const { step, stepList, sorareStep } = useStep(lb, g, target);
  const [picked, setPicked] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const options = useMemo(() => {
    if (step == null) return [];
    const out: PlanOption[] = [];
    const seen = new Set<string>();
    const add = (key: string, day: string, kind: PlanOption["kind"], label: string, players: Set<string>) => {
      const id = [...players].sort().join("|");
      if (!players.size || seen.has(id)) return;
      seen.add(id);
      const sols = bestWithPlayers(lb, g, proj, players, kind === "week" ? TOP_N : PLAN_TOP_N);
      const styles = sols ? pickStyles(sols, proj, lb.captainBonus, g.players, step) : null;
      const st = styles && bestForStep(styles);
      // Same 5 cards as an option already listed (e.g. the whole game picks only one team): keep the first, wider one.
      const cards = st ? st.sol.picks.map((c) => c.id).sort().join("|") : "";
      if (st && seen.has(`sol:${cards}`)) return;
      seen.add(`sol:${cards}`);
      if (st) out.push({ key, day, kind, label, players, sol: st.sol, mean: st.mean, sd: st.sd, chance: st.chance });
    };
    // Set: one lineup can mix every league of the same day; Hot Streak Pro stays one league.
    const mixLeagues = lb.competitions.length > 1;
    const groups = dayGroups(upcoming, mixLeagues);
    // The best of the whole Game Week, whatever the day (Nic, 2026-12-26). First, so it wins over an equal narrower one.
    if (groups.length > 1) add("week", "", "week", "Tutta la Game Week", new Set(upcoming.flatMap((m) => m.players)));
    for (const grp of groups) {
      const day = dayOf(grp[0].date);
      const lgs = leaguesOf(grp);
      if (grp.length > 1)
        add(`mix|${grp[0].key}`, day, "mix", lgs.length > 1 ? `Mix di ${grp.length} partite (${lgs.map((l) => LEAGUE_NAME[l] ?? l).join(" + ")})` : `Mix di ${grp.length} partite`, new Set(grp.flatMap((m) => m.players)));
      if (lgs.length > 1)
        for (const lg of lgs) {
          const one = grp.filter((m) => m.league === lg);
          if (one.length > 1) add(`mix|${one[0].key}|${lg}`, day, "mix", `Mix di ${one.length} partite ${LEAGUE_NAME[lg] ?? lg}`, new Set(one.flatMap((m) => m.players)));
        }
      for (const m of grp) {
        add(`m|${m.key}`, day, "match", `${m.home.name} – ${m.away.name}`, new Set(m.players));
        for (const t of [m.home, m.away])
          add(`t|${m.key}|${t.slug}`, day, "team", `Solo ${t.name}`, new Set(m.players.filter((p) => g.players[p]?.clubSlug === t.slug)));
      }
    }
    return out.sort(byStepThenPoints);
  }, [lb, upcoming, g, proj, step]);
  const cur = options.find((o) => o.key === picked) ?? options[0];
  const pool = useMemo(
    () => (cur ? candidatesFor(lb, g.cards, g.players, proj, new Set()).filter((c) => cur.players.has(c.player)) : []),
    [lb, g, proj, cur],
  );
  // "2 Tottenham + 3 Ipswich": where the 5 players come from.
  const mixOf = (sol: Solution) => {
    const n = new Map<string, number>();
    for (const c of sol.picks) {
      const club = g.players[c.player]?.clubSlug ?? "";
      n.set(club, (n.get(club) ?? 0) + 1);
    }
    return [...n.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([club, k]) => `${k} ${g.teams?.[club]?.name ?? shortTeam(g.players[sol.picks.find((c) => g.players[c.player]?.clubSlug === club)!.player]?.clubName ?? club)}`)
      .join(" + ");
  };
  // Days the 5 players play on, in order: more than one only for the whole Game Week.
  const daysOf = (o: PlanOption) => {
    if (o.kind !== "week") return [o.day];
    const at = (slug: string) => upcoming.find((m) => m.players.includes(slug))?.date;
    const dates = o.sol.picks.map((c) => at(c.player)).filter((d): d is string => !!d).sort();
    return [...new Set(dates.map(dayOf))];
  };
  const shown = showAll ? options : options.slice(0, 5);

  return (
    <section className="lbblock">
      <div className="lbtop">
        <div>
          <span className={`rar r-${lb.rarityType}`}>{RARITY_LABEL[lb.rarityType] ?? lb.rarityType}</span>
          <span className="lbname">
            {lbTitle(lb)}
          </span>
        </div>
        <StepButtons stepList={stepList} step={step} sorareStep={sorareStep} setTarget={setTarget} />
      </div>
      {step == null && <p className="muted small">Scegli lo step qui sopra.</p>}
      {step != null && !options.length && <p className="muted">Con le tue carte non riesci a fare una formazione per questo campionato.</p>}
      {cur && (
        <>
          <ol className="planlist">
            {shown.map((o, i) => (
              <li key={o.key}>
                <button className={`${o.key === cur.key ? "on" : ""} t-${lightOf(o.chance)}`} onClick={() => setPicked(o.key)}>
                  <span className="pl-rank">{i + 1}</span>
                  <span className="pl-what">
                    <b>{o.label}</b>
                    <small>
                      {daysOf(o).join(" + ")} · {mixOf(o.sol)} · {fmt(o.mean)} punti
                    </small>
                  </span>
                  <span className="pl-pct">
                    <i />
                    {Math.round(o.chance * 100)}%
                  </span>
                </button>
              </li>
            ))}
          </ol>
          {options.length > 5 && (
            <button className="link more" onClick={() => setShowAll(!showAll)}>
              {showAll ? "Mostra meno" : `Mostra tutte (${options.length})`}
            </button>
          )}
          {daysOf(cur).length > 1 && (
            <p className="xi-note recon">
              Questi 5 giocano in {daysOf(cur).length} giorni diversi ({daysOf(cur).join(", ")}): Sorare potrebbe non accettarla. Se succede,
              scegli dalla lista una formazione di un solo giorno.
            </p>
          )}
          <Trust
            mean={cur.mean}
            sd={cur.sd}
            chance={cur.chance}
            step={step!}
            mode={lb.rarityType === "common" ? "free" : "pro"}
            unsure={unsureOf(cur.sol, proj)}
          />
          <LineupPitch sol={cur.sol} lb={lb} g={g} proj={proj} pool={pool} />
        </>
      )}
    </section>
  );
}

/** Step of a competition: the button Nic tapped, else his current step on the Sorare track; plus every step to choose from. */
function useStep(lb: LeaderboardRules, g: GalleryData, target: number | undefined) {
  const key = lb.rarityType === "common" ? "set" : leagueOfLb(lb);
  const sorareStep = g.stepTargets?.[key];
  const stepList = useMemo(() => {
    const l = g.stepLists?.[key]?.length ? g.stepLists[key] : lb.rarityType === "common" ? [] : DEFAULT_PRO_STEPS;
    return [...new Set([...l, ...(sorareStep != null ? [sorareStep] : [])])].sort((a, b) => a - b);
  }, [g.stepLists, key, lb.rarityType, sorareStep]);
  const step = target != null && stepList.includes(target) ? target : (sorareStep ?? undefined);
  return { step, stepList, sorareStep };
}

function StepButtons({
  stepList,
  step,
  sorareStep,
  setTarget,
}: {
  stepList: number[];
  step: number | undefined;
  sorareStep: number | undefined;
  setTarget: (v: number | null) => void;
}) {
  if (!stepList.length) return null;
  return (
    <div className="steps" role="group" aria-label="Step">
      <span className="steps-label">Step</span>
      {stepList.map((v) => (
        <button
          key={v}
          className={`${v === step ? "on" : ""} ${v === sorareStep ? "cur" : ""}`}
          onClick={() => setTarget(v === sorareStep ? null : v)}
          title={v === sorareStep ? "Il tuo step attuale su Sorare" : ""}
        >
          {v}
        </button>
      ))}
    </div>
  );
}

function LbBlock({
  lb,
  byScope,
  g,
  proj,
  target,
  setTarget,
}: {
  lb: LeaderboardRules;
  byScope: { scope: { key: string; label: string; players: Set<string> }; sols: Solution[] | null }[];
  g: GalleryData;
  proj: Record<string, Projection>;
  target: number | undefined;
  setTarget: (v: number | null) => void;
}) {
  const firstOk = Math.max(0, byScope.findIndex((x) => x.sols));
  const [scopeIdx, setScopeIdx] = useState(firstOk);
  const [style, setStyle] = useState<Style>("max");
  const cur = byScope[scopeIdx] ?? byScope[firstOk];
  const { step, stepList, sorareStep } = useStep(lb, g, target);
  const styles = useMemo(
    () => (cur.sols ? pickStyles(cur.sols, proj, lb.captainBonus, g.players, step) : null),
    [cur.sols, proj, lb.captainBonus, g.players, step],
  );
  const sol = styles?.[style].sol ?? null;
  // Cards that could take a slot in this lineup (same players as the chosen scope), for the closest alternatives.
  const pool = useMemo(
    () => candidatesFor(lb, g.cards, g.players, proj, new Set()).filter((c) => cur.scope.players.has(c.player)),
    [lb, g, proj, cur.scope.players],
  );

  return (
    <section className="lbblock">
      <div className="lbtop">
        <div>
          <span className={`rar r-${lb.rarityType}`}>{RARITY_LABEL[lb.rarityType] ?? lb.rarityType}</span>
          <span className="lbname">
            {lbTitle(lb)}
          </span>
        </div>
        <StepButtons stepList={stepList} step={step} sorareStep={sorareStep} setTarget={setTarget} />
      </div>

      <div className="seg">
        {byScope.map((x, i) => (
          <button
            key={x.scope.key}
            className={i === scopeIdx ? "on" : ""}
            disabled={!x.sols}
            onClick={() => {
              setScopeIdx(i);
            }}
            title={x.sols ? "" : "Carte insufficienti"}
          >
            {x.scope.label}
            <b>{x.sols ? fmt(x.sols[0].total) : "–"}</b>
          </button>
        ))}
      </div>

      {sol && (
        <>
          <div className="scoreline">
            <div className="big">
              <span className="num">{fmt(sol.total)}</span>
              <small> punti attesi</small>
            </div>
            <InfoButton />
            {styles && (
              <div className="alts styles">
                {(["max", "aggressive", "moderate"] as Style[]).map((k) => (
                  <button key={k} className={k === style ? "on" : ""} onClick={() => setStyle(k)} title={STYLE_HELP[k]}>
                    {STYLE_LABEL[k]} {fmt(styles[k].sol.total)}
                    {step != null && <small> · {Math.round(styles[k].chance * 100)}%</small>}
                  </button>
                ))}
              </div>
            )}
            {styles && (
              <p className="muted small style-help">
                {STYLE_HELP[style]}
                {style !== "max" && styles[style].sol === styles.max.sol && " Qui coincide con quella dei massimi punti."}
              </p>
            )}
          </div>
          {step != null && styles && (
            <Trust
              mean={styles[style].mean}
              sd={styles[style].sd}
              chance={styles[style].chance}
              step={step}
              mode={lb.rarityType === "common" ? "free" : "pro"}
              unsure={unsureOf(sol, proj)}
            />
          )}
          <LineupPitch sol={sol} lb={lb} g={g} proj={proj} pool={pool} />
          <details className="whybox">
            <summary>Perché questa formazione</summary>
            <ul className="why">
              {explainLineup(sol, lb, g, proj).map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
  );
}

function PlayerRow({
  p,
  pr,
  o,
  official,
  setO,
}: {
  p: PlayerInfo;
  pr: Projection | undefined;
  o: Override | undefined;
  official: boolean;
  setO: (o: Override | null) => void;
}) {
  return (
    <li className={o === "out" ? "dim" : ""}>
      <span className="role">{roleShort(p.position, p.side)}</span>
      <div className="who">
        <strong>{p.name}</strong>
        {official && <em className={`official ${o}`}>{o === "in" ? "titolare ufficiale" : "fuori (ufficiale)"}</em>}
        <div className="small muted" title={p.matchup ? `${p.matchup.opponentName} concede ${toRole(p.matchup.key)} ${signed(pctOf(p.matchup))}` : undefined}>
          {p.matchup ? `avversario ${signed(pctOf(p.matchup))}` : "avversario n.d."}
        </div>
        <div className="small muted">
          {o === "in" ? "titolare ✓" : p.injured ? `infortunato${p.injuryNote ? ` · ${p.injuryNote}` : ""}` : p.suspended ? "squalificato" : pr?.startPct != null ? `titolarità prevista ${Math.round(pr.startPct * 100)}%` : "titolarità prevista n.d."}
          {o !== "in" && !p.injured && !p.suspended && pr?.startPct != null && pr.startPct < 0.4 && " · escluso finché non esce titolare"}
        </div>
      </div>
      <span className="pts">{fmt(pr?.expected ?? 0)}</span>
      <span className="toggle">
        <button className={o === "in" ? "on in" : ""} onClick={() => setO(o === "in" ? null : "in")} aria-label="Titolare">
          ✓
        </button>
        <button className={o === "out" ? "on out" : ""} onClick={() => setO(o === "out" ? null : "out")} aria-label="Fuori">
          ✗
        </button>
      </span>
    </li>
  );
}

const DEF_ROWS: [string, string, string, string][] = [
  ["Forward-L", "Forward-C", "Forward-R", "Attacco"],
  ["Midfielder-L", "Midfielder-C", "Midfielder-R", "Centrocampo"],
  ["Defender-L", "Defender-C", "Defender-R", "Difesa"],
];

export function Defence({ d }: { d: TeamDefence | undefined }) {
  if (!d || !Object.keys(d.table).length) return null;
  const cell = (k: string) => {
    const m = d.table[k];
    if (!m) return <td key={k} className="muted">–</td>;
    const p = pctOf(m);
    return (
      <td key={k} className={p >= 8 ? "good" : p <= -8 ? "bad" : ""} title={`${m.conceded.toFixed(1)} pt di media vs ${m.baseline.toFixed(1)} del campionato, ${m.games} partite`}>
        {signed(p)}
      </td>
    );
  };
  return (
    <details className="defence">
      <summary>
        Cosa concede <b>{d.name}</b> per ruolo e fascia
      </summary>
      <div className="small muted">{defenceSummary(d)}</div>
      <table className="small">
        <thead>
          <tr>
            <th />
            <th>sx</th>
            <th>centro</th>
            <th>dx</th>
          </tr>
        </thead>
        <tbody>
          {DEF_ROWS.map(([l, c, r, label]) => (
            <tr key={label}>
              <th>{label}</th>
              {cell(l)}
              {cell(c)}
              {cell(r)}
            </tr>
          ))}
          <tr>
            <th>Portiere</th>
            <td />
            {cell("Goalkeeper")}
            <td />
          </tr>
        </tbody>
      </table>
      <div className="small muted">Verde = concede più della media del campionato (buono per i tuoi giocatori in quel ruolo).</div>
    </details>
  );
}
