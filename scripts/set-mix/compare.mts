// Set "campionati misti": prima/dopo sui dati veri.  SORARE_API_KEY=… npx tsx scripts/set-mix/compare.mts
import { loadHotStreak } from "../../src/lib/sorare/load";
import { setMixReport } from "../../src/lib/setmix";

console.log(setMixReport(await loadHotStreak({ onProgress: (m) => console.error(m) })));
