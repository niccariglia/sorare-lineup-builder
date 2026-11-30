// Fits the constants the app uses, on both leagues together (rows-risk.json from match-model.mjs DUMP=1):
// - blend weights of the "strongest manager" (ridge on L5, L15, Sorare projection, match model, goals, home, role);
// - score spread per role (sd = a + b × expected) and how players of one match move together.
import fs from "node:fs";
import path from "node:path";
const rows = process.argv.slice(2).flatMap((d) => JSON.parse(fs.readFileSync(path.join(d, "rows-risk.json"), "utf8"))).filter((r) => r.l5 != null && r.l15 != null);
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const POS = ["Goalkeeper", "Defender", "Midfielder", "Forward"], S = { Goalkeeper: "G", Defender: "D", Midfielder: "M", Forward: "F" };
const feat = (r) => [1, r.l5, r.l15, process.env.NO_PROJ ? r.l15 : r.proj > 0 ? r.proj : r.l15, r.model, r.lamOwn, r.lamOpp, r.home ? 1 : 0, ...POS.map((x) => (r.pos === x ? 1 : 0))];
const k = feat(rows[0]).length, A = Array.from({ length: k }, () => Array(k + 1).fill(0));
for (const r of rows) { const x = feat(r); for (let i = 0; i < k; i++) { for (let j = 0; j < k; j++) A[i][j] += x[i] * x[j]; A[i][k] += x[i] * r.y; } }
for (let i = 1; i < k; i++) A[i][i] += 50;
for (let i = 0; i < k; i++) { let m = i; for (let j = i + 1; j < k; j++) if (Math.abs(A[j][i]) > Math.abs(A[m][i])) m = j; [A[i], A[m]] = [A[m], A[i]];
  for (let j = 0; j < k; j++) if (j !== i) { const f = A[j][i] / A[i][i]; for (let c = i; c <= k; c++) A[j][c] -= f * A[i][c]; } }
const w = A.map((row, i) => row[k] / row[i]);
const names = ["const", "l5", "l15", "sorareProj", "matchModel", "lamOwn", "lamOpp", "home", ...POS];
const pred = (r) => feat(r).reduce((a, x, i) => a + x * w[i], 0);
console.log("weights", JSON.stringify(Object.fromEntries(names.map((n, i) => [n, +w[i].toFixed(4)]))));
const sd = {};
for (const pos of POS) {
  const R = rows.filter((r) => r.pos === pos);
  const bins = [[0, 40], [40, 50], [50, 60], [60, 200]].map(([lo, hi]) => { const B = R.filter((r) => pred(r) >= lo && pred(r) < hi); return B.length > 30 ? { m: mean(B.map(pred)), sd: Math.sqrt(mean(B.map((r) => (r.y - pred(r)) ** 2))) } : null; }).filter(Boolean);
  const mx = mean(bins.map((b) => b.m)), my = mean(bins.map((b) => b.sd));
  const b = bins.reduce((a, x) => a + (x.m - mx) * (x.sd - my), 0) / bins.reduce((a, x) => a + (x.m - mx) ** 2, 0);
  sd[pos] = { a: +(my - b * mx).toFixed(2), b: +b.toFixed(3) };
}
console.log("sd", JSON.stringify(sd));
const sdOf = (r) => Math.max(8, sd[r.pos].a + sd[r.pos].b * pred(r));
const acc = {}, byG = new Map(); for (const r of rows) (byG.get(r.g) ?? byG.set(r.g, []).get(r.g)).push(r);
for (const ps of byG.values()) for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
  const a = ps[i], b = ps[j], kk = `${a.t === b.t ? "same" : "opp"}:${[S[a.pos], S[b.pos]].sort().join("")}`;
  (acc[kk] ??= { s: 0, n: 0 }); acc[kk].s += ((a.y - pred(a)) / sdOf(a)) * ((b.y - pred(b)) / sdOf(b)); acc[kk].n++;
}
console.log("corr", JSON.stringify(Object.fromEntries(Object.entries(acc).sort().map(([kk, v]) => [kk, +(v.s / v.n).toFixed(2)]))));
