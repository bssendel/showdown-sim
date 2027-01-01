// Checks the two-game slate engine on real build output: node tests/slate_engine.test.js [seed]
// Needs site/projections.json, site/sims and site/dfs/slates.json from a build with DraftKings salaries.
const fs = require('fs'), path = require('path'), assert = require('assert');
const site = path.join(__dirname, '..', 'site');
require(path.join(site, 'opt.js')); require(path.join(site, 'dfs', 'engine.js'));
const D = JSON.parse(fs.readFileSync(path.join(site, 'projections.json')));
const slate = JSON.parse(fs.readFileSync(path.join(site, 'dfs', 'slates.json'))).find(s => s.players.length && s.games.every(g => g.projected));
if (!slate) { console.log('no slate with salaries, nothing to test'); process.exit(0); }
const norm = s => String(s).toLowerCase().replace(/[^a-z]/g, '').replace(/(jr|sr|ii|iii|iv)$/, '');
const dec = s => { const b = Buffer.from(s, 'base64'); return new Int16Array(new Uint8Array(b).buffer); };
const games = slate.games.map(x => { const j = JSON.parse(fs.readFileSync(path.join(site, 'sims', x.game_id + '.json')));
  return { game: D.games.find(g => g.game_id === x.game_id), sims: { n: j.n, scale: j.scale, a: dec(j.data), home: dec(j.home), away: dec(j.away), row: Object.fromEntries(j.pids.map((p, i) => [p, i])) } }; });
const sal = Object.fromEntries(slate.players.map(p => [(p.pos === 'DST' ? 'dst' : norm(p.name)) + p.team, p]));
const P = D.players.filter(p => games.some(g => g.game.game_id === p.game_id) && p.pos !== 'K').map(p => { const e = sal[(p.pos === 'DST' ? 'dst' : norm(p.player)) + p.team] || {};
  return { pid: p.pid, name: p.player, pos: p.pos, team: p.team, opp: p.opp, gid: p.game_id, med: p.flex_median, ceil: p.flex_ceiling, sal: e.salary, status: e.status, start: p.game_id }; }).filter(p => p.sal && !/^(O|OUT|IR|D)$/.test(p.status))
  .filter((p, i, a) => p.pos !== 'QB' || !a.some(q => q.pos === 'QB' && q.team === p.team && q.med > p.med)); // starters only
const [A, B] = games.map(g => g.game), nm = pid => P.find(p => p.pid === pid).name;
const qb = P.filter(p => p.pos === 'QB'), sk = P.filter(p => /RB|WR|TE/.test(p.pos)).sort((a, b) => b.med - a.med);
const seed = +process.argv[2] || 3;
const run = async (label, over, check) => {
  const S = Object.assign(SLATE.defaults(), { randomness: 10 }, over), t = Date.now(), r = await SLATE.optimize(P, S, games, seed);
  const L = r.lineups, c = pid => (r.count[pid] || 0) / L.length;
  console.log(`${label}: ${L.length}/${S.n} in ${Date.now() - t}ms, ${r.cands} candidates; p90 ${(L.reduce((a, l) => a + l.sim.p90, 0) / L.length).toFixed(1)}; salary ${Math.round(L.reduce((a, l) => a + l.sal, 0) / L.length)}; players ${Object.keys(r.count).length}; QBs ${qb.map(q => q.name.split(' ').pop() + ' ' + Math.round(100 * c(q.pid)) + '%').join(' ')}`);
  assert.equal(L.length, S.n, r.msg);
  const keys = L.map(l => l.slots.map(s => s[1].pid));
  L.forEach((l, i) => { assert(SLATE.valid(l.slots.map(s => s[1]), S)); assert.equal(l.slots.map(s => s[0]).join(), 'QB,RB,RB,WR,WR,WR,TE,FLEX,DST'); assert(/RB|WR|TE/.test(l.slots[7][1].pos));
    for (let j = 0; j < i; j++) assert(keys[i].filter(x => keys[j].includes(x)).length <= (S.fillAll ? 8 : 9 - S.minUnique)); });
  for (const p of P) if (p.pos !== 'QB') assert(c(p.pid) <= (S.maxExp[p.pid] ?? S.maxExpAll) + 1e-9, 'max ' + p.name);
  for (const pid in S.minExp) assert(c(pid) >= S.minExp[pid] - 1e-9, `min ${nm(pid)} ${c(pid)}`);
  for (const pid in S.qbMin) assert(r.count[pid] >= Math.floor(S.qbMin[pid] * S.n + 1e-9)); for (const pid in S.qbMax) assert((r.count[pid] || 0) <= Math.ceil(S.qbMax[pid] * S.n - 1e-9));
  if (check) check(r, L);
};
(async () => {
  await run('baseline', { n: 20 });
  // the user's quarterback is in one game, most players wanted from the other: both must hold
  for (const g of [A, B]) { const q = qb.find(p => p.gid !== g.game_id);
    await run(`QB ${q.name}, lean ${g.away}@${g.home}`, { n: 20, qbOnly: [q.pid], stack: 2, back: 'yes', lean: g.game_id }, (r, L) => L.forEach(l => { assert.equal(l.q.pid, q.pid); assert(l.split[g === A ? 0 : 1] >= 5); assert(l.stack >= 2 && l.back >= 1); })); }
  await run('no bring-back, lean own game', { n: 20, qbOnly: [qb[0].pid], stack: 1, back: 'no', lean: qb[0].gid }, (r, L) => L.forEach(l => assert.equal(l.back, 0)));
  // full Quick build at the largest size, three liked players and two fades
  const like = [sk[2], sk[5], sk[8]], fade = sk.slice(0, 2), three = qb.slice(0, 3);
  await run('150 with everything', { n: 150, stack: 1, back: 'yes', lean: A.game_id, qbOnly: three.map(q => q.pid),
    qbMin: Object.fromEntries(three.map(q => [q.pid, 0.25])), qbMax: Object.fromEntries(three.map(q => [q.pid, 0.4])),
    minExp: Object.fromEntries(like.map(p => [p.pid, 0.5])), maxExp: { ...Object.fromEntries(like.map(p => [p.pid, 0.9])), ...Object.fromEntries(fade.map(p => [p.pid, 0.15])) },
    script: { games: { [A.game_id]: { total: 'over', side: A.away }, [B.game_id]: { total: 'under', side: B.home } }, hit: like.map(p => p.pid), fades: fade.map(p => p.pid) } });
  // conflicting picks still give the full count: no bring-back, but the user likes a player on the quarterback's opponent
  const opp = sk.find(p => p.team === qb[0].opp);
  for (const n of [5, 7, 50]) await run(`no bring-back but likes ${opp.name}, ${n}`, { n, fillAll: true, qbOnly: [qb[0].pid], back: 'no', backOk: [opp.pid], minExp: { [opp.pid]: 0.6 }, maxExp: { [opp.pid]: 0.9 } },
    (r, L) => L.forEach(l => assert(l.slots.every(([, p]) => p.team !== l.q.opp || p.pos === 'DST' || p.pid === opp.pid))));
  // quarterback shares have to round to small lineup counts
  for (const n of [5, 7, 20]) await run(`three quarterbacks lead a wider pool, ${n}`, { n, fillAll: true, qbCount: 4,
    qbMin: Object.fromEntries(three.map(q => [q.pid, 0.7 / 3])), qbMax: Object.fromEntries(three.map(q => [q.pid, 0.4])) });
  // players per team: exactly, at least, at most; 0 drops a team
  const on = (l, t) => l.slots.filter(([, p]) => p.team === t).length, [q0] = qb, T = q0.team, O = q0.opp, X = sk.find(p => p.gid !== q0.gid).team;
  for (const [teams, label] of [[{ [T]: { op: 'exact', n: 4 } }, 'exactly 4'], [{ [T]: { op: 'min', n: 5 }, [O]: { op: 'max', n: 1 } }, 'at least 5, at most 1'], [{ [T]: { op: 'exact', n: 3 }, [O]: { op: 'exact', n: 2 }, [X]: { op: 'exact', n: 2 } }, '3-2-2-2'], [{ [X]: { op: 'exact', n: 0 } }, 'none']])
    for (const n of [20, 150]) await run(`team rule ${label}, ${n}`, { n, fillAll: true, teams }, (r, L) => L.forEach(l => { for (const t in teams) { const k = on(l, t), { op, n: m } = teams[t]; assert(op === 'exact' ? k === m : op === 'min' ? k >= m : k <= m, `${t} ${k}`); } }));
  // the user's own stacks: every lineup in a set holds all of its pieces, sets add up, no lineup repeats
  const mates = sk.filter(p => p.team === T).slice(0, 2), back = sk.find(p => p.team === O), other = qb.find(p => p.gid !== q0.gid), om = sk.find(p => p.team === other.team);
  const stacks = [{ ids: [q0, ...mates, back].map(p => p.pid), n: 12 }, { ids: [other, om].map(p => p.pid), n: '' }];
  const inSet = (r, L) => { for (const l of L) if (l.set) for (const pid of stacks[l.set - 1].ids) assert(l.slots.some(([, p]) => p.pid === pid)); };
  const S2 = Object.assign(SLATE.defaults(), { n: 30, randomness: 10, fillAll: true, stacks, back: 'no', excl: { [back.pid]: true }, maxExp: { [back.pid]: 0.1 }, qbOnly: [other.pid] }), r2 = await SLATE.optimize(P, S2, games, seed);
  assert.equal(r2.lineups.length, 30, r2.msg); assert.equal(r2.lineups.filter(l => l.set === 1).length, 12); inSet(r2, r2.lineups);
  assert.equal(new Set(r2.lineups.map(l => l.slots.map(x => x[1].pid).sort().join())).size, 30); console.log(r2.msg);
  const r3 = await SLATE.optimize(P, { ...S2, n: 40, stacks: [{ ids: stacks[0].ids, n: 10 }] }, games, seed); assert.equal(r3.lineups.filter(l => !l.set).length, 30, r3.msg);
  assert.deepEqual(SLATE.shares([{ n: '' }, { n: 10 }, { n: '' }], 25), [8, 10, 7, 0]);
  // rules that cannot work together say so instead of building
  for (const o of [{ teams: { [T]: { op: 'min', n: 6 }, [X]: { op: 'min', n: 5 } } }, { teams: { [T]: { op: 'max', n: 3 } }, stacks: [stacks[0], { ids: [...stacks[0].ids.slice(0, 3), sk.filter(p => p.team === T)[2].pid], n: '' }] }, { stacks: [{ ids: [q0.pid], n: '' }] }, { n: 5, stacks: [{ ids: stacks[0].ids, n: 9 }] }]) {
    const b = SLATE.check(P, Object.assign(SLATE.defaults(), o)); assert(b, JSON.stringify(o)); console.log('refused:', b); }
  // conditioning one game leaves the other untouched, and pairing keeps each player's distribution
  const sc = { games: { [A.game_id]: { total: 'over' } } }, ca = SLATE.conditionGame(games[0].sims, sc, A), cb = SLATE.conditionGame(games[1].sims, sc, B);
  assert(ca.changed && !cb.changed && cb.share === 1);
  const st = OPT.playerStats(ca.sims), js = OPT.playerStats(SLATE.pairGames([ca, cb], 5));
  for (const pid in st) assert(Math.abs(st[pid].med - js[pid].med) < 1 && Math.abs(st[pid].ceil - js[pid].ceil) < 1.2, pid);
  console.log('all checks passed');
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
