"use client";

import { useEffect, useState } from "react";
import { winsValue, type BalanceData, type CompBalance } from "@/lib/sorare/balance";

const eur = (x: number) => `${x < 0 ? "−" : ""}${Math.abs(x).toLocaleString("it-IT", { maximumFractionDigits: 0 })} €`;
const signedEur = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toLocaleString("it-IT", { maximumFractionDigits: 0 })} €`;
const pct = (x: number | null) => (x == null ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(0)}%`);
const day = (s: string) => new Date(s).toLocaleDateString("it-IT", { day: "numeric", month: "short", timeZone: "Europe/Rome" });

/** Season balance of the signed-in user (null = Nic): what Sorare cost and gave back, per competition and in total. */
export function Balance({ user = null }: { user?: string | null }) {
  const [d, setD] = useState<BalanceData | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    fetch(`/api/balance${user ? `?u=${encodeURIComponent(user)}` : ""}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then(setD)
      .catch((status) =>
        setFailed(
          status === 422
            ? "Hai comprato e venduto troppe carte in questa stagione: Sorare è troppo lento a darmele tutte, quindi non riesco a calcolare il bilancio."
            : "Non riesco a leggere il bilancio da Sorare. Riprova tra qualche minuto.",
        ),
      );
  }, [user]);

  if (!d)
    return (
      <div className="gwloading">
        {!failed && <span className="spinner" aria-hidden />}
        <p>{failed ?? "Leggo acquisti, vendite e step vinti da Sorare… la prima volta può volerci un minuto."}</p>
      </div>
    );

  const t = d.total;
  const boosted = d.comps.some((c) => c.tracks.some((x) => x.steps.some((s) => s.boosted > 0)));
  const laliga = d.comps.some((c) => c.key === "laliga" && c.prizes > 0);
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
      </section>

      {d.comps.length > 0 ? (
        <h3 className="balh">Per competizione</h3>
      ) : (
        <p className="muted">In questa stagione non risultano acquisti, vendite o premi in soldi delle Hot Streak Pro.</p>
      )}
      {d.comps.map((c) => (
        <CompCard key={c.key} c={c} />
      ))}

      <p className="muted small">
        Spese e vendite sono esatte (vendite già senza la commissione di Sorare). I premi sono stimati: quante volte hai preso ogni step
        × cosa dà quello step oggi
        {boosted && ", x3 per la prima scalata LaLiga fatta col lancio potenziato di inizio stagione"} (i premi in dollari convertiti a{" "}
        {d.usdToEur.toFixed(2)} €).
        {!boosted && laliga && " Se hai preso step LaLiga nelle prime 4 giornate, quando i premi erano x3, qui sono contati al valore normale: Sorare non dice quando li hai presi."} Le carte che hai ancora in galleria non
        sono contate come valore. Ogni carta va nella competizione del campionato del giocatore. Aggiornato {day(d.fetchedAt)}.
      </p>
    </div>
  );
}

function CompCard({ c }: { c: CompBalance }) {
  const [open, setOpen] = useState(false);
  const paid = c.tracks.filter((t) => t.steps.some((s) => s.count > 0 && s.eur > 0));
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
      </div>
      {open && paid.length > 0 && (
        <div className="balsteps">
          {paid.map((t) => (
            <div key={t.slug}>
              <b>{t.label}</b>
              <ul>
                {t.steps
                  .filter((s) => s.count > 0 && s.eur > 0)
                  .map((s) => (
                    <li key={s.step}>
                      Step {s.step} preso <b>{s.count}×</b>
                      {s.boosted > 0 && <span className="muted"> (di cui {s.boosted} con premi in € x{s.boost})</span>} →{" "}
                      {eur(s.eur * winsValue(s))}
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {open && paid.length === 0 && <p className="muted small">Nessun premio in soldi vinto in questa competizione.</p>}
      {open && c.collections.length > 0 && (
        <div className="balcoll">
          <b>Per collection</b> <span className="muted small">(squadra e stagione della carta, chi ti è costato di più in alto)</span>
          <table>
            <thead>
              <tr>
                <th>Collection</th>
                <th>Speso</th>
                <th>Incassato</th>
                <th>Netto</th>
              </tr>
            </thead>
            <tbody>
              {c.collections.map((x) => (
                <tr key={`${x.team}-${x.season}`}>
                  <td>
                    {x.team} <span className="muted">{x.season}</span>
                    <small className="muted"> · {x.boughtCount > 0 ? `${x.boughtCount} comprate` : `${x.soldCount} vendute`}</small>
                  </td>
                  <td>{eur(x.spent)}</td>
                  <td>{x.sold > 0 ? eur(x.sold) : "—"}</td>
                  <td className={x.net >= 0 ? "up" : "down"}>{signedEur(x.net)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
