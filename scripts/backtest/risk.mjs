// Risk study: how much players of the same match go well or badly together, and whether picking the lineup
// by "chance of reaching the step" (aggressive) or by "safe floor" (moderate) beats picking by expected points.
// Input: rows-risk.json written by match-model.mjs (DUMP=1). Parameters are fitted on the previous season only
// (before FIT_UNTIL) and tested on the current one, so nothing is learned from the games being judged.
import fs from "node:fs";
import path from "node:path";

const DIR = process.argv[2];
const FIT_UNTIL = process.env.FIT_UNTIL ?? "2026-07-01";
const rows = JSON.parse(fs.readFileSync(path.join(DIR, "rows-risk.json"), "utf8"));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const P = ["Goalkeeper", "Defender", "Midfielder", "Forward"], S = { Goalkeeper: "G", Defender: "D", Midfielder: "M", Forward: "F" };
const pred = (r) => r.strong ?? r.model;
// FIT_DIR: fit the risk parameters on another league (all of it) and test on every game of this one.
const fitRows = process.env.FIT_DIR ? JSON.parse(fs.readFileSync(path.join(process.env.FIT_DIR, "rows-risk.json"), "utf8")) : rows.filter((r) => r.date < FIT_UNTIL);
const testRows = rows.filter((r) => (process.env.FIT_DIR || r.date >= FIT_UNTIL) && r.strong != null);

/* ---------- 1. spread of each player's score around the prediction ---------- */
// sd = a + b * prediction, per role (players expected to score more also swing more).
const sdModel = {};
for (const pos of P) {
  const R = fitRows.filter((r) => r.pos === pos);
  const bins = [[0, 40], [40, 50], [50, 60], [60, 200]].map(([lo, hi]) => {
    const B = R.filter((r) => pred(r) >= lo && pred(r) < hi);
    return { m: mean(B.map(pred)), sd: Math.sqrt(mean(B.map((r) => (r.y - pred(r)) ** 2))), n: B.length };
  }).filter((b) => b.n > 30);
  const mx = mean(bins.map((b) => b.m)), my = mean(bins.map((b) => b.sd));
  const b = bins.reduce((a, x) => a + (x.m - mx) * (x.sd - my), 0) / bins.reduce((a, x) => a + (x.m - mx) ** 2, 0);
  sdModel[pos] = { a: my - b * mx, b };
}
const sdOf = (r) => Math.max(8, sdModel[r.pos].a + sdModel[r.pos].b * pred(r));

/* ---------- 2. how players of the same match move together ---------- */
const byGame = (R) => { const m = new Map(); for (const r of R) (m.get(r.g) ?? m.set(r.g, []).get(r.g)).push(r); return m; };
const key = (a, b, same) => `${same ? "same" : "opp"}:${[S[a.pos], S[b.pos]].sort().join("")}`;
const acc = {};
for (const ps of byGame(fitRows).values())
  for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
    const a = ps[i], b = ps[j], k = key(a, b, a.t === b.t);
    const za = (a.y - pred(a)) / sdOf(a), zb = (b.y - pred(b)) / sdOf(b);
    (acc[k] ??= { s: 0, n: 0 }); acc[k].s += za * zb; acc[k].n++;
  }
const corr = Object.fromEntries(Object.entries(acc).map(([k, v]) => [k, v.s / v.n]));

/* ---------- 3. lineup choice on the test season ---------- */
const phi = (x) => 0.5 * (1 + Math.tanh(0.7978845608 * (x + 0.044715 * x ** 3)));
function lineups(ps) {
  const by = { G: [], D: [], M: [], F: [] }; for (const p of ps) by[S[p.pos]].push(p);
  const outf = [...by.D, ...by.M, ...by.F], out = [];
  for (const g of by.G) for (const d of by.D) for (const m of by.M) for (const f of by.F) for (const x of outf) {
    if (x === d || x === m || x === f) continue;
    const own = { D: d, M: m, F: f }[S[x.pos]]; if (outf.indexOf(x) < outf.indexOf(own)) continue;
    const five = [g, d, m, f, x];
    for (let c = 0; c < 5; c++) {
      const w = five.map((_, i) => (i === c ? 1.5 : 1));
      let mu = 0, v = 0;
      for (let i = 0; i < 5; i++) { mu += w[i] * pred(five[i]); for (let j = 0; j < 5; j++) {
        const rho = i === j ? 1 : corr[key(five[i], five[j], five[i].t === five[j].t)] ?? 0;
        v += w[i] * w[j] * rho * sdOf(five[i]) * sdOf(five[j]); } }
      out.push({ five, w, mu, sd: Math.sqrt(v), real: five.reduce((a, p, i) => a + w[i] * p.y, 0) });
    }
  }
  return out;
}
const STRATS = {
  "Attuale (max punti attesi, modello Gimme5)": null, // handled separately with the old prediction
  "Max punti attesi (manager più forte)": (L) => L.mu,
  "Moderata (punteggio sicuro: attesi − 1 dev. std.)": (L) => L.mu - L.sd,
  "Aggressiva step 350 (max probabilità ≥350)": (L) => phi((L.mu - 350) / L.sd),
  "Aggressiva step 400 (max probabilità ≥400)": (L) => phi((L.mu - 400) / L.sd),
};
const res = Object.fromEntries(Object.keys(STRATS).map((k) => [k, []]));
for (const ps of byGame(testRows).values()) {
  // Nic stacks one match: the lineup can use players of either team of the game.
  const L = lineups(ps);
  if (!L.length) continue;
  for (const [name, f] of Object.entries(STRATS)) {
    let best;
    if (!f) { // old way: expected points of the current model, captain = highest expected
      best = L.reduce((a, b) => { const va = a.five.reduce((s, p, i) => s + a.w[i] * p.model, 0), vb = b.five.reduce((s, p, i) => s + b.w[i] * p.model, 0); return vb > va ? b : a; });
    } else best = L.reduce((a, b) => (f(b) > f(a) ? b : a));
    res[name].push(best);
  }
}
const pc = (x) => `${Math.round(x * 100)}%`, f1 = (x) => x.toFixed(1);
const out = [];
out.push(`# Rischio: aggressiva vs moderata (${path.basename(DIR)}, ${process.env.FIT_DIR ? `parametri dall'altro campionato` : `test dal ${FIT_UNTIL}`}, ${res[Object.keys(res)[0]].length} partite)`);
out.push("", "Correlazioni tra giocatori della stessa partita (stagione precedente):");
out.push(Object.entries(corr).sort().map(([k, v]) => `${k} ${v.toFixed(2)}`).join(", "));
out.push("", "| Formazione | Punti reali medi | Variabilità | ≥300 | ≥350 | ≥400 | Attesi (media) |", "|---|---|---|---|---|---|---|");
for (const [name, L] of Object.entries(res)) {
  const real = L.map((x) => x.real), m = mean(real), sd = Math.sqrt(mean(real.map((x) => (x - m) ** 2)));
  out.push(`| ${name} | ${f1(m)} | ${f1(sd)} | ${pc(mean(real.map((x) => +(x >= 300))))} | ${pc(mean(real.map((x) => +(x >= 350))))} | ${pc(mean(real.map((x) => +(x >= 400))))} | ${f1(mean(L.map((x) => x.mu)))} |`);
}
const maxL = res["Max punti attesi (manager più forte)"];
for (const [name, L] of Object.entries(res)) out.push(`- ${name}: diversa dalla "max punti attesi" nel ${pc(mean(L.map((x, i) => +(x !== maxL[i]))))} delle partite`);
out.push("", "Differenza punti reali rispetto all'attuale, per partita (intervallo al 90%, bootstrap):");
const base = res[Object.keys(res)[0]];
for (const [name, L] of Object.entries(res).slice(1)) {
  const d = L.map((x, i) => x.real - base[i].real), boots = []; let seed = 7;
  const rr = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let i = 0; i < 2000; i++) { let t = 0; for (let j = 0; j < d.length; j++) t += d[Math.floor(rr() * d.length)]; boots.push(t / d.length); }
  boots.sort((a, b) => a - b);
  out.push(`- ${name}: ${f1(mean(d))} (da ${f1(boots[100])} a ${f1(boots[1900])})`);
}
const text = out.join("\n");
console.log(text);
fs.writeFileSync(path.join(DIR, "report-risk.md"), text);
console.log("\nsdModel", JSON.stringify(sdModel), "\ncorr", JSON.stringify(corr));
