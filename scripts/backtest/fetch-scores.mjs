// Sorare score breakdown of every league game: decisive level, all-around, Sorare's own projection, AA by category.
// Usage: node scripts/backtest/fetch-scores.mjs [dataDir]
import fs from "node:fs";
import path from "node:path";
const DIR = process.argv[2] ?? "scripts/backtest/data";
const games = JSON.parse(fs.readFileSync(path.join(DIR, "games.json"), "utf8"));
const file = path.join(DIR, "scores.json");
const out = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
// With SORARE_API_KEY a call can hold many games (bigger complexity budget); calls stay spaced so the live site keeps its share of the key.
const KEY = process.env.SORARE_API_KEY;
let per = Number(process.env.PER ?? (KEY ? 10 : 2));
const todo = games.filter((g) => !out[g.id]);
for (let i = 0; i < todo.length; ) {
  const part = todo.slice(i, i + per);
  await new Promise((r) => setTimeout(r, KEY ? 2000 : 3200));
  const q = `{ football { ${part.map((g, j) => `g${j}: game(id:"${g.id.replace(/^Game:/, "")}"){ playerGameScores { ... on PlayerGameScore { score allAroundScore projectedScore
     decisiveScore { totalScore } positiveDecisiveStats { stat statValue } negativeDecisiveStats { stat statValue }
 anyPlayer { slug } } } }`).join(" ")} } }`;
  const res = await fetch("https://api.sorare.com/graphql", { method: "POST", headers: { "content-type": "application/json", ...(KEY ? { APIKEY: KEY } : {}) }, body: JSON.stringify({ query: q }) });
  if (res.status === 429 || res.status >= 500) { console.log(`HTTP ${res.status}`); await new Promise((r) => setTimeout(r, 20000)); continue; }
  const b = await res.json();
  if (!b.data) {
    if (/complexity/i.test(b.errors?.[0]?.message) && per > 1) { per--; console.log(`per=${per}`); continue; }
    throw new Error(JSON.stringify(b.errors));
  }
  part.forEach((g, j) => {
    const cat = {};
    out[g.id] = (b.data.football[`g${j}`]?.playerGameScores ?? []).filter((s) => s.anyPlayer).map((s) => {
      const aa = {};
      for (const c of s.allAroundStats ?? []) aa[c.category] = (aa[c.category] ?? 0) + c.totalScore;
      return { p: s.anyPlayer.slug, sc: s.score, aa: s.allAroundScore, proj: s.projectedScore, dec: s.decisiveScore?.totalScore ?? null,
        pos: (s.positiveDecisiveStats ?? []).map((x) => [x.stat, x.statValue]), neg: (s.negativeDecisiveStats ?? []).map((x) => [x.stat, x.statValue]), cat: aa };
    });
  });
  i += part.length;
  fs.writeFileSync(file, JSON.stringify(out));
  console.log(`scores ${Object.keys(out).length}/${games.length}`);
}
