/**
 * Backtest, step 2: reads data/laliga.json (from fetch.ts) and writes data/report.md + data/report.json.
 *   npx -y tsx scripts/backtest/run.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CURRENT, VARIANTS, errorStats, evalStacks, groupBy, predictAll, withinGameSpearman,
  type Dataset, type Pred,
} from "./model";

const DIR = join(__dirname, "data");
const file = process.argv[2] ?? join(DIR, "laliga.json");
const d: Dataset = JSON.parse(readFileSync(file, "utf8"));
const f1 = (x: number) => x.toFixed(1);
const f2 = (x: number) => x.toFixed(2);
const pc = (x: number) => `${Math.round(x * 100)}%`;
const name = (s: string) => d.names[s] ?? s;

const { preds, maxDiff } = predictAll(d, CURRENT, { checkApp: true });
// Need some history to judge: players with at least 3 earlier club games.
const P = preds.filter((p) => p.priorGames >= 3);
const matchPools = [...groupBy(P, (p) => p.gameId).values()];
const teamPools = [...groupBy(P, (p) => `${p.gameId}|${p.team}`).values()];
const gal = new Set(d.gallery);
const galMatchPools = matchPools.map((g) => g.filter((p) => gal.has(p.player))).filter((g) => g.length >= 5);

const pred = (p: Pred) => p.predicted;
const base = {
  current: errorStats(P),
  formOnly: errorStats(P, (p) => p.formOnly),
  l15: errorStats(P, (p) => p.l15 || p.l5),
  l5: errorStats(P, (p) => p.l5 || p.l15),
};
const stacks = {
  matchCurrent: evalStacks(matchPools, pred),
  matchL15: evalStacks(matchPools, (p) => p.l15 || p.l5),
  teamCurrent: evalStacks(teamPools, pred),
  teamL15: evalStacks(teamPools, (p) => p.l15 || p.l5),
  galleryCurrent: galMatchPools.length ? evalStacks(galMatchPools, pred) : null,
};

// By position and by match factor bucket.
const byPos = [...groupBy(P, (p) => p.position).entries()].map(([k, v]) => ({ k, ...errorStats(v) }));
const bucket = (m: number) => (m < 0.95 ? "difficile (<0,95)" : m > 1.05 ? "facile (>1,05)" : "neutra");
const byMatch = [...groupBy(P, (p) => bucket(p.matchFactor)).entries()].map(([k, v]) => ({
  k, n: v.length, ratio: v.reduce((s, p) => s + p.actual, 0) / v.reduce((s, p) => s + p.formOnly, 0),
  avgFactor: v.reduce((s, p) => s + p.matchFactor, 0) / v.length,
}));
// Early vs late season (less data on opponents early on).
const months = [...groupBy(P, (p) => p.date.slice(0, 7)).entries()].sort().map(([k, v]) => ({ k, ...errorStats(v) }));

// Variants (same filter), for suggested tweaks.
const variants = VARIANTS.map((V) => {
  const vp = predictAll(d, V).preds.filter((p) => p.priorGames >= 3);
  return { name: V.name, err: errorStats(vp), within: withinGameSpearman(vp),
    match: evalStacks([...groupBy(vp, (p) => p.gameId).values()], pred),
    team: evalStacks([...groupBy(vp, (p) => `${p.gameId}|${p.team}`).values()], pred) };
});

// Biggest misses.
const flops = [...P].sort((a, b) => (b.predicted - b.actual) - (a.predicted - a.actual)).slice(0, 10);
const surprises = [...P].sort((a, b) => (b.actual - b.predicted) - (a.actual - a.predicted)).slice(0, 10);
const shortGames = P.filter((p) => p.minutes < 60);

const games = d.games.length;
const md: string[] = [];
md.push(`# Backtest LaLiga · ${d.fetchedAt.slice(0, 10)}`, "");
md.push(`Partite: **${games}** · titolari valutati: **${P.length}** (con almeno 3 partite di club precedenti) · controllo formula app: differenza max ${maxDiff.toExponential(1)}`, "");
md.push("## Errore per giocatore (titolari ufficiali)", "", "| Metodo | Errore medio (MAE) | RMSE | Correlazione | Spearman | Media prevista | Media reale |", "|---|---|---|---|---|---|---|");
for (const [k, e] of [["Regole attuali", base.current], ["Solo forma (senza avversario)", base.formOnly], ["Solo L15", base.l15], ["Solo L5", base.l5]] as const)
  md.push(`| ${k} | ${f1(e.mae)} | ${f1(e.rmse)} | ${f2(e.pearson)} | ${f2(e.spearman)} | ${f1(e.meanPred)} | ${f1(e.meanActual)} |`);
md.push("", `Ordine dei giocatori dentro la stessa partita (Spearman medio): **${f2(withinGameSpearman(P))}**`, "");
md.push("## Formazione “full stack” (GK, DIF, CEN, ATT, Extra; capitano +50%)", "", "| Pool | Pool valutati | % del massimo possibile | Ottimale | ≥90% | ≥80% | A caso | Capitano migliore dei 5 | Capitano top della partita | Punti medi capitano |", "|---|---|---|---|---|---|---|---|---|---|");
const row = (k: string, s: ReturnType<typeof evalStacks>) =>
  md.push(`| ${k} | ${s.pools} | ${pc(s.meanRatio)} | ${pc(s.exact)} | ${pc(s.over90)} | ${pc(s.over80)} | ${pc(s.randomRatio)} | ${pc(s.captainBestOfFive)} | ${pc(s.captainTopOfPool)} | ${f1(s.captainAvg)} |`);
row("Partita intera · regole attuali", stacks.matchCurrent);
row("Partita intera · solo L15", stacks.matchL15);
row("Una squadra · regole attuali", stacks.teamCurrent);
row("Una squadra · solo L15", stacks.teamL15);
if (stacks.galleryCurrent) row("Solo la tua galleria · partita intera", stacks.galleryCurrent);
md.push("", "## Per ruolo", "", "| Ruolo | N | MAE | Correlazione | Distorsione (prev − reale) |", "|---|---|---|---|---|");
for (const r of byPos) md.push(`| ${r.k} | ${r.n} | ${f1(r.mae)} | ${f2(r.pearson)} | ${f1(r.bias)} |`);
md.push("", "## Il fattore avversario funziona?", "", "Rapporto punti reali / forma, per tipo di partita prevista:", "", "| Partita prevista | N | Fattore medio | Reale / forma |", "|---|---|---|---|");
for (const r of byMatch) md.push(`| ${r.k} | ${r.n} | ${f2(r.avgFactor)} | ${f2(r.ratio)} |`);
md.push("", "## Per mese", "", "| Mese | N | MAE | Correlazione |", "|---|---|---|---|");
for (const r of months) md.push(`| ${r.k} | ${r.n} | ${f1(r.mae)} | ${f2(r.pearson)} |`);
md.push("", "## Varianti delle regole (stessi dati)", "", "| Variante | MAE | Correlazione | Ordine in partita | Stack partita % max | Stack squadra % max | Capitano top partita |", "|---|---|---|---|---|---|---|");
for (const v of variants)
  md.push(`| ${v.name} | ${f2(v.err.mae)} | ${f2(v.err.pearson)} | ${f2(v.within)} | ${pc(v.match.meanRatio)} | ${pc(v.team.meanRatio)} | ${pc(v.match.captainTopOfPool)} |`);
md.push("", `Titolari usciti prima del 60': ${shortGames.length} (${pc(shortGames.length / P.length)}), punteggio medio ${f1(shortGames.reduce((s, p) => s + p.actual, 0) / (shortGames.length || 1))}`, "");
md.push("## Flop più grandi", "", ...flops.map((p) => `- ${p.date.slice(0, 10)} ${name(p.player)} (${p.position}) vs ${p.opponent}: previsto ${f1(p.predicted)}, reale ${f1(p.actual)}, ${p.minutes}'`));
md.push("", "## Sorprese più grandi", "", ...surprises.map((p) => `- ${p.date.slice(0, 10)} ${name(p.player)} (${p.position}) vs ${p.opponent}: previsto ${f1(p.predicted)}, reale ${f1(p.actual)}`));

writeFileSync(join(DIR, "report.md"), md.join("\n"));
writeFileSync(join(DIR, "report.json"), JSON.stringify({ base, stacks, byPos, byMatch, months, variants, maxDiff, games, n: P.length }, null, 1));
console.log(md.join("\n"));
