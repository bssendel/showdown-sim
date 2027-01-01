/* Two-game slate page: projections, Quick build (guided questions) and Optimizer. Uses SLATE (engine.js) and OPT (../opt.js). */
{
const $ = s => document.getElementById(s), ROOT = window.DATA_ROOT || '../';
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f1 = v => v == null || isNaN(v) ? '' : Number(v).toFixed(1), money = v => '$' + Number(v).toLocaleString();
const norm = s => String(s).toLowerCase().replace(/[^a-z]/g, '').replace(/(jr|sr|ii|iii|iv)$/, '');
const store = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (_) { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} } };
const OUTS = /^(O|OUT|IR|D|DOUBTFUL)$/i, SKILL = /^(RB|WR|TE)$/;
const tag = g => `${g.away} @ ${g.home}`;
const clock = t => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'} ET`; };
let D = null, SL = [], sl = null, G = [], P = [], SIM = {}, S = null, Q = null, sortKey = 'med', asc = false;

// ---------------------------------------------------------------- slate data
const complete = () => G.length === 2, priced = () => P.some(p => p.sal);
const playable = p => p.sal && !OUTS.test(p.status || '');
function load() {
  G = sl.games.map(g => D.games.find(x => x.game_id === g.game_id)).filter(Boolean);
  const sal = {}; for (const p of sl.players) sal[(p.pos === 'DST' ? 'dst' : norm(p.name)) + p.team] = p;
  P = D.players.filter(p => p.pos !== 'K' && G.some(g => g.game_id === p.game_id)).map(p => {
    const e = sal[(p.pos === 'DST' ? 'dst' : norm(p.player)) + p.team] || {}, g = G.find(x => x.game_id === p.game_id);
    return { pid: p.pid, name: p.player, pos: p.pos, team: p.team, opp: p.opp, gid: p.game_id, start: g.gameday + g.gametime, med: p.flex_median, ceil: p.flex_ceiling,
      mean: p.flex_mean, p20: p.p_20plus, sal: e.salary || null, status: e.status && e.status !== 'None' ? e.status : '', id: e.id, flexId: e.flex_id || e.id };
  });
  P = P.filter((p, i) => p.pos !== 'QB' || !P.some(q => q.pos === 'QB' && q.team === p.team && q.med > p.med)); // starting quarterbacks only
}
async function loadSims(gid) {
  if (!SIM[gid]) SIM[gid] = fetch(`${ROOT}sims/${gid}.json`).then(r => { if (!r.ok) throw Error('Could not load the simulations. Reload the page and try again.'); return r.json(); }).then(j => {
    const dec = s => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return new Int16Array(u.buffer); };
    return SIM[gid].v = { n: j.n, scale: j.scale, a: dec(j.data), home: dec(j.home), away: dec(j.away), row: Object.fromEntries(j.pids.map((p, i) => [p, i])) };
  }).catch(e => { delete SIM[gid]; throw e; });
  return SIM[gid];
}

// ---------------------------------------------------------------- header + projections table
function head() {
  $('slates').innerHTML = SL.map(s => `<a href="#${esc(s.id)}" aria-current="${s === sl}">${s.games.map(g => esc(tag(g))).join(' + ')}<small>${esc([...new Set(s.games.map(g => g.weekday))].join(' and '))}</small></a>`).join('');
  $('match').innerHTML = sl.games.map(x => {
    const g = G.find(y => y.game_id === x.game_id), top = `<div class="t"><span>${esc(tag(x))}</span><span>${esc(x.weekday)} ${esc(clock(x.gametime))}</span></div>`;
    if (!g) return `<div class="gm">${top}<p class="off">Waiting for a point spread and total. Projections appear once the line is out.</p></div>`;
    const mx = Math.max(g.implied_home, g.implied_away), side = (t, v, o) => `<div class="tm${v > o ? ' fav' : ''}"><span>${esc(t)}</span><div class="bar"><i style="width:${v / mx * 100}%"></i></div><b>${f1(v)}</b></div>`;
    const fav = g.spread_home > 0 ? `${g.home} −${g.spread_home}` : g.spread_home < 0 ? `${g.away} −${-g.spread_home}` : 'Pick';
    return `<div class="gm">${top}${side(g.away, g.implied_away, g.implied_home)}${side(g.home, g.implied_home, g.implied_away)}<p class="off">Implied points · Total ${f1(g.total)} · ${esc(fav)}</p></div>`;
  }).join('');
  const why = !complete() ? 'The builder opens once both games have a point spread and total.' : !priced() ? 'The builder opens as soon as DraftKings posts Classic salaries for this slate. Projections are ready now.' : '';
  $('salbar').hidden = !why; $('sb-t').textContent = !complete() ? 'Waiting on a betting line' : 'No salaries yet for this slate'; $('sb-s').textContent = why;
  for (const n of document.querySelectorAll('.none')) { n.hidden = !why; n.textContent = why; }
  for (const id of ['q-body', 'a-body']) $(id).hidden = !!why;
  return !why;
}
const COLS = [['name', 'Player', r => esc(r.name)], ['pos', 'Pos', r => `<span class="pos">${esc(r.pos)}</span>`], ['team', 'Team', r => esc(r.team)],
  ['med', 'Median', r => f1(r.med), 'n'], ['ceil', 'Ceiling', r => f1(r.ceil), 'ceil'], ['mean', 'Mean', r => f1(r.mean)], ['p20', 'Hit 20+', r => Math.round(r.p20 * 100) + '%'],
  ['sal', 'Salary', r => r.sal ? money(r.sal) : ''], ['vmed', 'Med / $1K', r => f1(r.vmed)], ['vceil', 'Ceil / $1K', r => f1(r.vceil)]];
function rows() {
  const q = $('f-q').value.trim().toLowerCase(), pos = $('f-pos').value, g = $('f-game').value;
  return P.filter(p => !OUTS.test(p.status) && (!g || p.gid === g) && (!pos || p.pos === pos) && (!q || (p.name + ' ' + p.team).toLowerCase().includes(q)))
    .map(p => ({ ...p, vmed: p.sal ? p.med / p.sal * 1000 : null, vceil: p.sal ? p.ceil / p.sal * 1000 : null }));
}
function table() {
  const cols = priced() ? COLS : COLS.slice(0, 7);
  $('hd').innerHTML = cols.map(c => `<th tabindex="0" data-k="${c[0]}"${c[0] === sortKey ? ` aria-sort="${asc ? 'ascending' : 'descending'}"` : ''}>${c[1]}</th>`).join('');
  const R = rows().sort((a, b) => { const x = a[sortKey], y = b[sortKey]; return x == null ? 1 : y == null ? -1 : (typeof x === 'string' ? x.localeCompare(y) : x - y) * (asc ? 1 : -1); });
  $('bd').innerHTML = R.map(r => '<tr>' + cols.map(c => `<td class="${c[3] || ''}">${c[2](r)}${c[0] === 'name' && r.status ? ` <span class="st">${esc(r.status)}</span>` : ''}</td>`).join('') + '</tr>').join('');
}
const sortBy = k => { if (k === sortKey) asc = !asc; else { sortKey = k; asc = ['name', 'pos', 'team'].includes(k); } table(); };
async function copy(btn, txt) {
  const t = btn.dataset.t || (btn.dataset.t = btn.textContent);
  try { await navigator.clipboard.writeText(txt); btn.textContent = 'Copied'; } catch (_) { btn.textContent = 'Copy blocked'; }
  setTimeout(() => btn.textContent = t, 1500);
}
const csv = a => a.map(r => r.map(v => { v = String(v ?? ''); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(',')).join('\n');

// ---------------------------------------------------------------- team rules + the user's own stacks (one set per slate, shown in both builders)
let R = { teams: {}, stacks: [] };
const byId = pid => P.find(p => p.pid === pid), short = p => p.pos === 'DST' ? p.team + ' DST' : p.name;
const withRules = s => ({ ...s, teams: R.teams, stacks: R.stacks.filter(k => k.ids.length) });
const rulesError = s => SLATE.check(P.filter(playable), withRules(s));
function rulesBox(n, err) {
  const teams = G.flatMap(g => [g.away, g.home]), ns = SLATE.shares(R.stacks.filter(k => k.ids.length), n || 0); let j = 0;
  const count = R.stacks.map(k => k.ids.length ? ns[j++] : 0), rest = ns[ns.length - 1];
  const row = t => { const c = R.teams[t] || { op: '', n: 3 }; return `<div class="trow"><b>${esc(t)}</b><select data-r="op" data-t="${esc(t)}" aria-label="${esc(t)} rule">${[['', 'Any'], ['exact', 'Exactly'], ['min', 'At least'], ['max', 'At most']].map(([v, l]) => `<option value="${v}"${v === c.op ? ' selected' : ''}>${l}</option>`).join('')}</select><select data-r="num" data-t="${esc(t)}" aria-label="${esc(t)} players"${c.op ? '' : ' hidden'}>${[0, 1, 2, 3, 4, 5, 6, 7, 8].map(v => `<option${v === c.n ? ' selected' : ''}>${v}</option>`).join('')}</select></div>`; };
  const add = (k, i) => `<select class="addp" data-r="add" data-i="${i}" aria-label="Add a player to stack ${i + 1}"><option value="">+ Add a player</option>${teams.map(t => `<optgroup label="${esc(t)}">${P.filter(p => p.team === t && playable(p) && !k.ids.includes(p.pid)).sort((a, b) => b.sal - a.sal).map(p => `<option value="${esc(p.pid)}">${esc(short(p))} · ${esc(p.pos)} · ${money(p.sal)}</option>`).join('')}</optgroup>`).join('')}</select>`;
  const stack = (k, i) => { const ps = k.ids.map(byId).filter(Boolean); return `<div class="stk"><div class="stkh"><b>Stack ${i + 1}</b><span class="sub">${ps.length ? money(ps.reduce((a, p) => a + p.sal, 0)) + ' locked' : 'Pick 2 to 7 players'}</span><button type="button" class="lnk" data-r="drop" data-i="${i}">Remove</button></div>
   <div class="row">${ps.map(p => `<span class="chip">${esc(short(p))} <small>${esc(p.pos)} ${esc(p.team)}</small><button type="button" data-r="cut" data-i="${i}" data-p="${esc(p.pid)}" aria-label="Remove ${esc(short(p))} from stack ${i + 1}">×</button></span>`).join('')}${k.ids.length < 7 ? add(k, i) : ''}</div>
   <label class="stkn">Lineups <input type="number" min="1" max="150" inputmode="numeric" data-r="n" data-i="${i}" value="${esc(k.n)}" placeholder="${count[i] || ''}"></label></div>`; };
  return `<div class="rules"><h4>Players per team</h4><p class="sub">Counts all 9 spots, including QB and defense.</p><div class="trows">${teams.map(row).join('')}</div>
   <h4>Build around your own stacks</h4><p class="sub">Every player in a stack is locked into its set of lineups. Leave the number blank to split the lineups evenly.</p>${R.stacks.map(stack).join('')}
   <button type="button" class="plain" data-r="new">+ Add a stack</button>${R.stacks.some(k => k.ids.length) && n && rest && !err ? `<p class="sub">${rest} more lineup${rest > 1 ? 's' : ''} will be built without a stack.</p>` : ''}${err ? `<p class="warn" role="alert">${esc(err)}</p>` : ''}</div>`;
}
function rulesEvent(e) {
  const t = e.target.closest('[data-r]'); if (!t) return; const d = t.dataset, k = R.stacks[+d.i], click = ['new', 'drop', 'cut'].includes(d.r);
  if (click !== (e.type === 'click')) return;
  if (d.r === 'op') { if (t.value) R.teams[d.t] = { op: t.value, n: (R.teams[d.t] || { n: 3 }).n }; else delete R.teams[d.t]; }
  else if (d.r === 'num') R.teams[d.t].n = +t.value;
  else if (d.r === 'new') { if (R.stacks.length < 10) R.stacks.push({ ids: [], n: '' }); }
  else if (d.r === 'drop') R.stacks.splice(+d.i, 1);
  else if (d.r === 'cut') k.ids = k.ids.filter(x => x !== d.p);
  else if (d.r === 'add') { if (t.value) k.ids.push(t.value); }
  else if (d.r === 'n') k.n = +t.value > 0 ? Math.min(150, Math.round(+t.value)) : '';
  store.set('dfs-rules-' + sl.id, R); renderQuick(); renderAdv();
}

// ---------------------------------------------------------------- quick build
const blankQ = () => ({ total: {}, side: {}, likes: [], fades: [], fadeDone: false, qbs: [], pool: '', stack: '', back: '', lean: '', n: '' });
const script = hit => ({ games: Object.fromEntries(G.map(g => [g.game_id, { total: pickOf('total', g), side: pickOf('side', g) }])), hit: hit ? Q.likes : [], fades: Q.fades });
const pickOf = (k, g) => { const v = Q[k][g.game_id]; return v === 'any' ? '' : v || ''; };
const ready2 = () => G.every(g => SIM[g.game_id] && SIM[g.game_id].v);
// projections inside the simulated games that match the picks: [{ game, share, n, home, away }], st = per-player stats
function live(withHit) {
  if (!ready2()) return null;
  const sc = script(withHit), parts = G.map(g => ({ g, ...SLATE.conditionGame(SIM[g.game_id].v, sc, g) }));
  if (!parts.some(p => p.changed)) return null;
  const thin = parts.find(p => p.sims.n < 100);
  return { parts, thin, st: thin ? null : Object.assign({}, ...parts.filter(p => p.changed).map(p => OPT.playerStats(p.sims))) };
}
const dl = (v, b) => { const d = v - b; return Math.abs(d) < 0.05 ? '' : `<em class="${d > 0 ? 'up' : 'dn'}">${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(1)}</em>`; };
const missing = () => [[G.every(g => Q.total[g.game_id]), 'totals'], [G.every(g => Q.side[g.game_id]), 'spreads'], [Q.likes.length, 'offensive player'], [Q.fadeDone, 'fades'], [Q.qbs.length, 'quarterbacks'],
  [Q.pool, 'quarterback pool'], [Q.stack, 'stack'], [Q.back, 'bring-back'], [Q.lean, 'game to lean on'], [Q.n, 'lineup count']].filter(x => !x[0]).map(x => x[1]);
function renderQuick() {
  const L0 = live(false), L1 = live(true), you = (L, p) => L && L.st && L.st[p.pid] || p;
  const btn = (k, v, label, sub, g) => `<button type="button" class="pick" data-k="${k}" data-v="${esc(v)}"${g ? ` data-g="${esc(g)}"` : ''} aria-pressed="${(g ? Q[k][g] : Q[k]) === v}">${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ''}</button>`;
  const line = (L, p) => { const y = you(L, p); return `<span class="nums"><span>Median <b>${f1(y.med)}</b>${dl(y.med, p.med)}</span><span>Ceiling <b>${f1(y.ceil)}</b>${dl(y.ceil, p.ceil)}</span></span>`; };
  const card = (list, p, L, cls) => `<button type="button" class="cap ${cls || ''}" data-list="${list}" data-pid="${esc(p.pid)}" aria-pressed="${Q[list].includes(p.pid)}"><b>${esc(p.name)}</b><span>${esc(p.pos)} ${esc(p.team)} vs ${esc(p.opp)} · ${money(p.sal)}${p.status ? ' · ' + esc(p.status) : ''}</span>${line(L, p)}</button>`;
  const each = f => G.map(g => `<div class="gq"><b>${esc(tag(g))}</b><div class="picks three">${f(g)}</div></div>`).join('');
  const sp = v => v > 0 ? '+' + v : v < 0 ? '−' + -v : 'PK';
  const ok = P.filter(playable), skill = ok.filter(p => SKILL.test(p.pos) && p.med >= 3).sort((a, b) => you(L0, b).med - you(L0, a).med);
  const top = ok.filter(p => p.pos !== 'DST').sort((a, b) => b.sal - a.sal), high = top.filter(p => p.sal >= 6500), tier = (high.length >= 4 ? high.slice(0, 10) : top.slice(0, 6)).filter(p => !Q.likes.includes(p.pid) && !Q.qbs.includes(p.pid));
  const qbs = ok.filter(p => p.pos === 'QB' && !Q.fades.includes(p.pid)).sort((a, b) => you(L1, b).med - you(L1, a).med), miss = missing(), n = +Q.n, err = rulesError(quickSettings());
  $('q-body').innerHTML = `<div class="qwrap"><div><ol class="qs">
   <li><h3>Lean on each total</h3>${each(g => btn('total', 'over', 'Over ' + g.total, 'Points for both sides', g.game_id) + btn('total', 'under', 'Under ' + g.total, 'Defenses, the run game', g.game_id) + btn('total', 'any', 'No lean', 'Play it as projected', g.game_id))}</li>
   <li><h3>Which side of each spread do you like?</h3>${each(g => btn('side', g.away, g.away + ' ' + sp(g.spread_home), f1(g.implied_away) + ' implied', g.game_id) + btn('side', g.home, g.home + ' ' + sp(-g.spread_home), f1(g.implied_home) + ' implied', g.game_id) + btn('side', 'any', 'No lean', 'Play it as projected', g.game_id))}</li>
   <li><h3>Offensive player <span class="sub">(pick up to 3 you like from either game: RB, WR or TE · ${Q.likes.length} of 3)</span></h3><div class="cgrid">${skill.map(p => card('likes', p, L0)).join('')}</div></li>
   <li><h3>Any fades in the upper salary tier? <span class="sub">(pick 1 or 2, or none)</span></h3><div class="cgrid">${tier.map(p => card('fades', p, L0, 'fade')).join('')}<button type="button" class="cap nofade" data-nofade="1" aria-pressed="${Q.fadeDone && !Q.fades.length}"><b>No fades</b><span>Play everyone on their merits</span></button></div></li>
   <li><h3>Pick up to 3 quarterbacks you'd like to build around <span class="sub">(${Q.qbs.length} of 3)</span></h3><div class="cgrid">${qbs.map(p => card('qbs', p, L1)).join('')}</div></li>
   <li><h3>How wide should your quarterback pool be?</h3><div class="picks">${btn('pool', 'only', 'Only my picks', 'Lineups split evenly between them')}${btn('pool', 'mix', 'My picks lead', 'About 70% yours, the others mixed in')}</div></li>
   <li><h3>How do you want to stack your quarterback?</h3><div class="picks three">${btn('stack', '1', 'QB + 1 or more', 'At least one of his WRs or TEs')}${btn('stack', '2', 'QB + 2 or more', 'Two of his WR, TE or RB, one a WR or TE')}${btn('stack', 'any', 'Indifferent', 'Best builds for your picks')}</div></li>
   <li><h3>Bring it back with a player from the other side of his game?</h3><div class="picks three">${btn('back', 'yes', 'Yes', "An opposing RB, WR or TE every time")}${btn('back', 'no', 'No', 'No opposing RB, WR or TE')}${btn('back', 'any', 'Indifferent', 'Best builds for your picks')}</div></li>
   <li><h3>Which game do you want most of your players from?</h3><div class="picks three">${G.map(g => btn('lean', g.game_id, tag(g), `5 or more of 9, total ${f1(g.total)}`)).join('')}${btn('lean', 'any', 'Indifferent', 'Players from either game')}</div></li>
   <li><h3>Any team rules or stacks to lock in? <span class="sub">(optional)</span></h3>${rulesBox(n, err)}</li>
   <li><h3>How many lineups do you want?</h3><div class="nrow">${[5, 20, 50, 100, 150].map(k => `<button type="button" class="pick nb" data-k="n" data-v="${k}" aria-pressed="${n === k}">${k}</button>`).join('')}<label class="nin">Or any number, 5 to 150<input id="q-n" type="number" min="5" max="150" inputmode="numeric" value="${esc(Q.n)}"></label></div></li>
  </ol><div class="ctl"><button class="go" id="q-go" type="button"${!miss.length && ready2() && !(L1 && L1.thin) && !err ? '' : ' disabled'}>${n ? `Build my ${n} lineups` : 'Build my lineups'}</button>
  <span class="sub">${!miss.length && err ? `<span class="warn">${esc(err)}</span>` : miss.length ? `Still to answer: ${esc(miss.join(', '))}.` : 'Built only from simulated games where your picks hit. Each player you like is in at least half the lineups, each fade in at most 15%, and your quarterbacks lead the pool.' + leanNote() + backNote() + (R.stacks.some(k => k.ids.length) ? ' A stack you locked comes first when it conflicts with another answer, so a player you like can land under half.' : '')}</span></div>
  </div><aside class="live">${panel(L1)}</aside></div><div id="q-said"></div>`;
}
// the user's quarterback can be in one game and most of the roster in the other; say how that blend is built
function leanNote() {
  const g = G.find(x => x.game_id === Q.lean); if (!g) return '';
  const away = P.filter(p => Q.qbs.includes(p.pid) && p.gid !== g.game_id).map(p => p.name);
  return ` Every lineup has 5 or more players from ${esc(tag(g))}${away.length ? `, so ${esc(away.join(' and '))} builds pair a stack from the other game with 5 from this one` : ''}.`;
}
// a liked player on the quarterback's opponent beats a general "no bring-back"
function backNote() {
  const ps = Q.back !== 'no' ? [] : P.filter(p => Q.likes.includes(p.pid) && (Q.pool === 'mix' || P.some(q => Q.qbs.includes(q.pid) && q.opp === p.team))).map(p => esc(p.name));
  return ps.length ? ` You like ${ps.join(' and ')}, so ${ps.length > 1 ? 'those picks' : 'that pick'} can still appear against an opposing quarterback; nobody else will.` : '';
}
const KEY = `<details class="key"><summary>Key: how to read these numbers</summary><dl>
  <div><dt><b>22.9</b></dt><dd><b>Median.</b> The middle outcome: half the simulated games score above it, half below.</dd></div>
  <div><dt><em class="up">+7.9</em></dt><dd><b>Change in median from your picks,</b> compared with the baseline projection.</dd></div>
  <div><dt><b>32.7</b></dt><dd><b>Ceiling.</b> A big game: only 1 in 10 simulated games beats it (the 90th percentile).</dd></div>
  <div><dt><em class="dn">−2.1</em></dt><dd><b>Change in ceiling from your picks.</b></dd></div>
  <div><dt><span class="sw up"></span><span class="sw dn"></span></dt><dd>Green means your picks help the player, red means they hurt. No number means no real change.</dd></div></dl></details>`;
function panel(L) {
  if (!ready2()) return '<h3>Your projections</h3><p class="sub">Loading the simulated games…</p>';
  if (!L) return `<h3>Your projections</h3><p class="sub">Answer a question and every player's median and ceiling re-forms around the games you expect. Picks in one game only move that game.</p>${KEY}`;
  if (L.thin) return `<h3>Your projections</h3><p class="warn">Only ${L.thin.sims.n} simulated ${esc(tag(L.thin.g))} games match those picks. They mostly contradict each other; change one.</p>`;
  const R = P.filter(p => p.sal && !OUTS.test(p.status)).map(p => ({ p, y: L.st[p.pid] || p })), d = r => r.y.med - r.p.med, mv = R.slice().sort((a, b) => d(b) - d(a));
  const chip = r => `<span class="mv">${esc(r.p.name)} ${dl(r.y.med, r.p.med)}</span>`, none = '<span class="mv sub">None</span>', dash = '<span class="sub">–</span>';
  return `<h3>Your projections</h3>${L.parts.map(({ g, sims, share, changed }) => `<div class="score head"><span>${esc(tag(g))}</span><span>${changed ? Math.round(share * 100) + '% of sims match' : 'no picks yet'}</span></div>
   <div class="score">${[[g.away, sims.awayAvg, g.implied_away], [g.home, sims.homeAvg, g.implied_home]].map(([t, v, b]) => `<div><span>${esc(t)}</span><b>${f1(changed ? v : b)}</b><small>Vegas ${f1(b)}</small></div>`).join('')}</div>`).join('')}
  <div class="movers"><div><small>Rising</small>${mv.filter(r => d(r) > 0.05).slice(0, 3).map(chip).join('') || none}</div><div><small>Falling</small>${mv.filter(r => d(r) < -0.05).reverse().slice(0, 3).map(chip).join('') || none}</div></div>${KEY}
  <div class="lt"><table><thead><tr><th>Player</th><th>Median</th><th>+/−</th><th>Ceiling</th><th>+/−</th></tr></thead><tbody>${R.sort((a, b) => b.y.med - a.y.med).slice(0, 40).map(({ p, y }) => `<tr><td>${esc(p.name)} <span class="sub">${esc(p.pos)}</span></td><td><b>${f1(y.med)}</b></td><td>${dl(y.med, p.med) || dash}</td><td>${f1(y.ceil)}</td><td>${dl(y.ceil, p.ceil) || dash}</td></tr>`).join('')}</tbody></table></div>`;
}
function quickSettings() {
  const k = Q.qbs.length, mix = Q.pool === 'mix', any = v => v === 'any' ? '' : v;
  const s = Object.assign(SLATE.defaults(), { n: +Q.n, randomness: 10, noOppDst: true, fillAll: true, backOk: Q.likes.slice(), stack: +any(Q.stack) || 0, back: any(Q.back), lean: any(Q.lean), script: script(true) });
  s.script = JSON.parse(JSON.stringify(s.script));
  if (!mix) s.qbOnly = Q.qbs.slice(); else s.qbCount = Math.min(4, k + 1);
  if (k) for (const pid of Q.qbs) { s.qbMin[pid] = mix ? 0.7 / k : k === 1 ? 1 : 0.8 / k; s.qbMax[pid] = mix ? [0.8, 0.5, 0.4][k - 1] : [1, 0.6, 0.4][k - 1]; }
  for (const pid of Q.likes) { s.minExp[pid] = Q.likes.length === 1 ? 0.6 : 0.5; s.maxExp[pid] = 0.9; }
  for (const pid of Q.fades) s.maxExp[pid] = 0.15;
  return s;
}
function quickClick(e) {
  if (e.target.closest('.rules')) return;
  if (e.target.closest('#q-go')) return quick();
  if (e.target.closest('#q-tweak')) { S = quickSettings(); saveS(); renderAdv(); return view('adv'); }
  const b = e.target.closest('.pick,.cap'); if (!b) return;
  const { k, v, g, list, pid } = b.dataset;
  if (b.dataset.nofade) { Q.fades = []; Q.fadeDone = true; }
  else if (list) {
    const a = Q[list], i = a.indexOf(pid);
    if (i >= 0) a.splice(i, 1); else if (a.length < (list === 'fades' ? 2 : 3)) a.push(pid); else return;
    if (list === 'fades') { Q.fadeDone = a.length > 0; for (const o of ['likes', 'qbs']) Q[o] = Q[o].filter(x => !a.includes(x)); }
  } else if (g) Q[k][g] = v; else Q[k] = v;
  store.set('dfs-q-' + sl.id, Q); renderQuick();
}
async function quick() { await run(quickSettings(), $('q-go')); const q = $('q-said'); if (q) q.innerHTML = '<button class="plain" id="q-tweak" type="button">Fine-tune these lineups in the Optimizer</button>'; }

// ---------------------------------------------------------------- build + results
let busy = false;
async function run(settings, btn) {
  if (busy) return; busy = true; btn.disabled = true; const t = btn.textContent, at = sl; btn.textContent = 'Building…';
  try {
    const sims = await Promise.all(G.map(g => loadSims(g.game_id)));
    const r = await SLATE.optimize(P.filter(playable), withRules(settings), G.map((game, i) => ({ game, sims: sims[i] })), Date.now() % 100000,
      f => { btn.textContent = `Building… ${Math.round(f * 100)}%`; return new Promise(x => setTimeout(x, 0)); });
    if (at === sl) results(r);
  } catch (e) { $('results').innerHTML = `<p class="sub">Something went wrong: ${esc(e.message)}</p>`; }
  busy = false; btn.disabled = false; btn.textContent = t;
  $('results').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth', block: 'start' });
}
const style = L => `QB+${L.stack}${L.back ? `, ${L.back} back` : ''}`;
// pick = stack types the user clicked; none means the whole pool. Lineups keep their numbers when filtered.
function results(r) {
  const N = r.lineups.length, who = Object.fromEntries(P.map(p => [p.pid, p])), pick = new Set(), sets = new Set();
  const own = [...new Set(r.lineups.map(L => L.set || 0))].filter(k => k || r.lineups.some(L => L.set)), setName = k => k ? `Stack ${k}` : 'No stack', setWho = k => k ? named[k - 1].map(byId).filter(Boolean).map(p => p.pos === 'DST' ? short(p) : p.name.split(' ').slice(1).join(' ')).join(' + ') : '';
  const named = R.stacks.filter(k => k.ids.length).map(k => k.ids.slice());
  const stacks = Object.entries(r.lineups.reduce((m, L) => { const t = style(L); m[t] = (m[t] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);
  const shown = () => r.lineups.map((L, i) => [L, i + 1]).filter(([L]) => (!pick.size || pick.has(style(L))) && (!sets.size || sets.has(L.set || 0)));
  const li = ([slot, p]) => `<li class="${slot === 'QB' ? 'cp' : ''}"><span class="slot">${slot}</span><span class="who"><b>${esc(p.name)}</b><small>${esc(p.team)} vs ${esc(p.opp)}${slot === 'FLEX' ? ' · ' + esc(p.pos) : ''}${p.status ? ` <span class="st">${esc(p.status)}</span>` : ''}</small></span><span class="pts">${f1(p.med)}</span><span class="sal">${money(p.sal)}</span></li>`;
  const card = ([L, no]) => `<article class="lcard"><header><b>Lineup ${no} <button type="button" class="bs" data-s="${esc(style(L))}" title="Show only ${esc(style(L))} lineups. The number is the quarterback's own RB, WR and TE; back is how many come from the opponent">${esc(L.q.team)} ${style(L)}</button>${own.length ? ` <small class="setl">${setName(L.set)}</small>` : ''}</b><span>${money(L.sal)}<small> of $50,000</small></span></header>
   <ol>${L.slots.map(li).join('')}</ol><footer><div><small>Median</small><b>${f1(L.sim.med)}</b></div><div><small>Ceiling</small><b class="hot">${f1(L.sim.p90)}</b></div><div><small>${G.map(g => esc(g.home)).join(' / ')} game</small><b>${L.split.join('-')}</b></div></footer></article>`;
  $('results').innerHTML = `<h2>Lineups</h2><p class="sub">${esc(r.msg)}</p>` + (N ? `
  ${own.length ? `<div class="styles" id="r-sets" role="group" aria-label="Show only lineups built around these stacks"><small>Your stacks</small><button type="button" class="bs" data-k="">All<small> ×${N}</small></button>${own.map(k => `<button type="button" class="bs" data-k="${k}">${setName(k)}<small> ${k ? esc(setWho(k)) + ' ' : ''}×${r.lineups.filter(L => (L.set || 0) === k).length}</small></button>`).join('')}</div>` : ''}
  <div class="styles" id="r-types" role="group" aria-label="Show only these stacks"><small>Stack types</small><button type="button" class="bs" data-s="">All<small> ×${N}</small></button>${stacks.map(([t, c]) => `<button type="button" class="bs" data-s="${esc(t)}">${t}<small> ×${c}</small></button>`).join('')}</div>
  <p class="sub" id="r-n" role="status"></p>
  <div class="ctl"><button class="plain" id="r-dk" type="button">Copy DK upload CSV</button><button class="plain" id="r-txt" type="button">Copy as text</button></div>
  <div class="lgrid" id="r-cards"></div>
  <h2>Exposure</h2><div class="expo" id="r-expo"></div>
  <p class="sub" style="margin-top:8px">Lineup median and ceiling are the 50th and 90th percentile totals for the nine players together across the simulated slates, so they reward lineups that win together.</p>` : '');
  if (!N) return;
  const draw = () => {
    const V = shown(), n = V.length, cnt = {};
    for (const [L] of V) for (const [, p] of L.slots) cnt[p.pid] = (cnt[p.pid] || 0) + 1;
    for (const b of $('r-types').querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.s ? pick.has(b.dataset.s) : !pick.size);
    $('r-types').classList.toggle('on', pick.size > 0);
    if (own.length) { for (const b of $('r-sets').querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.k ? sets.has(+b.dataset.k) : !sets.size); $('r-sets').classList.toggle('on', sets.size > 0); }
    $('r-n').textContent = pick.size || sets.size ? `Showing ${n} of ${N} lineups. Exposure and the copy buttons use only these ${n}.` : 'Click a black stack label, here or on a lineup, to show only lineups with that stack.';
    $('r-cards').innerHTML = V.map(card).join('');
    $('r-expo').innerHTML = Object.entries(cnt).sort((a, b) => b[1] - a[1]).map(([pid, c]) => `<div class="er"><span>${esc(who[pid].name)} <span class="sub">${esc(who[pid].team)} ${esc(who[pid].pos)}</span></span><span class="eb"><i style="width:${c / n * 100}%"></i></span><span>${Math.round(c / n * 100)}%</span></div>`).join('');
  };
  if (own.length) $('r-sets').onclick = e => { const b = e.target.closest('button'); if (!b) return; const k = b.dataset.k; if (!k) sets.clear(); else if (!sets.delete(+k)) sets.add(+k); draw(); };
  $('r-types').onclick = e => {
    const b = e.target.closest('button'); if (!b) return; const t = b.dataset.s;
    if (!t) pick.clear(); else if (!pick.delete(t)) pick.add(t);
    draw();
  };
  // the label on a lineup shows just that stack; clicking it again brings the whole pool back
  $('r-cards').onclick = e => {
    const b = e.target.closest('button.bs'); if (!b) return; const t = b.dataset.s, only = pick.size === 1 && pick.has(t);
    pick.clear(); if (!only) pick.add(t);
    draw(); $('r-types').scrollIntoView({ block: 'start' });
  };
  draw();
  $('r-dk').onclick = () => copy($('r-dk'), csv([['QB', 'RB', 'RB', 'WR', 'WR', 'WR', 'TE', 'FLEX', 'DST'], ...shown().map(([L]) => L.slots.map(([s, p]) => (s === 'FLEX' ? p.flexId : p.id) || p.name))]));
  $('r-txt').onclick = () => copy($('r-txt'), shown().map(([L, no]) => `${no}. ${L.slots.map(([s, p]) => `${s} ${p.name}`).join(' | ')} | ${money(L.sal)} | med ${f1(L.sim.med)}`).join('\n'));
  for (const tr of document.querySelectorAll('#a-pool tr[data-pid]')) tr.querySelector('.ex').textContent = r.count[tr.dataset.pid] ? Math.round(r.count[tr.dataset.pid] / N * 100) + '%' : '';
}

// ---------------------------------------------------------------- optimizer
const saveS = () => store.set('dfs-opt-' + sl.id, S);
function renderAdv() {
  const opts = (cur, list) => list.map(([v, t]) => `<option value="${esc(v)}"${String(cur) === String(v) ? ' selected' : ''}>${esc(t)}</option>`).join('');
  const num = (id, label, v, min, max, step) => `<label>${label}<input id="${id}" type="number" min="${min}" max="${max}" step="${step || 1}" value="${v}"></label>`, pct = v => v != null ? Math.round(v * 100) : '';
  const hits = [...S.script.hit, ...S.script.fades].length;
  $('a-set').innerHTML = num('o-n', 'Lineups', S.n, 1, 150) + `<label>Optimize for<select id="o-obj">${opts(S.objective, [['sim', 'Simulated ceiling (tournaments)'], ['median', 'Simulated median (cash games)']])}</select></label>`
   + num('o-rnd', 'Randomness %', S.randomness, 0, 50) + num('o-uni', 'Min unique players', S.minUnique, 1, 6) + num('o-exp', 'Max exposure %', pct(S.maxExpAll), 1, 100)
   + num('o-mins', 'Min salary', S.minSal, 0, 50000, 100) + num('o-maxs', 'Max salary', S.maxSal, 0, 50000, 100)
   + `<label>QB stack<select id="o-stk">${opts(S.stack, [[0, 'Any'], [1, 'QB + 1 or more'], [2, 'QB + 2 or more'], [3, 'QB + 3 or more']])}</select></label>
   <label>Bring-back<select id="o-back">${opts(S.back, [['', 'Any'], ['yes', 'At least one'], ['no', 'None']])}</select></label>
   <label>Most players from<select id="o-lean">${opts(S.lean, [['', 'Either game'], ...G.map(g => [g.game_id, tag(g)])])}</select></label>${num('o-lmin', 'At least this many', S.leanMin, 1, 8)}
   <fieldset><legend>Rules</legend><label class="ck"><input type="checkbox" id="o-dst"${S.noOppDst ? ' checked' : ''}>No defense against your quarterback</label></fieldset>
   <fieldset class="wide"><legend>Game script</legend><div class="row">${G.map(g => { const c = S.script.games[g.game_id] || {}; return `<label>${esc(tag(g))} total<select data-gs="total" data-g="${esc(g.game_id)}">${opts(c.total || '', [['', 'Any'], ['over', 'Over ' + g.total], ['under', 'Under ' + g.total]])}</select></label><label>${esc(tag(g))} spread<select data-gs="side" data-g="${esc(g.game_id)}">${opts(c.side || '', [['', 'Any'], [g.away, g.away + ' covers'], [g.home, g.home + ' covers']])}</select></label>`; }).join('')}</div></fieldset>
   <fieldset class="wide"><legend>Team rules and stacks</legend>${rulesBox(S.n, rulesError(S))}</fieldset>
   ${S.qbOnly.length || hits ? `<fieldset class="wide"><legend>From Quick build</legend><p class="sub">${S.qbOnly.length ? 'Quarterbacks: ' + S.qbOnly.map(name).join(', ') + '. ' : ''}${S.script.hit.length ? 'Good games from ' + S.script.hit.map(name).join(', ') + '. ' : ''}${S.script.fades.length ? 'Fading ' + S.script.fades.map(name).join(', ') + '.' : ''}</p><div class="row"><button type="button" class="plain" id="o-clr">Clear these picks</button></div></fieldset>` : ''}`;
  $('a-pool').innerHTML = `<thead><tr>${['Player', 'Pos', 'Team', 'Salary', 'Median', 'Ceiling', 'My proj', 'Lock', 'Out', 'Min %', 'Max %', 'Exp'].map(t => `<th>${t}</th>`).join('')}</tr></thead><tbody>` + P.filter(playable).sort((a, b) => b.sal - a.sal).map(p => {
    const inp = (f, v, l) => `<td><input class="sm" data-f="${f}" type="number" min="0"${f === 'proj' ? ' step="0.1"' : ' max="100"'} value="${v}" aria-label="${l} ${esc(p.name)}"></td>`, ck = (f, o) => `<td><input type="checkbox" data-f="${f}"${S[f][p.pid] ? ' checked' : ''} aria-label="${o} ${esc(p.name)}"></td>`;
    return `<tr data-pid="${esc(p.pid)}"><td>${esc(p.name)}${p.status ? ` <span class="st">${esc(p.status)}</span>` : ''}</td><td>${esc(p.pos)}</td><td>${esc(p.team)}</td><td>${money(p.sal)}</td><td class="n">${f1(p.med)}</td><td class="ceil">${f1(p.ceil)}</td>${inp('proj', S.proj[p.pid] ?? '', 'Custom projection for')}${ck('locks', 'Lock')}${ck('excl', 'Exclude')}${inp('minExp', pct(S.minExp[p.pid] ?? S.qbMin[p.pid]), 'Min exposure')}${inp('maxExp', pct(S.maxExp[p.pid] ?? S.qbMax[p.pid]), 'Max exposure')}<td class="ex"></td></tr>`; }).join('') + '</tbody>';
}
const name = pid => esc((P.find(p => p.pid === pid) || {}).name || pid);
function readAdv(e) {
  if (e.target.closest('.rules')) return;
  const t = e.target, v = t.value, n = (d, lo, hi) => v === '' || isNaN(+v) ? d : Math.max(lo, Math.min(hi, +v));
  const m = { 'o-n': () => S.n = Math.round(n(20, 1, 150)), 'o-obj': () => S.objective = v, 'o-rnd': () => S.randomness = n(0, 0, 50), 'o-uni': () => S.minUnique = Math.round(n(2, 1, 6)), 'o-exp': () => S.maxExpAll = n(75, 1, 100) / 100,
    'o-mins': () => S.minSal = n(0, 0, 50000), 'o-maxs': () => S.maxSal = n(50000, 0, 50000), 'o-stk': () => S.stack = +v, 'o-back': () => S.back = v, 'o-lean': () => S.lean = v, 'o-lmin': () => S.leanMin = Math.round(n(5, 1, 8)), 'o-dst': () => S.noOppDst = t.checked };
  if (m[t.id]) m[t.id]();
  else if (t.dataset.gs) (S.script.games[t.dataset.g] = S.script.games[t.dataset.g] || {})[t.dataset.gs] = v;
  else if (t.dataset.f) {
    const pid = t.closest('tr').dataset.pid, f = t.dataset.f, val = t.type === 'checkbox' ? t.checked : v === '' ? '' : f === 'proj' ? +v : n(0, 0, 100) / 100;
    if (f === 'minExp') delete S.qbMin[pid]; if (f === 'maxExp') delete S.qbMax[pid];
    if (val === '' || val === false) delete S[f][pid]; else S[f][pid] = val;
  }
  saveS();
}

// ---------------------------------------------------------------- wiring
function view(v) {
  for (const b of document.querySelectorAll('.views button')) b.setAttribute('aria-selected', b.dataset.v === v);
  for (const x of ['proj', 'quick', 'adv']) $('v-' + x).hidden = x !== v;
  $('results').hidden = v === 'proj'; store.set('dfs-view', v);
}
function route() {
  const h = location.hash.slice(1), next = SL.find(s => s.id === h) || SL.find(s => s.players.length) || SL[0];
  if (next === sl) return; sl = next; load(); $('results').innerHTML = '';
  $('f-game').innerHTML = '<option value="">Both games</option>' + G.map(g => `<option value="${esc(g.game_id)}">${esc(tag(g))}</option>`).join('');
  if (!priced() && /^(sal|v)/.test(sortKey)) sortKey = 'med';
  const open = head(); table(); if (!open) return;
  Q = Object.assign(blankQ(), store.get('dfs-q-' + sl.id)); for (const k of ['likes', 'fades', 'qbs']) Q[k] = Q[k].filter(pid => P.some(p => p.pid === pid && playable(p)));
  S = Object.assign(SLATE.defaults(), store.get('dfs-opt-' + sl.id));
  R = Object.assign({ teams: {}, stacks: [] }, store.get('dfs-rules-' + sl.id));
  for (const k of R.stacks) k.ids = k.ids.filter(pid => P.some(p => p.pid === pid && playable(p)));
  renderQuick(); renderAdv(); const at = sl;
  Promise.all(G.map(g => loadSims(g.game_id))).then(() => at === sl && renderQuick(), e => { if (at === sl) document.querySelector('.live').innerHTML = `<p class="warn">${esc(e.message)}</p>`; });
}
for (const id of ['f-game', 'f-pos']) $(id).onchange = table;
$('f-q').oninput = table;
$('hd').onclick = e => { const t = e.target.closest('th'); if (t) sortBy(t.dataset.k); };
$('hd').onkeydown = e => { const t = e.target.closest('th'); if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); sortBy(t.dataset.k); } };
$('copy').onclick = () => copy($('copy'), csv([['player', 'pos', 'team', 'opp', 'median', 'ceiling', 'mean', 'salary'], ...rows().map(r => [r.name, r.pos, r.team, r.opp, f1(r.med), f1(r.ceil), f1(r.mean), r.sal])]));
document.querySelector('.views').onclick = e => { const b = e.target.closest('button'); if (b) view(b.dataset.v); };
$('q-body').addEventListener('click', quickClick);
for (const id of ['q-body', 'a-set']) for (const ev of ['click', 'change']) $(id).addEventListener(ev, rulesEvent);
$('q-body').addEventListener('change', e => { if (e.target.id !== 'q-n') return; const v = Math.round(+e.target.value); Q.n = v >= 5 && v <= 150 ? String(v) : ''; store.set('dfs-q-' + sl.id, Q); renderQuick(); });
$('a-set').addEventListener('change', readAdv); $('a-pool').addEventListener('change', readAdv);
$('a-set').addEventListener('click', e => { if (e.target.id !== 'o-clr') return; S.qbOnly = []; S.qbMin = {}; S.qbMax = {}; S.qbCount = 0; S.script.hit = []; S.script.fades = []; saveS(); renderAdv(); });
$('a-go').onclick = () => run(S, $('a-go'));
$('a-reset').onclick = () => { S = SLATE.defaults(); saveS(); renderAdv(); $('results').innerHTML = ''; };
const json = u => fetch(u).then(r => { if (!r.ok) throw Error(u); return r.json(); });
Promise.all([json(ROOT + 'projections.json'), json('slates.json')]).then(([d, s]) => {
  D = d; SL = s;
  $('stamp').textContent = `DraftKings Classic scoring for two-game slates. ${d.sims.toLocaleString()} simulations of each game. Stats through week ${d.data_through_week}; built ${d.generated}.`;
  if (!SL.length) { $('sb-t').textContent = 'No two-game slate this week'; $('sb-s').textContent = 'The next one appears here automatically.'; $('salbar').hidden = false; document.querySelector('.views').hidden = true; document.querySelector('main').hidden = true; return; }
  addEventListener('hashchange', route); route(); view(store.get('dfs-view') || 'proj');
}).catch(e => { $('stamp').textContent = 'Could not load the slate data. Reload the page to try again.'; console.error(e); });
}
