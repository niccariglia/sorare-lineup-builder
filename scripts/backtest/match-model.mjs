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

/* ---------- FotMob xG / xA (dataDir/fotmob, from fetch-fotmob.mjs), joined to Sorare rows ---------- */
const nameTokens = (x) => x.toLowerCase().normalize("NFD").replace(/[^a-z ]/g, " ").split(/[\s-]+/).filter((t) => t.length > 2);
let xgJoined = 0, xgRows = 0;
{
  const fdir = path.join(DIR, "fotmob");
  const fm = fs.existsSync(fdir) ? fs.readdirSync(fdir).map((f) => JSON.parse(fs.readFileSync(path.join(fdir, f), "utf8"))) : [];
  const byDay = new Map(); for (const m of fm) (byDay.get(m.date.slice(0, 10)) ?? byDay.set(m.date.slice(0, 10), []).get(m.date.slice(0, 10))).push(m);
  const overlap = (a, b) => { const B = new Set(nameTokens(b)); return nameTokens(a).filter((t) => B.has(t) || [...B].some((x) => x.startsWith(t) || t.startsWith(x))).length; };
  for (const g of games) {
    const day = g.date.slice(0, 10);
    const cands = [...(byDay.get(day) ?? []), ...(byDay.get(new Date(Date.parse(g.date) - 864e5).toISOString().slice(0, 10)) ?? [])].filter((m) => Math.abs(Date.parse(m.date) - Date.parse(g.date)) < 6 * 3600e3);
    const score = (m) => overlap(m.home, g.homeTeam.slug.replace(/-/g, " ")) + overlap(m.away, g.awayTeam.slug.replace(/-/g, " "));
    const m = cands.sort((a, b) => score(b) - score(a))[0];
    if (!m || (cands.length > 1 && score(m) === 0)) continue;
    for (const [p, r] of merged.get(g.id)) {
      if (!(r.minsPlayed > 0)) continue;
      xgRows++;
      const homeSide = r.t === g.homeTeam.slug;
      const side = m.players.filter((x) => overlap(x[1], homeSide ? m.home : m.away) > 0 || overlap(x[1], (homeSide ? g.homeTeam.slug : g.awayTeam.slug).replace(/-/g, " ")) > 0);
      const pool = (side.length ? side : m.players).filter((x) => Math.abs(x[2] - r.minsPlayed) <= 3);
      const best = pool.map((x) => ({ x, o: overlap(x[0], p.replace(/-/g, " ")) })).sort((a, b) => b.o - a.o)[0];
      if (best && (best.o > 0 || pool.length === 1)) { r.xg = best.x[3]; r.xa = best.x[4]; xgJoined++; }
    }
  }
}

/* ---------- bookmaker odds (football-data.co.uk CSVs in dataDir/odds) → expected goals ---------- */
const TEAM_NAME = {
  "Alaves": "deportivo-alaves-vitoria-gasteiz", "Ath Bilbao": "athletic-club-bilbao", "Ath Madrid": "atletico-madrid-madrid", "Barcelona": "barcelona-barcelona",
  "Betis": "real-betis-sevilla", "Celta": "celta-de-vigo-vigo", "Elche": "elche-elche", "Espanol": "espanyol-barcelona", "Getafe": "getafe-getafe-madrid",
  "La Coruna": "deportivo-la-coruna-a-coruna", "Levante": "levante-valencia", "Malaga": "malaga-malaga", "Osasuna": "osasuna-pamplona-irunea",
  "Real Madrid": "real-madrid-madrid", "Santander": "racing-santander-santander", "Sevilla": "sevilla-sevilla-1890", "Sociedad": "real-sociedad-donostia-san-sebastian",
  "Valencia": "valencia-valencia", "Vallecano": "rayo-vallecano-madrid", "Villarreal": "villarreal-villarreal",
  "Girona": "girona-girona", "Mallorca": "mallorca-palma-de-mallorca", "Las Palmas": "las-palmas-las-palmas-de-gran-canaria", "Valladolid": "real-valladolid-valladolid", "Leganes": "leganes-leganes", "Oviedo": "real-oviedo-oviedo",
};
const odds = new Map(); // "date|home|away" -> row
// Premier League and other names: matched to the club slugs of this data set by words (like slugForTeam in src/lib/match.ts).
const SLUGS = [...new Set(games.flatMap((g) => [g.homeTeam.slug, g.awayTeam.slug]))];
const EXTRA_NAME = { Liverpool: "liverpool-liverpool", "Man United": "manchester-united-manchester", "Man City": "manchester-city-manchester", "Nott'm Forest": "nottingham-forest-nottingham",
  Wolves: "wolverhampton-wanderers-wolverhampton", Spurs: "tottenham-hotspur-london", Tottenham: "tottenham-hotspur-london", "Newcastle": "newcastle-united-newcastle-upon-tyne" };
const norm = (x) => x.toLowerCase().normalize("NFD").replace(/[^a-z ]/g, " ");
function slugFor(name) {
  for (const m of [TEAM_NAME[name], EXTRA_NAME[name]]) if (m && SLUGS.includes(m)) return m;
  const words = norm(name).split(/\s+/).filter((w) => w.length >= 3);
  const hits = SLUGS.filter((sl) => words.every((w) => sl.includes(w)));
  return hits.length === 1 ? hits[0] : null;
}
const unmatched = new Set();
for (const f of fs.existsSync(path.join(DIR, "odds")) ? fs.readdirSync(path.join(DIR, "odds")).filter((f) => f.endsWith(process.env.ODDS_SUFFIX ?? "SP1.csv")) : []) {
  const [head, ...lines] = fs.readFileSync(path.join(DIR, "odds", f), "utf8").trim().split(/\r?\n/);
  const cols = head.split(",");
  for (const l of lines) {
    const v = l.split(","), o = Object.fromEntries(cols.map((c, i) => [c, v[i]]));
    const [d, m, y] = (o.Date ?? "").split("/");
    const h = slugFor(o.HomeTeam ?? ""), a = slugFor(o.AwayTeam ?? "");
    if (!h && o.HomeTeam) unmatched.add(o.HomeTeam);
    if (h && a) odds.set(`${y.length === 2 ? "20" + y : y}-${m}-${d}|${h}|${a}`, o);
  }
}
/** Poisson goal rates matching the bookmaker 1X2 and over/under 2.5 probabilities (margin removed). */
function lambdasFromOdds(o, closing) {
  const q = (k) => 1 / Number(o[k]);
  const [H, D, A, O, U] = closing ? ["AvgCH", "AvgCD", "AvgCA", "AvgC>2.5", "AvgC<2.5"] : ["AvgH", "AvgD", "AvgA", "Avg>2.5", "Avg<2.5"];
  if (![H, D, A, O, U].every((k) => Number(o[k]) > 1)) return null;
  const s1 = q(H) + q(D) + q(A), s2 = q(O) + q(U);
  const pH = q(H) / s1, pA = q(A) / s1, pO = q(O) / s2;
  let best = null, bestErr = Infinity;
  for (let lh = 0.2; lh <= 4; lh += 0.02) for (let la = 0.2; la <= 4; la += 0.02) {
    let ph = 0, pa = 0, pu = 0;
    for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) {
      const p = pois(lh, i) * pois(la, j);
      if (i > j) ph += p; else if (j > i) pa += p;
      if (i + j <= 2) pu += p;
    }
    const err = (ph - pH) ** 2 + (pa - pA) ** 2 + (1 - pu - pO) ** 2;
    if (err < bestErr) { bestErr = err; best = [lh, la]; }
  }
  return best;
}
function oddsLambda(g, closing) {
  const o = odds.get(`${g.date.slice(0, 10)}|${g.homeTeam.slug}|${g.awayTeam.slug}`)
    ?? odds.get(`${new Date(Date.parse(g.date) - 86400000).toISOString().slice(0, 10)}|${g.homeTeam.slug}|${g.awayTeam.slug}`);
  return o ? cached(`O|${g.id}|${closing}`, () => lambdasFromOdds(o, closing)) : null;
}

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
  if (cfg.xg) {
    // FotMob xG / xA where joined, else the shot / big-chance proxy for that game.
    const xg = A.reduce((s, a) => s + (a.r.xg ?? cfg.shotConv * (a.r.totalScoringAtt ?? 0)), 0);
    const xa = A.reduce((s, a) => s + (a.r.xa ?? cfg.bigConv * (a.r.bigChanceCreated ?? 0)), 0);
    const g90 = ((cfg.xgW * xg + (1 - cfg.xgW) * goals) + pr.g90 * KM / 90) / (mins + KM) * 90;
    const a90 = ((cfg.xgW * xa + (1 - cfg.xgW) * ast) + pr.a90 * KM / 90) / (mins + KM) * 90;
    return {
      aa: (aaAvg * n + pr.aa * K) / (n + K), g90, a90,
      neg: (A.reduce((s, a) => s + a.r.negN, 0) + pr.neg * K) / (n + K),
      misc: (A.reduce((s, a) => s + (a.r.posN - a.r.goals - a.r.assists - a.r.cs), 0) + pr.misc * K) / (n + K),
      mins: n ? mean(A.filter((a) => a.r.gameStarted).map((a) => a.r.minsPlayed)) || 80 : 80, n,
    };
  }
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
  let [lh, la] = R.lambda(g.homeTeam.slug, g.awayTeam.slug);
  if (cfg.odds) {
    const ol = oddsLambda(g, cfg.odds === "close");
    if (ol) { [lh, la] = cfg.oddsBlend != null ? [cfg.oddsBlend * ol[0] + (1 - cfg.oddsBlend) * lh, cfg.oddsBlend * ol[1] + (1 - cfg.oddsBlend) * la] : ol; }
  }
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

/* ---------- simple baselines a manager could use without a model ---------- */
// Sorare's L5 / L15: average of the last 5 / 15 games played (any competition, DNP left out), before kick-off.
const histOf = new Map();
const hist = (p) => {
  if (!histOf.has(p)) {
    const f = path.join(DIR, "players", `${p}.json`);
    histOf.set(p, fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")).sort((a, b) => b[0].localeCompare(a[0])) : []);
  }
  return histOf.get(p);
};
const lastAvg = (p, before, n) => {
  const xs = hist(p).filter((h) => h[0] < before && h[2] > 0).slice(0, n).map((h) => h[2]);
  return xs.length ? mean(xs) : null;
};
for (const r of rows) { r.l5 = lastAvg(r.p, r.date, 5); r.l15 = lastAvg(r.p, r.date, 15); }
// Deterministic "random" key per player and game (same draw on every run).
const rnd = (k) => { let h = 2166136261; for (const ch of k) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return (h >>> 0) / 2 ** 32; };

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
  const ratios = [], tr = [], caps = [], picks = [], stackPts = [];
  for (const ps of byGame.values()) {
    const pk = bestLineup(ps, key), o = bestLineup(ps, (p) => p.y);
    if (pk && o) { ratios.push(realOf(pk, key) / realOf(o, (p) => p.y)); caps.push(pk.reduce((a, b) => (key(b) > key(a) ? b : a)) === pk.reduce((a, b) => (b.y > a.y ? b : a)) ? 1 : 0); }
    const pair = [];
    for (const t of new Set(ps.map((p) => p.t))) {
      const tp = ps.filter((p) => p.t === t), a = bestLineup(tp, key), b = bestLineup(tp, (p) => p.y);
      if (a && b) { const got = realOf(a, key); tr.push(got / realOf(b, (p) => p.y)); pair.push({ got, pv: a.map(key).reduce((x, y) => x + y, 0) }); }
    }
    if (pair.length === 2) {
      picks.push((pair[0].pv > pair[1].pv) === (pair[0].got > pair[1].got) ? 1 : 0);
      // Nic's way: stack the team the model prefers, 5 players + captain; real points of that lineup.
      stackPts.push((pair[0].pv >= pair[1].pv ? pair[0] : pair[1]).got);
    }
  }
  const bias = mean(R.map((r) => key(r) - r.y));
  return { name, n: R.length, mae: mean(R.map((r) => Math.abs(key(r) - r.y))), maeCal: mean(R.map((r) => Math.abs(key(r) - bias - r.y))), r: pearson(R.map(key), R.map((r) => r.y)), match: mean(ratios), team: mean(tr), cap: mean(caps), stack: mean(picks), pts: mean(stackPts), h300: mean(stackPts.map((x) => (x >= 300 ? 1 : 0))), h350: mean(stackPts.map((x) => (x >= 350 ? 1 : 0))), h400: mean(stackPts.map((x) => (x >= 400 ? 1 : 0))), nStacks: stackPts.length };
}

const f1 = (x) => x.toFixed(1), f2 = (x) => x.toFixed(2), pc = (x) => `${Math.round(x * 100)}%`;
const out = [];
const START = process.env.MODEL_FROM ?? "2026-08-25"; // a little history needed for the match model
const R = rows.filter((r) => r.date >= START);
if (unmatched.size) console.warn(`odds teams not matched: ${[...unmatched].join(", ")}`);
const hasProj = R.filter((r) => r.proj != null && r.proj > 0);
out.push(`# Modello "della partita" (scoring Sorare): ${R.length} titolari, ${new Set(R.map((r) => r.g)).size} partite (dal ${START})`);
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

const table = (L) => { out.push("| Modello | Errore medio | Correlazione | Lineup partita % max | Lineup squadra % max | Capitano top 5 | Squadra giusta |", "|---|---|---|---|---|---|---|"); for (const r of L) out.push(`| ${r.name} | ${f1(r.mae)} | ${f2(r.r)} | ${pc(r.match)} | ${pc(r.team)} | ${pc(r.cap)} | ${pc(r.stack)} |`); };
for (const r of R) { r.mmO = predict(r, { ...CFG, odds: "open" }); r.mmC = predict(r, { ...CFG, odds: "close" }); }
const withOdds = R.filter((r) => oddsLambda(gById.get(r.g), false));
// Expected goals quality: own ratings vs bookmakers.
const goalsRows = []; for (const gid of new Set(withOdds.map((r) => r.g))) { const G = gById.get(gid), x = withOdds.find((r) => r.g === gid), home = x.t === G.homeTeam.slug;
  const pick = (m) => (home ? [m.lamOwn, m.lamOpp] : [m.lamOpp, m.lamOwn]);
  goalsRows.push({ own: pick(x.mm), open: pick(x.mmO), close: pick(x.mmC), real: [G.homeGoals, G.awayGoals] }); }
const gc = (k) => f2(pearson(goalsRows.flatMap((x) => x[k]), goalsRows.flatMap((x) => x.real)));
out.push(`## Gol attesi per squadra (${goalsRows.length} partite con quote)`, `- Correlazione con i gol reali: calcolo nostro ${gc("own")}, quote bookmaker (apertura) ${gc("open")}, quote di chiusura ${gc("close")}`);
const csRows = withOdds.filter((r) => r.pos === "Goalkeeper"), csReal = csRows.map((r) => (merged.get(r.g).get(r.p).cs > 0 ? 1 : 0));
out.push(`- Porta inviolata dei portieri: correlazione nostro ${f2(pearson(csRows.map((r) => r.mm.pCS), csReal))}, bookmaker ${f2(pearson(csRows.map((r) => r.mmO.pCS), csReal))}`, "");

const V = {
  "Modello attuale (app)": (r) => r.app,
  "PR #7": (r) => r.comb,
  "Partita (nostri gol attesi)": (r) => r.mm.total,
  "Partita con quote bookmaker": (r) => r.mmO.total,
  "Partita con quote di chiusura": (r) => r.mmC.total,
  "Partita (quote) + PR #7": (r) => 0.5 * r.mmO.total + 0.5 * r.comb,
  "Proiezione Sorare": (r) => (r.proj > 0 ? r.proj : null),
  "Partita (quote) + PR #7 + Sorare": (r) => (r.proj > 0 ? (r.mmO.total + r.comb + r.proj) / 3 : null),
};
out.push(`## Confronto (${withOdds.length} titolari di partite con quote)`); table(Object.entries(V).map(([n, k]) => evaluate(n, k, withOdds)));

// Baselines vs the model, on the same starters (only those with an L15).
{
  const B = withOdds.filter((r) => r.l15 != null && r.l5 != null);
  if (xgJoined) {
    out.push(`xG/xA FotMob abbinati a ${xgJoined} presenze su ${xgRows} (${pc(xgJoined / xgRows)}).`);
    for (const r of B) { r.mmX = predict(r, { ...CFG, odds: "open", xg: true, xgW: 1 }); r.mmX7 = predict(r, { ...CFG, odds: "open", xg: true, xgW: 0.7 }); }
  }
  // "Strongest manager": combines every pre-match signal (L5, L15, Sorare projection, our model, bookmaker goals,
  // home, role) with weights learned only on games played BEFORE (refit each month, ridge regression).
  const POS = ["Goalkeeper", "Defender", "Midfielder", "Forward"];
  const feat = (r) => [1, r.l5, r.l15, process.env.NO_PROJ ? r.l15 : r.proj > 0 ? r.proj : r.l15, r.mmO.total, r.mmO.lamOwn, r.mmO.lamOpp, r.home ? 1 : 0, ...POS.map((x) => (r.pos === x ? 1 : 0))];
  // Older seasons can be kept in training with a lower weight: OLD_BEFORE=2025-07-01 W_OLD=0.5.
  const OLD_BEFORE = process.env.OLD_BEFORE ?? "", W_OLD = Number(process.env.W_OLD ?? 1);
  const rowW = (r) => (OLD_BEFORE && r.date < OLD_BEFORE ? W_OLD : 1);
  const fit = (T) => {
    const k = feat(T[0]).length, A = Array.from({ length: k }, () => Array(k + 1).fill(0));
    for (const r of T) { const x = feat(r), wt = rowW(r); if (!wt) continue; for (let i = 0; i < k; i++) { for (let j = 0; j < k; j++) A[i][j] += wt * x[i] * x[j]; A[i][k] += wt * x[i] * r.y; } }
    for (let i = 1; i < k; i++) A[i][i] += 50; // ridge
    for (let i = 0; i < k; i++) { let m = i; for (let j = i + 1; j < k; j++) if (Math.abs(A[j][i]) > Math.abs(A[m][i])) m = j; [A[i], A[m]] = [A[m], A[i]];
      for (let j = 0; j < k; j++) if (j !== i) { const f = A[j][i] / A[i][i]; for (let c = i; c <= k; c++) A[j][c] -= f * A[i][c]; } }
    return A.map((row, i) => row[k] / row[i]);
  };
  const months = [...new Set(B.map((r) => r.date.slice(0, 7)))].sort();
  for (const mo of months) {
    const train = B.filter((r) => r.date.slice(0, 7) < mo && rowW(r) > 0);
    const w = train.length > 2000 ? fit(train) : null;
    for (const r of B.filter((x) => x.date.slice(0, 7) === mo)) r.strong = w ? feat(r).reduce((a, x, i) => a + x * w[i], 0) : null;
  }
  const B0 = B; // keep all rows for the per-method tables
  const firstStrong = B.filter((r) => r.strong != null).map((r) => r.date).sort()[0];
  out.push(`Il manager più forte impara solo dal passato: valutato dal ${firstStrong?.slice(0, 10)}; gli altri metodi sono confrontati sulle stesse partite.`);
  const BL = {
    "Casuale (stessi titolari)": (r) => rnd(r.g + r.p),
    "L5 Sorare (media ultime 5)": (r) => r.l5,
    "Manager medio: L15 Sorare (media ultime 15)": (r) => r.l15,
    "Manager esperto: L15 + favorita dalle quote": (r) => r.l15 * (1 + 0.15 * (r.mmO.lamOwn - r.mmO.lamOpp)),
    "Proiezione Sorare": (r) => (r.proj > 0 ? r.proj : null),
    "Gimme5 (partita con quote)": (r) => r.mmO.total,
    ...(xgJoined ? { "Gimme5 + xG/xA FotMob": (r) => r.mmX.total, "Gimme5 + xG/xA (70%)": (r) => r.mmX7.total } : {}),
    "Manager più forte (tutti i dati, impara dal passato)": (r) => r.strong,
    "Limite teorico (sa già i punteggi)": (r) => r.y,
  };
  // TEST_FROM: evaluate only from this date (older rows are training only).
  const BS = B0.filter((r) => r.strong != null && r.date >= (process.env.TEST_FROM ?? ""));
  // Rows with every prediction, for the risk study (risk.mjs).
  if (process.env.DUMP) fs.writeFileSync(path.join(DIR, "rows-risk.json"), JSON.stringify(B0.map((r) => ({ g: r.g, p: r.p, t: r.t, pos: r.pos, home: r.home, date: r.date, y: r.y, aa: r.aaReal, dec: r.decReal, l5: r.l5, l15: r.l15, proj: r.proj, model: r.mmO.total, strong: r.strong, lamOwn: r.mmO.lamOwn, lamOpp: r.mmO.lamOpp, pCS: r.mmO.pCS }))));
  const res = Object.entries(BL).map(([n, k]) => evaluate(n, k, BS));
  out.push(`## Confronto con metodi semplici (${B.length} titolari, ${res[0].nStacks} partite)`);
  out.push("Stack = la squadra che il metodo preferisce, 5 titolari + capitano, punti reali senza bonus carta.");
  out.push("| Metodo | Correlazione | Squadra giusta | Capitano top 5 | Stack: punti medi | Stack ≥300 | ≥350 | ≥400 |", "|---|---|---|---|---|---|---|---|");
  for (const r of res) out.push(`| ${r.name} | ${f2(r.r)} | ${pc(r.stack)} | ${pc(r.cap)} | ${f1(r.pts)} | ${pc(r.h300)} | ${pc(r.h350)} | ${pc(r.h400)} |`);
  // Bootstrap over games: how often the model's stack beats each baseline's (is the gap real or luck?).
  const byG = (k) => { const m = new Map(); for (const r of BS) { if (k(r) == null) continue; (m.get(r.g) ?? m.set(r.g, []).get(r.g)).push(r); } return m; };
  const stackOf = (ps, k) => { const pair = []; for (const t of new Set(ps.map((p) => p.t))) { const a = bestLineup(ps.filter((p) => p.t === t), k); if (a) pair.push({ got: realOf(a, k), pv: a.map(k).reduce((x, y) => x + y, 0) }); } return pair.length === 2 ? (pair[0].pv >= pair[1].pv ? pair[0] : pair[1]).got : null; };
  const model = BL["Gimme5 (partita con quote)"], gm = byG(model);
  out.push("", "Differenza punti stack Gimme5 − metodo (per partita), con intervallo al 90% (bootstrap):");
  for (const [n, k] of Object.entries(BL)) {
    if (k === model || n.startsWith("Limite")) continue;
    const gk = byG(k), d = [];
    for (const [g, ps] of gm) { if (!gk.has(g)) continue; const a = stackOf(ps, model), b = stackOf(gk.get(g), k); if (a != null && b != null) d.push(a - b); }
    const boots = []; let seed = 1; const rr = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let i = 0; i < 2000; i++) { let t = 0; for (let j = 0; j < d.length; j++) t += d[Math.floor(rr() * d.length)]; boots.push(t / d.length); }
    boots.sort((x, y) => x - y);
    out.push(`- vs ${n}: ${f1(mean(d))} pt (da ${f1(boots[100])} a ${f1(boots[1900])}), ${d.length} partite`);
  }
  out.push("");
}

// Tuning on the first half of the season, checked on the second half (to avoid fooling ourselves).
const SPLIT = process.env.SPLIT ?? withOdds.map((r) => r.date).sort()[Math.floor(withOdds.length / 2)];
const A = withOdds.filter((r) => r.date < SPLIT), B = withOdds.filter((r) => r.date >= SPLIT);
const grid = [];
for (const window of [10, 20, 30]) for (const shrinkGames of [2, 4, 8]) for (const shotConv of [0.07, 0.1, 0.13]) for (const aaOpp of [0, 0.5, 1]) grid.push({ ...CFG, window, shrinkGames, shotConv, aaOpp, odds: "open" });
const score = (cfg, set) => { const ks = set.map((r) => predict(r, cfg).total); return pearson(ks, set.map((r) => r.y)); };
const ranked = grid.map((c) => ({ c, a: score(c, A) })).sort((x, y) => y.a - x.a);
const best = ranked[0].c;
for (const r of B) r.mmT = predict(r, best);
out.push("", `## Taratura: scelta sui dati fino al ${SPLIT}, verificata dopo`, `- Migliori parametri: finestra ${best.window} partite, prudenza ${best.shrinkGames}, conversione tiri ${best.shotConv}, peso avversario AA ${best.aaOpp}`);
out.push(`- Correlazione nella prima metà: base ${f2(score({ ...CFG, odds: "open" }, A))} → tarato ${f2(ranked[0].a)}; seconda metà (verifica): base ${f2(score({ ...CFG, odds: "open" }, B))} → tarato ${f2(score(best, B))}`);
table([evaluate("Seconda metà: partita (quote) base", (r) => r.mmO.total, B), evaluate("Seconda metà: partita (quote) tarato", (r) => r.mmT.total, B), evaluate("Seconda metà: tarato + PR #7", (r) => 0.5 * r.mmT.total + 0.5 * r.comb, B), evaluate("Seconda metà: PR #7", (r) => r.comb, B), evaluate("Seconda metà: app attuale", (r) => r.app, B)]);
const text = out.join("\n");
console.log(text);
fs.writeFileSync(path.join(DIR, "report3.md"), text);
