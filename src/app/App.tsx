"use client";

import { useEffect, useMemo, useState } from "react";
import { planLineups, projectAll, candidatesFor, type PlannedLineup } from "@/lib/plan";
import { solveLineup, type Candidate, type Solution } from "@/lib/optimizer";
import type { GalleryData, LeaderboardRules, Position } from "@/lib/types";
import type { HotStreakData } from "@/lib/sorare/load";
import { compareWithBest, explainLineup, roleShort } from "@/lib/explain";
import { adjustProjections, type Override } from "@/lib/scoring";
import { Matches } from "./Matches";
import { InfoButton, LineupPitch } from "./Pitch";
import { Logo } from "./Logo";

const RARITY_LABEL: Record<string, string> = {
  limited: "Limited",
  rare: "Rare",
  super_rare: "Super Rare",
  unique: "Unique",
};
const RARITY_ORDER = ["unique", "super_rare", "rare", "limited"];
const POS_SHORT: Record<Position, string> = { Goalkeeper: "POR", Defender: "DIF", Midfielder: "CEN", Forward: "ATT" };
const fmt = (x: number) => x.toFixed(1);
const dt = (s: string) => new Date(s).toLocaleString("it-IT", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" });

function slotLabel(slot: Position[]) {
  return slot.length > 1 ? "EXTRA" : POS_SHORT[slot[0]];
}

function leagueLabel(lb: LeaderboardRules) {
  return lb.slug.includes("_spain_") ? "LaLiga" : "Premier League";
}

export default function App({ data, error }: { data: HotStreakData | null; error: string | null }) {
  const [week, setWeek] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  if (!data) {
    return (
      <main className="wrap">
        <Logo height={40} onDark={false} />
        <h1>Hot Streak · LaLiga e Premier League</h1>
        <p className="error">Non riesco a leggere i dati da Sorare in questo momento. Riprova tra qualche minuto.</p>
        {error && <p className="muted small">{error}</p>}
      </main>
    );
  }
  const g = data.weeks[week] ?? data.weeks[0];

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
          <div className="eyebrow">Sorare · Hot Streak</div>
          <h1>LaLiga & Premier League</h1>
          <p className="sub">
            Galleria di {data.nickname} · aggiornata {dt(data.fetchedAt)} ·{" "}
            <button className="link" onClick={refresh} disabled={refreshing} title="Rilegge tutto da Sorare: richiede un paio di minuti">
              {refreshing ? "sto aggiornando (1–3 minuti)…" : "aggiorna dati"}
            </button>
          </p>
        </div>
      </header>

      <nav className="weeks">
        {data.weeks.map((w, i) => (
          <button key={w.fixture.slug} className={i === week ? "on" : ""} onClick={() => setWeek(i)}>
            <b>{w.fixture.name}</b>
            <span>{w.fixture.live ? "in corso · partite ancora da giocare" : `chiude ${dt(w.fixture.startDate)}`}</span>
          </button>
        ))}
      </nav>

      <Week key={g.fixture.slug} g={g} />

      <footer className="muted small foot">
        Stima: probabilità di giocare × punteggio atteso (proiezione Sorare se disponibile, altrimenti forma L5/L15) × fattore
        partita (casa/trasferta e quanto l&apos;avversario concede a quel ruolo e a quella fascia nelle ultime partite di campionato). Moltiplicata per i bonus della carta validi in quella competizione, più il bonus
        capitano. Ogni carta è usata in una sola formazione. Solo suggerimenti: la formazione va inserita su Sorare.
      </footer>
    </main>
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
        if (!stop) setAuto(next);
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

function Week({ g }: { g: GalleryData }) {
  const base = useMemo(() => projectAll(g), [g]);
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
  const auto = useOfficialLineups(g);
  const merged = useMemo(() => ({ ...auto, ...overrides }), [auto, overrides]);
  const proj = useMemo(() => adjustProjections(base, g.players, merged), [base, g.players, merged]);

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

  const missing = ["LaLiga", "Premier League"].filter(
    (name) => !g.leaderboards.some((l) => leagueLabel(l) === name && !l.slug.includes("_arena_")),
  );
  const [view, setView] = useState<"lineups" | "matches">("matches");

  return (
    <>
    <div className="seg viewseg">
      <button className={view === "matches" ? "on" : ""} onClick={() => setView("matches")}>Partita per partita</button>
      <button className={view === "lineups" ? "on" : ""} onClick={() => setView("lineups")}>Tutta la Game Week</button>
    </div>
    {view === "matches" ? <Matches g={g} proj={proj} overrides={merged} auto={auto} manual={overrides} setOverride={setOverride} /> : (
    <div className="grid">
      <section className="card">
        <h2>Competizioni</h2>
        <p className="muted small">
          Scegli quante formazioni fare per ogni Hot Streak. Il numero a destra è il punteggio atteso della migliore.
        </p>
        {missing.length > 0 && (
          <p className="muted small">In questa Game Week non c&apos;è la Hot Streak di {missing.join(" e ")}.</p>
        )}
        <ul className="lbs">
          {playable.map(({ lb, best }) => (
            <li key={lb.slug} className={countOf(lb.slug) > 0 ? "sel" : ""}>
              <div>
                <strong>{leagueLabel(lb)}{lb.slug.includes("_arena_") ? ` · Arena ${lb.name}` : ""}</strong> <em className={`tag r-${lb.rarityType}`}>{RARITY_LABEL[lb.rarityType] ?? lb.rarityType}</em>
                <div className="muted small">{lb.summary}</div>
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
          {!playable.length && <li className="muted">Nessuna Hot Streak giocabile con le tue carte in questa Game Week.</li>}
        </ul>
      </section>

      <section>
        {plan && (
          <p className="muted small">
            {plan.lineups.length} formazioni calcolate in {plan.ms.toFixed(0)} ms.
          </p>
        )}
        {plan?.lineups.map((pl, i) => (
          <LineupCard key={`${pl.leaderboard.slug}-${i}`} pl={pl} data={g} proj={proj} title={`${leagueLabel(pl.leaderboard)} · ${RARITY_LABEL[pl.leaderboard.rarityType] ?? ""}`} />
        ))}
        {!plan && playable.length > 0 && <p className="muted">Aggiungi almeno una formazione.</p>}
      </section>
    </div>
    )}
    </>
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
          <div className="muted small">{lb.summary}</div>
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
            <span>Capitano +{Math.round(lb.captainBonus * 100)}%</span>
            {!pl.stats.exact && <span className="error">ricerca troncata</span>}
          </div>
          <LineupPitch sol={sol} lb={lb} g={data} proj={proj} />
          {sols.length > 1 && (
            <div className="tabs">
              {sols.map((s, i) => (
                <button key={i} className={i === alt ? "on" : ""} onClick={() => setAlt(i)}>
                  {i === 0 ? "Migliore" : `Alternativa ${i}`} · {fmt(s.total)}
                </button>
              ))}
            </div>
          )}
          <div className="why small">
            {alt === 0 ? (
              <>
                <strong>Perché questa formazione</strong>
                <ul>
                  {explainLineup(sol, lb, data, proj).map((t, i) => (
                    <li key={i}>{t}</li>
                  ))}
                </ul>
              </>
            ) : (
              pl.best && <><strong>Rispetto alla migliore:</strong> {compareWithBest(pl.best, sol, data)}</>
            )}
          </div>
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
