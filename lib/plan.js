'use strict';

// Where the account stands against its Claude plan limits, the numbers Claude Code's /usage shows: percent of the
// 5-hour and the weekly window used, when each resets, and the spend limit behind a Claude apps gateway.
//
// The only documented source is the JSON Claude Code hands a status line command on stdin (rate_limits, present for
// claude.ai Pro/Max/Ultra after a session's first API response; a window is dropped once its resets_at has passed).
// So sessions the board starts get a status line, `kanban hook statusline`, that records each reading and then
// prints a line: the user's own status line if they have one (run with the same stdin), or a short one of ours.
//
// Limits belong to the account, not the session, so the newest reading from any session is the account's state.
// kanban.db keeps each session's latest reading, a history per window for the chart, and which thresholds
// (usage.planThresholds in kanban.config.json) have been announced for the current window, so a `usage.limit`
// event, for the orchestrator, is raised once per window per threshold.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const config = require('./config');

const MIN = 60e3;
const HOUR = 36e5;
const DAY = 864e5;
const WINDOWS = ['five_hour', 'seven_day', 'spend_limit'];
const LABELS = { five_hour: '5-hour', seven_day: 'Weekly', spend_limit: 'Spend limit' };
const SHORT = { five_hour: '5h', seven_day: 'week', spend_limit: 'spend' };
const SPAN = { five_hour: 5 * HOUR, seven_day: 7 * DAY };
// How far back the board's chart of each window goes.
const RANGE = { five_hour: DAY, seven_day: 8 * DAY, spend_limit: 32 * DAY };
const HEARTBEAT_MS = 15 * MIN; // an unchanged window is written to the history this often, so its line reaches the present
const STALE_MS = 30 * MIN;     // a reading older than this may miss use elsewhere (claude.ai, sessions the board did not start)
const SAME_WINDOW_S = 15 * 60; // readings whose resets_at differ by less than this are of the same window
const PERIODS = ['daily', 'weekly', 'monthly'];
const USER_COMMAND_MS = 5000;

const finite = v => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

/* ---------- the status line's input ---------- */

// What a status line input says about the plan and the session. Windows without a percentage, and windows whose
// reset time has passed (Claude Code drops those itself, but a reading can be late), are left out.
function parse(input, { now = Date.now() } = {}) {
    const i = input && typeof input === 'object' ? input : {};
    const rl = i.rate_limits && typeof i.rate_limits === 'object' ? i.rate_limits : null;
    const windows = {};
    for (const name of WINDOWS) {
        const w = rl && rl[name];
        if (!w || typeof w !== 'object') continue;
        const used = finite(w.used_percentage);
        if (used == null) continue;
        const resets = finite(w.resets_at);
        if (resets != null && resets * 1000 <= now) continue;
        const out = { used: Math.max(0, used), resets_at: resets };
        if (name === 'spend_limit') {
            if (finite(w.used_usd) != null) out.used_usd = finite(w.used_usd);
            if (finite(w.limit_usd) != null) out.limit_usd = finite(w.limit_usd);
            if (PERIODS.includes(w.period)) out.period = w.period;
        }
        windows[name] = out;
    }
    const m = i.model && typeof i.model === 'object' ? i.model : {};
    const cw = i.context_window && typeof i.context_window === 'object' ? i.context_window : {};
    return {
        rate_limits: !!rl,
        windows,
        model: typeof m.id === 'string' ? m.id : null,
        model_name: typeof m.display_name === 'string' ? m.display_name : null,
        cost_usd: finite(i.cost && i.cost.total_cost_usd),
        context: { used: finite(cw.used_percentage), size: finite(cw.context_window_size) },
        version: typeof i.version === 'string' ? i.version : null,
    };
}

/* ---------- recording ---------- */

function thresholdsOf(list) {
    return [...new Set((Array.isArray(list) ? list : []).map(Number).filter(t => Number.isFinite(t) && t > 0))].sort((a, b) => a - b);
}

// Whether an announced threshold still belongs to the window being read: its window has not reset yet.
function stillCurrent(alert, name, now) {
    if (!alert) return false;
    if (alert.resets_at != null) return alert.resets_at * 1000 > now;
    return now - Date.parse(alert.at) < (SPAN[name] || 31 * DAY);
}

// Raises `usage.limit` for each window that has reached a threshold not yet announced for it: one event, naming
// the highest one reached. The event is the board's (actor system, no session), so it reaches every session
// subscribed to it, the one whose reading raised it included.
function checkThresholds(store, s, reading, thresholds, now) {
    const list = thresholdsOf(thresholds);
    if (!list.length) return [];
    const at = new Date(now).toISOString();
    return store.rtx(() => {
        const known = new Map(store.planAlerts().map(a => [`${a.window}|${a.threshold}`, a]));
        const raised = [];
        for (const [name, w] of Object.entries(reading.windows)) {
            const reached = list.filter(t => w.used >= t && !stillCurrent(known.get(`${name}|${t}`), name, now));
            if (!reached.length) continue;
            const payload = {
                window: name, label: LABELS[name], used: w.used, threshold: reached[reached.length - 1], thresholds: reached,
                resets_at: w.resets_at != null ? new Date(w.resets_at * 1000).toISOString() : null, session: s.name,
            };
            if (name === 'spend_limit') Object.assign(payload, { used_usd: w.used_usd, limit_usd: w.limit_usd, period: w.period });
            const id = store.as('system', () => store.emit('usage.limit', null, payload), null);
            reached.forEach(t => store.setPlanAlert({ window: name, threshold: t, resets_at: w.resets_at, used: w.used, event_id: id, at }));
            raised.push({ id, ...payload });
        }
        return raised;
    });
}

// Keeps a reading, and announces the thresholds it reaches.
function record(store, s, reading, { now = Date.now(), thresholds = [] } = {}) {
    const added = store.savePlanReading(s.id, new Date(now).toISOString(), reading, { heartbeatMs: HEARTBEAT_MS });
    const alerts = checkThresholds(store, s, reading, thresholds, now);
    return { added, alerts };
}

/* ---------- the user's own status line ---------- */

// Claude Code's settings files that can hold a status line, highest precedence first. The board's --settings
// file outranks all of them, so its status line would hide the user's; managed settings outrank the board's,
// and a status line set there replaces ours, readings and all.
function settingsFiles({ projectDir, env = process.env }) {
    const configDir = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
    const files = [];
    if (projectDir) files.push(path.join(projectDir, '.claude', 'settings.local.json'), path.join(projectDir, '.claude', 'settings.json'));
    files.push(path.join(configDir, 'settings.json'));
    return files;
}

const isOurs = command => /\bhook\s+statusline\b/.test(command);

// The status line the user would see without the board: { type, command, padding, ..., file }, or null.
function userStatusLine(opts) {
    for (const file of settingsFiles(opts)) {
        let j;
        try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
        const sl = j && j.statusLine;
        if (!sl || typeof sl !== 'object' || (sl.type && sl.type !== 'command')) continue;
        if (typeof sl.command !== 'string' || !sl.command.trim() || isOurs(sl.command)) continue;
        return { ...sl, file };
    }
    return null;
}

// Runs a status line command as Claude Code would (through a shell, the input on stdin) and resolves to
// { ok, stdout }. It is given a few seconds; Claude Code cancels a status line that is overtaken anyway.
function runCommand(command, text, { cwd, env = process.env, timeoutMs = USER_COMMAND_MS } = {}) {
    return new Promise(resolve => {
        let child, out = '', done = false;
        const finish = ok => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve({ ok, stdout: out });
        };
        const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish(false); }, timeoutMs);
        try {
            child = spawn(command, { shell: true, cwd: cwd && fs.existsSync(cwd) ? cwd : undefined, env, stdio: ['pipe', 'pipe', 'ignore'] });
        } catch {
            return finish(false);
        }
        child.on('error', () => finish(false));
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', d => { if (out.length < 65536) out += d; });
        child.on('close', code => finish(code === 0));
        child.stdin.on('error', () => {}); // a command that does not read its input
        child.stdin.end(text);
    });
}

/* ---------- our own status line ---------- */

function clock(ms, withDay) {
    const d = new Date(ms), p = n => String(n).padStart(2, '0');
    const t = `${p(d.getHours())}:${p(d.getMinutes())}`;
    return withDay ? `${d.toLocaleDateString('en', { weekday: 'short' })} ${t}` : t;
}

// One line: the session, its model and context, and each window with when it resets, coloured as it nears the
// thresholds.
function ownLine(s, reading, thresholds, { color = true, now = Date.now() } = {}) {
    const sgr = code => text => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
    const dim = sgr(2), yellow = sgr(33), red = sgr(31);
    const list = thresholdsOf(thresholds);
    const warn = list.length ? list[0] : 80, alarm = list.length ? list[list.length - 1] : 95;
    const parts = [`${s.name}${s.task_id != null ? ` #${s.task_id}` : ''}`];
    if (reading && reading.model_name) parts.push(reading.model_name);
    if (reading && reading.context && reading.context.used != null) parts.push(`ctx ${Math.round(reading.context.used)}%`);
    for (const name of WINDOWS) {
        const w = reading && reading.windows[name];
        if (!w) continue;
        const pct = `${SHORT[name]} ${Math.round(w.used)}%`;
        const tint = w.used >= alarm ? red : w.used >= warn ? yellow : x => x;
        const reset = w.resets_at != null ? dim(` ↻${clock(w.resets_at * 1000, w.resets_at * 1000 - now > DAY)}`) : '';
        parts.push(tint(pct) + reset);
    }
    return parts.join(dim(' · '));
}

/* ---------- the hook ---------- */

// `kanban hook statusline`: records the reading, then prints the user's status line or ours. Nothing it does may
// show as an error in the session: every failure falls back to printing something.
async function statusline({ home, session, text = '', env = process.env, out = process.stdout, now = Date.now() }) {
    let input = {};
    try { input = text.trim() ? JSON.parse(text) : {}; } catch { /* not JSON: nothing to record */ }
    const ws = input.workspace && typeof input.workspace === 'object' ? input.workspace : {};
    const projectDir = ws.project_dir || input.cwd || process.cwd();
    let theirs = null;
    try { theirs = userStatusLine({ projectDir, env }); } catch { /* unreadable settings: ours, then */ }
    // Theirs starts at once and runs while the reading is recorded.
    const pending = theirs ? runCommand(theirs.command, text, { cwd: ws.current_dir || input.cwd || projectDir, env }) : null;

    let s = { name: 'kanban', task_id: null }, reading = null, thresholds = [], store;
    try {
        reading = parse(input, { now });
        const { Store } = require('./store');
        store = new Store(home);
        store.db.exec('PRAGMA busy_timeout = 1500');
        s = store.sessionOf(session);
        try { thresholds = config.load(home).usage.planThresholds; } catch { /* a broken config file: no thresholds */ }
        record(store, s, reading, { now, thresholds });
    } catch (e) {
        if (env.KANBAN_DEBUG) console.error(`kanban hook statusline: ${e.message}`);
    } finally {
        try { if (store) store.close(); } catch { /* closed */ }
    }

    const r = pending ? await pending : null;
    let line = r && r.ok ? r.stdout : '';
    if (!line) {
        try { line = ownLine(s, reading, thresholds, { now }) + '\n'; } catch { line = `${s.name}\n`; }
    }
    out.write(line);
}

/* ---------- the report ---------- */

// The burn rate of a window over the last `lookbackMs` of readings of the same window, and where it leads: when
// it would reach 100%, and where it would stand when the window resets. Null without enough to go on.
function projection(history, cur, { now = Date.now(), lookbackMs = HOUR, minSpanMs = 10 * MIN } = {}) {
    if (!cur || cur.resets_at == null) return null;
    const resetMs = cur.resets_at * 1000, atMs = Date.parse(cur.at);
    if (resetMs <= now) return null;
    const same = history.filter(h => h.resets_at != null && Math.abs(h.resets_at - cur.resets_at) <= SAME_WINDOW_S && Date.parse(h.at) <= atMs);
    if (!same.length) return null;
    const since = atMs - lookbackMs;
    // The value at the start of the lookback is that of the last reading at or before it (a window's history is a
    // step line); a window that began within the lookback starts at its first reading.
    const before = same.filter(h => Date.parse(h.at) <= since);
    const start = before.length ? { at: since, used: before[before.length - 1].used } : { at: Date.parse(same[0].at), used: same[0].used };
    const span = atMs - start.at;
    if (span < minSpanMs) return null;
    const rate = Math.max(0, (cur.used - start.used) / span); // percent per ms
    const base = { rate_per_hour: rate * HOUR, basis_minutes: Math.round(span / MIN), from: new Date(start.at).toISOString() };
    if (cur.used >= 100) return { ...base, hits_at: cur.at, before_reset: true, at_reset: cur.used };
    if (rate <= 0) return { ...base, hits_at: null, before_reset: false, at_reset: cur.used };
    const hits = atMs + (100 - cur.used) / rate;
    return {
        ...base, hits_at: new Date(hits).toISOString(), before_reset: hits < resetMs,
        at_reset: Math.round((cur.used + rate * (resetMs - atMs)) * 10) / 10,
    };
}

// Groups the reset times seen in a history (epoch seconds) into one per window.
function resetsOf(history) {
    const out = [];
    for (const r of history.map(h => h.resets_at).filter(v => v != null).sort((a, b) => a - b)) {
        if (!out.length || r - out[out.length - 1] > SAME_WINDOW_S) out.push(r);
        else out[out.length - 1] = r;
    }
    return out;
}

// Everything the board, the CLI and the orchestrator need: the account's state per window with its history and
// projection, and each session's latest reading.
function report(store, { now = Date.now() } = {}) {
    const thresholds = thresholdsOf(config.load(store.home).usage.planThresholds);
    const known = new Map(store.sessions().map(s => [s.id, s]));
    const who = id => {
        const s = known.get(id);
        return s ? { id, name: s.name, role: s.role, task_id: s.task_id, status: s.status } : { id, name: `session ${id}`, role: null, task_id: null, status: null };
    };
    const latest = store.planSessions();
    const withLimits = latest.filter(r => r.reading && r.reading.rate_limits);
    const state = !latest.length ? 'none' : !withLimits.length ? 'no-limits' : 'ok';
    const iso = ms => new Date(ms).toISOString();

    const windows = [];
    for (const name of WINDOWS) {
        const src = latest.find(r => r.reading && r.reading.windows && r.reading.windows[name]);
        const from = iso(now - RANGE[name]);
        const history = store.planHistory(name, from).map(h => ({
            at: h.at, used: h.used, resets_at: h.resets_at, session_id: h.session_id, ...(h.extra || {}),
        }));
        if (name === 'spend_limit' && !src && !history.length) continue; // only behind a gateway with a spend limit
        const w = { name, label: LABELS[name], range: { from, to: iso(now) }, thresholds };
        if (!src) {
            Object.assign(w, { state: 'missing', used: null, resets_at: null, at: null, age_ms: null, session: null, history: [], resets: [], projection: null });
            windows.push(w);
            continue;
        }
        const cur = src.reading.windows[name];
        const resetMs = cur.resets_at != null ? cur.resets_at * 1000 : null;
        const age = now - Date.parse(src.at);
        const reset = resetMs != null && resetMs <= now;
        Object.assign(w, {
            state: reset ? 'reset' : age > STALE_MS ? 'stale' : 'ok',
            used: cur.used, resets_at: resetMs != null ? iso(resetMs) : null, at: src.at, age_ms: age, session: who(src.session_id),
            history: history.map(h => ({ ...h, resets_at: h.resets_at != null ? iso(h.resets_at * 1000) : null })),
            resets: resetsOf(history).map(r => r * 1000).filter(ms => ms >= now - RANGE[name] && ms <= now).map(iso),
            projection: reset ? null : projection(history, { ...cur, at: src.at }, { now }),
        });
        if (name === 'spend_limit') Object.assign(w, { used_usd: cur.used_usd ?? null, limit_usd: cur.limit_usd ?? null, period: cur.period || null });
        windows.push(w);
    }

    const newest = latest[0] || null;
    return {
        now: iso(now),
        state,
        thresholds,
        stale_after_ms: STALE_MS,
        newest: newest ? { at: newest.at, session: who(newest.session_id), rate_limits: !!newest.reading.rate_limits } : null,
        windows,
        sessions: latest.slice(0, 30).map(r => ({
            session: who(r.session_id), at: r.at, rate_limits: !!r.reading.rate_limits, windows: r.reading.windows || {},
            model: r.reading.model, model_name: r.reading.model_name, cost_usd: r.reading.cost_usd, context: r.reading.context,
            version: r.reading.version,
        })),
    };
}

// What the top bar needs, sent to every page when a reading comes in.
function summary(r) {
    return {
        now: r.now, state: r.state, thresholds: r.thresholds, newest: r.newest,
        windows: r.windows.map(w => ({ name: w.name, label: w.label, state: w.state, used: w.used, resets_at: w.resets_at, at: w.at, session: w.session && w.session.name })),
    };
}

module.exports = {
    parse, record, checkThresholds, userStatusLine, settingsFiles, runCommand, ownLine, statusline, projection, report, summary,
    thresholdsOf, isOurs, WINDOWS, LABELS, STALE_MS, HEARTBEAT_MS,
};
