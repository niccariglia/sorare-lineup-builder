import json, sys
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.utils import get_column_letter

rows = json.load(open(sys.argv[1])); out = sys.argv[2]; gw_slug = sys.argv[3] if len(sys.argv) > 3 else None
if gw_slug: rows = [r for r in rows if r["gwSlug"] == gw_slug]
rome = ZoneInfo("Europe/Rome")
GG = ["lun","mar","mer","gio","ven","sab","dom"]
day = lambda d: f"{GG[d.weekday()]} {d.strftime('%d/%m')}"
POS = {"Goalkeeper": "POR", "Defender": "DIF", "Midfielder": "CEN", "Forward": "ATT"}
LEAGUE = {"laliga-es": "LaLiga", "premier-league-gb-eng": "Premier"}
BLUE, YEL, GREEN = "102C70", "FFD600", "18C476"
seen = set(); data = []
for r in rows:
    k = (r["name"], r["date"], r["club"])
    if k in seen: continue
    seen.add(k)
    d = datetime.fromisoformat(r["date"].replace("Z", "+00:00")).astimezone(rome)
    match = f'{r["club"]} - {r["opponent"]}' if r["home"] else f'{r["opponent"]} - {r["club"]}'
    st = r["start"]
    note = "Infortunato" + (f': {r["injuryNote"]}' if r["injuryNote"] else "") if r["injured"] else ("Squalificato" if r["suspended"] else "")
    data.append(dict(lg=LEAGUE.get(r["league"], r["league"]), d=d, match=match, club=r["club"], opp=r["opponent"],
        ha="Casa" if r["home"] else "Fuori", name=r["name"], pos=POS.get(r["position"], r["position"]),
        pts=round(r["ifStarts"], 1) if r["ifStarts"] is not None else None,
        st=round(st * 100) if st is not None else None, src=" + ".join(dict.fromkeys(r["sources"])) or ("Sorare" if st is not None else ""),
        l5=round(r["l5"] or 0), l15=round(r["l15"] or 0), note=note))
data.sort(key=lambda x: (x["d"], x["match"], -(x["pts"] or 0)))

wb = Workbook()
def sheet(ws, items, cols):
    ws.append([c[0] for c in cols])
    for c in ws[1]:
        c.font = Font(bold=True, color="FFFFFF"); c.fill = PatternFill("solid", fgColor=BLUE); c.alignment = Alignment(wrap_text=True, vertical="center")
    for it in items: ws.append([f(it) for _, f, _ in cols])
    for i, (_, _, w) in enumerate(cols, 1): ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = "B2"; ws.auto_filter.ref = ws.dimensions
    return ws
cols = [
    ("Giocatore", lambda x: x["name"], 22), ("Punti attesi (se gioca)", lambda x: x["pts"], 10),
    ("Titolarità prevista %", lambda x: x["st"], 10), ("Ruolo", lambda x: x["pos"], 7), ("Squadra", lambda x: x["club"], 18),
    ("Avversario", lambda x: x["opp"], 18), ("Casa/Fuori", lambda x: x["ha"], 8), ("Partita", lambda x: x["match"], 30),
    ("Data", lambda x: day(x["d"]), 10), ("Ora", lambda x: x["d"].strftime("%H:%M"), 7),
    ("Campionato", lambda x: x["lg"], 10), ("L5 club", lambda x: x["l5"], 7), ("L15 club", lambda x: x["l15"], 7),
    ("Fonte titolarità", lambda x: x["src"], 22), ("Note", lambda x: x["note"], 30),
]
ws = sheet(wb.active, data, cols); ws.title = "Tutti"
green = PatternFill("solid", fgColor="D6F5E6"); yel = PatternFill("solid", fgColor="FFF6BF"); grey = Font(color="999999")
for row in ws.iter_rows(min_row=2):
    st = row[2].value
    if st is not None and st >= 85: row[2].fill = green
    elif st is not None and st >= 40: row[2].fill = yel
    elif st is not None:
        for c in row: c.font = grey
    row[1].font = Font(bold=True)
# One sheet per league, best first (only those with start ≥ 40%)
for lg in ["LaLiga", "Premier"]:
    items = sorted([x for x in data if x["lg"] == lg and (x["st"] is None or x["st"] >= 40) and not x["note"]], key=lambda x: -(x["pts"] or 0))
    sheet(wb.create_sheet(f"Top {lg}"), items, cols)
# Matches sheet
mws = wb.create_sheet("Partite")
mws.append(["Data", "Ora", "Campionato", "Partita", "Giocatori"])
for c in mws[1]: c.font = Font(bold=True, color="FFFFFF"); c.fill = PatternFill("solid", fgColor=BLUE)
from collections import OrderedDict
ms = OrderedDict()
for x in data: ms.setdefault((x["d"], x["lg"], x["match"]), 0); ms[(x["d"], x["lg"], x["match"])] += 1
for (d, lg, m), n in ms.items(): mws.append([day(d), d.strftime("%H:%M"), lg, m, n])
for i, w in enumerate([10, 7, 10, 34, 9], 1): mws.column_dimensions[get_column_letter(i)].width = w
info = wb.create_sheet("Leggimi")
for line in [
    "Gimme5 - previsioni di tutti i giocatori (LaLiga + Premier)",
    f"Creato: {datetime.now(rome).strftime('%d/%m/%Y %H:%M')} (ora italiana). Partite non ancora iniziate.",
    "Punti attesi = punteggio Sorare previsto dal modello Gimme5 SE il giocatore gioca (regola: la titolarità non entra nei punti).",
    "Titolarità prevista = media Rotowire + FutbolFantasy (se mancano: Sorare). Verde ≥85%, giallo 40-84%, grigio <40%.",
    "Fogli 'Top LaLiga' e 'Top Premier': solo giocatori con titolarità ≥40%, non infortunati/squalificati, dal più alto.",
    "Senza bonus carta e senza capitano. Dopo le formazioni ufficiali i numeri possono cambiare.",
]: info.append([line])
info.column_dimensions["A"].width = 120
wb.move_sheet("Leggimi", offset=-4)
wb.save(out); print(len(data), "righe", len(ms), "partite")
