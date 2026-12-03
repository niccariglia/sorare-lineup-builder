# Scommesse: test marcatori (fuori dall'app)

Test "a soldi finti" del nostro prezzo "segna in qualsiasi momento" contro le quote Unibet, top 5 campionati.
Non tocca l'app Gimme5.

- `marcatori.py`: salva quote e nostre probabilità prima di ogni partita, poi i risultati, e scrive il report.
- `.github/workflows/marcatori.yml`: ogni 30 minuti salva le quote Unibet delle partite delle prossime 3 ore.
- Le nostre probabilità e i risultati si aggiungono dopo, con `marcatori.py evaluate`.
- I dati e `report.md` stanno sul branch `scommesse-dati`.
