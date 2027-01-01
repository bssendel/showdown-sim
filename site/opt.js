/* Showdown lineup optimizer: engine (pure functions) + prompt parser + two UIs.
   Engine: enumerate valid 1 CPT + 5 FLEX lineups with branch-and-bound on a linear proxy,
   keep the best K, score them by the chosen objective (median, ceiling, blend or simulated
   90th-percentile lineup score from correlated game sims), then pick N lineups greedily with
   randomness, exposure limits and uniqueness. */
(function (root) {
'use strict';
const CAP = 50000, KMAX = 5000;

function defaults() {
  return { n: 20, objective: 'sim', blend: 0.5, randomness: 0, minUnique: 1, maxExpAll: 1, minSal: 0, maxSal: CAP,
    maxPerTeam: 5, cptPos: { QB: true, RB: true, WR: true, TE: true, K: true, DST: true },
    qbStack: false, noOppDst: false, locks: {}, excl: {}, minExp: {}, maxExp: {}, proj: {}, groups: [],
    cptOnly: [], cptMax: {}, script: { total: '', side: '', flow: '', hit: '', fades: [] } };
}

// value a player contributes in a slot under the objective's linear proxy
function base(p, S) {
  const o = S.proj[p.pid];
  if (o != null && o !== '') return +o;
  if (S.objective === 'median') return p.med;
  if (S.objective === 'ceiling') return p.ceil;
  if (S.objective === 'blend') return p.med + (p.ceil - p.med) * S.blend;
  if (S.objective === 'simmed') return p.med;
  return p.med + (p.ceil - p.med) * 0.6;
}

function lineupOk(c, F, S, teams) {
  const all = [c, ...F];
  const sal = c.cpt + F.reduce((a, p) => a + p.flex, 0);
  if (sal < S.minSal || sal > S.maxSal) return false;
  const tc = {}; for (const p of all) tc[p.team] = (tc[p.team] || 0) + 1;
  if (Object.keys(tc).length < 2) return false;
  for (const t in tc) if (tc[t] > S.maxPerTeam) return false;
  for (const pid in S.locks) if (S.locks[pid] === 'any' && !all.some(p => p.pid === pid)) return false;
  if (S.qbStack && c.pos === 'QB' && !F.some(p => p.team === c.team && /WR|TE|RB/.test(p.pos))) return false;
  // stacking rule 4: a pass-catcher captain has at most 1 fellow WR/TE teammate in the flex
  if (S.stackRules && /^(WR|TE)$/.test(c.pos) && F.filter(p => p.team === c.team && /^(WR|TE)$/.test(p.pos)).length > 1) return false;
  // grind rule: a kicker or defense, or else one running back from each team
  if (S.grindRule && !all.some(p => p.pos === 'K' || p.pos === 'DST')) {
    const rbTeams = new Set(all.filter(p => p.pos === 'RB').map(p => p.team));
    if (rbTeams.size < 2) return false;
  }
  // flex team (Quick build): most of the flex from that team; with a captain from the other team, a 2-4 (or 1-5)
  if (S.flexTeam && F.filter(p => p.team === S.flexTeam).length < (c.team === S.flexTeam ? 3 : 4)) return false;
  if (S.noOppDst && c.pos !== 'DST' && F.some(p => p.pos === 'DST' && p.team !== c.team)) return false;
  for (const g of S.groups) {
    const n = all.filter(p => groupHas(g, p)).length;
    if (g.min != null && n < g.min) return false;
    if (g.max != null && n > g.max) return false;
  }
  return true;
}
function groupHas(g, p) {
  return (g.pids && g.pids.includes(p.pid)) || (g.team && p.team === g.team && (!g.pos || g.pos.includes(p.pos))) ||
    (!g.team && !g.pids && g.pos && g.pos.includes(p.pos));
}

function enumerate(P, S, kk) {
  const K = kk || KMAX;
  const pool = P.filter(p => p.flex && !S.excl[p.pid]).map(p => ({ ...p, v: base(p, S) }));
  pool.sort((a, b) => b.v - a.v);
  const cptLock = pool.find(p => S.locks[p.pid] === 'cpt');
  const flexLock = pool.filter(p => S.locks[p.pid] === 'flex');
  const only = S.cptOnly && S.cptOnly.length ? S.cptOnly : null;
  const cpts = cptLock ? [cptLock] : pool.filter(p => S.cptPos[p.pos] && p.cpt && !flexLock.includes(p) && (!only || only.includes(p.pid)));
  const heap = []; let min = -Infinity;
  const push = item => {
    if (heap.length < K) { heap.push(item); if (heap.length === K) { heap.sort((a, b) => a.s - b.s); min = heap[0].s; } return; }
    if (item.s <= min) return;
    // replace min, keep sorted by binary insertion (K is small enough)
    heap.shift(); let lo = 0, hi = heap.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (heap[m].s < item.s) lo = m + 1; else hi = m; }
    heap.splice(lo, 0, item); min = heap[0].s;
  };
  for (const c of cpts) {
    const rest = pool.filter(p => p !== c && !flexLock.includes(p));
    const fixed = flexLock.filter(p => p !== c);
    if (fixed.length > 5) continue;
    const need = 5 - fixed.length;
    const s0 = c.v * 1.5 + fixed.reduce((a, p) => a + p.v, 0);
    const sal0 = c.cpt + fixed.reduce((a, p) => a + p.flex, 0);
    if (sal0 > S.maxSal) continue;
    const vals = rest.map(p => p.v), pre = [0]; for (const v of vals) pre.push(pre[pre.length - 1] + v);
    const cheapest = rest.map(p => p.flex).sort((a, b) => a - b);
    const minCost = k => cheapest.slice(0, k).reduce((a, b) => a + b, 0);
    const mc = []; for (let k = 0; k <= need; k++) mc.push(minCost(k));
    const chosen = [];
    (function dfs(i, s, sal) {
      const left = need - chosen.length;
      if (left === 0) {
        const F = fixed.concat(chosen);
        if ((heap.length < K || s > min) && lineupOk(c, F, S)) push({ c, F, s });
        return;
      }
      for (let j = i; j <= rest.length - left; j++) {
        const ub = s + pre[j + left] - pre[j];
        if (heap.length >= K && ub <= min) return; // sorted desc: later j only worse
        const p = rest[j];
        if (sal + p.flex + mc[left - 1] > S.maxSal) continue;
        chosen.push(p); dfs(j + 1, s + p.v, sal + p.flex); chosen.pop();
      }
    })(0, s0, sal0);
  }
  return heap;
}

// the single player from the other team in a 5-1 lineup (null if the lineup is not a 5-1)
function runBack(L) {
  const all = [L.c, ...L.F], t = {}; for (const p of all) (t[p.team] = t[p.team] || []).push(p);
  const g = Object.values(t).find(a => a.length === 1); return Object.values(t).length === 2 && g ? g[0] : null;
}
function simScores(L, sims, lim) {
  // 90th percentile and mean of lineup total across correlated sims (first lim draws when screening)
  const n = Math.min(sims.n, lim || sims.n), N0 = sims.n, tot = new Float32Array(n);
  const add = (p, m) => { const r = sims.row[p.pid]; if (r == null) return false; const o = r * N0; for (let i = 0; i < n; i++) tot[i] += sims.a[o + i] * m; return true; };
  let ok = add(L.c, 1.5 / sims.scale); for (const p of L.F) ok = add(p, 1 / sims.scale) && ok;
  if (!ok) return null;
  let mean = 0; for (let i = 0; i < n; i++) mean += tot[i]; mean /= n;
  const s = tot.sort();
  return { p90: s[Math.floor(0.9 * n)], mean, med: s[Math.floor(0.5 * n)] };
}

function gauss(rng) { let u = 0, v = 0; while (!u) u = rng(); v = rng(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

function scoreAll(cands, S, sims) {
  for (const L of cands) {
    L.sal = L.c.cpt + L.F.reduce((a, p) => a + p.flex, 0);
    L.med = 1.5 * L.c.med + L.F.reduce((a, p) => a + p.med, 0);
    L.ceil = 1.5 * L.c.ceil + L.F.reduce((a, p) => a + p.ceil, 0);
    if ((S.objective === 'sim' || S.objective === 'simmed') && sims) { const r = simScores(L, sims, 1000); L.score = r ? (S.objective === 'simmed' ? r.med : r.p90) : L.s; }
    else L.score = L.s;
  }
  return cands;
}

// Keep only the simulated games that match the user's game-script picks.
// script.total: 'over'|'under' vs the Vegas total; script.side: team abbr that covers the spread.
function condition(sims, script, game) {
  const fades = (script && script.fades || []).filter(pid => sims && sims.row[pid] != null);
  if (!sims || !sims.home || !script || (!script.total && !script.side && !script.flow && !(script.hit && script.hit.length) && !fades.length)) return null;
  const keep = [];
  const med = pid => { const o = sims.row[pid] * sims.n, v = Array.from(sims.a.subarray(o, o + sims.n)).sort((x, y) => x - y); return [o, v[Math.floor(sims.n / 2)]]; };
  const qr = script.flow === 'shootout' ? (script.qbs || []).filter(pid => sims.row[pid] != null).map(med) : [];
  // fades: the user's bust calls = games where each faded player finishes below his own median
  const fr = fades.map(pid => { const o = sims.row[pid] * sims.n, v = Array.from(sims.a.subarray(o, o + sims.n)).sort((x, y) => x - y); return [o, v[Math.floor(sims.n / 2)]]; });
  // hit: the players the user likes have a good game together = their combined score is at or
  // above the median of that combined score (one player: at or above his own median)
  const hits = [].concat(script.hit || []).filter(pid => sims.row[pid] != null).map(pid => sims.row[pid] * sims.n);
  let hsum = null, hmed = 0;
  if (hits.length) {
    hsum = new Int32Array(sims.n); for (const o of hits) for (let i = 0; i < sims.n; i++) hsum[i] += sims.a[o + i];
    hmed = Array.from(hsum).sort((x, y) => x - y)[Math.floor(sims.n / 2)];
  }
  for (let i = 0; i < sims.n; i++) {
    const h = sims.home[i], a = sims.away[i], tot = h + a, mar = h - a; // home margin
    if (script.total === 'over' && !(tot > game.total)) continue;
    if (script.total === 'under' && !(tot < game.total)) continue;
    if (script.side === game.home && !(mar > game.spread_home)) continue;
    if (script.side === game.away && !(mar < game.spread_home)) continue;
    // shootout: the game goes over and both quarterbacks reach their median (passing-led scoring)
    if (script.flow === 'shootout' && (!(tot > game.total) || qr.some(([o, m]) => !(sims.a[o + i] >= m)))) continue;
    // grind: points are scarce, the game stays under and neither offense runs past its number
    if (script.flow === 'grind' && !(tot < game.total && h <= game.implied_home + 3 && a <= game.implied_away + 3)) continue;
    if (hsum && !(hsum[i] >= hmed)) continue;
    if (fr.some(([o, m]) => !(sims.a[o + i] < m))) continue;
    keep.push(i);
  }
  const P = sims.a.length / sims.n, a = new Int16Array(P * keep.length);
  for (let r = 0; r < P; r++) for (let j = 0; j < keep.length; j++) a[r * keep.length + j] = sims.a[r * sims.n + keep[j]];
  let hs = 0, as = 0; for (const i of keep) { hs += sims.home[i]; as += sims.away[i]; }
  return { n: keep.length, scale: sims.scale, a, row: sims.row, share: keep.length / sims.n,
    homeAvg: keep.length ? hs / keep.length : 0, awayAvg: keep.length ? as / keep.length : 0 };
}
// per-player median and 90th percentile inside a (conditioned) sim set
function playerStats(sims) {
  const out = {};
  for (const pid in sims.row) {
    const o = sims.row[pid] * sims.n, v = new Float32Array(sims.n);
    for (let i = 0; i < sims.n; i++) v[i] = sims.a[o + i] / sims.scale;
    v.sort(); out[pid] = { med: v[Math.floor(sims.n * 0.5)], ceil: v[Math.floor(sims.n * 0.9)] };
  }
  return out;
}

function optimize(P, S, sims, seed, game) {
  const t0 = Date.now();
  let scriptNote = '';
  const cs = condition(sims, S.script, game);
  if (cs) {
    if (cs.n < 100) return { lineups: [], msg: `Only ${cs.n} of the simulated games match all of those picks, too few to build from. Those picks mostly contradict each other (for example Under with Shootout); change one and build again.` };
    const st = playerStats(cs);
    P = P.map(p => st[p.pid] ? { ...p, med: st[p.pid].med, ceil: st[p.pid].ceil } : p);
    sims = cs; scriptNote = ` Built from the ${Math.round(cs.share * 100)}% of simulated games that match your picks; medians and ceilings shown are for those games.`;
  }
  let cands = scoreAll(enumerate(P, S), S, sims), total = cands.length, refills = 0;
  const kd = P.filter(q => (q.pos === 'K' || q.pos === 'DST') && q.flex && !S.excl[q.pid] && !S.locks[q.pid]);
  const kdEx = Object.fromEntries(kd.map(q => [q.pid, true]));
  if (S.kdst === 'no') { const m0 = scoreAll(enumerate(P, { ...S, excl: { ...S.excl, ...kdEx } }), S, sims); cands = cands.concat(m0); total += m0.length; }
  if (S.kdst === 'yes') {
    // make sure lineups with one and with two kickers/defenses are in the pool
    const sets = kd.map(q => [q]); for (let a = 0; a < kd.length; a++) for (let b = a + 1; b < kd.length; b++) sets.push([kd[a], kd[b]]);
    for (const sd of sets) {
      const locks = { ...S.locks }; for (const q of sd) locks[q.pid] = 'flex';
      const m = scoreAll(enumerate(P, { ...S, locks }, 400), S, sims); cands = cands.concat(m); total += m.length;
    }
  }
  if (S.cptPool) {
    // a wider captain pool needs candidates for every possible captain, not just the top few
    const seen = new Set(cands.map(L => L.c.pid));
    for (const c of P) if (S.cptPos[c.pos] && c.cpt && !S.excl[c.pid] && (!S.cptOnly || !S.cptOnly.length || S.cptOnly.includes(c.pid))) {
      const more = scoreAll(enumerate(P, { ...S, cptOnly: [c.pid] }, seen.has(c.pid) ? 150 : 300), S, sims);
      cands = cands.concat(more); total += more.length;
      // stacking rule 2 wants a pass-catcher captain's QB in the flex: make sure those builds are in the pool too
      const qb = S.stackRules && /^(WR|TE)$/.test(c.pos) && P.find(q => q.team === c.team && q.pos === 'QB' && q.flex && !S.excl[q.pid]);
      const seeds = [];
      if (qb && !S.locks[qb.pid]) seeds.push([qb]);
      // rule 1 wants a QB captain with 2+ of his pass catchers: seed pairs of his top four
      if (S.stackRules && c.pos === 'QB') {
        const pc = P.filter(q => q.team === c.team && /^(WR|TE|RB)$/.test(q.pos) && q.flex && !S.excl[q.pid] && !S.locks[q.pid]).sort((a, b) => b.med - a.med).slice(0, 4);
        for (let a = 0; a < pc.length; a++) for (let b = a + 1; b < pc.length; b++) seeds.push([pc[a], pc[b]]);
      }
      // kickers and defenses wanted: seed this captain with each K/DST in the flex
      if (S.kdst === 'yes') for (const q of kd) if (q.pid !== c.pid) seeds.push([q]);
      if (S.kdst === 'yes' && qb && !S.locks[qb.pid]) for (const q of kd) if (q.pid !== c.pid) seeds.push([qb, q]);
      if (S.kdst === 'yes' && S.cptFav && S.cptFav[c.pid] != null)  // the user's captains also get two-K/DST builds
        for (let a = 0; a < kd.length; a++) for (let b = a + 1; b < kd.length; b++) if (kd[a].pid !== c.pid && kd[b].pid !== c.pid) seeds.push([kd[a], kd[b]]);
      // mostly offensive players: this captain's best all-offense builds
      if (S.kdst === 'no') {
        let m0 = scoreAll(enumerate(P, { ...S, cptOnly: [c.pid], excl: { ...S.excl, ...kdEx } }, 300), S, sims);
        if (qb && !S.locks[qb.pid]) m0 = m0.concat(scoreAll(enumerate(P, { ...S, cptOnly: [c.pid], excl: { ...S.excl, ...kdEx }, locks: { ...S.locks, [qb.pid]: 'flex' } }, 150), S, sims));
        cands = cands.concat(m0); total += m0.length;
      }
      for (const sd of seeds) {
        const locks = { ...S.locks }; for (const q of sd) locks[q.pid] = 'flex';
        const m2 = scoreAll(enumerate(P, { ...S, cptOnly: [c.pid], locks }, S.cptFav && S.cptFav[c.pid] != null ? 400 : 120), S, sims);
        cands = cands.concat(m2); total += m2.length;
      }
    }
  }
  if (!cands.length) return { lineups: [], msg: 'No valid lineup fits these rules. Loosen locks, salary or stacking rules.' };
  const rng = mulberry(seed || 1), out = [], cnt = {}, N = S.n;
  // stacking rules 1-3 are shares of a lineup type: [type, satisfies, minimum share]
  const RULES = [
    // rule 1; a QB captain against the user's flex team only has room for QB + 1 (2-4), so there it asks for 1
    [L => L.c.pos === 'QB', L => L.F.filter(p => p.team === L.c.team && /^(WR|TE|RB)$/.test(p.pos)).length >= (S.flexTeam && L.c.team !== S.flexTeam ? 1 : 2), 0.8],
    [L => /^(WR|TE)$/.test(L.c.pos), L => L.F.some(p => p.team === L.c.team && p.pos === 'QB'), 0.8],
    [L => S.kdst !== 'no' && L.c.pos === 'RB' && L.F.filter(p => p.team === L.c.team).length === 4, L => L.F.some(p => p.team === L.c.team && p.pos === 'DST'), 0.5],
    // 5-1 lineups (either team stacked): the lone "run back" is a QB in at most 20%, a WR/TE in more than 50%
    [L => !!runBack(L), L => runBack(L).pos !== 'QB', 0.8],
    [L => !!runBack(L), L => /^(WR|TE)$/.test(runBack(L).pos), 0.51],
  ];
  // Quick build "kickers and defenses" answer: shares of all lineups (apply with or without stacking rules)
  const nKD = L => [L.c, ...L.F].filter(p => p.pos === 'K' || p.pos === 'DST').length;
  if (S.kdst === 'yes') RULES.push([() => true, L => nKD(L) >= 1, 0.75, 1], [() => true, L => nKD(L) >= 2, S.script && S.script.total === 'under' ? 0.35 : 0.25, 1]);
  if (S.kdst === 'no') RULES.push([() => true, L => nKD(L) === 0, 0.8, 1]);
  const rt = RULES.map(() => ({ tot: 0, miss: 0 }));
  const cset = new Set();
  const ruleOk = L => RULES.every(([is, sat, sh, always], k) => (!S.stackRules && !always) || !is(L) || sat(L) || rt[k].miss + 1 <= (1 - sh) * (rt[k].tot + 1) + 1e-9);
  const cpc = {}, capC = pid => S.cptMax && S.cptMax[pid] != null ? Math.ceil(S.cptMax[pid] * N - 1e-9) : Infinity;
  const cap = pid => Math.floor(((S.maxExp[pid] != null ? S.maxExp[pid] : S.maxExpAll)) * N + 1e-9);
  const ids = L => [L.c.pid, ...L.F.map(p => p.pid)];
  for (let i = 0; i < N; i++) {
    const noise = {};
    if (S.randomness > 0) for (const p of P) noise[p.pid] = gauss(rng) * S.randomness / 100;
    const must = Object.keys(S.minExp).filter(pid => Math.ceil(S.minExp[pid] * N) - (cnt[pid] || 0) >= N - i);
    // captain pool: how many different captains, and the user's favourite captains' minimum share
    const left = N - i, pool = S.cptPool, favs = S.cptFav || {};
    const needNew = pool ? Math.max(0, Math.min(pool.min, N) - cset.size) : 0;
    const favLeft = Object.keys(favs).filter(pid => Math.ceil(favs[pid] * N) > (cpc[pid] || 0));
    const favNeed = favLeft.reduce((a, pid) => a + Math.ceil(favs[pid] * N) - (cpc[pid] || 0), 0);
    let best = null, bs = -Infinity;
    for (const L of cands) {
      const id = ids(L);
      if (id.some(pid => (cnt[pid] || 0) + 1 > cap(pid))) continue;
      if ((cpc[L.c.pid] || 0) + 1 > capC(L.c.pid)) continue;
      if (pool && !cset.has(L.c.pid) && cset.size + 1 + (favs[L.c.pid] != null ? 0 : Object.keys(favs).filter(f => !cset.has(f)).length) > pool.max) continue;
      if (favNeed >= left && !favLeft.includes(L.c.pid)) continue;
      else if (needNew + favNeed >= left && cset.has(L.c.pid) && !favLeft.includes(L.c.pid)) continue;
      if (must.some(pid => !id.includes(pid))) continue;
      if (!ruleOk(L)) continue;
      if (out.some(M => { const mi = ids(M); const shared = id.filter(x => mi.includes(x)).length; return 6 - shared + (shared === 6 && M.c.pid !== L.c.pid ? 1 : 0) < S.minUnique; })) continue;
      let sc = L.score;
      if (S.randomness > 0) sc += 1.5 * L.c.v * noise[L.c.pid] + L.F.reduce((a, p) => a + p.v * noise[p.pid], 0);
      if (sc > bs) { bs = sc; best = L; }
    }
    if (!best && refills < 6) {
      // pool exhausted by exposure caps: re-enumerate without capped players
      refills++; i--;
      const S2 = { ...S, excl: { ...S.excl } };
      for (const pid in cnt) if (cnt[pid] + 1 > cap(pid)) S2.excl[pid] = true;
      if (S.cptOnly && S.cptOnly.length) S2.cptOnly = S.cptOnly.filter(pid => (cpc[pid] || 0) + 1 <= capC(pid));
      if (S2.cptOnly && !S2.cptOnly.length && S.cptOnly.length) break;
      let more = scoreAll(enumerate(P, S2), S, sims);
      // the user's captains still short of their share get their own fresh candidates (with their QB, when rule 2 wants it)
      for (const pid of favLeft) {
        if (S2.excl[pid]) continue;
        const c = P.find(q => q.pid === pid), qb = S.stackRules && c && /^(WR|TE)$/.test(c.pos) && P.find(q => q.team === c.team && q.pos === 'QB' && q.flex && !S2.excl[q.pid]);
        more = more.concat(scoreAll(enumerate(P, { ...S2, cptOnly: [pid] }, 300), S, sims));
        if (S.kdst === 'no') more = more.concat(scoreAll(enumerate(P, { ...S2, cptOnly: [pid], excl: { ...S2.excl, ...kdEx } }, 300), S, sims));
        if (S.kdst === 'yes') for (const q of kd) if (!S2.excl[q.pid] && q.pid !== pid) {
          more = more.concat(scoreAll(enumerate(P, { ...S2, cptOnly: [pid], locks: { ...S.locks, [q.pid]: 'flex' } }, 120), S, sims));
          if (qb && !S.locks[qb.pid]) more = more.concat(scoreAll(enumerate(P, { ...S2, cptOnly: [pid], locks: { ...S.locks, [q.pid]: 'flex', [qb.pid]: 'flex' } }, 120), S, sims));
        }
        if (S.kdst === 'no' && qb && !S.locks[qb.pid]) more = more.concat(scoreAll(enumerate(P, { ...S2, cptOnly: [pid], excl: { ...S2.excl, ...kdEx }, locks: { ...S.locks, [qb.pid]: 'flex' } }, 200), S, sims));
        if (qb && !S.locks[qb.pid]) more = more.concat(scoreAll(enumerate(P, { ...S2, cptOnly: [pid], locks: { ...S.locks, [qb.pid]: 'flex' } }, 200), S, sims));
      }
      total += more.length;
      if (!more.length) break;
      cands = cands.concat(more); continue;
    }
    if (!best) break;
    RULES.forEach(([is, sat, , always], k) => { if ((S.stackRules || always) && is(best)) { rt[k].tot++; if (!sat(best)) rt[k].miss++; } });
    cset.add(best.c.pid);
    out.push(best); for (const pid of ids(best)) cnt[pid] = (cnt[pid] || 0) + 1; cpc[best.c.pid] = (cpc[best.c.pid] || 0) + 1;
  }
  for (const L of out) if (!L.sim && sims) L.sim = simScores(L, sims);
  const msg = out.length < N ? `Built ${out.length} of ${N} lineups; the exposure, uniqueness or lock rules ran out of room.` : `Built ${out.length} lineups from ${total.toLocaleString()} candidates in ${((Date.now() - t0) / 1000).toFixed(1)}s.`;
  return { lineups: out, count: cnt, msg: msg + scriptNote, P };
}

// ---------------------------------------------------------------- plain-English prompt parser
const NICK = { ARI: 'cardinals arizona', ATL: 'falcons atlanta', BAL: 'ravens baltimore', BUF: 'bills buffalo', CAR: 'panthers carolina', CHI: 'bears chicago',
  CIN: 'bengals cincinnati', CLE: 'browns cleveland', DAL: 'cowboys dallas', DEN: 'broncos denver', DET: 'lions detroit', GB: 'packers green bay',
  HOU: 'texans houston', IND: 'colts indianapolis', JAX: 'jaguars jags jacksonville', KC: 'chiefs kansas city', LA: 'rams', LAC: 'chargers bolts',
  LV: 'raiders las vegas', MIA: 'dolphins miami', MIN: 'vikings minnesota', NE: 'patriots pats new england', NO: 'saints new orleans', NYG: 'giants',
  NYJ: 'jets', PHI: 'eagles philadelphia philly', PIT: 'steelers pittsburgh', SEA: 'seahawks seattle', SF: '49ers niners san francisco', TB: 'buccaneers bucs tampa',
  TEN: 'titans tennessee', WAS: 'commanders washington' };
const POSW = [['QB', /\b(qbs?|quarterbacks?)\b/], ['RB', /\b(rbs?|running ?backs?|backs)\b/], ['WR', /\b(wrs?|receivers?|wide ?outs?)\b/],
  ['TE', /\b(tes?|tight ?ends?)\b/], ['K', /\b(ks?|kickers?)\b/], ['DST', /\b(dsts?|defen[cs]es?|d\/st)\b/]];

function findPlayers(t, P) {
  const hits = [];
  for (const p of P) {
    const full = p.name.toLowerCase().replace(/\b(jr|sr|ii|iii|iv)\.?$/, '').trim();
    const last = full.split(' ').slice(-1)[0];
    const uniqueLast = P.filter(q => q.name.toLowerCase().includes(last)).length === 1;
    if (p.pos === 'DST') continue;
    if (t.includes(full) || (uniqueLast && last.length > 2 && new RegExp('\\b' + last.replace(/[^a-z]/g, '.') + '\\b').test(t))) hits.push(p);
  }
  return hits;
}
function findTeams(t, teams) { return teams.filter(T => new RegExp('\\b(' + T.toLowerCase() + '|' + NICK[T].split(' ').join('|') + ')\\b').test(t)); }
function findPos(t) { return POSW.filter(([, r]) => r.test(t)).map(([p]) => p); }

function parsePrompt(text, P, teams) {
  const S = defaults(), said = [], miss = [];
  const parts = text.toLowerCase().replace(/[’']/g, "'").split(/[.;\n]+|,(?![^(]*\))|\band\b(?=\s+(?:no|lock|fade|stack|captain|max|at|use|leave|give|make|build|include|exclude))/).map(s => s.trim()).filter(Boolean);
  const name = p => p.name;
  for (const t of parts) {
    let hit = false;
    const pl = findPlayers(t, P), tm = findTeams(t, teams), ps = findPos(t);
    let m;
    if ((m = t.match(/(\d+)\s*(?:lineups?|lu'?s|entries|teams)/)) || (m = t.match(/(?:give|make|build|need|want)\s+(?:me\s+)?(\d+)/))) { S.n = Math.min(150, +m[1]); said.push(`${S.n} lineups`); hit = true; }
    if (/\b(cash|safe|floor|50\/50|double.?up|h2h|head.?to.?head)\b/.test(t)) { S.objective = 'median'; said.push('Cash style: maximize median'); hit = true; }
    if (/\b(gpp|tournament|upside|ceiling|boom|milly|million|big field|large field)\b/.test(t)) { S.objective = 'sim'; said.push('Tournament style: maximize simulated 90th-percentile score'); hit = true; }
    if (/\b(contrarian|unique|different|diverse|variety|mix (it )?up)\b/.test(t)) { S.randomness = 15; S.minUnique = 2; S.maxExpAll = Math.min(S.maxExpAll, 0.6); said.push('More variety: 15% randomness, 2+ players different, 60% max exposure'); hit = true; }
    if (/(all|max|full|every).{0,12}salary|spend (it )?all/.test(t)) { S.minSal = 49500; said.push('Use at least $49,500'); hit = true; }
    if (/(leave|save|under).{0,12}salary/.test(t)) { S.maxSal = 48500; said.push('Leave salary: spend at most $48,500'); hit = true; }
    if (/pair|stack.{0,10}(qb|quarterback)|(qb|quarterback).{0,20}(with|and) (a |his )?(receiver|pass.?catcher|wr|te)/.test(t)) { S.qbStack = true; said.push('Captain QB must have one of his own pass catchers'); hit = true; }
    const pct = (m = t.match(/(\d+)\s*%/)) ? +m[1] / 100 : null;
    const neg = /\b(no|not|exclude|fade|avoid|without|drop|remove|skip|don't|dont|never)\b/.test(t);
    const isCpt = /\b(captain|cpt|capt)\b/.test(t);
    if (pct != null && pl.length && /(max|at most|no more|cap|limit|under|up to)/.test(t)) { pl.forEach(p => S.maxExp[p.pid] = pct); said.push(`${pl.map(name).join(', ')} in at most ${pct * 100}% of lineups`); hit = true; }
    else if (pct != null && pl.length && /(at least|min|minimum|in)/.test(t)) { pl.forEach(p => S.minExp[p.pid] = pct); said.push(`${pl.map(name).join(', ')} in at least ${pct * 100}% of lineups`); hit = true; }
    else if (pct != null && /(max|at most|exposure|no more|cap)/.test(t) && !pl.length) { S.maxExpAll = pct; said.push(`No player in more than ${pct * 100}% of lineups`); hit = true; }
    else if (neg && isCpt && ps.length && !pl.length) { ps.forEach(p => S.cptPos[p] = false); said.push(`No ${ps.join('/')} at captain`); hit = true; }
    else if (isCpt && !neg && ps.length && !pl.length && /\b(only|must|always)\b|^(?:captain|cpt)\s+(?:a\s+)?(?:qb|rb|wr|te)/.test(t)) { for (const k in S.cptPos) S.cptPos[k] = ps.includes(k); said.push(`Captain must be ${ps.join(' or ')}`); hit = true; }
    else if (neg && pl.length) { pl.forEach(p => S.excl[p.pid] = true); said.push(`Exclude ${pl.map(name).join(', ')}`); hit = true; }
    else if (neg && tm.length && /\b(dst|defen[cs]e)\b/.test(t)) { P.filter(p => p.pos === 'DST' && tm.includes(p.team)).forEach(p => S.excl[p.pid] = true); said.push(`Exclude ${tm.join(', ')} DST`); hit = true; }
    else if (neg && ps.length) { P.filter(p => ps.includes(p.pos)).forEach(p => S.excl[p.pid] = true); said.push(`Exclude all ${ps.join('/')}`); hit = true; }
    else if (isCpt && pl.length === 1) { S.locks[pl[0].pid] = 'cpt'; said.push(`${pl[0].name} at captain in every lineup`); hit = true; }
    else if (pl.length && /\b(lock|include|must|play|use|want|need|with|start|every)\b/.test(t)) { pl.forEach(p => S.locks[p.pid] = 'any'); said.push(`Lock ${pl.map(name).join(', ')} in every lineup`); hit = true; }
    else if (tm.length === 1 && (m = t.match(/(onslaught|heavy|stack|overload|(\d)\s*(?:or more\s*)?(?:from|of|players)|(\d)\+)/))) {
      const k = /onslaught|overload/.test(t) ? 5 : m[2] ? +m[2] : m[3] ? +m[3] : 4;
      S.groups.push({ team: tm[0], min: k, label: `${k}+ ${tm[0]}` }); said.push(`At least ${k} players from ${tm[0]}`); hit = true;
    }
    if (!hit) miss.push(t);
  }
  return { S, said, miss };
}

root.OPT = { defaults, optimize, parsePrompt, enumerate, condition, playerStats, CAP };
})(typeof window !== 'undefined' ? window : globalThis);
