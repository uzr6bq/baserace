// BaseRace rules: turn the event list into the scoreboard.
// Pure functions only (no DOM), so they can be tested with node.
//
// Events (each has id and t = shared-clock ms when it was created):
//   {type:'setup',   teams:[{name, players:[...]}, {name, players:[...]}], title}
//   {type:'start',   goAt}                 race clock starts at goAt (after countdown)
//   {type:'cross',   team, at}             current runner of `team` reached their starting base
//   {type:'undo',    target}               cancels a cross event by id
//   {type:'rematch', swap}                 new heat; swap = teams trade starting bases
//
// Team 0 starts at home plate, team 1 at 2nd base (before any swap).

export const BASES = ['Home plate', '2nd base'];

export function sortEvents(evs) {
  const seen = new Map();
  for (const e of evs) if (e && e.id && !seen.has(e.id)) seen.set(e.id, e);
  return [...seen.values()].sort((a, b) => (a.t - b.t) || (a.id < b.id ? -1 : 1));
}

export function deriveRace(events, now) {
  const evs = sortEvents(events);
  let setup = null;
  const heats = [];
  let heat = newHeat('h0', false);

  for (const e of evs) {
    if (e.type === 'setup') {
      setup = e;
      // Editing teams resets the current heat if it has not started yet.
      if (!heat.goAt) heat.setup = e;
    } else if (e.type === 'rematch') {
      heats.push(heat);
      heat = newHeat(e.id, heat.swapped !== !!e.swap);
    } else if (e.type === 'start') {
      if (!heat.goAt) { heat.goAt = e.goAt; heat.startId = e.id; }
    } else if (e.type === 'cross') {
      heat.crossEvents.push(e);
    } else if (e.type === 'go' || e.type === 'safe') {
      heat.trialEvents.push(e);
    } else if (e.type === 'undo') {
      heat.undone.add(e.target);
    }
    if (!heat.setup && setup) heat.setup = setup;
  }
  heats.push(heat);

  const done = heats.map((h) => scoreHeat(h, now));
  return { setup, heats: done, current: done[done.length - 1] };
}

function newHeat(id, swapped) {
  return { id, swapped, setup: null, goAt: null, crossEvents: [], trialEvents: [], undone: new Set() };
}

function scoreHeat(h, now) {
  const setup = h.setup;
  if (!setup) return { id: h.id, ready: false };
  if (setup.mode === 'trial') return scoreTrial(h, now);
  const teams = setup.teams.map((tm, ti) => {
    const startBase = h.swapped ? 1 - ti : ti;
    const players = tm.players.filter((p) => p.trim());
    const crosses = h.crossEvents
      .filter((e) => e.team === ti && !h.undone.has(e.id) && h.goAt && e.at > h.goAt)
      .sort((a, b) => a.at - b.at)
      .slice(0, players.length);
    const runners = players.map((name, i) => {
      const startAt = i === 0 ? h.goAt : (crosses[i - 1] ? crosses[i - 1].at : null);
      const endAt = crosses[i] ? crosses[i].at : null;
      let state = 'waiting';
      if (endAt) state = 'done';
      else if (startAt && now >= startAt) state = 'running';
      return {
        order: i + 1, name, startAt, endAt, state,
        split: endAt && startAt ? endAt - startAt : null,
        crossId: crosses[i] ? crosses[i].id : null,
        live: state === 'running' ? now - startAt : null,
      };
    });
    const finished = players.length > 0 && crosses.length >= players.length;
    const finishAt = finished ? crosses[players.length - 1].at : null;
    const splits = runners.filter((r) => r.split != null).map((r) => r.split);
    return {
      index: ti, name: tm.name || (ti === 0 ? 'Team 1' : 'Team 2'),
      startBase, baseName: BASES[startBase],
      runners, finished, finishAt,
      total: finished ? finishAt - h.goAt : null,
      elapsed: h.goAt && now >= h.goAt ? (finished ? finishAt : now) - h.goAt : null,
      current: runners.find((r) => r.state === 'running') || null,
      next: runners.find((r) => r.state === 'waiting') || null,
      doneCount: crosses.length,
      lastCross: crosses.length ? crosses[crosses.length - 1] : null,
      avg: splits.length ? splits.reduce((a, b) => a + b, 0) / splits.length : null,
      best: splits.length ? Math.min(...splits) : null,
    };
  });

  let winner = null;
  const fin = teams.filter((t) => t.finished).sort((a, b) => a.finishAt - b.finishAt);
  if (fin.length) {
    // Winner is decided by the first team home. If the other team is also done
    // and finished within 10 ms, call it a tie.
    if (fin.length === 2 && Math.abs(fin[0].finishAt - fin[1].finishAt) <= 10) winner = 'tie';
    else winner = fin[0].index;
  }
  const phase = !h.goAt ? 'setup' : now < h.goAt ? 'countdown'
    : teams.every((t) => t.finished) ? 'finished' : 'running';

  return {
    id: h.id, ready: true, swapped: h.swapped, goAt: h.goAt, phase, teams, winner,
    countdown: phase === 'countdown' ? h.goAt - now : 0,
  };
}

// Single player time trial: one team, each kid runs alone from home plate.
// Events: {type:'go', runner, at} starts a kid's clock, {type:'safe', runner, at} stops it.
function scoreTrial(h, now) {
  const tm = h.setup.teams[0];
  const players = tm.players.filter((p) => p.trim());
  const evs = h.trialEvents.filter((e) => !h.undone.has(e.id)).sort((a, b) => a.at - b.at);
  const runners = players.map((name, i) => {
    const mine = evs.filter((e) => e.runner === i);
    const gos = mine.filter((e) => e.type === 'go');
    const go = gos[gos.length - 1] || null;
    const safe = go ? mine.find((e) => e.type === 'safe' && e.at > go.at) : null;
    let state = 'waiting';
    if (safe) state = 'done'; else if (go) state = 'running';
    return {
      order: i + 1, index: i, name, state,
      startAt: go ? go.at : null, endAt: safe ? safe.at : null,
      split: safe ? safe.at - go.at : null,
      live: state === 'running' ? Math.max(0, now - go.at) : null,
    };
  });
  const times = runners.filter((r) => r.split != null);
  const ranked = [...times].sort((a, b) => a.split - b.split);
  ranked.forEach((r, k) => { r.rank = k + 1; });
  const current = runners.find((r) => r.state === 'running') || null;
  const team = {
    index: 0, name: tm.name || 'Team', startBase: 0, baseName: BASES[0], runners,
    finished: players.length > 0 && times.length === players.length, total: null,
    doneCount: times.length, current, next: runners.find((r) => r.state === 'waiting') || null,
    avg: times.length ? times.reduce((a, r) => a + r.split, 0) / times.length : null,
    best: ranked.length ? ranked[0].split : null,
  };
  const lastAction = evs.length ? evs[evs.length - 1] : null;
  return {
    id: h.id, ready: true, mode: 'trial', teams: [team], ranked, lastAction,
    phase: team.finished && !current ? 'finished' : 'trial', winner: null, goAt: evs.length ? evs[0].at : null,
  };
}

// Which team does a judge at `base` (0 = home, 1 = 2nd) record crossings for?
export function teamForBase(heat, base) {
  return heat.teams.find((t) => t.startBase === base);
}

export function fmt(ms, withTenths = true) {
  if (ms == null || isNaN(ms)) return '–';
  const neg = ms < 0; ms = Math.abs(ms);
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const c = Math.floor((ms % 1000) / 10);
  const body = withTenths ? `${m}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
  return (neg ? '-' : '') + body;
}

export function resultRows(code, heat) {
  const rows = [];
  for (const t of heat.teams) {
    for (const r of t.runners) {
      if (r.split == null) continue;
      rows.push({
        race_code: code, heat_id: heat.id, team_index: t.index, team_name: t.name,
        start_base: t.baseName, runner_order: r.order, player: r.name, split_ms: Math.round(r.split),
        team_total_ms: t.total != null ? Math.round(t.total) : null,
        won: heat.mode === 'trial' ? r.rank === 1 : heat.winner === t.index,
      });
    }
  }
  return rows;
}

export const CSV_HEAD = ['race_date', 'race_name', 'race_code', 'heat', 'team', 'start_base', 'order', 'player',
  'split_seconds', 'team_total_seconds', 'won'].join(',');

// meta: {date: ms, title: string}
export function csvLines(code, heats, meta = {}) {
  const date = meta.dateStr || (meta.date ? localDate(meta.date) : '');
  const lines = [];
  heats.forEach((h, hi) => {
    if (!h.ready) return;
    for (const t of h.teams) for (const r of t.runners) {
      lines.push([date, meta.title || '', code, hi + 1, t.name, t.baseName, r.order, r.name,
        r.split != null ? (r.split / 1000).toFixed(2) : '',
        t.total != null ? (t.total / 1000).toFixed(2) : '',
        (h.mode === 'trial' ? r.rank === 1 : h.winner === t.index) ? 'yes' : 'no'].map(csvCell).join(','));
    }
  });
  return lines;
}

export function localDate(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 'YYYY-MM-DD' -> Date at local midnight (avoids the UTC off-by-one-day problem).
export function parseDay(str) {
  const [y, m, d] = String(str).split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function toCsv(code, heats, meta = {}) {
  return [CSV_HEAD, ...csvLines(code, heats, meta)].join('\n');
}

function csvCell(v) {
  const s = String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
