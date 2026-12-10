"use client";

import { useEffect, useMemo, useState } from "react";
import { allocate, planLevels, pointsAfterPro, type Allocated, type Kind } from "@/lib/allocate";
import { projectAll } from "@/lib/plan";
import { adjustProjections, assumeStarters, type Override, type Projection } from "@/lib/scoring";
import type { GalleryData, LeaderboardRules } from "@/lib/types";
import type { PlanExtras } from "@/lib/sorare/load";
import { LineupPitch } from "./Pitch";

const fmt = (x: number) => x.toFixed(1);
const pct = (x: number) => `${Math.round(x * 100)}%`;

const KIND: Record<Kind, string> = { pro: "Pro Hot Streak", inseason: "In Season", stanze: "Stanza Uncapped", classic: "Classic 7" };

function title(a: Pick<Allocated, "level">) {
  const s = a.level.lb.slug;
  const lg = /spain/.test(s) ? "LaLiga" : /england/.test(s) ? "Premier League" : /europe/.test(s) ? "Champions League" : "";
  if (a.level.kind === "stanze") return "Stanza Uncapped · tutti i campionati";
  if (a.level.kind === "classic") return /champions_limited$/.test(s) ? "Classic 7 · Champion (5 grandi campionati)" : "Classic 7 · All Star (tutti i campionati)";
  return `${KIND[a.level.kind]} · ${lg}`;
}

function rules(lb: LeaderboardRules) {
  const parts = [`${lb.slots.length} Limited`];
  if (lb.minInSeason > 0) parts.push(`almeno ${lb.minInSeason} In-Season`);
  if (lb.cap != null) parts.push(`tetto ${lb.cap}`);
  parts.push(`capitano +${Math.round(lb.captainBonus * 100)}%`);
  if (lb.useSeasonBonus || lb.useXpBonus) parts.push("bonus carte");
  return parts.join(" · ");
}

/** Nic's extra competitions and Limited cards of the other leagues, read when the plan is opened. */
function useExtras(slug: string) {
  const [x, setX] = useState<PlanExtras | "error" | null>(null);
  useEffect(() => {
    let stop = false;
    setX(null);
    fetch(`/api/plan?slug=${encodeURIComponent(slug)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: PlanExtras) => !stop && setX(d))
      .catch(() => !stop && setX("error"));
    return () => {
      stop = true;
    };
  }, [slug]);
  return x;
}

/**
 * "Piano della giornata": every Limited card in one competition only, in Nic's order (Pro Hot Streak, In Season,
 * Stanze, Classic). Each competition shows its lineup, and what it loses because better cards went to the ones before.
 */
export function Plan({ g, overrides }: { g: GalleryData; overrides: Record<string, Override> }) {
  const extras = useExtras(g.fixture.slug);
  const data = useMemo<GalleryData | null>(() => {
    if (!extras || extras === "error") return null;
    const seen = new Set<string>();
    const cards = [...g.cards.filter((c) => c.rarity === "limited"), ...extras.cards].filter((c) => !seen.has(c.slug) && !!seen.add(c.slug));
    return { ...g, cards, players: { ...extras.players, ...g.players } };
  }, [g, extras]);
  const proj = useMemo<Record<string, Projection> | null>(
    () => (data ? adjustProjections(assumeStarters(projectAll(data), data.players), data.players, overrides) : null),
    [data, overrides],
  );
  const result = useMemo(() => {
    if (!data || !proj || extras === "error" || !extras) return null;
    const pro = g.leaderboards.filter((lb) => lb.rarityType === "limited" && lb.rarities.includes("limited"));
    const levels = planLevels(data, pro, extras.leaderboards);
    const t0 = performance.now();
    const all = allocate(levels, data, proj, true);
    // Competitions with no playable lineup even with every card (no games left for them this Game Week): listed apart.
    const skip = all.filter((a) => a.alone == null).map((a) => a.level);
    const play = levels.filter((lv) => !skip.includes(lv));
    const smart = allocate(play, data, proj, true);
    const plain = allocate(play, data, proj, false);
    return { smart, skipped: skip, gain: pointsAfterPro(smart) - pointsAfterPro(plain), ms: performance.now() - t0 };
  }, [data, proj, g.leaderboards, extras]);

  if (extras === "error") return <p className="error">Non riesco a leggere da Sorare le altre competizioni. Riprova tra qualche minuto.</p>;
  if (!result || !data || !proj)
    return (
      <div className="gwloading">
        <span className="spinner" aria-hidden />
        <p>Leggo In Season, Stanze e Classic e le tue Limited degli altri campionati. La prima volta può volerci un minuto.</p>
      </div>
    );

  const total = pointsAfterPro(result.smart);
  return (
    <div className="plan">
      <section className="card plansum">
        <h2>Piano della giornata</h2>
        <p className="muted small">
          Ogni carta Limited in una sola competizione, nel tuo ordine: Pro Hot Streak, In Season, Stanza, Classic. Le carte usate da una
          competizione non tornano nelle successive.
        </p>
        <ol className="alloclist">
          {result.smart.map((a, i) => (
            <li key={a.level.lb.slug + i}>
              <a href={`#plan-${i}`}>{title(a)}</a>
              <span>
                {!a.sol
                  ? "carte finite"
                  : a.level.kind === "pro"
                    ? `${pct(a.chance ?? 0)} step ${a.level.target ?? ""}`
                    : `${fmt(a.mean ?? 0)} pt`}
              </span>
            </li>
          ))}
        </ol>
        {result.skipped.length > 0 && (
          <p className="muted small">Senza partite giocabili in questa Game Week: {result.skipped.map((level) => title({ level })).join(", ")}.</p>
        )}
        <p className="small">
          Dopo la Pro: <b>{fmt(total)}</b> punti previsti in totale.
          {result.gain >= 0.5 ? (
            <>
              {" "}
              Scegliendo bene tra formazioni quasi uguali guadagni <b className="pos">+{fmt(result.gain)} punti</b> rispetto a riempirle
              una per una, senza perdere niente nella competizione prima.
            </>
          ) : (
            <> Riempirle una per una dà lo stesso risultato: nessuno scambio utile.</>
          )}
        </p>
      </section>

      {result.smart.map((a, i) => (
        <article className="card lineup" id={`plan-${i}`} key={a.level.lb.slug + i}>
          <header className="lhead">
            <div>
              <h3>
                {i + 1}. {title(a)}
              </h3>
              <div className="muted small">
                {rules(a.level.lb)}
                {a.day ? ` · partite di ${a.day}` : ""}
              </div>
            </div>
            {a.sol && (
              <div className="total">
                <span>{fmt(a.mean ?? a.sol.total)}</span>
                <small>punti attesi</small>
              </div>
            )}
          </header>
          {!a.sol ? (
            <p className="muted">Non restano carte sufficienti per questa competizione.</p>
          ) : (
            <>
              <div className="meta small muted">
                {a.level.kind === "pro" && a.chance != null && (
                  <span>
                    Probabilità step {a.level.target ?? "?"}: <b>{pct(a.chance)}</b>
                  </span>
                )}
                {a.alone != null && a.mean != null && i > 0 && (
                  <span>
                    {a.alone - a.mean > 0.5
                      ? `Con tutte le carte farebbe ${fmt(a.alone)}: ${fmt(a.alone - a.mean)} punti in meno perché le migliori sono nelle competizioni prima`
                      : "Nessun punto perso per le competizioni prima"}
                  </span>
                )}
              </div>
              <LineupPitch sol={a.sol} lb={a.level.lb} g={data} proj={proj} pool={a.pool} />
            </>
          )}
        </article>
      ))}
      <p className="muted small">Calcolato in {Math.round(result.ms)} ms. Le Stanze e le Classic non hanno step: lì contano i punti.</p>
    </div>
  );
}
