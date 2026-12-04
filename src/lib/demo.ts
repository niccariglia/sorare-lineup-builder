import type { CardInfo, GalleryData, LeaderboardRules, PlayerInfo, Position } from "./types";

/** Deterministic fake gallery, used with username "demo" to try the UI without calling Sorare. */
export function demoGallery(): GalleryData {
  let seed = 7;
  const r = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const POS: Position[] = ["Goalkeeper", "Defender", "Defender", "Midfielder", "Midfielder", "Forward"];
  const clubs = ["Inter", "Milan", "Napoli", "Juventus", "Roma", "Atalanta", "Lazio", "Fiorentina"];
  const statuses = ["STARTER", "STARTER", "REGULAR", "SUPER_SUBSTITUTE", "SUBSTITUTE", "NOT_PLAYING"];
  const players: Record<string, PlayerInfo> = {};
  const cards: CardInfo[] = [];
  for (let i = 0; i < 90; i++) {
    const club = clubs[i % clubs.length];
    const opp = clubs[(i + 1) % clubs.length];
    const l15 = Math.round(25 + r() * 50);
    const slug = `giocatore-${i + 1}`;
    players[slug] = {
      slug,
      name: `Giocatore ${i + 1}`,
      position: POS[i % POS.length],
      age: 19 + Math.floor(r() * 15),
      clubSlug: club.toLowerCase(),
      clubName: club,
      leagueSlug: "laliga-es",
      l5: Math.max(0, Math.round(l15 + (r() - 0.5) * 30)),
      l15,
      apps5: Math.floor(r() * 6),
      apps15: Math.floor(r() * 16),
      playingStatus: statuses[Math.floor(r() * statuses.length)],
      projectedScore: null,
      starterOdds: null,
      subOdds: null,
      injured: r() < 0.06,
      injuryNote: "Infortunio muscolare",
      suspended: false,
      games: [{ date: new Date(Date.now() + (1 + (i % 4)) * 3600_000 + (i % 4 >= 2 ? 86_400_000 : 0)).toISOString(), home: i % 2 === 0, opponentSlug: opp.toLowerCase(), opponentName: opp, competitionSlug: "laliga-es" }],
      teamRank: 1 + (i % 20),
      opponentRank: 1 + ((i + 7) % 20),
      side: POS[i % POS.length] === "Goalkeeper" ? null : (["L", "C", "R"] as const)[i % 3],
      matchup: null,
    };
    const pl = players[slug];
    const key = pl.position === "Goalkeeper" ? pl.position : `${pl.position}-${pl.side}`;
    const baseline = 40 + r() * 15;
    const conceded = baseline * (0.75 + r() * 0.55);
    const factor = Math.min(1.2, Math.max(0.85, (conceded * 5 + baseline * 3) / 8 / baseline));
    pl.matchup = { opponentName: opp, key, conceded, baseline, games: 5, factor };
    const nCards = r() < 0.2 ? 2 : 1;
    for (let k = 0; k < nCards; k++) {
      const rare = r() < 0.3;
      cards.push({
        slug: `${slug}-${rare ? "rare" : "limited"}-${k}`,
        playerSlug: slug,
        rarity: rare ? "rare" : "limited",
        seasonYear: k ? 2025 : 2026,
        inSeason: !k,
        positions: [players[slug].position],
        seasonBonus: k ? 0 : 0.05,
        xpBonus: Math.floor(r() * 4) / 100,
        collectionBonus: Math.floor(r() * 5) / 100,
        pictureUrl: null,
      });
    }
  }
  const five: Position[][] = [["Goalkeeper"], ["Defender"], ["Midfielder"], ["Forward"], ["Defender", "Midfielder", "Forward"]];
  const seven: Position[][] = [["Goalkeeper"], ["Defender"], ["Defender"], ["Midfielder"], ["Midfielder"], ["Forward"], ["Defender", "Midfielder", "Forward"]];
  const lb = (slug: string, name: string, rarity: string, o: Partial<LeaderboardRules>): LeaderboardRules => ({
    slug, name, rarityType: rarity, rarities: rarity === "rare" ? ["unique", "super_rare", "rare"] : ["unique", "super_rare", "rare", "limited"],
    competitions: [], maxAge: null, cap: null, capAverage: "l15", slots: five, minInSeason: 0, captainBonus: 0.5,
    useSeasonBonus: true, useXpBonus: true, useCollectionBonus: true, teamsCap: 4, summary: "", ...o,
  });
  return {
    userSlug: "demo",
    nickname: "demo",
    fixture: { slug: "demo-gw", name: "Game Week demo", startDate: "2026-12-01T15:00:00Z", endDate: "2026-12-04T14:59:00Z" },
    leaderboards: [
      lb("demo-allstar-rare", "All Star – Rare", "rare", { slots: seven, summary: "7x Carta Rare e Capitano" }),
      lb("demo-in_season_spain_limited", "LaLiga – Limited", "limited", { competitions: ["laliga-es"], minInSeason: 4, summary: "5x Carte Limited, Capitano, Min 4 carte In-Season" }),
      lb("demo-cap-limited", "Cap 260", "limited", { cap: 260, captainBonus: 0.2, useSeasonBonus: false, useXpBonus: false, useCollectionBonus: false, summary: "5x Carte Limited, Capitano e Limite di 260 punti" }),
      lb("demo-u23-limited", "Under 23 – Limited", "limited", { slots: seven, maxAge: 23, summary: "7x Carta Limited, Età massima di 23 e Capitano" }),
    ],
    cards,
    players,
    defences: Object.fromEntries(
      clubs.map((c, ci) => {
        const table: Record<string, import("./types").Matchup> = {};
        ["Goalkeeper", "Defender-L", "Defender-C", "Defender-R", "Midfielder-L", "Midfielder-C", "Midfielder-R", "Forward-L", "Forward-C", "Forward-R"].forEach((key, ki) => {
          const baseline = 45;
          const conceded = baseline * (0.8 + (((ci * 7 + ki * 3) % 10) / 10) * 0.5);
          table[key] = { opponentName: c, key, conceded, baseline, games: 5, factor: Math.min(1.2, Math.max(0.85, (conceded * 5 + baseline * 3) / 8 / baseline)) };
        });
        return [c.toLowerCase(), { slug: c.toLowerCase(), name: c, table }];
      }),
    ),
    stepTargets: { "premier-league-gb-eng": 430, "laliga-es": 470, set: 360 },
    stepLists: { "premier-league-gb-eng": [320, 360, 380, 400, 430, 450, 550], "laliga-es": [320, 360, 380, 420, 440, 470, 550], set: [260, 300, 330, 360, 400] },
    fetchedAt: new Date().toISOString(),
    apiCalls: 0,
    usedApiKey: false,
  };
}

/** Demo data in the shape the app loads (used with DEMO_DATA=1 for local UI checks). */
export function demoHotStreak() {
  const g = demoGallery();
  return { userSlug: g.userSlug, nickname: g.nickname, weeks: [g], fetchedAt: g.fetchedAt, apiCalls: 0, usedApiKey: false };
}
