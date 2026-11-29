"use client";

import { useEffect, useMemo, useState } from "react";
import { planLineups, projectAll, candidatesFor, type PlannedLineup } from "@/lib/plan";
import { solveLineup, type Candidate, type Solution } from "@/lib/optimizer";
import type { GalleryData, LeaderboardRules, Position } from "@/lib/types";

const RARITY_LABEL: Record<string, string> = {
  limited: "Limited",
  rare: "Rare",
  super_rare: "Super Rare",
  unique: "Unique",
};
const POS_SHORT: Record<Position, string> = { Goalkeeper: "POR", Defender: "DIF", Midfielder: "CEN", Forward: "ATT" };
const fmt = (x: number) => x.toFixed(1);

function slotLabel(slot: Position[]) {
  return slot.length > 1 ? "EXTRA" : POS_SHORT[slot[0]];
}

function readLocal(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeLocal(key: string, v: string) {
  try {
    localStorage.setItem(key, v);
  } catch {}
}

export default function Home() {
  const [user, setUser] = useState("");
  const [rarities, setRarities] = useState<string[]>(["limited", "rare", "super_rare", "unique"]);
  const [data, setData] = useState<GalleryData | null>(null);
  const [progress, setProgress] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    setUser(readLocal("sorare-user") ?? "");
  }, []);

  async function load(fresh = false) {
    if (!user.trim()) return;
    writeLocal("sorare-user", user.trim());
    setLoading(true);
    setError(null);
    setProgress([]);
    try {
      const qs = new URLSearchParams({ user: user.trim(), rarities: rarities.join(","), fresh: fresh ? "1" : "0" });
      const res = await fetch(`/api/gallery?${qs}`);
      if (!res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          const msg = JSON.parse(line);
          if (msg.type === "progress") setProgress((p) => [...p, msg.message]);
          if (msg.type === "error") throw new Error(msg.message);
          if (msg.type === "data") {
            setData(msg.data);
            setSelected([]);
          }
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  // Projections are computed once per player and shared by every competition.
  const proj = useMemo(() => (data ? projectAll(data) : null), [data]);

  // Standalone best score per competition (no card sharing) to rank and pre-select them.
  const standalone = useMemo(() => {
    if (!data || !proj) return new Map<string, number>();
    const m = new Map<string, number>();
    for (const lb of data.leaderboards) {
      const c = candidatesFor(lb, data.cards, data.players, proj, new Set());
      if (c.length < lb.slots.length) continue;
      const s = solveLineup(c, { slots: lb.slots, cap: lb.cap, minInSeason: lb.minInSeason, captainBonus: lb.captainBonus }, 1);
      if (s.solutions[0]) m.set(lb.slug, s.solutions[0].total);
    }
    return m;
  }, [data, proj]);

  useEffect(() => {
    if (!data || selected.length || !standalone.size) return;
    // Default: best competition for each rarity the user can play.
    const byRarity = new Map<string, LeaderboardRules>();
    for (const lb of data.leaderboards) {
      const v = standalone.get(lb.slug);
      if (v == null) continue;
      const cur = byRarity.get(lb.rarityType);
      if (!cur || v > (standalone.get(cur.slug) ?? 0)) byRarity.set(lb.rarityType, lb);
    }
    const order = ["unique", "super_rare", "rare", "limited"];
    setSelected(
      [...byRarity.values()].sort((a, b) => order.indexOf(a.rarityType) - order.indexOf(b.rarityType)).map((l) => l.slug),
    );
  }, [data, standalone, selected.length]);

  const ordered = useMemo(
    () => selected.map((s) => data?.leaderboards.find((l) => l.slug === s)).filter((x): x is LeaderboardRules => !!x),
    [selected, data],
  );

  const plan = useMemo(() => {
    if (!data || !proj || !ordered.length) return null;
    const t0 = performance.now();
    const lineups = planLineups(data, ordered, proj, 3);
    return { lineups, ms: performance.now() - t0 };
  }, [data, proj, ordered]);

  const playable = useMemo(() => {
    if (!data) return [];
    const q = filter.toLowerCase();
    return data.leaderboards
      .filter((l) => standalone.has(l.slug))
      .filter((l) => !q || `${l.name} ${l.summary} ${l.rarityType}`.toLowerCase().includes(q))
      .sort((a, b) => (standalone.get(b.slug) ?? 0) - (standalone.get(a.slug) ?? 0));
  }, [data, standalone, filter]);

  const toggle = (slug: string) =>
    setSelected((s) => (s.includes(slug) ? s.filter((x) => x !== slug) : [...s, slug]));
  const move = (slug: string, d: number) =>
    setSelected((s) => {
      const i = s.indexOf(slug);
      const j = i + d;
      if (i < 0 || j < 0 || j >= s.length) return s;
      const n = [...s];
      [n[i], n[j]] = [n[j], n[i]];
      return n;
    });

  return (
    <main className="wrap">
      <header className="top">
        <h1>Sorare Lineup Builder</h1>
        <p className="muted">Suggerisce le formazioni migliori dalla tua galleria per la prossima Game Week.</p>
      </header>

      <section className="card">
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            load();
          }}
        >
          <input
            className="input"
            placeholder="Username Sorare (es. nic.cariglia)"
            value={user}
            onChange={(e) => setUser(e.target.value)}
          />
          <button className="btn" disabled={loading || !user.trim()}>
            {loading ? "Carico…" : "Carica galleria"}
          </button>
        </form>
        <div className="row chips">
          {Object.entries(RARITY_LABEL).map(([r, label]) => (
            <label key={r} className={`chip r-${r} ${rarities.includes(r) ? "on" : ""}`}>
              <input
                type="checkbox"
                checked={rarities.includes(r)}
                onChange={() => setRarities((x) => (x.includes(r) ? x.filter((y) => y !== r) : [...x, r]))}
              />
              {label}
            </label>
          ))}
        </div>
        {loading && (
          <ul className="progress">
            {progress.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        )}
        {error && <p className="error">{error}</p>}
        {data && !loading && (
          <p className="muted small">
            {data.nickname} · {data.fixture.name} ({new Date(data.fixture.startDate).toLocaleString("it-IT", { dateStyle: "medium", timeStyle: "short" })}
            {" → "}
            {new Date(data.fixture.endDate).toLocaleDateString("it-IT")}) · {data.cards.length} carte di giocatori che giocano in questa GW · {data.apiCalls} chiamate API
            {!data.usedApiKey && data.apiCalls > 0 && " · senza API key (lento: imposta SORARE_API_KEY)"} ·{" "}
            <button className="link" onClick={() => load(true)}>
              aggiorna
            </button>
          </p>
        )}
      </section>

      {data && (
        <div className="grid">
          <section className="card">
            <h2>Competizioni</h2>
            <p className="muted small">
              Spunta le competizioni in ordine di priorità: ogni carta viene usata in una sola formazione. Il numero è il punteggio
              atteso della formazione migliore se fosse l&apos;unica.
            </p>
            <input className="input" placeholder="Filtra (es. cap, rare, serie a)" value={filter} onChange={(e) => setFilter(e.target.value)} />
            {selected.length > 0 && (
              <ol className="order">
                {ordered.map((l, i) => (
                  <li key={l.slug}>
                    <span>
                      {i + 1}. {l.name} <em className={`tag r-${l.rarityType}`}>{RARITY_LABEL[l.rarityType] ?? l.rarityType}</em>
                    </span>
                    <span className="actions">
                      <button className="icon" onClick={() => move(l.slug, -1)} aria-label="Su">↑</button>
                      <button className="icon" onClick={() => move(l.slug, 1)} aria-label="Giù">↓</button>
                      <button className="icon" onClick={() => toggle(l.slug)} aria-label="Rimuovi">×</button>
                    </span>
                  </li>
                ))}
              </ol>
            )}
            <ul className="lbs">
              {playable.map((l) => (
                <li key={l.slug} className={selected.includes(l.slug) ? "sel" : ""} onClick={() => toggle(l.slug)}>
                  <div>
                    <strong>{l.name}</strong> <em className={`tag r-${l.rarityType}`}>{RARITY_LABEL[l.rarityType] ?? l.rarityType}</em>
                    <div className="muted small">{l.summary}</div>
                  </div>
                  <span className="score">{fmt(standalone.get(l.slug) ?? 0)}</span>
                </li>
              ))}
              {!playable.length && <li className="muted">Nessuna competizione giocabile con queste carte.</li>}
            </ul>
          </section>

          <section>
            {plan && (
              <p className="muted small">
                {plan.lineups.length} formazioni calcolate in {plan.ms.toFixed(0)} ms (ottimo esatto per ciascuna, in ordine di priorità).
              </p>
            )}
            {plan?.lineups.map((pl) => <LineupCard key={pl.leaderboard.slug} pl={pl} data={data} proj={proj!} />)}
            {!plan && <p className="muted">Seleziona almeno una competizione.</p>}
          </section>
        </div>
      )}

      <footer className="muted small foot">
        Stima: probabilità di giocare × punteggio atteso (proiezione Sorare se disponibile, altrimenti forma L5/L15) × fattore
        partita (casa/trasferta, classifica). Moltiplicata per i bonus della carta validi in quella competizione, più il bonus
        capitano. Solo suggerimenti: la formazione va inserita su Sorare.
      </footer>
    </main>
  );
}

function LineupCard({
  pl,
  data,
  proj,
}: {
  pl: PlannedLineup;
  data: GalleryData;
  proj: ReturnType<typeof projectAll>;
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
            {lb.name} <em className={`tag r-${lb.rarityType}`}>{RARITY_LABEL[lb.rarityType] ?? lb.rarityType}</em>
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
          <ul className="picks">
            {sol.picks.map((c, i) => (
              <Pick
                key={c.id}
                c={c}
                slot={slotLabel(lb.slots[i])}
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
  captain,
  captainBonus,
  data,
  reasons,
  pPlay,
  bench,
}: {
  c: Candidate;
  slot: string;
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
            {p?.clubName} · {card?.rarity && (RARITY_LABEL[card.rarity] ?? card.rarity)} {card?.seasonYear}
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
