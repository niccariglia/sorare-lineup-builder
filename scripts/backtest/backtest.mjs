// LaLiga backtest of the lineup model: for every league game this season, predicts each starter's score using
// ONLY data from before kick-off (same rules as src/lib/scoring.ts + matchups.ts), then compares with real scores.
// Usage: node scripts/backtest/backtest.mjs [dataDir] [--gallery]
import fs from "node:fs";
import path from "node:path";

const DIR = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "scripts/backtest/data";
const SEASON_START = process.env.SEASON_START ?? "2026-08-01T00:00:00Z";
const LEAGUE_NAME = process.env.LEAGUE_NAME ?? "LaLiga";
const games = JSON.parse(fs.readFileSync(path.join(DIR, "games.json"), "utf8")).sort((a, b) => a.date.localeCompare(b.date));
const details = JSON.parse(fs.readFileSync(path.join(DIR, "details.json"), "utf8"));
const statsFile = path.join(DIR, "stats.json");
const stats = fs.existsSync(statsFile) ? JSON.parse(fs.readFileSync(statsFile, "utf8")) : {};
const galleryFile = path.join(DIR, "gallery.json");
const gallery = fs.existsSync(galleryFile) ? new Set(JSON.parse(fs.readFileSync(galleryFile, "utf8"))) : null;

const histCache = new Map();
function history(slug) {
  if (!histCache.has(slug)) {
    const f = path.join(DIR, "players", `${slug}.json`);
    const rows = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null;
    histCache.set(slug, rows && rows.sort((a, b) => b[0].localeCompare(a[0])));
  }
  return histCache.get(slug);
}

/* ---------- same rules as the app ---------- */
const NATIONAL = /nations-league|world-cup|wc-|euro(?!pa)|qualif|friendl|copa-america|africa-cup|african-nations|gold-cup|asian-cup|international/;
const avgPlayed = (xs) => { const p = xs.filter((x) => x != null); return p.length ? p.reduce((a, b) => a + b, 0) / p.length : 0; };
function clubForm(rows) {
  const club = rows.filter((r) => !NATIONAL.test(r[1])).map((r) => (r[2] > 0 ? r[2] : null));
  return { recent: club.slice(0, 5), l5: avgPlayed(club.slice(0, 5)), l15: avgPlayed(club.slice(0, 15)), l40: avgPlayed(club.slice(0, 40)) };
}
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

function ifPlaysOf(cf, cfg) {
  if (cfg.longAvg) {
    const long = cf.l40 > 0 ? cf.l40 : cf.l15;
    return (1 - cfg.longAvg) * ifPlaysOf(cf, { ...cfg, longAvg: 0 }) + cfg.longAvg * long;
  }
  const W = cfg.recentWeights;
  let sum = 0, w = 0, n = 0;
  cf.recent.forEach((x, i) => { if (x == null) return; sum += x * W[i]; w += W[i]; n++; });
  const form = n >= 2 && w > 0 ? sum / w : null;
  const l15 = cf.l15 > 0 ? cf.l15 : cf.l5;
  if (form != null) {
    const wL15 = l15 ? Math.min(cfg.wMax, cfg.wBase + cfg.wStep * (5 - n)) : 0;
    return (1 - wL15) * form + wL15 * l15;
  }
  const l5 = cf.l5 > 0 ? cf.l5 : l15;
  return 0.55 * l5 + 0.45 * l15;
}

const sideOfPlace = (p) => (!p ? null : p === 2 || p === 7 ? "R" : p === 3 || p === 11 ? "L" : "C");
const roleKey = (pos, side) => (pos === "Goalkeeper" ? pos : `${pos}-${side ?? "C"}`);

/** Matchup model from a set of past games (what the app loads: each club's last 5 league games). */
function buildModel(gameList, cfg) {
  const sideVotes = new Map(), perGame = new Map();
  for (const g of gameList) {
    for (const [player, team, pos, place, mins, , score] of details[g.id] ?? []) {
      if (mins < 45 || !place || !pos) continue;
      const s = sideOfPlace(place);
      const v = sideVotes.get(player) ?? { L: 0, C: 0, R: 0 };
      v[s]++; sideVotes.set(player, v);
      const opp = team === g.homeTeam.slug ? g.awayTeam.slug : g.homeTeam.slug;
      const k = `${opp}|${roleKey(pos, s)}|${g.id}`;
      const e = perGame.get(k) ?? { sum: 0, n: 0 };
      e.sum += score; e.n++; perGame.set(k, e);
    }
  }
  const teamConc = new Map(); // opp -> per game average starter score
  for (const [k, e] of perGame) { const [opp, key, gid] = k.split("|"); const t = teamConc.get(opp) ?? new Map(); const x = t.get(gid) ?? { s: 0, n: 0 }; x.s += e.sum; x.n += e.n; t.set(gid, x); teamConc.set(opp, t); }
  let lgS = 0, lgN = 0; for (const t of teamConc.values()) for (const x of t.values()) { lgS += x.s; lgN += x.n; }
  const conceded = new Map(), league = new Map();
  for (const [k, e] of perGame) {
    const [opp, key] = k.split("|");
    const avg = e.sum / e.n;
    const c = conceded.get(`${opp}|${key}`) ?? { t: 0, g: 0 }; c.t += avg; c.g++; conceded.set(`${opp}|${key}`, c);
    const l = league.get(key) ?? { t: 0, g: 0 }; l.t += avg; l.g++; league.set(key, l);
  }
  return {
    side(player) { const v = sideVotes.get(player); return v ? Object.entries(v).sort((a, b) => b[1] - a[1])[0][0] : null; },
    teamFactor(opp) {
      const t = teamConc.get(opp); if (!t || !lgN) return 1;
      let S = 0, N = 0, G = 0; for (const x of t.values()) { S += x.s / x.n; G++; }
      const base = lgS / lgN, avg = S / G;
      const shrunk = (avg * G + base * cfg.prior) / (G + cfg.prior);
      return clamp(1 + cfg.teamOpp * (shrunk / base - 1), 0.85, 1.2);
    },
    factor(opp, key) {
      const c = conceded.get(`${opp}|${key}`), l = league.get(key);
      if (!c || !l || l.g < 5) return 1;
      const base = l.t / l.g, avg = c.t / c.g;
      if (base <= 0) return 1;
      const shrunk = (avg * c.g + base * cfg.prior) / (c.g + cfg.prior);
      return clamp(1 + cfg.matchupStrength * (shrunk / base - 1), 0.85, 1.2);
    },
  };
}

/* ---------- configurations: the app's, plus variants to find what would help ---------- */
const APP = { name: "Modello attuale (app)", recentWeights: [0.3, 0.25, 0.2, 0.15, 0.1], wBase: 0.3, wStep: 0.1, wMax: 0.6, prior: 3, matchupStrength: 1, home: 0.02 };
const VARIANTS = [
  APP,
  { ...APP, name: "Senza avversario (solo casa/trasferta)", matchupStrength: 0 },
  { ...APP, name: "Solo forma ultime 5 (no L15)", wBase: 0, wStep: 0, wMax: 0 },
  { ...APP, name: "Solo L15 club", wBase: 1, wStep: 0, wMax: 1 },
  { ...APP, name: "Più peso a L15 (50%)", wBase: 0.5, wMax: 0.75 },
  { ...APP, name: "Ultime 5 a pesi uguali", recentWeights: [0.2, 0.2, 0.2, 0.2, 0.2] },
  { ...APP, name: "Avversario dimezzato", matchupStrength: 0.5 },
  { ...APP, name: "Avversario raddoppiato", matchupStrength: 2 },
  { ...APP, name: "Casa/trasferta ±5%", home: 0.05 },
  { ...APP, name: "+ media lunga stagione (40% peso)", longAvg: 0.4 },
  { ...APP, name: "+ avversario a livello squadra", matchupStrength: 0, teamOpp: 1 },
  { ...APP, name: "+ forza squadra (diff. reti)", teamStrength: 0.04 },
  { ...APP, name: "Combinato + rientro (media lunga)", longAvg: 0.4, teamStrength: 0.04, matchupStrength: 0.5, backFix: "long" },
  { ...APP, name: "Combinato + rientro (niente penalità)", longAvg: 0.4, teamStrength: 0.04, matchupStrength: 0.5, backFix: "noBoost" },
  { ...APP, name: "Combinato + piazzati +2", longAvg: 0.4, teamStrength: 0.04, matchupStrength: 0.5, spBonus: 2 },
  { ...APP, name: "Combinato + piazzati +4", longAvg: 0.4, teamStrength: 0.04, matchupStrength: 0.5, spBonus: 4 },
  { ...APP, name: "Proposta: combinato + rientro + piazzati", longAvg: 0.4, teamStrength: 0.04, matchupStrength: 0.5, backFix: "long", spBonus: 3 },
  { ...APP, name: "Combinato: media lunga + forza squadra + avv. dimezzato", longAvg: 0.4, teamStrength: 0.04, matchupStrength: 0.5 },
];

/* ---------- run ---------- */
let seed = 42;
Math.random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const lastN = (team, before, n) => {
  const out = [];
  for (let i = games.length - 1; i >= 0 && out.length < n; i--) {
    const g = games[i];
    if (g.date < before && (g.homeTeam.slug === team || g.awayTeam.slug === team)) out.push(g);
  }
  return out;
};

const target = games.filter((g) => g.date >= SEASON_START && details[g.id]?.length);
const SLOT = { Goalkeeper: "G", Defender: "D", Midfielder: "M", Forward: "F" };

/** Best Hot Streak lineup (GK, DEF, MID, FWD + one extra outfield, captain +50%) by a given key. */
function bestLineup(players, key) {
  const by = { G: [], D: [], M: [], F: [] };
  for (const p of players) by[SLOT[p.pos]]?.push(p);
  let best = null, bestV = -1;
  const outfield = [...by.D, ...by.M, ...by.F];
  for (const g of by.G) for (const d of by.D) for (const m of by.M) for (const f of by.F)
    for (const x of outfield) {
      if (x === d || x === m || x === f) continue;
      // avoid counting the same set twice: extra must come after the fixed one of its own slot
      const own = { D: d, M: m, F: f }[SLOT[x.pos]];
      if (outfield.indexOf(x) < outfield.indexOf(own)) continue;
      const five = [g, d, m, f, x];
      const vals = five.map(key);
      const v = vals.reduce((a, b) => a + b, 0) + 0.5 * Math.max(...vals);
      if (v > bestV) { bestV = v; best = five; }
    }
  return best;
}
const real = (five, captainBy) => {
  if (!five) return 0;
  const cap = five.reduce((a, b) => (captainBy(b) > captainBy(a) ? b : a));
  return five.reduce((a, p) => a + p.actual, 0) + 0.5 * cap.actual;
};

function pearson(xs, ys) {
  const n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; syy += (ys[i] - my) ** 2; }
  return sxy / Math.sqrt(sxx * syy);
}
const rank = (xs) => { const idx = xs.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]); const r = new Array(xs.length); idx.forEach(([, i], k) => (r[i] = k)); return r; };
const spearman = (xs, ys) => pearson(rank(xs), rank(ys));

function run(cfg, verbose = false) {
  const rows = [], perMatch = [], perTeam = [], perGallery = [], stackPick = [];
  let missingHist = 0;
  for (const g of target) {
    const teams = [g.homeTeam.slug, g.awayTeam.slug];
    const pool = new Map();
    for (const t of new Set(games.filter((x) => x.date < g.date).flatMap((x) => [x.homeTeam.slug, x.awayTeam.slug])))
      for (const x of lastN(t, g.date, 5)) pool.set(x.id, x);
    const model = buildModel([...pool.values()], cfg);
    const players = [];
    for (const [slug, team, pos, place, mins, started, score] of details[g.id]) {
      if (!started || !SLOT[pos]) continue;
      const h = history(slug);
      if (!h) { missingHist++; continue; }
      const prior = h.filter((r) => r[0] < g.date);
      const cf = clubForm(prior);
      let dnp = 0;
      for (const r of prior.filter((r) => !NATIONAL.test(r[1]))) { if (r[2] > 0) break; dnp++; }
      const back = dnp >= 2;
      let base;
      if (back && cfg.backFix === "long") base = cf.l40 > 0 ? cf.l40 : cf.l15;
      else if (back && cfg.backFix === "noBoost") base = ifPlaysOf(cf, { ...cfg, wStep: 0 });
      else base = ifPlaysOf(cf, cfg);
      if (cfg.spBonus) {
        // Set pieces + corners per 90 in the club's last 5 league games (what the app can load).
        let sp = 0, mn = 0;
        for (const tg of lastN(team, g.date, 5)) for (const s of stats[tg.id] ?? []) if (s.p === slug) { sp += (s.setPieceTaken ?? 0) + (s.cornerTaken ?? 0); mn += s.minsPlayed ?? 0; }
        if (mn >= 90 && (sp / mn) * 90 >= 4) base += cfg.spBonus;
      }
      const home = team === g.homeTeam.slug;
      const opp = home ? g.awayTeam.slug : g.homeTeam.slug;
      const side = pos === "Goalkeeper" ? null : model.side(slug);
      const factor = model.factor(opp, roleKey(pos, side));
      let strength = 1;
      if (cfg.teamStrength) {
        // Goal difference per game of own team minus opponent over their last 5 league games.
        const gd = (t) => { const L = lastN(t, g.date, 5); return L.length ? L.reduce((a, x) => a + (x.homeTeam.slug === t ? x.homeGoals - x.awayGoals : x.awayGoals - x.homeGoals), 0) / L.length : 0; };
        strength = clamp(1 + cfg.teamStrength * (gd(team) - gd(opp)), 0.85, 1.15);
      }
      const tf = cfg.teamOpp ? model.teamFactor(opp) : 1;
      const matchup = clamp((home ? 1 + cfg.home : 1 - cfg.home) * factor * tf * strength, 0.75, 1.3);
      players.push({ slug, team, pos, home, back, pred: base * matchup, actual: score, mins, l15: cf.l15, nGames: cf.recent.filter((x) => x != null).length, gallery: gallery?.has(slug) ?? false });
    }
    rows.push(...players.map((p) => ({ ...p, game: g })));
    const evalSet = (ps, label) => {
      const pick = bestLineup(ps, (p) => p.pred);
      const oracle = bestLineup(ps, (p) => p.actual);
      if (!pick || !oracle) return null;
      const got = real(pick, (p) => p.pred), max = real(oracle, (p) => p.actual);
      // Random valid lineups for a "how lucky would a random pick be" comparison.
      let beat = 0, tries = 0, rsum = 0;
      const by = { G: [], D: [], M: [], F: [] }; for (const p of ps) by[SLOT[p.pos]].push(p);
      const outf = [...by.D, ...by.M, ...by.F];
      for (let i = 0; i < 300; i++) {
        const r = (a) => a[Math.floor(Math.random() * a.length)];
        const five = [r(by.G), r(by.D), r(by.M), r(by.F)];
        const rest = outf.filter((p) => !five.includes(p)); if (!rest.length) continue;
        five.push(r(rest));
        const sc = real(five, (p) => Math.random());
        tries++; rsum += sc; if (got >= sc) beat++;
      }
      const capPred = pick.reduce((a, b) => (b.pred > a.pred ? b : a));
      const capTopOfFive = capPred === pick.reduce((a, b) => (b.actual > a.actual ? b : a));
      const sorted = [...ps].sort((a, b) => b.actual - a.actual);
      return { label, game: g, got, max, ratio: got / max, rand: rsum / Math.max(1, tries) / max, pctile: beat / Math.max(1, tries), capTopOfFive, capTop3: sorted.slice(0, 3).includes(capPred), capPred, pick, oracle };
    };
    const m = evalSet(players, "match"); if (m) perMatch.push(m);
    const pair = [];
    for (const t of teams) { const r = evalSet(players.filter((p) => p.team === t), t); if (r) { perTeam.push(r); pair.push(r); } }
    if (pair.length === 2) {
      const predV = (r) => { const v = r.pick.map((p) => p.pred); return v.reduce((a, b) => a + b, 0) + 0.5 * Math.max(...v); };
      const [a, b] = pair; const pa = predV(a), pb = predV(b);
      stackPick.push({ right: (pa > pb) === (a.got > b.got), predGap: Math.abs(pa - pb), predA: pa, predB: pb, gotA: a.got, gotB: b.got });
    }
    if (gallery) { const r = evalSet(players.filter((p) => p.gallery), "gallery"); if (r) perGallery.push(r); }
  }
  const xs = rows.map((r) => r.pred), ys = rows.map((r) => r.actual);
  const mae = rows.reduce((a, r) => a + Math.abs(r.pred - r.actual), 0) / rows.length;
  const bias = rows.reduce((a, r) => a + (r.pred - r.actual), 0) / rows.length;
  // Within-match ranking quality: does the model order the 22 starters correctly?
  const byGame = new Map(); for (const r of rows) { const a = byGame.get(r.game.id) ?? []; a.push(r); byGame.set(r.game.id, a); }
  const sp = [...byGame.values()].filter((a) => a.length > 5).map((a) => spearman(a.map((r) => r.pred), a.map((r) => r.actual)));
  const summ = (L) => ({
    n: L.length,
    ratio: L.reduce((a, x) => a + x.ratio, 0) / L.length,
    rand: L.reduce((a, x) => a + x.rand, 0) / L.length,
    near90: L.filter((x) => x.ratio >= 0.9).length / L.length,
    near80: L.filter((x) => x.ratio >= 0.8).length / L.length,
    best: L.filter((x) => x.ratio >= 0.999).length / L.length,
    pctile: L.reduce((a, x) => a + x.pctile, 0) / L.length,
    capTop: L.filter((x) => x.capTopOfFive).length / L.length,
    capTop3: L.filter((x) => x.capTop3).length / L.length,
  });
  return { cfg, rows, perMatch, perTeam, n: rows.length, missingHist, mae, bias, r: pearson(xs, ys), spearman: sp.reduce((a, b) => a + b, 0) / sp.length, match: summ(perMatch), team: summ(perTeam), gal: perGallery.length ? summ(perGallery) : null, stackPick };
}

const results = VARIANTS.map((c) => run(c));
const app = results[0];
const f1 = (x) => x.toFixed(1), f2 = (x) => x.toFixed(2), pc = (x) => `${Math.round(x * 100)}%`;
const out = [];
out.push(`# Backtest ${LEAGUE_NAME} dal ${SEASON_START.slice(0, 10)}`);
out.push(`Partite: ${target.length} (dal ${target[0].date.slice(0, 10)} al ${target.at(-1).date.slice(0, 10)}), titolari valutati: ${app.n}, senza storico: ${app.missingHist}\n`);
out.push(`| Variante | Errore medio (pt) | Correlazione | Ordine nella partita | Lineup partita: % del massimo | ≥90% del max | Capitano top dei 5 | Lineup squadra: % max | Squadra ≥90% |`);
out.push(`|---|---|---|---|---|---|---|---|---|`);
for (const r of results) out.push(`| ${r.cfg.name} | ${f1(r.mae)} | ${f2(r.r)} | ${f2(r.spearman)} | ${pc(r.match.ratio)} | ${pc(r.match.near90)} | ${pc(r.match.capTop)} | ${pc(r.team.ratio)} | ${pc(r.team.near90)} |`);
out.push("");
out.push(`## Modello attuale, dettagli`);
out.push(`- Una formazione casuale (stessi titolari) fa in media il ${pc(app.match.rand)} del massimo per partita e il ${pc(app.team.rand)} per squadra: il modello fa ${pc(app.match.ratio)} e ${pc(app.team.ratio)}`);
const sp = (r) => { const L = r.stackPick; const big = L.filter((x) => x.predGap > 25); return `scelta della squadra giusta da stackare: ${pc(L.filter((x) => x.right).length / L.length)} delle partite (${pc(big.filter((x) => x.right).length / big.length)} quando il modello vede >25 pt di differenza, ${big.length} partite); correlazione previsto/reale del totale stack ${f2(pearson(L.flatMap((x) => [x.predA, x.predB]), L.flatMap((x) => [x.gotA, x.gotB])))}`; };
for (const r of results.filter((x, i) => i === 0 || /Proposta|Combinato:/.test(x.cfg.name))) out.push(`- ${r.cfg.name}: ${sp(r)}; quota del vantaggio possibile catturata (vs casuale): partita ${pc((r.match.ratio - r.match.rand) / (1 - r.match.rand))}, squadra ${pc((r.team.ratio - r.team.rand) / (1 - r.team.rand))}`);
const MID = target[Math.floor(target.length / 2)].date;
const halves = (r) => [0, 1].map((i) => { const a = r.rows.filter((x) => (i ? x.game.date >= MID : x.game.date < MID)); return f2(pearson(a.map((x) => x.pred), a.map((x) => x.actual))); }).join(" → ");
out.push(`- Controllo anti-overfitting (correlazione prima metà → seconda metà, divise al ${MID.slice(0, 10)}): attuale ${halves(results[0])}, combinato ${halves(results.at(-1))}`);
out.push(`- Distorsione media (previsto − reale): ${f1(app.bias)} pt`);
out.push(`- Lineup per partita: migliore in assoluto ${pc(app.match.best)}, ≥80% del max ${pc(app.match.near80)}, batte in media il ${pc(app.match.pctile)} delle formazioni casuali; capitano tra i 3 migliori della partita ${pc(app.match.capTop3)}`);
out.push(`- Lineup full-stack di una squadra: migliore ${pc(app.team.best)}, ≥80% ${pc(app.team.near80)}, batte il ${pc(app.team.pctile)} delle casuali, capitano top dei 5 ${pc(app.team.capTop)}`);
const byPos = {};
for (const r of app.rows) { const a = (byPos[r.pos] ??= []); a.push(r); }
out.push(`\n| Ruolo | N | Previsto medio | Reale medio | Errore medio | Correlazione |`);
out.push(`|---|---|---|---|---|---|`);
for (const [pos, a] of Object.entries(byPos))
  out.push(`| ${pos} | ${a.length} | ${f1(a.reduce((s, r) => s + r.pred, 0) / a.length)} | ${f1(a.reduce((s, r) => s + r.actual, 0) / a.length)} | ${f1(a.reduce((s, r) => s + Math.abs(r.pred - r.actual), 0) / a.length)} | ${f2(pearson(a.map((r) => r.pred), a.map((r) => r.actual)))} |`);
// By month (early season has less data).
const byMonth = {};
for (const m of app.perMatch) { const k = m.game.date.slice(0, 7); (byMonth[k] ??= []).push(m); }
out.push(`\n| Mese | Partite | Lineup % del max | ≥90% |`);
out.push(`|---|---|---|---|`);
for (const [k, a] of Object.entries(byMonth)) out.push(`| ${k} | ${a.length} | ${pc(a.reduce((s, x) => s + x.ratio, 0) / a.length)} | ${pc(a.filter((x) => x.ratio >= 0.9).length / a.length)} |`);
// Home vs away, sub-60-minute starters (subbed off early = big misses).
const short = app.rows.filter((r) => r.mins < 60);
out.push(`\n- Titolari usciti prima del 60': ${pc(short.length / app.n)}; errore medio su di loro ${f1(short.reduce((s, r) => s + Math.abs(r.pred - r.actual), 0) / short.length)} pt`);
if (gallery) {
  const gr = app.rows.filter((r) => r.gallery);
  out.push(`- Solo galleria: ${gr.length} titolari con carta tua, errore medio ${f1(gr.reduce((s, r) => s + Math.abs(r.pred - r.actual), 0) / gr.length)} pt, correlazione ${f2(pearson(gr.map((r) => r.pred), gr.map((r) => r.actual)))}`);
  if (app.gal) out.push(`- Lineup solo con le tue carte (${app.gal.n} partite in cui era possibile): ${pc(app.gal.ratio)} del massimo con le tue carte, ≥90% in ${pc(app.gal.near90)}, capitano top dei 5 ${pc(app.gal.capTop)}`);
}
// Biggest misses of the captain pick.
out.push(`\n## Esempi: ultime 10 partite (lineup suggerita vs migliore possibile)`);
for (const m of app.perMatch.slice(-10)) {
  const nm = (p) => p.slug.split("-").slice(0, 2).join(" ");
  const tn = (t) => t.split("-").slice(0, t.startsWith("real") || t.startsWith("atletico") || t.startsWith("rayo") || t.startsWith("celta") ? 2 : 1).join(" ");
  out.push(`- ${tn(m.game.homeTeam.slug)}–${tn(m.game.awayTeam.slug)} ${m.game.date.slice(0, 10)}: ${f1(m.got)} / ${f1(m.max)} pt (${pc(m.ratio)}), capitano ${nm(m.capPred)} ${f1(m.capPred.actual)}`);
}
const text = out.join("\n");
console.log(text);
fs.writeFileSync(path.join(DIR, "report.md"), text);
fs.writeFileSync(path.join(DIR, "rows.csv"), "game,date,player,team,pos,home,pred,actual,mins\n" + app.rows.map((r) => [r.game.id, r.game.date, r.slug, r.team, r.pos, r.home ? 1 : 0, r.pred.toFixed(1), r.actual, r.mins].join(",")).join("\n"));
// Base predictions for the feature study (backtest2.mjs).
const comb = results.at(-1);
const combBy = new Map(comb.rows.map((r) => [`${r.game.id}|${r.slug}`, r.pred]));
fs.writeFileSync(path.join(DIR, "base.json"), JSON.stringify(app.rows.map((r) => ({ g: r.game.id, p: r.slug, t: r.team, pos: r.pos, home: r.home, app: r.pred, comb: combBy.get(`${r.game.id}|${r.slug}`), y: r.actual, mins: r.mins, gal: r.gallery }))));
