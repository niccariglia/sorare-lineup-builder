// Detailed per-player stats of every league game (shots, set pieces, minutes...). Usage: node scripts/backtest/fetch-stats.mjs [dataDir]
import fs from "node:fs";
import path from "node:path";
const DIR = process.argv[2] ?? "scripts/backtest/data";
export const STAT_FIELDS = ["minsPlayed", "gameStarted", "formationPlace", "penaltyTaken", "setPieceTaken", "cornerTaken",
  "totalScoringAtt", "ontargetScoringAtt", "bigChanceCreated", "penAreaEntries", "totalPass"];
const games = JSON.parse(fs.readFileSync(path.join(DIR, "games.json"), "utf8"));
const file = path.join(DIR, "stats.json");
const stats = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
// With SORARE_API_KEY a call can hold many games (bigger complexity budget); calls stay spaced so the live site keeps its share of the key.
const KEY = process.env.SORARE_API_KEY;
let per = Number(process.env.PER ?? (KEY ? 10 : 2));
const todo = games.filter((g) => !stats[g.id]);
for (let i = 0; i < todo.length; ) {
  const part = todo.slice(i, i + per);
  await new Promise((r) => setTimeout(r, KEY ? 2000 : 3200));
  const q = `{ football { ${part.map((g, j) => `g${j}: game(id:"${g.id.replace(/^Game:/, "")}"){ playerGameScores { score anyPlayer { slug }
     anyPlayerGameStats { ... on PlayerGameStats { anyTeam { slug } ${STAT_FIELDS.join(" ")} } } } }`).join(" ")} } }`;
  const res = await fetch("https://api.sorare.com/graphql", { method: "POST", headers: { "content-type": "application/json", ...(KEY ? { APIKEY: KEY } : {}) }, body: JSON.stringify({ query: q }) });
  if (res.status === 429 || res.status >= 500) { console.log(`HTTP ${res.status}`); await new Promise((r) => setTimeout(r, 20000)); continue; }
  const b = await res.json();
  if (!b.data) {
    if (/complexity/i.test(b.errors?.[0]?.message) && per > 1) { per--; console.log(`per=${per}`); continue; }
    throw new Error(JSON.stringify(b.errors));
  }
  part.forEach((g, j) => {
    const raw = b.data.football[`g${j}`];
    stats[g.id] = (raw?.playerGameScores ?? []).filter((s) => s.anyPlayer && s.anyPlayerGameStats?.anyTeam)
      .map((s) => ({ p: s.anyPlayer.slug, t: s.anyPlayerGameStats.anyTeam.slug, sc: s.score ?? 0, ...Object.fromEntries(STAT_FIELDS.map((f) => [f, s.anyPlayerGameStats[f] ?? 0])) }));
  });
  i += part.length;
  fs.writeFileSync(file, JSON.stringify(stats));
  console.log(`stats ${Object.keys(stats).length}/${games.length}`);
}
