/** Shown at once while the page reads the gallery from Sorare (a friend's first visit takes a few seconds). */
export default function Loading() {
  return (
    <div className="loadwait" role="status">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/mark.svg" alt="" className="loadmark" />
      <div className="loadtitle">Sto leggendo le tue carte su Sorare…</div>
      <div className="muted">La prima volta ci vogliono alcuni secondi, poi è istantaneo.</div>
    </div>
  );
}
