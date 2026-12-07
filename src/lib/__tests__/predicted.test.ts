import { describe, expect, it } from "vitest";
import { chanceOf, matchClub, parseRotowire, predictedStarts } from "../predicted";

const rw = `<div class="lineup__matchup"><div class="lineup__mteam is-home">Tottenham Hotspur <span></span></div><div class="lineup__mteam is-visit">Fulham</div></div>
<ul class="lineup__list is-home"><li class="lineup__status is-expected">Predicted Lineup</li>
${["Antonin Kinsky", "Destiny Udogie", "Jan Paul van Hecke", "Marcos Senesi", "Pedro Porro", "Sandro Tonali", "Mateus Fernandes", "Mohammed Kudus", "James Maddison", "Xavi Simons", "Dominic Solanke"].map((n) => `<li class="lineup__player"><a title="${n}" href="#">${n}</a></li>`).join("")}
<li class="lineup__title is-middle">Injuries</li><li class="lineup__player"><a title="Harry Kane" href="#">H. Kane</a> <span class="lineup__inj">OUT</span></li>
<li class="lineup__player"><a title="Richarlison" href="#">Richarlison</a> <span class="lineup__inj">GTD</span></li></ul>`;

describe("predicted line-ups", () => {
  const teams = parseRotowire(rw);
  it("reads the predicted XI and the injured", () => {
    expect(teams).toHaveLength(1);
    expect(chanceOf("Antonín Kinský", teams[0])).toBe(0.85);
    expect(chanceOf("Harry Kane", teams[0])).toBe(0);
    expect(chanceOf("Richarlison de Andrade", teams[0])).toBe(0.35);
    expect(chanceOf("Micky van de Ven", teams[0])).toBeNull();
  });
  it("matches clubs without mixing similar names", () => {
    expect(matchClub("Manchester United", ["Manchester City FC", "Manchester United FC"])).toBe("Manchester United FC");
    expect(matchClub("Tottenham Hotspur", ["Tottenham Hotspur FC", "Fulham FC"])).toBe("Tottenham Hotspur FC");
    expect(matchClub("Villarreal", ["Aston Villa FC", "Crystal Palace FC"])).toBeNull();
    expect(matchClub("Villarreal", ["Aston Villa FC", "Villarreal CF"])).toBe("Villarreal CF");
    expect(matchClub("Aston Villa", ["Aston Villa FC", "Villarreal CF"])).toBe("Aston Villa FC");
    expect(matchClub("Atletico Madrid", ["Club Atlético de Madrid", "Real Madrid CF"])).toBe("Club Atlético de Madrid");
  });
  it("uses the line-up of the competition of the player's next game", () => {
    const ucl = { ...teams[0], players: { ...teams[0].players, "Pedro Porro": 0 }, league: "uefa-champions-league" };
    const epl = { ...teams[0], league: "premier-league-gb-eng" };
    const src = [{ source: "Rotowire" as const, teams: [epl, ucl] }];
    expect(predictedStarts(src, { b: ["Pedro Porro", "Tottenham Hotspur FC", "uefa-champions-league"] }).b.pct).toBe(0);
    expect(predictedStarts(src, { b: ["Pedro Porro", "Tottenham Hotspur FC", "premier-league-gb-eng"] }).b.pct).toBe(0.85);
    // FutbolFantasy (LaLiga only) is not used for a Champions League game.
    expect(predictedStarts(src, { b: ["Pedro Porro", "Tottenham Hotspur FC", "laliga-es"] }).b).toBeUndefined();
  });
  it("gives unlisted squad players a low chance", () => {
    const p = predictedStarts([{ source: "Rotowire", teams }], { a: ["Micky van de Ven", "Tottenham Hotspur FC"], b: ["Pedro Porro", "Tottenham Hotspur FC"] });
    expect(p.a.pct).toBe(0.15);
    expect(p.b.pct).toBe(0.85);
  });
});
