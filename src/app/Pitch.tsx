"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { Candidate, Solution } from "@/lib/optimizer";
import { cardMultiplier, type Override, type Projection } from "@/lib/scoring";
import { explainCard, pctOf, roleShort, signed } from "@/lib/explain";
import { CLOSE_GAP, closestSwaps, type Swap } from "@/lib/swaps";
import type { GalleryData, LeaderboardRules } from "@/lib/types";

const fmt = (x: number) => x.toFixed(1);
/** "Lamine Yamal" → "Yamal": the alternatives must fit under a narrow card on the phone. */
const surname = (n: string) => {
  const last = n.trim().split(/\s+/).pop() ?? n;
  return /^\d+$/.test(last) ? n : last;
};
/** "-0.5", "+1.2", "0.0" (minus sign as in Sorare). */
const signed1 = (x: number) => (Math.abs(x) < 0.05 ? "0.0" : `${x > 0 ? "+" : "−"}${Math.abs(x).toFixed(1)}`);
const SLOT_SHORT: Record<string, string> = {
  Goalkeeper: "POR",
  Defender: "DIF",
  Midfielder: "CEN",
  Forward: "ATT",
};

/** Nic's starting chances (and official ✓/✗), so every pitch can change them and recompute. */
export const XiContext = createContext<{ overrides: Record<string, Override>; setOverride: (slug: string, o: Override | null) => void } | null>(null);

/** Order of the cards in the row: keeper first, then defence, midfield, attack and the extra player (like Sorare). */
const ORDER = ["POR", "DIF", "CEN", "ATT", "EXTRA"];

/**
 * The lineup as one horizontal row of cards, with the real Sorare card pictures, the expected points under each card
 * and the captain marked. Each card has a "Perché?" button that opens why it is in the lineup.
 */
export function LineupPitch({
  sol,
  lb,
  g,
  proj,
  pool,
}: {
  sol: Solution;
  lb: LeaderboardRules;
  g: GalleryData;
  proj: Record<string, Projection>;
  /** Cards that could play in this lineup: when given, each card shows its 2 closest alternatives. */
  pool?: Candidate[];
}) {
  const swaps = useMemo(() => (pool ? closestSwaps(sol, lb, pool) : null), [sol, lb, pool]);
  const cards = sol.picks
    .map((c, i) => ({ c, i, slot: lb.slots[i].length > 1 ? "EXTRA" : SLOT_SHORT[lb.slots[i][0]] }))
    .sort((a, b) => ORDER.indexOf(a.slot) - ORDER.indexOf(b.slot));
  const [why, setWhy] = useState<string | null>(null);
  const open = cards.find((x) => x.c.id === why);
  return (
    <div className="spitch">
      <div className="srow" role="group" aria-label="Formazione consigliata">
        {cards.map(({ c, i, slot }) => (
          <PitchCard
            swaps={swaps?.[i]}
            key={c.id}
            slot={slot}
            c={c}
            sol={sol}
            lb={lb}
            g={g}
            pr={proj[c.player]}
            open={why === c.id}
            onWhy={() => setWhy(why === c.id ? null : c.id)}
          />
        ))}
      </div>
      {swaps && swaps.some((x) => x.some((s) => Math.abs(s.gap) <= CLOSE_GAP)) && (
        <p className="salt-note">
          <span className="salt-gap close">±1</span> In giallo le alternative a 1 punto o meno: lì la scelta è quasi alla pari,
          decidi tu.
        </p>
      )}
      {open && (
        <div className="swhy" role="region" aria-label={`Perché ${g.players[open.c.player]?.name ?? ""}`}>
          <div className="swhy-head">
            <b>Perché {g.players[open.c.player]?.name}</b>
            <button className="link" onClick={() => setWhy(null)} aria-label="Chiudi">
              chiudi
            </button>
          </div>
          <ul>
            {explainCard(open.c, sol, lb, g, proj).map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function PitchCard({
  swaps,
  slot,
  c,
  sol,
  lb,
  g,
  pr,
  open,
  onWhy,
}: {
  swaps?: Swap[];
  open: boolean;
  onWhy: () => void;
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
  const bonus = card ? Math.round((cardMultiplier(card, lb) - 1) * 100) : 0;
  const play = Math.round((pr?.pPlay ?? 0) * 100);
  const [broken, setBroken] = useState(false);
  const m = p?.matchup ? pctOf(p.matchup) : null;
  const xi = useContext(XiContext);
  const mine = xi?.overrides[c.player];
  const startShown = pr?.startPct != null ? Math.round(pr.startPct * 100) : null;
  return (
    <figure className={`scard ${captain ? "is-cap" : ""}`}>
      <span className="sslot">{slot}</span>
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
        {bonus > 0 && (
          <span className="sbonus" title="Bonus della carta in questa competizione">
            +{bonus}%
          </span>
        )}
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
        {!xi && (
          <span className={`splay ${play >= 85 ? "ok" : play < 65 ? "ko" : ""}`}>
            {play}% gioca{m != null ? ` · avv. ${signed(m)}` : ""}
          </span>
        )}
      </figcaption>
      {xi && p && (
        <span
          className={`spplay ${mine === "in" ? "ok" : startShown != null && startShown < 60 ? "ko" : ""}`}
          title="Titolarità prevista da Sorare: non cambia i punti, sotto il 40% il giocatore non viene consigliato finché non esce titolare."
        >
          {mine === "in" ? "titolare ✓" : p.injured ? "infortunato" : p.suspended ? "squalificato" : startShown != null ? `tit. prev. ${startShown}%` : "tit. prev. n.d."}
        </span>
      )}
      <button className={`swhy-btn ${open ? "on" : ""}`} onClick={onWhy} aria-expanded={open}>
        Perché?
      </button>
      {swaps && (
        <ul className="salts" aria-label={`Alternative a ${p?.name ?? ""}`}>
          {swaps.length === 0 && <li className="none">nessuna alternativa</li>}
          {swaps.map((s) => {
            const close = Math.abs(s.gap) <= CLOSE_GAP;
            return (
              <li key={s.card.id} className={close ? "close" : ""} title={`Mettendo lui al posto di ${p?.name ?? ""} la formazione fa ${signed1(s.gap)} punti`}>
                <b>{surname(g.players[s.card.player]?.name ?? s.card.player)}</b>
                <span>
                  {fmt(pts + s.gap)} <em className={`salt-gap ${close ? "close" : ""}`}>{signed1(s.gap)}</em>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </figure>
  );
}

/**
 * A percentage box that applies the value only when Nic is done typing (Invio or tapping elsewhere):
 * applying every keystroke would recompute the lineup mid-typing ("5" on the way to "50") and the card could vanish.
 */
export function PctInput({ value, placeholder, label, onCommit }: { value: number | null; placeholder: number; label: string; onCommit: (v: number | null) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft == null) return;
    const v = draft.trim() === "" ? null : Math.max(0, Math.min(100, Math.round(Number(draft))));
    setDraft(null);
    if (v !== value && (v == null || isFinite(v))) onCommit(v);
  };
  return (
    <input
      type="number"
      inputMode="numeric"
      enterKeyHint="done"
      min={0}
      max={100}
      value={draft ?? (value ?? "")}
      placeholder={String(placeholder)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
      aria-label={label}
    />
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
                Il numero sotto ogni carta sono i punti attesi: titolarità ×
                punti se gioca × bonus della carta.
              </p>
              <ol className="how">
                <li>
                  <b>Chi gioca.</b> Si parte dal 100% di titolarità per tutti,
                  tranne infortunati e squalificati. Sotto ogni carta puoi
                  scrivere la tua percentuale (tit. __ %) e il calcolo si
                  aggiorna. Quando escono le formazioni ufficiali (circa
                  un&apos;ora prima) chi è fuori vale 0.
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
