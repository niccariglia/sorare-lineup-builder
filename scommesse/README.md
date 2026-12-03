# Scommesse: test marcatori (fuori dall'app)

Test "a soldi finti" del nostro prezzo "segna in qualsiasi momento" contro le quote Unibet, top 5 campionati.
Non tocca l'app Gimme5.

- `marcatori.py`: salva quote e nostre probabilità prima di ogni partita, poi i risultati, e scrive il report.
- `.github/workflows/marcatori.yml`: ogni 30 minuti salva le quote Unibet delle partite delle prossime 3 ore.
- Dopo ogni partita `marcatori.py evaluate` aggiunge il nostro prezzo (formazione ufficiale e tiri dei giocatori da Sorare) e chi ha segnato; `report` aggiorna `report.md`.
- I dati e `report.md` stanno sul branch `scommesse-dati`.
