"use client";

import { useEffect, useState } from "react";
import type { MatchXi, XiPlayer, XiTeam } from "@/lib/sorare/matchxi";

const short = (n: string) => {
  const p = n.split(" ");
  return p.length > 1 ? p.slice(1).join(" ") : n;
};

/**
 * SofaScore-style match pitch: both teams' predicted (then official) XI with every player's expected points,
 * plus injured, suspended and doubtful players. Nic's own players are in yellow with Gimme5's points.
 */
export function MatchXiView({ gameId, mine }: { gameId?: string; mine: Record<string, number> }) {
  const [data, setData] = useState<MatchXi | null | undefined>(undefined);
  const [wide, setWide] = useState(false);
  useEffect(() => setWide(window.matchMedia("(min-width: 1000px)").matches), []);
  useEffect(() => {
    if (!gameId) return;
    let alive = true;
    const load = () =>
      fetch(`/api/matchxi?id=${gameId}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => alive && setData(d))
        .catch(() => alive && setData((cur) => cur ?? null));
    load();
    const t = setInterval(load, 120000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [gameId]);

  if (!gameId || data === null) return null;
  if (data === undefined)
    return (
      <div className="xi-box xi-loading">
        <span className="spinner" aria-hidden /> Carico le formazioni…
      </div>
    );
  const official = data.home.official && data.away.official;
  const pts = (p: XiPlayer) => mine[p.slug] ?? p.proj;
  const total = (t: XiTeam) => t.lines.flat().reduce((a, p) => a + (pts(p) ?? 0), 0);
  return (
    <div className="xi-box">
      <div className="xi-top">
        <h4>{official ? "Formazioni ufficiali" : data.home.official || data.away.official ? "Formazioni (una ufficiale)" : "Formazioni probabili"}</h4>
        <span className="muted small">
          Punti previsti in campo · <span className="xi-mine-key">giallo</span> = tue carte
        </span>
      </div>
      <div className="xi-teams">
        {[data.home, data.away].map((t) => (
          <div key={t.slug} className="xi-tname">
            <b>{t.name}</b>
            <span className="muted small">
              {t.official ? "✓ ufficiale" : "probabile"} · {t.lines.map((l) => l.length).slice(1).join("-")} · {Math.round(total(t))} pt
            </span>
          </div>
        ))}
      </div>
      <div className="xpitch">
        {[data.home, data.away].map((t, side) => (
          <div key={t.slug} className={`xhalf ${side ? "away" : "home"}`}>
            {t.lines.map((l, i) => (
              <div key={i} className="xline">
                {l.map((p) => (
                  <Dot key={p.slug} p={p} pts={pts(p)} mine={p.slug in mine} official={t.official} />
                ))}
              </div>
            ))}
          </div>
        ))}
      </div>
      <details className="xi-extra-d" open={wide}>
        <summary className="small">
          <b>Infortunati, squalificati e in dubbio</b> ({[data.home, data.away].reduce((a, t) => a + t.out.length + t.doubts.length, 0)})
        </summary>
      <div className="xi-extra">
        {[data.home, data.away].map((t) => (
          <div key={t.slug}>
            <b className="small">{t.name}</b>
            {!t.out.length && !t.doubts.length && <div className="muted small">Nessun indisponibile.</div>}
            <ul>
              {t.out.map((p) => (
                <li key={p.slug} className="small">
                  <span className={`xi-tag ${p.suspended ? "sus" : "inj"}`}>{p.suspended ? "Squalificato" : "Infortunato"}</span> {p.name}
                  {p.injury && <span className="muted"> · {p.injury}</span>}
                </li>
              ))}
              {t.doubts.map((p) => (
                <li key={p.slug} className="small">
                  <span className="xi-tag doubt">In dubbio</span> {p.name}
                  <span className="muted"> · titolare {Math.round((p.chance ?? 0) * 100)}%</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      </details>
      {!official && <p className="muted small xi-note2">Probabili da Rotowire e FutbolFantasy; quando escono le ufficiali (circa 1 ora prima) si aggiornano da sole.</p>}
    </div>
  );
}

function Dot({ p, pts, mine, official }: { p: XiPlayer; pts: number | null; mine: boolean; official: boolean }) {
  const doubt = !official && p.chance != null && p.chance < 0.7;
  return (
    <div className={`xdot ${mine ? "mine" : ""}`} title={`${p.name}${p.chance != null && !official ? ` · titolare ${Math.round(p.chance * 100)}%` : ""}`}>
      <span className="xpic">
        {p.pic ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={p.pic} alt="" loading="lazy" />
        ) : (
          <span className="xini">{p.name.slice(0, 1)}</span>
        )}
        <span className="xpts">{pts != null ? Math.round(pts) : "–"}</span>
      </span>
      <span className="xname">{short(p.name)}</span>
      {doubt && <span className="xpct">{Math.round((p.chance ?? 0) * 100)}%</span>}
    </div>
  );
}
