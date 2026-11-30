// Saves the players of Nic's LaLiga cards (gallery-only view of the backtest). Usage: node scripts/backtest/gallery.mjs [dataDir]
import fs from "node:fs";
import path from "node:path";
const DIR = process.argv[2] ?? "scripts/backtest/data";
const USER = "nic-cariglia";
const games = JSON.parse(fs.readFileSync(path.join(DIR, "games.json"), "utf8")).filter((g) => g.date >= "2026-08-01");
const teams = [...new Set(games.flatMap((g) => [g.homeTeam.slug, g.awayTeam.slug]))];
const players = new Set();
let after = null;
for (let page = 0; page < 200; page++) {
  await new Promise((r) => setTimeout(r, 3300));
  const res = await fetch("https://api.sorare.com/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      query: `query($a:String,$t:[String!]){ user(slug:"${USER}"){ cards(first:40, after:$a, sport:FOOTBALL, teamSlugs:$t){ pageInfo{hasNextPage endCursor} nodes{ anyPlayer{ slug } } } } }`,
      variables: { a: after, t: teams },
    }),
  });
  const b = await res.json();
  if (!b.data) throw new Error(JSON.stringify(b.errors));
  const c = b.data.user.cards;
  for (const n of c.nodes) if (n.anyPlayer) players.add(n.anyPlayer.slug);
  if (!c.pageInfo.hasNextPage) break;
  after = c.pageInfo.endCursor;
}
fs.writeFileSync(path.join(DIR, "gallery.json"), JSON.stringify([...players]));
console.log(`${players.size} LaLiga players in the gallery (${teams.length} teams)`);
