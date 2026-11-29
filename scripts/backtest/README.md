# Backtest LaLiga

Rebuilds, for every LaLiga game of this season, the prediction the app would have made **before kick-off**
(club form with the last 3 games weighted more, more L15 when games were missed, national-team games left out,
what the opponent conceded by role and side in its previous 5 league games, home edge, official starters only),
then compares it with the real Sorare scores.

```bash
npm ci
npx -y tsx scripts/backtest/fetch.ts   # needs api.sorare.com; ~10-15 min anonymously, resumable (cache in data/cache)
npx -y tsx scripts/backtest/run.ts     # writes scripts/backtest/data/report.md and report.json
```

Offline check with fake data: `npx -y tsx scripts/backtest/fake.ts && npx -y tsx scripts/backtest/run.ts scripts/backtest/data/fake.json`.

## Notes

- No leakage: form uses only history entries dated before the game; the opponent table uses only earlier games.
- `run.ts` checks that its formula equals `projectPlayer` from `src/lib/scoring.ts` ("differenza max" ≈ 0).
- Only players with ≥ 3 earlier club games are judged. Card bonuses and the cap are ignored (all players of both teams).
- Lineup = Hot Streak shape (GK, DEF, MID, FWD, Extra outfield), captain +50%, compared with the best lineup in hindsight.
- Env: `SEASON_START` (default 2026-08-01), `HISTORY_LAST` (default 40 games per player), `SORARE_API_KEY` (optional, faster).
- Fields not used by the app before (could need a tweak if Sorare rejects them): `PlayerGameScore.anyGame { id date }`,
  `playerGameScores(last: 40)` (falls back to 25 automatically).
