// Weekly self-recalibration of Gimme5 (run by .github/workflows/learn.yml every Tuesday).
//   npx tsx scripts/learn/recalibrate.mts <predictions-branch-dir> <src/lib/model-weights.json>
// 1) reads the predictions saved before kick-off (games/*.json on the `predictions` branch);
// 2) gets the real Sorare scores (cached in results/<gameId>.json once final);
// 3) re-fits the blend weights and keeps them only if they do better on weeks not used to learn;
// 4) writes learn/report.md + learn/latest.json + learn/history.json, and the new weights when adopted.
import fs from "node:fs";
import path from "node:path";
import { buildData, recalibrate, type GameOutcome, type LearnResult } from "../../src/lib/learn";
import { actualTotal, type MatchSnapshot } from "../../src/lib/snapshot";
import type { BlendWeights } from "../../src/lib/scoring";

const [PRED, WEIGHTS] = process.argv.slice(2);
if (!PRED || !WEIGHTS) throw new Error("usage: recalibrate.ts <pred-dir> <weights.json>");
const KEY = process.env.SORARE_API_KEY;
const now = Date.now();
const readJson = <T>(f: string): T => JSON.parse(fs.readFileSync(f, "utf8"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const gamesDir = path.join(PRED, "games");
const snaps = (fs.existsSync(gamesDir) ? fs.readdirSync(gamesDir) : [])
  .filter((f) => f.endsWith(".json"))
  .map((f) => readJson<MatchSnapshot>(path.join(gamesDir, f)))
  // Finished games only (scores get reviewed for a few hours after the final whistle).
  .filter((s) => Date.parse(s.date) < now - 6 * 3600_000);
const withPlayers = snaps.filter((s) => s.players?.length);

type Raw = {
  statusTyped: string;
  playerGameScores: { score: number | null; scoreStatus: string; anyPlayer: { slug: string } | null; anyPlayerGameStats: { gameStarted?: boolean; minsPlayed?: number } | null }[];
};
async function fetchGame(id: string, date: string): Promise<(GameOutcome & { settled: boolean }) | null> {
  const q = `{ football { game(id:"${id}"){ statusTyped playerGameScores { score scoreStatus anyPlayer { slug }
    anyPlayerGameStats { ... on PlayerGameStats { gameStarted minsPlayed } } } } } }`;
  for (let attempt = 0; attempt < 4; attempt++) {
    await sleep(KEY ? 700 : 3500);
    const res = await fetch("https://api.sorare.com/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", ...(KEY ? { APIKEY: KEY } : {}) },
      body: JSON.stringify({ query: q }),
    });
    if (res.status === 429 || res.status >= 500) {
      await sleep(20000);
      continue;
    }
    const b = (await res.json()) as { data?: { football: { game: Raw | null } }; errors?: unknown };
    const g = b.data?.football.game;
    if (!g) {
      console.log(`game ${id}: ${JSON.stringify(b.errors ?? "not found").slice(0, 200)}`);
      return null;
    }
    const players: GameOutcome["players"] = {};
    for (const s of g.playerGameScores)
      if (s.anyPlayer) players[s.anyPlayer.slug] = { score: s.score ?? 0, started: !!s.anyPlayerGameStats?.gameStarted };
    // Sorare can leave scores in "REVIEWING" for days; after 36 hours the changes are tiny, so the game counts.
    const settled = g.playerGameScores.every((s) => s.scoreStatus === "FINAL" || s.scoreStatus === "DID_NOT_PLAY");
    const final = g.statusTyped === "played" && (settled || Date.parse(date) < now - 36 * 3600_000);
    return { final, settled, players };
  }
  return null;
}

const resDir = path.join(PRED, "results");
fs.mkdirSync(resDir, { recursive: true });
const outcomes: Record<string, GameOutcome> = {};
for (const s of withPlayers) {
  const f = path.join(resDir, `${s.gameId}.json`);
  if (fs.existsSync(f)) {
    outcomes[s.gameId] = readJson<GameOutcome>(f);
    continue;
  }
  const o = await fetchGame(s.gameId, s.date);
  if (!o) continue;
  outcomes[s.gameId] = o;
  // Cached for good only once Sorare has stopped reviewing (or a week later).
  if (o.final && (Date.parse(s.date) < now - 7 * 86400_000 || o.settled)) fs.writeFileSync(f, JSON.stringify(o));
}

const W = readJson<{ updatedAt: string; source: string; stepShift?: number; stepShiftPrior?: number; prior: BlendWeights; active: BlendWeights }>(WEIGHTS);

// Step-chance optimism correction: how many points the suggested lineups really land under their expected total.
// Only lineups whose 5 players all started (Nic plays after the official line-ups), pulled toward the initial
// value as if it were worth SHIFT_N0 lineups, so one odd weekend moves it only a little.
const SHIFT_N0 = 60;
const shiftPrior = W.stepShiftPrior ?? 10;
const shiftOld = W.stepShift ?? shiftPrior;
const shiftLineups: { gap: number }[] = [];
for (const s of withPlayers) {
  const o = outcomes[s.gameId];
  if (!o?.final) continue;
  const scores = Object.fromEntries(Object.entries(o.players).map(([k, v]) => [k, v.score]));
  for (const c of s.comps)
    for (const l of c.lineups) {
      if (!l.picks.every((p) => o.players[p.player]?.started)) continue;
      const real = actualTotal(l, c.captainBonus, scores);
      shiftLineups.push({ gap: l.total - real });
    }
}
const shiftN = shiftLineups.length;
const shiftMeasured = shiftN ? shiftLineups.reduce((a, x) => a + x.gap, 0) / shiftN : null;
const stepShift = Math.round(Math.min(25, Math.max(0, (shiftN * (shiftMeasured ?? 0) + SHIFT_N0 * shiftPrior) / (shiftN + SHIFT_N0))) * 10) / 10;
const { rows, games } = buildData(withPlayers, outcomes);
const r = recalibrate(rows, games, W.prior, W.active);
const today = new Date(now).toISOString().slice(0, 10);

const NAMES: Record<string, string> = {
  const: "base fissa",
  l5: "media L5",
  l15: "media L15",
  matchModel: "modello partita (quote)",
  lamOwn: "gol attesi della sua squadra",
  lamOpp: "gol attesi dell'avversario",
  home: "fattore casa",
  Goalkeeper: "correzione portieri",
  Defender: "correzione difensori",
  Midfielder: "correzione centrocampisti",
  Forward: "correzione attaccanti",
};
const f1 = (x: number) => (Math.round(x * 10) / 10).toFixed(1);
const sg = (x: number) => (x >= 0 ? "+" : "") + f1(x);
const fw = (x: number) => (Math.abs(x) >= 1 ? x.toFixed(2) : x.toFixed(3));

function report(r: LearnResult) {
  const L: string[] = [`# Gimme5 — controllo del modello del ${today}`, ""];
  const head = { adopted: "✅ Modello aggiornato", kept: "⏸️ Modello invariato", "too-little-data": "⏳ Ancora pochi dati" }[r.status];
  L.push(`**${head}.** ${r.reason}`, "");
  L.push(`Dati: ${r.rows} titolari confrontati (previsto vs reale) in ${r.weeks.length} settiman${r.weeks.length === 1 ? "a" : "e"}, ${r.lineups} formazioni con le tue carte. Partite salvate senza i dati dei giocatori (prima di questo aggiornamento): ${snaps.length - withPlayers.length}.`, "");
  if (r.test) {
    const t = r.test;
    L.push("## Prova su partite non usate per imparare", "");
    L.push(`- Punti veri per formazione: **${f1(t.ptsLearned)}** con i pesi aggiornati contro ${f1(t.ptsPrior)} con quelli iniziali (**${sg(t.ptsLearned - t.ptsPrior)} punti**, su ${t.lineups} formazioni).`);
    L.push(`- Errore medio sul singolo giocatore: ${f1(t.rmseLearned)} contro ${f1(t.rmsePrior)} punti (${t.rows} titolari).`);
    L.push(`- Fiducia nei pesi iniziali: come ${r.n0} giocatori di dati.`, "");
  }
  L.push("## Probabilità dello step", "");
  L.push(
    shiftN
      ? `- Le formazioni consigliate (tutte titolari) hanno fatto in media **${f1(-(shiftMeasured ?? 0))} punti** rispetto al previsto, su ${shiftN} formazioni. Correzione usata per la % dello step: **${f1(stepShift)} punti** (prima ${f1(shiftOld)}).`
      : `- Nessuna formazione nuova da misurare: correzione invariata (${f1(shiftOld)} punti).`,
    "",
  );
  if (r.changes.length) {
    L.push("## Cosa cambia (punti per formazione se cambiasse solo quello)", "", "| Variabile | Prima | Ora | Punti |", "|---|---|---|---|");
    for (const c of [...r.changes].sort((a, b) => b.points - a.points)) L.push(`| ${NAMES[c.feature] ?? c.feature} | ${fw(c.from)} | ${fw(c.to)} | ${sg(c.points)} |`);
    L.push("");
  }
  return L.join("\n");
}

const md = report(r);
const learnDir = path.join(PRED, "learn");
fs.mkdirSync(learnDir, { recursive: true });
fs.writeFileSync(path.join(learnDir, "report.md"), md + "\n");
const summary = { date: today, stepShift, stepShiftMeasured: shiftMeasured, stepShiftLineups: shiftN, status: r.status, reason: r.reason, rows: r.rows, weeks: r.weeks, lineups: r.lineups, n0: r.n0, test: r.test, changes: r.changes, weights: r.weights };
fs.writeFileSync(path.join(learnDir, "latest.json"), JSON.stringify(summary, null, 1));
const histFile = path.join(learnDir, "history.json");
const hist = fs.existsSync(histFile) ? readJson<unknown[]>(histFile) : [];
fs.writeFileSync(histFile, JSON.stringify([...hist, summary], null, 1));
// The step correction is always updated (it is a measured average, already pulled toward the initial value).
const Wout = { ...W, stepShift: shiftN ? stepShift : shiftOld, stepShiftPrior: shiftPrior };
if (r.status !== "adopted") fs.writeFileSync(WEIGHTS, JSON.stringify(Wout, null, 2) + "\n");
if (r.status === "adopted") {
  const round = (w: BlendWeights) => Object.fromEntries(Object.entries(w).map(([k, v]) => [k, Math.round(v * 10000) / 10000]));
  fs.writeFileSync(WEIGHTS, JSON.stringify({ ...Wout, updatedAt: today, source: `Ricalibrazione settimanale: ${r.rows} titolari, ${r.weeks.length} settimane`, active: round(r.weights) }, null, 2) + "\n");
}
console.log(md);
fs.appendFileSync(process.env.GITHUB_OUTPUT ?? "/dev/null", `status=${r.status}\n`);
