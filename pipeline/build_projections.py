"""NFL showdown DFS projections (DraftKings scoring) via Monte Carlo game simulation.

Inputs: free nflverse data (play-by-play, schedules with spread/total, weekly rosters,
injuries, snap counts). Output: site/projections.json and site/projections.csv.

Usage: python pipeline/build_projections.py [--season 2026] [--games ID,ID] [--sims 20000]
With no --games it picks every upcoming island game (standalone kickoff slot) in the
next 8 days that has a spread and total.
"""
import argparse, base64, json, os, sys, datetime as dt
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import props
import numpy as np, pandas as pd

BASE = 'https://github.com/nflverse/nflverse-data/releases/download/'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.environ.get('SHOWDOWN_DATA', os.path.join(ROOT, 'data'))
OUT = os.path.join(ROOT, 'site')
CEIL_Q = 0.90  # ceiling percentile

def fetch(rel, name, refresh):
    os.makedirs(DATA, exist_ok=True)
    path = os.path.join(DATA, name)
    if refresh or not os.path.exists(path):
        import urllib.request
        urllib.request.urlretrieve(BASE + rel, path)
    return path

def load(season, refresh):
    f = lambda rel: fetch(rel, rel.split('/')[-1], refresh)
    pbp = pd.concat([pd.read_parquet(f(f'pbp/play_by_play_{y}.parquet')) for y in (season - 1, season)], ignore_index=True)
    games = pd.read_csv(f('schedules/games.csv'))
    ros = pd.read_csv(f(f'weekly_rosters/roster_weekly_{season}.csv'), low_memory=False)
    inj = pd.read_csv(f(f'injuries/injuries_{season}.csv'))
    snaps = pd.read_csv(f(f'snap_counts/snap_counts_{season}.csv'))
    players = pd.read_csv(f('players/players.csv'), low_memory=False)
    return pbp, games, ros, inj, snaps, players

def pick_games(games, season, ids, today):
    g = games[games.season == season].copy()
    if ids:
        return g[g.game_id.isin(ids)]
    g = g[(g.gameday >= today) & (g.gameday <= (pd.Timestamp(today) + pd.Timedelta(days=8)).strftime('%Y-%m-%d'))]
    g = g[g.result.isna()]
    slot = g.groupby(['gameday', 'gametime']).game_id.transform('count')
    # island = alone in its kickoff slot and not a Sunday-afternoon window (TNF/SNF/MNF/Sat/holiday)
    island = (slot == 1) & ((g.weekday != 'Sunday') | (g.gametime >= '19:00'))
    return g[island & g.spread_line.notna() & g.total_line.notna()]

# ---------------------------------------------------------------- usage + efficiency
def team_profiles(pbp, season):
    p = pbp[(pbp.season == season) & (pbp.season_type == 'REG')]
    off = p[p.play_type.isin(['pass', 'run']) & (p.two_point_attempt != 1)]
    g = off.groupby(['posteam', 'game_id'])
    tg = pd.DataFrame({'att': g.pass_attempt.sum() - g.sack.sum(), 'db': g.qb_dropback.sum(),
                       'rush': g.rush_attempt.sum(), 'sack': g.sack.sum()}).reset_index()
    wk = p.groupby('game_id').week.first()
    tg['week'] = tg.game_id.map(wk)
    tg = tg.sort_values('week')
    prof = {}
    for t, d in tg.groupby('posteam'):
        w = 0.88 ** np.arange(len(d))[::-1]
        prof[t] = {k: float(np.average(d[k], weights=w)) for k in ('att', 'rush', 'db', 'sack')}
    # points scored per game (for pace adj) and pass-TD fraction
    sc = pd.concat([p.groupby('game_id').agg(t=('home_team', 'first'), pts=('home_score', 'first')),
                    p.groupby('game_id').agg(t=('away_team', 'first'), pts=('away_score', 'first'))])
    for t, d in sc.groupby('t'):
        prof[t]['pts'] = float(d.pts.mean())
    tds = off[off.touchdown == 1]
    tds = tds[tds.td_team == tds.posteam]
    for t in prof:
        d = tds[tds.posteam == t]
        npass, nrush = int(d.pass_touchdown.sum()), int(d.rush_touchdown.sum())
        prof[t]['pass_td_frac'] = (npass + 0.6 * 12) / (npass + nrush + 12)
    # defence: yards per target / carry allowed vs league, sacks per dropback, INT rate
    lg_rec = off[off.pass_attempt == 1].receiving_yards.fillna(0).mean()
    lg_ry = off[off.rush_attempt == 1].rushing_yards.fillna(0).mean()
    for t in prof:
        d = off[off.defteam == t]
        pa = d[(d.pass_attempt == 1) & (d.sack != 1)]
        ra = d[d.rush_attempt == 1]
        prof[t]['def_pass'] = 1 + 0.5 * (pa.receiving_yards.fillna(0).mean() / lg_rec - 1)
        prof[t]['def_rush'] = 1 + 0.5 * (ra.rushing_yards.fillna(0).mean() / lg_ry - 1)
        prof[t]['def_sack'] = float((d.sack.sum() + 0.065 * 150) / (d.qb_dropback.sum() + 150))
        prof[t]['def_int'] = float((d.interception.sum() + 0.022 * 200) / (len(pa) + 200))
    return prof

def redistribute(u, out_ids, pos_map):
    """Drop ruled-out players and hand their target/carry/red-zone shares to teammates at the same position
    (in proportion to each teammate's own share); with no teammate at his position, to everyone remaining."""
    moved = []
    for pid in [p for p in out_ids if p in u]:
        d = u.pop(pid); moved.append(pid)
        pos = pos_map.get(pid, 'WR')
        for k in ('tgt', 'rsh', 'rz', 'gl'):
            same = [q for q in u if pos_map.get(q) == pos and u[q][k] > 0] or [q for q in u if u[q][k] > 0]
            tot = sum(u[q][k] for q in same)
            for q in same:
                u[q][k] += d[k] * u[q][k] / tot
    return moved

def names_of(r, pid):
    m = r[r.gsis_id == pid]
    return m.full_name.iloc[0] if len(m) else pid

def player_usage(pbp, season, team, roster_ok, played):
    p = pbp[(pbp.season == season) & (pbp.season_type == 'REG') & (pbp.posteam == team) & (pbp.two_point_attempt != 1)]
    p = p[p.play_type.isin(['pass', 'run'])]
    games = p.groupby('game_id').week.first().sort_values()
    rows = []
    for gid, wk in games.items():
        d = p[p.game_id == gid]
        pa = d[(d.pass_attempt == 1) & (d.sack != 1) & d.receiver_player_id.notna()]
        ra = d[(d.rush_attempt == 1) & d.rusher_player_id.notna()]
        rz = pa[pa.yardline_100 <= 20]
        gl = ra[ra.yardline_100 <= 10]
        part = played.get((gid, team), set())
        ids = set(pa.receiver_player_id) | set(ra.rusher_player_id) | part
        for pid in ids:
            if part and pid not in part:
                continue
            rows.append(dict(game_id=gid, week=wk, pid=pid,
                             tgt=(pa.receiver_player_id == pid).sum() / max(len(pa), 1),
                             rz=(rz.receiver_player_id == pid).sum() / max(len(rz), 1) if len(rz) else np.nan,
                             rsh=(ra.rusher_player_id == pid).sum() / max(len(ra), 1),
                             gl=(gl.rusher_player_id == pid).sum() / max(len(gl), 1) if len(gl) else np.nan))
    u = pd.DataFrame(rows)
    last_gid = games.index[-1]
    out = {}
    for pid, d in u.groupby('pid'):
        if pid not in roster_ok:
            continue
        d = d.sort_values('week').tail(6)
        w = 0.8 ** np.arange(len(d))[::-1]
        # thin samples shrink toward zero (role uncertainty)
        n = len(d); s = n / (n + 0.25)
        rec = dict(tgt=np.average(d.tgt, weights=w) * s, rsh=np.average(d.rsh, weights=w) * s,
                   games=n, missed_last=bool(last_gid not in set(d.game_id)))
        rzw = d.rz.notna(); glw = d.gl.notna()
        rec['rz'] = np.average(d.rz[rzw], weights=w[rzw.values]) * s if rzw.any() else rec['tgt']
        rec['gl'] = np.average(d.gl[glw], weights=w[glw.values]) * s if glw.any() else rec['rsh']
        out[pid] = rec
    return out

def eff_pools(pbp):
    p = pbp[(pbp.season_type == 'REG') & (pbp.two_point_attempt != 1)]
    pa = p[(p.pass_attempt == 1) & (p.sack != 1) & p.receiver_player_id.notna()]
    ra = p[(p.rush_attempt == 1) & p.rusher_player_id.notna()]
    rec = {k: v.receiving_yards.fillna(0).values for k, v in pa.groupby('receiver_player_id')}
    rush = {k: v.rushing_yards.fillna(0).values for k, v in ra.groupby('rusher_player_id')}
    return rec, rush, pa, ra

# ---------------------------------------------------------------- simulation
DST_PA = [(0, 10), (6, 7), (13, 4), (20, 1), (27, 0), (34, -1), (999, -4)]

def dst_pa_pts(pa):
    out = np.full(pa.shape, -4.0)
    for hi, v in reversed(DST_PA):
        out[pa <= hi] = v
    return out

def sample_pool(rng, own, pool, n_draws, k):
    """Draw n_draws yards: from own history w.p. len/(len+k) else from position pool."""
    w = len(own) / (len(own) + k) if len(own) else 0.0
    use_own = rng.random(n_draws) < w
    out = pool[rng.integers(0, len(pool), n_draws)].astype(float)
    if len(own):
        out[use_own] = own[rng.integers(0, len(own), use_own.sum())]
    return out

def sim_game(rng, game, prof, usage, info, pools, N):
    rec_pool, rush_pool, pos_rec, pos_rush, qb_int = pools
    home, away = game.home_team, game.away_team
    spread, total = float(game.spread_line), float(game.total_line)  # spread>0: home favoured
    imp = {home: (total + spread) / 2, away: (total - spread) / 2}
    z_tot = rng.standard_normal(N); z_mar = rng.standard_normal(N)
    T = total + 9.5 * z_tot
    M = spread + 12.5 * z_mar          # home margin
    pts_target = {home: np.clip((T + M) / 2, 0, None), away: np.clip((T - M) / 2, 0, None)}
    res = {}; team_out = {}
    for team, opp in ((home, away), (away, home)):
        pr, po = prof[team], prof[opp]
        mar = M if team == home else -M
        P = pts_target[team]
        tds = rng.poisson(np.clip(P, 0.5, None) * 0.112)
        fgs = rng.poisson(np.clip(1.6 + 0.03 * (P - 22), 0.3, None))
        pts = tds * 6.95 + fgs * 3
        exp_mar = spread if team == home else -spread
        pace = 1 + 0.004 * (imp[team] - pr['pts'])
        att_mu = pr['att'] * pace + 0.10 * exp_mar * -1 + 0.22 * -(mar - exp_mar) + 0.12 * (T - total)
        rsh_mu = pr['rush'] * pace + 0.25 * exp_mar + 0.25 * (mar - exp_mar) + 0.10 * (T - total)
        att = np.clip(np.round(att_mu + 4.5 * rng.standard_normal(N)), 12, 65).astype(int)
        rsh = np.clip(np.round(rsh_mu + 3.5 * rng.standard_normal(N)), 8, 50).astype(int)
        eff = 1 + 0.12 * (P - imp[team]) / 10   # yardage tracks scoring
        u = usage[team]
        pids = list(u)
        tgt = np.array([u[i]['tgt'] for i in pids]); rs = np.array([u[i]['rsh'] for i in pids])
        rzs = np.array([0.5 * u[i]['tgt'] + 0.5 * u[i]['rz'] for i in pids])
        gls = np.array([0.35 * u[i]['rsh'] + 0.65 * u[i]['gl'] for i in pids])
        qb = info[team]['qb']
        qi = pids.index(qb) if qb in pids else None
        if qi is not None:
            tgt[qi] = 0; rzs[qi] = 0
        def norm(v, cap):
            s = v.sum(); return v * (cap / s) if s > cap else v
        tgt = norm(tgt, 0.97); rs = norm(rs, 0.99); rzs = norm(rzs, 0.97); gls = norm(gls, 0.99)
        # per-sim share noise (Dirichlet) incl. "other" bucket
        def dshares(v, conc):
            a = np.append(v, max(1 - v.sum(), 0.01)) * conc + 0.05
            return rng.dirichlet(a, N)
        T_sh = dshares(tgt, 28); R_sh = dshares(rs, 35)
        n_t = np.array([rng.multinomial(att[i], T_sh[i]) for i in range(N)])
        n_r = np.array([rng.multinomial(rsh[i], R_sh[i]) for i in range(N)])
        n_ptd = rng.binomial(tds, pr['pass_td_frac'])
        n_rtd = tds - n_ptd
        PT = dshares(rzs, 30); RT = dshares(gls, 30)
        ptd = np.array([rng.multinomial(n_ptd[i], PT[i]) for i in range(N)])
        rtd = np.array([rng.multinomial(n_rtd[i], RT[i]) for i in range(N)])
        dp, dr = po['def_pass'], po['def_rush']
        rec_y = np.zeros((N, len(pids) + 1)); rush_y = np.zeros((N, len(pids) + 1))
        for j, pid in enumerate(pids + ['__other']):
            pos = info[team]['pos'].get(pid, 'WR')
            prp = pos_rec.get(pos, pos_rec['WR']); prr = pos_rush.get(pos, pos_rush['RB'])
            for mat, cnt, own, pool, mult, k in ((rec_y, n_t[:, j], rec_pool.get(pid, np.array([])), prp, dp, 60),
                                                 (rush_y, n_r[:, j], rush_pool.get(pid, np.array([])), prr, dr, 80)):
                tot = cnt.sum()
                if tot == 0: continue
                draws = sample_pool(rng, own, pool, tot, k) * mult
                idx = np.repeat(np.arange(N), cnt)
                mat[:, j] = np.bincount(idx, weights=draws, minlength=N)
        rec_y *= eff[:, None]; rush_y *= eff[:, None]
        pass_y = rec_y.sum(1)
        recs = np.zeros_like(rec_y)
        for j in range(len(pids) + 1):
            # receptions: catch prob ~ fraction of non-zero-yard targets, approx via pool
            pid = (pids + ['__other'])[j]
            own = rec_pool.get(pid, np.array([]))
            cr = ((own != 0).sum() + 0.66 * 40) / (len(own) + 40)
            recs[:, j] = rng.binomial(n_t[:, j], min(cr + 0.02, 0.95))
        qint = qb_int.get(qb, 0.023) * (1 + 0.5 * (po['def_int'] / 0.022 - 1))
        ints = rng.binomial(att, min(qint, 0.06))
        sacks = rng.binomial(np.round(att / (1 - po['def_sack'])).astype(int), po['def_sack'])
        team_out[team] = dict(pts=pts, ints=ints, sacks=sacks, tds=tds, fgs=fgs)
        for j, pid in enumerate(pids):
            touches = n_t[:, j] + n_r[:, j]
            fl = rng.binomial(touches, 0.006)
            f = 0.1 * rec_y[:, j] + recs[:, j] + 6 * ptd[:, j] + 0.1 * rush_y[:, j] + 6 * rtd[:, j] - fl
            f += 3 * (rec_y[:, j] >= 100) + 3 * (rush_y[:, j] >= 100)
            stat = dict(tgt=n_t[:, j], rec=recs[:, j], rec_yd=rec_y[:, j], rush=n_r[:, j], rush_yd=rush_y[:, j],
                        td=ptd[:, j] + rtd[:, j])
            if pid == qb:
                f += 0.04 * pass_y + 4 * n_ptd - ints + 3 * (pass_y >= 300)
                stat.update(pass_yd=pass_y, pass_td=n_ptd, int=ints)
            res[pid] = (team, f, stat)
        # kicker
        k = info[team].get('k')
        if k:
            xp = rng.binomial(tds, 0.95)
            dist = rng.choice([3, 4, 5], size=fgs.sum(), p=[0.42, 0.32, 0.26])
            fgp = np.bincount(np.repeat(np.arange(N), fgs), weights=dist, minlength=N)
            res[k] = (team, xp + fgp, dict(fg=fgs, xp=xp))
    for team, opp in ((home, away), (away, home)):
        o = team_out[opp]
        sacks_made = team_out[opp]['sacks']
        fr = rng.poisson(0.55, N); dtd = rng.binomial(1, 0.09, N)
        f = sacks_made + 2 * o['ints'] + 2 * fr + 6 * dtd + dst_pa_pts(o['pts'])
        res[f'DST_{team}'] = (team, f, dict(sacks=sacks_made, int=o['ints']))
    return res, imp, {t: team_out[t]['pts'] for t in team_out}

def write_sims(out, gid, res, pids, n, home_pts, away_pts):
    """Correlated sim draws for the optimizer: same row index = same simulated game.
    Stored as base64 little-endian int16 of points*10, player-major."""
    os.makedirs(os.path.join(out, 'sims'), exist_ok=True)
    arr = np.stack([np.clip(np.round(res[p][1][:n] * 10), -32768, 32767) for p in pids]).astype('<i2')
    with open(os.path.join(out, 'sims', f'{gid}.json'), 'w') as fh:
        enc = lambda x: base64.b64encode(np.round(x[:n]).astype('<i2').tobytes()).decode()
        json.dump(dict(pids=pids, n=int(arr.shape[1]), scale=10, data=base64.b64encode(arr.tobytes()).decode(),
                       home=enc(home_pts), away=enc(away_pts)), fh)

def summarize(res, names, game, imp, flags):
    rows = []
    for pid, (team, f, st) in res.items():
        nm, pos = names.get(pid, (pid, '?'))
        med = float(np.median(f)); mean = float(f.mean())
        ceil = float(np.quantile(f, CEIL_Q)); floor = float(np.quantile(f, 0.15))
        if mean < 0.75 and ceil < 3:
            continue
        r = dict(game_id=game.game_id, pid=pid, team=team, opp=game.home_team if team == game.away_team else game.away_team,
                 player=nm, pos=pos, implied=round(imp[team], 1),
                 flex_median=round(med, 2), flex_ceiling=round(ceil, 2), flex_mean=round(mean, 2), flex_floor=round(floor, 2),
                 cpt_median=round(1.5 * med, 2), cpt_ceiling=round(1.5 * ceil, 2), cpt_mean=round(1.5 * mean, 2),
                 p_20plus=round(float((f >= 20).mean()), 3), flag=flags.get(pid, ''))
        for k, v in st.items():
            r['avg_' + k] = round(float(np.mean(v)), 2)
        rows.append(r)
    return rows

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--season', type=int, default=2026)
    ap.add_argument('--games', default='')
    ap.add_argument('--sims', type=int, default=20000)
    ap.add_argument('--today', default=dt.date.today().isoformat())
    ap.add_argument('--refresh', action='store_true', help='re-download nflverse data')
    ap.add_argument('--seed', type=int, default=7)
    ap.add_argument('--asof-week', type=int, default=0, help='backtest: project week N with data before it')
    ap.add_argument('--out', default=OUT)
    ap.add_argument('--export-sims', type=int, default=16000, help='sim draws per player saved for the optimizer')
    ap.add_argument('--no-props', action='store_true', help='ignore sharp-book props (pure model)')
    a = ap.parse_args()
    rng = np.random.default_rng(a.seed)
    pbp, games, ros, inj, snaps, players = load(a.season, a.refresh)
    sel = pick_games(games, a.season, [x for x in a.games.split(',') if x], a.today)
    if a.asof_week:  # backtest: only use information available before that week
        W = a.asof_week
        pbp = pbp[(pbp.season < a.season) | (pbp.week < W)]
        snaps = snaps[snaps.week < W]; ros = ros[ros.week <= W]; inj = inj[inj.week <= W]
        sel = games[(games.season == a.season) & (games.week == W)] if not a.games else sel
    if sel.empty:
        sys.exit('no games selected')
    print('games:', sel.game_id.tolist())
    prof = team_profiles(pbp, a.season)
    # participation from snap counts (pfr id -> gsis id)
    pfr = players.dropna(subset=['pfr_id']).set_index('pfr_id').gsis_id.to_dict()
    sn = snaps[snaps.offense_snaps > 0].copy(); sn['pid'] = sn.pfr_player_id.map(pfr)
    played = {k: set(v.pid.dropna()) for k, v in sn.groupby(['game_id', 'team'])}
    rwk = ros.week.max()
    cur = ros[ros.week == rwk]
    rec_pool, rush_pool, pa, ra = eff_pools(pbp)
    cur_season = pbp[pbp.season == a.season]
    pos_map = players.set_index('gsis_id').position.to_dict()
    pa = pa.assign(pos=pa.receiver_player_id.map(pos_map)); ra = ra.assign(pos=ra.rusher_player_id.map(pos_map))
    pos_rec = {k: v.receiving_yards.fillna(0).values for k, v in pa[pa.season == a.season].groupby('pos')}
    pos_rush = {k: v.rushing_yards.fillna(0).values for k, v in ra[ra.season == a.season].groupby('pos')}
    qbp = pbp[(pbp.pass_attempt == 1) & (pbp.sack != 1)].groupby('passer_player_id').agg(a=('pass_attempt', 'size'), i=('interception', 'sum'))
    qb_int = ((qbp.i + 0.022 * 250) / (qbp.a + 250)).to_dict()
    lastinj = inj[inj.week == inj.week.max()].set_index('gsis_id')
    ovr = {}
    op = os.path.join(ROOT, 'overrides.json')
    if os.path.exists(op):
        ovr = json.load(open(op))
        if ovr.get('until') and a.today > ovr['until']:
            print('overrides.json expired', ovr['until']); ovr = {}
        else:
            print('overrides:', {k: v for k, v in ovr.items() if k != 'note'})
    quotes = [] if a.no_props else props.load_quotes(a.out)
    print(f'{len(quotes)} prop quotes loaded')
    all_rows = []; meta = []
    for _, game in sel.iterrows():
        usage, info, names, flags = {}, {}, {}, {}
        for team in (game.home_team, game.away_team):
            r = cur[(cur.team == team)]
            ok = set(r[r.status == 'ACT'].gsis_id)
            byname = {props.norm_name(n): g for n, g in zip(r.full_name, r.gsis_id)}
            o_act = {byname[props.norm_name(n)] for n in ovr.get('active', []) if props.norm_name(n) in byname}
            o_out = {byname[props.norm_name(n)] for n in ovr.get('out', []) if props.norm_name(n) in byname}
            o_qb = byname.get(props.norm_name(ovr.get('qb', {}).get(team, '')))
            ok = (ok | o_act | ({o_qb} if o_qb else set())) - o_out
            u = player_usage(pbp, a.season, team, ok | o_out, played)
            moved = redistribute(u, o_out, pos_map)
            if moved: print(team, 'workload of', [names_of(r, x) for x in moved], 'given to teammates')
            # starting QB: most dropbacks in team's most recent game among active QBs
            tp = cur_season[(cur_season.posteam == team) & (cur_season.qb_dropback == 1)]
            lastg = tp[tp.week == tp.week.max()]
            qbs = lastg.passer_player_id.value_counts()
            qbs = [q for q in qbs.index if q in ok] or [q for q in tp.passer_player_id.value_counts().index if q in ok]
            qb = qbs[0] if qbs else None
            if o_qb:
                qbs = [o_qb] + [q for q in qbs if q != o_qb]; qb = o_qb
            if qb and qb not in u:
                u[qb] = dict(tgt=0, rsh=0.08, rz=0, gl=0.1, games=0, missed_last=True)
            for q in qbs[1:]:
                u.pop(q, None)  # backups: no projection
            kp = cur_season[(cur_season.posteam == team) & cur_season.kicker_player_id.notna() & (cur_season.field_goal_attempt == 1) | ((cur_season.posteam == team) & (cur_season.extra_point_attempt == 1))]
            ks = [x for x in kp.sort_values('week').kicker_player_id.iloc[::-1] if x in ok]
            info[team] = dict(qb=qb, k=ks[0] if ks else None, pos={i: pos_map.get(i, 'WR') for i in u})
            usage[team] = u
            for pid in list(u) + ([info[team]['k']] if info[team]['k'] else []):
                row = r[r.gsis_id == pid]
                nm = row.full_name.iloc[0] if len(row) else pid
                names[pid] = (nm, pos_map.get(pid, '?'))
                fl = []
                if pid in o_act or pid == o_qb: fl.append('manual: ' + ('starting QB' if pid == o_qb else 'expected to play'))
                if pid in u and u[pid]['missed_last']: fl.append('missed last game')
                if pid in lastinj.index:
                    s = lastinj.loc[pid]; s = s.iloc[0] if isinstance(s, pd.DataFrame) else s
                    if isinstance(s.report_status, str): fl.append(f"wk{int(inj.week.max())} {s.report_status}")
                flags[pid] = '; '.join(fl)
            names[f'DST_{team}'] = (f'{team} DST', 'DST')
        res, imp, tpts = sim_game(rng, game, prof, usage, info, (rec_pool, rush_pool, pos_rec, pos_rush, qb_int), a.sims)
        model_med = {pid: float(np.median(v[1])) for pid, v in res.items()}
        notes = props.calibrate(res, names, tpts, quotes, np.random.default_rng(a.seed + 1), game.game_id) if quotes else {}
        rows = summarize(res, names, game, imp, flags)
        for r in rows:
            if r['pid'] in notes:
                r['props'] = notes[r['pid']]; r['model_median'] = round(model_med[r['pid']], 2)
        if notes:
            print(game.game_id, f'{len(notes)} players tuned to props')
            for r in rows:
                if r['pid'] in notes:
                    print(f"  {r['player']:24s} median {r['model_median']:5.1f} -> {r['flex_median']:5.1f}  ceiling -> {r['flex_ceiling']:5.1f}  {r['props']}")
        all_rows += rows
        write_sims(a.out, game.game_id, res, [r['pid'] for r in rows], a.export_sims,
                   tpts[game.home_team], tpts[game.away_team])
        meta.append(dict(game_id=game.game_id, away=game.away_team, home=game.home_team, gameday=game.gameday,
                         weekday=game.weekday, gametime=game.gametime, spread_home=float(game.spread_line),
                         total=float(game.total_line), implied_home=imp[game.home_team], implied_away=imp[game.away_team]))
    if quotes:
        print('props not used:', sorted({q['raw'] for q in quotes if q['raw'] not in props.USED}) or 'none')
    df = pd.DataFrame(all_rows).sort_values(['game_id', 'flex_median'], ascending=[True, False])
    out = a.out
    os.makedirs(out, exist_ok=True)
    df.to_csv(os.path.join(out, 'projections.csv'), index=False)
    lastwk = int(pbp[pbp.season == a.season].week.max())
    with open(os.path.join(out, 'projections.json'), 'w') as fh:
        json.dump(dict(generated=dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%d %H:%M UTC'), data_through_week=lastwk,
                       sims=a.sims, ceiling_pct=int(CEIL_Q * 100), scoring='DraftKings', games=meta,
                       players=df.replace({np.nan: None}).to_dict('records')), fh)
    print(df.groupby('game_id').size().to_string()); print('wrote', out)

if __name__ == '__main__':
    main()
