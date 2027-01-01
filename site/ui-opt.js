/* Quick build (plain English) and Optimizer (full controls) views. Uses window.SD from index.html and window.OPT. */
(function () {
'use strict';
const $ = s => document.getElementById(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f1 = v => v == null || isNaN(v) ? '' : Number(v).toFixed(1);
const money = v => '$' + Number(v).toLocaleString();
let S = null, P = [], sims = null, simsFor = '', last = null, gameNow = '';
const store = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (_) { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} } };

function players() {
  const D = SD.D(), g = SD.game(), sal = SD.SAL()[g] || {};
  return D.players.filter(p => p.game_id === g).map(p => {
    const e = sal[p.pos === 'DST' ? SD.norm(p.team) + 'dst' : SD.norm(p.player)];
    return { pid: p.pid, name: p.player, pos: p.pos, team: p.team, med: p.flex_median, ceil: p.flex_ceiling, mean: p.flex_mean,
      flex: e ? e.flex : null, cpt: e ? e.cpt : null, flexId: e ? e.flex_id : null, cptId: e ? e.cpt_id : null, status: e ? e.status : '' };
  });
}
async function loadSims(g) {
  if (simsFor === g) return sims;
  try {
    const j = await (await fetch('sims/' + g + '.json')).json();
    const dec = s => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return new Int16Array(u.buffer); };
    sims = { n: j.n, scale: j.scale, a: dec(j.data), home: j.home ? dec(j.home) : null, away: j.away ? dec(j.away) : null, row: Object.fromEntries(j.pids.map((p, i) => [p, i])) };
  } catch (_) { sims = null; }
  simsFor = g; return sims;
}
const key = () => 'sd-opt-' + SD.game();
function saveS() { store.set(key(), S); }

function onGame() {
  const g = SD.game(); if (g === gameNow) return; gameNow = g;
  P = players(); last = null;
  S = Object.assign(OPT.defaults(), store.get(key()) || {});
  const priced = P.filter(p => p.flex).length;
  const none = priced < 6;
  for (const id of ['q-none', 'a-none']) $(id).hidden = !none;
  for (const id of ['q-body', 'a-body']) $(id).hidden = none;
  Q = Object.assign({ total: '', side: '', flow: '', likes: [], fades: [], fadeDone: false, cpts: [], pool: '', n: '' }, store.get('sd-q-' + g) || {});
  if (Q.hit && !(Q.likes || []).length) Q.likes = [Q.hit]; delete Q.hit;
  Q.flow = ''; // game-flow question removed from Quick build
  Q.fades = (Q.fades || []).filter(pid => P.some(p => p.pid === pid));
  Q.likes = (Q.likes || []).filter(pid => P.some(p => p.pid === pid));
  Q.cpts = Q.cpts.filter(pid => P.some(p => p.pid === pid && p.flex));
  renderAdv(); if (!none) renderQuick(); $('results').innerHTML = '';
  loadSims(g).then(() => { if (!none && SD.game() === g) renderQuick(); });
}

// ---------------------------------------------------------------- results (shared)
// build style: players from the captain's team (captain included) - players from the other team
function style(L) { const k = [L.c, ...L.F].filter(p => p.team === L.c.team).length; return { k, label: `${k}-${6 - k}`, team: L.c.team }; }
function lineupCards(r) {
  const st = p => p.status && p.status !== 'None' ? ` <span class="st">${esc(p.status)}</span>` : '';
  const row = (p, cpt) => `<li class="${cpt ? 'cp' : ''}"><span class="slot">${cpt ? 'CPT' : esc(p.pos)}</span><span class="who"><b>${esc(p.name)}</b><small>${esc(p.team)}${cpt ? ' · ' + esc(p.pos) : ''}${st(p)}</small></span><span class="pts">${f1(cpt ? p.med * 1.5 : p.med)}</span><span class="sal">${money(cpt ? p.cpt : p.flex)}</span></li>`;
  return r.lineups.map((L, i) => `<article class="lcard">
   <header><b>Lineup ${i + 1} <span class="bs" title="${style(L).k} ${esc(style(L).team)} including the captain, ${6 - style(L).k} from the other team">${style(L).label} <small>${esc(style(L).team)} CPT</small></span></b><span>${money(L.sal)}<small> of $50,000</small></span></header>
   <ol>${row(L.c, true)}${L.F.slice().sort((a, b) => b.flex - a.flex).map(p => row(p, false)).join('')}</ol>
   <footer><div><small>Median</small><b>${f1(L.med)}</b></div><div><small>Ceiling</small><b>${f1(L.ceil)}</b></div><div><small>Sim 90th</small><b class="hot">${L.sim ? f1(L.sim.p90) : '–'}</b></div></footer>
  </article>`).join('');
}
function showResults(r) {
  last = r;
  const N = r.lineups.length;
  const exp = Object.entries(r.count || {}).map(([pid, c]) => ({ p: P.find(x => x.pid === pid), c, cp: r.lineups.filter(L => L.c.pid === pid).length })).filter(x => x.p).sort((a, b) => b.c - a.c);
  $('results').innerHTML = `<h2>Lineups</h2><p class="sub">${esc(r.msg)}</p>` + (N ? `
  <div class="ctl"><button class="plain" id="r-dk">Copy DK upload CSV</button><button class="plain" id="r-txt">Copy as text</button></div>
  <div class="styles"><small>Build styles</small>${Object.entries(r.lineups.reduce((m, L) => { const t = style(L).label; m[t] = (m[t] || 0) + 1; return m; }, {})).sort((a, b) => b[0].localeCompare(a[0])).map(([t, c]) => `<span class="bs">${t}<small> ×${c}</small></span>`).join('')}</div><div class="lgrid">${lineupCards(r)}</div>
  <h2>Exposure</h2><div class="expo">${exp.map(x => `<div class="er"><span>${esc(x.p.name)} <span class="sub">${esc(x.p.team)} ${esc(x.p.pos)}</span></span><span class="eb"><i style="width:${x.c / N * 100}%"></i><b style="width:${x.cp / N * 100}%"></b></span><span>${Math.round(x.c / N * 100)}%${x.cp ? ` <span class="sub">(${Math.round(x.cp / N * 100)}% CPT)</span>` : ''}</span></div>`).join('')}</div>
  <p class="sub">Dark bar is total exposure, red is the captain share. Sim 90th is the lineup's 90th-percentile score across the correlated game simulations, so it rewards lineups that win together.</p>` : '');
  if (!N) return;
  $('r-dk').onclick = () => copy($('r-dk'), dkCsv(r));
  $('r-txt').onclick = () => copy($('r-txt'), r.lineups.map((L, i) => `${i + 1}. CPT ${L.c.name} | ${L.F.map(p => p.name).join(', ')} | ${money(L.sal)} | med ${f1(L.med)}`).join('\n'));
  if (S) { const cnt = r.count; for (const tr of document.querySelectorAll('#a-pool tr[data-pid]')) { const c = tr.querySelector('.ex'); if (c) c.textContent = cnt[tr.dataset.pid] ? Math.round(cnt[tr.dataset.pid] / N * 100) + '%' : ''; } }
}
function dkCsv(r) {
  const id = (p, cpt) => (cpt ? p.cptId : p.flexId) || p.name;
  return ['CPT,FLEX,FLEX,FLEX,FLEX,FLEX'].concat(r.lineups.map(L => [id(L.c, true), ...L.F.map(p => id(p, false))].join(','))).join('\n');
}
async function copy(btn, txt) {
  const t = btn.textContent;
  try { await navigator.clipboard.writeText(txt); btn.textContent = 'Copied'; } catch (_) { btn.textContent = 'Copy blocked'; }
  setTimeout(() => btn.textContent = t, 1500);
}
async function run(settings, btn) {
  const pool = P.filter(p => p.flex && !/^(O|OUT|IR|D)$/i.test(p.status || ''));
  btn.disabled = true; const t = btn.textContent; btn.textContent = 'Building…';
  await loadSims(SD.game());
  await new Promise(r => setTimeout(r, 30));
  const game = SD.D().games.find(x => x.game_id === SD.game());
  try { showResults(OPT.optimize(pool, settings, sims, Date.now() % 100000, game)); }
  catch (e) { $('results').innerHTML = `<p class="sub">Something went wrong: ${esc(e.message)}</p>`; }
  btn.disabled = false; btn.textContent = t;
  $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------------------------------------------------------------- quick build (guided questions)
let Q = { total: '', side: '', flow: '', likes: [], fades: [], fadeDone: false, cpts: [], pool: '', n: '' };
const fmtSp = v => v > 0 ? '+' + v : v < 0 ? '−' + (-v) : 'PK';
// conditioned per-player stats for the user's current picks (null when nothing picked or sims not loaded)
function live(withHit) {
  if (!sims || simsFor !== SD.game()) return null;
  const g = SD.D().games.find(x => x.game_id === SD.game());
  const sc = { total: Q.total, side: Q.side, flow: Q.flow, hit: withHit ? Q.likes : [], fades: Q.fades, qbs: qbs() };
  if (!sc.total && !sc.side && !sc.flow && !sc.hit.length && !sc.fades.length) return null;
  const cs = OPT.condition(sims, sc, g);
  return cs && cs.n >= 100 ? { cs, st: OPT.playerStats(cs) } : { cs, st: null };
}
const dl = (v, b) => { const d = v - b; if (Math.abs(d) < 0.05) return ''; return `<em class="${d > 0 ? 'up' : 'dn'}">${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(1)}</em>`; };
function renderQuick() {
  const g = SD.D().games.find(x => x.game_id === SD.game());
  const awaySp = g.spread_home, homeSp = -g.spread_home; // spread_home > 0 means home favoured
  const opt = (k, v, label, sub) => `<button type="button" class="pick" data-k="${k}" data-v="${esc(v)}" aria-pressed="${Q[k] === v}">${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ''}</button>`;
  const ok = p => p.flex && !/^(O|OUT|IR|D)$/i.test(p.status || '');
  const L0 = live(false), L1 = live(true);
  const you = (L, p) => L && L.st && L.st[p.pid] ? L.st[p.pid] : { med: p.med, ceil: p.ceil };
  const line = (L, p, m) => { const y = you(L, p); return `<span class="nums"><span>Median <b>${f1(y.med * m)}</b>${dl(y.med * m, p.med * m)}</span><span>Ceiling <b>${f1(y.ceil * m)}</b>${dl(y.ceil * m, p.ceil * m)}</span></span>`; };
  const pool = P.filter(p => ok(p) && !Q.fades.includes(p.pid)).sort((a, b) => you(L1, b).med - you(L1, a).med);
  const top = P.filter(p => ok(p) && p.pos !== 'DST' && p.pos !== 'K').sort((a, b) => b.flex - a.flex);
  const tier = top.filter(p => p.flex >= 7000).length >= 4 ? top.filter(p => p.flex >= 7000).slice(0, 10) : top.slice(0, 6);
  const catchers = P.filter(p => ok(p) && /^(QB|RB|WR|TE)$/.test(p.pos) && p.med >= 1.5).sort((a, b) => you(L0, b).med - you(L0, a).med);
  $('q-body').innerHTML = `<div class="qwrap"><div>
  <ol class="qs">
   <li><h3>Lean on the total</h3><div class="picks">${opt('total', 'over', 'Over ' + g.total, 'Points for both sides')}${opt('total', 'under', 'Under ' + g.total, 'Defenses, kickers, the run game')}</div></li>
   <li><h3>Which side of the spread do you like?</h3><div class="picks">${opt('side', g.away, g.away + ' ' + fmtSp(awaySp), g.implied_away + ' implied')}${opt('side', g.home, g.home + ' ' + fmtSp(homeSp), g.implied_home + ' implied')}</div></li>
   <li><h3>Offensive player <span class="sub">(pick up to 3 you like: QB, RB, WR or TE · ${Q.likes.length} of 3)</span></h3>
    <div class="cgrid">${catchers.map(p => `<button type="button" class="cap like" data-like="${esc(p.pid)}" aria-pressed="${Q.likes.includes(p.pid)}"><b>${esc(p.name)}</b><span>${esc(p.pos)} ${esc(p.team)} · ${money(p.flex)}</span>${line(L0, p, 1)}</button>`).join('')}</div></li>
   <li><h3>Any fades in the upper salary tier? <span class="sub">(pick 1 or 2, or none)</span></h3>
    <div class="cgrid">${tier.filter(p => !Q.likes.includes(p.pid)).map(p => `<button type="button" class="cap fade" data-fade="${esc(p.pid)}" aria-pressed="${Q.fades.includes(p.pid)}"><b>${esc(p.name)}</b><span>${esc(p.pos)} ${esc(p.team)} · ${money(p.flex)}</span>${line(L0, p, 1)}</button>`).join('')}
    <button type="button" class="cap nofade" data-nofade="1" aria-pressed="${Q.fadeDone && !Q.fades.length}"><b>No fades</b><span>Play everyone on their merits</span></button></div></li>
   <li><h3>Pick up to 3 captains you'd like to see <span class="sub">(${Q.cpts.length} of 3)</span></h3>
    <div class="cgrid">${pool.map(p => `<button type="button" class="cap" data-pid="${esc(p.pid)}" aria-pressed="${Q.cpts.includes(p.pid)}"><b>${esc(p.name)}</b><span>${esc(p.pos)} ${esc(p.team)} · CPT ${money(p.cpt)}</span>${line(L1, p, 1.5)}</button>`).join('')}</div></li>
   <li><h3>How many different captains do you want in your pool?</h3><div class="picks three">${opt('pool', '1-3', '1 to 3', 'Your picks, plus up to 3 total')}${opt('pool', '3-5', '3 to 5', 'Your picks lead, a few others mixed in')}${opt('pool', '5+', 'More than 5', 'Your picks lead, wide captain spread')}</div></li>
   <li><h3>Kickers and defenses?</h3><div class="picks">${opt('kdst', 'yes', 'I would like to see kickers and defenses in my lineups', 'At least 75% have one, about 25% have two' + (Q.total === 'under' ? ' (more on the under)' : ''))}${opt('kdst', 'no', 'I would like to stick to offensive players mostly', 'Kickers and defenses in 20% or fewer')}</div></li>
   <li><h3>Which team do you want most of your flex players from?</h3><div class="picks three">${opt('flexTeam', g.away, g.away, '3+ of 5 flex; 2-4 builds when your captain is ' + g.home)}${opt('flexTeam', g.home, g.home, '3+ of 5 flex; 2-4 builds when your captain is ' + g.away)}${opt('flexTeam', 'any', 'Indifferent', 'Flex from either team')}</div></li>
   <li><h3>How many lineups do you want?</h3>
    <div class="nrow">${[5, 20, 50, 100, 150].map(k => `<button type="button" class="pick nb" data-k="n" data-v="${k}" aria-pressed="${+Q.n === k}">${k}</button>`).join('')}
    <label class="nin">Or any number, 5 to 150<input id="q-n" type="number" min="5" max="150" inputmode="numeric" value="${esc(Q.n)}"></label></div></li>
  </ol>
  <div class="ctl"><button class="go" id="q-go" type="button"${ready() && (!L1 || L1.st) ? '' : ' disabled'}>${Q.n ? `Build my ${+Q.n} lineups` : 'Build my lineups'}</button>
  <span class="sub" id="q-need">${ready() ? 'Built only from the simulated games where your total and spread picks hit, using the projections on the right. Each player you like is in at least half the lineups, your fades in at most 15%, and your captains lead the captain spot, with the pool size you chose.' + (Q.kdst === 'yes' ? ' At least 75% of lineups have a kicker or defense and ' + (Q.total === 'under' ? '35%' : '25%') + ' have two.' : Q.kdst === 'no' ? ' Kickers and defenses show up in 20% or fewer, where the simulations favor them.' : '') + (Q.flexTeam && Q.flexTeam !== 'any' ? ` Most of the flex comes from ${Q.flexTeam}: 3 or more of 5, and 4 or more (a 2-4 build) when the captain is from the other team.` : '') + (Q.flow === 'grind' ? ' Grind: every lineup has a kicker or defense, or else a running back from each team, and is ranked by its simulated median, not its ceiling.' : '') : `Answer all nine to build (${missing().join(', ')} left).`}</span></div>
  </div><aside class="live" id="q-live">${livePanel(g, L1)}</aside></div>
  <div id="q-said"></div>`;
}
const KEY = `<details class="key" open><summary>Key: how to read these numbers</summary><dl>
  <div><dt><b>22.9</b></dt><dd><b>Median.</b> The middle outcome: half the simulated games score above it, half below. Think of it as a typical game.</dd></div>
  <div><dt><em class="up">+7.9</em></dt><dd><b>Change in median from your picks.</b> How far your answers moved that player compared with the baseline projection (all possible games).</dd></div>
  <div><dt><b>32.7</b></dt><dd><b>Ceiling.</b> A big game: only 1 in 10 simulated games beats it (the 90th percentile).</dd></div>
  <div><dt><em class="dn">−2.1</em></dt><dd><b>Change in ceiling from your picks.</b> How much your answers raised or lowered that big-game outcome.</dd></div>
  <div><dt><span class="sw up"></span><span class="sw dn"></span></dt><dd>Green means your picks help the player, red means they hurt. No number means no real change.</dd></div>
  <div><dt>CPT</dt><dd>Captain cards show captain points: the same numbers × 1.5.</dd></div>
 </dl></details>`;
function livePanel(g, L) {
  if (!L) return `<h3>Your projections</h3><p class="sub">Answer a question and every player's median and ceiling re-forms around the game you expect.</p>${KEY}`;
  const { cs, st } = L;
  if (!st) return `<h3>Your projections</h3><p class="warn">Only ${cs.n} of ${sims.n.toLocaleString()} simulated games match all of these picks. They mostly contradict each other; change one.</p>`;
  const rows = P.filter(p => p.flex && st[p.pid]).map(p => ({ p, y: st[p.pid] })).sort((a, b) => b.y.med - a.y.med);
  const mv = rows.slice().sort((a, b) => (b.y.med - b.p.med) - (a.y.med - a.p.med));
  const chip = r => `<span class="mv">${esc(r.p.name)} ${dl(r.y.med, r.p.med)}</span>`;
  return `<h3>Your projections</h3>
  <p class="sub">${Math.round(cs.share * 100)}% of ${sims.n.toLocaleString()} simulated games match your picks.</p>
  <div class="score"><div><span>${esc(g.away)}</span><b>${f1(cs.awayAvg)}</b><small>Vegas ${f1(g.implied_away)}</small></div><div><span>${esc(g.home)}</span><b>${f1(cs.homeAvg)}</b><small>Vegas ${f1(g.implied_home)}</small></div></div>
  <div class="movers"><div><small>Rising</small>${mv.filter(r => r.y.med - r.p.med > 0.05).slice(0, 3).map(chip).join('') || '<span class="mv sub">None</span>'}</div><div><small>Falling</small>${mv.filter(r => r.y.med - r.p.med < -0.05).reverse().slice(0, 3).map(chip).join('') || '<span class="mv sub">None</span>'}</div></div>
  ${KEY}
  <div class="lt"><table><thead><tr><th>Player</th><th title="Middle outcome in the games that match your picks">Median</th><th title="Change in median from your picks">+/−</th><th title="90th-percentile outcome in the games that match your picks">Ceiling</th><th title="Change in ceiling from your picks">+/−</th></tr></thead><tbody>${rows.map(({ p, y }) => `<tr><td>${esc(p.name)} <span class="sub">${esc(p.pos)}</span></td><td><b>${f1(y.med)}</b></td><td>${dl(y.med, p.med) || '<span class="sub">–</span>'}</td><td>${f1(y.ceil)}</td><td>${dl(y.ceil, p.ceil) || '<span class="sub">–</span>'}</td></tr>`).join('')}</tbody></table></div>
  <p class="sub">+/− compares each number with the baseline projection before your picks.</p>`;
}
const missing = () => [['total', 'total'], ['side', 'spread']].filter(([k]) => !Q[k]).map(([, t]) => t).concat(Q.likes.length ? [] : ['offensive player'])
  .concat(Q.fadeDone ? [] : ['fades'], Q.cpts.length ? [] : ['captains'], Q.pool ? [] : ['captain pool'], Q.kdst ? [] : ['kickers and defenses'], Q.flexTeam ? [] : ['flex team'], Q.n ? [] : ['lineup count']);
const ready = () => !missing().length;
// each team's main quarterback (highest projection) for the shootout definition
function qbs() { const out = []; for (const t of new Set(P.map(p => p.team))) { const q = P.filter(p => p.team === t && p.pos === 'QB').sort((a, b) => b.med - a.med)[0]; if (q) out.push(q.pid); } return out; }
function quickSettings() {
  const S2 = Object.assign(OPT.defaults(), { n: Math.max(5, Math.min(150, +Q.n || 20)), objective: 'sim', randomness: 10, minUnique: 2, maxExpAll: 0.75,
    script: { total: Q.total, side: Q.side, flow: Q.flow, hit: Q.likes.slice(), fades: Q.fades.slice(), qbs: qbs() }, cptOnly: [], cptMax: {}, minExp: {}, maxExp: {}, cptFav: {} });
  // captain pool: how many different captains, with the user's picks leading
  const PL = { '1-3': [1, 3, 1], '3-5': [3, 5, 0.5], '5+': [6, 99, 0.35] }[Q.pool] || [1, 3, 1];
  S2.cptPool = { min: Math.max(PL[0], Q.cpts.length), max: Math.max(PL[1], Q.cpts.length) };
  const favCap = { '3-5': 0.7, '5+': 0.5 }[Q.pool] || 1;
  for (const pid of Q.cpts) S2.cptFav[pid] = Math.min(PL[2] / Q.cpts.length, Q.cpts.length === 1 ? 1 : Q.cpts.length === 2 ? 0.6 : 0.4);
  for (const pid of Q.fades) S2.maxExp[pid] = 0.15;
  if (Q.flexTeam && Q.flexTeam !== 'any') S2.flexTeam = Q.flexTeam;
  if (Q.kdst) S2.kdst = Q.kdst;
  S2.stackRules = true; // Bryan's if/then stacking rules
  if (Q.flow === 'grind') { S2.objective = 'simmed'; S2.grindRule = true; } // floor; K/DST or an RB from each team // "not much of": at most 15% of lineups
  // split captains evenly with a little room: 1 = every lineup, 2 = up to 60% each, 3 = up to 40% each
  for (const pid of Q.cpts) S2.cptMax[pid] = Q.cpts.length === 1 ? 1 : Q.cpts.length === 2 ? 0.6 : 0.4;
  for (const pid of Q.cpts) S2.cptMax[pid] = Math.min(S2.cptMax[pid] ?? 1, favCap);
  for (const pid of Q.cpts) S2.maxExp[pid] = 1; // a chosen captain may appear in any number of lineups
  for (const pid of Q.likes) S2.minExp[pid] = Q.likes.length === 1 ? 0.6 : 0.5;
  return S2;
}
function quick() {
  const S2 = quickSettings();
  $('q-said').innerHTML = `<button class="plain" id="q-tweak" type="button">Fine-tune these lineups in the Optimizer</button>`;
  $('q-tweak').onclick = () => { S = S2; saveS(); renderAdv(); SD.view('adv'); };
  run(S2, $('q-go'));
}
function quickClick(e) {
  const b = e.target.closest('.pick,.cap');
  if (b && b.dataset.nofade) { Q.fades = []; Q.fadeDone = true; }
  else if (b && b.dataset.fade) {
    const pid = b.dataset.fade, i = Q.fades.indexOf(pid);
    if (i >= 0) Q.fades.splice(i, 1); else if (Q.fades.length < 2) Q.fades.push(pid); else return;
    Q.fadeDone = Q.fades.length > 0; Q.cpts = Q.cpts.filter(c => !Q.fades.includes(c));
  }
  else if (b && b.dataset.like) {
    const pid = b.dataset.like, i = Q.likes.indexOf(pid);
    if (i >= 0) Q.likes.splice(i, 1); else if (Q.likes.length < 3) Q.likes.push(pid); else return;
    Q.fades = Q.fades.filter(f => !Q.likes.includes(f));
  }
  else if (b && b.classList.contains('pick')) Q[b.dataset.k] = b.dataset.v;
  else if (b) { const pid = b.dataset.pid, i = Q.cpts.indexOf(pid); if (i >= 0) Q.cpts.splice(i, 1); else if (Q.cpts.length < 3) Q.cpts.push(pid); else return; }
  else if (e.target.id === 'q-go') return quick();
  else return;
  store.set('sd-q-' + SD.game(), Q); renderQuick();
}

// ---------------------------------------------------------------- optimizer (advanced)
const OBJ = [['sim', 'Simulated ceiling (tournaments)'], ['simmed', 'Simulated median (floor)'], ['median', 'Median (cash games)'], ['ceiling', 'Sum of ceilings'], ['blend', 'Blend median and ceiling']];
function renderAdv() {
  if (!S) return;
  const teams = [...new Set(P.map(p => p.team))], g = SD.D().games.find(x => x.game_id === SD.game());
  S.script = Object.assign({ total: '', side: '', flow: '', hit: '' }, S.script || {}); S.cptOnly = S.cptOnly || []; S.cptMax = S.cptMax || {};
  $('a-set').innerHTML = `
  <label>Lineups<input id="o-n" type="number" min="1" max="150" value="${S.n}"></label>
  <label>Optimize for<select id="o-obj">${OBJ.map(([v, t]) => `<option value="${v}"${S.objective === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
  <label${S.objective === 'blend' ? '' : ' hidden'} id="o-bl-w">Ceiling weight %<input id="o-bl" type="number" min="0" max="100" value="${Math.round(S.blend * 100)}"></label>
  <label>Randomness %<input id="o-rnd" type="number" min="0" max="50" value="${S.randomness}"></label>
  <label>Min unique players<input id="o-uni" type="number" min="1" max="6" value="${S.minUnique}"></label>
  <label>Max exposure %<input id="o-exp" type="number" min="1" max="100" value="${Math.round(S.maxExpAll * 100)}"></label>
  <label>Min salary<input id="o-mins" type="number" min="0" max="50000" step="100" value="${S.minSal}"></label>
  <label>Max salary<input id="o-maxs" type="number" min="0" max="50000" step="100" value="${S.maxSal}"></label>
  <label>Max from one team<select id="o-mpt">${[3, 4, 5].map(k => `<option${S.maxPerTeam === k ? ' selected' : ''}>${k}</option>`).join('')}</select></label>
  <fieldset><legend>Captain can be</legend>${Object.keys(S.cptPos).map(k => `<label class="ck"><input type="checkbox" data-cpos="${k}"${S.cptPos[k] ? ' checked' : ''}>${k}</label>`).join('')}</fieldset>
  <fieldset><legend>Rules</legend>
   <label class="ck"><input type="checkbox" id="o-qbs"${S.qbStack ? ' checked' : ''}>Captain QB needs one of his pass catchers</label>
   <label class="ck"><input type="checkbox" id="o-dst"${S.noOppDst ? ' checked' : ''}>No defense against the captain</label>
   <label class="ck"><input type="checkbox" id="o-stk"${S.stackRules ? ' checked' : ''}>Stacking rules (QB, pass-catcher and RB captains)</label>
   <label class="ck"><input type="checkbox" id="o-grd"${S.grindRule ? ' checked' : ''}>Kicker or defense, or else an RB from each team</label>
  </fieldset>
  <fieldset><legend>Game script</legend>
   <label>Total<select id="o-tot"><option value="">Any</option><option value="over"${S.script.total === 'over' ? ' selected' : ''}>Over ${g.total}</option><option value="under"${S.script.total === 'under' ? ' selected' : ''}>Under ${g.total}</option></select></label>
   <label>Game flow<select id="o-flow"><option value="">Any</option><option value="shootout"${S.script.flow === 'shootout' ? ' selected' : ''}>Shootout</option><option value="grind"${S.script.flow === 'grind' ? ' selected' : ''}>Grind</option></select></label>
   <label>Big game from<select id="o-hit"><option value="">Anyone</option>${P.filter(p => p.flex && p.pos !== 'DST' && p.pos !== 'K').sort((a, b) => b.flex - a.flex).map(p => `<option value="${esc(p.pid)}"${S.script.hit === p.pid ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
   <label>Covers the spread<select id="o-side"><option value="">Any</option>${[g.away, g.home].map(t => `<option${S.script.side === t ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
  </fieldset>
  ${S.cptOnly.length ? `<fieldset><legend>Captain pool</legend><div>${S.cptOnly.map(pid => esc((P.find(p => p.pid === pid) || {}).name || pid)).join(', ')}</div><button type="button" class="plain" id="o-cclr">Allow any captain</button></fieldset>` : ''}
  <fieldset class="wide"><legend>Team rules</legend>
   <div id="o-groups">${S.groups.map((g, i) => `<span class="chip">${esc(g.min != null ? 'At least ' + g.min : 'At most ' + g.max)} ${g.team ? 'from ' + esc(g.team) : ''}${g.pos ? ' ' + esc(g.pos.join('/')) : ''} <button type="button" data-delg="${i}" aria-label="Remove rule">×</button></span>`).join('') || '<span class="sub">None</span>'}</div>
   <div class="row"><select id="g-kind"><option value="min">At least</option><option value="max">At most</option></select>
   <select id="g-k">${[1, 2, 3, 4, 5].map(k => `<option${k === 3 ? ' selected' : ''}>${k}</option>`).join('')}</select>
   <select id="g-team">${teams.map(t => `<option>${esc(t)}</option>`).join('')}</select>
   <select id="g-pos"><option value="">any position</option><option>QB</option><option>RB</option><option>WR</option><option value="WR,TE">WR/TE</option><option value="QB,WR,TE">QB/WR/TE</option><option>TE</option></select>
   <button class="plain" type="button" id="g-add">Add rule</button></div>
  </fieldset>`;
  $('a-pool').innerHTML = `<thead><tr><th>Player</th><th>Pos</th><th>Team</th><th>Flex $</th><th>CPT $</th><th>Median</th><th>Ceiling</th><th>My proj</th><th>Lock</th><th>Out</th><th>Min %</th><th>Max %</th><th>Exp</th></tr></thead><tbody>` +
    P.filter(p => p.flex).sort((a, b) => b.flex - a.flex).map(p => `<tr data-pid="${esc(p.pid)}"><td>${esc(p.name)}${p.status && p.status !== 'None' ? ` <span class="st">${esc(p.status)}</span>` : ''}</td><td>${esc(p.pos)}</td><td>${esc(p.team)}</td><td>${money(p.flex)}</td><td>${money(p.cpt)}</td><td class="n">${f1(p.med)}</td><td class="ceil">${f1(p.ceil)}</td>
    <td><input class="sm" data-f="proj" type="number" step="0.1" value="${S.proj[p.pid] ?? ''}" aria-label="Custom projection for ${esc(p.name)}"></td>
    <td><select data-f="lock" aria-label="Lock ${esc(p.name)}">${[['', '—'], ['any', 'Any'], ['cpt', 'CPT'], ['flex', 'FLEX']].map(([v, t]) => `<option value="${v}"${(S.locks[p.pid] || '') === v ? ' selected' : ''}>${t}</option>`).join('')}</select></td>
    <td><input type="checkbox" data-f="excl"${S.excl[p.pid] ? ' checked' : ''} aria-label="Exclude ${esc(p.name)}"></td>
    <td><input class="sm" data-f="min" type="number" min="0" max="100" value="${S.minExp[p.pid] != null ? Math.round(S.minExp[p.pid] * 100) : ''}" aria-label="Min exposure ${esc(p.name)}"></td>
    <td><input class="sm" data-f="max" type="number" min="0" max="100" value="${S.maxExp[p.pid] != null ? Math.round(S.maxExp[p.pid] * 100) : ''}" aria-label="Max exposure ${esc(p.name)}"></td><td class="ex"></td></tr>`).join('') + '</tbody>';
}
function readAdv(e) {
  const t = e.target, v = t.value;
  const num = (x, d) => x === '' || isNaN(+x) ? d : +x;
  const map = { 'o-n': () => S.n = Math.max(1, Math.min(150, num(v, 20))), 'o-obj': () => { S.objective = v; $('o-bl-w').hidden = v !== 'blend'; },
    'o-bl': () => S.blend = num(v, 50) / 100, 'o-rnd': () => S.randomness = num(v, 0), 'o-uni': () => S.minUnique = num(v, 1),
    'o-exp': () => S.maxExpAll = num(v, 100) / 100, 'o-mins': () => S.minSal = num(v, 0), 'o-maxs': () => S.maxSal = num(v, 50000),
    'o-mpt': () => S.maxPerTeam = +v, 'o-tot': () => S.script.total = v, 'o-side': () => S.script.side = v, 'o-flow': () => { S.script.flow = v; S.script.qbs = qbs(); }, 'o-hit': () => S.script.hit = v, 'o-qbs': () => S.qbStack = t.checked, 'o-grd': () => S.grindRule = t.checked, 'o-stk': () => S.stackRules = t.checked, 'o-dst': () => S.noOppDst = t.checked };
  if (map[t.id]) map[t.id]();
  else if (t.dataset.cpos) S.cptPos[t.dataset.cpos] = t.checked;
  else if (t.dataset.f) {
    const pid = t.closest('tr').dataset.pid, f = t.dataset.f;
    const set = (o, val) => { if (val === '' || val == null || val === false) delete o[pid]; else o[pid] = val; };
    if (f === 'proj') set(S.proj, v === '' ? '' : +v);
    if (f === 'lock') { if (v === 'cpt') for (const k in S.locks) if (S.locks[k] === 'cpt') delete S.locks[k]; set(S.locks, v); if (v === 'cpt') renderAdv(); }
    if (f === 'excl') set(S.excl, t.checked);
    if (f === 'min') set(S.minExp, v === '' ? '' : num(v, 0) / 100);
    if (f === 'max') set(S.maxExp, v === '' ? '' : num(v, 100) / 100);
  }
  saveS();
}

function init() {
  $('a-set').addEventListener('change', readAdv); $('a-pool').addEventListener('change', readAdv);
  $('a-set').addEventListener('click', e => {
    const d = e.target.closest('[data-delg]');
    if (d) { S.groups.splice(+d.dataset.delg, 1); saveS(); renderAdv(); }
    if (e.target.id === 'o-cclr') { S.cptOnly = []; S.cptMax = {}; saveS(); renderAdv(); }
    if (e.target.id === 'g-add') {
      const k = +$('g-k').value, kind = $('g-kind').value, pos = $('g-pos').value;
      S.groups.push({ team: $('g-team').value, [kind]: k, ...(pos ? { pos: pos.split(',') } : {}) }); saveS(); renderAdv();
    }
  });
  $('a-go').onclick = () => run(S, $('a-go'));
  $('a-reset').onclick = () => { S = OPT.defaults(); saveS(); renderAdv(); $('results').innerHTML = ''; };
  $('q-body').addEventListener('click', quickClick);
  $('q-body').addEventListener('change', e => {
    if (e.target.id !== 'q-n') return;
    const v = Math.round(+e.target.value);
    Q.n = v >= 5 && v <= 150 ? String(v) : ''; store.set('sd-q-' + SD.game(), Q); renderQuick();
  });
}
window.OPTUI = { init, onGame, refresh: () => { gameNow = ''; onGame(); } };
})();
