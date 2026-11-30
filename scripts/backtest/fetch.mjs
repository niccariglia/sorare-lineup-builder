// Downloads everything the LaLiga backtest needs from the public Sorare API, with a resumable on-disk cache.
// Usage: node scripts/backtest/fetch.mjs [outDir]   (anonymous: 20 calls/min, so ~30-40 min the first time)
import fs from "node:fs";
import path from "node:path";

const OUT = process.argv[2] ?? "scripts/backtest/data";
// Override with env vars, e.g. LEAGUE=premier-league-gb-eng, or SEASON_START=2025-08-01T00:00:00Z for last season too.
const LEAGUE = process.env.LEAGUE ?? "laliga-es";
const SEASON_START = process.env.SEASON_START ?? "2026-08-01T00:00:00Z"; // games predicted from here
const shift = (iso, months) => { const d = new Date(iso); d.setUTCMonth(d.getUTCMonth() + months); return d.toISOString(); };
const PRIOR_FROM = process.env.PRIOR_FROM ?? shift(SEASON_START, -5); // older league games, only used for opponent concessions early in the season
const HISTORY_FROM = process.env.HISTORY_FROM ?? shift(SEASON_START, -8);
const NOW = new Date().toISOString();
fs.mkdirSync(path.join(OUT, "players"), { recursive: true });

const API_KEY = process.env.SORARE_API_KEY;
// With the key, stay well under its limit: the live site uses the same key.
const GAP = Number(process.env.GAP_MS ?? (API_KEY ? 900 : 3200));
let next = 0, calls = 0;
async function q(query) {
  for (let attempt = 0; ; attempt++) {
    const wait = Math.max(0, next - Date.now());
    next = Math.max(Date.now(), next) + GAP;
    if (wait) await new Promise((r) => setTimeout(r, wait));
    calls++;
    try {
      const headers = { "content-type": "application/json" };
      if (API_KEY) headers.APIKEY = API_KEY;
      const res = await fetch("https://api.sorare.com/graphql", { method: "POST", headers, body: JSON.stringify({ query }) });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (body.errors?.length && !body.data) throw new Error(body.errors[0].message);
      return body.data;
    } catch (e) {
      if (attempt >= 5 || /complexity|doesn't exist|not supported/i.test(String(e.message))) throw e;
      console.warn(`retry after: ${e.message}`);
      await new Promise((r) => setTimeout(r, 15000 * (attempt + 1)));
    }
  }
}
const readJson = (f, d) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : d);
const writeJson = (f, x) => fs.writeFileSync(f, JSON.stringify(x));

// 1) League games, newest first, back to PRIOR_FROM.
const gamesFile = path.join(OUT, "games.json");
let games = readJson(gamesFile, null);
if (!games) {
  games = [];
  let after = null;
  for (;;) {
    const d = await q(`{ football { competition(slug:"${LEAGUE}"){ pastGames(first:50${after ? `, after:"${after}"` : ""}){
      pageInfo{ hasNextPage endCursor } nodes{ id date statusTyped homeTeam{slug} awayTeam{slug} homeGoals awayGoals } } } } }`);
    const pg = d.football.competition.pastGames;
    games.push(...pg.nodes.filter((g) => g.date >= PRIOR_FROM));
    console.log(`games: ${games.length} (oldest ${pg.nodes.at(-1)?.date})`);
    if (!pg.pageInfo.hasNextPage || pg.nodes.at(-1).date < PRIOR_FROM) break;
    after = pg.pageInfo.endCursor;
  }
  games = games.filter((g) => g.statusTyped === "played" && g.homeTeam && g.awayTeam);
  writeJson(gamesFile, games);
}

// 2) Line-ups and scores of every game (4 per call to stay under the anonymous complexity cap).
const detFile = path.join(OUT, "details.json");
const details = readJson(detFile, {});
const todo = games.filter((g) => !details[g.id]);
for (let i = 0; i < todo.length; i += 4) {
  const part = todo.slice(i, i + 4);
  const d = await q(`{ football { ${part
    .map((g, j) => `g${j}: game(id:"${g.id.replace(/^Game:/, "")}"){ playerGameScores { score positionTyped anyPlayer { slug }
      anyPlayerGameStats { ... on PlayerGameStats { formationPlace minsPlayed gameStarted anyTeam { slug } } } } }`)
    .join(" ")} } }`);
  part.forEach((g, j) => {
    const raw = d.football[`g${j}`];
    if (!raw) return;
    // [player, team, position, formationPlace, minutes, started, score]
    details[g.id] = raw.playerGameScores
      .filter((s) => s.anyPlayer && s.anyPlayerGameStats?.anyTeam)
      .map((s) => {
        const st = s.anyPlayerGameStats;
        return [s.anyPlayer.slug, st.anyTeam.slug, s.positionTyped, st.formationPlace ?? 0, st.minsPlayed ?? 0, st.gameStarted ? 1 : 0, s.score ?? 0];
      });
  });
  writeJson(detFile, details);
  console.log(`details: ${Object.keys(details).length}/${games.length}`);
}

// 3) Full score history (all competitions) of every starter of this season's games. One player per call (API rule).
const starters = new Set();
for (const g of games) if (g.date >= SEASON_START) for (const r of details[g.id] ?? []) if (r[5]) starters.add(r[0]);
const list = [...starters].filter((s) => !fs.existsSync(path.join(OUT, "players", `${s}.json`)));
console.log(`players: ${starters.size} starters, ${list.length} to fetch`);
let done = 0;
for (const slug of list) {
  const rows = [];
  let after = null;
  for (let page = 0; page < Number(process.env.HISTORY_PAGES ?? 3); page++) {
    const d = await q(`{ anyPlayer(slug:"${slug}"){ ... on Player { position s: allPlayerGameScores(first: 50, from:"${HISTORY_FROM}", to:"${NOW}"${after ? `, after:"${after}"` : ""}) {
      pageInfo{ hasNextPage endCursor } nodes { ... on PlayerGameScore { score anyGame { id date competition { slug } } } } } } } }`);
    const p = d.anyPlayer;
    if (!p?.s) break;
    for (const n of p.s.nodes) if (n.anyGame) rows.push([n.anyGame.date, n.anyGame.competition?.slug ?? "", n.score ?? 0, n.anyGame.id]);
    if (!p.s.pageInfo.hasNextPage) break;
    after = p.s.pageInfo.endCursor;
  }
  writeJson(path.join(OUT, "players", `${slug}.json`), rows);
  if (++done % 25 === 0) console.log(`players: ${done}/${list.length} (calls ${calls})`);
}
console.log(`done, ${calls} calls`);
