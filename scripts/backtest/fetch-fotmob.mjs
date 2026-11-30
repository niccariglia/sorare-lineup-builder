// Downloads FotMob player xG / xA for every finished league game of the given seasons (for the backtest only).
// Usage: node fetch-fotmob.mjs <dataDir> <leagueId: 87 LaLiga, 47 Premier> <season> [<season>...]
// Writes <dataDir>/fotmob/<matchId>.json = { date, home, away, players: [[name, team, minutes, xG, xA, goals, assists, isGK]] }
// Resumable; one request per ~1.2 s.
import fs from "node:fs";
import path from "node:path";
const [DIR, LEAGUE, ...SEASONS] = process.argv.slice(2);
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";
const out = path.join(DIR, "fotmob");
fs.mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(url, { headers: { "user-agent": UA, accept: "application/json" } });
    if (r.ok) return r.json();
    console.error(r.status, url);
    await sleep(5000 * (i + 1));
  }
  return null;
}
const stat = (p, key) => {
  for (const sec of p.stats ?? []) for (const s of Object.values(sec.stats ?? {})) if (s.key === key) return s.stat?.value ?? 0;
  return 0;
};
for (const season of SEASONS) {
  const lg = await get(`https://www.fotmob.com/api/data/leagues?id=${LEAGUE}&season=${encodeURIComponent(season)}`);
  const matches = (lg?.fixtures?.allMatches ?? []).filter((m) => m.status?.finished && !m.status?.cancelled);
  console.log(season, matches.length, "partite");
  let n = 0;
  for (const m of matches) {
    const f = path.join(out, `${m.id}.json`);
    if (fs.existsSync(f)) continue;
    const d = await get(`https://www.fotmob.com/api/data/matchDetails?matchId=${m.id}`);
    await sleep(1200);
    if (!d) continue;
    const players = Object.values(d.content?.playerStats ?? {}).map((p) => [
      p.name, p.teamName, stat(p, "minutes_played"), stat(p, "expected_goals"), stat(p, "expected_assists"), stat(p, "goals"), stat(p, "assists"), p.isGoalkeeper ? 1 : 0,
    ]);
    fs.writeFileSync(f, JSON.stringify({ date: m.status.utcTime, home: m.home.name, away: m.away.name, players }));
    if (++n % 50 === 0) console.log(season, n);
  }
}
console.log("done");
