# Scommesse: test marcatori (fuori dall'app)

Test "a soldi finti" del nostro prezzo "segna in qualsiasi momento" contro le quote Unibet, top 5 campionati.
Non tocca l'app Gimme5.

- `marcatori.py`: salva quote e nostre probabilità prima di ogni partita, poi i risultati, e scrive il report.
- `.github/workflows/marcatori.yml`: lo fa girare ogni ora (alle :50, dalle 10 alle 22 UTC).
- I dati e `report.md` stanno sul branch `scommesse-dati`.
