import { bestWithPlayers, projectAll } from "./plan";
import { assumeStarters } from "./scoring";
import { pickStyles } from "./hit";
import type { HotStreakData } from "./sorare/load";

/**
 * Set "campionati misti" check: for every game day still to play, the best Set lineup when it must stay in ONE league
 * (old app) vs mixing every league of the day (new app), with the chance of Nic's step. Markdown table.
 */
export function setMixReport(data: HotStreakData): string {
  const day = (s: string) => new Date(s).toLocaleDateString("it-IT", { weekday: "short", day: "numeric", month: "short", timeZone: "Europe/Rome" });
  const NAME: Record<string, string> = { "laliga-es": "LaLiga", "premier-league-gb-eng": "Premier", "bundesliga-de": "Bundesliga", "ligue-1-fr": "Ligue 1", "uefa-champions-league": "Champions" };
  const lines: string[] = ["| GW | Giorno | Prima (1 campionato) | Dopo (misti) | Guadagno | Step % prima → dopo | Da dove |", "|---|---|---|---|---|---|---|"];
  let sumGain = 0;
  let n = 0;
  for (const w of data.weeks) {
    const lb = w.leaderboards.find((l) => l.rarityType === "common");
    if (!lb) continue;
    const g = { ...w, cards: w.cards.filter((c) => c.rarity === "common") };
    const proj = assumeStarters(projectAll(g), g.players);
    const step = g.stepTargets?.set ?? undefined;
    const owned = new Set(g.cards.map((c) => c.playerSlug));
    const byDay = new Map<string, Map<string, Set<string>>>();
    for (const p of Object.values(g.players)) {
      if (!owned.has(p.slug)) continue;
      for (const gm of p.games) {
        if (Date.parse(gm.date) <= Date.now() || !lb.competitions.includes(gm.competitionSlug)) continue;
        const d = byDay.get(day(gm.date)) ?? new Map();
        const s = d.get(gm.competitionSlug) ?? new Set<string>();
        s.add(p.slug);
        d.set(gm.competitionSlug, s);
        byDay.set(day(gm.date), d);
      }
    }
    for (const [d, leagues] of byDay) {
      const best = (players: Set<string>) => {
        const t0 = performance.now();
        const sols = bestWithPlayers(lb, g, proj, players, 80);
        const st = sols ? pickStyles(sols, proj, lb.captainBonus, g.players, step) : null;
        return sols && st ? { total: sols[0].total, chance: st.aggressive.chance, sol: sols[0], ms: performance.now() - t0 } : null;
      };
      let before: ReturnType<typeof best> = null;
      for (const s of leagues.values()) {
        const b = best(s);
        if (b && (!before || b.total > before.total)) before = b;
      }
      const after = best(new Set([...leagues.values()].flatMap((s) => [...s])));
      if (!after) continue;
      const from = new Map<string, number>();
      for (const c of after.sol.picks) {
        const l = NAME[g.players[c.player]?.leagueSlug ?? ""] ?? "?";
        from.set(l, (from.get(l) ?? 0) + 1);
      }
      const gain = after.total - (before?.total ?? 0);
      if (before) { sumGain += gain; n++; }
      lines.push(`| ${w.fixture.name} | ${d} (${[...leagues.keys()].map((l) => NAME[l]).join(", ")}) | ${before ? before.total.toFixed(1) : "—"} | ${after.total.toFixed(1)} | +${gain.toFixed(1)} | ${before ? Math.round(before.chance * 100) : "—"}% → ${Math.round(after.chance * 100)}% | ${[...from].map(([l, k]) => `${k} ${l}`).join(" + ")} (${after.ms.toFixed(0)} ms) |`);
    }
  }
  lines.push("", `Step Set: ${data.weeks[0]?.stepTargets?.set ?? "?"} · guadagno medio per giorno: +${n ? (sumGain / n).toFixed(1) : 0} punti su ${n} giorni`);
  return lines.join("\n");
}
