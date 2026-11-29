# Sorare Lineup Builder

Web app (Next.js + TypeScript) che legge la galleria Sorare Football di un utente e suggerisce le formazioni migliori per la prossima Game Week. Solo suggerimenti: non inserisce formazioni su Sorare.

## Come funziona

1. **Dati** (`src/lib/sorare/load.ts`, lato server perché l'API Sorare blocca le chiamate CORS dal browser):
   - prossima Game Week, tutte le sue competizioni con le regole reali (slot, rarità, campionati ammessi, età, cap, minimo In-Season, bonus capitano e bonus carta);
   - partite della GW (casa/trasferta, avversario, classifica);
   - carte della galleria (rarità, In-Season, bonus stagione / XP / collezione da `powerBreakdown`);
   - statistiche **solo per i giocatori la cui squadra gioca nella GW** (taglia le chiamate API di circa la metà), deduplicate per giocatore.
2. **Punteggio atteso** (`src/lib/scoring.ts`), calcolato una volta per giocatore e riusato in tutte le competizioni:
   `P(gioca) × punteggio se gioca × fattore partita`, dove il punteggio è la proiezione Sorare quando l'API la fornisce, altrimenti 55% L5 + 45% L15; P(gioca) viene dalle quote titolare, o dallo stato titolare/panchina, presenze recenti, infortuni e squalifiche. Doppia partita nella GW = bonus.
   Il valore di una carta in una competizione = atteso × moltiplicatore della carta valido lì (es. le Cap/Arena non danno bonus carta), più il bonus capitano.
3. **Ottimizzazione** (`src/lib/optimizer.ts`): branch & bound **esatto** con
   - potatura per dominanza (una carta peggiore su tutti gli assi di almeno N altre dello stesso ruolo non può stare nell'ottimo);
   - bound = valore attuale + migliori valori residui per slot + bonus capitano ottimistico;
   - controllo anticipato di cap e minimo In-Season;
   - restituisce le 3 migliori formazioni distinte.
   Su una galleria simulata di 1.500 carte (7 slot, cap, In-Season) risolve in pochi millisecondi. I test confrontano il risultato con la forza bruta.
4. **Più competizioni** (`src/lib/plan.ts`): scegli le competizioni in ordine di priorità; ognuna viene risolta in modo esatto e le sue carte vengono bloccate per le successive (una carta gioca in una sola formazione per GW). Il calcolo gira nel browser, quindi cambiare competizioni o ordine è istantaneo.

## Avvio

```bash
npm install
npm run dev     # http://localhost:3000
npm test        # test dell'ottimizzatore
```

### API key Sorare (consigliata)

Senza chiave l'API Sorare concede 20 chiamate/minuto e query piccole: una galleria grande richiede qualche minuto al primo caricamento (poi resta in cache 10 minuti). Con una API key (gratuita, da [sorare.com/settings/developer](https://sorare.com/settings/developer)) il limite sale a 200 chiamate/minuto e il caricamento richiede pochi secondi.

```bash
# .env.local (oppure le Environment Variables del progetto su Vercel)
SORARE_API_KEY=la-tua-chiave
```

## Deploy su Vercel

Importa il repository su Vercel, aggiungi `SORARE_API_KEY` nelle Environment Variables e fai deploy. Non servono altre configurazioni.

## Limiti noti (v1)

- Le riserve (+2) non vengono suggerite.
- Proiezioni e quote titolare di Sorare spesso non sono restituite senza autenticazione: in quel caso si usano forma e stato titolare/panchina.
- Le competizioni multiple sono risolte in ordine di priorità (ottimo per ciascuna, dato quanto resta), non con un ottimo congiunto.
