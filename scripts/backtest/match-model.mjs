// "Understand the match" model, built on how Sorare scores: score = decisive level + all-around (AA).
//  - Match: expected goals of each team (attack × defence ratings, home edge) → clean-sheet probability.
//  - Decisive: player's goal/assist rates scaled by the team's expected goals → probability of each decisive level.
//  - AA: player's recent AA average, adjusted by what the opponent concedes in AA to that role.
// Compared with the current app, yesterday's variants and Sorare's own pre-game projection. Only pre-kickoff data.
// Needs games.json, details.json, stats.json, scores.json, base.json. Usage: node scripts/backtest/match-model.mjs [dataDir]
import fs from "node:fs";
import path from "node:path";

const DIR = process.argv[2] ?? "scripts/backtest/data";
const J = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"));
const games = J("games.json").sort((a, b) => a.date.localeCompare(b.date));
const gById = new Map(games.map((g) => [g.id, g]));
const stats = J("stats.json"), scores = J("scores.json"), base = J("base.json");
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const LEVEL_PTS = { "-2": 5, "-1": 15, 0: 35, 1: 60, 2: 70, 3: 80, 4: 90, 5: 100 };

// Per game, per player: merged stats + score breakdown.
const merged = new Map(); // gid -> Map(player -> row)
for (const g of games) {
  const m = new Map();
  for (const s of stats[g.id] ?? []) m.set(s.p, { ...s });
  for (const s of scores[g.id] ?? []) {
    const r = m.get(s.p); if (!r) continue;
    const posN = s.pos.reduce((a, x) => a + x[1], 0), negN = s.neg.reduce((a, x) => a + x[1], 0);
    const get = (arr, k) => arr.filter((x) => x[0] === k).reduce((a, x) => a + x[1], 0);
    Object.assign(r, { aa: s.aa, dec: s.dec, proj: s.proj, posN, negN, goals: get(s.pos, "goals"), assists: get(s.pos, "goal_assist"), cs: get(s.pos, "clean_sheet_60") });
  }
  merged.set(g.id, m);
}
const posOf = new Map(base.map((r) => [r.p, r.pos]));

/* ---------- team ratings (Poisson attack/defence, exponentially weighted) ---------- */
function teamRatings(before) {
  const past = games.filter((g) => g.date < before);
  const HALF = 60 * 86400000; // half-life 60 days
  const w = (g) => Math.pow(0.5, (Date.parse(before) - Date.parse(g.date)) / HALF);
  let hg = 0, ag = 0, W = 0;
  for (const g of past) { hg += w(g) * g.homeGoals; ag += w(g) * g.awayGoals; W += w(g); }
  const avgH = hg / W, avgA = ag / W, avg = (avgH + avgA) / 2;
  const team = new Map();
  const T = (t) => team.get(t) ?? team.set(t, { gf: 0, ga: 0, w: 0 }).get(t);
  for (const g of past) {
    const x = w(g), h = T(g.homeTeam.slug), a = T(g.awayTeam.slug);
    // Goals relative to what an average team would score at home/away.
    h.gf += x * g.homeGoals / avgH; h.ga += x * g.awayGoals / avgA; h.w += x;
    a.gf += x * g.awayGoals / avgA; a.ga += x * g.homeGoals / avgH; a.w += x;
  }
  const PRIOR = 3; // games of prior at league average
  const rate = (t) => { const s = team.get(t) ?? { gf: 0, ga: 0, w: 0 }; return { att: (s.gf + PRIOR) / (s.w + PRIOR), def: (s.ga + PRIOR) / (s.w + PRIOR) }; };
  return { lambda: (home, away) => [avgH * rate(home).att * rate(away).def, avgA * rate(away).att * rate(home).def], avg };
}

/* ---------- player rates (prior league games, shrunk to the position average) ---------- */
const appsOf = new Map(); // player -> [{date, gid, row}]
for (const g of games) for (const [p, r] of merged.get(g.id)) if (r.minsPlayed > 0 && r.aa != null) (appsOf.get(p) ?? appsOf.set(p, []).get(p)).push({ date: g.date, gid: g.id, r, team: r.t });

const posPrior = new Map(); // memo by date bucket
function positionPriors(before) {
  const k = before.slice(0, 10);
  if (posPrior.has(k)) return posPrior.get(k);
  const acc = {};
  for (const g of games) { if (g.date >= before) break; for (const [p, r] of merged.get(g.id)) {
    if (!r.gameStarted || r.aa == null) continue; const pos = posOf.get(p) ?? null; if (!pos) continue;
    const a = (acc[pos] ??= { aa: 0, g: 0, as: 0, neg: 0, misc: 0, mins: 0, n: 0 });
    a.aa += r.aa; a.g += r.goals; a.as += r.assists; a.neg += r.negN; a.misc += r.posN - r.goals - r.assists - r.cs; a.mins += r.minsPlayed; a.n++; } }
  const out = {};
  for (const [pos, a] of Object.entries(acc)) out[pos] = { aa: a.aa / a.n, g90: a.g / a.mins * 90, a90: a.as / a.mins * 90, neg: a.neg / a.n, misc: a.misc / a.n };
  posPrior.set(k, out);
  return out;
}

function playerRates(p, pos, before, cfg) {
  const pr = positionPriors(before)[pos] ?? { aa: 15, g90: 0.1, a90: 0.08, neg: 0.03, misc: 0.02 };
  const A = (appsOf.get(p) ?? []).filter((a) => a.date < before).slice(-cfg.window);
  const mins = A.reduce((s, a) => s + a.r.minsPlayed, 0);
  const n = A.length, K = cfg.shrinkGames, KM = K * 80;
  // AA: weighted toward recent games.
  const aaAvg = n ? A.reduce((s, a, i) => s + a.r.aa * (1 + i / n), 0) / A.reduce((s, a, i) => s + (1 + i / n), 0) : pr.aa;
  const shots = A.reduce((s, a) => s + (a.r.totalScoringAtt ?? 0), 0);
  const goals = A.reduce((s, a) => s + a.r.goals, 0), ast = A.reduce((s, a) => s + a.r.assists, 0);
  const big = A.reduce((s, a) => s + (a.r.bigChanceCreated ?? 0), 0);
  // Goals: half actual goals, half shot volume (shots are more stable than goals).
  const g90 = ((0.5 * goals + 0.5 * cfg.shotConv * shots) + pr.g90 * KM / 90) / (mins + KM) * 90;
  const a90 = ((0.5 * ast + 0.5 * cfg.bigConv * big) + pr.a90 * KM / 90) / (mins + KM) * 90;
  return {
    aa: (aaAvg * n + pr.aa * K) / (n + K), g90, a90,
    neg: (A.reduce((s, a) => s + a.r.negN, 0) + pr.neg * K) / (n + K),
    misc: (A.reduce((s, a) => s + (a.r.posN - a.r.goals - a.r.assists - a.r.cs), 0) + pr.misc * K) / (n + K),
    mins: n ? mean(A.filter((a) => a.r.gameStarted).map((a) => a.r.minsPlayed)) || 80 : 80, n,
  };
}

/** What a team concedes in AA to each position, vs league (last 6 league games, shrunk). */
function aaConceded(team, pos, before) {
  const L = games.filter((g) => g.date < before && (g.homeTeam.slug === team || g.awayTeam.slug === team)).slice(-6);
  const vals = [];
  for (const g of L) for (const [p, r] of merged.get(g.id)) if (r.t !== team && r.gameStarted && posOf.get(p) === pos && r.aa != null) vals.push(r.aa);
  const pr = positionPriors(before)[pos]?.aa ?? 15;
  return (vals.reduce((a, b) => a + b, 0) + pr * 8) / (vals.length + 8) - pr;
}

const pois = (l, k) => { let p = Math.exp(-l); for (let i = 1; i <= k; i++) p *= l / i; return p; };
/** Expected decisive points: positive actions ~ Poisson(mu+), negative ~ Poisson(mu-), level = pos − neg. */
function expectedDecisive(muP, muN) {
  let e = 0;
  for (let a = 0; a <= 8; a++) for (let b = 0; b <= 4; b++) {
    const lvl = clamp(a - b, -2, 5);
    e += pois(muP, a) * pois(muN, b) * LEVEL_PTS[lvl];
  }
  return e;
}

const CFG = { window: 15, shrinkGames: 4, shotConv: 0.1, bigConv: 0.3, aaOpp: 1 };
function predict(r, cfg = CFG) {
  const g = gById.get(r.g), home = r.t === g.homeTeam.slug;
  const R = cached(`R|${g.date.slice(0, 10)}`, () => teamRatings(g.date));
  const [lh, la] = R.lambda(g.homeTeam.slug, g.awayTeam.slug);
  const lamOwn = home ? lh : la, lamOpp = home ? la : lh;
  const pr = playerRates(r.p, r.pos, g.date, cfg);
  const share = pr.mins / 90;
  const teamScale = lamOwn / R.avg;
  const muGoal = pr.g90 * share * teamScale, muAst = pr.a90 * share * teamScale;
  const pCS = r.pos === "Goalkeeper" ? Math.exp(-lamOpp) : 0;
  const muP = muGoal + muAst + pCS + pr.misc, muN = pr.neg;
  const dec = expectedDecisive(muP, muN);
  const opp = home ? g.awayTeam.slug : g.homeTeam.slug;
  const aa = pr.aa + cfg.aaOpp * cached(`A|${opp}|${r.pos}|${g.date}`, () => aaConceded(opp, r.pos, g.date));
  return { aa, dec, total: aa + dec, lamOwn, lamOpp, pCS, muGoal, muAst, n: pr.n };
}
const memo = new Map();
const cached = (k, f) => (memo.has(k) ? memo.get(k) : memo.set(k, f()).get(k));

/* ---------- evaluation ---------- */
const rows = base.map((r) => {
  const m = merged.get(r.g)?.get(r.p);
  return { ...r, aaReal: m?.aa, decReal: m?.dec, proj: m?.proj ?? null, date: gById.get(r.g).date };
}).filter((r) => r.aaReal != null);
for (const r of rows) r.mm = predict(r);

function pearson(xs, ys) { const mx = mean(xs), my = mean(ys); let a = 0, b = 0, c = 0; xs.forEach((x, i) => { a += (x - mx) * (ys[i] - my); b += (x - mx) ** 2; c += (ys[i] - my) ** 2; }); return a / Math.sqrt(b * c); }
const SLOT = { Goalkeeper: "G", Defender: "D", Midfielder: "M", Forward: "F" };
function bestLineup(ps, key) {
  const by = { G: [], D: [], M: [], F: [] }; for (const p of ps) by[SLOT[p.pos]].push(p);
  const outf = [...by.D, ...by.M, ...by.F]; let best = null, bv = -Infinity;
  for (const g of by.G) for (const d of by.D) for (const m of by.M) for (const f of by.F) for (const x of outf) {
    if (x === d || x === m || x === f) continue;
    const own = { D: d, M: m, F: f }[SLOT[x.pos]]; if (outf.indexOf(x) < outf.indexOf(own)) continue;
    const v5 = [g, d, m, f, x].map(key), v = v5.reduce((a, b) => a + b, 0) + 0.5 * Math.max(...v5);
    if (v > bv) { bv = v; best = [g, d, m, f, x]; }
  }
  return best;
}
const realOf = (five, cap) => five.reduce((a, p) => a + p.y, 0) + 0.5 * five.reduce((a, b) => (cap(b) > cap(a) ? b : a)).y;
function evaluate(name, key, R) {
  R = R.filter((r) => key(r) != null && isFinite(key(r)));
  const byGame = new Map(); for (const r of R) (byGame.get(r.g) ?? byGame.set(r.g, []).get(r.g)).push(r);
  const ratios = [], tr = [], caps = [], picks = [];
  for (const ps of byGame.values()) {
    const pk = bestLineup(ps, key), o = bestLineup(ps, (p) => p.y);
    if (pk && o) { ratios.push(realOf(pk, key) / realOf(o, (p) => p.y)); caps.push(pk.reduce((a, b) => (key(b) > key(a) ? b : a)) === pk.reduce((a, b) => (b.y > a.y ? b : a)) ? 1 : 0); }
    const pair = [];
    for (const t of new Set(ps.map((p) => p.t))) {
      const tp = ps.filter((p) => p.t === t), a = bestLineup(tp, key), b = bestLineup(tp, (p) => p.y);
      if (a && b) { const got = realOf(a, key); tr.push(got / realOf(b, (p) => p.y)); pair.push({ got, pv: a.map(key).reduce((x, y) => x + y, 0) }); }
    }
    if (pair.length === 2) picks.push((pair[0].pv > pair[1].pv) === (pair[0].got > pair[1].got) ? 1 : 0);
  }
  const bias = mean(R.map((r) => key(r) - r.y));
  return { name, n: R.length, mae: mean(R.map((r) => Math.abs(key(r) - r.y))), maeCal: mean(R.map((r) => Math.abs(key(r) - bias - r.y))), r: pearson(R.map(key), R.map((r) => r.y)), match: mean(ratios), team: mean(tr), cap: mean(caps), stack: mean(picks) };
}

const f1 = (x) => x.toFixed(1), f2 = (x) => x.toFixed(2), pc = (x) => `${Math.round(x * 100)}%`;
const out = [];
const R = rows.filter((r) => r.date >= "2026-08-25"); // a little history needed for the match model
const hasProj = R.filter((r) => r.proj != null && r.proj > 0);
out.push(`# Modello "della partita" (scoring Sorare): ${R.length} titolari, ${new Set(R.map((r) => r.g)).size} partite (dal 25 agosto)`);
out.push(`Proiezione Sorare disponibile per ${pc(hasProj.length / R.length)} dei titolari.\n`);
// How much of the score is AA vs decisive, and how predictable each part is.
const vY = (xs) => { const m = mean(xs); return mean(xs.map((x) => (x - m) ** 2)); };
out.push(`## Da cosa è fatto il punteggio (titolari)`);
out.push(`- Media: totale ${f1(mean(R.map((r) => r.y)))} = all-around ${f1(mean(R.map((r) => r.aaReal)))} + decisive ${f1(mean(R.map((r) => r.decReal)))}`);
out.push(`- Variabilità (deviazione standard): totale ${f1(Math.sqrt(vY(R.map((r) => r.y))))}, all-around ${f1(Math.sqrt(vY(R.map((r) => r.aaReal))))}, decisive ${f1(Math.sqrt(vY(R.map((r) => r.decReal))))}`);
out.push(`- Prevedibilità (correlazione previsto/reale): all-around ${f2(pearson(R.map((r) => r.mm.aa), R.map((r) => r.aaReal)))}, decisive ${f2(pearson(R.map((r) => r.mm.dec), R.map((r) => r.decReal)))}`);
const gk = R.filter((r) => r.pos === "Goalkeeper");
out.push(`- Portieri: probabilità di porta inviolata prevista vs reale: corr ${f2(pearson(gk.map((r) => r.mm.pCS), gk.map((r) => (merged.get(r.g).get(r.p).cs > 0 ? 1 : 0))))}`);
// Team goals model quality.
const tg = []; for (const g of new Set(R.map((r) => r.g))) { const x = R.find((r) => r.g === g); const G = gById.get(g); const home = x.t === G.homeTeam.slug; tg.push([home ? x.mm.lamOwn : x.mm.lamOpp, G.homeGoals], [home ? x.mm.lamOpp : x.mm.lamOwn, G.awayGoals]); }
out.push(`- Gol attesi per squadra vs gol reali: corr ${f2(pearson(tg.map((x) => x[0]), tg.map((x) => x[1])))}\n`);

const blend = (r) => 0.5 * r.mm.total + 0.5 * r.comb;
const blendP = (r) => (r.proj > 0 ? (r.mm.total + r.comb + r.proj) / 3 : null);
const res = [
  evaluate("Modello attuale (app)", (r) => r.app, R),
  evaluate("PR #7 (varianti di ieri)", (r) => r.comb, R),
  evaluate("Modello della partita (AA + decisive)", (r) => r.mm.total, R),
  evaluate("Media: partita + PR #7", blend, R),
];
const resP = [
  evaluate("Modello attuale (app)", (r) => r.app, hasProj),
  evaluate("PR #7", (r) => r.comb, hasProj),
  evaluate("Modello della partita", (r) => r.mm.total, hasProj),
  evaluate("Media: partita + PR #7", blend, hasProj),
  evaluate("Proiezione Sorare", (r) => r.proj, hasProj),
  evaluate("Media: partita + PR #7 + Sorare", blendP, hasProj),
];
const table = (L) => { out.push("| Modello | Errore medio | Errore (corretto per media) | Correlazione | Lineup partita % max | Lineup squadra % max | Capitano top 5 | Squadra giusta |", "|---|---|---|---|---|---|---|---|"); for (const r of L) out.push(`| ${r.name} | ${f1(r.mae)} | ${f1(r.maeCal)} | ${f2(r.r)} | ${pc(r.match)} | ${pc(r.team)} | ${pc(r.cap)} | ${pc(r.stack)} |`); };
out.push("## Tutti i titolari"); table(res);
out.push("", `## Solo dove c'è la proiezione Sorare (${hasProj.length} titolari)`); table(resP);
const text = out.join("\n");
console.log(text);
fs.writeFileSync(path.join(DIR, "report3.md"), text);
