'use strict';

// How work flows across the board: where tasks sit, how long they take, and where they get stuck.
//
// Everything here is computed from the history table, the record `kanban history` prints. History lives in
// kanban.jsonl as well as kanban.db, so it reaches back to a task's creation, unlike the events table, which is
// local to this checkout and is pruned. A task's timeline adds what only events know: its agent sessions,
// claims and messages, as far back as they are kept.
//
// The computation (compute, timelineOf) is pure, over plain rows, so tests can feed it any history. load()
// and timeline() read those rows from a store.

const DAY = 864e5;
// A column needs this many finished stays before its 85th percentile says what is usual there.
const MIN_SAMPLES = 5;
// Until then, a task is stuck in an active column after this long.
const DEFAULT_USUAL = 3 * DAY;
const PERIODS = { '7': 7, '14': 14, '30': 30, '90': 90, '180': 180, '365': 365 };

const ms = iso => Date.parse(iso);

// The p-th percentile (0-100) of a list of numbers, interpolating between the two nearest ranks.
function percentile(values, p) {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const rank = (p / 100) * (sorted.length - 1);
    const lo = Math.floor(rank), hi = Math.ceil(rank);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
}

function stats(values) {
    return { count: values.length, median: percentile(values, 50), p85: percentile(values, 85) };
}

// Local midnight on or before t, for a zone `tz` minutes behind UTC (Date#getTimezoneOffset's sign).
function dayStart(t, tz) {
    const local = t - tz * 6e4;
    return local - (((local % DAY) + DAY) % DAY) + tz * 6e4;
}

// Monday 00:00 local on or before t.
function weekStart(t, tz) {
    const d = dayStart(t, tz);
    const weekday = new Date(d - tz * 6e4).getUTCDay(); // 0 is Sunday
    return d - ((weekday + 6) % 7) * DAY;
}

// One task's path across the board: the stays in each column (from, to; to is null for the current one), and
// the spans it was archived. History written before kanban recorded a task's first column starts at the
// `old` of its first move; a task with no moves at all has sat in its current column since it was created.
function pathOf(task, rows, rename) {
    const created = ms(task.created_at);
    const status = rows.filter(r => r.field === 'status');
    const key = k => rename.get(k) || k;
    let first = task.status;
    if (status.length) first = status[0].old == null ? status[0].new : status[0].old;
    const stays = [{ column: key(first), from: created, to: null }];
    for (const r of status) {
        if (r.old == null && stays.length === 1 && stays[0].from === created && key(r.new) === stays[0].column) continue;
        const at = Math.max(ms(r.at), stays[stays.length - 1].from);
        if (key(r.new) === stays[stays.length - 1].column) continue;
        stays[stays.length - 1].to = at;
        stays.push({ column: key(r.new), from: at, to: null });
    }
    const archived = [];
    let open = null;
    for (const r of rows.filter(r => r.field === 'archived')) {
        if (r.new === '1' && open == null) open = ms(r.at);
        else if (r.new === '0' && open != null) { archived.push([open, ms(r.at)]); open = null; }
    }
    // Archived before kanban recorded it: since its last change, the best guess there is.
    if (task.archived && open == null && !archived.some(([, to]) => to == null)) open = ms(task.updated_at);
    if (open != null) archived.push([open, null]);
    return { stays, archived };
}

// A column can be renamed, and history keeps the old key. A task whose history ends in a column that no longer
// exists, while the task sits in one, tells which key became which.
function renames(tasks, byTask, known) {
    const map = new Map();
    for (const t of tasks) {
        const moves = (byTask.get(t.id) || []).filter(r => r.field === 'status');
        const last = moves.length ? moves[moves.length - 1].new : null;
        if (last && !known.has(last) && known.has(t.status) && !map.has(last)) map.set(last, t.status);
    }
    return map;
}

function at(path, t) {
    if (path.archived.some(([from, to]) => from <= t && (to == null || t < to))) return null;
    for (let i = path.stays.length - 1; i >= 0; i--) {
        if (path.stays[i].from <= t) return path.stays[i].column;
    }
    return null;
}

// columns: the board's columns in order ({key, label, kind, wip_limit}). tasks: every task ({id, title, status,
// type, tags, archived, missing, created_at, updated_at}). history: the history rows of every task ({task_id, at,
// field, old, new}) in order. Options: tag, type (filters), days (the period, or 'all'), now (ms), tz (minutes,
// as getTimezoneOffset gives it).
function compute({ columns, tasks, history }, { tag, type, days = 30, now = Date.now(), tz = 0 } = {}) {
    const byTask = new Map();
    for (const r of history) {
        if (!byTask.has(r.task_id)) byTask.set(r.task_id, []);
        byTask.get(r.task_id).push(r);
    }
    const known = new Set(columns.map(c => c.key));
    const rename = renames(tasks, byTask, known);
    const cols = columns.map(c => ({ key: c.key, label: c.label, kind: c.kind, wip_limit: c.wip_limit ?? null }));
    const kindOf = new Map(cols.map(c => [c.key, c.kind]));
    const order = new Map(cols.map((c, i) => [c.key, i]));

    // Every task the board shows or has shown: a task whose file has gone is left out, as the board leaves it out.
    const all = tasks.filter(t => !t.missing).map(t => {
        const path = pathOf(t, byTask.get(t.id) || [], rename);
        for (const s of path.stays) {
            // A column that was removed: keep its history under its old key.
            if (!kindOf.has(s.column)) {
                cols.push({ key: s.column, label: s.column, kind: 'queue', wip_limit: null, removed: true });
                kindOf.set(s.column, 'queue');
                order.set(s.column, cols.length - 1);
            }
        }
        return { task: t, path, ...measure(t, path, kindOf, order, now) };
    });
    const matches = x => (!tag || (x.task.tags || []).includes(tag)) && (!type || x.task.type === type);
    const shown = all.filter(matches);

    // The period: whole local days, ending today.
    const end = now;
    const earliest = shown.length ? Math.min(...shown.map(x => x.path.stays[0].from)) : now;
    const span = days === 'all' ? null : Math.max(1, Number(days) || 30);
    const start = span == null ? dayStart(Math.min(earliest, now), tz) : dayStart(now, tz) - (span - 1) * DAY;
    const inPeriod = t => t != null && t >= start && t <= end;

    // Cumulative flow: tasks in each column at the end of each day (now, for today).
    const cfd = [];
    const wip = new Map(cols.map(c => [c.key, { peak: 0, daysOver: 0 }]));
    for (let d = start; d <= end; d += DAY) {
        const t = Math.min(d + DAY - 1, end);
        const counts = Object.fromEntries(cols.map(c => [c.key, 0]));
        const everyone = Object.fromEntries(cols.map(c => [c.key, 0]));
        for (const x of all) {
            const col = at(x.path, t);
            if (col == null) continue;
            everyone[col]++;
            if (matches(x)) counts[col]++;
        }
        cfd.push({ day: new Date(d).toISOString(), at: new Date(t).toISOString(), counts });
        for (const c of cols) {
            const w = wip.get(c.key);
            w.peak = Math.max(w.peak, everyone[c.key]);
            if (c.wip_limit && everyone[c.key] > c.wip_limit) w.daysOver++;
        }
    }

    // What a stay in each column usually lasts: the 85th percentile of the finished stays there, across the board.
    // Only active columns have a threshold: waiting in a queue is what queues are for.
    const usual = {};
    for (const c of cols) {
        const done = [];
        for (const x of all) for (const s of x.path.stays) if (s.column === c.key && s.to != null) done.push(s.to - s.from);
        const p85 = done.length >= MIN_SAMPLES ? percentile(done, 85) : null;
        usual[c.key] = { samples: done.length, p85, threshold: c.kind === 'active' ? (p85 ?? DEFAULT_USUAL) : null };
    }

    // Cycle and lead times of the tasks finished in the period, and how many finished each week.
    const finished = shown.filter(x => inPeriod(x.completed));
    const weeks = [];
    for (let w = weekStart(start, tz); w <= end; w += 7 * DAY) weeks.push({ week: new Date(w).toISOString(), done: 0 });
    for (const x of finished) {
        const i = Math.floor((weekStart(x.completed, tz) - weekStart(start, tz)) / (7 * DAY) + 0.5);
        if (weeks[i]) weeks[i].done++;
    }

    // Tasks on the board and not done: how long each has sat where it is, against what is usual there.
    const current = shown.filter(x => !x.task.archived && at(x.path, now) != null && kindOf.get(x.current.column) !== 'done').map(x => {
        const column = x.current.column;
        const threshold = usual[column] && usual[column].threshold;
        return { ...row(x), column, age: x.current.age, usual: threshold ?? null, over: threshold != null && x.current.age > threshold };
    });

    return {
        now: new Date(now).toISOString(),
        period: { days: span ?? 'all', start: new Date(start).toISOString(), end: new Date(end).toISOString(), tz },
        filters: { tag: tag || null, type: type || null },
        facets: {
            tags: [...new Set(all.flatMap(x => x.task.tags || []))].sort(),
            types: [...new Set(all.map(x => x.task.type))].sort(),
        },
        columns: cols.map(c => ({
            ...c, count: all.filter(x => !x.task.archived && at(x.path, now) === c.key).length,
            peak: wip.get(c.key).peak, days_over: wip.get(c.key).daysOver, usual: usual[c.key],
        })),
        cfd,
        throughput: { weeks, total: finished.length },
        cycle: stats(finished.filter(x => x.cycle != null).map(x => x.cycle)),
        lead: stats(finished.map(x => x.lead)),
        finished: finished.sort((a, b) => a.completed - b.completed).map(x => ({ ...row(x), completed: iso(x.completed), cycle: x.cycle, lead: x.lead })),
        current: current.sort((a, b) => (order.get(a.column) - order.get(b.column)) || b.age - a.age),
        stuck: current.filter(x => x.over && kindOf.get(x.column) === 'active').sort((a, b) => b.age / b.usual - a.age / a.usual),
    };
}

const iso = t => (t == null ? null : new Date(t).toISOString());

function row(x) {
    const t = x.task;
    return {
        id: t.id, title: t.title, type: t.type, tags: t.tags || [], priority: t.priority, status: t.status,
        created: t.created_at, started: iso(x.started), time_in: x.timeIn, reopened: x.reopened, backward: x.backward,
    };
}

// One task's numbers. Started is the first time it entered an active column. Completed is when it last arrived
// in a done column, if it is in one now: a task reopened and finished again counts from its first start to its
// last finish. Moves to an earlier column count as backward; leaving a done column counts as reopening.
function measure(task, path, kindOf, order, now) {
    const timeIn = {};
    let started = null, reopened = 0, backward = 0;
    path.stays.forEach((s, i) => {
        timeIn[s.column] = (timeIn[s.column] || 0) + ((s.to ?? now) - s.from);
        if (started == null && kindOf.get(s.column) === 'active') started = s.from;
        if (i > 0) {
            const prev = path.stays[i - 1].column;
            if (order.get(s.column) < order.get(prev)) backward++;
            if (kindOf.get(prev) === 'done' && kindOf.get(s.column) !== 'done') reopened++;
        }
    });
    let completed = null;
    for (let i = path.stays.length - 1; i >= 0 && kindOf.get(path.stays[i].column) === 'done'; i--) completed = path.stays[i].from;
    // A task that went straight from a queue to done was never worked on the board: it has a lead time only.
    const cycle = completed != null && started != null && started <= completed ? completed - started : null;
    const lead = completed != null ? completed - path.stays[0].from : null;
    const last = path.stays[path.stays.length - 1];
    return { timeIn, started, completed, cycle, lead, reopened, backward, current: { column: last.column, age: now - last.from } };
}

// The events a timeline shows: agent sessions (not every busy turn), claims and messages. Moves and field changes
// come from history, which keeps them for good.
const TIMELINE_EVENTS = new Set(['session.started', 'session.idle', 'session.waiting', 'session.exited', 'session.lost',
    'task.claimed', 'task.released', 'message.posted', 'message.sent', 'task.missing', 'task.restored']);

// One task's timeline, oldest first: each entry {at, kind, actor, ...}. Moves carry the column left and how long
// the task sat there. stays is the path across the columns, for drawing it as a strip.
function timelineOf({ columns, task, history, events }, { now = Date.now() } = {}) {
    const known = new Set(columns.map(c => c.key));
    const rename = renames([task], new Map([[task.id, history]]), known);
    const path = pathOf(task, history, rename);
    const label = k => (columns.find(c => c.key === k) || {}).label || k;
    const entries = [];
    const stayFrom = new Map(path.stays.map((s, i) => [i, s]));
    let stay = 0;
    let createdSeen = false;
    for (const h of history) {
        if (h.field === 'status') {
            const to = rename.get(h.new) || h.new;
            if (h.old == null && !createdSeen) {
                createdSeen = true;
                entries.push({ at: h.at, kind: 'created', actor: h.actor || null, column: to, label: label(to) });
                continue;
            }
            const prev = stayFrom.get(stay);
            if (!prev || prev.column === to) continue;
            stay++;
            const from = prev.column;
            entries.push({ at: h.at, kind: 'moved', actor: h.actor || null, from, to, from_label: label(from), to_label: label(to),
                after: Math.max(0, ms(h.at) - prev.from) });
        } else if (h.field === 'archived') {
            entries.push({ at: h.at, kind: h.new === '1' ? 'archived' : 'unarchived', actor: h.actor || null });
        } else {
            entries.push({ at: h.at, kind: 'changed', actor: h.actor || null, field: h.field, old: h.old, new: h.new });
        }
    }
    if (!createdSeen) entries.unshift({ at: task.created_at, kind: 'created', actor: null, column: path.stays[0].column, label: label(path.stays[0].column) });
    for (const e of events) {
        if (!TIMELINE_EVENTS.has(e.type)) continue;
        const p = e.payload || {};
        const entry = { at: e.at, kind: e.type, actor: e.actor, event: e.id };
        if (e.type.startsWith('session.')) Object.assign(entry, { session: p.name, reason: p.reason || null, exit_code: p.exit_code ?? null, resumed: !!p.resumed });
        else if (e.type.startsWith('message.')) Object.assign(entry, { text: p.text, to: p.to || null, review: p.review || null });
        else if (e.type.startsWith('task.')) Object.assign(entry, { by: p.actor || null });
        entries.push(entry);
    }
    entries.sort((a, b) => ms(a.at) - ms(b.at) || (a.event || 0) - (b.event || 0));
    const oldestEvent = events.length ? events.reduce((m, e) => (e.at < m ? e.at : m), events[0].at) : null;
    return {
        id: task.id,
        now: new Date(now).toISOString(),
        stays: path.stays.map(s => ({ column: s.column, label: label(s.column), from: iso(s.from), to: iso(s.to), duration: (s.to ?? now) - s.from })),
        archived: path.archived.map(([from, to]) => ({ from: iso(from), to: iso(to) })),
        entries,
        events_since: oldestEvent,
    };
}

/* ---------- reading the store ---------- */

function load(store) {
    store.sync();
    const columns = store.columns().map(c => ({ key: c.key, label: c.label, kind: c.kind, wip_limit: c.wip_limit }));
    const tasks = store.list({ archived: true, missing: true });
    const history = store.db.prepare(`SELECT task_id, at, field, old, new, actor FROM history
        WHERE field IN ('status', 'archived') ORDER BY at, id`).all().map(r => ({ ...r }));
    return { columns, tasks, history };
}

function flow(store, options = {}) {
    return compute(load(store), options);
}

function timeline(store, ref, { now } = {}) {
    store.sync();
    const id = store.resolve(ref);
    const task = store.get(id, { body: false });
    const columns = store.columns().map(c => ({ key: c.key, label: c.label, kind: c.kind }));
    const events = store.events({ task: id, limit: 5000 });
    return timelineOf({ columns, task, history: store.history(id), events }, { now });
}

// Query-string options for flow(): ?tag=&type=&days=30|all&tz=-60
function options(params) {
    const days = params.get('days');
    return {
        tag: params.get('tag') || undefined,
        type: params.get('type') || undefined,
        days: days === 'all' ? 'all' : PERIODS[days] || Number(days) || 30,
        tz: Number(params.get('tz')) || 0,
    };
}

module.exports = { compute, timelineOf, flow, timeline, options, percentile, DEFAULT_USUAL, MIN_SAMPLES };
