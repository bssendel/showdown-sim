"""Find two-game DraftKings Classic slates and write site/dfs/slates.json for the slate page.

Reads site/projections.json (run after build_projections.py): the slate page reuses those projections and
the sims in site/sims, so this step only adds which two games go together and their Classic salaries.
Slates come from two places:
  1. DraftKings' lobby: Classic draft groups holding exactly two games.
  2. The schedule: days with exactly two standalone games (a Saturday doubleheader), so the slate shows up
     with projections before DraftKings posts it.
Fallback: a DraftKings Classic salary CSV for the four teams, dropped into salaries/, wins for its slate.
Never fails the build: on an error it logs and writes what it has.
"""
import collections, csv, glob, json, os, sys
import datetime as dt
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fetch_dk_salaries import DK2NFLVERSE, DRAFTABLES, LOBBY, ROOT, SITE, get, norm

CLASSIC = 1       # DraftKings GameTypeId
FLEX_SLOT = 70    # rosterSlotId of FLEX in Classic
OUT = os.path.join(SITE, 'dfs', 'slates.json')
team = lambda t: DK2NFLVERSE.get(t, t)

def schedule():
    """Unplayed games, {game_id: row}, and the same-day pairs of standalone games within 8 days."""
    path = os.path.join(os.environ.get('SHOWDOWN_DATA', os.path.join(ROOT, 'data')), 'games.csv')
    today = dt.date.today().isoformat(); end = (dt.date.today() + dt.timedelta(days=8)).isoformat()
    rows = [r for r in csv.DictReader(open(path, encoding='utf-8')) if today <= r['gameday'] <= end and r['result'] in ('', 'NA')]
    slot = collections.Counter((r['gameday'], r['gametime']) for r in rows)
    day = collections.defaultdict(list)
    for r in rows: day[r['gameday']].append(r)
    pairs = [[r['game_id'] for r in sorted(d, key=lambda r: r['gametime'])] for _, d in sorted(day.items())
             if len(d) == 2 and all(slot[(r['gameday'], r['gametime'])] == 1 for r in d)]
    return {r['game_id']: r for r in rows}, pairs

def from_lobby(sched):
    """{(game_id, game_id): entry} for every two-game Classic draft group."""
    by_teams = {frozenset((r['home_team'], r['away_team'])): g for g, r in sched.items()}
    groups = [g for g in get(LOBBY).get('DraftGroups', []) if g.get('GameTypeId') == CLASSIC and g.get('GameCount') == 2]
    print(f'lobby: {len(groups)} two-game Classic draft groups')
    out = {}
    for g in groups:
        dgid = g['DraftGroupId']
        try:
            d = get(DRAFTABLES.format(dgid))
        except Exception as e:
            print('draftables failed', dgid, e); continue
        gids = [by_teams.get(frozenset(team(c[k]['abbreviation']) for k in ('homeTeam', 'awayTeam'))) for c in d.get('competitions', [])]
        if len(gids) != 2 or None in gids:
            print(dgid, 'games not in the schedule, skipped'); continue
        gids.sort(key=lambda x: (sched[x]['gameday'], sched[x]['gametime']))
        players = {}
        for r in d.get('draftables', []):
            if not r.get('salary'): continue
            p = players.setdefault(r['playerId'], dict(name=r['displayName'], team=team(r['teamAbbreviation']), pos=r['position'],
                                                       salary=r['salary'], status=r.get('status') or ''))
            p['flex_id' if r['rosterSlotId'] == FLEX_SLOT else 'id'] = r['draftableId']
        e = dict(draft_group=dgid, players=list(players.values()))
        if len(e['players']) > len(out.get(tuple(gids), {}).get('players', [])):
            out[tuple(gids)] = e
    return out

def from_csvs(slates, sched):
    for path in sorted(glob.glob(os.path.join(ROOT, 'salaries', '*.csv')), key=os.path.getmtime):
        try:
            rows = [{k.strip().lower(): (v or '').strip() for k, v in r.items() if k} for r in csv.DictReader(open(path, newline='', encoding='utf-8-sig'))]
            teams = {team(r['teamabbrev']) for r in rows if r.get('teamabbrev')}
            if len(teams) != 4: continue  # showdown file
            for gids in slates:
                if teams == {t for g in gids for t in (sched[g]['home_team'], sched[g]['away_team'])}:
                    slates[gids] = dict(draft_group='csv', players=[dict(name=r['name'], team=team(r['teamabbrev']), pos=r['position'],
                                        salary=int(float(r['salary'])), status='', id=r.get('id'), flex_id=r.get('id')) for r in rows if r.get('salary')])
                    print(f'{gids}: salaries from {os.path.basename(path)}')
        except Exception as e:
            print(f'{os.path.basename(path)}: could not read ({e!r})')

def main():
    proj = json.load(open(os.path.join(SITE, 'projections.json')))
    sched, pairs = schedule()
    slates = {tuple(p): dict(draft_group=None, players=[]) for p in pairs}
    try:
        slates.update(from_lobby(sched))
    except Exception as e:
        print('DK pull skipped:', repr(e))
    from_csvs(slates, sched)
    have = {g['game_id'] for g in proj['games']}
    out = []
    for gids, e in sorted(slates.items(), key=lambda x: [(sched[g]['gameday'], sched[g]['gametime']) for g in x[0]]):
        games = [dict(game_id=g, away=sched[g]['away_team'], home=sched[g]['home_team'], gameday=sched[g]['gameday'],
                      weekday=sched[g]['weekday'], gametime=sched[g]['gametime'], projected=g in have) for g in gids]
        if not any(g['projected'] for g in games): continue
        out.append(dict(id='-'.join(g.split('_', 2)[2].replace('_', '') for g in gids), games=games, **e))
        keys = {(norm(p['name']) if p['pos'] != 'DST' else 'dst', p['team']) for p in e['players']}
        miss = [p['player'] for p in proj['players'] if keys and p['game_id'] in gids and p['pos'] != 'K'
                and (norm(p['player']) if p['pos'] != 'DST' else 'dst', p['team']) not in keys]
        print(out[-1]['id'], f"{len(e['players'])} salaries; no line yet: {[g for g in gids if g not in have] or 'none'}; unmatched projections: {miss or 'none'}")
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump(out, open(OUT, 'w'))
    print(len(out), 'two-game slates')

if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print('slate step skipped:', repr(e))
        if not os.path.exists(OUT):
            os.makedirs(os.path.dirname(OUT), exist_ok=True); json.dump([], open(OUT, 'w'))
