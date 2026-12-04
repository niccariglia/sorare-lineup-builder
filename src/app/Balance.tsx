"use client";

import { useEffect, useState } from "react";
import { winsValue, type BalanceData, type CompBalance } from "@/lib/sorare/balance";

const eur = (x: number) => `${x < 0 ? "−" : ""}${Math.abs(x).toLocaleString("it-IT", { maximumFractionDigits: 0 })} €`;
const signedEur = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toLocaleString("it-IT", { maximumFractionDigits: 0 })} €`;
const pct = (x: number | null) => (x == null ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(0)}%`);
const num = (x: number) => x.toLocaleString("it-IT");
const ESS: Record<string, string> = { limited: "Limited", common: "comuni", rare: "Rare", super_rare: "Super Rare" };
const KIND: Record<string, string> = { buy: "Comprata", auction: "Asta vinta", primary: "Comprata da Sorare", sell: "Venduta" };
const day = (s: string) => new Date(s).toLocaleDateString("it-IT", { day: "numeric", month: "short", timeZone: "Europe/Rome" });
const playerName = (slug: string) =>
  slug
    .split("-")
    .slice(0, 2)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

function essenceText(e: Record<string, number>) {
  const parts = Object.entries(e)
    .filter(([, q]) => q > 0)
    .map(([r, q]) => `${num(q)} ${ESS[r] ?? r}`);
  return parts.length ? parts.join(" · ") : "—";
}

/** Nic's season balance: what Sorare cost and gave back, per competition and in total. */
export function Balance() {
  const [d, setD] = useState<BalanceData | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    fetch("/api/balance")
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then(setD)
      .catch(() => setFailed(true));
  }, []);

  if (!d)
    return (
      <div className="gwloading">
        {!failed && <span className="spinner" aria-hidden />}
        <p>{failed ? "Non riesco a leggere il bilancio da Sorare. Riprova tra qualche minuto." : "Leggo acquisti, vendite e step vinti da Sorare… la prima volta può volerci un minuto."}</p>
      </div>
    );

  const t = d.total;
  return (
    <div className="bal">
      <section className="card baltot">
        <div className="eyebrow">Bilancio · {d.seasonLabel}</div>
        <div className={`balnet ${t.net >= 0 ? "up" : "down"}`}>{signedEur(t.net)}</div>
        <div className="balroi">
          ROI totale <b className={t.net >= 0 ? "up" : "down"}>{pct(t.roi)}</b>
        </div>
        <div className="balrow">
          <div>
            <small>Spese</small>
            <b>{eur(t.spent)}</b>
            <small>{t.boughtCount} carte</small>
          </div>
          <div>
            <small>Vendite</small>
            <b>{eur(t.sold)}</b>
            <small>{t.soldCount} carte</small>
          </div>
          <div>
            <small>Premi in €</small>
            <b>{eur(t.prizes)}</b>
            <small>stima</small>
          </div>
        </div>
        <div className="balrow">
          <div>
            <small>Essenze vinte</small>
            <b className="smallb">{essenceText(t.essence)}</b>
          </div>
          {t.gems > 0 && (
            <div>
              <small>Gemme</small>
              <b>{num(t.gems)}</b>
            </div>
          )}
          <div>
            <small>XP delle tue carte</small>
            <b>{num(t.xp)}</b>
          </div>
        </div>
      </section>

      <h3 className="balh">Per competizione</h3>
      {d.comps.map((c) => (
        <CompCard key={c.key} c={c} />
      ))}

      <details className="card balops">
        <summary>Movimenti di mercato ({d.ops.length})</summary>
        <ul>
          {d.ops.slice(0, 200).map((o, i) => (
            <li key={i}>
              <span className="muted">{day(o.date)}</span> {KIND[o.kind]} · {o.players.map(playerName).join(", ")}
              <b className={o.kind === "sell" ? "up" : ""}>{o.kind === "sell" ? "+" : "−"}{eur(o.eur)}</b>
            </li>
          ))}
        </ul>
      </details>

      <p className="muted small">
        Spese e vendite sono esatte (vendite già senza la commissione di Sorare). I premi sono stimati: quante volte hai preso ogni step
        × cosa dà quello step oggi, x3 per la prima scalata LaLiga fatta col lancio potenziato di inizio stagione (i premi in dollari convertiti a {d.usdToEur.toFixed(2)} €). Le carte che hai ancora in galleria non
        sono contate come valore. Ogni carta va nella competizione del campionato del giocatore. Aggiornato {day(d.fetchedAt)}.
      </p>
    </div>
  );
}

function CompCard({ c }: { c: CompBalance }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="card balcomp">
      <button className="balhead" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="balname">{c.label}</span>
        <span className={`balnet2 ${c.net >= 0 ? "up" : "down"}`}>{signedEur(c.net)}</span>
        <span className="balroi2">ROI {pct(c.roi)}</span>
      </button>
      <div className="balmini">
        <span>Spese {eur(c.spent)}</span>
        <span>Vendite {eur(c.sold)}</span>
        <span>Premi {eur(c.prizes)}</span>
        {Object.keys(c.essence).length > 0 && <span>Essenze {essenceText(c.essence)}</span>}
        {c.xp > 0 && <span>XP {num(c.xp)}</span>}
      </div>
      {open && c.tracks.length > 0 && (
        <div className="balsteps">
          {c.tracks.map((t) => (
            <div key={t.slug}>
              <b>{t.label}</b>
              <ul>
                {t.steps
                  .filter((s) => s.count > 0)
                  .map((s) => (
                    <li key={s.step}>
                      Step {s.step} preso <b>{s.count}×</b>
                      {s.boosted > 0 && <span className="muted"> (di cui {s.boosted} con premi in € x{s.boost})</span>} →{" "}
                      {[s.eur > 0 && eur(s.eur * winsValue(s)), s.essence.length > 0 && s.essence.map((e) => `${num(e.qty * s.count)} essenze ${ESS[e.rarity] ?? e.rarity}`).join(" + "), s.gems > 0 && `${s.gems * s.count} gemme`]
                        .filter(Boolean)
                        .join(" + ")}
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {open && c.tracks.length === 0 && <p className="muted small">Nessuno step vinto in questa competizione.</p>}
    </section>
  );
}
