// Previsioni di TUTTI i giocatori di LaLiga e Premier per le Game Week in arrivo (non solo le carte di Nic).
// SORARE_API_KEY=… NODE_USE_ENV_PROXY=1 npx tsx scripts/export/gw-predictions.mts out.json
import { writeFileSync } from "node:fs";
import { SorareClient } from "../../src/lib/sorare/client";
import { loadHotStreak, TARGET_LEAGUES } from "../../src/lib/sorare/load";
import { projectAll } from "../../src/lib/plan";
import { assumeStarters } from "../../src/lib/scoring";

const c = new SorareClient();
const clubs: string[] = [];
for (const league of TARGET_LEAGUES) {
  const r = await c.query<{ football: { competition: { clubs: { nodes: { slug: string }[] } } } }>(
    `query($s:String!){ football { competition(slug:$s){ clubs(first:30){ nodes{ slug } } } } }`,
    { s: league },
  );
  clubs.push(...r.football.competition.clubs.nodes.map((n) => n.slug));
}
console.error("club", clubs.length);
const slugs: string[] = [];
for (let i = 0; i < clubs.length; i += 4) {
  const part = clubs.slice(i, i + 4);
  const q = part.map((s, j) => `c${j}: club(slug:"${s}"){ activePlayers(first:60){ nodes{ slug } } }`).join(" ");
  const { football: r } = await c.query<{ football: Record<string, { activePlayers: { nodes: { slug: string }[] } }> }>(`{ football { ${q} } }`);
  for (const v of Object.values(r)) slugs.push(...v.activePlayers.nodes.map((n) => n.slug));
}
console.error("giocatori", slugs.length);
const data = await loadHotStreak({ extraPlayerSlugs: slugs, onProgress: (m) => console.error(m) });
const now = Date.now();
const rows = [];
for (const g of data.weeks) {
  const proj = assumeStarters(projectAll(g), g.players);
  for (const p of Object.values(g.players)) {
    if (!TARGET_LEAGUES.includes(p.leagueSlug ?? "")) continue;
    for (const gm of p.games) {
      if (!TARGET_LEAGUES.includes(gm.competitionSlug) || Date.parse(gm.date) <= now) continue;
      const pr = proj[p.slug];
      rows.push({
        gw: g.fixture.name, gwSlug: g.fixture.slug, league: gm.competitionSlug, date: gm.date, home: gm.home,
        club: p.clubName, opponent: gm.opponentName, name: p.name, position: p.position,
        ifStarts: pr?.ifStarts ?? null, start: pr?.startPct ?? null, sources: p.predSources ?? [],
        injured: p.injured, injuryNote: p.injuryNote, suspended: p.suspended, l5: p.clubL5 ?? p.l5, l15: p.clubL15 ?? p.l15,
        reasons: pr?.reasons ?? [],
      });
    }
  }
}
writeFileSync(process.argv[2] ?? "gw-predictions.json", JSON.stringify(rows));
console.error("righe", rows.length, data.weeks.map((w) => w.fixture.slug));
