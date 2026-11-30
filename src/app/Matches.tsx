"use client";

import { useEffect, useMemo, useState } from "react";
import { bestWithPlayers } from "@/lib/plan";
import type { Solution } from "@/lib/optimizer";
import type { Override, Projection } from "@/lib/scoring";
import { defenceSummary, explainLineup, pctOf, roleShort, signed } from "@/lib/explain";
import { toRole } from "@/lib/sorare/matchups";
import { InfoButton, LineupPitch } from "./Pitch";
import { hitChance } from "@/lib/hit";
import type { GalleryData, LeaderboardRules, PlayerInfo, TeamDefence } from "@/lib/types";

const RARITY_LABEL: Record<string, string> = { limited: "Limited", rare: "Rare", super_rare: "Super Rare", unique: "Unique" };
const RARITY_ORDER = ["limited", "rare", "super_rare", "unique"];
const fmt = (x: number) => x.toFixed(1);
const hhmm = (s: string) => new Date(s).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" });
const dayOf = (s: string) => new Date(s).toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Rome" });
const time = (s: string) =>
  new Date(s).toLocaleString("it-IT", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" });

function countdown(date: string, now: number) {
  const m = Math.round((Date.parse(date) - now) / 60000);
  if (m <= 0) return "iniziata";
  if (m < 60) return `tra ${m} min`;
  if (m < 24 * 60) return `tra ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
  return null;
}

const leagueOfLb = (lb: LeaderboardRules) => (lb.slug.includes("_spain_") ? "laliga-es" : "premier-league-gb-eng");
const LEAGUE_NAME: Record<string, string> = { "laliga-es": "LaLiga", "premier-league-gb-eng": "Premier League" };

interface Team {
  slug: string;
  name: string;
}
interface Match {
  key: string;
  date: string;
  league: string;
  home: Team;
  away: Team;
  players: string[];
}

/** Step target per leaderboard, remembered on this device. */
function useTargets() {
  const [targets, setTargets] = useState<Record<string, number>>({});
  useEffect(() => {
    try {
      setTargets(JSON.parse(localStorage.getItem("hs-targets") ?? "{}"));
    } catch {}
  }, []);
  const set = (key: string, v: number | null) =>
    setTargets((t) => {
      const n = { ...t };
      if (v == null || !isFinite(v)) delete n[key];
      else n[key] = v;
      try {
        localStorage.setItem("hs-targets", JSON.stringify(n));
      } catch {}
      return n;
    });
  return [targets, set] as const;
}

export function Matches({
  g,
  proj,
  overrides,
  auto,
  manual,
  setOverride,
}: {
  g: GalleryData;
  proj: Record<string, Projection>;
  overrides: Record<string, Override>;
  auto: Record<string, Override>;
  manual: Record<string, Override>;
  setOverride: (slug: string, o: Override | null) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  const matches = useMemo(() => {
    const owned = new Set(g.cards.map((c) => c.playerSlug));
    const map = new Map<string, Match>();
    for (const p of Object.values(g.players)) {
      if (!owned.has(p.slug)) continue;
      for (const gm of p.games) {
        const me = { slug: p.clubSlug ?? "", name: p.clubName ?? "" };
        const opp = { slug: gm.opponentSlug, name: gm.opponentName };
        const [home, away] = gm.home ? [me, opp] : [opp, me];
        const key = `${gm.date}|${home.slug}|${away.slug}`;
        const m = map.get(key) ?? { key, date: gm.date, league: gm.competitionSlug, home, away, players: [] };
        m.players.push(p.slug);
        map.set(key, m);
      }
    }
    return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
  }, [g]);

  const upcoming = matches.filter((m) => Date.parse(m.date) > now);
  const [open, setOpen] = useState<string | null>(null);
  const openKey = open ?? upcoming[0]?.key ?? null;
  const [targets, setTarget] = useTargets();

  if (!upcoming.length) return <p className="muted">Nessuna partita ancora da giocare con i tuoi giocatori in questa Game Week.</p>;

  return (
    <div className="matches">
      <Combos
        upcoming={upcoming}
        g={g}
        proj={proj}
        auto={auto}
        targets={targets}
        setTarget={setTarget}
        open={openKey === "combo"}
        setOpen={(o) => setOpen(o ? "combo" : "")}
      />
      {upcoming.map((m) => {
        const isOpen = openKey === m.key;
        const cd = countdown(m.date, now);
        return (
          <article key={m.key} className={`mcard ${isOpen ? "open" : ""}`}>
            <button className="mhead" onClick={() => setOpen(isOpen ? "" : m.key)} aria-expanded={isOpen}>
              <span className={`league l-${m.league}`}>{LEAGUE_NAME[m.league] ?? m.league}</span>
              <span className="teams">
                {m.home.name} <span className="vs">–</span> {m.away.name}
              </span>
              <span className="when">
                {time(m.date)}
                {cd && <em className="soon">{cd}</em>}
              </span>
            </button>
            {isOpen && (
              <MatchBody
                m={m}
                g={g}
                proj={proj}
                overrides={overrides}
                auto={auto}
                manual={manual}
                setOverride={setOverride}
                targets={targets}
                setTarget={setTarget}
              />
            )}
          </article>
        );
      })}
    </div>
  );
}

function MatchBody({
  m,
  g,
  proj,
  overrides,
  auto,
  manual,
  setOverride,
  targets,
  setTarget,
}: {
  m: Match;
  g: GalleryData;
  proj: Record<string, Projection>;
  overrides: Record<string, Override>;
  auto: Record<string, Override>;
  manual: Record<string, Override>;
  setOverride: (slug: string, o: Override | null) => void;
  targets: Record<string, number>;
  setTarget: (key: string, v: number | null) => void;
}) {
  const lbs = useMemo(
    () =>
      g.leaderboards
        .filter((lb) => leagueOfLb(lb) === m.league)
        .sort((a, b) => RARITY_ORDER.indexOf(a.rarityType) - RARITY_ORDER.indexOf(b.rarityType)),
    [g, m.league],
  );
  const scopes = useMemo(
    () => [
      { key: "all", label: "Tutta la partita", players: new Set(m.players) },
      { key: m.home.slug, label: `Solo ${m.home.name}`, players: new Set(m.players.filter((s) => g.players[s]?.clubSlug === m.home.slug)) },
      { key: m.away.slug, label: `Solo ${m.away.name}`, players: new Set(m.players.filter((s) => g.players[s]?.clubSlug === m.away.slug)) },
    ],
    [m, g],
  );
  const results = useMemo(
    () =>
      lbs.map((lb) => ({
        lb,
        byScope: scopes.map((s) => ({ scope: s, sols: bestWithPlayers(lb, g, proj, s.players, 3) })),
      })),
    [lbs, scopes, g, proj],
  );
  const playable = results.filter((r) => r.byScope.some((x) => x.sols));
  const official = m.players.some((s) => auto[s]);

  return (
    <div className="mbody">
      <p className={`xi-note ${official ? "on" : ""}`}>
        {official
          ? "Formazioni ufficiali uscite: il calcolo usa già i titolari."
          : "Formazioni ufficiali non ancora uscite: le carico da sole appena Sorare le pubblica (circa 1 ora prima)."}
      </p>
      {playable.length === 0 && (
        <p className="muted">
          Con le tue carte non riesci a fare una formazione Hot Streak solo con i giocatori di questa partita (serve almeno un
          portiere, un difensore, un centrocampista, un attaccante e un extra idonei).
        </p>
      )}
      {playable.map(({ lb, byScope }) => (
        <LbBlock key={lb.slug} lb={lb} byScope={byScope} g={g} proj={proj} target={targets[lb.slug]} setTarget={(v) => setTarget(lb.slug, v)} />
      ))}

      <div className="mplayers-wrap">
        <h4>I tuoi giocatori in questa partita</h4>
        <p className="muted small">
          Quando escono le formazioni ufficiali segna chi gioca: <b>✓</b> titolare, <b>✗</b> fuori. Le formazioni si ricalcolano subito.
        </p>
        <div className="sides">
          {[m.home, m.away].map((team) => {
            const opp = team.slug === m.home.slug ? m.away : m.home;
            const mine = m.players
              .map((s) => g.players[s])
              .filter((p): p is PlayerInfo => !!p && p.clubSlug === team.slug)
              .sort((a, b) => (proj[b.slug]?.expected ?? 0) - (proj[a.slug]?.expected ?? 0));
            return (
              <section key={team.slug}>
                <h5>{team.name}</h5>
                {mine.length ? (
                  <ul className="plist">
                    {mine.map((p) => (
                      <PlayerRow
                        key={p.slug}
                        p={p}
                        pr={proj[p.slug]}
                        o={overrides[p.slug]}
                        official={!manual[p.slug] && !!auto[p.slug]}
                        setO={(o) => setOverride(p.slug, o)}
                      />
                    ))}
                  </ul>
                ) : (
                  <p className="muted small">Nessuna tua carta.</p>
                )}
                <Defence d={g.defences[opp.slug]} />
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * Match-day groups: games of the same league on the same day (Italian time), even at different kick-off times,
 * e.g. Real Sociedad–Real Madrid and Athletic–Barcelona on Wednesday, to see whether one lineup can reach the step.
 */
function dayGroups(ms: Match[]) {
  const groups: Match[][] = [];
  for (const m of [...ms].sort((a, b) => a.date.localeCompare(b.date))) {
    const g = groups.find((x) => x[0].league === m.league && dayOf(x[0].date) === dayOf(m.date));
    if (g) g.push(m);
    else groups.push([m]);
  }
  return groups;
}

/**
 * Best lineup across several games at once (e.g. Premier League Saturday 16:00 with 3 games at the same time):
 * pick the games, and the optimizer uses every eligible card of those teams, official starters included.
 */
function Combos({
  upcoming,
  g,
  proj,
  auto,
  targets,
  setTarget,
  open,
  setOpen,
}: {
  upcoming: Match[];
  g: GalleryData;
  proj: Record<string, Projection>;
  auto: Record<string, Override>;
  targets: Record<string, number>;
  setTarget: (key: string, v: number | null) => void;
  open: boolean;
  setOpen: (o: boolean) => void;
}) {
  const groups = useMemo(() => dayGroups(upcoming), [upcoming]);
  const firstMulti = groups.find((x) => x.length > 1) ?? groups[0] ?? [];
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const sel = picked ?? new Set(firstMulti.map((m) => m.key));
  const chosen = upcoming.filter((m) => sel.has(m.key));
  const league = chosen[0]?.league ?? firstMulti[0]?.league;
  const toggle = (m: Match) => {
    const n = new Set(sel);
    if (n.has(m.key)) n.delete(m.key);
    else {
      // A Hot Streak lineup is one league: picking a game of the other league starts a new selection.
      if (chosen.some((x) => x.league !== m.league)) n.clear();
      for (const k of [...n]) if (upcoming.find((x) => x.key === k)?.league !== m.league) n.delete(k);
      n.add(m.key);
    }
    setPicked(n);
  };
  const players = useMemo(() => new Set(chosen.flatMap((m) => m.players)), [chosen]);
  const lbs = useMemo(
    () => g.leaderboards.filter((lb) => leagueOfLb(lb) === league).sort((a, b) => RARITY_ORDER.indexOf(a.rarityType) - RARITY_ORDER.indexOf(b.rarityType)),
    [g, league],
  );
  const label = `${chosen.length} partit${chosen.length === 1 ? "a" : "e"} insieme`;
  const results = useMemo(
    () => lbs.map((lb) => ({ lb, byScope: [{ scope: { key: "combo", label }, sols: chosen.length ? bestWithPlayers(lb, g, proj, players, 3) : null }] })),
    [lbs, g, proj, players, chosen.length, label],
  );
  const playable = results.filter((r) => r.byScope[0].sols);
  const official = chosen.filter((m) => m.players.some((s) => auto[s])).length;
  if (upcoming.length < 2) return null;

  return (
    <article className={`mcard combo ${open ? "open" : ""}`}>
      <button className="mhead" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="league l-combo">Più partite</span>
        <span className="teams">Miglior formazione tra più partite</span>
        <span className="when">{chosen.length ? `${chosen.length} scelte` : "scegli"}</span>
      </button>
      {open && (
        <div className="mbody">
          <p className="muted small">
            Scegli le partite (stesso campionato), anche a orari diversi: la formazione usa i tuoi giocatori di tutte le squadre scelte. Le
            partite sono raggruppate per giornata.
          </p>
          {groups.map((grp) => (
            <div key={grp[0].key} className="kgroup">
              <div className="kgroup-head">
                <span className={`league l-${grp[0].league}`}>{LEAGUE_NAME[grp[0].league] ?? grp[0].league}</span> {dayOf(grp[0].date)}
                {grp.length > 1 && (
                  <button className="link" onClick={() => setPicked(new Set(grp.map((m) => m.key)))}>
                    scegli tutte ({grp.length})
                  </button>
                )}
              </div>
              <div className="chips">
                {grp.map((m) => (
                  <label key={m.key} className={`chip ${sel.has(m.key) ? "on" : ""}`}>
                    <input type="checkbox" checked={sel.has(m.key)} onChange={() => toggle(m)} />
                    <small>{hhmm(m.date)}</small> {m.home.name} – {m.away.name}
                  </label>
                ))}
              </div>
            </div>
          ))}
          {chosen.length > 0 && (
            <p className={`xi-note ${official === chosen.length ? "on" : ""}`}>
              {official === chosen.length
                ? "Formazioni ufficiali uscite per tutte le partite scelte: il calcolo usa i titolari."
                : `Formazioni ufficiali uscite per ${official} partite su ${chosen.length}: per le altre il calcolo usa la probabilità di giocare.`}
            </p>
          )}
          {chosen.length > 0 && playable.length === 0 && (
            <p className="muted">Con le tue carte non riesci a fare una formazione Hot Streak con queste partite.</p>
          )}
          {playable.map(({ lb, byScope }) => (
            <LbBlock
              key={`${lb.slug}|${[...sel].sort().join(",")}`}
              lb={lb}
              byScope={byScope}
              g={g}
              proj={proj}
              target={targets[lb.slug]}
              setTarget={(v) => setTarget(lb.slug, v)}
            />
          ))}
        </div>
      )}
    </article>
  );
}

function LbBlock({
  lb,
  byScope,
  g,
  proj,
  target,
  setTarget,
}: {
  lb: LeaderboardRules;
  byScope: { scope: { key: string; label: string }; sols: Solution[] | null }[];
  g: GalleryData;
  proj: Record<string, Projection>;
  target: number | undefined;
  setTarget: (v: number | null) => void;
}) {
  const firstOk = Math.max(0, byScope.findIndex((x) => x.sols));
  const [scopeIdx, setScopeIdx] = useState(firstOk);
  const [alt, setAlt] = useState(0);
  const cur = byScope[scopeIdx] ?? byScope[firstOk];
  const sol = cur.sols?.[alt] ?? cur.sols?.[0] ?? null;
  // Step: what Nic typed, else his current step on the Sorare Pro track.
  const sorareStep = g.stepTargets?.[leagueOfLb(lb)];
  const step = target ?? sorareStep;
  const chance = useMemo(() => (sol && step ? hitChance(sol, proj, lb.captainBonus, step) : null), [sol, proj, lb.captainBonus, step]);

  return (
    <section className="lbblock">
      <div className="lbtop">
        <div>
          <span className={`rar r-${lb.rarityType}`}>{RARITY_LABEL[lb.rarityType] ?? lb.rarityType}</span>
          <span className="lbname">Hot Streak {LEAGUE_NAME[leagueOfLb(lb)]}</span>
        </div>
        <label className="target">
          Punti dello step
          <input
            type="number"
            inputMode="numeric"
            placeholder={sorareStep ? String(sorareStep) : "es. 320"}
            value={step ?? ""}
            onChange={(e) => setTarget(e.target.value === "" ? null : Number(e.target.value))}
          />
        </label>
      </div>

      <div className="seg">
        {byScope.map((x, i) => (
          <button
            key={x.scope.key}
            className={i === scopeIdx ? "on" : ""}
            disabled={!x.sols}
            onClick={() => {
              setScopeIdx(i);
              setAlt(0);
            }}
            title={x.sols ? "" : "Carte insufficienti"}
          >
            {x.scope.label}
            <b>{x.sols ? fmt(x.sols[0].total) : "–"}</b>
          </button>
        ))}
      </div>

      {sol && (
        <>
          <div className="scoreline">
            <div className="big">
              <span className="num">{fmt(sol.total)}</span>
              <small> punti attesi</small>
            </div>
            <InfoButton />
            {step != null && (
              <div className={`vs-target ${sol.total >= step ? "ok" : "ko"}`}>
                {sol.total >= step ? `+${fmt(sol.total - step)} sopra lo step` : `${fmt(step - sol.total)} sotto lo step`}
                {chance != null && (
                  <span title="Stima: simuliamo la partita migliaia di volte con la probabilità di giocare e l'oscillazione tipica dei punteggi Sorare">
                    {" "}
                    · {Math.round(chance * 100)}% di arrivarci
                  </span>
                )}
              </div>
            )}
            {cur.sols && cur.sols.length > 1 && (
              <div className="alts">
                {cur.sols.map((s, i) => (
                  <button key={i} className={i === alt ? "on" : ""} onClick={() => setAlt(i)}>
                    {i === 0 ? "Migliore" : `Alt. ${i}`} {fmt(s.total)}
                  </button>
                ))}
              </div>
            )}
          </div>
          <LineupPitch sol={sol} lb={lb} g={g} proj={proj} />
          <ul className="why">
            {explainLineup(sol, lb, g, proj).map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function PlayerRow({
  p,
  pr,
  o,
  official,
  setO,
}: {
  p: PlayerInfo;
  pr: Projection | undefined;
  o: Override | undefined;
  official: boolean;
  setO: (o: Override | null) => void;
}) {
  return (
    <li className={o === "out" ? "dim" : ""}>
      <span className="role">{roleShort(p.position, p.side)}</span>
      <div className="who">
        <strong>{p.name}</strong>
        {official && <em className={`official ${o}`}>{o === "in" ? "titolare ufficiale" : "fuori (ufficiale)"}</em>}
        <div className="small muted">
          {p.matchup ? `${p.matchup.opponentName} concede ${toRole(p.matchup.key)} ${signed(pctOf(p.matchup))}` : "dati avversario n.d."}
          {" · "}
          {Math.round((pr?.pPlay ?? 0) * 100)}% gioca
        </div>
      </div>
      <span className="pts">{fmt(pr?.expected ?? 0)}</span>
      <span className="toggle">
        <button className={o === "in" ? "on in" : ""} onClick={() => setO(o === "in" ? null : "in")} aria-label="Titolare">
          ✓
        </button>
        <button className={o === "out" ? "on out" : ""} onClick={() => setO(o === "out" ? null : "out")} aria-label="Fuori">
          ✗
        </button>
      </span>
    </li>
  );
}

const DEF_ROWS: [string, string, string, string][] = [
  ["Forward-L", "Forward-C", "Forward-R", "Attacco"],
  ["Midfielder-L", "Midfielder-C", "Midfielder-R", "Centrocampo"],
  ["Defender-L", "Defender-C", "Defender-R", "Difesa"],
];

export function Defence({ d }: { d: TeamDefence | undefined }) {
  if (!d || !Object.keys(d.table).length) return null;
  const cell = (k: string) => {
    const m = d.table[k];
    if (!m) return <td key={k} className="muted">–</td>;
    const p = pctOf(m);
    return (
      <td key={k} className={p >= 8 ? "good" : p <= -8 ? "bad" : ""} title={`${m.conceded.toFixed(1)} pt di media vs ${m.baseline.toFixed(1)} del campionato, ${m.games} partite`}>
        {signed(p)}
      </td>
    );
  };
  return (
    <details className="defence">
      <summary>
        Cosa concede <b>{d.name}</b> per ruolo e fascia
      </summary>
      <div className="small muted">{defenceSummary(d)}</div>
      <table className="small">
        <thead>
          <tr>
            <th />
            <th>sx</th>
            <th>centro</th>
            <th>dx</th>
          </tr>
        </thead>
        <tbody>
          {DEF_ROWS.map(([l, c, r, label]) => (
            <tr key={label}>
              <th>{label}</th>
              {cell(l)}
              {cell(c)}
              {cell(r)}
            </tr>
          ))}
          <tr>
            <th>Portiere</th>
            <td />
            {cell("Goalkeeper")}
            <td />
          </tr>
        </tbody>
      </table>
      <div className="small muted">Verde = concede più della media del campionato (buono per i tuoi giocatori in quel ruolo).</div>
    </details>
  );
}
