'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tracker, fakeSession } = require('./helpers');
const usage = require('../lib/usage');
const config = require('../lib/config');
const { serve } = require('../lib/server');

const KANBAN = path.join(__dirname, '..', 'kanban.js');
const NOW = Date.parse('2026-12-18T12:00:00Z');

/* ---------- sample transcripts, counted by hand below ---------- */

let n = 0;
const entry = (type, at, fields) => ({ type, uuid: `u${++n}`, timestamp: `2026-12-18T${at}:00.000Z`, sessionId: 'abc', ...fields });
const tokens = (input, output, read, write, extra = {}) => ({
    input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write, ...extra,
});
const call = (at, id, u, { model = 'claude-opus-5-5', ...fields } = {}) => entry('assistant', at, {
    message: { model, id, type: 'message', role: 'assistant', content: [{ type: 'text', text: 'x' }], usage: u }, ...fields,
});
const user = (at, text) => entry('user', at, { message: { role: 'user', content: text } });
const lines = entries => entries.map(e => JSON.stringify(e) + '\n').join('');

// Task #1's session. Hour 10: msg_1 is written as three lines carrying the same usage (counted once); msg_2's
// second line has its final output (40, not 10); a subagent's inline sidechain call counts; synthetic and error
// lines do not. Hour 11: msg_3 writes to the one-hour cache, msg_4 runs in fast mode.
function mainFile() {
    const u1 = tokens(3, 120, 15000, 2000);
    return [
        user('10:00', 'Fix it'),
        call('10:01', 'msg_1', u1), call('10:01', 'msg_1', u1), call('10:02', 'msg_1', u1),
        call('10:03', 'msg_2', tokens(1, 10, 17000, 0)),
        call('10:04', 'msg_2', tokens(1, 40, 17000, 0)),
        call('10:05', 'msg_side', tokens(5, 5, 0, 0), { isSidechain: true }),
        call('10:06', 'msg_syn', tokens(0, 0, 0, 0), { model: '<synthetic>' }),
        entry('assistant', '10:07', { isApiErrorMessage: true, message: { model: '<synthetic>', content: [{ type: 'text', text: 'API Error' }] } }),
        call('11:10', 'msg_3', tokens(2, 30, 9000, 500, { cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 500 } })),
        call('11:20', 'msg_4', tokens(2, 20, 9500, 0, { speed: 'fast' })),
    ];
}

// The same session's subagent, in its own file: a Haiku call, and one whose prompt is over 100,000 tokens.
function subagentFile() {
    return [
        call('11:30', 'msg_h1', tokens(10, 100, 0, 1000), { model: 'claude-haiku-5-5', isSidechain: true }),
        call('11:40', 'msg_h2', tokens(50, 200, 120000, 0), { model: 'claude-haiku-5-5', isSidechain: true }),
    ];
}

// Costs per million tokens, from the default table: Opus 5.5 is 4 in, 20 out, 0.2 cache read, 5 cache write
// (8 for an hour), twice that in fast mode; Haiku 5.5 is 0.1/0.5/0.01/0.125, or 0.5/2.5/0.05 past 100k prompt
// tokens; Sonnet 5.5 is 2/10/0.1/2.5.
const M = 1e6;
const COST = {
    msg_1: (3 * 4 + 120 * 20 + 15000 * 0.2 + 2000 * 5) / M,
    msg_2: (1 * 4 + 40 * 20 + 17000 * 0.2) / M,
    msg_side: (5 * 4 + 5 * 20) / M,
    msg_3: (2 * 4 + 30 * 20 + 9000 * 0.2 + 500 * 8) / M,
    msg_4: ((2 * 4 + 20 * 20 + 9500 * 0.2) * 2) / M,
    msg_h1: (10 * 0.1 + 100 * 0.5 + 1000 * 0.125) / M,
    msg_h2: (50 * 0.5 + 200 * 2.5 + 120000 * 0.05) / M,
    msg_o1: (4 * 2 + 50 * 10 + 2000 * 0.1 + 100 * 2.5) / M,
};
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1e-12, `${what}: ${actual} is not ${expected}`);

// A board with three sessions: task #1's (transcript and subagent), the orchestrator (Sonnet), and task #2's (a
// model with no price).
function board(t) {
    const { home, store } = tracker(t);
    const dir = path.join(home, 'transcripts');
    fs.mkdirSync(path.join(dir, 'abc', 'subagents'), { recursive: true });
    const files = {
        main: path.join(dir, 'abc.jsonl'),
        sub: path.join(dir, 'abc', 'subagents', 'agent-1.jsonl'),
        orch: path.join(dir, 'orch.jsonl'),
        other: path.join(dir, 'other.jsonl'),
    };
    fs.writeFileSync(files.main, lines(mainFile()));
    fs.writeFileSync(files.sub, lines(subagentFile()));
    fs.writeFileSync(files.orch, lines([call('10:30', 'msg_o1', tokens(4, 50, 2000, 100), { model: 'claude-sonnet-5-5' })]));
    fs.writeFileSync(files.other, lines([call('09:00', 'msg_x', tokens(100, 10, 0, 0), { model: 'gpt-x' })]));
    const one = store.add('First task');
    const two = store.add('Second task');
    const withFile = (fields, file) => {
        const s = fakeSession(store, fields);
        store.updateSession(s.id, { transcripts: JSON.stringify([file]) });
        return s;
    };
    const sessions = {
        a: withFile({ name: 't1-claude', task_id: one }, files.main),
        o: withFile({ name: 'orchestrator', role: 'orchestrator' }, files.orch),
        b: withFile({ name: 't2-claude', task_id: two }, files.other),
    };
    return { home, store, files, sessions, one, two };
}

/* ---------- aggregation ---------- */

test('usage totals match a hand count: each call once, its last line, subagents included', t => {
    const { store, sessions, one, two } = board(t);
    const r = usage.report(store, { now: NOW });
    const opus = COST.msg_1 + COST.msg_2 + COST.msg_side + COST.msg_3 + COST.msg_4;
    const haiku = COST.msg_h1 + COST.msg_h2;

    assert.strictEqual(r.totals.calls, 5 + 2 + 1 + 1);
    assert.strictEqual(r.totals.input, 3 + 1 + 5 + 2 + 2 + 10 + 50 + 4 + 100);
    assert.strictEqual(r.totals.output, 120 + 40 + 5 + 30 + 20 + 100 + 200 + 50 + 10);
    assert.strictEqual(r.totals.cache_read, 15000 + 17000 + 9000 + 9500 + 120000 + 2000);
    assert.strictEqual(r.totals.cache_write, 2000 + 500 + 1000 + 100);
    assert.strictEqual(r.totals.cache_write_1h, 500);
    assert.strictEqual(r.totals.unpriced, 110, 'gpt-x has no price');
    near(r.totals.cost, opus + haiku + COST.msg_o1, 'total cost');
    assert.deepStrictEqual(r.unpriced, ['gpt-x']);

    const model = id => r.models.find(m => m.model === id);
    assert.strictEqual(model('claude-opus-5-5').calls, 5);
    near(model('claude-opus-5-5').cost, opus, 'opus');
    near(model('claude-haiku-5-5').cost, haiku, 'haiku, one call at its long-prompt rates');
    assert.strictEqual(model('gpt-x').price, null);
    assert.deepStrictEqual(r.model_order, ['gpt-x', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'], 'first used first');

    // By task, with the orchestrator on its own; by session.
    assert.deepStrictEqual(r.tasks.map(x => [x.task_id, x.title, x.calls, x.sessions]),
        [[one, 'First task', 7, [sessions.a.id]], [two, 'Second task', 1, [sessions.b.id]]]);
    near(r.tasks[0].cost, opus + haiku, 'task #1');
    assert.strictEqual(r.orchestrator.calls, 1);
    near(r.orchestrator.cost, COST.msg_o1, 'orchestrator');
    const a = r.sessions.find(s => s.id === sessions.a.id);
    assert.deepStrictEqual([a.name, a.files, a.gone, a.models.sort()], ['t1-claude', 2, 0, ['claude-haiku-5-5', 'claude-opus-5-5']]);
    assert.strictEqual(a.last_at, '2026-12-18T12:00:00.000Z', 'the end of its last hour of use');
    assert.strictEqual(r.sessions.find(s => s.id === sessions.o.id).role, 'orchestrator');

    // Over time: by day for a long period, by hour for today.
    assert.deepStrictEqual(r.series.map(p => [p.at, p.calls]), [['2026-12-18T00:00:00.000Z', 9]]);
    const today = usage.report(store, { from: usage.since('today', { now: NOW }), now: NOW, refresh: false });
    assert.strictEqual(today.period.unit, 'hour');
    assert.strictEqual(today.series.length, 13, 'every hour from midnight to noon, empty ones too');
    const hour = h => today.series.find(p => p.at === `2026-12-18T${h}:00:00.000Z`);
    assert.deepStrictEqual([hour('09').calls, hour('10').calls, hour('11').calls, hour('08').calls], [1, 4, 4, 0]);
    near(hour('10').models['claude-opus-5-5'].cost, COST.msg_1 + COST.msg_2 + COST.msg_side, 'opus at 10');
    near(hour('11').cost, COST.msg_3 + COST.msg_4 + haiku, 'all of 11');

    // A period leaves out what came before it; a task, the other sessions.
    const late = usage.report(store, { from: Date.parse('2026-12-18T11:00:00Z'), now: NOW, refresh: false });
    assert.strictEqual(late.totals.calls, 4);
    const mine = usage.report(store, { task: two, now: NOW, refresh: false });
    assert.deepStrictEqual([mine.task, mine.totals.calls, mine.sessions.map(s => s.name), mine.orchestrator.calls], [two, 1, ['t2-claude'], 0]);
    assert.ok(mine.model_order.includes('claude-opus-5-5'), 'colors follow every model, whatever the filter');
});

test('periods: today, days, hours, dates, all', () => {
    const now = Date.parse('2026-12-18T15:30:00Z');
    assert.strictEqual(usage.since('all', { now }), null);
    assert.strictEqual(usage.since(undefined, { now }), null);
    assert.strictEqual(usage.since('today', { now }), Date.parse('2026-12-18T00:00:00Z'));
    assert.strictEqual(usage.since('today', { now, tz: 300 }), Date.parse('2026-12-18T05:00:00Z'), 'local midnight, 5 hours behind UTC');
    assert.strictEqual(usage.since('7d', { now }), Date.parse('2026-12-12T00:00:00Z'), 'today and the 6 days before');
    assert.strictEqual(usage.since('24h', { now }), now - 24 * 36e5);
    assert.strictEqual(usage.since('2026-12-01', { now, tz: -60 }), Date.parse('2026-11-30T23:00:00Z'));
    assert.throws(() => usage.since('soon'), /not a period/);
});

/* ---------- prices ---------- */

test('prices come from kanban.config.json over the defaults, matched by model id or its start', t => {
    const { home } = tracker(t);
    const defaults = config.load(home).usage;
    assert.strictEqual(defaults.currency, 'USD');
    assert.strictEqual(usage.priceOf(defaults.prices, 'claude-opus-5-5').key, 'claude-opus-5-5');
    assert.strictEqual(usage.priceOf(defaults.prices, 'claude-opus-5-5-20270101').key, 'claude-opus-5-5', 'a dated id');
    assert.strictEqual(usage.priceOf(defaults.prices, 'claude-opus-5-20260601').key, 'claude-opus-5', 'not claude-opus-5-5');
    assert.strictEqual(usage.priceOf(defaults.prices, 'us.anthropic.claude-sonnet-5-5').key, 'claude-sonnet-5-5', 'a provider prefix');
    assert.strictEqual(usage.priceOf(defaults.prices, 'claude-haiku-5-5x'), null, 'only at a boundary');

    fs.writeFileSync(path.join(home, 'kanban.config.json'), JSON.stringify({
        usage: { currency: 'EUR', prices: { 'claude-opus-5-5': null, 'my-model': { input: 1, output: 2 } } },
    }));
    const own = config.load(home).usage;
    assert.strictEqual(own.currency, 'EUR');
    assert.strictEqual(usage.priceOf(own.prices, 'claude-opus-5-5').key, 'claude-opus-5', 'removed: the next entry it starts with');
    const p = usage.priceOf(own.prices, 'my-model').price;
    // Cache rates left out are 0.1x, 1.25x and 2x input; [calls, input, output, read, write, write_1h].
    near(usage.costOf(p, '', [1, 1e6, 1e6, 1e6, 3e6, 1e6]), 1 + 2 + 0.1 + 2 * 1.25 + 1 * 2, 'default cache rates');
    near(usage.costOf(p, 'f', [1, 1e6, 0, 0, 0, 0]), 1, 'no fast multiplier unless the entry has one');

    fs.writeFileSync(path.join(home, 'kanban.config.json'), JSON.stringify({ usage: { prices: { x: { input: 'cheap' } } } }));
    assert.throws(() => config.load(home), /"input" and "output" numbers/);
});

test('a changed price changes past estimates; a model without one is counted but not costed', t => {
    const { home, store } = board(t);
    fs.writeFileSync(path.join(home, 'kanban.config.json'), JSON.stringify({ usage: { prices: { 'gpt-x': { input: 1, output: 10 } } } }));
    const r = usage.report(store, { now: NOW });
    assert.deepStrictEqual(r.unpriced, []);
    near(r.models.find(m => m.model === 'gpt-x').cost, (100 * 1 + 10 * 10) / M, 'gpt-x');
});

/* ---------- the cache ---------- */

test('transcripts are read as far as they have grown, and a gone file keeps its totals', t => {
    const { store, files, sessions } = board(t);
    const all = mainFile();
    // Up to msg_2's first line (output 10), and half of its second: whole lines only.
    const cut = all.findIndex(e => e.message && e.message.id === 'msg_2') + 1;
    const second = JSON.stringify(all[cut]);
    fs.writeFileSync(files.main, lines(all.slice(0, cut)) + second.slice(0, 30));
    usage.refresh(store);
    const own = () => usage.report(store, { task: sessions.a.task_id, now: NOW, refresh: false }).models.find(m => m.model === 'claude-opus-5-5');
    assert.deepStrictEqual([own().calls, own().output], [2, 120 + 10]);
    const row = store.usageFiles({ session: sessions.a.id }).find(r => r.path === files.main);
    assert.strictEqual(row.offset, Buffer.byteLength(lines(all.slice(0, cut))), 'stops at the last whole line');

    // The rest arrives: msg_2's last line corrects it rather than counting it again.
    fs.appendFileSync(files.main, second.slice(30) + '\n' + lines(all.slice(cut + 1)));
    assert.strictEqual(usage.refresh(store), 1, 'only the grown file is read');
    assert.deepStrictEqual([own().calls, own().output], [5, 120 + 40 + 5 + 30 + 20]);
    near(own().cost, COST.msg_1 + COST.msg_2 + COST.msg_side + COST.msg_3 + COST.msg_4, 'same as reading it whole');
    assert.strictEqual(usage.refresh(store), 0, 'nothing grew, nothing is read');

    // Kept in kanban.db: another process (the CLI) sees it without reading the transcripts.
    const fresh = new (require('../lib/store').Store)(store.home);
    t.after(() => fresh.close());
    assert.strictEqual(usage.report(fresh, { now: NOW, refresh: false }).totals.calls, 9);

    // A file replaced by a shorter one is read again from the start.
    fs.writeFileSync(files.main, lines(all.slice(0, 2)));
    usage.refresh(store);
    assert.deepStrictEqual([own().calls, own().output], [1, 120]);

    // Gone: its last totals stay, marked.
    fs.rmSync(files.main);
    fs.rmSync(files.sub);
    const r = usage.report(store, { now: NOW });
    const a = r.sessions.find(s => s.id === sessions.a.id);
    assert.deepStrictEqual([a.calls, a.files, a.gone], [1 + 2, 2, 2]);
});

/* ---------- the CLI and the API ---------- */

test('kanban usage prints the report\'s numbers; --json is the report', t => {
    const { home, store, one } = board(t);
    store.close();
    const run = (...args) => {
        const r = spawnSync(process.execPath, [KANBAN, '--home', home, 'usage', ...args], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
        assert.strictEqual(r.status, 0, r.stderr);
        return r.stdout;
    };
    const r = JSON.parse(run('--json'));
    assert.strictEqual(r.totals.calls, 9);
    assert.strictEqual(r.estimate, true);
    const text = run();
    assert.match(text, /Usage, all time/);
    assert.match(text, new RegExp(`Total\\s+9\\s.*\\s${r.totals.cost.toFixed(2)}\\*`), 'the total, starred: some tokens have no price');
    assert.match(text, /orchestrator\s+1\s/);
    assert.match(text, /#1 First task\s+7\s/);
    assert.match(text, /No price for gpt-x/);
    const mine = run('--task', String(one), '--since', 'all');
    assert.match(mine, /Usage of #1 First task, all time/);
    assert.doesNotMatch(mine, /t2-claude/);
    assert.match(run('--since', '2026-01-01', '--task', String(one)), /since 2026-01-01 00:00/);
});

test('GET /api/usage and /api/tasks/:id/usage', async t => {
    const { store, one } = board(t);
    const server = serve(store, { port: 0 });
    await new Promise(r => server.once('listening', r));
    t.after(() => new Promise(r => server.close(r)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const all = await (await fetch(`${base}/api/usage?since=all&tz=0`)).json();
    assert.strictEqual(all.totals.calls, 9);
    const mine = await (await fetch(`${base}/api/tasks/${one}/usage`)).json();
    assert.deepStrictEqual([mine.task, mine.totals.calls], [one, 7]);
    const bad = await fetch(`${base}/api/usage?since=soon`);
    assert.strictEqual(bad.status, 400);
    for (const file of ['/usage.js', '/usage.css']) assert.strictEqual((await fetch(base + file)).status, 200);
});
