"use client";

import { useEffect, useState } from "react";
import { actualTotal, type SnapComp, type SnapStyle } from "@/lib/snapshot";
import type { GameResult, PlayedGame } from "./api/played/route";
import { COUNTRY, LEAGUE_NAME, TeamLogo, dayShort, hhmm, leaguesOf } from "./ui";

const STYLE_LABEL: Record<SnapStyle, string> = { max: "Massimi punti", aggressive: "Aggressiva", moderate: "Moderata" };
const RARITY_LABEL: Record<string, string> = { limited: "Limited", rare: "Rare", super_rare: "Super Rare", unique: "Unique", common: "Gratis" };
const fmt = (x: number) => x.toFixed(1);

/** Finished (or started) games: the lineups saved before kick-off ("previsto") against the real Sorare scores ("effettivo"). */
export function Played({ mode }: { mode: "pro" | "free" }) {
  const [games, setGames] = useState<PlayedGame[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    const load = () =>
      fetch("/api/played")
        .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
        .then((d: PlayedGame[]) => !stop && setGames(d))
        .catch(() => !stop && setFailed(true));
    load();
    const t = setInterval(load, 5 * 60_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, []);

  if (!games) return <p className="muted">{failed ? "Non riesco a leggere le partite giocate. Riprova tra poco." : "Carico le partite giocate…"}</p>;
  const mine = games
    .map((x) => ({ ...x, comps: x.snapshot.comps.filter((c) => c.mode === mode) }))
    .filter((x) => x.comps.length);
  if (!mine.length)
    return (
      <p className="muted">
        Nessuna partita giocata con una previsione salvata. Da ora salvo la formazione consigliata poco prima di ogni partita, e qui
        trovi il confronto tra previsto ed effettivo appena finisce.
      </p>
    );

  // Summary of the main lineup ("Massimi punti", first competition) of every game with real scores.
  const rows = mine
    .filter((x) => x.result)
    .map((x) => {
      const c = x.comps[0];
      const l = c.lineups[0];
      return { pv: l.total, ef: actualTotal(l, c.captainBonus, x.result!.scores), step: c.step };
    });
  const withStep = rows.filter((r) => r.step != null);
  const avg = (f: (r: (typeof rows)[number]) => number) => rows.reduce((a, r) => a + f(r), 0) / rows.length;
  return (
    <div className="matches">
      {rows.length > 0 && (
        <div className="pv-sum">
          <div>
            <small>Partite</small>
            <b>{rows.length}</b>
          </div>
          <div>
            <small>Previsto medio</small>
            <b>{fmt(avg((r) => r.pv))}</b>
          </div>
          <div>
            <small>Effettivo medio</small>
            <b>{fmt(avg((r) => r.ef))}</b>
          </div>
          {withStep.length > 0 && (
            <div>
              <small>Step presi</small>
              <b>
                {withStep.filter((r) => r.ef >= r.step!).length}/{withStep.length}
              </b>
            </div>
          )}
        </div>
      )}
      {leaguesOf(mine.map((x) => x.snapshot)).map((lg) => {
        const ms = mine.filter((x) => x.snapshot.league === lg);
        return (
          <section key={lg} className="lgroup">
            <header className="lghead">
              <div>
                <b>{LEAGUE_NAME[lg] ?? lg}</b>
                <small>{COUNTRY[lg] ?? ""}</small>
              </div>
              <span className="lgcount">{ms.length} giocate</span>
            </header>
            {ms.map(({ snapshot: s, result, comps }) => {
              const isOpen = open === s.gameId;
              const main = comps[0].lineups[0];
              const eff = result ? actualTotal(main, comps[0].captainBonus, result.scores) : null;
              const step = comps[0].step;
              return (
                <article key={s.gameId} className={`mrow ${isOpen ? "open" : ""}`}>
                  <button className="mline" onClick={() => setOpen(isOpen ? null : s.gameId)} aria-expanded={isOpen}>
                    <span className="mtime">
                      <small>{dayShort(s.date)}</small>
                      <b>{hhmm(s.date)}</b>
                    </span>
                    <span className="mteams">
                      {[
                        [s.home, result?.homeGoals],
                        [s.away, result?.awayGoals],
                      ].map(([t, goals]) => {
                        const team = t as typeof s.home;
                        return (
                          <span key={team.slug} className="tm">
                            <TeamLogo url={team.logo} />
                            <span className="tname">{team.name}</span>
                            {goals != null && <b className="goals">{goals as number}</b>}
                          </span>
                        );
                      })}
                    </span>
                    <span className="mstatus pscore">
                      <span className="pv">
                        <small>{s.reconstructed ? "ricostr." : "prev."}</small> {fmt(main.total)}
                      </span>
                      <span className={`ef ${eff != null && step != null ? (eff >= step ? "ok" : "ko") : ""}`}>
                        <small>eff.</small> {eff != null ? fmt(eff) : "–"}
                      </span>
                    </span>
                  </button>
                  {isOpen && (
                    <div className="mbody">
                      {result && !result.final && (
                        <p className="xi-note">{result.status === "played" ? "Punteggi non ancora definitivi (Sorare li rivede per qualche ora)." : "Partita in corso: i punteggi cambiano."}</p>
                      )}
                      {!result && <p className="xi-note">Punteggi veri non ancora disponibili.</p>}
                      {s.reconstructed ? (
                        <p className="xi-note recon">
                          <b>Previsione ricostruita.</b> Questa partita è stata giocata prima che Gimme5 salvasse le previsioni, quindi l’ho
                          ricostruita usando solo dati noti prima del calcio d’inizio: la proiezione Sorare di ogni giocatore e le formazioni
                          ufficiali, con le tue carte di oggi. Non è la previsione del modello Gimme5.
                        </p>
                      ) : (
                        <p className="muted small">
                          Previsione salvata {new Date(s.takenAt).toLocaleString("it-IT", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" })}
                          {s.official ? ", con le formazioni ufficiali." : ", prima delle formazioni ufficiali."}
                        </p>
                      )}
                      {comps.map((c) => (
                        <CompResult key={c.lb} c={c} result={result} />
                      ))}
                    </div>
                  )}
                </article>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}

function CompResult({ c, result }: { c: SnapComp; result: GameResult | null }) {
  const [style, setStyle] = useState<SnapStyle>("max");
  const l = c.lineups.find((x) => x.style === style) ?? c.lineups[0];
  const scores = result?.scores ?? {};
  const eff = result ? actualTotal(l, c.captainBonus, scores) : null;
  return (
    <section className="lbblock">
      <div className="lbtop">
        <div>
          <span className={`rar r-${c.rarity}`}>{RARITY_LABEL[c.rarity] ?? c.rarity}</span>
          <span className="lbname">{c.mode === "free" ? `Set ${c.name} ${LEAGUE_NAME[c.league] ?? ""}` : `Hot Streak ${LEAGUE_NAME[c.league] ?? ""}`}</span>
        </div>
      </div>
      <div className="alts styles">
        {c.lineups.map((x) => (
          <button key={x.style} className={x.style === style ? "on" : ""} onClick={() => setStyle(x.style)}>
            {STYLE_LABEL[x.style]} {result && <small> · {fmt(actualTotal(x, c.captainBonus, scores))}</small>}
          </button>
        ))}
      </div>
      <div className="pv-ef">
        <div>
          <small>Previsto</small>
          <b>{fmt(l.total)}</b>
        </div>
        <div>
          <small>Effettivo</small>
          <b className={eff != null && c.step != null ? (eff >= c.step ? "ok" : "ko") : ""}>{eff != null ? fmt(eff) : "–"}</b>
        </div>
        {c.step != null && (
          <div>
            <small>Step</small>
            <b>
              {c.step} {eff != null && (eff >= c.step ? "✓" : "✗")}
            </b>
          </div>
        )}
      </div>
      {c.step != null && l.chance != null && (
        <p className="muted small">Probabilità stimata prima della partita: {Math.round(l.chance * 100)}%.</p>
      )}
      <PlayedPitch c={c} picks={l.picks} scores={result ? scores : null} />
      <ul className="plist pv-list">
        {l.picks.map((p) => {
          const m = p.mult + (p.captain ? c.captainBonus : 0);
          const s = scores[p.player];
          return (
            <li key={p.card}>
              <span className="role">{p.slot}</span>
              <div className="who">
                <strong>{p.name}</strong> {p.captain && <em className="cap">C</em>}
              </div>
              <span className="pts muted">{fmt(p.expected * m)}</span>
              <span className={`pts ${s != null ? (s * m >= p.expected * m ? "up" : "down") : ""}`}>{s != null ? fmt(s * m) : "–"}</span>
            </li>
          );
        })}
      </ul>
      <p className="muted small">Colonne: punti previsti e punti veri di ogni carta (bonus carta e capitano inclusi).</p>
    </section>
  );
}

const ORDER = ["POR", "DIF", "CEN", "ATT", "EXTRA"];

/** The saved lineup with the real Sorare card pictures: real points on each card, the predicted ones under it. */
function PlayedPitch({ c, picks, scores }: { c: SnapComp; picks: SnapComp["lineups"][number]["picks"]; scores: Record<string, number> | null }) {
  const sorted = [...picks].sort((a, b) => ORDER.indexOf(a.slot) - ORDER.indexOf(b.slot));
  return (
    <div className="spitch pv-pitch">
      <div className="srow" role="group" aria-label="Formazione giocata">
        {sorted.map((p) => {
          const m = p.mult + (p.captain ? c.captainBonus : 0);
          const s = scores?.[p.player];
          const ef = s != null ? s * m : null;
          const pv = p.expected * m;
          return (
            <figure key={p.card} className={`scard ${p.captain ? "is-cap" : ""}`}>
              <span className="sslot">{p.slot}</span>
              <CardArt url={p.picture} rarity={c.rarity} name={p.name} captain={p.captain} />
              <div className={`spts ${ef != null ? (ef >= pv ? "up" : "down") : ""}`} title="Punti veri (bonus carta e capitano inclusi)">
                {ef != null ? fmt(ef) : "–"}
              </div>
              <figcaption>
                <b>{p.name}</b>
              </figcaption>
            </figure>
          );
        })}
      </div>
    </div>
  );
}

function CardArt({ url, rarity, name, captain }: { url: string | null; rarity: string; name: string; captain: boolean }) {
  const [broken, setBroken] = useState(false);
  return (
    <div className={`sart r-${rarity}`}>
      {url && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt={name} loading="lazy" onError={() => setBroken(true)} />
      ) : (
        <div className="sfallback">
          <b>{name}</b>
        </div>
      )}
      {captain && <span className="scap">C</span>}
    </div>
  );
}
