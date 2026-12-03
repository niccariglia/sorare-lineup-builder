"""Paper test: our anytime-goalscorer price vs Unibet (Kambi) odds, top 5 leagues.

python marcatori.py odds     DATA_DIR   -> saves Unibet odds for matches kicking off soon (runs on GitHub Actions)
python marcatori.py evaluate DATA_DIR   -> for finished matches: our price from data before the match + who scored
                                           (Sorare API: official XI, minutes, shots, goals)
python marcatori.py report   DATA_DIR   -> writes DATA_DIR/report.md

Stdlib only. Our probability, pre-kickoff only:
  team expected goals (from Unibet's own 1X2 + Over/Under 2.5, margin removed)
  x player's share of team shots in his previous league matches (Sorare stats, shrunk to a role prior)
  x expected minutes (starter: his average minutes when starting).
"""
import json, math, os, sys, time, unicodedata, difflib, datetime as dt, urllib.request

UA = {'User-Agent': 'Mozilla/5.0'}
LEAGUES = {  # kambi path, (unused id)
    'Premier League': ('england/premier_league', 47), 'LaLiga': ('spain/la_liga', 87), 'Serie A': ('italy/serie_a', 55),
    'Bundesliga': ('germany/bundesliga', 54), 'Ligue 1': ('france/ligue_1', 53)}
SEASON = '2026/2027'
KAMBI = 'https://eu-offering-api.kambicdn.com/offering/v2018/ub'
WINDOW_MIN = int(os.environ.get('WINDOW_MIN', '180'))  # snapshot matches kicking off within this many minutes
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


# ---------------- Sorare data (official XI, per-player minutes / shots / goals); finished games cached
SORARE = 'https://api.sorare.com/graphql'
SORARE_COMP = {'Premier League': 'premier-league-gb-eng', 'LaLiga': 'laliga-es', 'Serie A': 'serie-a-it',
               'Bundesliga': 'bundesliga-de', 'Ligue 1': 'ligue-1-fr'}
POS_PRIOR = {'Defender': 0.045, 'Midfielder': 0.09, 'Forward': 0.19}  # share of team shots per 90


def sq(query):
    body = json.dumps({'query': query}).encode()
    hdr = {'Content-Type': 'application/json', 'User-Agent': 'gimme5-bet-test'}
    if os.environ.get('SORARE_API_KEY'): hdr['APIKEY'] = os.environ['SORARE_API_KEY']
    for k in range(5):
        try:
            with urllib.request.urlopen(urllib.request.Request(SORARE, data=body, headers=hdr), timeout=60) as r:
                d = json.load(r)
            if d.get('errors'): raise RuntimeError(d['errors'][0].get('message'))
            return d['data']
        except Exception as e:  # noqa
            err = e; time.sleep(5 * (k + 1))
    raise err


def season_games(lg, since='2026-07-01'):
    """finished league games of this season, oldest first"""
    out, cur = [], None
    while True:
        after = f', after:"{cur}"' if cur else ''
        d = sq(f'{{ football {{ competition(slug:"{SORARE_COMP[lg]}") {{ pastGames(first:40{after}) {{ pageInfo {{ hasNextPage endCursor }} '
               f'nodes {{ id date homeTeam {{ slug name }} awayTeam {{ slug name }} homeGoals awayGoals }} }} }} }} }}')
        pg = d['football']['competition']['pastGames']
        out += [g for g in pg['nodes'] if g['date'] >= since and g.get('homeTeam') and g.get('awayTeam')]
        if not pg['pageInfo']['hasNextPage'] or (pg['nodes'] and pg['nodes'][-1]['date'] < since): break
        cur = pg['pageInfo']['endCursor']
    return sorted(out, key=lambda g: g['date'])


def game_rows(gid, cache):
    """per player of a finished game: slug, name, team, position, started, minutes, shots, goals"""
    gid = gid.split(':')[-1]
    f = os.path.join(cache, f'{gid}.json')
    if os.path.exists(f): return json.load(open(f))
    d = sq(f'{{ football {{ game(id:"{gid}") {{ homeTeam {{ slug }} awayTeam {{ slug }} '
           f'homeFormation {{ startingLineup {{ slug }} }} awayFormation {{ startingLineup {{ slug }} }} '
           f'playerGameScores {{ anyPlayer {{ slug displayName ... on Player {{ position }} }} ... on PlayerGameScore {{ '
           f'footballPlayerGameStats {{ minsPlayed goals totalScoringAtt anyTeam {{ slug }} }} }} }} }} }} }}')['football']['game']
    starters = {p['slug'] for f_ in (d['homeFormation'], d['awayFormation']) for row in (f_.get('startingLineup') or []) for p in row}
    rows = []
    for x in d['playerGameScores']:
        st = x.get('footballPlayerGameStats') or {}
        if not st.get('anyTeam'): continue
        rows.append(dict(slug=x['anyPlayer']['slug'], name=x['anyPlayer']['displayName'], pos=x['anyPlayer'].get('position'),
                         team=st['anyTeam']['slug'], start=x['anyPlayer']['slug'] in starters, mins=st.get('minsPlayed') or 0,
                         shots=st.get('totalScoringAtt') or 0, goals=st.get('goals') or 0))
    tshots = {}
    for r in rows: tshots[r['team']] = tshots.get(r['team'], 0) + r['shots']
    for r in rows: r['tshots'] = tshots[r['team']]
    if starters:
        os.makedirs(cache, exist_ok=True); json.dump(rows, open(f, 'w'))
    time.sleep(0.3)
    return rows


def team_history(team, games, before, cache, n=12):
    gs = [g for g in games if g['date'] < before and team in (g['homeTeam']['slug'], g['awayTeam']['slug'])][-n:]
    return [r for g in gs for r in game_rows(g['id'], cache) if r['team'] == team]


def player_prob(slug, pos, lam_team, hist):
    """starter's chance to score: team goals x his share of team shots (shrunk to a role prior) x expected minutes"""
    h = [r for r in hist if r['slug'] == slug and r['mins'] > 0]
    expo = sum(r['tshots'] * r['mins'] / 90 for r in h)
    prior = POS_PRIOR.get(pos, 0.09)
    k = 12.0  # prior worth about one match of team shots
    share = (sum(r['shots'] for r in h) + k * prior) / (expo + k)
    st = [r['mins'] for r in h if r['start']]
    emin = (sum(st) / len(st)) if len(st) >= 2 else 78
    lam = lam_team * share * min(emin, 90) / 90
    return 1 - math.exp(-lam), dict(share=round(share, 4), emin=round(emin, 1), n_prev=len(h))


# ---------------- odds (GitHub Actions: Unibet only)
def odds(data):
    """save Unibet odds for matches kicking off within WINDOW_MIN; one file per match, overwritten until kick-off."""
    t0 = now()
    for lg, (kpath, fid) in LEAGUES.items():
        try:
            ev = get(f'{KAMBI}/listView/football/{kpath}.json?lang=en_GB&market=GB').get('events', [])
        except Exception as e:
            print('kambi fail', lg, e); continue
        for e in ev:
            e = e['event']
            mins = (ts(e['start']) - t0).total_seconds() / 60
            if not (0 < mins <= WINDOW_MIN and e.get('state') == 'NOT_STARTED'): continue
            try:
                bo = get(f"{KAMBI}/betoffer/event/{e['id']}.json?lang=en_GB&market=GB&includeParticipants=true").get('betOffers', [])
            except Exception as ex:
                print('fail', e['name'], ex); continue
            ft = next((b for b in bo if b['criterion']['label'] == 'Full Time'), None)
            tg = next((b for b in bo if b['criterion']['label'] == 'Total Goals' and any(o.get('line') == 2500 for o in b['outcomes'])), None)
            scorers = [dict(unibet_name=x['participant'], odds=x['odds'] / 1000)
                       for b in bo if b['criterion']['label'] == 'To Score'
                       for x in b['outcomes'] if x.get('type') == 'OT_YES' and x.get('status') == 'OPEN' and x.get('odds')]
            if not ft or not tg or not scorers: print('incomplete', e['name']); continue
            snap = dict(saved_at=t0.isoformat(), kickoff=e['start'], league=lg, event=e['name'], home=e['homeName'], away=e['awayName'],
                        kambi_id=e['id'], minutes_to_kickoff=round(mins),
                        odds_1x2={x['label']: x['odds'] / 1000 for x in ft['outcomes']},
                        odds_ou25={x['label']: x['odds'] / 1000 for x in tg['outcomes']}, scorers=scorers)
            for sub, name in (('snapshots', f"{e['id']}.json"), ('history', f"{e['id']}_{t0.strftime('%H%M')}.json")):
                d = os.path.join(data, sub, e['start'][:10]); os.makedirs(d, exist_ok=True)
                json.dump(snap, open(os.path.join(d, name), 'w'), indent=1, ensure_ascii=False)
            print('saved', lg, e['name'], round(mins), 'min before,', len(scorers), 'scorers')


# ---------------- evaluate: our price from data before the match (official XI from Sorare), then the result
def evaluate(data):
    cache = os.path.join(data, 'sorare_cache'); games_by_lg = {}
    root = os.path.join(data, 'snapshots')
    for day in sorted(os.listdir(root)) if os.path.isdir(root) else []:
        for f in sorted(os.listdir(os.path.join(root, day))):
            out = os.path.join(data, 'evaluated', day, f)
            if os.path.exists(out): continue
            s = json.load(open(os.path.join(root, day, f)))
            if (now() - ts(s['kickoff'])).total_seconds() < 3 * 3600: continue
            lg = s['league']
            if lg not in games_by_lg: games_by_lg[lg] = season_games(lg)
            games = games_by_lg[lg]; start = ts(s['kickoff'])
            cands = [g for g in games if abs((ts(g['date']) - start).total_seconds()) < 3 * 3600]
            if not cands: print('no sorare game yet', s['event']); continue
            g = max(cands, key=lambda g: name_sim(g['homeTeam']['name'], s['home']) + name_sim(g['awayTeam']['name'], s['away']))
            if name_sim(g['homeTeam']['name'], s['home']) + name_sim(g['awayTeam']['name'], s['away']) < 1.0:
                print('weak match', s['event'], g['homeTeam']['name'], g['awayTeam']['name']); continue
            rows = game_rows(g['id'], cache)
            if not any(r['start'] for r in rows): print('no lineup', s['event']); continue
            o, ou = s['odds_1x2'], s['odds_ou25']
            lh, la = market_lambdas(o['1'], o['X'], o['2'], ou['Over'], ou['Under'])
            squad = []
            for team, lam in ((g['homeTeam']['slug'], lh), (g['awayTeam']['slug'], la)):
                hist = team_history(team, games, g['date'], cache)
                for r in rows:
                    if r['team'] != team or not r['start'] or r['pos'] == 'Goalkeeper': continue
                    pr, info = player_prob(r['slug'], r['pos'], lam, hist)
                    squad.append(dict(slug=r['slug'], name=r['name'], team=team, starter=True, p=round(pr, 4),
                                      played=r['mins'] > 0, scored=r['goals'] > 0, **info))
            players = []
            for x in s['scorers']:
                best = max(squad, key=lambda q: name_sim(q['name'], x['unibet_name']), default=None)
                row = dict(x)
                if best is not None and name_sim(best['name'], x['unibet_name']) >= 0.8:
                    row.update(best); row['edge'] = round(best['p'] * x['odds'] - 1, 4); row['fair_odds'] = round(1 / max(best['p'], 1e-4), 2)
                players.append(row)
            ev = dict(s, sorare_game=g['id'], team_goals=dict(home=round(lh, 3), away=round(la, 3)), players=players,
                      result=f"{g['homeGoals']} - {g['awayGoals']}", lineup_type='official')
            os.makedirs(os.path.dirname(out), exist_ok=True)
            json.dump(ev, open(out, 'w'), indent=1, ensure_ascii=False)
            print('evaluated', s['event'], ev['result'], sum('slug' in p for p in players), 'starters priced')


# ---------------- report
def report(data):
    root = os.path.join(data, 'evaluated'); rows = []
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
    {'odds': odds, 'evaluate': evaluate, 'report': report}[cmd](data)
