import { describe, expect, it } from "vitest";
import { classicReason } from "../explain";
import type { Solution } from "../optimizer";
import type { CardInfo, GalleryData, LeaderboardRules } from "../types";

const lb = {
  rarities: ["limited"],
  competitions: [],
  maxAge: null,
  slots: [["Goalkeeper"], ["Defender"], ["Midfielder"], ["Forward"], ["Defender", "Midfielder", "Forward"]],
  minInSeason: 4,
  useSeasonBonus: true,
  useXpBonus: true,
  useCollectionBonus: true,
} as unknown as LeaderboardRules;
const card = (slug: string, inSeason: boolean, pos: CardInfo["positions"], season: number, xp: number) =>
  ({ slug, playerSlug: "wirtz", rarity: "limited", seasonYear: inSeason ? 2026 : 2025, inSeason, positions: pos, seasonBonus: season, xpBonus: xp, collectionBonus: 0.05, pictureUrl: null }) as CardInfo;
const pick = (id: string, player: string, inSeason: boolean) => ({ id, player, positions: [], value: 60, score: 60, cost: 0, inSeason });
const data = (cards: CardInfo[]) => ({ cards, players: { wirtz: { slug: "wirtz", name: "Florian Wirtz", leagueSlug: null, age: 23 } } }) as unknown as GalleryData;
const sol = (inSeasonCount: number) =>
  ({ picks: [pick("a", "a", true), pick("b", "b", true), pick("c", "c", true), pick("classic", "wirtz", false), pick("e", "e", true)], inSeasonCount }) as unknown as Solution;

describe("classicReason", () => {
  it("explains a Classic card used because the In-Season card has another position", () => {
    const d = data([card("classic", false, ["Forward"], 0, 0.04), card("is", true, ["Midfielder"], 0.05, 0.03)]);
    const t = classicReason(sol(4).picks[3], sol(4), lb, d)!;
    expect(t).toContain("è ATT");
    expect(t).toContain("In-Season di Florian Wirtz è CEN");
    expect(t).toContain("minimo di 4 In-Season");
  });
  it("explains a Classic card with the bigger bonus", () => {
    const d = data([card("classic", false, ["Forward"], 0, 0.2), card("is", true, ["Forward"], 0.05, 0)]);
    expect(classicReason(sol(4).picks[3], sol(4), lb, d)).toContain("ha più bonus (+25% contro +10%");
  });
  it("says nothing when there is no In-Season card of the player", () => {
    const d = data([card("classic", false, ["Forward"], 0, 0.04)]);
    expect(classicReason(sol(4).picks[3], sol(4), lb, d)).toBeNull();
  });
});
