import { loadHotStreak } from "../../src/lib/sorare/load";
import { writeFileSync } from "fs";
const t0 = Date.now();
const d = await loadHotStreak({ onProgress: (m) => console.log(((Date.now() - t0) / 1000).toFixed(0), m) });
writeFileSync("data.json", JSON.stringify(d));
for (const w of d.weeks) {
  console.log(w.fixture.slug, "lbs", w.leaderboards.map((l) => l.slug), "steps", w.stepTargets);
  const ucl = Object.values(w.players).filter((p) => p.games.some((g) => g.competitionSlug === "uefa-champions-league"));
  console.log("UCL players with cards", ucl.length, ucl.slice(0, 15).map((p) => `${p.name} ${p.clubName} pred=${p.predStart} ${p.predSources}`));
}
console.log("calls", d.apiCalls, "key", d.usedApiKey, (Date.now() - t0) / 1000, "s");
