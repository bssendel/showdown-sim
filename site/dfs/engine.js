/* Two-game Classic slate engine (pure functions, no DOM). Uses OPT.condition from ../opt.js.
   Each game's simulations are filtered by that game's own picks, then the two games are paired into slate
   simulations (games are independent; players inside a game stay correlated). Candidate lineups are the best
   rosters for many small random batches of those simulated slates, so the correlations shape them; each is then
   ranked by its 90th-percentile total and N are picked under the exposure rules. */
(function (root) {
'use strict';
const CAP = 50000, DRAWS = 12000, CATCH = { WR: 1, TE: 1, RB: 1 };

function defaults() {
  return { n: 20, objective: 'sim', randomness: 0, minUnique: 2, fillAll: false, teams: {}, stacks: [], maxExpAll: 0.75, minSal: 0, maxSal: CAP,
    stack: 0, back: '', backOk: [], lean: '', leanMin: 5, noOppDst: false,
    locks: {}, excl: {}, minExp: {}, maxExp: {}, proj: {}, qbMax: {}, qbMin: {}, qbOnly: [], qbCount: 0,
    script: { games: {}, hit: [], fades: [] } };
}
function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function shuffled(n, rng) { const a = Uint32Array.from({ length: n }, (_, i) => i); for (let i = n - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t; } return a; }

// one game's sims under the user's picks for that game: { sims, share, changed }
function conditionGame(sims, script, game) {
  const own = ids => (ids || []).filter(pid => sims.row[pid] != null), pick = (script.games || {})[game.game_id] || {};
  const sc = { total: pick.total || '', side: pick.side || '', hit: own(script.hit), fades: own(script.fades) };
  const cs = root.OPT.condition(sims, sc, game);
  return cs ? { sims: cs, share: cs.share, changed: true } : { sims, share: 1, changed: false };
}
function pairGames(list, seed) {
  // list = [{sims}, {sims}]; every matching simulated game is used before any repeats
  const rng = mulberry(seed || 11), row = {}, blocks = [];
  let P = 0;
  for (const { sims } of list) {
    const idx = new Uint32Array(DRAWS);
    for (let k = 0; k < DRAWS; k += sims.n) idx.set(shuffled(sims.n, rng).subarray(0, Math.min(sims.n, DRAWS - k)), k);
    blocks.push(idx); for (const pid in sims.row) row[pid] = P++;
  }
  const a = new Int16Array(P * DRAWS);
  list.forEach(({ sims }, b) => { for (const pid in sims.row) { const o = sims.row[pid] * sims.n, t = row[pid] * DRAWS, idx = blocks[b]; for (let i = 0; i < DRAWS; i++) a[t + i] = sims.a[o + idx[i]]; } });
  return { n: DRAWS, scale: list[0].sims.scale, a, row };
}

// ---------------------------------------------------------------- lineup rules
const partners = (L, q) => L.filter(p => p !== q && p.team === q.team && CATCH[p.pos]);
function stackOk(L, q, S) {
  if (S.stack) { const m = partners(L, q); if (m.length < S.stack || !m.some(p => p.pos !== 'RB')) return false; }
  // a player the user asked for by name (S.backOk) may face the quarterback even with no bring-back
  if (S.back) { const b = L.filter(p => p.team === q.opp && CATCH[p.pos] && !(S.back === 'no' && S.backOk.includes(p.pid))).length; if (S.back === 'yes' ? !b : b) return false; }
  return !(S.noOppDst && L.some(p => p.pos === 'DST' && p.team === q.opp));
}
function valid(L, S) {
  const c = {}, g = {}; let sal = 0;
  for (const p of L) { c[p.pos] = (c[p.pos] || 0) + 1; g[p.gid] = (g[p.gid] || 0) + 1; sal += p.sal; }
  if (L.length !== 9 || new Set(L).size !== 9 || c.QB !== 1 || c.DST !== 1 || !(c.RB >= 2 && c.WR >= 3 && c.TE >= 1)) return false;
  if (sal > S.maxSal || sal < S.minSal || Object.keys(g).length < 2) return false;
  if (S.lean && (g[S.lean] || 0) < S.leanMin) return false;
  for (const t in S.teams) { const [lo, hi] = teamRange(S, t), n = L.filter(p => p.team === t).length; if (n < lo || n > hi) return false; }
  return stackOk(L, L.find(p => p.pos === 'QB'), S);
}
// S.teams = { KC: { op: 'exact' | 'min' | 'max', n } }: how many of the nine players come from a team
function teamRange(S, t) { const r = S.teams[t]; return !r ? [0, 9] : r.op === 'exact' ? [r.n, r.n] : r.op === 'min' ? [r.n, 9] : [0, r.n]; }
// can any roster with quarterback q and these locked players meet the team, stack, bring-back and lean rules? (counts only)
function feasible(q, S, locked, P) {
  const game = {}, lo = {}, hi = {}, core = [q, ...locked.filter(p => p !== q)], skill = t => core.filter(p => p.team === t && CATCH[p.pos]).length;
  for (const p of P) game[p.team] = p.gid;
  for (const t in game) { const [a, b] = teamRange(S, t); lo[t] = core.filter(p => p.team === t).length; hi[t] = b; if (t === q.team) lo[t] += Math.max(0, S.stack - skill(t));
    if (t === q.opp) { if (S.back === 'yes' && !skill(t)) lo[t]++; if (S.back === 'no') hi[t] = Math.min(b, P.filter(p => p.team === t && S.backOk.includes(p.pid)).length + (S.noOppDst ? 0 : 1)); }
    lo[t] = Math.max(lo[t], a); if (lo[t] > hi[t]) return false; }
  const sum = (o, f) => Object.keys(game).reduce((a, t) => a + (f(t) ? o[t] : 0), 0), all = () => true;
  if (sum(lo, all) > 9 || sum(hi, all) < 9) return false;
  for (const g of new Set(Object.values(game))) { const inG = t => game[t] === g; if (sum(lo, inG) > 8 || (S.lean && (g === S.lean ? sum(hi, inG) < S.leanMin : sum(lo, inG) > 9 - S.leanMin))) return false; }
  return true;
}
// why a user's own stack can't be rostered ('' when it can)
function stackError(ps, maxSal) {
  const c = k => ps.filter(p => p.pos === k).length, over = Math.max(0, c('RB') - 2) + Math.max(0, c('WR') - 3) + Math.max(0, c('TE') - 1);
  return ps.length < 2 ? 'Pick at least 2 players.' : ps.length > 7 ? 'Pick 7 players at most.' : c('QB') > 1 ? 'Only one quarterback fits in a lineup.' : c('DST') > 1 ? 'Only one defense fits in a lineup.'
    : over > 1 ? 'Too many players at one position for a DraftKings lineup.' : ps.reduce((a, p) => a + p.sal, 0) > (maxSal || CAP) - 2000 * (9 - ps.length) ? 'These players cost too much to fill the rest of the lineup.' : '';
}
// lineups for each stack: a typed number, or an even share of what is left. The last entry is lineups without a stack.
function shares(stacks, N) {
  const set = stacks.map(k => +k.n > 0 ? Math.round(+k.n) : 0), open = set.filter(n => !n).length; let left = N - set.reduce((a, b) => a + b, 0), o = open;
  const out = set.map(n => { if (n) return n; const k = Math.max(0, Math.ceil(left / o)); left -= k; o--; return k; });
  return [...out, Math.max(0, left)];
}
// settings for one stack's lineups: its players are locked, and they beat any general pick they conflict with
function forStack(S, ids, n, P) {
  const s = { ...S, n, stacks: [], locks: { ...S.locks }, maxExp: { ...S.maxExp }, excl: { ...S.excl }, backOk: [...S.backOk, ...ids], script: { ...S.script, fades: S.script.fades.filter(x => !ids.includes(x)) } };
  for (const pid of ids) { s.locks[pid] = true; delete s.maxExp[pid]; delete s.excl[pid]; }
  const ps = P.filter(p => ids.includes(p.pid)), q = ps.find(p => p.pos === 'QB');
  if (q) { s.stack = 0; s.qbOnly = []; s.qbMin = {}; s.qbMax = {}; s.qbCount = 0; for (const p of P) if (p.pos === 'QB' && p !== q) delete s.locks[p.pid]; if (ps.some(p => p.pos === 'DST' && p.team === q.opp)) s.noOppDst = false; }
  // general answers give way, in this order, only when the stack can't be built with them
  const ok = () => { const l = P.filter(p => s.locks[p.pid] && !s.excl[p.pid]); return P.some(k => k.pos === 'QB' && !s.excl[k.pid] && (q ? k === q : !s.qbOnly.length || s.qbOnly.includes(k.pid)) && feasible(k, s, l, P)); };
  for (const f of [() => { s.lean = ''; }, () => { s.back = ''; }, () => { s.stack = 0; }]) { if (ok()) break; f(); }
  return s;
}
// '' when the rules can work together, otherwise what to change
function check(P, S) {
  P = P.filter(p => p.sal); const teams = [...new Set(P.map(p => p.team))], lo = teams.map(t => teamRange(S, t)[0]), hi = teams.map(t => teamRange(S, t)[1]), add = a => a.reduce((x, y) => x + y, 0);
  if (add(lo) > 9) return `Your team rules ask for ${add(lo)} players, but a lineup has 9.`;
  if (add(hi) < 9) return `Your team rules only leave room for ${add(hi)} of the 9 players.`;
  const given = add(S.stacks.map(k => +k.n > 0 ? +k.n : 0)), blank = S.stacks.filter(k => !(+k.n > 0)).length;
  if (S.stacks.length && S.n && given + blank > S.n) return `Your stacks need ${given + blank} lineups, but you asked for ${S.n}.`;
  const any = s => { const l = P.filter(p => s.locks[p.pid] && !s.excl[p.pid]), lq = l.filter(p => p.pos === 'QB'); return P.some(q => q.pos === 'QB' && !s.excl[q.pid] && (lq.length ? lq.length === 1 && lq[0] === q : !s.qbOnly.length || s.qbOnly.includes(q.pid)) && feasible(q, s, l, P)); };
  for (let i = 0; i < S.stacks.length; i++) {
    const ids = S.stacks[i].ids, e = stackError(P.filter(p => ids.includes(p.pid)), S.maxSal); if (e) return `Stack ${i + 1}: ${e}`;
    if (!any(forStack(S, ids, 1, P))) return `Stack ${i + 1} doesn't fit your team rules or your quarterbacks.`;
  }
  const rest = !S.stacks.length || (S.n && shares(S.stacks, S.n).pop() > 0);
  return rest && !any(S) ? "No quarterback fits these rules together. Check the team rules against your quarterbacks, stack, bring-back and the game you lean on." : '';
}

// all k-subsets of arr that contain every forced player of that position
function sets(arr, k, force, q, S) {
  const must = arr.filter(p => force.has(p.pid)), rest = arr.filter(p => !force.has(p.pid)), out = [];
  if (must.length > k) return out;
  // each set also carries its counts from the lean game, the quarterback's team and his opponent, for quick rule checks
  const mk = ps => { let w = 0, s = 0, v = 0, g = 0, m = 0, b = 0, c = 0; for (const p of ps) { c += p.tc; w += p.w; s += p.sal; v += p.v; if (p.gid === S.lean) g++; if (CATCH[p.pos]) { if (p.team === q.team) m++; else if (p.team === q.opp && !(S.back === 'no' && S.backOk.includes(p.pid))) b++; } } out.push({ ps, w, s, v, g, m, b, c }); };
  const cur = must.slice();
  (function rec(i) { if (cur.length === k) return mk(cur.slice()); for (let j = i; j <= rest.length - (k - cur.length); j++) { cur.push(rest[j]); rec(j + 1); cur.pop(); } })(0);
  return out.sort((a, b) => b.w - a.w);
}
// best K rosters around quarterback q for player values v (branch and bound on salary-adjusted value)
function solve(pool, q, S, force, K) {
  const by = { RB: [], WR: [], TE: [], DST: [] };
  for (const p of pool) if (by[p.pos]) by[p.pos].push(p);
  const need = [['RB', 2], ['WR', 3], ['TE', 1], ['DST', 1]];
  if (need.some(([k, n]) => by[k].length < n)) return [];
  // price of a salary dollar: the level at which the best unconstrained roster just fits the cap
  let lo = 0, hi = 0.01;
  for (let it = 0; it < 14; it++) {
    const l = (lo + hi) / 2, w = p => p.v - l * p.sal; let s = q.sal; const left = [];
    for (const [k, n] of need) { const a = by[k].slice().sort((x, y) => w(y) - w(x)); for (let i = 0; i < n; i++) s += a[i].sal; if (k !== 'DST' && a[n]) left.push(a[n]); }
    left.sort((x, y) => w(y) - w(x)); if (left[0]) s += left[0].sal;
    if (s > S.maxSal) lo = l; else hi = l;
  }
  // team rules: p.tc packs one 4-bit counter per team, so a sum of them counts a whole group at once
  const shift = {}; let ns = 0; for (const p of pool) { if (shift[p.team] == null) shift[p.team] = 4 * ns++; p.tc = 1 << shift[p.team]; }
  const rules = Object.keys(S.teams).map(t => [shift[t], ...teamRange(S, t)]).filter(x => x[0] != null);
  const roomFor = (c, more) => { for (const [sh, a, b] of rules) { const n = c >> sh & 15; if (n > b || n + more < a) return false; } return true; };
  const lam = hi; for (const p of pool) p.w = p.v - lam * p.sal;
  const trim = (k, n) => {
    const a = by[k].sort((x, y) => y.w - x.w), keep = new Set(a.slice(0, n));
    for (const p of a) if (force.has(p.pid)) keep.add(p);
    if (S.stack) a.filter(p => p.team === q.team).slice(0, k === 'WR' ? 3 : 1).forEach(p => keep.add(p));
    if (S.back === 'yes') a.filter(p => p.team === q.opp).slice(0, k === 'WR' ? 2 : 1).forEach(p => keep.add(p));
    if (S.lean) a.filter(p => p.gid === S.lean).slice(0, k === 'WR' ? 4 : 2).forEach(p => keep.add(p));
    if (rules.length) for (const t in shift) a.filter(p => p.team === t).slice(0, teamRange(S, t)[0] > 3 ? 4 : k === 'WR' ? 3 : k === 'RB' ? 2 : 1).forEach(p => keep.add(p));
    return [...keep];
  };
  const RB = trim('RB', 8), WR = trim('WR', 10), TE = trim('TE', 5), D = sets(by.DST, 1, force, q, S), base = q.v - lam * q.sal + lam * S.maxSal;
  const top = []; let min = -Infinity;
  for (const [nr, nw, nt] of [[3, 3, 1], [2, 4, 1], [2, 3, 2]]) {
    const R = sets(RB, nr, force, q, S), W = sets(WR, nw, force, q, S), T = sets(TE, nt, force, q, S);
    if (!R.length || !W.length) continue;
    const A = []; for (const t of T) for (const d of D) A.push({ w: t.w + d.w, s: t.s + d.s, v: t.v + d.v, g: t.g + d.g, m: t.m, b: t.b, c: t.c + d.c, ps: [...t.ps, ...d.ps] });
    A.sort((a, b) => b.w - a.w);
    for (const a of A) {
      if (base + a.w + R[0].w + W[0].w <= min) break;
      for (const r of R) {
        if (base + a.w + r.w + W[0].w <= min) break;
        const c0 = q.tc + a.c + r.c; if (rules.length && !roomFor(c0, nw)) continue;
        const s0 = q.sal + a.s + r.s, v0 = q.v + a.v + r.v;
        const g0 = S.lean ? S.leanMin - a.g - r.g - (q.gid === S.lean ? 1 : 0) : 0, m0 = S.stack - a.m - r.m, b0 = a.b + r.b;
        for (const x of W) {
          if (base + a.w + r.w + x.w <= min) break;
          const v = v0 + x.v; if (s0 + x.s > S.maxSal || v <= min || x.g < g0 || x.m < m0 || (S.back && (b0 + x.b > 0) !== (S.back === 'yes')) || (rules.length && !roomFor(c0 + x.c, 0))) continue;
          const L = [q, ...r.ps, ...x.ps, ...a.ps]; if (!valid(L, S)) continue;
          top.push({ L, v }); top.sort((m, n) => n.v - m.v); if (top.length > K) top.pop(); if (top.length === K) min = top[K - 1].v;
        }
      }
    }
  }
  return top.map(t => t.L);
}

// ---------------------------------------------------------------- scoring
const HI = 6000, hist = new Int32Array(HI);
function simScore(L, joint, proj) {
  const n = joint.n, tot = new Int32Array(n);
  for (const p of L) {
    const o = joint.row[p.pid] * n, a = joint.a;
    // a user's own projection shifts that player's draws so his median lands on it
    const sh = proj && proj[p.pid] != null && proj[p.pid] !== '' ? Math.round((proj[p.pid] - p.med) * joint.scale) : 0;
    for (let i = 0; i < n; i++) tot[i] += a[o + i] + sh;
  }
  hist.fill(0); let sum = 0;
  for (let i = 0; i < n; i++) { const t = tot[i]; sum += t; hist[t < 0 ? 0 : t >= HI ? HI - 1 : t]++; }
  const at = f => { let c = 0; const k = f * n; for (let i = 0; i < HI; i++) { c += hist[i]; if (c > k) return i / joint.scale; } return HI / joint.scale; };
  return { p90: at(0.9), med: at(0.5), mean: sum / n / joint.scale };
}
const gauss = rng => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());

// games: [{game, sims}, {game, sims}]; tick(share) is awaited now and then so a page can repaint
async function optimize(P, S, games, seed, tick) {
  const bad = check(P, S); if (bad) return { lineups: [], msg: bad };
  if (!S.stacks.length) return buildSet(P, S, games, seed, tick, []);
  // one set of lineups per stack, then any lineups left over without one
  const t0 = Date.now(), ns = shares(S.stacks, S.n), todo = ns.map((n, i) => [n, i]).filter(x => x[0] > 0), lineups = [], count = {}, notes = []; let cands = 0, last = null;
  for (let k = 0; k < todo.length; k++) {
    const [n, i] = todo[k], own = i < S.stacks.length, s = own ? forStack(S, S.stacks[i].ids, n, P) : { ...S, n, stacks: [] };
    const r = last = await buildSet(P, s, games, (seed || 1) + 7 * i, tick && (f => tick((k + f) / todo.length)), lineups);
    for (const L of r.lineups) lineups.push({ ...L, set: own ? i + 1 : 0 });
    for (const pid in r.count) count[pid] = (count[pid] || 0) + r.count[pid];
    cands += r.cands || 0; const nm = own ? `Stack ${i + 1}` : 'Without a stack';
    if (r.lineups.length < n) notes.push(`${nm}: ${r.lineups.length} of ${n}, ${r.lineups.length ? 'the other rules ran out of room' : r.msg.replace(/\.$/, '')}`);
    if (r.soft) notes.push(`${nm}: ${r.soft}`);
  }
  return { lineups, count, cands, msg: `Built ${lineups.length} of ${S.n} lineups around ${S.stacks.length} stack${S.stacks.length > 1 ? 's' : ''} in ${((Date.now() - t0) / 1000).toFixed(1)}s.${notes.length ? ' ' + notes.join('. ') + '.' : ''}${last && last.match || ''}` };
}
async function buildSet(P, S, games, seed, tick, prior) {
  const t0 = Date.now(), rng = mulberry(seed || 1), N = S.n;
  const cg = games.map(g => conditionGame(g.sims, S.script, g.game));
  const thin = cg.findIndex(c => c.sims.n < 100);
  if (thin >= 0) return { lineups: [], msg: `Only ${cg[thin].sims.n} of the simulated ${games[thin].game.away} @ ${games[thin].game.home} games match those picks, too few to build from. Change one and build again.` };
  const stats = Object.assign({}, ...cg.map(c => c.changed ? root.OPT.playerStats(c.sims) : {}));
  P = P.filter(p => p.sal && !S.excl[p.pid] && p.pos !== 'K').map(p => ({ ...p, ...(stats[p.pid] || {}) }));
  const joint = pairGames(cg, seed);
  P = P.filter(p => joint.row[p.pid] != null);
  P.forEach((p, i) => { p.i = i; const o = S.proj[p.pid]; p.dv = o != null && o !== '' ? o - p.med : 0; });
  const id = new Map(P.map(p => [p.pid, p]));
  const locked = Object.keys(S.locks).filter(pid => S.locks[pid] && id.has(pid));
  const lockQ = locked.map(pid => id.get(pid)).filter(p => p.pos === 'QB');
  let qbs = P.filter(p => p.pos === 'QB' && (!S.qbOnly.length || S.qbOnly.includes(p.pid)));
  if (lockQ.length) qbs = lockQ.length === 1 ? lockQ : [];
  const lockP = locked.map(pid => id.get(pid)), asked = qbs; qbs = qbs.filter(q => feasible(q, S, lockP, P));
  // quarterbacks the rules leave out pass their lineups to the others
  if (qbs.length < asked.length) { const k = new Set(qbs.map(q => q.pid)); S = { ...S, qbMin: Object.fromEntries(Object.entries(S.qbMin).filter(x => k.has(x[0]))), qbMax: qbs.every(q => S.qbMax[q.pid] != null) ? {} : S.qbMax }; }
  const gone = asked.filter(q => !qbs.includes(q) && (S.qbOnly.includes(q.pid)));
  if (!qbs.length) return { lineups: [], msg: 'No quarterback fits these rules. Check the quarterback locks and exclusions.' };
  const capOf = pid => { const p = id.get(pid), m = S.maxExp[pid] != null ? S.maxExp[pid] : S.locks[pid] ? 1 : p.pos === 'QB' ? (qbs.length <= 1 ? 1 : S.qbMax[pid] != null ? S.qbMax[pid] : gone.length ? 1 : S.maxExpAll) : S.maxExpAll; return Math.max(0, qbCap(pid) ? Math.ceil(m * N - 1e-9) : Math.floor(m * N + 1e-9)); };
  const qbCap = pid => S.maxExp[pid] == null && S.qbMax[pid] != null && !S.locks[pid];
  const needOf = pid => Math.min(capOf(pid), Math.max(Math.ceil((S.minExp[pid] || 0) * N - 1e-9), Math.floor((S.qbMin[pid] || 0) * N + 1e-9)));
  const ruled = lockP.length > 0 || Object.keys(S.teams).length > 0; let relax = false;
  const wants = P.filter(p => p.pos !== 'QB' && S.minExp[p.pid] > 0), few = P.filter(p => S.maxExp[p.pid] != null && S.maxExp[p.pid] < 0.3);

  const cands = [], seen = new Set();
  const add = Ls => { let k = 0; for (const L of Ls) { const key = L.map(p => p.i).sort((a, b) => a - b).join(); if (seen.has(key)) continue; seen.add(key); const r = simScore(L, joint, S.proj);
    cands.push({ L, r, q: L[0], ids: new Set(L.map(p => p.pid)), sal: L.reduce((a, p) => a + p.sal, 0), base: S.objective === 'median' ? r.med : r.p90 }); k++; } return k; };
  // one search: values are a player's average over a few random simulated slates, blended with his usual outlook
  const search = (q, force, ban, share) => {
    const m = 6 + Math.floor(rng() * 10), pick = Array.from({ length: m }, () => Math.floor(rng() * joint.n));
    const up = S.objective === 'median' ? 0 : 0.5, pool = [];
    for (const p of P) {
      if ((p.pos === 'QB' && p !== q) || (!force.has(p.pid) && (ban.has(p.pid) || (p !== q && rng() < share)))) continue;
      let s = 0; const o = joint.row[p.pid] * joint.n; for (const i of pick) s += joint.a[o + i];
      p.v = 0.5 * s / m / joint.scale + 0.5 * (p.med + up * (p.ceil - p.med)) + p.dv;
      pool.push(p);
    }
    return add(solve(pool, q, S, force, 6));
  };
  const rounds = Math.max(500, Math.min(1100, 400 + 5 * N));
  for (let i = 0; i < rounds; i++) {
    const force = new Set(locked);
    const q = qbs[i % qbs.length], tn = {}; for (const p of [q, ...lockP.filter(p => p !== q)]) tn[p.team] = (tn[p.team] || 0) + 1;
    wants.forEach(p => { if (rng() < 0.65 && !force.has(p.pid) && (tn[p.team] || 0) < teamRange(S, p.team)[1]) { force.add(p.pid); tn[p.team] = (tn[p.team] || 0) + 1; } });
    const ban = new Set(few.filter(p => !force.has(p.pid) && rng() < 0.85).map(p => p.pid));
    if (!search(q, force, ban, 0.15) && force.size === locked.length) search(q, force, new Set(), 0);
    if (tick && i % 12 === 0) await tick(i / rounds);
  }

  const out = [], cnt = {}, used = new Set(), qset = new Set();
  const noiseSd = S.randomness / 100, tooClose = c => prior.some(o => overlapL(o, c) > 9 - uniq);
  let refills = 0, uniq = S.minUnique;
  if (prior.length) for (const c of cands) if (tooClose(c)) c.dead = true;
  while (out.length < N) {
    const left = N - out.length;
    const owe = Object.fromEntries(P.map(p => [p.pid, needOf(p.pid) - (cnt[p.pid] || 0)]).filter(x => x[1] > 0));
    // quotas start to bind a little before the last possible lineup, so they do not all collide at the end
    const must = relax ? [] : Object.keys(owe).filter(pid => id.get(pid).pos !== 'QB' && owe[pid] >= 0.88 * left);
    // quarterbacks owed lineups, and new ones still wanted: once they fill the remaining spots, only they qualify
    const owedQ = Object.keys(owe).filter(pid => id.get(pid).pos === 'QB'), fresh = Math.min(S.qbCount || 0, qbs.length, N) - qset.size;
    const extra = Math.max(0, fresh - owedQ.filter(pid => !qset.has(pid)).length), qTight = owedQ.reduce((a, pid) => a + owe[pid], 0) + extra >= 0.88 * left;
    const qOk = pid => !qTight || owedQ.includes(pid) || (extra > 0 && !qset.has(pid));
    const noise = {}; if (noiseSd) for (const p of P) noise[p.pid] = gauss(rng) * noiseSd * p.med;
    let best = null, bs = -Infinity;
    for (const c of cands) {
      if (c.dead) continue;
      let sc = c.base; if (noiseSd) for (const pid of c.ids) sc += noise[pid];
      // under team rules or a locked stack, liked players share few spots: spread them out instead of saving them for last
      if (ruled) for (const p of wants) if (owe[p.pid] > 0 && c.ids.has(p.pid)) sc += 10 * owe[p.pid] / left;
      if (sc <= bs) continue;
      if (!qOk(c.q.pid)) continue;
      if (must.some(pid => !c.ids.has(pid))) continue;
      let ok = true; for (const pid of c.ids) if ((cnt[pid] || 0) + 1 > capOf(pid)) { ok = false; break; }
      if (ok) { best = c; bs = sc; }
    }
    if (!best) {
      // ran out of room: search again without the players at their limit and with the ones still owed. Leaving out a
      // growing random share of everyone else is what turns up lineups that differ enough from those already picked.
      if (refills++ >= (ruled ? 10 : 30)) {
        // Quick build promises a lineup count: as a last step let two lineups differ by a single player
        if (S.fillAll && uniq > 1) { uniq = 1; refills = ruled ? 5 : 15; for (const c of cands) c.dead = out.includes(c) || out.some(o => overlap(o, c) > 8) || tooClose(c); continue; }
        // under team rules or a locked stack, first lift the general exposure cap, then the liked players' minimum
        if (S.fillAll && ruled && S.maxExpAll < 1) { S = { ...S, maxExpAll: 1 }; refills = 0; continue; }
        if (S.fillAll && ruled && !relax) { relax = true; refills = 0; continue; }
        break;
      }
      const full = new Set(P.filter(p => (cnt[p.pid] || 0) + 1 > capOf(p.pid)).map(p => p.pid)), force = new Set([...locked, ...must]);
      const qs = qbs.filter(q => !full.has(q.pid) && qOk(q.pid));
      if (!qs.length || [...force].some(pid => full.has(pid))) break;
      for (let i = 0; i < 24; i++) search(qs[i % qs.length], force, full, 0.1 + 0.02 * refills * (i % 3) / 2);
      for (const c of cands) if (!c.dead && (out.some(o => overlap(o, c) > 9 - uniq) || tooClose(c))) c.dead = true;
      if (tick) await tick(1);
      continue;
    }
    best.dead = true; out.push(best); qset.add(best.q.pid);
    for (const pid of best.ids) cnt[pid] = (cnt[pid] || 0) + 1;
    for (const c of cands) if (!c.dead && overlap(best, c) > 9 - uniq) c.dead = true;
  }
  const lineups = out.map(c => ({ slots: slots(c.L), q: c.q, sal: c.sal, sim: c.r, med: c.L.reduce((a, p) => a + p.med, 0), ceil: c.L.reduce((a, p) => a + p.ceil, 0),
    stack: partners(c.L, c.q).length, back: c.L.filter(p => p.team === c.q.opp && CATCH[p.pos]).length, split: games.map(g => c.L.filter(p => p.gid === g.game.game_id).length) }));
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  let msg = !cands.length ? 'No valid lineup fits these rules. Loosen the locks, salary or stacking choices.'
    : out.length < N ? `Built ${out.length} of ${N} lineups; the exposure, uniqueness or lock rules ran out of room.` : `Built ${out.length} lineups from ${cands.length.toLocaleString()} candidates in ${secs}s.`;
  const low = ruled && out.length ? wants.filter(p => (cnt[p.pid] || 0) < needOf(p.pid)).map(p => `${p.name} is in ${Math.round(100 * (cnt[p.pid] || 0) / out.length)}%, under your target, to fit your other rules`) : [];
  if (gone.length) low.push(`no lineups with ${gone.map(q => q.name).join(' or ')}, who can't fit your other rules`);
  const soft = low.join('; '); if (soft) msg += ` Note: ${soft}.`;
  let match = '';
  if (out.length && cg.some(c => c.changed)) match = ` Built from the simulated games that match your picks (${games.map((g, i) => `${g.game.away} @ ${g.game.home}: ${Math.round(cg[i].share * 100)}%`).join(', ')}); medians and ceilings shown are for those games.`;
  return { lineups, count: cnt, msg: msg + match, match, soft, cands: cands.length };
}
function overlapL(o, c) { let k = 0; for (const [, p] of o.slots) if (c.ids.has(p.pid)) k++; return k; }
function overlap(a, b) { let k = 0; for (const x of a.ids) if (b.ids.has(x)) k++; return k; }

// DraftKings order QB RB RB WR WR WR TE FLEX DST; the FLEX is the latest-starting extra player, which keeps swaps open
function slots(L) {
  const of = k => L.filter(p => p.pos === k).sort((a, b) => b.sal - a.sal), r = of('RB'), w = of('WR'), t = of('TE');
  const x = r.length > 2 ? r : w.length > 3 ? w : t;
  const flex = x.slice().sort((a, b) => (b.start > a.start ? 1 : b.start < a.start ? -1 : a.sal - b.sal))[0];
  x.splice(x.indexOf(flex), 1);
  return [['QB', of('QB')[0]], ...r.map(p => ['RB', p]), ...w.map(p => ['WR', p]), ...t.map(p => ['TE', p]), ['FLEX', flex], ['DST', of('DST')[0]]];
}
root.SLATE = { defaults, optimize, check, shares, stackError, conditionGame, pairGames, simScore, solve, valid, slots, CAP };
})(typeof window !== 'undefined' ? window : globalThis);
