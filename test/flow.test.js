'use strict';

const test = require('node:test');
const assert = require('node:assert');
const flow = require('../lib/flow');
const { serve } = require('../lib/server');
const { tracker, fakeSession } = require('./helpers');

const HOUR = 3600e3, DAY = 24 * HOUR;
const T0 = Date.parse('2026-03-02T00:00:00Z'); // a Monday
const iso = t => new Date(t).toISOString();

const COLUMNS = [
    { key: 'backlog', label: 'Backlog', kind: 'queue' },
    { key: 'todo', label: 'To do', kind: 'queue' },
    { key: 'doing', label: 'In progress', kind: 'active', wip_limit: 1 },
    { key: 'review', label: 'Review', kind: 'active' },
    { key: 'done', label: 'Done', kind: 'done' },
];

// A board described as moves: each task is [id, created (days after T0), [[at, column], ...], fields].
function board(specs) {
    const tasks = [], history = [];
    for (const [id, created, moves, fields = {}] of specs) {
        const first = moves[0][1];
        let status = first, prev = null;
        for (const [d, col] of moves) {
            history.push({ task_id: id, at: iso(T0 + d * DAY), field: 'status', old: prev, new: col });
            prev = status = col;
        }
        for (const [d, value] of fields.archived || []) {
            history.push({ task_id: id, at: iso(T0 + d * DAY), field: 'archived', old: value ? '0' : '1', new: value ? '1' : '0' });
        }
        tasks.push({
            id, title: `Task ${id}`, status, type: fields.type || 'feature', tags: fields.tags || [], priority: 'normal',
            archived: !!fields.archivedNow, missing: !!fields.missing, created_at: iso(T0 + created * DAY), updated_at: iso(T0 + created * DAY),
        });
    }
    history.sort((a, b) => a.at.localeCompare(b.at));
    return { columns: COLUMNS, tasks, history };
}

test('percentiles interpolate between ranks', () => {
    assert.strictEqual(flow.percentile([], 50), null);
    assert.strictEqual(flow.percentile([5], 85), 5);
    assert.strictEqual(flow.percentile([4, 1, 3, 2], 50), 2.5);
    assert.strictEqual(flow.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 85), 9.5);
});

test('cycle time runs from the first active column to the last arrival in done; lead time from creation', () => {
    const data = board([
        [1, 0, [[0, 'todo'], [1, 'doing'], [3, 'review'], [4, 'done']]],
        // Sent back from review to doing, then on to done.
        [2, 0, [[0, 'todo'], [2, 'doing'], [4, 'review'], [5, 'doing'], [6, 'review'], [8, 'done']]],
        // Done, reopened into doing, done again.
        [3, 1, [[1, 'backlog'], [2, 'doing'], [3, 'done'], [5, 'doing'], [7, 'done']]],
        // Straight from a queue to done: a lead time but no cycle time.
        [4, 2, [[2, 'todo'], [6, 'done']]],
    ]);
    const f = flow.compute(data, { now: T0 + 9 * DAY, days: 30 });
    const by = Object.fromEntries(f.finished.map(x => [x.id, x]));
    assert.deepStrictEqual(f.finished.map(x => x.id), [1, 4, 3, 2]); // in order of completion
    assert.deepStrictEqual([by[1].cycle, by[1].lead], [3 * DAY, 4 * DAY]);
    assert.deepStrictEqual([by[2].cycle, by[2].lead, by[2].backward, by[2].reopened], [6 * DAY, 8 * DAY, 1, 0]);
    assert.deepStrictEqual([by[3].cycle, by[3].lead, by[3].backward, by[3].reopened], [5 * DAY, 6 * DAY, 1, 1]);
    assert.deepStrictEqual([by[4].cycle, by[4].lead], [null, 4 * DAY]);
    assert.strictEqual(by[2].time_in.doing, 3 * DAY);
    assert.strictEqual(by[2].time_in.review, 3 * DAY);
    assert.deepStrictEqual(f.cycle, { count: 3, median: 5 * DAY, p85: flow.percentile([3, 5, 6].map(d => d * DAY), 85) });
    assert.deepStrictEqual(f.lead, { count: 4, median: 5 * DAY, p85: flow.percentile([4, 4, 6, 8].map(d => d * DAY), 85) });
});

test('a task reopened and not finished again is not counted as done', () => {
    const data = board([[1, 0, [[0, 'todo'], [1, 'doing'], [2, 'done'], [4, 'review']]]]);
    const f = flow.compute(data, { now: T0 + 5 * DAY });
    assert.strictEqual(f.finished.length, 0);
    assert.strictEqual(f.throughput.total, 0);
    assert.deepStrictEqual(f.current.map(x => [x.id, x.column, x.age, x.reopened]), [[1, 'review', DAY, 1]]);
    // On the day it was done it showed in Done; now it is back in Review.
    const day = d => f.cfd.find(p => p.day === iso(T0 + d * DAY)).counts;
    assert.strictEqual(day(2).done, 1);
    assert.strictEqual(day(4).review, 1);
    assert.strictEqual(day(4).done, 0);
});

test('cumulative flow counts each column at the end of each day, leaving out archived and not-yet-created tasks', () => {
    const data = board([
        [1, 0, [[0, 'todo'], [1, 'doing'], [2, 'done']], { archived: [[3, true]], archivedNow: true }],
        [2, 1, [[1, 'todo']]],
        [3, 0, [[0, 'backlog']], { missing: true }],
    ]);
    const f = flow.compute(data, { now: T0 + 3 * DAY + HOUR, days: 4 });
    assert.deepStrictEqual(f.cfd.map(p => p.day), [0, 1, 2, 3].map(d => iso(T0 + d * DAY)));
    assert.deepStrictEqual(f.cfd.map(p => [p.counts.todo, p.counts.doing, p.counts.done, p.counts.backlog]),
        [[1, 0, 0, 0], [1, 1, 0, 0], [1, 0, 1, 0], [1, 0, 0, 0]]);
    assert.strictEqual(f.cfd[3].at, iso(T0 + 3 * DAY + HOUR)); // today ends now
    // Archived tasks are off the board now, but their finish still counts in the period.
    assert.deepStrictEqual(f.current.map(x => x.id), [2]);
    assert.strictEqual(f.throughput.total, 1);
});

test('the period, its days in the local time zone, and weekly throughput', () => {
    const data = board([
        [1, 0, [[0, 'todo'], [1, 'doing'], [2, 'done']]],
        [2, 0, [[0, 'todo'], [1, 'doing'], [9, 'done']]],
        [3, 0, [[0, 'todo'], [1, 'doing'], [10, 'done']]],
    ]);
    const now = T0 + 10 * DAY + 12 * HOUR; // a Thursday
    const f = flow.compute(data, { now, days: 'all', tz: -60 }); // UTC+1
    assert.strictEqual(f.period.start, '2026-03-01T23:00:00.000Z');
    assert.deepStrictEqual(f.throughput.weeks.map(w => [w.week, w.done]), [
        ['2026-03-01T23:00:00.000Z', 1], ['2026-03-08T23:00:00.000Z', 2],
    ]);
    const week = flow.compute(data, { now, days: 7 });
    assert.strictEqual(week.cfd.length, 7);
    assert.deepStrictEqual(week.finished.map(x => x.id), [2, 3]);
});

test('filters by tag and type narrow every figure but the board-wide WIP', () => {
    const data = board([
        [1, 0, [[0, 'doing']], { tags: ['ui'] }],
        [2, 0, [[0, 'doing']], { type: 'bug' }],
        [3, 0, [[0, 'todo'], [1, 'doing'], [2, 'done']], { tags: ['ui'], type: 'bug' }],
    ]);
    const now = T0 + 3 * DAY;
    const ui = flow.compute(data, { now, tag: 'ui' });
    assert.deepStrictEqual(ui.current.map(x => x.id), [1]);
    assert.deepStrictEqual(ui.finished.map(x => x.id), [3]);
    assert.strictEqual(ui.cfd.at(-1).counts.doing, 1);
    const doing = ui.columns.find(c => c.key === 'doing');
    assert.deepStrictEqual([doing.count, doing.wip_limit, doing.peak, doing.days_over], [2, 1, 3, 4]);
    const bugs = flow.compute(data, { now, type: 'bug', tag: 'ui' });
    assert.deepStrictEqual(bugs.finished.map(x => x.id), [3]);
    assert.strictEqual(bugs.current.length, 0);
});

test('a task is stuck when it has sat in an active column longer than the 85th percentile of stays there', () => {
    const specs = [];
    // Five finished stays of 1..5 days in Review make its usual 85th percentile 4.4 days.
    for (let i = 1; i <= 5; i++) specs.push([i, 0, [[0, 'todo'], [10, 'review'], [10 + i, 'done']]]);
    specs.push([6, 0, [[0, 'todo'], [20, 'review']]]); // 5 days in Review: stuck
    specs.push([7, 0, [[0, 'todo'], [21, 'review']]]); // 4 days: fine
    specs.push([8, 0, [[0, 'todo'], [19, 'doing']]]); // 6 days in doing, which has no finished stays to go on: 3 days
    specs.push([9, 0, [[0, 'todo']]]); // 25 days in a queue is never stuck
    const f = flow.compute(board(specs), { now: T0 + 25 * DAY });
    const review = f.columns.find(c => c.key === 'review');
    assert.deepStrictEqual([review.usual.samples, Math.round(review.usual.p85)], [5, Math.round(4.4 * DAY)]);
    assert.strictEqual(f.columns.find(c => c.key === 'doing').usual.threshold, flow.DEFAULT_USUAL);
    assert.deepStrictEqual(f.stuck.map(x => [x.id, x.column, x.age]), [[8, 'doing', 6 * DAY], [6, 'review', 5 * DAY]]);
    assert.strictEqual(f.current.find(x => x.id === 9).over, false);
});

test('history from before kanban recorded first columns, and renamed and removed columns', () => {
    const data = board([[1, 0, [[0, 'todo'], [1, 'doing'], [2, 'done']]], [2, 0, [[0, 'todo'], [1, 'wip'], [2, 'review']]]]);
    // Task 1 has no creation row: its first move's `old` says where it started.
    data.history = data.history.filter(h => !(h.task_id === 1 && h.old == null));
    // Task 2 went through "wip", a column since removed. Task 3 sits in a column renamed from "inprog" to "doing"
    // after it moved there.
    data.tasks.push({ id: 3, title: 'Task 3', status: 'doing', type: 'feature', tags: [], archived: false, missing: false,
        created_at: iso(T0), updated_at: iso(T0) });
    data.history.push({ task_id: 3, at: iso(T0), field: 'status', old: null, new: 'todo' },
        { task_id: 3, at: iso(T0 + DAY), field: 'status', old: 'todo', new: 'inprog' });
    const f = flow.compute(data, { now: T0 + 3 * DAY, days: 4 });
    const one = f.finished.find(x => x.id === 1);
    assert.deepStrictEqual([one.cycle, one.lead, one.time_in.todo], [DAY, 2 * DAY, DAY]);
    assert.deepStrictEqual(f.current.find(x => x.id === 3).time_in, { todo: DAY, doing: 2 * DAY });
    const wip = f.columns.find(c => c.key === 'wip');
    assert.deepStrictEqual([wip.removed, wip.kind], [true, 'queue']);
    assert.strictEqual(f.cfd[1].counts.wip, 1);
    assert.ok(!f.columns.some(c => c.key === 'inprog'));
});

test('a task with no history at all has sat in its column since it was created', () => {
    const data = board([[1, 0, [[0, 'review']]]]);
    data.history = [];
    const f = flow.compute(data, { now: T0 + 4 * DAY });
    assert.deepStrictEqual(f.current.map(x => [x.id, x.column, x.age]), [[1, 'review', 4 * DAY]]);
    assert.strictEqual(f.stuck.length, 1);
});

test('a timeline merges moves from history with sessions, claims and messages from events', () => {
    const { history, tasks } = board([[1, 0, [[0, 'todo'], [1, 'doing'], [2, 'review'], [3, 'doing'], [4, 'done']]]]);
    history.splice(1, 0, { task_id: 1, at: iso(T0), field: 'tags', old: '', new: 'ui' });
    const events = [
        { id: 10, at: iso(T0 + DAY), type: 'session.started', actor: 'user', payload: { name: 't1-claude' } },
        { id: 11, at: iso(T0 + DAY + HOUR), type: 'session.busy', actor: 'agent:t1-claude', payload: { name: 't1-claude' } },
        { id: 12, at: iso(T0 + DAY + 2 * HOUR), type: 'session.waiting', actor: 'agent:t1-claude', payload: { name: 't1-claude', reason: 'A question' } },
        { id: 13, at: iso(T0 + 2 * DAY + HOUR), type: 'message.sent', actor: 'user', payload: { text: 'Review of #1', to: 't1-claude', review: 4 } },
        { id: 14, at: iso(T0 + 3 * DAY), type: 'task.moved', actor: 'user', payload: { from: 'review', to: 'doing' } },
    ];
    const tl = flow.timelineOf({ columns: COLUMNS, task: tasks[0], history, events }, { now: T0 + 5 * DAY });
    assert.deepStrictEqual(tl.entries.map(e => e.kind), ['created', 'changed', 'moved', 'session.started', 'session.waiting',
        'moved', 'message.sent', 'moved', 'moved']);
    const back = tl.entries.filter(e => e.kind === 'moved')[2];
    assert.deepStrictEqual([back.from, back.to, back.after, back.to_label], ['review', 'doing', DAY, 'In progress']);
    assert.strictEqual(tl.entries[4].reason, 'A question');
    assert.strictEqual(tl.entries[6].review, 4);
    assert.deepStrictEqual(tl.stays.map(s => [s.column, s.duration]), [['todo', DAY], ['doing', DAY], ['review', DAY], ['doing', DAY], ['done', DAY]]);
    assert.strictEqual(tl.events_since, iso(T0 + DAY));
});

test('flow and timeline over a real store and over HTTP', async t => {
    const { store } = tracker(t, { actor: 'user' });
    const a = store.add('Goes back and forth', { status: 'todo', tags: ['ui'] });
    const b = store.add('Waits', { status: 'todo', type: 'bug' });
    store.move(a, 'doing');
    store.move(a, 'review');
    store.move(a, 'doing');
    store.move(a, 'done');
    store.move(a, 'review'); // reopened
    store.move(a, 'done');
    const s = fakeSession(store, { name: 't1-shell', task_id: a });
    store.setSessionStatus(s.id, 'idle');
    store.post(a, 'Looks good');

    const f = flow.flow(store, { days: 7 });
    const done = f.finished.find(x => x.id === a);
    assert.deepStrictEqual([done.reopened, done.backward], [1, 2]);
    assert.ok(done.cycle >= 0 && done.lead >= done.cycle);
    assert.deepStrictEqual(f.current.map(x => x.id), [b]);
    // The numbers agree with `kanban history`.
    const moves = store.history(a).filter(h => h.field === 'status');
    assert.strictEqual(done.started, moves[1].at);
    assert.strictEqual(done.completed, moves.at(-1).at);
    assert.strictEqual(done.cycle, Date.parse(moves.at(-1).at) - Date.parse(moves[1].at));

    const tl = flow.timeline(store, a);
    assert.deepStrictEqual(tl.entries.filter(e => e.kind === 'moved').map(e => e.to), ['doing', 'review', 'doing', 'done', 'review', 'done']);
    assert.ok(tl.entries.some(e => e.kind === 'session.idle' && e.session === 't1-shell'));
    assert.ok(tl.entries.some(e => e.kind === 'message.posted' && e.text === 'Looks good'));

    const log = console.log;
    console.log = () => {};
    const srv = serve(store, { port: 0 });
    await new Promise(r => srv.once('listening', r));
    console.log = log;
    t.after(() => new Promise(r => srv.close(r)));
    const base = `http://127.0.0.1:${srv.address().port}`;
    const api = async url => { const r = await fetch(base + url); return { status: r.status, body: await r.json() }; };
    const res = await api('/api/flow?days=14&type=bug&tz=-60');
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual([res.body.period.days, res.body.period.tz, res.body.filters.type], [14, -60, 'bug']);
    assert.deepStrictEqual(res.body.current.map(x => x.id), [b]);
    assert.strictEqual((await api('/api/flow?days=all')).body.period.days, 'all');
    const timeline = await api(`/api/tasks/${a}/timeline`);
    assert.strictEqual(timeline.status, 200);
    assert.strictEqual(timeline.body.id, a);
    assert.strictEqual((await api('/api/tasks/999/timeline')).status, 404);
});
