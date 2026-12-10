"use client";

import { useEffect, useMemo, useState } from "react";
import { planLineups, projectAll, candidatesFor, type PlannedLineup } from "@/lib/plan";
import { solveLineup, type Candidate, type Solution } from "@/lib/optimizer";
import type { FixtureInfo, GalleryData, LeaderboardRules, Position } from "@/lib/types";
import type { HotStreakData } from "@/lib/sorare/load";
import { compareWithBest, explainLineup, roleShort } from "@/lib/explain";
import { adjustProjections, assumeStarters, type Override } from "@/lib/scoring";
import { Matches } from "./Matches";
import { InfoButton, LineupPitch, XiContext } from "./Pitch";
import { Logo } from "./Logo";
import { Login, saveUser } from "./Login";
import { Balance } from "./Balance";
import { Plan } from "./Plan";

const RARITY_LABEL: Record<string, string> = {
  limited: "Limited",
  rare: "Rare",
  super_rare: "Super Rare",
  unique: "Unique",
  common: "Gratis",
};
const RARITY_ORDER = ["unique", "super_rare", "rare", "limited", "common"];
const POS_SHORT: Record<Position, string> = { Goalkeeper: "POR", Defender: "DIF", Midfielder: "CEN", Forward: "ATT" };
const fmt = (x: number) => x.toFixed(1);
const dt = (s: string) => new Date(s).toLocaleString("it-IT", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" });

function slotLabel(slot: Position[]) {
  return slot.length > 1 ? "EXTRA" : POS_SHORT[slot[0]];
}

const LEAGUE_LABEL: Record<string, string> = {
  "laliga-es": "LaLiga",
  "premier-league-gb-eng": "Premier League",
  "bundesliga-de": "Bundesliga",
  "ligue-1-fr": "Ligue 1",
  "uefa-champions-league": "Champions League",
};
const COUNTRY_LEAGUE: Record<string, string> = {
  spain: "laliga-es",
  england: "premier-league-gb-eng",
  germany: "bundesliga-de",
  france: "ligue-1-fr",
  europe: "uefa-champions-league",
};
function leagueLabel(lb: LeaderboardRules) {
  // The Set is one lineup for all its leagues.
  if (lb.competitions.length > 1) return "Campionati misti";
  return LEAGUE_LABEL[COUNTRY_LEAGUE[/_(spain|england|germany|france|europe)_/.exec(lb.slug)?.[1] ?? "england"]];
}

/** Short Italian rules line, instead of Sorare's long English summary. */
export function lbShort(lb: LeaderboardRules) {
  const cap = `capitano +${Math.round(lb.captainBonus * 100)}%`;
  if (lb.rarityType === "common") return `${lb.slots.length} carte gratis del Set ${lb.name} · ${cap}`;
  const parts = [`${lb.slots.length} carte ${RARITY_LABEL[lb.rarityType] ?? lb.rarityType}`];
  if (lb.minInSeason > 0) parts.push(`almeno ${lb.minInSeason} In-Season`);
  if (lb.cap != null) parts.push(`tetto ${lb.cap} punti`);
  parts.push(cap);
  return parts.join(" · ");
}

export type Mode = "pro" | "free";
const isFree = (lb: LeaderboardRules) => lb.rarityType === "common";

/** Pro (Hot Streak) or free (Set) view, remembered on this device. */
function useMode() {
  const [mode, setMode] = useState<Mode>("pro");
  useEffect(() => {
    try {
      if (localStorage.getItem("hs-mode") === "free") setMode("free");
    } catch {}
  }, []);
  const set = (m: Mode) => {
    setMode(m);
    try {
      localStorage.setItem("hs-mode", m);
    } catch {}
  };
  return [mode, set] as const;
}

/** Later Game Weeks are loaded when opened (a full Sorare load for that week, cached 30 minutes). */
function useLaterWeek(slug: string | null, user: string | null) {
  const [weeks, setWeeks] = useState<Record<string, GalleryData | "error">>({});
  useEffect(() => {
    if (!slug || weeks[slug]) return;
    let stop = false;
    fetch(`/api/week?slug=${encodeURIComponent(slug)}${user ? `&u=${encodeURIComponent(user)}` : ""}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((w: GalleryData | null) => !stop && setWeeks((c) => ({ ...c, [slug]: w ?? "error" })))
      .catch(() => !stop && setWeeks((c) => ({ ...c, [slug]: "error" })));
    return () => {
      stop = true;
    };
  }, [slug, weeks, user]);
  return slug ? weeks[slug] : undefined;
}

export default function App({ data, error, notFound = null }: { data: HotStreakData | null; error: string | null; notFound?: string | null }) {
  const [slug, setSlug] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [mode, setMode] = useMode();
  const [page, setPage] = useState<"lineups" | "balance">("lineups");
  const loadedSlugs = new Set(data?.weeks.map((w) => w.fixture.slug) ?? []);
  const friend = data && data.isOwner === false ? data.userSlug : null;
  const later = useLaterWeek(slug && !loadedSlugs.has(slug) ? slug : null, friend);

  function logout() {
    saveUser(null);
    window.location.href = "/";
  }

  if (notFound != null)
    return <Login value={notFound} error={`Non trovo l'utente Sorare «${notFound}». Controlla il nome (è quello del tuo profilo Sorare).`} />;
  if (!data) {
    return (
      <main className="wrap">
        <Logo height={40} onDark={false} />
        <h1>Hot Streak · LaLiga, Premier League e Champions League</h1>
        <p className="error">Non riesco a leggere i dati da Sorare in questo momento. Riprova tra qualche minuto.</p>
        {error && <p className="muted small">{error}</p>}
        <button className="link" onClick={logout}>
          cambia utente
        </button>
      </main>
    );
  }
  const fixtures = [...data.weeks.map((w) => w.fixture), ...(data.later ?? []).filter((f) => !loadedSlugs.has(f.slug))];
  const cur = slug ?? data.weeks[0].fixture.slug;
  const g = data.weeks.find((w) => w.fixture.slug === cur) ?? (later && later !== "error" ? later : null);
  const freeLb = data.weeks.flatMap((w) => w.leaderboards).find(isFree);
  const hasFree = !!freeLb;
  const m: Mode = hasFree ? mode : "pro";

  async function refresh() {
    setRefreshing(true);
    try {
      const r = await fetch("/api/refresh", { method: "POST" });
      if (r.ok) window.location.reload();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <main className="wrap">
      <header className="hero">
        <div>
          <div className="brand">
            <Logo height={44} />
            <InfoButton />
          </div>
          <div className="eyebrow">{m === "free" ? `Sorare · Set ${freeLb?.name ?? ""} gratis` : "Sorare · Hot Streak Pro"}</div>
          <h1>{m === "free" ? "LaLiga · Premier · Bundesliga · Ligue 1 · Champions" : "LaLiga · Premier League · Champions"}</h1>
          <p className="sub">
            Galleria di {data.nickname} · aggiornata {dt(data.fetchedAt)} ·{" "}
            <button className="link" onClick={refresh} disabled={refreshing} title="Rilegge tutto da Sorare: richiede un paio di minuti">
              {refreshing ? "sto aggiornando (1–3 minuti)…" : "aggiorna dati"}
            </button>{" "}
            ·{" "}
            <button className="link" onClick={logout}>
              cambia utente
            </button>
          </p>
        </div>
      </header>

      {data.isOwner !== false && (
        <div className="seg pageseg" role="tablist">
          <button className={page === "lineups" ? "on" : ""} onClick={() => setPage("lineups")} role="tab" aria-selected={page === "lineups"}>
            Formazioni
          </button>
          <button className={page === "balance" ? "on" : ""} onClick={() => setPage("balance")} role="tab" aria-selected={page === "balance"}>
            Bilancio <small>spese · premi · ROI</small>
          </button>
        </div>
      )}

      {page === "balance" ? (
        <Balance />
      ) : (
        <>
      {hasFree && (
        <div className="seg modeseg" role="tablist">
          <button className={m === "pro" ? "on" : ""} onClick={() => setMode("pro")} role="tab" aria-selected={m === "pro"}>
            Pro <small>Hot Streak</small>
          </button>
          <button className={m === "free" ? "on" : ""} onClick={() => setMode("free")} role="tab" aria-selected={m === "free"}>
            Gratis <small>Set {freeLb?.name}</small>
          </button>
        </div>
      )}

      <GwPicker fixtures={fixtures} cur={cur} onPick={setSlug} />

      {g ? (
        <Week key={`${g.fixture.slug}-${m}`} g={g} mode={m} />
      ) : later === "error" ? (
        <p className="error">Non riesco a caricare questa Game Week da Sorare. Riprova tra qualche minuto.</p>
      ) : (
        <div className="gwloading">
          <span className="spinner" aria-hidden />
          <p>
            Carico la {fixtures.find((f) => f.slug === cur)?.name ?? "Game Week"}: le tue carte e le statistiche dei giocatori. La prima
            volta può volerci un minuto.
          </p>
        </div>
      )}
        </>
      )}

      <footer className="muted small foot">
        Solo suggerimenti: la formazione va inserita su Sorare. Come calcolo i punti: tocca la <b>i</b> in alto.
      </footer>
    </main>
  );
}

const shortDay = (s: string) =>
  new Date(s).toLocaleDateString("it-IT", { day: "numeric", month: "short", timeZone: "Europe/Rome" });
/** "1–4 dic" / "29 dic – 2 gen". */
function range(f: FixtureInfo) {
  const a = shortDay(f.startDate).split(" "), b = shortDay(f.endDate).split(" ");
  return a[1] === b[1] ? `${a[0]}–${b[0]} ${b[1]}` : `${a.join(" ")} – ${b.join(" ")}`;
}
function gwStatus(f: FixtureInfo, i: number, list: FixtureInfo[]) {
  if (f.live) return "In corso";
  const firstUpcoming = list.findIndex((x) => !x.live);
  if (i === firstUpcoming) return "Prossima";
  const days = Math.round((Date.parse(f.startDate) - Date.now()) / 86400_000);
  return days <= 1 ? "Domani" : `Tra ${days} giorni`;
}
const gwNum = (name: string) => /\d+/.exec(name)?.[0] ?? name;

/** Game Week menu: big current week with arrows, and a strip of all weeks (about a month ahead). */
function GwPicker({ fixtures, cur, onPick }: { fixtures: FixtureInfo[]; cur: string; onPick: (slug: string) => void }) {
  const i = Math.max(0, fixtures.findIndex((f) => f.slug === cur));
  const f = fixtures[i];
  useEffect(() => {
    document.getElementById(`gw-${cur}`)?.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
  }, [cur]);
  return (
    <nav className="gwpick" aria-label="Game Week">
      <div className="gwhead">
        <button className="gwarrow" disabled={i === 0} onClick={() => onPick(fixtures[i - 1].slug)} aria-label="Game Week precedente">
          ‹
        </button>
        <div className="gwcur">
          <small className={f.live ? "live" : ""}>{gwStatus(f, i, fixtures)}</small>
          <b>{f.name}</b>
          <span>{range(f)}</span>
        </div>
        <button className="gwarrow" disabled={i === fixtures.length - 1} onClick={() => onPick(fixtures[i + 1].slug)} aria-label="Game Week successiva">
          ›
        </button>
      </div>
      <div className="gwstrip">
        {fixtures.map((x, k) => (
          <button key={x.slug} id={`gw-${x.slug}`} className={`gwpill ${x.slug === cur ? "on" : ""} ${x.live ? "live" : ""}`} onClick={() => onPick(x.slug)}>
            <small>GW</small>
            <b>{gwNum(x.name)}</b>
            <span>{k === 0 && x.live ? "ora" : shortDay(x.startDate)}</span>
          </button>
        ))}
      </div>
    </nav>
  );
}

/**
 * Official starting XIs from Sorare for games kicking off in the next 3 hours, refreshed every 2 minutes.
 * Returns "in"/"out" for each of Nic's players whose team line-up is out.
 */
function useOfficialLineups(g: GalleryData) {
  const [auto, setAuto] = useState<Record<string, Override>>({});
  useEffect(() => {
    let stop = false;
    async function load() {
      const now = Date.now();
      const ids = new Set<string>();
      for (const p of Object.values(g.players))
        for (const gm of p.games) {
          const t = Date.parse(gm.date);
          if (gm.gameId && t > now - 2 * 3600_000 && t < now + 3 * 3600_000) ids.add(gm.gameId);
        }
      if (!ids.size) return;
      try {
        const res = await fetch(`/api/lineups?ids=${[...ids].join(",")}`);
        if (!res.ok) return;
        const list: { gameId: string; starters: Record<string, string[]> }[] = await res.json();
        const byGame = new Map(list.map((x) => [x.gameId, x.starters]));
        const next: Record<string, Override> = {};
        for (const p of Object.values(g.players)) {
          const gm = p.games.find((x) => x.gameId && byGame.has(x.gameId));
          const xi = gm && p.clubSlug ? byGame.get(gm.gameId!)?.[p.clubSlug] : undefined;
          if (xi) next[p.slug] = xi.includes(p.slug) ? "in" : "out";
        }
        // Only a real change updates: a new but equal object re-ran every lineup calculation every 2 minutes.
        if (!stop) setAuto((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
      } catch {}
    }
    load();
    const t = setInterval(load, 120_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [g]);
  return auto;
}

function Week({ g: full, mode }: { g: GalleryData; mode: Mode }) {
  // Only the competitions and cards of the chosen mode: Pro (Hot Streak) or free (Set, common cards).
  const g = useMemo(
    () => ({
      ...full,
      // Nic plays only Limited (Pro) and the free Set: Rare, Super Rare and Unique tracks are hidden.
      leaderboards: full.leaderboards.filter((lb) => isFree(lb) === (mode === "free") && (isFree(lb) || lb.rarityType === "limited")),
      cards: full.cards.filter((c) => (c.rarity === "common") === (mode === "free")),
    }),
    [full, mode],
  );
  // Points as if the player starts; under 40% predicted starting chance (Sorare) he is left out until the official XI.
  const base = useMemo(() => assumeStarters(projectAll(full), full.players), [full]);
  const [overrides, setOverrides] = useState<Record<string, Override>>({});
  useEffect(() => {
    try {
      setOverrides(JSON.parse(localStorage.getItem(`hs-xi-${g.fixture.slug}`) ?? "{}"));
    } catch {}
  }, [g.fixture.slug]);
  const setOverride = (slug: string, o: Override | null) =>
    setOverrides((cur) => {
      const n = { ...cur };
      if (o) n[slug] = o;
      else delete n[slug];
      try {
        localStorage.setItem(`hs-xi-${g.fixture.slug}`, JSON.stringify(n));
      } catch {}
      return n;
    });
  const auto = useOfficialLineups(full);
  // Only ✓/✗ count: the starting chance is never part of the points any more (Nic, 2026-12-03), so old typed % are ignored.
  const merged = useMemo(
    () => ({ ...auto, ...Object.fromEntries(Object.entries(overrides).filter(([, o]) => o === "in" || o === "out")) }),
    [auto, overrides],
  );
  const proj = useMemo(() => adjustProjections(base, full.players, merged), [base, full.players, merged]);

  // Hot Streak competitions playable with Nic's cards, highest rarity first (they use the scarcest cards).
  const playable = useMemo(() => {
    const out: { lb: LeaderboardRules; best: number }[] = [];
    for (const lb of g.leaderboards) {
      const c = candidatesFor(lb, g.cards, g.players, proj, new Set());
      if (c.length < lb.slots.length) continue;
      const s = solveLineup(c, { slots: lb.slots, cap: lb.cap, minInSeason: lb.minInSeason, captainBonus: lb.captainBonus }, 1);
      if (s.solutions[0]) out.push({ lb, best: s.solutions[0].total });
    }
    return out.sort(
      (a, b) =>
        RARITY_ORDER.indexOf(a.lb.rarityType) - RARITY_ORDER.indexOf(b.lb.rarityType) || b.best - a.best,
    );
  }, [g, proj]);

  const [counts, setCounts] = useState<Record<string, number>>({});
  const countOf = (slug: string) => counts[slug] ?? 1;
  const setCount = (lb: LeaderboardRules, d: number) =>
    setCounts((c) => ({ ...c, [lb.slug]: Math.max(0, Math.min(lb.teamsCap ?? 4, (c[lb.slug] ?? 1) + d)) }));

  const ordered = useMemo(
    () => playable.flatMap(({ lb }) => Array.from({ length: countOf(lb.slug) }, () => lb)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [playable, counts],
  );

  const plan = useMemo(() => {
    if (!ordered.length) return null;
    const t0 = performance.now();
    const lineups = planLineups(g, ordered, proj, 3);
    return { lineups, ms: performance.now() - t0 };
  }, [g, ordered, proj]);

  const missing = (mode === "free" ? [] : ["LaLiga", "Premier League"]).filter((name) => !g.leaderboards.some((l) => leagueLabel(l) === name));
  const [view, setView] = useState<"lineups" | "matches" | "plan">("matches");
  const canPlan = mode === "pro" && full.isOwner !== false;

  return (
    <XiContext.Provider value={{ overrides: merged, setOverride }}>
    <div className="seg viewseg">
      <button className={view === "matches" ? "on" : ""} onClick={() => setView("matches")}>Partita per partita</button>
      <button className={view === "lineups" ? "on" : ""} onClick={() => setView("lineups")}>Tutta la Game Week</button>
      {canPlan && (
        <button className={view === "plan" ? "on" : ""} onClick={() => setView("plan")}>Piano della giornata</button>
      )}
    </div>
    {view === "plan" && canPlan ? <Plan g={g} overrides={merged} /> : view === "matches" ? <Matches g={g} proj={proj} overrides={merged} auto={auto} manual={overrides} setOverride={setOverride} mode={mode} /> : (
    <div className="grid">
      <section className="card">
        <h2>Competizioni</h2>
        <p className="muted small">
          Quante formazioni fare per ogni competizione. A destra i punti attesi della migliore.
        </p>
        {missing.length > 0 && (
          <p className="muted small">In questa Game Week non c&apos;è {mode === "free" ? "il Set" : "la Hot Streak"} di {missing.join(" e ")}.</p>
        )}
        <ul className="lbs">
          {playable.map(({ lb, best }) => (
            <li key={lb.slug} className={countOf(lb.slug) > 0 ? "sel" : ""}>
              <div>
                <strong>{leagueLabel(lb)}</strong> <em className={`tag r-${lb.rarityType}`}>{RARITY_LABEL[lb.rarityType] ?? lb.rarityType}</em>
                <div className="muted small">{lbShort(lb)}</div>
              </div>
              <div className="right">
                <span className="score">{fmt(best)}</span>
                <span className="stepper">
                  <button className="icon" onClick={() => setCount(lb, -1)} aria-label="Una formazione in meno">−</button>
                  <span>{countOf(lb.slug)}</span>
                  <button className="icon" onClick={() => setCount(lb, 1)} aria-label="Una formazione in più">+</button>
                </span>
              </div>
            </li>
          ))}
          {!playable.length && <li className="muted">Con le tue carte non c&apos;è nessuna competizione giocabile in questa Game Week.</li>}
        </ul>
      </section>

      <section>
        {plan?.lineups.map((pl, i) => (
          <LineupCard key={`${pl.leaderboard.slug}-${i}`} pl={pl} data={g} proj={proj} title={`${leagueLabel(pl.leaderboard)} · ${RARITY_LABEL[pl.leaderboard.rarityType] ?? ""}`} />
        ))}
        {!plan && playable.length > 0 && <p className="muted">Aggiungi almeno una formazione.</p>}
      </section>
    </div>
    )}
    </XiContext.Provider>
  );
}

function LineupCard({
  pl,
  data,
  proj,
  title,
}: {
  pl: PlannedLineup;
  data: GalleryData;
  proj: ReturnType<typeof projectAll>;
  title: string;
}) {
  const [alt, setAlt] = useState(0);
  const lb = pl.leaderboard;
  const sols = [pl.best, ...pl.alternatives].filter((x): x is Solution => !!x);
  const sol = sols[alt] ?? null;

  return (
    <article className="card lineup">
      <header className="lhead">
        <div>
          <h3>
            {title}
          </h3>
          <div className="muted small">{lbShort(lb)}</div>
        </div>
        {sol && (
          <div className="total">
            <span>{fmt(sol.total)}</span>
            <small>punti attesi</small>
            <InfoButton />
          </div>
        )}
      </header>
      {!sol && <p className="error">{pl.error}</p>}
      {sol && (
        <>
          <div className="meta small muted">
            {lb.cap != null && (
              <span>
                Cap {fmt(sol.capUsed)} / {lb.cap} ({lb.capAverage.toUpperCase()})
              </span>
            )}
            {lb.minInSeason > 0 && (
              <span>
                In-Season {sol.inSeasonCount} / min {lb.minInSeason}
              </span>
            )}
            {!pl.stats.exact && <span className="error">ricerca troncata</span>}
          </div>
          <LineupPitch sol={sol} lb={lb} g={data} proj={proj} pool={pl.pool} />
          {sols.length > 1 && (
            <div className="tabs">
              {sols.map((s, i) => (
                <button key={i} className={i === alt ? "on" : ""} onClick={() => setAlt(i)}>
                  {i === 0 ? "Migliore" : `Alternativa ${i}`} · {fmt(s.total)}
                </button>
              ))}
            </div>
          )}
          {alt === 0 ? (
            <details className="whybox">
              <summary>Perché questa formazione</summary>
              <ul className="why">
                {explainLineup(sol, lb, data, proj).map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ul>
            </details>
          ) : (
            pl.best && (
              <div className="why small">
                <strong>Rispetto alla migliore:</strong> {compareWithBest(pl.best, sol, data)}
              </div>
            )
          )}
          <details className="details">
            <summary>Dettagli dei giocatori</summary>
          <ul className="picks">
            {sol.picks.map((c, i) => (
              <Pick
                key={c.id}
                c={c}
                slot={slotLabel(lb.slots[i])}
                role={data.players[c.player] ? roleShort(data.players[c.player].position, data.players[c.player].side) : ""}
                captain={sol.captain.id === c.id}
                captainBonus={lb.captainBonus}
                data={data}
                reasons={proj[c.player]?.reasons ?? []}
                pPlay={proj[c.player]?.pPlay ?? 0}
                bench={alt === 0 ? pl.bench[i] : []}
              />
            ))}
          </ul>
          </details>
        </>
      )}
    </article>
  );
}

function Pick({
  c,
  slot,
  role,
  captain,
  captainBonus,
  data,
  reasons,
  pPlay,
  bench,
}: {
  c: Candidate;
  slot: string;
  role: string;
  captain: boolean;
  captainBonus: number;
  data: GalleryData;
  reasons: string[];
  pPlay: number;
  bench: Candidate[];
}) {
  const p = data.players[c.player];
  const card = data.cards.find((x) => x.slug === c.id);
  const mult = c.score > 0 ? c.value / c.score : 1;
  const pts = c.value + (captain ? captainBonus * c.score : 0);
  return (
    <li className="pick">
      <span className="slot">{slot}</span>
      <div className="who">
        <div>
          <strong>{p?.name}</strong> {captain && <em className="cap">C</em>}{" "}
          <span className="muted small">
            {role} · {p?.clubName} · {card?.rarity && (RARITY_LABEL[card.rarity] ?? card.rarity)} {card?.seasonYear}
            {card?.inSeason ? " · In-Season" : ""}
          </span>
        </div>
        <div className="small reasons">{reasons.join(" · ")}</div>
        {bench.length > 0 && (
          <div className="small muted">
            In alternativa: {bench.map((b) => `${data.players[b.player]?.name} (${fmt(b.value)})`).join(", ")}
          </div>
        )}
      </div>
      <div className="nums">
        <strong>{fmt(pts)}</strong>
        <span className="small muted">
          {fmt(c.score)} × {mult.toFixed(2)} · {Math.round(pPlay * 100)}% gioca
        </span>
      </div>
    </li>
  );
}
