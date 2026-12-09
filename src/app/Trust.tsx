"use client";

import { useEffect, useState } from "react";
import { STEP_SHIFT } from "@/lib/hit";
import { actualTotal } from "@/lib/snapshot";
import type { PlayedGame } from "./api/played/route";

/** 8 times out of 10 a lineup ends inside mean ± 1.28 spreads. */
const Z80 = 1.2816;
const r0 = (x: number) => Math.round(x);

export type Light = "go" | "risky" | "no";
export function lightOf(chance: number): Light {
  return chance >= 0.6 ? "go" : chance >= 0.35 ? "risky" : "no";
}
const LIGHT_LABEL: Record<Light, string> = { go: "Giocala", risky: "Rischiosa", no: "Lascia stare" };

function reason(mean: number, step: number, light: Light): string {
  const gap = mean - step;
  if (gap >= 0) {
    if (light === "go") return `Sei sopra lo step di ${r0(gap)} punti: per mancarlo dovrebbero andare male più giocatori insieme.`;
    return `Sei appena sopra lo step (+${r0(gap)}): basta un giocatore sotto tono per mancarlo.`;
  }
  if (light === "no") return `Ti mancano ${r0(-gap)} punti: servirebbe una giornata eccezionale di quasi tutti.`;
  if (light === "risky") return `Ti mancano ${r0(-gap)} punti: serve che un paio di giocatori vadano sopra la loro media.`;
  return `Ti mancano ${r0(-gap)} punti, ma la formazione ha tanti giocatori che possono esplodere.`;
}

/** Recent games of one mode: how far the real total of the suggested lineup ended from the prediction. */
let playedOnce: Promise<PlayedGame[] | null> | null = null;
function useTrackRecord(mode: "pro" | "free") {
  const [rec, setRec] = useState<{ n: number; above: number; avgGap: number } | null>(null);
  useEffect(() => {
    playedOnce ??= fetch("/api/played")
      .then((r) => (r.ok ? (r.json() as Promise<PlayedGame[]>) : null))
      .catch(() => null);
    let stop = false;
    playedOnce.then((games) => {
      if (stop || !games) return;
      const rows = games.flatMap((g) => {
        const c = g.snapshot.comps.find((x) => x.mode === mode);
        if (!c || !g.result || !c.lineups[0]) return [];
        const l = c.lineups[0];
        return [{ pv: l.total, ef: actualTotal(l, c.captainBonus, g.result.scores) }];
      });
      if (rows.length) {
        setRec({
          n: rows.length,
          above: rows.filter((r) => r.ef >= r.pv).length,
          avgGap: rows.reduce((a, r) => a + (r.ef - r.pv), 0) / rows.length,
        });
      }
    });
    return () => {
      stop = true;
    };
  }, [mode]);
  return rec;
}

/**
 * How much to trust a lineup for a step: a traffic light with a one-line reason, the usual range of the total
 * (8 times out of 10) on a bar with the step marked, and how the app did in the last games.
 */
export function Trust({
  mean,
  sd,
  chance,
  step,
  mode,
  unsure,
}: {
  mean: number;
  sd: number;
  chance: number;
  step: number;
  mode: "pro" | "free";
  /** Players in the lineup whose starting place is not certain yet. */
  unsure: number;
}) {
  const rec = useTrackRecord(mode);
  const light = lightOf(chance);
  // The same optimism correction as the step chance: the real totals land a few points under the expected one.
  const real = mean - STEP_SHIFT;
  const lo = real - Z80 * sd;
  const hi = real + Z80 * sd;
  // Bar from a bit under the low end to a bit over the high end, always showing the step.
  const a = Math.min(lo, step) - sd * 0.4;
  const b = Math.max(hi, step) + sd * 0.4;
  const at = (x: number) => `${((x - a) / (b - a)) * 100}%`;

  return (
    <div className={`trust t-${light}`}>
      <div className="trust-top">
        <span className="trust-light">
          <i />
          {LIGHT_LABEL[light]}
        </span>
        <span className="trust-pct">
          <b>{Math.round(chance * 100)}%</b> di prendere lo step {step}
        </span>
      </div>
      <p className="trust-why">{reason(mean, step, light)}</p>

      <div className="trust-bar" aria-hidden>
        <div className="band" style={{ left: at(lo), width: `calc(${at(hi)} - ${at(lo)})` }} />
        <div className="mean" style={{ left: at(real) }} />
        <div className="stepmark" style={{ left: at(step) }}>
          <span>step {step}</span>
        </div>
      </div>
      <p className="trust-range">
        8 volte su 10 finisce tra <b>{r0(lo)}</b> e <b>{r0(hi)}</b> punti.
      </p>

      {unsure > 0 && (
        <p className="trust-note">
          {unsure === 1 ? "1 giocatore non è ancora sicuro titolare" : `${unsure} giocatori non sono ancora sicuri titolari`} (titolarità prevista
          sotto il 90%): la % li conta come titolari, guarda le ufficiali prima di confermare.
        </p>
      )}
      {rec && (
        <p className="trust-note">
          Storico app ({mode === "pro" ? "Pro" : "Gratis"}, ultime {rec.n} partite): in media{" "}
          <b>
            {rec.avgGap >= 0 ? "+" : "−"}
            {Math.abs(rec.avgGap).toFixed(0)} punti
          </b>{" "}
          rispetto alla previsione, {rec.above} volte su {rec.n} sopra.
        </p>
      )}
    </div>
  );
}
