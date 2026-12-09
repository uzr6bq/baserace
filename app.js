import { makeSync, newId, PURGE_DAYS } from './sync.js';
import { deriveRace, teamForBase, fmt, resultRows, toCsv, csvLines, CSV_HEAD, localDate, parseDay, BASES } from './race.js';

const cfg = window.BASERACE_CONFIG || {};
const sync = makeSync(cfg);
const $app = document.getElementById('app');

const ROLES = {
  home: { base: 0, label: 'Home plate judge' },
  second: { base: 1, label: '2nd base judge' },
  both: { base: 'both', label: 'Solo coach · both bases' },
  board: { base: null, label: 'Scoreboard only' },
};

const S = {
  screen: 'home',      // home | setup | join | role | race | past
  code: null,
  role: null,
  events: [],
  race: null,
  sheet: null,          // open bottom sheet name
  editing: false,
  lastTap: {},         // per team, to ignore accidental double taps
  savedHeats: new Set(),
};

// ---------- helpers ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem(k, JSON.stringify(v)); },
};
function buzz(ms = 40) { try { navigator.vibrate && navigator.vibrate(ms); } catch {} }
function makeCode() {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = '';
  const r = crypto.getRandomValues(new Uint8Array(4));
  for (const b of r) s += A[b % A.length];
  return s;
}
function raceLink(code, role) {
  const u = new URL(location.href);
  u.search = '';
  u.hash = '';
  u.searchParams.set('race', code);
  if (role) u.searchParams.set('role', role);
  return u.toString();
}
function rememberRace(code, title) {
  const list = store.get('br_recent', []).filter((r) => r.code !== code);
  list.unshift({ code, title, at: Date.now() });
  store.set('br_recent', list.slice(0, 8));
}
function toast(msg) {
  const t = h('div', { class: 'toast' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 2200);
}

// ---------- wake lock (keep screen on during a race) ----------
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && 'wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.screen === 'race') keepAwake(true);
});

// ---------- race state ----------
function recompute() {
  S.race = deriveRace(S.events, sync.now());
}
function onEvents(evs) {
  let changed = false;
  const ids = new Set(S.events.map((e) => e.id));
  for (const e of evs) if (e && !ids.has(e.id)) { S.events.push(e); ids.add(e.id); changed = true; }
  if (!changed) return;
  recompute();
  maybeSaveResults();
  if (S.screen === 'race' || S.screen === 'role') render();
}
function send(ev) {
  ev.id = ev.id || newId();
  ev.t = ev.t || sync.now();
  ev.by = S.role || 'unknown';
  return sync.send(ev);
}
function maybeSaveResults() {
  // When a heat is finished, the home plate judge (or scoreboard on a single
  // phone) stores one row per runner for history. Duplicates are ignored.
  const heat = S.race && S.race.current;
  if (!heat || heat.phase !== 'finished' || S.savedHeats.has(heat.id)) return;
  if (S.role === 'second' && sync.kind === 'supabase') {
    // Let the home judge write it; 2nd base writes too if it is a while later.
    setTimeout(() => sync.saveResults(resultRows(S.code, heat)), 5000);
  } else {
    sync.saveResults(resultRows(S.code, heat));
  }
  S.savedHeats.add(heat.id);
}

async function openRace(code, role) {
  S.code = code;
  S.events = [];
  S.race = null;
  history.replaceState(null, '', raceLink(code, role || undefined));
  sync.onStatus = () => renderStatus();
  await sync.open(code, onEvents);
  recompute();
  S.role = role || store.get('br_role_' + code, null);
  S.screen = S.role ? 'race' : 'role';
  if (S.race.setup) rememberRace(code, S.race.setup.title);
  render();
}

// ---------- ticker for live clocks ----------
setInterval(() => {
  if (S.screen !== 'race' || !S.race) return;
  const before = S.race.current && S.race.current.phase;
  recompute();
  const heat = S.race.current;
  if (heat && heat.phase !== before) { render(); return; }
  for (const el of document.querySelectorAll('[data-clock]')) {
    el.textContent = clockText(el.dataset.clock);
  }
}, 50);

function clockText(key) {
  const heat = S.race.current;
  if (!heat || !heat.ready) return '';
  if (key === 'trial') {
    const t = heat.teams[0];
    if (t.current) return fmt(t.current.live);
    const last = heat.lastAction && heat.lastAction.type === 'safe' ? t.runners[heat.lastAction.runner] : null;
    return last && last.split != null ? fmt(last.split) : '0:00.00';
  }
  if (key === 'race') {
    if (heat.phase === 'countdown') return String(Math.ceil(heat.countdown / 1000));
    const ends = heat.teams.map((t) => t.elapsed || 0);
    return fmt(Math.max(...ends));
  }
  const [kind, ti] = key.split(':');
  const t = heat.teams[+ti];
  if (kind === 'runner') return t.current ? fmt(t.current.live) : '';
  if (kind === 'team') return fmt(t.elapsed);
  return '';
}

// ---------- screens ----------
function render() {
  $app.replaceChildren();
  const view = { about: viewAbout, home: viewHome, setup: viewSetup, join: viewJoin, role: viewRole, race: viewRace, past: viewPast }[S.screen]();
  $app.append(view);
  if (S.sheet) $app.append(viewSheet());
  keepAwake(S.screen === 'race');
}

function header(title, back) {
  return h('header', { class: 'bar' },
    back ? h('button', { class: 'icon', 'aria-label': 'Back', onclick: back }, '‹') : h('span', { class: 'logo' }, '⚾'),
    h('h1', {}, title),
    S.code ? h('span', { class: 'status', id: 'status' }) : null,
  );
}
function renderStatus() {
  const el = document.getElementById('status');
  if (!el) return;
  const s = sync.status;
  el.className = 'status ' + s;
  el.textContent = s === 'online' ? 'Live' : s === 'local' ? 'This phone' : 'Reconnecting…';
}

function viewHome() {
  const recentBox = h('section', { class: 'recent' });
  const drawRecent = (list) => {
    const rows = list.slice(0, 3);
    recentBox.replaceChildren(...(rows.length ? [h('h2', {}, 'Recent races'),
      ...rows.map((r) => h('button', { class: 'row', onclick: () => openRace(r.code) },
        h('b', {}, r.code), h('span', {}, r.label || r.title || ''),
        h('small', {}, r.day ? parseDay(r.day).toLocaleDateString() : new Date(r.at).toLocaleDateString())))] : []));
  };
  drawRecent(store.get('br_recent', []));
  // Check the shared list so races deleted (or purged) on any phone drop off here too.
  sync.listRaces().then((all) => {
    const byCode = new Map(all.map((r) => [r.code, r]));
    const kept = store.get('br_recent', []).filter((r) => byCode.has(r.code) && !byCode.get(r.code).deleted)
      .map((r) => {
        const x = byCode.get(r.code);
        return { ...r, label: raceLabel(x.setup), day: (x.setup && x.setup.raceDate) || null };
      });
    store.set('br_recent', kept.map(({ code, title, at }) => ({ code, title, at })));
    if (S.screen === 'home') drawRecent(kept);
  }).catch(() => {});
  return h('main', { class: 'screen home' },
    h('div', { class: 'hero' },
      h('div', { class: 'diamond' }, '⚾'),
      h('h1', {}, 'BaseRace'),
      h('p', {}, 'Two teams. One starts at home, one at 2nd. First team to get everyone around wins.'),
    ),
    h('button', { class: 'big primary', onclick: () => { S.editing = false; S.screen = 'setup'; render(); } }, 'New race'),
    h('button', { class: 'big', onclick: () => { S.screen = 'join'; render(); } }, 'Join a race'),
    h('button', { class: 'big ghost', onclick: () => { S.screen = 'past'; render(); } }, 'Past races & CSV downloads'),
    sync.kind === 'local' ? h('p', { class: 'note warn' },
      'Live sharing is not set up yet, so races stay on this phone. Add your Supabase keys to config.js to share between phones.') : null,
    recentBox,
    h('footer', { class: 'foot' },
      h('button', { class: 'linkish', onclick: () => { S.screen = 'about'; render(); } }, 'About BaseRace')),
  );
}

const CONTACT_EMAIL = 'andrew@peachtreebaseball.com';
function viewAbout() {
  return h('main', { class: 'screen about' },
    header('About', () => { S.screen = 'home'; render(); }),
    h('div', { class: 'hero' }, h('div', { class: 'diamond' }, '⚾'), h('h1', {}, 'BaseRace')),
    h('p', {}, 'BaseRace was made by Andrew for kids’ baseball teams with a competitive spirit who want to see their progress all season long.'),
    h('p', {}, 'If you have any questions, comments or suggestions, reach out to me at:'),
    h('a', { class: 'big primary mail', href: 'mailto:' + CONTACT_EMAIL + '?subject=BaseRace' }, CONTACT_EMAIL),
    h('a', { class: 'big ghost mail', href: 'https://peachtreebaseball.com', target: '_blank', rel: 'noopener' }, 'Visit peachtreebaseball.com'),
  );
}

function viewSetup() {
  const prev = S.editing && S.race && S.race.setup;
  const last = store.get('br_last_setup', null);
  const src = JSON.parse(JSON.stringify(prev || last || {
    title: '',
    teams: [{ name: 'Bananas', players: [] }, { name: 'Unicorns', players: [] }],
  }));
  while (src.teams.length < 2) src.teams.push({ name: 'Unicorns', players: [] });
  let mode = S.editing ? (prev.mode || 'race') : (S.newMode || 'race');
  const title = h('input', { type: 'text', placeholder: 'e.g. Rookie Phillies practice', value: src.title || '' });
  const raceDate = h('input', { type: 'date', value: (prev && prev.raceDate) || localDate(Date.now()) });
  const teamInputs = src.teams.map((t, i) => {
    const name = h('input', { type: 'text', value: t.name || '', placeholder: i === 0 ? 'Bananas' : 'Unicorns' });
    const players = h('textarea', { rows: 7, placeholder: 'One player per line, in running order' });
    players.value = (t.players || []).join('\n');
    const count = h('small', {}, '');
    const upd = () => { const n = players.value.split('\n').filter((x) => x.trim()).length; count.textContent = n + ' players'; };
    players.addEventListener('input', upd); upd();
    const shuffle = h('button', { class: 'small', type: 'button', onclick: () => {
      const arr = players.value.split('\n').filter((x) => x.trim());
      for (let k = arr.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [arr[k], arr[j]] = [arr[j], arr[k]]; }
      players.value = arr.join('\n');
    } }, 'Shuffle order');
    const legend = h('legend', {}, '');
    return { name, players, legend, el: h('fieldset', { class: 'team t' + i },
      legend,
      h('label', {}, 'Team name', name),
      h('label', {}, 'Players ', count, players),
      shuffle,
    ) };
  });
  const modeBtns = ['race', 'trial'].map((m) => h('button', { type: 'button', class: 'seg', onclick: () => { mode = m; applyMode(); } },
    m === 'race' ? 'Team race' : 'Single player'));
  const modeHelp = h('p', { class: 'note' });
  const tip = h('p', { class: 'note' }, 'Tip: if the teams are uneven, list a player twice so both teams run the same number of laps.');
  const applyMode = () => {
    modeBtns.forEach((b, i) => b.classList.toggle('on', (i === 0) === (mode === 'race')));
    teamInputs[1].el.style.display = mode === 'race' ? '' : 'none';
    tip.style.display = mode === 'race' ? '' : 'none';
    teamInputs[0].legend.textContent = mode === 'race' ? `Team 1 · starts at ${BASES[0]}` : 'Team · each kid runs alone from home plate';
    teamInputs[1].legend.textContent = `Team 2 · starts at ${BASES[1]}`;
    modeHelp.textContent = mode === 'race'
      ? 'Two teams race at once: one from home plate, one from 2nd base.'
      : 'One team. Each kid runs all the way around alone and gets ranked by time.';
    if (btn) btn.textContent = S.editing ? 'Save teams' : mode === 'race' ? 'Create race' : 'Start time trial';
  };
  const err = h('p', { class: 'error' });
  const save = async () => {
    const teams = teamInputs.slice(0, mode === 'race' ? 2 : 1).map((t, i) => ({
      name: t.name.value.trim() || (i === 0 ? 'Team 1' : 'Team 2'),
      players: t.players.value.split('\n').map((x) => x.trim()).filter(Boolean),
    }));
    if (teams.some((t) => t.players.length === 0)) { err.textContent = 'Each team needs at least one player.'; return; }
    const setup = { type: 'setup', mode, title: title.value.trim(), raceDate: raceDate.value || localDate(Date.now()), teams };
    // Remember the teams for next time (keep team 2 even when running a time trial).
    const keep = teamInputs.map((t, i) => teams[i] || { name: t.name.value.trim(), players: t.players.value.split('\n').map((x) => x.trim()).filter(Boolean) });
    store.set('br_last_setup', { title: setup.title, teams: keep });
    S.newMode = mode;
    if (S.editing && S.code) {
      await send(setup);
      S.editing = false; S.screen = 'race'; render();
      return;
    }
    btn.disabled = true; btn.textContent = 'Creating…';
    try {
      let code = makeCode();
      for (let i = 0; i < 5 && await sync.exists(code); i++) code = makeCode();
      await openRace(code, 'home');
      store.set('br_role_' + code, 'home');
      await send(setup);
      rememberRace(code, setup.title);
      S.sheet = mode === 'race' ? 'share' : null;
      render();
    } catch (e) {
      console.error(e);
      err.textContent = 'Could not create the race. Check the connection and try again.';
      btn.disabled = false; btn.textContent = 'Create race';
    }
  };
  const btn = h('button', { class: 'big primary', onclick: save }, S.editing ? 'Save teams' : 'Create race');
  setTimeout(applyMode);
  return h('main', { class: 'screen setup' },
    header(S.editing ? 'Edit teams' : 'New race', () => { S.screen = S.editing ? 'race' : 'home'; S.editing = false; render(); }),
    S.editing ? null : h('div', { class: 'segs' }, ...modeBtns),
    S.editing ? null : modeHelp,
    h('label', {}, 'Race name (optional)', title),
    h('label', {}, 'Race date', raceDate),
    ...teamInputs.map((t) => t.el),
    tip,
    err, btn,
  );
}

function viewJoin() {
  const inp = h('input', { type: 'text', class: 'code-input', maxlength: 4, placeholder: 'ABCD', autocapitalize: 'characters', autocomplete: 'off' });
  const err = h('p', { class: 'error' });
  const go = async () => {
    const code = inp.value.trim().toUpperCase();
    if (code.length !== 4) { err.textContent = 'Race codes have 4 letters.'; return; }
    try {
      if (!(await sync.exists(code))) { err.textContent = 'No race with that code yet.'; return; }
      await openRace(code);
    } catch (e) { err.textContent = 'Could not reach the race. Check the connection.'; }
  };
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  setTimeout(() => inp.focus(), 50);
  return h('main', { class: 'screen join' },
    header('Join a race', () => { S.screen = 'home'; render(); }),
    h('p', {}, 'Enter the 4-letter code from the other parent’s phone.'),
    inp, err,
    h('button', { class: 'big primary', onclick: go }, 'Join'),
  );
}

function viewRole() {
  const setup = S.race && S.race.setup;
  const heat = S.race && S.race.current;
  const pick = (role) => { S.role = role; store.set('br_role_' + S.code, role); S.screen = 'race'; S.sheet = null; render(); };
  const desc = (base) => {
    if (!heat || !heat.ready) return '';
    const t = teamForBase(heat, base);
    return `You tap when each ${t.name} runner gets back to ${BASES[base]}.`;
  };
  if (setup && setup.mode === 'trial') {
    return h('main', { class: 'screen role' },
      header('Time trial ' + S.code, () => { S.screen = 'home'; render(); }),
      h('p', { class: 'matchup' }, setup.teams[0].name, h('span', {}, ' · single player')),
      h('button', { class: 'big primary', onclick: () => pick('home') }, 'Run the stopwatch'),
      h('button', { class: 'big ghost', onclick: () => pick('board') }, 'Just watch the leaderboard'),
    );
  }
  return h('main', { class: 'screen role' },
    header('Race ' + S.code, () => { S.screen = 'home'; render(); }),
    setup ? h('p', { class: 'matchup' }, setup.teams[0].name, h('span', {}, ' vs '), setup.teams[1].name) : h('p', {}, 'Waiting for the race to load…'),
    h('h2', {}, 'Where are you standing?'),
    h('button', { class: 'big role-btn', onclick: () => pick('home') }, h('b', {}, 'Home plate'), h('small', {}, desc(0))),
    h('button', { class: 'big role-btn', onclick: () => pick('second') }, h('b', {}, '2nd base'), h('small', {}, desc(1))),
    h('button', { class: 'big role-btn', onclick: () => pick('both') }, h('b', {}, 'Both bases (solo coach)'),
      h('small', {}, 'One phone, a SAFE button for each team.')),
    h('button', { class: 'big ghost', onclick: () => pick('board') }, 'Just watch the scoreboard'),
  );
}

function viewRace() {
  const heat = S.race && S.race.current;
  const main = h('main', { class: 'screen race' });
  const role = ROLES[S.role] || ROLES.board;
  main.append(h('header', { class: 'bar' },
    h('button', { class: 'icon', 'aria-label': 'Menu', onclick: () => { S.sheet = 'menu'; render(); } }, '☰'),
    h('h1', {}, h('span', { class: 'code' }, S.code),
      h('small', {}, heat && heat.mode === 'trial' ? (S.role === 'board' ? 'Time trial · watching' : 'Time trial · stopwatch') : role.label)),
    h('span', { class: 'status', id: 'status' }),
  ));
  setTimeout(renderStatus);
  if (!heat || !heat.ready) {
    main.append(h('p', { class: 'note' }, 'Waiting for teams… The phone that created the race sets them up.'));
    return main;
  }

  if (heat.mode === 'trial') return viewTrial(main, heat);
  main.append(h('div', { class: 'clock ' + heat.phase, dataset: { clock: 'race' } }, clockText('race')));
  if (S.race.heats.length > 1) main.append(h('p', { class: 'heatno' }, `Heat ${S.race.heats.length}`));

  if (heat.phase === 'setup') {
    main.append(h('div', { class: 'lineup' }, ...heat.teams.map(teamLineup)));
    main.append(h('button', { class: 'big go', onclick: () => {
      buzz(60);
      send({ type: 'start', goAt: sync.now() + 3000 });
    } }, 'Start race'));
    main.append(h('p', { class: 'note' }, 'Starts after a 3-second countdown on both phones. Either judge can start it.'));
    main.append(h('button', { class: 'big ghost', onclick: () => { S.editing = true; S.screen = 'setup'; render(); } }, 'Edit teams'));
    return main;
  }

  if (heat.winner != null) main.append(winnerBanner(heat));

  const myBase = role.base;
  if (myBase === 'both') {
    // One coach judging both bases: a SAFE button for each team.
    [0, 1].map((b) => teamForBase(heat, b)).forEach((t) => main.append(judgeCard(heat, t, t.startBase, true)));
  } else if (myBase != null) {
    const mine = teamForBase(heat, myBase);
    const other = heat.teams.find((t) => t !== mine);
    main.append(judgeCard(heat, mine, myBase));
    main.append(miniCard(other));
  } else {
    heat.teams.forEach((t) => main.append(miniCard(t, true)));
  }

  main.append(h('section', { class: 'splits' }, h('h2', {}, 'Splits'), ...heat.teams.map(splitTable)));
  if (heat.phase === 'finished') {
    main.append(h('button', { class: 'big primary', onclick: () => { S.sheet = 'rematch'; render(); } }, 'Rematch'));
  }
  return main;
}

function viewTrial(main, heat) {
  const t = heat.teams[0];
  const canTap = S.role !== 'board';
  if (S.race.heats.length > 1) main.append(h('p', { class: 'heatno' }, `Round ${S.race.heats.length}`));
  main.append(h('div', { class: 'clock' + (t.current ? '' : ' idle'), dataset: { clock: 'trial' } }, clockText('trial')));
  const card = h('section', { class: 'judge t0' });
  // Coach can pick who runs next; default is the next kid in list order.
  let next = t.runners.find((r) => r.index === S.trialNext && r.state === 'waiting') || t.next;
  if (t.current) {
    const r = t.current;
    card.append(
      h('p', { class: 'runner' }, h('small', {}, 'Running'), h('b', {}, r.name)),
      canTap ? h('button', { class: 'cross', onpointerdown: (e) => { e.preventDefault(); trialTap('safe', r.index); } },
        h('span', {}, 'SAFE at home'), h('small', {}, `Stop ${r.name}’s time`)) : null,
      canTap ? h('button', { class: 'small ghost undo', onclick: () => {
        const goEv = heat.lastAction && heat.lastAction.type === 'go' && heat.lastAction.runner === r.index ? heat.lastAction : null;
        if (goEv) { send({ type: 'undo', target: goEv.id }); toast(`Cancelled ${r.name}’s run`); }
      } }, '✕ False start, cancel this run') : null,
    );
  } else if (next) {
    card.append(
      h('p', { class: 'runner' }, h('small', {}, 'Up next'), h('b', {}, next.name)),
      canTap ? h('button', { class: 'cross go-btn', onpointerdown: (e) => { e.preventDefault(); trialTap('go', next.index); } },
        h('span', {}, 'GO!'), h('small', {}, `Start ${next.name}’s time`)) : null,
    );
  } else {
    card.append(h('p', { class: 'alldone' }, 'Everyone has run!'));
  }
  if (canTap && heat.lastAction && !t.current && heat.lastAction.type === 'safe') {
    const r = t.runners[heat.lastAction.runner];
    card.append(h('button', { class: 'small ghost undo', onclick: () => {
      send({ type: 'undo', target: heat.lastAction.id }); toast(`${r.name}’s clock is running again`);
    } }, `↶ Undo ${r.name}’s finish (${fmt(r.split)})`));
  }
  main.append(card);

  // Leaderboard
  const medal = (k) => (k === 1 ? '🥇' : k === 2 ? '🥈' : k === 3 ? '🥉' : k);
  main.append(h('section', { class: 'splits' },
    h('h2', {}, 'Leaderboard'),
    heat.ranked.length ? h('table', {},
      h('tbody', {}, ...heat.ranked.map((r) => h('tr', { class: r.rank === 1 ? 'best' : '' },
        h('td', {}, medal(r.rank)), h('td', {}, r.name), h('td', {}, fmt(r.split))))),
      h('tfoot', {}, h('tr', {}, h('td', {}), h('td', {}, 'Average'), h('td', {}, fmt(t.avg))))) : h('p', { class: 'note' }, 'No times yet.'),
  ));
  const waiting = t.runners.filter((r) => r.state === 'waiting');
  if (waiting.length) {
    main.append(h('section', { class: 'splits' },
      h('h2', {}, `Still to run (${waiting.length})`),
      h('div', { class: 'recent' }, ...waiting.map((r) => h('button', {
        class: 'row' + (next && r.index === next.index ? ' picked' : ''),
        disabled: !canTap || !!t.current,
        onclick: () => { S.trialNext = r.index; render(); },
      }, h('span', {}, r.name), h('small', {}, next && r.index === next.index ? 'up next' : 'tap to run next'))))));
  }
  if (heat.phase === 'finished' && canTap) {
    main.append(h('button', { class: 'big primary', onclick: () => { S.sheet = 'rematch'; render(); } }, 'New round'));
  }
  return main;
}

function trialTap(type, runner) {
  const now = sync.now();
  if (now - (S.lastTap.trial || 0) < 700) return;   // ignore double taps
  S.lastTap.trial = now;
  buzz(type === 'go' ? 80 : 50);
  if (type === 'go') S.trialNext = null;
  send({ type, runner, at: now, t: now });
}

function teamLineup(t) {
  return h('div', { class: 'lineup-team t' + t.index },
    h('h3', {}, t.name), h('small', {}, 'starts at ' + t.baseName),
    h('ol', {}, ...t.runners.map((r) => h('li', {}, r.name))));
}

function judgeCard(heat, t, base, compact) {
  const card = h('section', { class: 'judge t' + t.index + (compact ? ' compact' : '') });
  card.append(h('div', { class: 'judge-head' }, h('h2', {}, t.name), h('span', {}, `${t.doneCount} of ${t.runners.length} home`)));
  if (heat.phase === 'countdown') {
    card.append(h('p', { class: 'up' }, 'First runner: ', h('b', {}, t.runners[0].name)));
    return card;
  }
  if (t.finished) {
    card.append(h('p', { class: 'alldone' }, 'Everyone is around!'), h('p', { class: 'total' }, 'Team time ', h('b', {}, fmt(t.total))));
  } else if (t.current) {
    const r = t.current;
    card.append(
      h('p', { class: 'runner' }, h('small', {}, `Runner ${r.order}`), h('b', {}, r.name)),
      h('p', { class: 'runner-clock', dataset: { clock: 'runner:' + t.index } }, fmt(r.live)),
      h('button', { class: 'cross', onpointerdown: (e) => { e.preventDefault(); tapCross(t); } },
        h('span', {}, 'SAFE at ' + (base === 0 ? 'home' : '2nd')), h('small', {}, r.name + ' crossed')),
      h('p', { class: 'up' }, t.next ? ['Up next: ', h('b', {}, t.next.name)] : 'Last runner!'),
    );
  }
  if (t.lastCross && heat.phase !== 'finished') {
    const lastRunner = t.runners.find((r) => r.crossId === t.lastCross.id);
    card.append(h('button', { class: 'small ghost undo', onclick: () => {
      send({ type: 'undo', target: t.lastCross.id });
      toast('Undid ' + (lastRunner ? lastRunner.name : 'last tap'));
    } }, '↶ Undo ' + (lastRunner ? lastRunner.name + ' ' + fmt(lastRunner.split) : 'last tap')));
  }
  return card;
}

function tapCross(t) {
  const now = sync.now();
  if (now - (S.lastTap[t.index] || 0) < 700) return;   // ignore double taps
  S.lastTap[t.index] = now;
  buzz(50);
  send({ type: 'cross', team: t.index, at: now, t: now });
}

function miniCard(t, big) {
  return h('section', { class: 'mini t' + t.index + (big ? ' wide' : '') },
    h('div', {}, h('b', {}, t.name), h('small', {}, ` from ${t.baseName}`)),
    h('div', {}, t.finished ? 'All around · ' + fmt(t.total)
      : t.current ? [`Runner ${t.current.order}/${t.runners.length}: `, h('b', {}, t.current.name), ' ', h('span', { dataset: { clock: 'runner:' + t.index } }, fmt(t.current.live))]
        : `${t.doneCount}/${t.runners.length}`),
    h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill', style: `width:${(100 * t.doneCount / Math.max(1, t.runners.length)).toFixed(0)}%` })),
  );
}

function winnerBanner(heat) {
  if (heat.winner === 'tie') return h('div', { class: 'winner' }, 'It’s a tie!');
  const w = heat.teams[heat.winner];
  const l = heat.teams[1 - heat.winner];
  return h('div', { class: 'winner t' + w.index },
    h('div', { class: 'trophy' }, '🏆'),
    h('b', {}, w.name + ' win!'),
    h('small', {}, l.total != null
      ? `${fmt(w.total)} vs ${fmt(l.total)} · by ${((l.total - w.total) / 1000).toFixed(2)}s`
      : `All around in ${fmt(w.total)} · ${l.name} still running`));
}

function splitTable(t) {
  const best = t.best;
  return h('div', { class: 'split-team t' + t.index },
    h('h3', {}, t.name, h('small', {}, t.total != null ? ' · total ' + fmt(t.total) : '')),
    h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Player'), h('th', {}, 'Split'))),
      h('tbody', {}, ...t.runners.map((r) => h('tr', { class: r.state + (r.split != null && r.split === best ? ' best' : '') },
        h('td', {}, r.order), h('td', {}, r.name),
        h('td', {}, r.split != null ? fmt(r.split) : r.state === 'running' ? 'running' : '')))),
      t.avg != null ? h('tfoot', {}, h('tr', {}, h('td', {}), h('td', {}, 'Average'), h('td', {}, fmt(t.avg)))) : null,
    ));
}

// ---------- past races ----------
function downloadCsv(text, filename) {
  const blob = new Blob([text], { type: 'text/csv' });
  const a = h('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a); a.click(); a.remove();
}

function raceMatches(r, q) {
  if (!q) return true;
  const st = r.setup || {};
  const hay = [r.code, st.title, ...(st.teams || []).flatMap((t) => [t.name, ...(t.players || [])]),
    r.day, prettyDay(r.day)].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

function prettyDay(day) {
  return parseDay(day).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

async function raceCsvLines(r) {
  const evs = await sync.fetchEvents(r.code);
  const race = deriveRace(evs, sync.now());
  return csvLines(r.code, race.heats, { dateStr: r.day, title: r.setup && r.setup.title });
}

function viewPast() {
  const main = h('main', { class: 'screen past' }, header('Past races', () => { S.screen = 'home'; render(); }));
  const search = h('input', { type: 'search', placeholder: 'Search team, player, name or date' });
  const list = h('div', { class: 'recent' }, h('p', { class: 'note' }, 'Loading races…'));
  const allBtn = h('button', { class: 'big primary' }, 'Download all shown (one CSV)');
  main.append(search, allBtn, list);
  let races = [];
  let showDeleted = false;
  const live = () => races.filter((r) => !r.deleted);
  const shown = () => live().filter((r) => raceMatches(r, search.value.trim()));
  const deletedBox = h('section', { class: 'recent deleted' });
  main.append(deletedBox);
  const setDeleted = async (r, flag) => {
    try {
      await sync.appendEvent(r.code, { id: newId(), t: sync.now(), type: 'archive', archived: flag, by: 'past' });
      r.deleted = flag;
      r.deletedAt = flag ? Date.now() : null;
      if (flag) store.set('br_recent', store.get('br_recent', []).filter((x) => x.code !== r.code));
      toast(flag ? 'Race deleted' : 'Race restored');
      draw();
    } catch { toast('Could not reach the server. Try again.'); }
  };
  const drawDeleted = () => {
    const del = races.filter((r) => r.deleted);
    if (!del.length) { deletedBox.replaceChildren(); return; }
    deletedBox.replaceChildren(
      h('button', { class: 'small ghost', onclick: () => { showDeleted = !showDeleted; drawDeleted(); } },
        (showDeleted ? 'Hide' : 'Show') + ` deleted races (${del.length})`),
      ...(showDeleted ? del.map((r) => h('div', { class: 'past-row muted' },
        h('div', { class: 'past-open' }, h('small', {}, prettyDay(r.day) + ' · ' + r.code + daysLeft(r)),
          h('b', {}, raceLabel(r.setup)), r.setup.title ? h('span', {}, r.setup.title) : null),
        h('button', { class: 'small', onclick: () => setDeleted(r, false) }, 'Restore'))) : []),
      ...(showDeleted ? [h('p', { class: 'note' }, `Deleted races are erased for good ${PURGE_DAYS} days after you delete them.`)] : []));
  };
  const draw = () => {
    drawDeleted();
    const rs = shown();
    const all = live();
    allBtn.textContent = rs.length === all.length ? 'Download all races (one CSV)'
      : `Download these ${rs.length} race${rs.length === 1 ? '' : 's'} (one CSV)`;
    allBtn.disabled = !rs.length;
    list.replaceChildren(...(rs.length ? rs.map((r) => {
      const st = r.setup || { teams: [] };
      const csvBtn = h('button', { class: 'small', onclick: async (e) => {
        e.stopPropagation(); csvBtn.disabled = true;
        try { downloadCsv([CSV_HEAD, ...(await raceCsvLines(r))].join('\n'), `baserace_${r.code}.csv`); }
        catch { toast('Could not load that race'); }
        csvBtn.disabled = false;
      } }, 'CSV');
      const delBtn = h('button', { class: 'small del', 'aria-label': 'Delete race', onclick: async () => {
        const name = raceLabel(st) + (st.title ? ` (${st.title})` : '');
        if (await confirmBox('Delete this race?', `${name}, ${prettyDay(r.day)}. It disappears from Past races and the all-races CSV. You can restore it from "Show deleted races" for ${PURGE_DAYS} days, then it's erased for good.`, 'Delete race'))
          setDeleted(r, true);
      } }, '🗑');
      return h('div', { class: 'past-row' },
        h('button', { class: 'past-open', onclick: () => openRace(r.code) },
          h('small', {}, prettyDay(r.day) + ' · ' + r.code),
          h('b', {}, raceLabel(st)),
          st.title ? h('span', {}, st.title) : null),
        csvBtn, delBtn);
    }) : [h('p', { class: 'note' }, all.length ? 'No races match.' : 'No races yet.')]));
  };
  search.addEventListener('input', draw);
  allBtn.addEventListener('click', async () => {
    const rs = shown();
    allBtn.disabled = true;
    const lines = [CSV_HEAD];
    try {
      for (let i = 0; i < rs.length; i++) {
        allBtn.textContent = `Gathering ${i + 1} of ${rs.length}…`;
        lines.push(...(await raceCsvLines(rs[i])));
      }
      downloadCsv(lines.join('\n'), `baserace_all_${localDate(Date.now())}.csv`);
    } catch { toast('Could not load every race. Check the connection.'); }
    draw();
  });
  sync.listRaces().then((r) => {
    // Use the race date picked at setup; older races fall back to the day they were created.
    for (const x of r) x.day = (x.setup && x.setup.raceDate) || localDate(x.at);
    races = r.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : b.at - a.at));
    draw();
  })
    .catch(() => list.replaceChildren(h('p', { class: 'error' }, 'Could not load races. Check the connection.')));
  return main;
}

function raceLabel(st) {
  const teams = (st && st.teams) || [];
  if (st && st.mode === 'trial') return (teams[0] ? teams[0].name : 'Team') + ' · single player';
  return teams.map((t) => t.name).join(' vs ');
}

function daysLeft(r) {
  if (!r.deletedAt) return '';
  const d = Math.max(0, Math.ceil(PURGE_DAYS - (Date.now() - r.deletedAt) / 86400000));
  return d <= 1 ? ' · erased within a day' : ` · erased in ${d} days`;
}

function confirmBox(title, text, okLabel) {
  return new Promise((resolve) => {
    const done = (v) => { bg.remove(); resolve(v); };
    const bg = h('div', { class: 'sheet-bg', onclick: (e) => { if (e.target === bg) done(false); } },
      h('div', { class: 'sheet' }, h('div', {},
        h('h2', {}, title), h('p', {}, text),
        h('button', { class: 'big danger', onclick: () => done(true) }, okLabel),
        h('button', { class: 'big ghost', onclick: () => done(false) }, 'Cancel'))));
    document.body.append(bg);
  });
}

// ---------- bottom sheets ----------
function closeSheet() { S.sheet = null; render(); }
function viewSheet() {
  const body = { menu: sheetMenu, share: sheetShare, rematch: sheetRematch }[S.sheet]();
  return h('div', { class: 'sheet-bg', onclick: (e) => { if (e.target.classList.contains('sheet-bg')) closeSheet(); } },
    h('div', { class: 'sheet' }, body));
}
function sheetShare() {
  const link = raceLink(S.code, S.role === 'home' ? 'second' : S.role === 'second' ? 'home' : undefined);
  const share = async () => {
    try {
      if (navigator.share) await navigator.share({ title: 'BaseRace ' + S.code, text: `Join BaseRace ${S.code}`, url: link });
      else { await navigator.clipboard.writeText(link); toast('Link copied'); }
    } catch {}
  };
  return h('div', {},
    h('h2', {}, 'Invite the other judge'),
    h('p', { class: 'bigcode' }, S.code),
    h('p', {}, 'They open BaseRace, tap Join a race, and type this code. Or send them the link, which opens straight into their judge spot.'),
    h('button', { class: 'big primary', onclick: share }, 'Send link'),
    S.role !== 'both' ? h('button', { class: 'big', onclick: () => {
      S.role = 'both'; store.set('br_role_' + S.code, 'both'); closeSheet();
    } }, 'I’m the only coach (judge both bases)') : null,
    h('button', { class: 'big ghost', onclick: closeSheet }, 'Done'),
  );
}
function sheetMenu() {
  const heats = S.race ? S.race.heats : [];
  const trial = !!(S.race && S.race.setup && S.race.setup.mode === 'trial');
  const csv = () => {
    const first = S.events.filter((e) => e.type === 'setup').sort((a, b) => a.t - b.t)[0];
    downloadCsv(toCsv(S.code, heats, { dateStr: S.race.setup && S.race.setup.raceDate, date: first && first.t,
      title: S.race.setup && S.race.setup.title }), `baserace_${S.code}.csv`);
  };
  return h('div', { class: 'menu' },
    h('h2', {}, 'Race ' + S.code),
    trial ? null : h('button', { class: 'row', onclick: () => { S.sheet = 'share'; render(); } }, 'Invite the other judge'),
    trial ? null : h('button', { class: 'row', onclick: () => { S.sheet = null; S.screen = 'role'; render(); } }, 'Change where I’m standing'),
    S.race && S.race.current && S.race.current.phase === 'setup'
      ? h('button', { class: 'row', onclick: () => { S.sheet = null; S.editing = true; S.screen = 'setup'; render(); } }, 'Edit teams') : null,
    S.race && S.race.current && S.race.current.goAt
      ? h('button', { class: 'row', onclick: () => { S.sheet = 'rematch'; render(); } }, trial ? 'New round' : 'Rematch / restart') : null,
    h('button', { class: 'row', onclick: csv }, 'Download splits (CSV)'),
    h('button', { class: 'row', onclick: () => { sync.close && sync.close(); location.href = location.pathname; } }, 'Leave race'),
    h('button', { class: 'big ghost', onclick: closeSheet }, 'Close'),
  );
}
function sheetRematch() {
  const heat = S.race.current;
  const go = (swap) => { send({ type: 'rematch', swap }); S.sheet = null; render(); };
  if (heat.mode === 'trial') {
    return h('div', {},
      h('h2', {}, 'Start a new round?'),
      h('p', {}, 'Everyone gets a fresh run. This round’s times stay in the CSV.'),
      h('button', { class: 'big primary', onclick: () => go(false) }, 'New round'),
      h('button', { class: 'big ghost', onclick: closeSheet }, 'Cancel'));
  }
  return h('div', {},
    h('h2', {}, heat.phase === 'finished' ? 'Rematch' : 'Restart this race?'),
    heat.phase !== 'finished' ? h('p', { class: 'note warn' }, 'This race isn’t finished. Its times so far stay in the CSV.') : null,
    h('button', { class: 'big primary', onclick: () => go(true) }, 'Rematch, teams swap bases'),
    h('button', { class: 'big', onclick: () => go(false) }, 'Rematch, same bases'),
    h('button', { class: 'big ghost', onclick: closeSheet }, 'Cancel'),
  );
}

// ---------- boot ----------
(async function boot() {
  const p = new URLSearchParams(location.search);
  const code = (p.get('race') || '').toUpperCase();
  const role = p.get('role');
  if (code) {
    if (role && ROLES[role] && !store.get('br_role_' + code, null)) store.set('br_role_' + code, role);
    try { await openRace(code, role && ROLES[role] ? role : null); return; }
    catch (e) { console.error(e); toast('Could not open race ' + code); }
  }
  render();
})();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').then((reg) => {
    // Look for a new version whenever the app comes back to the screen.
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(() => {}));
  // When a new version takes over, reload once to use it, but never mid-race.
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    const heat = S.race && S.race.current;
    if (S.screen === 'race' && heat && (heat.phase === 'running' || heat.phase === 'countdown')) return;
    reloaded = true;
    location.reload();
  });
}
