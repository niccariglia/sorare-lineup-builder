import { describe, expect, it } from "vitest";
import { pack, unpack } from "../pack";

describe("pack", () => {
  it("round-trips and shrinks repetitive JSON well under the original size", () => {
    const v = { cards: Array.from({ length: 2000 }, (_, i) => ({ slug: `player-${i}`, pictureUrl: `https://assets.sorare.com/card/${i}/picture.png`, bonus: 0.05 })) };
    const p = pack(v);
    expect(unpack(p)).toEqual(v);
    expect(p.length).toBeLessThan(JSON.stringify(v).length / 4);
  });
});
