// Feature study: does adding rotation risk, opponent style, absences and set pieces improve the predictions?
// Walk-forward: each week is predicted by a ridge regression trained ONLY on earlier weeks (no peeking).
// Needs base.json (from backtest.mjs), stats.json (fetch-stats.mjs), players/*.json. Usage: node scripts/backtest/backtest2.mjs [dataDir]
import fs from "node:fs";
import path from "node:path";

const DIR = process.argv[2] ?? "scripts/backtest/data";
const J = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"));
const games = J("games.json").sort((a, b) => a.date.localeCompare(b.date));
const gameById = new Map(games.map((g) => [g.id, g]));
const stats = J("stats.json");
const base = J("base.json");
const NATIONAL = /nations-league|world-cup|wc-|euro(?!pa)|qualif|friendl|copa-america|africa-cup|african-nations|gold-cup|asian-cup|international/;
const DAY = 86400000;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

const hist = new Map();
const history = (slug) => {
  if (!hist.has(slug)) {
    const f = path.join(DIR, "players", `${slug}.json`);
    hist.set(slug, fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")).sort((a, b) => b[0].localeCompare(a[0])) : []);
  }
  return hist.get(slug);
};

// Index: league games per team (chronological) and per-player league appearances with stats.
const teamGames = new Map();
for (const g of games) for (const t of [g.homeTeam.slug, g.awayTeam.slug]) (teamGames.get(t) ?? teamGames.set(t, []).get(t)).push(g);
const playerApps = new Map(); // slug -> [{date, gid, ...stats}]
for (const g of games) for (const s of stats[g.id] ?? []) if (s.minsPlayed > 0) (playerApps.get(s.p) ?? playerApps.set(s.p, []).get(s.p)).push({ date: g.date, gid: g.id, ...s });
const lastTeamGames = (t, before, n) => (teamGames.get(t) ?? []).filter((g) => g.date < before).slice(-n);
const opponentOf = (g, t) => (g.homeTeam.slug === t ? g.awayTeam.slug : g.homeTeam.slug);
const posOf = new Map(base.map((r) => [r.p, r.pos]));

/** Team-level style of a team over its last 5 league games: what it makes and what it allows. */
function style(t, before) {
  const L = lastTeamGames(t, before, 5);
  if (!L.length) return null;
  const sum = (g, side, f) => (stats[g.id] ?? []).filter((s) => (side === "own" ? s.t === t : s.t !== t)).reduce((a, s) => a + (s[f] ?? 0), 0);
  const per = (side, f) => mean(L.map((g) => sum(g, side, f)));
  const passOwn = per("own", "totalPass"), passOpp = per("opp", "totalPass");
  const gd = mean(L.map((g) => (g.homeTeam.slug === t ? g.homeGoals - g.awayGoals : g.awayGoals - g.homeGoals)));
  return {
    shotsFor: per("own", "totalScoringAtt"), shotsAg: per("opp", "totalScoringAtt"),
    boxAg: per("opp", "penAreaEntries"), bigAg: per("opp", "bigChanceCreated"), boxFor: per("own", "penAreaEntries"),
    poss: passOwn / Math.max(1, passOwn + passOpp), gd,
    goalsAg: mean(L.map((g) => (g.homeTeam.slug === t ? g.awayGoals : g.homeGoals))),
    goalsFor: mean(L.map((g) => (g.homeTeam.slug === t ? g.homeGoals : g.awayGoals))),
  };
}

/** Usual starters of a team (≥3 starts in its last 5 league games) and their average score. */
function usual(t, before) {
  const L = lastTeamGames(t, before, 5);
  const cnt = new Map();
  for (const g of L) for (const s of stats[g.id] ?? []) if (s.t === t && s.gameStarted) { const c = cnt.get(s.p) ?? { n: 0, sc: 0 }; c.n++; c.sc += s.sc; cnt.set(s.p, c); }
  return [...cnt].filter(([, c]) => c.n >= 3).map(([p, c]) => ({ p, avg: c.sc / c.n, pos: posOf.get(p) }));
}

const memo = new Map();
const cached = (k, f) => (memo.has(k) ? memo.get(k) : memo.set(k, f()).get(k));

function features(r) {
  const g = gameById.get(r.g), D = g.date, T = r.t, O = opponentOf(g, T);
  const h = history(r.p).filter((x) => x[0] < D);
  // Rotation risk
  const played = h.filter((x) => x[2] > 0);
  const rest = played.length ? (Date.parse(D) - Date.parse(played[0][0])) / DAY : 14;
  const games10 = played.filter((x) => Date.parse(D) - Date.parse(x[0]) <= 10 * DAY).length;
  let dnp = 0;
  for (const x of h.filter((x) => !NATIONAL.test(x[1]))) { if (x[2] > 0) break; dnp++; }
  const apps = (playerApps.get(r.p) ?? []).filter((a) => a.date < D).slice(-10);
  const starts = apps.filter((a) => a.gameStarted);
  const avgMinsStart = starts.length ? mean(starts.map((a) => a.minsPlayed)) : 75;
  const subOff = starts.length ? starts.filter((a) => a.minsPlayed < 70).length / starts.length : 0.3;
  // Set pieces and shooting involvement (per 90 in recent league games)
  const mins = apps.reduce((a, x) => a + x.minsPlayed, 0) || 1;
  const p90 = (f) => (apps.reduce((a, x) => a + (x[f] ?? 0), 0) / mins) * 90;
  const teamPens = lastTeamGames(T, D, 15).reduce((a, tg) => a + (stats[tg.id] ?? []).filter((s) => s.t === T).reduce((b, s) => b + (s.penaltyTaken ?? 0), 0), 0);
  const myPens = (playerApps.get(r.p) ?? []).filter((a) => a.date < D && a.t === T).slice(-15).reduce((a, x) => a + (x.penaltyTaken ?? 0), 0);
  // Opponent style, own team strength
  const so = cached(`s|${O}|${D}`, () => style(O, D)), st = cached(`s|${T}|${D}`, () => style(T, D));
  // Absences: usual starters missing today
  const xi = new Set((stats[g.id] ?? []).filter((s) => s.gameStarted).map((s) => s.p));
  const abs = (team) => cached(`a|${team}|${D}`, () => usual(team, D)).filter((u) => !xi.has(u.p));
  const ownAbs = abs(T), oppAbs = abs(O);
  const isDef = (p) => p === "Goalkeeper" || p === "Defender";
  const regular = cached(`a|${T}|${D}`, () => usual(T, D)).some((u) => u.p === r.p);
  return {
    rest: clamp(rest, 0, 10), short3: rest < 3.5 ? 1 : 0, games10, back: dnp >= 2 ? 1 : 0, avgMinsStart, subOff, regular: regular ? 1 : 0,
    sp90: p90("setPieceTaken") + p90("cornerTaken"), shots90: p90("totalScoringAtt"), penTaker: teamPens && myPens / teamPens >= 0.5 ? 1 : 0,
    oShotsAg: so?.shotsAg ?? 12, oBoxAg: so?.boxAg ?? 20, oBigAg: so?.bigAg ?? 2, oShotsFor: so?.shotsFor ?? 12, oPoss: so?.poss ?? 0.5, oGd: so?.gd ?? 0, oGoalsAg: so?.goalsAg ?? 1.3, oGoalsFor: so?.goalsFor ?? 1.3,
    ownGd: st?.gd ?? 0, ownPoss: st?.poss ?? 0.5,
    ownAbsAtt: ownAbs.filter((u) => !isDef(u.pos)).length, ownAbsDef: ownAbs.filter((u) => isDef(u.pos)).length,
    oppAbsAtt: oppAbs.filter((u) => !isDef(u.pos)).length, oppAbsDef: oppAbs.filter((u) => isDef(u.pos)).length,
  };
}

// Feature groups (position-specific where the effect obviously differs).
const ATT = (r) => (r.pos === "Forward" || r.pos === "Midfielder" ? 1 : 0), DEF = (r) => 1 - ATT(r), GK = (r) => (r.pos === "Goalkeeper" ? 1 : 0);
const GROUPS = {
  base: (r, f) => ({ home: r.home ? 1 : 0, gk: GK(r), def: DEF(r) }),
  rotazione: (r, f) => ({ rest: f.rest, short3: f.short3, games10: f.games10, back: f.back, avgMinsStart: f.avgMinsStart, subOff: f.subOff, regular: f.regular }),
  stile: (r, f) => ({
    attShotsAg: ATT(r) * f.oShotsAg, attBoxAg: ATT(r) * f.oBoxAg, attBigAg: ATT(r) * f.oBigAg, attGoalsAg: ATT(r) * f.oGoalsAg,
    defShotsFor: DEF(r) * f.oShotsFor, defGoalsFor: DEF(r) * f.oGoalsFor, gkShotsFor: GK(r) * f.oShotsFor,
    oPossAtt: ATT(r) * f.oPoss, oPossDef: DEF(r) * f.oPoss, gdDiff: f.ownGd - f.oGd, ownPoss: f.ownPoss,
  }),
  assenti: (r, f) => ({ ownAbsAttA: ATT(r) * f.ownAbsAtt, ownAbsDefD: DEF(r) * f.ownAbsDef, ownAbsAttD: DEF(r) * f.ownAbsAtt, ownAbsDefA: ATT(r) * f.ownAbsDef,
    oppAbsDefA: ATT(r) * f.oppAbsDef, oppAbsAttD: DEF(r) * f.oppAbsAtt, oppAbsAttA: ATT(r) * f.oppAbsAtt, oppAbsDefD: DEF(r) * f.oppAbsDef }),
  piazzati: (r, f) => ({ sp90: f.sp90, penTaker: f.penTaker, shots90A: ATT(r) * f.shots90 }),
};

const rows = base.map((r) => ({ ...r, f: features(r), date: gameById.get(r.g).date }));

function solve(A, b) {
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let i = c + 1; i < n; i++) if (Math.abs(M[i][c]) > Math.abs(M[p][c])) p = i;
    [M[c], M[p]] = [M[p], M[c]];
    for (let i = 0; i < n; i++) if (i !== c) { const k = M[i][c] / M[c][c]; for (let j = c; j <= n; j++) M[i][j] -= k * M[c][j]; }
  }
  return M.map((row, i) => row[n] / row[i]);
}
function ridge(X, y, lambda) {
  const d = X[0].length, mu = new Array(d).fill(0), sd = new Array(d).fill(0);
  for (const x of X) x.forEach((v, j) => (mu[j] += v / X.length));
  for (const x of X) x.forEach((v, j) => (sd[j] += (v - mu[j]) ** 2 / X.length));
  sd.forEach((v, j) => (sd[j] = Math.sqrt(v) || 1));
  const Z = X.map((x) => x.map((v, j) => (v - mu[j]) / sd[j])), ym = mean(y);
  const A = Array.from({ length: d }, () => new Array(d).fill(0)), b = new Array(d).fill(0);
  Z.forEach((z, i) => { for (let j = 0; j < d; j++) { b[j] += z[j] * (y[i] - ym); for (let k = 0; k < d; k++) A[j][k] += z[j] * z[k]; } });
  for (let j = 0; j < d; j++) A[j][j] += lambda;
  const w = solve(A, b);
  return { predict: (x) => ym + x.reduce((a, v, j) => a + w[j] * (v - mu[j]) / sd[j], 0), w, sd };
}

const week = (d) => Math.floor((Date.parse(d) - Date.parse("2026-08-10")) / (7 * DAY));
const WARM = 700; // rows needed before the regression takes over
function walkForward(groups, lambda = 300) {
  const vec = (r) => Object.values(groups.reduce((o, gname) => Object.assign(o, GROUPS[gname](r, r.f)), {}));
  const preds = new Map();
  const weeks = [...new Set(rows.map((r) => week(r.date)))].sort((a, b) => a - b);
  for (const w of weeks) {
    const train = rows.filter((r) => week(r.date) < w), test = rows.filter((r) => week(r.date) === w);
    if (train.length < WARM) continue;
    // Learn only a correction on top of yesterday's model (keeps its ranking, adds what the new variables explain).
    const m = ridge(train.map(vec), train.map((r) => r.y - r.comb), lambda);
    for (const r of test) preds.set(r, r.comb + m.predict(vec(r)));
  }
  return preds;
}

/* ---------- metrics ---------- */
const SLOT = { Goalkeeper: "G", Defender: "D", Midfielder: "M", Forward: "F" };
function bestLineup(ps, key) {
  const by = { G: [], D: [], M: [], F: [] }; for (const p of ps) by[SLOT[p.pos]].push(p);
  const outf = [...by.D, ...by.M, ...by.F]; let best = null, bv = -1;
  for (const g of by.G) for (const d of by.D) for (const m of by.M) for (const f of by.F) for (const x of outf) {
    if (x === d || x === m || x === f) continue;
    const own = { D: d, M: m, F: f }[SLOT[x.pos]]; if (outf.indexOf(x) < outf.indexOf(own)) continue;
    const v5 = [g, d, m, f, x].map(key), v = v5.reduce((a, b) => a + b, 0) + 0.5 * Math.max(...v5);
    if (v > bv) { bv = v; best = [g, d, m, f, x]; }
  }
  return best;
}
const realOf = (five, cap) => five.reduce((a, p) => a + p.y, 0) + 0.5 * five.reduce((a, b) => (cap(b) > cap(a) ? b : a)).y;
function pearson(xs, ys) { const mx = mean(xs), my = mean(ys); let a = 0, b = 0, c = 0; xs.forEach((x, i) => { a += (x - mx) * (ys[i] - my); b += (x - mx) ** 2; c += (ys[i] - my) ** 2; }); return a / Math.sqrt(b * c); }

function evaluate(name, predOf, subset) {
  const R = subset.filter((r) => predOf(r) != null);
  const byGame = new Map(); for (const r of R) (byGame.get(r.g) ?? byGame.set(r.g, []).get(r.g)).push(r);
  const ratios = [], tratios = [], caps = [], picks = [];
  for (const [gid, ps] of byGame) {
    const key = (p) => predOf(p);
    const pick = bestLineup(ps, key), orc = bestLineup(ps, (p) => p.y);
    if (pick && orc) { ratios.push(realOf(pick, key) / realOf(orc, (p) => p.y)); caps.push(pick.reduce((a, b) => (key(b) > key(a) ? b : a)) === pick.reduce((a, b) => (b.y > a.y ? b : a)) ? 1 : 0); }
    const pair = [];
    for (const t of new Set(ps.map((p) => p.t))) {
      const tp = ps.filter((p) => p.t === t), pk = bestLineup(tp, key), o = bestLineup(tp, (p) => p.y);
      if (pk && o) { const got = realOf(pk, key); tratios.push(got / realOf(o, (p) => p.y)); pair.push({ got, pv: pk.map(key).reduce((a, b) => a + b, 0) }); }
    }
    if (pair.length === 2) picks.push((pair[0].pv > pair[1].pv) === (pair[0].got > pair[1].got) ? 1 : 0);
  }
  return { name, n: R.length, mae: mean(R.map((r) => Math.abs(predOf(r) - r.y))), r: pearson(R.map(predOf), R.map((r) => r.y)), match: mean(ratios), team: mean(tratios), cap: mean(caps), stack: mean(picks) };
}

const ALL = ["base", "rotazione", "stile", "assenti", "piazzati"];
const full = walkForward(ALL);
const evalRows = rows.filter((r) => full.has(r));
const results = [
  evaluate("Modello attuale (app)", (r) => r.app, evalRows),
  evaluate("Varianti di ieri (media lunga + forza squadra)", (r) => r.comb, evalRows),
  evaluate("Ieri + calibrazione (solo base)", ((p) => (r) => p.get(r))(walkForward(["base"])), evalRows),
];
for (const gname of ALL.slice(1)) results.push(evaluate(`Ieri + ${gname}`, ((p) => (r) => p.get(r))(walkForward(["base", gname])), evalRows));
results.push(evaluate("Tutto insieme", (r) => full.get(r), evalRows));
for (const gname of ALL.slice(1)) results.push(evaluate(`Tutto tranne ${gname}`, ((p) => (r) => p.get(r))(walkForward(ALL.filter((x) => x !== gname))), evalRows));

const f1 = (x) => x.toFixed(1), f2 = (x) => x.toFixed(2), pc = (x) => `${Math.round(x * 100)}%`;
const out = [`# Studio nuove variabili (walk-forward, ${evalRows.length} titolari, dal ${evalRows.map((r) => r.date).sort()[0].slice(0, 10)})`, "",
  "| Variante | Errore medio | Correlazione | Lineup partita % max | Lineup squadra % max | Capitano top 5 | Squadra giusta da stackare |", "|---|---|---|---|---|---|---|"];
for (const r of results) out.push(`| ${r.name} | ${f1(r.mae)} | ${f2(r.r)} | ${pc(r.match)} | ${pc(r.team)} | ${pc(r.cap)} | ${pc(r.stack)} |`);

// What the full model learned, on all data (effect in points of moving each variable by one standard deviation).
const vecNames = Object.keys(ALL.reduce((o, g) => Object.assign(o, GROUPS[g](rows[0], rows[0].f)), {}));
const vec = (r) => Object.values(ALL.reduce((o, g) => Object.assign(o, GROUPS[g](r, r.f)), {}));
const m = ridge(rows.map(vec), rows.map((r) => r.y - r.comb), 50);
out.push("", "## Effetto di ogni variabile (punti per +1 deviazione standard, modello su tutti i dati)");
vecNames.map((n, j) => [n, m.w[j]]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).forEach(([n, w]) => out.push(`- ${n}: ${w >= 0 ? "+" : ""}${f1(w)}`));

// Simple descriptive checks Nic asked about.
const grp = (label, pred) => { const a = rows.filter(pred); return `${label}: ${a.length} casi, reale ${f1(mean(a.map((r) => r.y)))} vs previsto ${f1(mean(a.map((r) => r.comb)))} (scarto ${f1(mean(a.map((r) => r.y - r.comb)))})`; };
out.push("", "## Controlli semplici (scarto = reale − previsto dal modello di ieri)",
  "- " + grp("Meno di 3,5 giorni di riposo", (r) => r.f.short3),
  "- " + grp("Riposo normale", (r) => !r.f.short3),
  "- " + grp("Rientro dopo 2+ partite saltate", (r) => r.f.back),
  "- " + grp("Esce spesso prima del 70' (>50% delle volte)", (r) => r.f.subOff > 0.5),
  "- " + grp("Gioca quasi sempre 90'", (r) => r.f.subOff <= 0.1 && r.f.avgMinsStart >= 85),
  "- " + grp("Rigorista", (r) => r.f.penTaker),
  "- " + grp("Batte molti piazzati (≥4 per 90')", (r) => r.f.sp90 >= 4),
  "- " + grp("Non titolare abituale", (r) => !r.f.regular),
  "- " + grp("Attaccanti/centrocampisti con 2+ difensori avversari titolari assenti", (r) => ATT(r) && r.f.oppAbsDef >= 2),
  "- " + grp("Attaccanti/centrocampisti senza assenze in difesa avversaria", (r) => ATT(r) && r.f.oppAbsDef === 0),
  "- " + grp("Giocatori con 2+ compagni titolari assenti", (r) => r.f.ownAbsAtt + r.f.ownAbsDef >= 2),
  "- " + grp("Attaccanti/centrocampisti vs avversario che concede molti tiri (≥15/partita)", (r) => ATT(r) && r.f.oShotsAg >= 15),
  "- " + grp("Attaccanti/centrocampisti vs avversario che concede pochi tiri (≤9/partita)", (r) => ATT(r) && r.f.oShotsAg <= 9),
  "- " + grp("Difensori/portieri vs avversario che tira molto (≥15/partita)", (r) => DEF(r) && r.f.oShotsFor >= 15),
  "- " + grp("Difensori/portieri vs avversario che tira poco (≤9/partita)", (r) => DEF(r) && r.f.oShotsFor <= 9),
);
const text = out.join("\n");
console.log(text);
fs.writeFileSync(path.join(DIR, "report2.md"), text);
