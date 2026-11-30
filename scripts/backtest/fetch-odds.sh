#!/bin/sh
# Bookmaker odds (free CSVs from football-data.co.uk): LaLiga (SP1) and Premier League (E0), this and last season, plus upcoming fixtures.
# Usage: sh scripts/backtest/fetch-odds.sh [dataDir]
D=${1:-scripts/backtest/data}/odds; mkdir -p "$D"
for f in 2627/SP1 2526/SP1 2425/SP1 2627/E0 2526/E0 2425/E0; do curl -sL -o "$D/$(echo $f | tr / _).csv" "https://www.football-data.co.uk/mmz4281/$f.csv"; done
curl -sL -o "$D/fixtures.csv" https://www.football-data.co.uk/fixtures.csv
