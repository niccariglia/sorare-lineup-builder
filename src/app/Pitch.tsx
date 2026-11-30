"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Candidate, Solution } from "@/lib/optimizer";
import type { Projection } from "@/lib/scoring";
import { pctOf, roleShort, signed } from "@/lib/explain";
import type { GalleryData, LeaderboardRules } from "@/lib/types";

const fmt = (x: number) => x.toFixed(1);
const SLOT_SHORT: Record<string, string> = {
  Goalkeeper: "POR",
  Defender: "DIF",
  Midfielder: "CEN",
  Forward: "ATT",
};

/**
 * Where each Hot Streak slot sits on the pitch: forwards on top, keeper at the bottom (like the Sorare lineup screen).
 * 5-card lineups fit in three rows; bigger ones (e.g. 7 cards) get one row per role.
 */
const ROWS_5: string[][] = [["ATT", "EXTRA"], ["DIF", "CEN"], ["POR"]];
const ROWS_BIG: string[][] = [["ATT", "EXTRA"], ["CEN"], ["DIF"], ["POR"]];

/**
 * The lineup drawn on a football pitch, with the real Sorare card pictures, the expected points under each card
 * and the captain marked, like the Sorare lineup screen.
 */
export function LineupPitch({ sol, lb, g, proj }: { sol: Solution; lb: LeaderboardRules; g: GalleryData; proj: Record<string, Projection> }) {
  const bySlot = new Map<string, Candidate[]>();
  sol.picks.forEach((c, i) => {
    const slot = lb.slots[i].length > 1 ? "EXTRA" : SLOT_SHORT[lb.slots[i][0]];
    bySlot.set(slot, [...(bySlot.get(slot) ?? []), c]);
  });
  const rows = sol.picks.length <= 5 ? ROWS_5 : ROWS_BIG;
  return (
    <div className="spitch" role="group" aria-label="Formazione consigliata">
      <div className="spitch-lines" aria-hidden />
      {rows.map((row) => (
        <div key={row.join()} className="srow">
          {row.flatMap((slot) =>
            (bySlot.get(slot) ?? []).map((c) => <PitchCard key={c.id} slot={slot} c={c} sol={sol} lb={lb} g={g} pr={proj[c.player]} />),
          )}
        </div>
      ))}
    </div>
  );
}

function PitchCard({
  slot,
  c,
  sol,
  lb,
  g,
  pr,
}: {
  slot: string;
  c: Candidate;
  sol: Solution;
  lb: LeaderboardRules;
  g: GalleryData;
  pr: Projection | undefined;
}) {
  const p = g.players[c.player];
  const card = g.cards.find((x) => x.slug === c.id);
  const captain = sol.captain.id === c.id;
  const pts = c.value + (captain ? lb.captainBonus * c.score : 0);
  const play = Math.round((pr?.pPlay ?? 0) * 100);
  const [broken, setBroken] = useState(false);
  const m = p?.matchup ? pctOf(p.matchup) : null;
  return (
    <figure className={`scard ${captain ? "is-cap" : ""}`}>
      <div className={`sart r-${card?.rarity ?? "limited"}`}>
        {card?.pictureUrl && !broken ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={card.pictureUrl}
            alt={p?.name ?? ""}
            loading="lazy"
            onError={() => setBroken(true)}
          />
        ) : (
          <div className="sfallback">
            <b>{p?.name}</b>
            <small>{p?.clubName}</small>
          </div>
        )}
        {captain && (
          <span
            className="scap"
            title={`Capitano: +${Math.round(lb.captainBonus * 100)}%`}
          >
            C
          </span>
        )}
        <span className="sslot">{slot}</span>
      </div>
      <div
        className="spts"
        title="Punti attesi (già moltiplicati per bonus carta e capitano)"
      >
        {fmt(pts)}
      </div>
      <figcaption>
        <b>{p?.name}</b>
        <span>
          {p ? roleShort(p.position, p.side) : ""} · {p?.clubName}
        </span>
        <span className={play >= 85 ? "ok" : play < 65 ? "ko" : ""}>
          {play}% gioca{m != null ? ` · avv. ${signed(m)}` : ""}
        </span>
      </figcaption>
    </figure>
  );
}

/** The "i" button: a plain-language explanation of how the expected points and the lineup are calculated. */
export function InfoButton({ label = "Come calcoliamo" }: { label?: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);
  return (
    <>
      <button
        className="info"
        onClick={() => setOpen(true)}
        aria-label={label}
        title={label}
      >
        i
      </button>
      {open &&
        createPortal(
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label={label}
            onClick={() => setOpen(false)}
          >
            <div className="sheet" onClick={(e) => e.stopPropagation()}>
              <button
                className="close"
                onClick={() => setOpen(false)}
                aria-label="Chiudi"
              >
                ×
              </button>
              <h2>Come calcoliamo la formazione</h2>
              <p className="muted small">
                Il numero sotto ogni carta sono i punti attesi: probabilità che
                giochi × punti se gioca × bonus della carta.
              </p>
              <ol className="how">
                <li>
                  <b>Chi gioca.</b> Quando escono le formazioni ufficiali (circa
                  un&apos;ora prima) contano solo i titolari. Prima, la
                  probabilità viene dalle ultime partite di club: titolarità,
                  minuti, infortuni e squalifiche.
                </li>
                <li>
                  <b>La partita.</b> Dalle quote dei bookmaker (1X2 e Over/Under
                  2,5) ricaviamo quanti gol segnerà ciascuna squadra. Da qui:
                  probabilità di porta inviolata per portiere e difensori, e di
                  gol e assist per ogni giocatore, in base a quanto segna, tira
                  e crea.
                </li>
                <li>
                  <b>Il punteggio Sorare.</b> Gol, assist, porta inviolata ed
                  errori fanno il punteggio &quot;decisivo&quot; (35, 60, 70…).
                  A questo si aggiunge l&apos;&quot;all-around&quot; (passaggi,
                  contrasti, tiri…): la media del giocatore, corretta per quanto
                  concede l&apos;avversario a quel ruolo.
                </li>
                <li>
                  <b>Senza quote</b> usiamo la forma: ultime 5 partite di club
                  (le ultime 3 pesano di più), media delle ultime 15 e delle
                  ultime 40, quanto l&apos;avversario concede per ruolo e
                  fascia, forza delle squadre e bonus per chi batte i piazzati.
                </li>
                <li>
                  <b>Regole fisse.</b> Le partite delle nazionali non contano.
                  Chi rientra dopo 2 o più partite di assenza vale la sua media
                  lunga.
                </li>
                <li>
                  <b>La formazione.</b> Proviamo tutte le combinazioni delle tue
                  carte che rispettano le regole della competizione (ruoli,
                  limite punti, carte In-Season) e scegliamo quella con più
                  punti attesi. Il capitano è il giocatore che rende di più col
                  +50%.
                </li>
                <li>
                  <b>Quanto è affidabile.</b> Sulle partite di LaLiga di questa
                  stagione il modello sceglie la squadra giusta da schierare in
                  circa 7 casi su 10. Una singola partita resta imprevedibile: è
                  un aiuto, non una certezza.
                </li>
              </ol>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
