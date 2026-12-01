"""Paper test: our anytime-goalscorer price vs Unibet (Kambi) odds, top 5 leagues.

python marcatori.py snapshot DATA_DIR   -> saves odds + our probabilities for matches kicking off soon
python marcatori.py results  DATA_DIR   -> adds who scored, for finished matches
python marcatori.py report   DATA_DIR   -> writes DATA_DIR/report.md

Stdlib only. Our probability, pre-kickoff only:
  team expected goals (from Unibet's own 1X2 + Over/Under 2.5, margin removed)
  x player's share of team xG in his previous league matches (FotMob shots, shrunk to a role prior)
  x expected minutes (starter: his average minutes when starting).
"""
import json, math, os, sys, time, unicodedata, difflib, datetime as dt, urllib.request

UA = {'User-Agent': 'Mozilla/5.0'}
LEAGUES = {  # kambi path, fotmob id
    'Premier League': ('england/premier_league', 47), 'LaLiga': ('spain/la_liga', 87), 'Serie A': ('italy/serie_a', 55),
    'Bundesliga': ('germany/bundesliga', 54), 'Ligue 1': ('france/ligue_1', 53)}
SEASON = '2026/2027'
KAMBI = 'https://eu-offering-api.kambicdn.com/offering/v2018/ub'
FOTMOB = 'https://www.fotmob.com/api/data'
WINDOW_MIN = int(os.environ.get('WINDOW_MIN', '150'))  # snapshot matches kicking off within this many minutes
ROLE_PRIOR = {1: 0.03, 2: 0.07, 3: 0.17}  # defender / midfielder / attacker share of team xG per 90
THRESHOLDS = (0.0, 0.05, 0.10, 0.20)


def get(url, tries=4):
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30) as r:
                return json.load(r)
        except Exception as e:  # noqa
            err = e; time.sleep(2 * (k + 1))
    raise err


def norm(s):
    s = unicodedata.normalize('NFKD', s or '').encode('ascii', 'ignore').decode().lower()
    return ' '.join(s.replace('-', ' ').replace('.', ' ').split())


def name_sim(a, b):
    a, b = norm(a), norm(b)
    if not a or not b: return 0
    s = difflib.SequenceMatcher(None, a, b).ratio()
    la, lb = a.split()[-1], b.split()[-1]
    if la == lb: s = max(s, 0.85)
    return s


def now():
    return dt.datetime.now(dt.timezone.utc)


def ts(s):
    return dt.datetime.fromisoformat(s.replace('Z', '+00:00'))


# ---------------- Poisson helpers
def pmf(k, l):
    return math.exp(-l) * l ** k / math.factorial(k)


def outcome_probs(lh, la):
    ph = [pmf(i, lh) for i in range(11)]; pa = [pmf(j, la) for j in range(11)]
    H = D = A = O = 0.0
    for i in range(11):
        for j in range(11):
            p = ph[i] * pa[j]
            if i > j: H += p
            elif i == j: D += p
            else: A += p
            if i + j > 2.5: O += p
    return H, D, A, O


def market_lambdas(o1, ox, o2, oo, ou):
    """team expected goals matching de-vigged 1X2 + O/U 2.5 (coarse-to-fine grid)."""
    s = 1 / o1 + 1 / ox + 1 / o2; pH, pA = (1 / o1) / s, (1 / o2) / s
    so = 1 / oo + 1 / ou; pO = (1 / oo) / so
    best = (9, 1.4, 1.1)
    for step, span in ((0.1, 2.0), (0.02, 0.15), (0.005, 0.03)):
        c = best
        lh0, la0 = c[1], c[2]
        n = int(span / step)
        for i in range(-n, n + 1):
            for j in range(-n, n + 1):
                lh, la = lh0 + i * step, la0 + j * step
                if lh <= 0.05 or la <= 0.05: continue
                H, _, A, O = outcome_probs(lh, la)
                e = (H - pH) ** 2 + (A - pA) ** 2 + (O - pO) ** 2
                if e < best[0]: best = (e, lh, la)
    return best[1], best[2]


# ---------------- FotMob history (cached; finished matches never change)
def fm_match(mid, cache):
    d = get(f'{FOTMOB}/matchDetails?matchId={mid}')['content']
    keep = dict(lineup=d.get('lineup'), shots=(d.get('shotmap') or {}).get('shots'), playerStats=d.get('playerStats'))
    return keep


def fm_rows_cached(mid, cache):
    """player rows of a finished match; cached small (finished matches never change)"""
    f = os.path.join(cache, f'{mid}.json')
    if os.path.exists(f): return json.load(open(f))
    rows = player_rows(fm_match(mid, cache))
    os.makedirs(cache, exist_ok=True); json.dump(rows, open(f, 'w'))
    time.sleep(0.4)
    return rows


def player_rows(m):
    """per player of a finished match: team id, start, minutes, xg, goals"""
    L = m.get('lineup') or {}
    mins = {}
    for pid, p in (m.get('playerStats') or {}).items():
        for g in p.get('stats', []):
            v = g.get('stats', {}).get('Minutes played')
            if v: mins[int(pid)] = v['stat']['value']
    xg, goals, team_xg = {}, {}, {}
    for s in m.get('shots') or []:
        if s.get('isOwnGoal'): continue
        xg[s['playerId']] = xg.get(s['playerId'], 0) + (s.get('expectedGoals') or 0)
        team_xg[s['teamId']] = team_xg.get(s['teamId'], 0) + (s.get('expectedGoals') or 0)
        if s.get('eventType') == 'Goal': goals[s['playerId']] = goals.get(s['playerId'], 0) + 1
    rows = []
    for side in ('homeTeam', 'awayTeam'):
        T = L.get(side) or {}
        for role, lst in (('S', T.get('starters') or []), ('B', T.get('subs') or [])):
            for p in lst:
                pid = p['id']
                rows.append(dict(pid=pid, team=T.get('id'), start=role == 'S', mins=mins.get(pid, 90 if role == 'S' else 0),
                                 xg=xg.get(pid, 0), goals=goals.get(pid, 0), txg=team_xg.get(T.get('id'), 0)))
    return rows


def team_history(team_id, fixtures, before, cache, n=12):
    ms = [m for m in fixtures if m['status'].get('finished') and not m['status'].get('cancelled')
          and ts(m['status']['utcTime']) < before and str(team_id) in (str(m['home']['id']), str(m['away']['id']))]
    ms = sorted(ms, key=lambda m: m['status']['utcTime'])[-n:]
    rows = []
    for m in ms:
        for r in fm_rows_cached(m['id'], cache):
            if r['team'] == team_id: rows.append(r)
    return rows


def player_prob(pid, pos, lam_team, hist, starter):
    h = [r for r in hist if r['pid'] == pid and r['mins'] > 0]
    expo = sum(r['txg'] * r['mins'] / 90 for r in h)
    prior = ROLE_PRIOR.get(pos, 0.07)
    share = (sum(r['xg'] for r in h) + 1.5 * prior) / (expo + 1.5)
    st = [r['mins'] for r in h if r['start']]
    emin = (sum(st) / len(st)) if len(st) >= 2 else 78
    if not starter:
        emin = 18  # bench player: average minutes when coming on (rough)
    lam = lam_team * share * min(emin, 90) / 90
    return 1 - math.exp(-lam), dict(share=round(share, 4), emin=round(emin, 1), n_prev=len(h))


# ---------------- snapshot
def snapshot(data):
    cache = os.path.join(data, 'fotmob_cache')
    t0 = now()
    for lg, (kpath, fid) in LEAGUES.items():
        try:
            ev = get(f'{KAMBI}/listView/football/{kpath}.json?lang=en_GB&market=GB').get('events', [])
        except Exception as e:
            print('kambi fail', lg, e); continue
        soon = [e['event'] for e in ev if 0 < (ts(e['event']['start']) - t0).total_seconds() / 60 <= WINDOW_MIN
                and e['event'].get('state') == 'NOT_STARTED']
        if not soon: continue
        fixtures = get(f'{FOTMOB}/leagues?id={fid}&season={SEASON}')['fixtures']['allMatches']
        for e in soon:
            try:
                snap_event(data, cache, lg, e, fixtures, t0)
            except Exception as ex:
                print('fail', e.get('name'), ex)


def snap_event(data, cache, lg, e, fixtures, t0):
    start = ts(e['start'])
    # fotmob match: same kick-off (+-3h) and best team-name similarity
    cands = [m for m in fixtures if abs((ts(m['status']['utcTime']) - start).total_seconds()) < 3 * 3600]
    if not cands: print('no fotmob match', e['name']); return
    fm = max(cands, key=lambda m: name_sim(m['home']['name'], e['homeName']) + name_sim(m['away']['name'], e['awayName']))
    if name_sim(fm['home']['name'], e['homeName']) + name_sim(fm['away']['name'], e['awayName']) < 1.0:
        print('weak match', e['name'], fm['home']['name'], fm['away']['name']); return
    bo = get(f"{KAMBI}/betoffer/event/{e['id']}.json?lang=en_GB&market=GB&includeParticipants=true").get('betOffers', [])
    ft = next((b for b in bo if b['criterion']['label'] == 'Full Time'), None)
    tg = next((b for b in bo if b['criterion']['label'] == 'Total Goals'
               and any(o.get('line') == 2500 for o in b['outcomes'])), None)
    if not ft or not tg: print('no 1x2/ou', e['name']); return
    o = {x['label']: x['odds'] / 1000 for x in ft['outcomes']}
    ou = {x['label']: x['odds'] / 1000 for x in tg['outcomes']}
    lh, la = market_lambdas(o['1'], o['X'], o['2'], ou['Over'], ou['Under'])
    det = fm_match(fm['id'], cache)
    L = det.get('lineup') or {}
    lineup_type = L.get('lineupType')
    squad = []
    for side, lam in (('homeTeam', lh), ('awayTeam', la)):
        T = L.get(side) or {}
        hist = team_history(T.get('id'), fixtures, start, cache)
        for role, lst in (('S', T.get('starters') or []), ('B', T.get('subs') or [])):
            for p in lst:
                pos = p.get('usualPlayingPositionId')
                if pos == 0: continue  # goalkeeper
                pr, info = player_prob(p['id'], pos, lam, hist, role == 'S')
                squad.append(dict(pid=p['id'], name=p['name'], team=T.get('name'), starter=role == 'S', p=round(pr, 4), **info))
    players = []
    for b in bo:
        if b['criterion']['label'] != 'To Score': continue
        for x in b['outcomes']:
            if x.get('type') != 'OT_YES' or x.get('status') != 'OPEN': continue
            best = max(squad, key=lambda s: name_sim(s['name'], x.get('participant', '')), default=None)
            ok = best is not None and name_sim(best['name'], x['participant']) >= 0.8
            row = dict(unibet_name=x['participant'], odds=x['odds'] / 1000)
            if ok:
                row.update(best); row['edge'] = round(best['p'] * row['odds'] - 1, 4); row['fair_odds'] = round(1 / max(best['p'], 1e-4), 2)
            else:
                row['matched'] = False
            players.append(row)
    snap = dict(saved_at=t0.isoformat(), kickoff=e['start'], league=lg, event=e['name'], kambi_id=e['id'], fotmob_id=fm['id'],
                lineup_type=lineup_type, minutes_to_kickoff=round((start - t0).total_seconds() / 60),
                odds_1x2=o, odds_ou25=ou, team_goals=dict(home=round(lh, 3), away=round(la, 3)), players=players)
    d = os.path.join(data, 'snapshots', e['start'][:10]); os.makedirs(d, exist_ok=True)
    # one file per match: the latest snapshot before kick-off is the one we evaluate (official XI if out)
    json.dump(snap, open(os.path.join(d, f"{e['id']}.json"), 'w'), indent=1, ensure_ascii=False)
    hist_dir = os.path.join(data, 'history', e['start'][:10]); os.makedirs(hist_dir, exist_ok=True)
    json.dump(snap, open(os.path.join(hist_dir, f"{e['id']}_{t0.strftime('%H%M')}.json"), 'w'), ensure_ascii=False)
    print('saved', lg, e['name'], lineup_type, len(players), 'players')


# ---------------- results
def results(data):
    root = os.path.join(data, 'snapshots')
    for day in sorted(os.listdir(root)) if os.path.isdir(root) else []:
        for f in os.listdir(os.path.join(root, day)):
            p = os.path.join(root, day, f); s = json.load(open(p))
            if s.get('result') or (now() - ts(s['kickoff'])).total_seconds() < 3 * 3600: continue
            m = get(f"{FOTMOB}/matchDetails?matchId={s['fotmob_id']}")
            if not m['general'].get('finished'): continue
            c = m['content']
            rows = player_rows(dict(lineup=c.get('lineup'), shots=(c.get('shotmap') or {}).get('shots'), playerStats=c.get('playerStats')))
            g = {r['pid']: r for r in rows}
            for pl in s['players']:
                if 'pid' in pl:
                    r = g.get(pl['pid'])
                    pl['played'] = bool(r and r['mins'] > 0); pl['scored'] = bool(r and r['goals'] > 0)
                    pl['started_actual'] = bool(r and r['start'])
            s['result'] = m['header']['status'].get('scoreStr')
            json.dump(s, open(p, 'w'), indent=1, ensure_ascii=False)
            print('result', s['event'], s['result']); time.sleep(0.4)


# ---------------- report
def report(data):
    root = os.path.join(data, 'snapshots'); rows = []
    for day in sorted(os.listdir(root)) if os.path.isdir(root) else []:
        for f in os.listdir(os.path.join(root, day)):
            s = json.load(open(os.path.join(root, day, f)))
            if not s.get('result'): continue
            # Unibet price without margin: scale every offered player so their goals add up to the match goals
            lam_book = sum(-math.log(1 - 1 / p['odds']) for p in s['players'] if p['odds'] > 1)
            scale = 0.97 * (s['team_goals']['home'] + s['team_goals']['away']) / max(lam_book, 1e-9)
            for pl in s['players']:
                pl['p_book_fair'] = 1 - math.exp(scale * math.log(1 - 1 / pl['odds'])) if pl['odds'] > 1 else 0.99
                # bet only on players in the XI we saw before kick-off, voided if he did not play
                if pl.get('starter') and pl.get('played') is not None:
                    rows.append(dict(pl, official=s.get('lineup_type') != 'predicted', match=s['event'], day=day))
    lines = ['# Test marcatori: nostro prezzo contro Unibet', '', f'Aggiornato: {now().strftime("%Y-%m-%d %H:%M")} UTC', '']
    if not rows:
        lines.append('Ancora nessuna partita conclusa.'); open(os.path.join(data, 'report.md'), 'w').write('\n'.join(lines)); return
    played = [r for r in rows if r['played']]
    n = len(played); sc = sum(r['scored'] for r in played)
    ll = lambda p, y: -(math.log(max(p, 1e-4)) if y else math.log(max(1 - p, 1e-4)))
    our = sum(ll(r['p'], r['scored']) for r in played) / n
    book = sum(ll(min(r['p_book_fair'], 0.99), r['scored']) for r in played) / n
    margin = sum(1 / r['odds'] for r in played) / max(sum(r['p'] for r in played), 1e-9) - 1
    lines += [f'Titolari valutati: **{n}** in {len({r["match"] for r in played})} partite, hanno segnato in {sc} ({100*sc/n:.1f}%).',
              f'Probabilità media nostra {100*sum(r["p"] for r in played)/n:.1f}%, quella di Unibet (con margine) {100*sum(1/r["odds"] for r in played)/n:.1f}%.',
              f'Margine stimato di Unibet rispetto al nostro prezzo: {100*margin:.0f}%.',
              f'Precisione (log-loss, più basso = meglio): nostra {our:.4f}, Unibet senza margine {book:.4f}.', '',
              '| Soglia (nostra prob × quota − 1) | Scommesse | Vinte | ROI (1 unità) |', '|---|---|---|---|']
    for thr in THRESHOLDS:
        b = [r for r in played if r.get('edge', -1) >= thr]
        if b:
            roi = sum((r['odds'] - 1) if r['scored'] else -1 for r in b) / len(b)
            lines.append(f'| ≥ {int(thr*100)}% | {len(b)} | {sum(r["scored"] for r in b)} | {100*roi:+.1f}% |')
        else:
            lines.append(f'| ≥ {int(thr*100)}% | 0 | – | – |')
    lines += ['', 'Regole: si scommette solo su titolari nella formazione vista prima del calcio d\'inizio; se il giocatore non gioca la scommessa è annullata (come fa Unibet).',
              'Il ROI diventa affidabile solo dopo qualche centinaio di scommesse.']
    open(os.path.join(data, 'report.md'), 'w').write('\n'.join(lines) + '\n')
    print('\n'.join(lines))


if __name__ == '__main__':
    cmd, data = sys.argv[1], sys.argv[2]
    os.makedirs(data, exist_ok=True)
    {'snapshot': snapshot, 'results': results, 'report': report}[cmd](data)
