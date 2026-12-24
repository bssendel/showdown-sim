"""Pull pregame NFL player props for Pinnacle, BetOnline and Bookmaker from OddsPapi.

Needs env ODDSPAPI_KEY (a GitHub Actions secret). Reads the island games from site/projections.json and only
asks for those starting within PROPS_DAYS days (default 2), to stay inside the free tier (250 requests a month):
one /fixtures call, one /markets call, one /odds call per game.
Writes site/props_raw.json {"fetched", "quotes": [{player, team, stat, book, line, over, under}], "diag": {...}}
for pipeline/props.py. American odds. Never fails the build and never prints the key.
"""
import datetime as dt, json, os, re, sys, time, urllib.parse, urllib.request, urllib.error, collections

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, 'site')
BASE = 'https://api.oddspapi.io/v4'
BOOKS = {'pinnacle': 'Pinnacle', 'betonline.ag': 'BetOnline', 'bookmaker.eu': 'Bookmaker'}
NFL_SPORT = 14
NFL_TOURNAMENT = 31  # NFL (sport 14 also holds college)
NICK = {'ARI': 'cardinals', 'ATL': 'falcons', 'BAL': 'ravens', 'BUF': 'bills', 'CAR': 'panthers', 'CHI': 'bears',
        'CIN': 'bengals', 'CLE': 'browns', 'DAL': 'cowboys', 'DEN': 'broncos', 'DET': 'lions', 'GB': 'packers',
        'HOU': 'texans', 'IND': 'colts', 'JAX': 'jaguars', 'KC': 'chiefs', 'LA': 'rams', 'LAC': 'chargers',
        'LV': 'raiders', 'MIA': 'dolphins', 'MIN': 'vikings', 'NE': 'patriots', 'NO': 'saints', 'NYG': 'giants',
        'NYJ': 'jets', 'PHI': 'eagles', 'PIT': 'steelers', 'SEA': 'seahawks', 'SF': '49ers', 'TB': 'buccaneers',
        'TEN': 'titans', 'WAS': 'commanders'}
# market name -> our stat; checked in order, so combos are caught first and skipped
STAT_RX = [(r'\+|&| and |combined|longest|first|1st|last|2\+|3\+|half|quarter|period|q[1-4]\b|attempts|completions|tackles|sacks|kick|field goal|points|interceptions? thrown.*\+', None),
           (r'pass\w* (yards|yds)', 'passing yards'), (r'pass\w* (touchdowns|tds?)', 'passing touchdowns'),
           (r'interception', 'interceptions'), (r'rush\w* (yards|yds)', 'rushing yards'),
           (r'(receiving|reception) (yards|yds)', 'receiving yards'), (r'receptions', 'receptions'),
           (r'td passes|touchdown passes', 'passing touchdowns'),
           (r'anytime.*(touchdown|td)|(touchdown|td) scorer|to score (a )?(td|touchdown)', 'anytime td')]

def log(*a): print('[props]', *a, flush=True)

def get(path, tries=4, **params):
    params['apiKey'] = os.environ['ODDSPAPI_KEY']
    url = f'{BASE}/{path}?{urllib.parse.urlencode(params)}'
    for t in range(tries):
        time.sleep(1.2)  # OddsPapi rate-limits back-to-back calls
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'Accept': 'application/json'}), timeout=40) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            body = e.read()[:300].decode('utf-8', 'replace').replace(os.environ['ODDSPAPI_KEY'], '***')
            if e.code == 429 and t < tries - 1:
                try: wait = json.loads(body)['error']['retryMs'] / 1000
                except Exception: wait = 2
                time.sleep(min(max(wait, 1), 30)); continue
            raise RuntimeError(f'{path}: HTTP {e.code} {body}') from None

def american(dec):
    dec = float(dec)
    if dec <= 1: return None
    return round((dec - 1) * 100) if dec >= 2 else round(-100 / (dec - 1))

def stat_of(name):
    n = name.lower()
    for rx, st in STAT_RX:
        if re.search(rx, n):
            return st
    return False

def as_list(x):
    return list(x.values()) if isinstance(x, dict) else (x or [])

def main():
    if not os.environ.get('ODDSPAPI_KEY'):
        log('ODDSPAPI_KEY secret not set: skipping props (pure model build)'); return
    log('ODDSPAPI_KEY is set (length %d)' % len(os.environ['ODDSPAPI_KEY']))
    days = int(os.environ.get('PROPS_DAYS') or 2)
    proj = json.load(open(os.path.join(SITE, 'projections.json')))
    today = dt.date.today()
    games = [g for g in proj['games'] if 0 <= (dt.date.fromisoformat(g['gameday']) - today).days <= days]
    log(f'island games within {days} days:', [g['game_id'] for g in games] or 'none')
    if not games: return
    lo = min(g['gameday'] for g in games); hi = (dt.date.fromisoformat(max(g['gameday'] for g in games)) + dt.timedelta(days=2)).isoformat()
    fx = as_list(get('fixtures', sportId=NFL_SPORT, tournamentId=NFL_TOURNAMENT, **{'from': lo, 'to': hi}))
    log(f'/fixtures accepted the key: {len(fx)} NFL fixtures {lo}..{hi}')
    if fx: log('fixture fields:', sorted(fx[0].keys()))
    for f in fx[:12]: log('fixture', f.get('fixtureId'), [v for k, v in f.items() if isinstance(v, str) and 'name' in k.lower()])
    mk = {}
    for m in as_list(get('markets', sportId=NFL_SPORT)):
        mk[str(m.get('marketId'))] = m
    log(f'/markets: {len(mk)} markets in catalog')
    quotes, diag = [], {}
    for g in games:
        want = {NICK[g['home']], NICK[g['away']]}
        f = next((f for f in fx if all(w in json.dumps(f).lower() for w in want)), None)
        if not f:
            log(g['game_id'], 'no matching OddsPapi fixture'); continue
        try:
            od = get('odds', fixtureId=f['fixtureId'], bookmakers=','.join(BOOKS))
        except Exception as e:
            log(g['game_id'], 'odds skipped:', e); continue
        bo = od.get('bookmakerOdds') or {}
        log(g['game_id'], 'books in response:', {k: len((v or {}).get('markets') or {}) for k, v in bo.items()})
        d = diag[g['game_id']] = {'fixture': f['fixtureId'], 'books': {}}
        names = collections.Counter()
        for slug, book in BOOKS.items():
            b = bo.get(slug) or {}
            # (player, stat, line) -> {'over': price, 'under': price}
            pairs = collections.defaultdict(dict); n_player = 0
            for mid, m in (b.get('markets') or {}).items():
                cat = mk.get(str(mid), {})
                mname = str(cat.get('marketName') or m.get('marketName') or '')
                line = cat.get('handicap', m.get('handicap'))
                onames = {str(o.get('outcomeId')): str(o.get('outcomeName', '')) for o in as_list(cat.get('outcomes'))}
                for oid, o in (m.get('outcomes') or {}).items():
                    for plid, p in (o.get('players') or {}).items():
                        if plid == '0' or not p.get('playerName') or not p.get('active', True) or not p.get('price'):
                            continue
                        n_player += 1
                        st = stat_of(mname)
                        if st is False: names[mname] += 1
                        if not st: continue
                        side = onames.get(str(oid), '').lower()
                        side = 'over' if side.startswith(('over', 'yes')) else 'under' if side.startswith(('under', 'no')) else None
                        if side is None: continue
                        ln = 0.5 if st == 'anytime td' else line
                        if ln is None: continue
                        pairs[(p['playerName'], st, float(ln))][side] = american(p['price'])
            # main line per player+stat: the pair closest to even
            best = {}
            for (pl, st, ln), s in pairs.items():
                if s.get('over') is None or (s.get('under') is None and st != 'anytime td'): continue
                po = 1 / (1 + (s['over'] / 100 if s['over'] > 0 else 100 / -s['over']))
                score = abs(po - 0.5) if st != 'anytime td' else 0
                if (pl, st) not in best or score < best[(pl, st)][0]:
                    best[(pl, st)] = (score, ln, s)
            for (pl, st), (_, ln, s) in best.items():
                quotes.append(dict(game=g['game_id'], player=pl, team='', stat=st, book=book, line=ln, over=s['over'], under=s.get('under') or ''))
            d['books'][book] = dict(player_prices=n_player, props=len(best), by_stat=dict(collections.Counter(st for _, st in best)))
            log(f"{g['game_id']} {book}: {n_player} player prices, {len(best)} usable props {d['books'][book]['by_stat']}")
        if names:
            log(g['game_id'], 'unused player markets:', dict(names.most_common(12)))
    with open(os.path.join(SITE, 'props_raw.json'), 'w') as fh:
        json.dump(dict(fetched=dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%d %H:%M UTC'), source='OddsPapi',
                       quotes=quotes, diag=diag), fh)
    log(f'wrote {len(quotes)} quotes to site/props_raw.json')

if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        log('props pull skipped:', repr(e).replace(os.environ.get('ODDSPAPI_KEY') or '\0', '***'))
