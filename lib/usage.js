'use strict';

// How many tokens the agents have used, and an estimate of what they cost: per session, task, model and hour.
//
// Every API call Claude Code makes is in the session's transcript with its usage (input, output, cache reads and
// writes, model). A call is written as one line per content block, each line carrying the whole call's usage, so a
// call is counted once, by its message id, with the usage of its last line. Subagents' calls count toward the
// session that ran them: older Claude Code wrote them into the same file (as sidechains), newer versions into
// <transcript>/subagents/agent-*.jsonl next to it.
//
// What has been read of each file is kept in kanban.db (usage_files): hourly buckets of
// [calls, input, output, cache_read, cache_write, cache_write_1h] per model, how far the file was read, and the
// last calls seen (a call whose later lines arrive on the next read is corrected, not counted again). A read
// parses only what the file gained since; a file that shrank or was replaced is read again from the start, and a
// file that has gone keeps its last totals. Cost is worked out when asked, from the price table in
// kanban.config.json (lib/config.js has the defaults), so changing a price changes past estimates too.

const fs = require('node:fs');
const path = require('node:path');
const transcripts = require('./transcripts');
const config = require('./config');
const { KanbanError } = require('./store');

const HOUR = 36e5;
const DAY = 864e5;
const LONG_PROMPT = 100000; // a call over this many prompt tokens is priced at a model's "long" rates, if it has them
const RECENT = 200;         // calls remembered per file, to correct one whose lines straddle two reads
const KINDS = ['calls', 'input', 'output', 'cache_read', 'cache_write', 'cache_write_1h'];

/* ---------- reading transcripts ---------- */

// The usage of one assistant line, or null for lines that are not a real API call.
function callOf(e) {
    if (!e || e.type !== 'assistant' || !e.message) return null;
    const m = e.message, u = m.usage;
    if (!u || typeof u !== 'object' || !m.model || m.model === '<synthetic>') return null;
    const n = v => (Number.isFinite(v) && v > 0 ? v : 0);
    const write = n(u.cache_creation_input_tokens);
    const split = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : null;
    const tokens = [n(u.input_tokens), n(u.output_tokens), n(u.cache_read_input_tokens), write,
        split ? Math.min(write, n(split.ephemeral_1h_input_tokens)) : 0];
    const flags = (u.speed === 'fast' ? 'f' : '') + (tokens[0] + tokens[2] + tokens[3] > LONG_PROMPT ? 'l' : '');
    return { id: m.id || e.uuid, model: String(m.model), flags, tokens, at: Date.parse(e.timestamp) };
}

const hourOf = ms => new Date(Math.floor(ms / HOUR) * HOUR).toISOString().slice(0, 13);

// Adds the lines in buf to a file's state: { buckets: { 'hour|model|flags': [calls, ...tokens] }, recent: [[id, key, tokens]] }.
function addLines(state, text) {
    const recent = new Map(state.recent.map(r => [r[0], r]));
    for (const line of text.split('\n')) {
        if (!line.includes('"usage"')) continue;
        let e;
        try { e = JSON.parse(line); } catch { continue; }
        const call = callOf(e);
        if (!call) continue;
        const seen = recent.get(call.id);
        if (seen) {
            // A later line of a call already counted: its usage replaces what was counted.
            const b = state.buckets[seen[1]];
            if (b) call.tokens.forEach((v, i) => { b[i + 1] += v - seen[2][i]; });
            seen[2] = call.tokens;
            recent.delete(call.id);
            recent.set(call.id, seen);
            continue;
        }
        const key = `${hourOf(Number.isFinite(call.at) ? call.at : Date.now())}|${call.model}|${call.flags}`;
        const b = state.buckets[key] || (state.buckets[key] = [0, 0, 0, 0, 0, 0]);
        b[0] += 1;
        call.tokens.forEach((v, i) => { b[i + 1] += v; });
        recent.set(call.id, [call.id, key, call.tokens]);
        if (recent.size > RECENT) recent.delete(recent.keys().next().value);
    }
    state.recent = [...recent.values()];
}

// Reads what a file gained since `row` (null: never read) and returns the row to keep, or null if nothing changed.
function readFile(file, row, stat) {
    if (row && row.ino === stat.ino && row.size === stat.size) return null;
    const fresh = !row || row.ino !== stat.ino || stat.size < row.offset;
    const state = fresh ? { buckets: {}, recent: [], offset: 0 }
        : { buckets: JSON.parse(row.buckets), recent: JSON.parse(row.recent), offset: row.offset };
    if (stat.size > state.offset) {
        const buf = Buffer.alloc(stat.size - state.offset);
        const fd = fs.openSync(file, 'r');
        let got;
        try { got = fs.readSync(fd, buf, 0, buf.length, state.offset); } finally { fs.closeSync(fd); }
        const end = buf.subarray(0, got).lastIndexOf(0x0a) + 1; // whole lines only: the last may still be being written
        if (end) {
            addLines(state, buf.subarray(0, end).toString('utf8'));
            state.offset += end;
        }
    }
    return { ino: stat.ino, size: stat.size, offset: state.offset, buckets: JSON.stringify(state.buckets), recent: JSON.stringify(state.recent) };
}

// A session's transcript files: its own, and its subagents' next to each.
function filesOf(s) {
    const own = transcripts.locate(s, { scan: false });
    const out = own.map(p => ({ path: p, subagent: false }));
    for (const p of own) {
        const dir = path.join(p.replace(/\.jsonl$/, ''), 'subagents');
        let names = [];
        try { names = fs.readdirSync(dir); } catch { continue; }
        names.filter(n => n.endsWith('.jsonl')).sort().forEach(n => out.push({ path: path.join(dir, n), subagent: true }));
    }
    return out;
}

// Reads whatever the sessions' transcripts gained since last time into kanban.db.
function refresh(store, { sessions = store.sessions() } = {}) {
    const known = new Map(store.usageFiles().map(r => [`${r.session_id}\0${r.path}`, r]));
    const changed = [];
    for (const s of sessions) {
        for (const f of filesOf(s)) {
            let stat;
            try { stat = fs.statSync(f.path); } catch { continue; }
            const row = known.get(`${s.id}\0${f.path}`);
            let next;
            try { next = readFile(f.path, row, stat); } catch (e) { continue; } // unreadable now: keep what there was
            if (next) changed.push({ session_id: s.id, path: f.path, subagent: f.subagent, ...next });
        }
    }
    store.saveUsageFiles(changed);
    return changed.length;
}

/* ---------- prices ---------- */

// The price entry for a model: its own, or the longest entry it starts with. Provider prefixes
// (us.anthropic.claude-...) are looked past.
function priceOf(prices, model) {
    const ids = [model];
    const i = model.indexOf('claude-');
    if (i > 0) ids.push(model.slice(i));
    for (const id of ids) {
        if (prices[id]) return { key: id, price: prices[id] };
        let best = null;
        for (const key of Object.keys(prices)) {
            if (id.startsWith(key) && /^[-@:[._]/.test(id.slice(key.length)) && (!best || key.length > best.length)) best = key;
        }
        if (best) return { key: best, price: prices[best] };
    }
    return null;
}

// The estimated cost of one bucket's tokens, or null when the model has no price.
function costOf(price, flags, b) {
    if (!price) return null;
    const p = flags.includes('l') && price.long ? { ...price, ...price.long } : price;
    const rate = (k, fallback) => (Number.isFinite(p[k]) ? p[k] : fallback);
    const [, input, output, read, write, write1h] = b;
    const cost = input * p.input + output * p.output + read * rate('cache_read', p.input * 0.1)
        + (write - write1h) * rate('cache_write', p.input * 1.25) + write1h * rate('cache_write_1h', p.input * 2);
    return (cost / 1e6) * (flags.includes('f') && Number.isFinite(price.fast) ? price.fast : 1);
}

/* ---------- the report ---------- */

const zero = () => ({ calls: 0, input: 0, output: 0, cache_read: 0, cache_write: 0, cache_write_1h: 0, tokens: 0, cost: 0, unpriced: 0 });

function add(t, b, cost) {
    KINDS.forEach((k, i) => { t[k] += b[i]; });
    const tokens = b[1] + b[2] + b[3] + b[4];
    t.tokens += tokens;
    if (cost == null) t.unpriced += tokens;
    else t.cost += cost;
}

// Local midnight on or before t, for a zone `tz` minutes behind UTC (Date#getTimezoneOffset's sign).
function dayStart(t, tz) {
    const local = t - tz * 6e4;
    return local - (((local % DAY) + DAY) % DAY) + tz * 6e4;
}

// When a period starts: 'all' (or nothing), 'today', 'Nd' or 'Nh' back from now, a date (local midnight) or a time.
function since(value, { now = Date.now(), tz = 0 } = {}) {
    const v = value == null ? '' : String(value).trim().toLowerCase();
    if (!v || v === 'all') return null;
    if (v === 'today') return dayStart(now, tz);
    let m = v.match(/^(\d+)\s*d(ays?)?$/);
    if (m) return dayStart(now, tz) - (Number(m[1]) - 1) * DAY;
    m = v.match(/^(\d+)\s*h(ours?)?$/);
    if (m) return now - Number(m[1]) * HOUR;
    m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]) + tz * 6e4;
    const t = Date.parse(value);
    if (Number.isFinite(t)) return t;
    throw new KanbanError(`"${value}" is not a period: use today, 7d, 24h, all, or a date like 2026-12-01.`);
}

// Totals for the period from `from` (ms, or null for all) to now: overall, by model, task and session, the
// orchestrator's, and over time (by hour for two days or less, else by day, in the zone tz). With task, only that
// task's sessions. Reads what the transcripts gained first, unless refresh is false.
function report(store, { from = null, task = null, tz = 0, now = Date.now(), refresh: doRefresh = true } = {}) {
    const allSessions = store.sessions();
    const taskId = task == null || task === '' ? null : store.resolve(task);
    if (doRefresh) refresh(store, { sessions: allSessions });
    const cfg = config.load(store.home).usage;
    const sessionById = new Map(allSessions.map(s => [s.id, s]));
    const titles = new Map(store.list({ archived: true, missing: true }).map(t => [t.id, t.title]));

    const totals = zero(), orchestrator = zero();
    const models = new Map(), tasks = new Map(), sessions = new Map(), series = new Map();
    const firstSeen = new Map(); // model -> first hour it was used, whatever the period: its color stays the same
    const priceCache = new Map();
    const lookup = model => {
        if (!priceCache.has(model)) priceCache.set(model, priceOf(cfg.prices, model));
        return priceCache.get(model);
    };
    let earliest = null;
    const unit = from != null && now - from <= 2 * DAY ? 'hour' : 'day';
    const slot = ms => (unit === 'hour' ? Math.floor(ms / HOUR) * HOUR : dayStart(ms, tz));

    for (const row of store.usageFiles()) {
        const s = sessionById.get(row.session_id);
        if (!s) continue;
        let buckets;
        try { buckets = JSON.parse(row.buckets); } catch { continue; }
        const mine = taskId == null || s.task_id === taskId;
        const gone = mine && !fs.existsSync(row.path);
        for (const [key, b] of Object.entries(buckets)) {
            const [hour, model, flags = ''] = key.split('|');
            const at = Date.parse(`${hour}:00:00Z`);
            if (!firstSeen.has(model) || firstSeen.get(model) > at) firstSeen.set(model, at);
            if (!mine || (from != null && at < from)) continue;
            if (earliest == null || at < earliest) earliest = at;
            const p = lookup(model);
            const cost = costOf(p && p.price, flags, b);
            add(totals, b, cost);
            const m = models.get(model) || { model, price: p ? p.key : null, ...zero() };
            add(m, b, cost);
            models.set(model, m);

            const sv = sessions.get(s.id) || {
                id: s.id, name: s.name, role: s.role, profile: s.profile, task_id: s.task_id, status: s.status,
                created_at: s.created_at, ended_at: s.ended_at, last_at: null, models: [], files: 0, gone: 0, ...zero(),
            };
            add(sv, b, cost);
            if (!sv.models.includes(model)) sv.models.push(model);
            const end = new Date(Math.min(at + HOUR, now)).toISOString(); // the end of its last hour of use
            if (!sv.last_at || sv.last_at < end) sv.last_at = end;
            sessions.set(s.id, sv);

            if (s.role === 'orchestrator') add(orchestrator, b, cost);
            else {
                const tk = s.task_id ?? 0;
                const tv = tasks.get(tk) || { task_id: s.task_id ?? null, title: s.task_id ? titles.get(s.task_id) || null : null, sessions: [], ...zero() };
                add(tv, b, cost);
                if (!tv.sessions.includes(s.id)) tv.sessions.push(s.id);
                tasks.set(tk, tv);
            }

            const t = slot(at);
            const pt = series.get(t) || { at: new Date(t).toISOString(), models: {}, ...zero() };
            add(pt, b, cost);
            const pm = pt.models[model] || (pt.models[model] = zero());
            add(pm, b, cost);
            series.set(t, pt);
        }
        const sv = sessions.get(s.id);
        if (sv) { sv.files += 1; if (gone) sv.gone += 1; }
    }

    // Every slot of the period, empty ones too, so the time axis is even.
    const points = [];
    const start = from != null ? slot(from) : earliest != null ? slot(earliest) : null;
    if (start != null) {
        const step = t => (unit === 'hour' ? t + HOUR : dayStart(t + DAY + HOUR * 3, tz)); // days are not always 24h long
        for (let t = start; t <= now; t = step(t)) points.push(series.get(t) || { at: new Date(t).toISOString(), models: {}, ...zero() });
    }

    const byCost = (a, b) => b.cost - a.cost || b.tokens - a.tokens;
    return {
        now: new Date(now).toISOString(),
        period: { from: from != null ? new Date(from).toISOString() : null, to: new Date(now).toISOString(), tz, unit },
        task: taskId,
        currency: cfg.currency,
        estimate: true,
        totals,
        orchestrator,
        models: [...models.values()].sort(byCost),
        // Every model used, oldest first, whatever the period: the board colors them in this order.
        model_order: [...firstSeen.entries()].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1)).map(([m]) => m),
        tasks: [...tasks.values()].sort(byCost),
        sessions: [...sessions.values()].sort(byCost),
        series: points,
        unpriced: [...models.values()].filter(m => !m.price).map(m => m.model),
    };
}

// Query-string options for report(): ?since=today|7d|all|<date>&task=&tz=
function options(params) {
    const tz = Number(params.get('tz')) || 0;
    return { from: since(params.get('since'), { tz }), task: params.get('task') || null, tz };
}

module.exports = { refresh, report, options, since, priceOf, costOf, callOf, filesOf, dayStart, LONG_PROMPT };
