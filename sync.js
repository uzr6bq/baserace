// BaseRace sync layer.
// Every change to a race is an append-only "event". Both phones keep the full
// list of events for the race and derive the scoreboard from it, so there are
// never write conflicts between the two judges.
//
// Two adapters share one interface:
//   SupabaseSync  - live sharing between phones (used when config.js has keys)
//   LocalSync     - this device only; also syncs between tabs on one device
//
// Interface:  await sync.open(code, onEvents)   onEvents(arrayOfNewEvents)
//             await sync.send(event)
//             sync.now()          -> ms, corrected to the shared clock
//             sync.status         -> 'online' | 'offline' | 'local'
//             sync.onStatus = fn

// Deleted races are purged for good this many days after deletion
// (by supabase_purge.sql on the server, or by LocalSync on a single phone).
export const PURGE_DAYS = 7;

export function makeSync(cfg) {
  if (cfg && cfg.supabaseUrl && cfg.supabaseAnonKey) return new SupabaseSync(cfg);
  return new LocalSync();
}

export function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
}

class LocalSync {
  constructor() {
    this.kind = 'local';
    this.status = 'local';
    this.onStatus = null;
  }
  now() { return Date.now(); }
  key() { return 'br_ev_' + this.code; }
  load() {
    try { return JSON.parse(localStorage.getItem(this.key()) || '[]'); }
    catch { return []; }
  }
  async open(code, onEvents) {
    this.code = code;
    this.onEvents = onEvents;
    if ('BroadcastChannel' in window) {
      this.bc = new BroadcastChannel('baserace_' + code);
      this.bc.onmessage = (m) => this.onEvents([m.data]);
    }
    this.onEvents(this.load());
  }
  async exists(code) {
    return !!localStorage.getItem('br_ev_' + code);
  }
  async send(ev) {
    const all = this.load();
    all.push(ev);
    localStorage.setItem(this.key(), JSON.stringify(all));
    if (this.bc) this.bc.postMessage(ev);
    this.onEvents([ev]);
  }
  async saveResults() { /* nothing to do on a single device */ }
  async fetchEvents(code) {
    try { return JSON.parse(localStorage.getItem('br_ev_' + code) || '[]'); } catch { return []; }
  }
  // Every race stored on this phone: [{code, setup, at}]
  async listRaces() {
    const out = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k.startsWith('br_ev_')) continue;
      const evs = await this.fetchEvents(k.slice(6));
      const setups = evs.filter((e) => e.type === 'setup');
      const arch = evs.filter((e) => e.type === 'archive').sort((a, b) => a.t - b.t);
      const lastArch = arch[arch.length - 1];
      const deleted = lastArch ? !!lastArch.archived : false;
      // On a phone without live sharing, purge deleted races here after 7 days.
      if (deleted && Date.now() - lastArch.t > PURGE_DAYS * 86400000) { localStorage.removeItem(k); i--; continue; }
      if (setups.length) out.push({ code: k.slice(6), setup: setups[setups.length - 1], at: setups[0].t,
        deleted, deletedAt: deleted ? lastArch.t : null });
    }
    return out.sort((a, b) => b.at - a.at);
  }
  // Add an event to a race that isn't the one open on screen.
  async appendEvent(code, ev) {
    const k = 'br_ev_' + code;
    const all = JSON.parse(localStorage.getItem(k) || '[]');
    all.push(ev);
    localStorage.setItem(k, JSON.stringify(all));
  }
  close() { if (this.bc) this.bc.close(); }
}

class SupabaseSync {
  constructor(cfg) {
    this.cfg = cfg;
    this.kind = 'supabase';
    this.status = 'offline';
    this.onStatus = null;
    this.offset = 0;          // shared clock - local clock, in ms
    this.pending = [];        // events not yet confirmed by the server
    this.client = null;
  }

  setStatus(s) {
    if (this.status === s) return;
    this.status = s;
    if (this.onStatus) this.onStatus(s);
  }

  now() { return Date.now() + this.offset; }

  async ensureClient() {
    if (this.client) return this.client;
    const mod = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
    this.client = mod.createClient(this.cfg.supabaseUrl, this.cfg.supabaseAnonKey, {
      auth: { persistSession: false },
    });
    return this.client;
  }

  // Estimate the offset between this phone's clock and the database clock
  // (NTP style: keep the sample with the shortest round trip). This is what
  // lets a start tapped on one phone and a finish tapped on the other give a
  // fair split even if the two phones' clocks disagree.
  async syncClock() {
    const sb = await this.ensureClient();
    let best = null;
    for (let i = 0; i < 5; i++) {
      const t0 = Date.now();
      const { data, error } = await sb.rpc('baserace_now');
      const t1 = Date.now();
      if (error) throw error;
      const rtt = t1 - t0;
      const off = Number(data) - (t0 + rtt / 2);
      if (!best || rtt < best.rtt) best = { rtt, off };
    }
    this.offset = best.off;
    this.lastRtt = best.rtt;
  }

  async exists(code) {
    const sb = await this.ensureClient();
    const { count, error } = await sb.from('baserace_events')
      .select('id', { count: 'exact', head: true }).eq('race_code', code);
    if (error) throw error;
    return count > 0;
  }

  async fetchAll() {
    const sb = await this.ensureClient();
    const { data, error } = await sb.from('baserace_events')
      .select('ev').eq('race_code', this.code).order('created_at', { ascending: true }).limit(5000);
    if (error) throw error;
    this.onEvents(data.map((r) => r.ev));
  }

  async open(code, onEvents) {
    this.code = code;
    this.onEvents = onEvents;
    const sb = await this.ensureClient();
    try { await this.syncClock(); } catch (e) { console.warn('clock sync failed', e); }

    this.channel = sb.channel('baserace-' + code)
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'baserace_events', filter: 'race_code=eq.' + code },
        (payload) => this.onEvents([payload.new.ev]))
      .subscribe((s) => {
        if (s === 'SUBSCRIBED') {
          this.setStatus('online');
          // Catch anything missed while the socket was down.
          this.fetchAll().catch(() => {});
          this.flush();
        } else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT' || s === 'CLOSED') {
          this.setStatus('offline');
        }
      });

    await this.fetchAll();

    // Phones sleep the browser a lot at a ballfield. When the app comes back
    // to the screen, re-sync the clock and pull anything we missed.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.fetchAll().catch(() => this.setStatus('offline'));
        this.syncClock().catch(() => {});
        this.flush();
      }
    });
    window.addEventListener('online', () => this.flush());
    setInterval(() => this.flush(), 4000);
  }

  async send(ev) {
    // Show it on this phone immediately, then deliver it.
    this.onEvents([ev]);
    this.pending.push(ev);
    await this.flush();
  }

  async flush() {
    if (this.flushing || !this.pending.length) return;
    this.flushing = true;
    try {
      const sb = await this.ensureClient();
      while (this.pending.length) {
        const ev = this.pending[0];
        const { error } = await sb.from('baserace_events')
          .insert({ id: ev.id, race_code: this.code, ev });
        // 23505 = already saved (e.g. a retry after a dropped reply): fine.
        if (error && error.code !== '23505') throw error;
        this.pending.shift();
      }
      if (this.channel) this.setStatus('online');
    } catch (e) {
      console.warn('send failed, will retry', e);
      this.setStatus('offline');
    } finally {
      this.flushing = false;
    }
  }

  async fetchEvents(code) {
    const sb = await this.ensureClient();
    const { data, error } = await sb.from('baserace_events')
      .select('ev').eq('race_code', code).order('created_at', { ascending: true }).limit(5000);
    if (error) throw error;
    return data.map((r) => r.ev);
  }

  // Every race in the database, newest first: [{code, setup, at}]
  async listRaces() {
    const sb = await this.ensureClient();
    const { data, error } = await sb.from('baserace_events')
      .select('race_code, ev, created_at').in('ev->>type', ['setup', 'archive'])
      .order('created_at', { ascending: false }).limit(2000);
    if (error) throw error;
    const byCode = new Map();
    const archived = new Map();   // race_code -> latest archive flag
    // Rows are newest first: keep the latest setup (team names) and the oldest date.
    for (const r of data) {
      if (r.ev.type === 'archive') {
        if (!archived.has(r.race_code)) archived.set(r.race_code, { flag: !!r.ev.archived, at: Date.parse(r.created_at) });
        continue;
      }
      const cur = byCode.get(r.race_code);
      if (!cur) byCode.set(r.race_code, { code: r.race_code, setup: r.ev, at: Date.parse(r.created_at) });
      else cur.at = Date.parse(r.created_at);
    }
    for (const r of byCode.values()) {
      const a = archived.get(r.code);
      r.deleted = a ? a.flag : false;
      r.deletedAt = a && a.flag ? a.at : null;
    }
    return [...byCode.values()].sort((a, b) => b.at - a.at);
  }

  // Add an event to a race that isn't the one open on screen.
  async appendEvent(code, ev) {
    const sb = await this.ensureClient();
    const { error } = await sb.from('baserace_events').insert({ id: ev.id, race_code: code, ev });
    if (error && error.code !== '23505') throw error;
  }

  // One row per runner, for querying race history in Postgres.
  async saveResults(rows) {
    if (!rows.length) return;
    try {
      const sb = await this.ensureClient();
      // Insert one at a time so a duplicate (other phone already saved) skips only that row.
      for (const row of rows) await sb.from('baserace_results').insert(row);
    } catch (e) { console.warn('results save failed', e); }
  }

  close() { if (this.channel) this.channel.unsubscribe(); }
}
