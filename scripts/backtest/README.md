# LaLiga backtest

Replays every LaLiga game of the season with the app's rules (form, club L15, national-team games left out,
opponent concessions by role/side, home edge), using only pre-kickoff data, and compares with real SO5 scores.

    node scripts/backtest/fetch.mjs data-dir     # ~35 min anonymous (one call per player is an API rule), resumable
    node scripts/backtest/gallery.mjs data-dir   # optional: Nic's LaLiga card players
    node scripts/backtest/backtest.mjs data-dir  # seconds; writes data-dir/report.md and rows.csv

Note: `playerGameScores(last:)` is capped at 15 by Sorare, so the history uses `allPlayerGameScores` (one player per query).
