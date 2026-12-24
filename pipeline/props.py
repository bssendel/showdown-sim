"""Sharp-book player props -> calibrated sims.

Bryan's books: Pinnacle, BetOnline, Bookmaker. For each player and stat we
1. remove the vig from each book's over/under pair (multiplicative),
2. turn each book's (line, fair P(over)) into a setting of that player's own sim distribution
   that hits it (a yardage/count scale k, or a TD probability),
3. average those settings over whichever of the books posted the prop, and
4. move the player's sim draws to that setting and recompute DK points from the changed stats.

Draws are moved in place (rank-preserving scaling), so a sim where the game shoots out is still the sim
where the player has his big game: correlations, the exported sims, medians and ceilings stay consistent.
Players with no props, kickers and DSTs are left on the model.

Input: a list of quotes {player, team?, stat, book, line, over, under} (American odds; under may be blank).
They come from props/*.csv (manual) and site/props_raw.json (written by an odds-service fetch step, if any).
"""
import csv, difflib, glob, json, os, re
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BOOKS = {'pinnacle': 'Pinnacle', 'betonline': 'BetOnline', 'betonlineag': 'BetOnline', 'betonline.ag': 'BetOnline',
         'bookmaker': 'Bookmaker', 'bookmakereu': 'Bookmaker', 'bookmaker.eu': 'Bookmaker'}
STATS = {  # alias -> sim stat key
    'pass_yd': 'pass_yd', 'passing_yards': 'pass_yd', 'pass_yds': 'pass_yd', 'player_pass_yds': 'pass_yd',
    'pass_td': 'pass_td', 'passing_touchdowns': 'pass_td', 'pass_tds': 'pass_td', 'player_pass_tds': 'pass_td',
    'int': 'int', 'interceptions': 'int', 'pass_int': 'int', 'player_pass_interceptions': 'int',
    'rush_yd': 'rush_yd', 'rushing_yards': 'rush_yd', 'rush_yds': 'rush_yd', 'player_rush_yds': 'rush_yd',
    'rec_yd': 'rec_yd', 'receiving_yards': 'rec_yd', 'rec_yds': 'rec_yd', 'player_reception_yds': 'rec_yd',
    'rec': 'rec', 'receptions': 'rec', 'player_receptions': 'rec',
    'td': 'td', 'anytime_td': 'td', 'touchdowns': 'td', 'player_anytime_td': 'td',
}
YARDS = {'pass_yd', 'rush_yd', 'rec_yd'}
COUNTS = {'rec', 'pass_td', 'int', 'td'}
ONE_SIDED_MARGIN = 1.06  # yes-only TD prices: assume ~6% overround

def norm_name(s):
    s = re.sub(r'^([^,]+),\s*(.+)$', r'\2 \1', str(s))  # "Last, First" -> "First Last"
    return re.sub(r'(jr|sr|ii|iii|iv|v)$', '', re.sub(r'[^a-z]', '', s.lower()))

def dec(am):
    am = float(am)
    return 1 + (am / 100 if am > 0 else 100 / -am)

def fair_over(over, under):
    po = 1 / dec(over)
    if under in (None, ''):
        return min(po / ONE_SIDED_MARGIN, 0.99)
    pu = 1 / dec(under)
    return po / (po + pu)

def load_quotes(site_dir):
    q = []
    for path in sorted(glob.glob(os.path.join(ROOT, 'props', '*.csv'))):
        for r in csv.DictReader(open(path, newline='', encoding='utf-8-sig')):
            q.append({k.strip().lower(): (v or '').strip() for k, v in r.items() if k})
    raw = os.path.join(site_dir, 'props_raw.json')
    if os.path.exists(raw):
        q += json.load(open(raw)).get('quotes', [])
    out = []
    for r in q:
        stat = STATS.get(str(r.get('stat', '')).lower().replace(' ', '_'))
        book = BOOKS.get(re.sub(r'\s+', '', str(r.get('book', '')).lower()))
        if not stat or not book or r.get('over') in (None, '') or r.get('line') in (None, ''):
            continue
        try:
            out.append(dict(game=r.get('game') or '', raw=str(r['player']), name=norm_name(r['player']), team=(r.get('team') or '').upper(), stat=stat, book=book,
                            line=float(r['line']), p=fair_over(r['over'], r.get('under'))))
        except (ValueError, ZeroDivisionError):
            continue
    return out

def _bisect(fn, target, lo, hi, it=40):
    """fn increasing in k; find k with fn(k) ~= target."""
    flo, fhi = fn(lo), fn(hi)
    if target <= flo: return lo
    if target >= fhi: return hi
    for _ in range(it):
        mid = (lo + hi) / 2
        if fn(mid) < target: lo = mid
        else: hi = mid
    return (lo + hi) / 2

def _count_adjust(x, line, p, u, pts):
    """Set P(x > line) to p with the smallest move: add one to some sims sitting just under the line,
    or take one from some sims just over it. Sims are picked at random, weighted by his team's points
    (more points, likelier to gain one), so the tails and game-script correlation stay as simulated."""
    x = x.copy(); k = int(np.floor(line)); cur = (x > line).mean()
    n = int(round(abs(p - cur) * len(x)))
    if n == 0: return x
    up = p > cur
    w = pts + 1.0 if up else 1.0 / (pts + 1.0)
    z = np.flatnonzero(x == (k if up else k + 1))
    pick = z[np.argsort(-(np.log(u[z]) / w[z]))[:n]]   # weighted sampling without replacement
    x[pick] += 1 if up else -1
    return x

def _parts(raw):
    raw = re.sub(r'^([^,]+),\s*(.+)$', r'\2 \1', str(raw)).lower()
    t = [re.sub(r'[^a-z]', '', w) for w in re.split(r'[\s-]+', raw)]
    t = [w for w in t if w and w not in ('jr', 'sr', 'ii', 'iii', 'iv', 'v')]
    return (t[0][:1], t[-1]) if t else ('', '')

def calibrate(res, names, team_pts, quotes, rng, game_id='', kmin=0.5, kmax=2.0):
    """Move sims in res (pid -> (team, f, stat)) to the averaged book settings. Returns {pid: note}.
    Quotes tagged with another game are skipped. Names match exactly, else by first initial + last name
    (e.g. 'Jacory Merritt' -> Jacory Croskey-Merritt, 'Chigoziem Okonkwo' -> Chig Okonkwo) when that is unique."""
    quotes = [q for q in quotes if not q.get('game') or not game_id or q['game'] == game_id]
    by = {}
    for q in quotes:
        by.setdefault(q['name'], []).append(q)
    mine = {norm_name(names.get(pid, (pid,))[0]) for pid in res}
    loose = {}
    for pid in res:
        if pid.startswith('DST_'): continue
        loose.setdefault(_parts(names.get(pid, (pid,))[0]), []).append(norm_name(names.get(pid, (pid,))[0]))
    for nm in [n for n in list(by) if n not in mine]:
        i, last = _parts(by[nm][0].get('raw', nm))
        cand = [c for (ci, cl), cs in loose.items() if ci == i and (cl.endswith(last) or last.endswith(cl) or difflib.SequenceMatcher(None, cl, last).ratio() >= 0.85) for c in cs]
        if len(set(cand)) == 1 and cand[0] not in by:
            by[cand[0]] = by.pop(nm)
    notes = {}
    for pid, (team, f, st) in list(res.items()):
        nm = names.get(pid, (pid, '?'))[0]
        qs = [q for q in by.get(norm_name(nm), []) if not q['team'] or q['team'] == team]
        if not qs or pid.startswith('DST_'):
            continue
        f = f.copy(); st = dict(st); used = {}; books = set()
        N = len(f)
        for stat in ('pass_yd', 'pass_td', 'int', 'rush_yd', 'rec_yd', 'rec', 'td'):
            sq = [q for q in qs if q['stat'] == stat]
            if not sq or stat not in st:
                continue
            x = np.asarray(st[stat], float)
            if stat in YARDS:
                ks = [_bisect(lambda k: (k * x > q['line']).mean(), q['p'], kmin, kmax) for q in sq]
                new = float(np.exp(np.mean(np.log(ks)))) * x
            else:  # counts (TD, receptions, pass TD, INT): books at the most common line, fair P averaged
                lines = [q['line'] for q in sq]
                L = max(set(lines), key=lambda v: (lines.count(v), -abs(v - np.median(lines))))
                p = float(np.mean([q['p'] for q in sq if q['line'] == L]))
                new = _count_adjust(x.astype(int), L, p, rng.random(N), np.asarray(team_pts[team], float)).astype(float)
            d = new - x
            if stat in ('rec_yd', 'rush_yd'):
                f += 0.1 * d + 3 * ((new >= 100).astype(float) - (x >= 100))
            elif stat == 'pass_yd':
                f += 0.04 * d + 3 * ((new >= 300).astype(float) - (x >= 300))
            elif stat == 'pass_td':
                f += 4 * d
            elif stat == 'int':
                f -= d
            elif stat == 'rec':
                f += d
            elif stat == 'td':
                f += 6 * d
            st[stat] = new
            used[stat] = len(sq); books |= {q['book'] for q in sq}
        if used:
            USED.update(q['raw'] for q in qs)
            res[pid] = (team, f, st)
            notes[pid] = f"props: {len(books)} book{'s' if len(books) > 1 else ''} ({', '.join(LABEL[s] for s in used)})"
    return notes

USED = set()  # raw quote names that tuned someone
LABEL = {'pass_yd': 'pass yds', 'pass_td': 'pass TD', 'int': 'INT', 'rush_yd': 'rush yds', 'rec_yd': 'rec yds',
         'rec': 'rec', 'td': 'TD'}
