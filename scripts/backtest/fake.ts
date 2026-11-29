/** Synthetic dataset to test run.ts without the network: npx -y tsx scripts/backtest/fake.ts */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mulberry32, type Dataset, type GameRec, type HistRec } from "./model";

const rnd = mulberry32(7);
const teams = Array.from({ length: 20 }, (_, i) => `team-${i}`);
const POS = ["Goalkeeper", "Defender", "Defender", "Defender", "Defender", "Midfielder", "Midfielder", "Midfielder", "Forward", "Forward", "Forward"] as const;
const PLACES = [1, 2, 5, 6, 3, 4, 8, 10, 7, 9, 11];
const skill = new Map<string, number>();
const games: GameRec[] = [];
const histories: Record<string, HistRec[]> = {};
const start = Date.parse("2026-08-15T18:00:00Z");
for (let round = 0; round < 14; round++) {
  const order = [...teams].sort(() => rnd() - 0.5);
  for (let i = 0; i < 10; i++) {
    const [h, a] = [order[2 * i], order[2 * i + 1]];
    const id = `g-${round}-${i}`;
    const date = new Date(start + round * 7 * 86400_000 + i * 3600_000).toISOString();
    const rows = [h, a].flatMap((t) => POS.map((pos, k) => {
      const player = `${t}-p${k}`;
      if (!skill.has(player)) skill.set(player, 30 + rnd() * 40);
      const score = Math.max(0, skill.get(player)! + (rnd() - 0.5) * 50);
      (histories[player] ??= []).push({ gameId: id, date, competition: "laliga-es", score });
      return { player, team: t, position: pos, formationPlace: PLACES[k], minutes: 90, score, starter: true };
    }));
    games.push({ id, date, league: "laliga-es", home: h, away: a, homeName: h, awayName: a, homeGoals: 1, awayGoals: 1, officialXI: true, rows });
  }
}
const d: Dataset = { fetchedAt: new Date().toISOString(), league: "laliga-es", games, histories, names: {}, gallery: [...skill.keys()].filter(() => rnd() < 0.3) };
mkdirSync(join(__dirname, "data"), { recursive: true });
writeFileSync(join(__dirname, "data", "fake.json"), JSON.stringify(d));
console.log("data/fake.json", games.length, "games");
