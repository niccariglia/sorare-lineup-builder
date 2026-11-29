"use client";

import { useMemo, useState } from "react";
import { planLineups, projectAll, candidatesFor, type PlannedLineup } from "@/lib/plan";
import { solveLineup, type Candidate, type Solution } from "@/lib/optimizer";
import type { GalleryData, LeaderboardRules, Position, TeamDefence } from "@/lib/types";
import type { HotStreakData } from "@/lib/sorare/load";
import { compareWithBest, defenceSummary, explainLineup, pctOf, roleShort, signed } from "@/lib/explain";
import { ROLE_LABEL } from "@/lib/sorare/matchups";
import type { Projection } from "@/lib/scoring";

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
      <header className="top">
        <h1>Hot Streak · LaLiga e Premier League</h1>
        <p className="muted small">
          Galleria di {data.nickname} · dati aggiornati {dt(data.fetchedAt)} ·{" "}
          <button className="link" onClick={refresh} disabled={refreshing} title="Rilegge tutto da Sorare: richiede un paio di minuti">
            {refreshing ? "sto aggiornando (1–3 minuti)…" : "aggiorna dati"}
          </button>
        </p>
      </header>

      <div className="tabs big">
        {data.weeks.map((w, i) => (
          <button key={w.fixture.slug} className={i === week ? "on" : ""} onClick={() => setWeek(i)}>
            {w.fixture.name} · chiude {dt(w.fixture.startDate)}
          </button>
        ))}
      </div>

      <Week key={g.fixture.slug} g={g} />

      <footer className="muted small foot">
        Stima: probabilità di giocare × punteggio atteso (proiezione Sorare se disponibile, altrimenti forma L5/L15) × fattore
        partita (casa/trasferta e quanto l&apos;avversario concede a quel ruolo e a quella fascia nelle ultime partite di campionato). Moltiplicata per i bonus della carta validi in quella competizione, più il bonus
        capitano. Ogni carta è usata in una sola formazione. Solo suggerimenti: la formazione va inserita su Sorare.
      </footer>
    </main>
  );
}

function Week({ g }: { g: GalleryData }) {
  const proj = useMemo(() => projectAll(g), [g]);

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

  const missing = ["LaLiga", "Premier League"].filter((name) => !g.leaderboards.some((l) => leagueLabel(l) === name));
  const [view, setView] = useState<"lineups" | "matches">("lineups");

  return (
    <>
    <div className="tabs">
      <button className={view === "lineups" ? "on" : ""} onClick={() => setView("lineups")}>Formazioni consigliate</button>
      <button className={view === "matches" ? "on" : ""} onClick={() => setView("matches")}>Partita per partita</button>
    </div>
    {view === "matches" ? <Matches g={g} proj={proj} /> : (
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
                <strong>{leagueLabel(lb)}</strong> <em className={`tag r-${lb.rarityType}`}>{RARITY_LABEL[lb.rarityType] ?? lb.rarityType}</em>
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

interface MatchRow {
  key: string;
  date: string;
  home: { slug: string; name: string };
  away: { slug: string; name: string };
  players: string[];
}

/** Every game of the week where Nic has cards, with players' expected scores and what each defence concedes. */
function Matches({ g, proj }: { g: GalleryData; proj: Record<string, Projection> }) {
  const matches = useMemo(() => {
    const map = new Map<string, MatchRow>();
    for (const p of Object.values(g.players)) {
      if (!g.cards.some((c) => c.playerSlug === p.slug)) continue;
      for (const gm of p.games) {
        const me = { slug: p.clubSlug ?? "", name: p.clubName ?? "" };
        const opp = { slug: gm.opponentSlug, name: gm.opponentName };
        const [home, away] = gm.home ? [me, opp] : [opp, me];
        const key = `${gm.date}|${home.slug}|${away.slug}`;
        const row = map.get(key) ?? { key, date: gm.date, home, away, players: [] };
        row.players.push(p.slug);
        map.set(key, row);
      }
    }
    return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
  }, [g]);
  const [open, setOpen] = useState<string | null>(null);

  if (!matches.length) return <p className="muted">Nessuna partita con i tuoi giocatori in questa Game Week.</p>;
  return (
    <div className="matches">
      <p className="muted small">
        Apri una partita per vedere i tuoi giocatori, il punteggio atteso e quanto concede l&apos;avversario a ogni ruolo e fascia
        (media delle ultime partite di campionato, confrontata con la media del campionato).
      </p>
      {matches.map((m) => (
        <article key={m.key} className="card match">
          <button className="matchhead" onClick={() => setOpen(open === m.key ? null : m.key)} aria-expanded={open === m.key}>
            <strong>{m.home.name} – {m.away.name}</strong>
            <span className="muted small">{dt(m.date)} · {m.players.length} tuoi giocatori</span>
          </button>
          {open === m.key && (
            <div className="sides">
              {[m.home, m.away].map((team) => {
                const opp = team.slug === m.home.slug ? m.away : m.home;
                const mine = m.players
                  .map((s) => g.players[s])
                  .filter((p) => p.clubSlug === team.slug)
                  .sort((a, b) => (proj[b.slug]?.expected ?? 0) - (proj[a.slug]?.expected ?? 0));
                return (
                  <section key={team.slug}>
                    <h3>{team.name}</h3>
                    {mine.length ? (
                      <ul className="mplayers">
                        {mine.map((p) => {
                          const pr = proj[p.slug];
                          return (
                            <li key={p.slug}>
                              <span className="slot">{roleShort(p.position, p.side)}</span>
                              <div className="who">
                                <strong>{p.name}</strong>
                                <div className="small muted">
                                  {p.matchup
                                    ? `${opp.name} concede ai ${ROLE_LABEL[p.matchup.key]} ${p.matchup.conceded.toFixed(1)} pt (${signed(pctOf(p.matchup))})`
                                    : "Dati avversario non disponibili"}
                                  {" · "}
                                  {Math.round((pr?.pPlay ?? 0) * 100)}% gioca
                                </div>
                              </div>
                              <div className="nums"><strong>{fmt(pr?.expected ?? 0)}</strong><span className="small muted">attesi</span></div>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p className="muted small">Nessuna tua carta.</p>
                    )}
                    <Defence d={g.defences[opp.slug]} />
                  </section>
                );
              })}
            </div>
          )}
        </article>
      ))}
    </div>
  );
}

const DEF_ROWS: [string, string, string, string][] = [
  ["Forward-L", "Forward-C", "Forward-R", "Attacco"],
  ["Midfielder-L", "Midfielder-C", "Midfielder-R", "Centrocampo"],
  ["Defender-L", "Defender-C", "Defender-R", "Difesa"],
];

/** Grid of what a team concedes to the opposing roles, laid out like the pitch (sx / centro / dx). */
function Defence({ d }: { d: TeamDefence | undefined }) {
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
    <div className="defence">
      <div className="small"><strong>Cosa concede {d.name}</strong> a ogni ruolo</div>
      <div className="small muted">{defenceSummary(d)}</div>
      <table className="small">
        <thead><tr><th /><th>sx</th><th>centro</th><th>dx</th></tr></thead>
        <tbody>
          {DEF_ROWS.map(([l, c, r, label]) => (
            <tr key={label}><th>{label}</th>{cell(l)}{cell(c)}{cell(r)}</tr>
          ))}
          <tr><th>Portiere</th><td /> {cell("Goalkeeper")}<td /></tr>
        </tbody>
      </table>
      <div className="small muted">Verde = concede più della media (buono per i tuoi giocatori in quel ruolo).</div>
    </div>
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
