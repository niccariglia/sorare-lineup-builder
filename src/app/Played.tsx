"use client";

import { useEffect, useState } from "react";
import { actualTotal, type Hindsight, type SnapComp, type SnapStyle } from "@/lib/snapshot";
import type { GameResult, PlayedGame } from "./api/played/route";
import { COUNTRY, LEAGUE_NAME, TeamLogo, dayShort, hhmm, leaguesOf } from "./ui";

const STYLE_LABEL: Record<SnapStyle, string> = { max: "Massimi punti", aggressive: "Aggressiva", moderate: "Moderata" };
const RARITY_LABEL: Record<string, string> = { limited: "Limited", rare: "Rare", super_rare: "Super Rare", unique: "Unique", common: "Gratis" };
const fmt = (x: number) => x.toFixed(1);
const signed = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(1)}`;

/** Finished (or started) games: the lineups saved before kick-off ("previsto") against the real Sorare scores ("effettivo"). */
export function Played({ mode, week }: { mode: "pro" | "free"; week: string }) {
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
  // Only the games of the Game Week chosen at the top: a competition slug starts with its Game Week slug.
  const inWeek = (lb: string) => lb.startsWith(`${week}-`);
  const ofMode = (m: "pro" | "free") =>
    games
      .map((x) => ({ ...x, comps: x.snapshot.comps.filter((c) => c.mode === m && inWeek(c.lb)) }))
      .filter((x) => x.comps.length);
  const mine = ofMode(mode);
  if (!mine.length) {
    const other = ofMode(mode === "pro" ? "free" : "pro").length;
    return (
      <p className="muted">
        Nessuna partita giocata in questa Game Week con una formazione {mode === "pro" ? "Pro" : "Gratis"} salvata.
        {other > 0 &&
          ` ${other === 1 ? "C’è 1 partita" : `Ci sono ${other} partite`} in modalità ${mode === "pro" ? "Gratis" : "Pro"}: cambia in alto per ${other === 1 ? "vederla" : "vederle"}.`}
      </p>
    );
  }

  // Summary of the main lineup ("Massimi punti", first competition) of every game with real scores:
  // how often the real total reached the prediction, and by how much on average.
  const rows = mine
    .filter((x) => x.result)
    .map((x) => {
      const c = x.comps[0];
      const l = c.lineups[0];
      return { pv: l.total, ef: actualTotal(l, c.captainBonus, x.result!.scores), lg: x.snapshot.league, best: x.best?.[c.lb]?.total ?? null };
    });
  const withBest = rows.filter((r) => r.best != null && r.best > 0);
  const bestGap = withBest.reduce((a, r) => a + (r.ef - r.best!), 0) / Math.max(1, withBest.length);
  const bestPct = withBest.reduce((a, r) => a + r.ef / r.best!, 0) / Math.max(1, withBest.length);
  const avg = (f: (r: (typeof rows)[number]) => number) => rows.reduce((a, r) => a + f(r), 0) / rows.length;
  const hits = rows.filter((r) => r.ef >= r.pv).length;
  // Same check player by player (Sorare score against his expected score), over the same main lineups.
  const cards = mine
    .filter((x) => x.result)
    .flatMap((x) => x.comps[0].lineups[0].picks.map((p) => ({ pv: p.expected, ef: x.result!.scores[p.player] ?? 0 })));
  const cardHits = cards.filter((c) => c.ef >= c.pv).length;
  return (
    <div className="matches">
      {rows.length > 0 && (
        <>
          <div className="pv-sum">
            <div>
              <small>Sopra la previsione</small>
              <b className={hits * 2 >= rows.length ? "ok" : "ko"}>
                {hits}/{rows.length}
              </b>
            </div>
            <div>
              <small>Scarto medio</small>
              <b className={avg((r) => r.ef - r.pv) >= 0 ? "ok" : "ko"}>{signed(avg((r) => r.ef - r.pv))}</b>
            </div>
            {withBest.length > 0 && (
              <div>
                <small>Del massimo possibile</small>
                <b>{Math.round(bestPct * 100)}%</b>
              </div>
            )}
            <div>
              <small>Previsto medio</small>
              <b>{fmt(avg((r) => r.pv))}</b>
            </div>
            <div>
              <small>Effettivo medio</small>
              <b>{fmt(avg((r) => r.ef))}</b>
            </div>
          </div>
          <p className="muted small pv-note">
            In {hits} partite su {rows.length} ({Math.round((hits / rows.length) * 100)}%) la formazione consigliata ha fatto almeno i punti
            previsti. Carta per carta: {cardHits} su {cards.length} ({Math.round((cardHits / Math.max(1, cards.length)) * 100)}%) sopra la
            previsione.
            {withBest.length > 0 &&
              ` Rispetto alla migliore formazione possibile con le tue carte (sapendo già i punti veri): ${signed(bestGap)} punti a partita, il ${Math.round(bestPct * 100)}% del massimo.`}
          </p>
        </>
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
              <span className="lgcount">
                {(() => {
                  const r = rows.filter((x) => x.lg === lg);
                  return r.length ? `${r.filter((x) => x.ef >= x.pv).length}/${r.length} sopra` : `${ms.length} giocate`;
                })()}
              </span>
            </header>
            {ms.map(({ snapshot: s, result, comps, best }) => {
              const isOpen = open === s.gameId;
              const main = comps[0].lineups[0];
              const eff = result ? actualTotal(main, comps[0].captainBonus, result.scores) : null;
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
                      <span className={`ef ${eff != null ? (eff >= main.total ? "ok" : "ko") : ""}`}>
                        <small>eff.</small> {eff != null ? fmt(eff) : "–"}
                        {eff != null && <small className="gap"> {signed(eff - main.total)}</small>}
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
                        <CompResult key={c.lb} c={c} result={result} best={best?.[c.lb] ?? null} />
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

function CompResult({ c, result, best }: { c: SnapComp; result: GameResult | null; best: Hindsight | null }) {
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
          <b className={eff != null ? (eff >= l.total ? "ok" : "ko") : ""}>{eff != null ? fmt(eff) : "–"}</b>
        </div>
        <div>
          <small>Scarto</small>
          <b className={eff != null ? (eff >= l.total ? "ok" : "ko") : ""}>
            {eff != null ? `${signed(eff - l.total)} ${eff >= l.total ? "✓" : "✗"}` : "–"}
          </b>
        </div>
      </div>
      {best && eff != null && (
        <div className="pv-best">
          <p>
            <b>Migliore possibile: {fmt(best.total)}</b> · la consigliata {fmt(eff)} ({signed(eff - best.total)},{" "}
            {Math.round((eff / Math.max(1, best.total)) * 100)}%)
          </p>
          <p className="muted small">
            Col senno di poi, con le tue carte e le stesse regole:{" "}
            {best.picks.map((p, i) => (
              <span key={i}>
                {i > 0 && ", "}
                {p.name}
                {p.captain && " (C)"} {fmt(p.points)}
              </span>
            ))}
            .
          </p>
        </div>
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
