import { describe, expect, it } from "vitest";
import { editionBonusOf, setLeaderboards, weekLeaderboards } from "../sorare/load";
import { cardMultiplier } from "../scoring";
import type { LeaderboardRules } from "../types";

const lb = (slug: string, competitions: string[]): LeaderboardRules => ({
  slug,
  name: slug,
  rarityType: slug.endsWith("_rare") ? "rare" : "limited",
  rarities: ["limited"],
  competitions,
  maxAge: null,
  cap: null,
  capAverage: "l15",
  slots: [],
  minInSeason: 4,
  captainBonus: 0.5,
  useSeasonBonus: true,
  useXpBonus: true,
  useCollectionBonus: true,
  teamsCap: null,
  summary: "",
});

const all = [
  lb("gw35-seasonal-spain-in_season_spain_limited", ["laliga-es"]),
  lb("gw35-seasonal-spain-in_season_spain_rare", ["laliga-es"]),
  lb("gw36-seasonal-england-in_season_england_limited", ["premier-league-gb-eng"]),
];
const laliga = { competition: { slug: "laliga-es" } };
const premier = { competition: { slug: "premier-league-gb-eng" } };

describe("weekLeaderboards", () => {
  it("adds the Champions League Hot Streak (LaLiga rules, Champions League games) only for a user with that track", () => {
    const ucl = { competition: { slug: "uefa-champions-league" } };
    const out = weekLeaderboards("gw37", all, new Set(), [ucl]);
    expect(out.map((l) => l.slug)).toEqual(["gw37-pro-in_season_europe_limited", "gw37-pro-in_season_europe_rare"]);
    expect(out[0].competitions).toEqual(["uefa-champions-league"]);
    expect(out[0].minInSeason).toBe(4);
    expect(weekLeaderboards("gw37", all, new Set(), [ucl], false)).toEqual([]);
  });
  it("adds the LaLiga Pro Hot Streak when the week has LaLiga games but no LaLiga In-Season competition", () => {
    const out = weekLeaderboards("gw36", all, new Set([all[2].slug]), [laliga, premier]);
    expect(out.map((l) => l.slug)).toEqual([
      "gw36-seasonal-england-in_season_england_limited",
      "gw36-pro-in_season_spain_limited",
      "gw36-pro-in_season_spain_rare",
    ]);
    expect(out[1].competitions).toEqual(["laliga-es"]);
  });

  it("borrows the other league's rules when no LaLiga template exists", () => {
    const out = weekLeaderboards("gw36", [all[2]], new Set([all[2].slug]), [laliga, premier]);
    expect(out[1]).toMatchObject({ slug: "gw36-pro-in_season_spain_limited", competitions: ["laliga-es"] });
  });

  it("changes nothing when the week already has the competition, or has no games of the league", () => {
    expect(weekLeaderboards("gw35", all, new Set([all[0].slug, all[1].slug]), [laliga]).length).toBe(2);
    expect(weekLeaderboards("gw36", all, new Set([all[2].slug]), [premier]).length).toBe(1);
  });
});

describe("setLeaderboards", () => {
  const set = { slug: "divination", name: "Divination", step: 260, steps: [260, 300, 360], captain: 0.5, competitions: ["laliga-es", "premier-league-gb-eng", "ligue-1-fr"], editionBonus: { divination_holo_base: 0.1, divination_shiny_base: 0.05 } };
  it("adds ONE free common-card leaderboard mixing every league with games, without card bonuses", () => {
    const week = weekLeaderboards("gw36", all, new Set([all[2].slug]), [laliga, premier]);
    const out = setLeaderboards("gw36", week, [laliga, premier], set);
    expect(out.map((l) => l.slug)).toEqual(["gw36-set-divination_common"]);
    expect(out[0]).toMatchObject({ rarityType: "common", rarities: ["common"], competitions: ["laliga-es", "premier-league-gb-eng"], minInSeason: 0, captainBonus: 0.5, useSeasonBonus: false, useXpBonus: false, cap: null });
    expect(out[0].slots).toEqual(week[0].slots);
  });
  it("adds nothing without a set or for a league with no games", () => {
    const week = weekLeaderboards("gw36", all, new Set([all[2].slug]), [premier]);
    expect(setLeaderboards("gw36", week, [premier], null)).toEqual([]);
    // Champions League games go in the Set too.
    expect(setLeaderboards("gw38", week, [{ competition: { slug: "uefa-champions-league" } }], set)[0].competitions).toEqual(["uefa-champions-league"]);
    expect(setLeaderboards("gw36", week, [premier], set).map((l) => l.competitions[0])).toEqual(["premier-league-gb-eng"]);
  });
  it("covers Ligue 1 when the set allows it, but not Bundesliga when it does not", () => {
    const week = weekLeaderboards("gw36", all, new Set([all[2].slug]), [premier]);
    const out = setLeaderboards("gw36", week, [premier, { competition: { slug: "ligue-1-fr" } }, { competition: { slug: "bundesliga-de" } }], set);
    expect(out.length).toBe(1);
    expect(out[0].competitions).toEqual(["premier-league-gb-eng", "ligue-1-fr"]);
  });
  it("gives special editions (Holo, Shiny…) their bonus, so the Holo card beats the plain one", () => {
    const week = weekLeaderboards("gw36", all, new Set([all[2].slug]), [laliga]);
    const lb = setLeaderboards("gw36", week, [laliga], set)[0];
    const card = { slug: "a", playerSlug: "yamal", rarity: "common" as const, seasonYear: 2026, inSeason: true, positions: ["Forward" as const], seasonBonus: 0, xpBonus: 0.05, collectionBonus: 0, pictureUrl: null };
    expect(cardMultiplier({ ...card, edition: "divination_standard_base" }, lb)).toBe(1);
    expect(cardMultiplier({ ...card, edition: "divination_holo_base" }, lb)).toBeCloseTo(1.1);
    expect(cardMultiplier({ ...card, edition: null }, lb)).toBe(1);
  });
  it("reads the edition bonus table from Sorare's engine configuration", () => {
    expect(editionBonusOf({ editions: [{ bonus: 0.1, edition_names: ["divination_holo_base"] }, { bonus: 0.3, edition_names: ["x", "y"] }] })).toEqual({ divination_holo_base: 0.1, x: 0.3, y: 0.3 });
    expect(editionBonusOf(null)).toEqual({});
  });
});
