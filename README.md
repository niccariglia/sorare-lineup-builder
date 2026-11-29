# Sorare Hot Streak · LaLiga e Premier League

Web app personale (Next.js + TypeScript) che legge la galleria Sorare Football di Nic (`nic-cariglia`) e suggerisce le formazioni migliori per le **Hot Streak (In-Season) di LaLiga e Premier League** delle prossime due Game Week. Solo suggerimenti: non inserisce formazioni su Sorare.

## Cosa mostra

- **Formazioni consigliate**: per ogni Hot Streak giocabile, la formazione migliore più 2 alternative, con
  - *Perché questa formazione*: capitano, avversari favorevoli per ruolo e fascia, giocatori a rischio panchina, vincoli (cap, minimo In-Season);
  - per ogni alternativa, cosa cambia rispetto alla migliore e perché vale meno.
- **Partita per partita**: ogni partita in cui hai carte, con i tuoi giocatori (ruolo e fascia abituale, punteggio atteso) e la tabella di **quanto concede l'avversario** ad attacco / centrocampo / difesa / portiere, divisa in sinistra, centro e destra.

## Come funziona

1. **Dati** (`src/lib/sorare/load.ts`, lato server: l'API Sorare blocca le chiamate dal browser):
   - prossime due Game Week e solo le leaderboard `in_season_spain_*` / `in_season_england_*`, con le regole reali;
   - partite della GW, carte della galleria solo dei club di LaLiga e Premier, statistiche dei giocatori;
   - **ultime 5 partite di campionato** di ogni club (`src/lib/sorare/matchups.ts`): per ogni titolare (≥ 45 minuti) si legge ruolo, `formationPlace` (2/7 = destra, 3/11 = sinistra, altrimenti centro) e punteggio. Per ogni squadra si calcola la media concessa a ogni ruolo e fascia, confrontata con la media del campionato e attenuata se le partite sono poche (fattore 0,85–1,2). La fascia di ogni giocatore è quella in cui gioca più spesso. Le partite già giocate restano in cache per sempre.
2. **Punteggio atteso** (`src/lib/scoring.ts`): `P(gioca) × punteggio se gioca × fattore partita`, dove il fattore partita = casa/trasferta × quanto l'avversario concede a quel ruolo e fascia.
3. **Ottimizzazione** (`src/lib/optimizer.ts`): branch & bound esatto con potatura per dominanza, bound sul cap con zaino a scelta multipla, controllo del minimo In-Season. Restituisce le 3 migliori formazioni distinte in pochi millisecondi.
4. **Più formazioni** (`src/lib/plan.ts`): fino a 4 formazioni per Hot Streak; le carte usate vengono bloccate per le successive.

I dati sono in cache per 30 minuti (`src/lib/data.ts`): le visite sono istantanee e i dati nuovi si preparano in background. Il link *aggiorna dati* forza una rilettura completa.

## Avvio

```bash
npm install
npm run dev          # http://localhost:3000
DEMO_DATA=1 npm run dev   # interfaccia con dati finti, senza chiamare Sorare
npm test
```

### API key Sorare (consigliata)

Senza chiave l'API Sorare concede 20 chiamate/minuto e query piccole: un caricamento completo richiede qualche minuto. Con una API key (gratuita, da sorare.com/settings/developer) bastano pochi secondi. Va messa nelle Environment Variables del progetto su Vercel come `SORARE_API_KEY`.

## Limiti noti

- Le riserve (+2) non vengono suggerite.
- Proiezioni e quote titolare di Sorare spesso non arrivano senza autenticazione: in quel caso si usano forma e stato titolare/panchina.
- La fascia viene dalla posizione in formazione Opta: in moduli insoliti un esterno può risultare "centro".
