'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tracker, fakeSession } = require('./helpers');
const plan = require('../lib/plan');
const sessions = require('../lib/sessions');
const { describe } = require('../lib/describe');
const { serve } = require('../lib/server');

const KANBAN = path.join(__dirname, '..', 'kanban.js');
const HOUR = 36e5;
const NOW = Date.parse('2026-12-18T12:00:00Z');
const sec = ms => Math.floor(ms / 1000);

// A status line input as Claude Code sends it, with rate limits of the given percents.
function input({ five = 23.5, week = 41.2, spend, fiveResets = NOW + 2 * HOUR, weekResets = NOW + 72 * HOUR, extra = {} } = {}) {
    const rate_limits = {};
    if (five != null) rate_limits.five_hour = { used_percentage: five, resets_at: sec(fiveResets) };
    if (week != null) rate_limits.seven_day = { used_percentage: week, resets_at: sec(weekResets) };
    if (spend) rate_limits.spend_limit = spend;
    return {
        session_id: 'abc', transcript_path: '/nowhere.jsonl', cwd: '/tmp', version: '2.1.352',
        model: { id: 'claude-opus-5-5', display_name: 'Opus' },
        workspace: { current_dir: '/tmp', project_dir: '/tmp' },
        cost: { total_cost_usd: 1.25 },
        context_window: { used_percentage: 8, context_window_size: 200000 },
        rate_limits, ...extra,
    };
}

// A home whose Claude settings live in its own folder, so the user's real ones never take part.
function setup(t) {
    const { store, home } = tracker(t);
    const claude = path.join(home, 'claude-config');
    const project = path.join(home, 'project');
    fs.mkdirSync(claude);
    fs.mkdirSync(path.join(project, '.claude'), { recursive: true });
    const env = { ...process.env, CLAUDE_CONFIG_DIR: claude };
    delete env.KANBAN_HOME; delete env.KANBAN_SESSION; delete env.KANBAN_ACTOR;
    return { store, home, claude, project, env };
}

function statusline(home, s, data, env) {
    const r = spawnSync(process.execPath, [KANBAN, 'hook', 'statusline', '--home', home, '--session', String(s.id)],
        { input: typeof data === 'string' ? data : JSON.stringify(data), encoding: 'utf8', env });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stderr, '');
    return r.stdout;
}

test('parse: every field of the status line input', () => {
    const r = plan.parse(input({ spend: { used_percentage: 104.5, resets_at: sec(NOW + 9 * 24 * HOUR), used_usd: 522.5, limit_usd: 500, period: 'monthly' } }), { now: NOW });
    assert.deepStrictEqual(r.windows, {
        five_hour: { used: 23.5, resets_at: sec(NOW + 2 * HOUR) },
        seven_day: { used: 41.2, resets_at: sec(NOW + 72 * HOUR) },
        spend_limit: { used: 104.5, resets_at: sec(NOW + 9 * 24 * HOUR), used_usd: 522.5, limit_usd: 500, period: 'monthly' },
    });
    assert.strictEqual(r.rate_limits, true);
    assert.deepStrictEqual([r.model, r.model_name, r.cost_usd, r.context, r.version],
        ['claude-opus-5-5', 'Opus', 1.25, { used: 8, size: 200000 }, '2.1.352']);
});

test('parse: missing and expired windows, no rate limits, nonsense', () => {
    const one = plan.parse(input({ week: null }), { now: NOW });
    assert.deepStrictEqual(Object.keys(one.windows), ['five_hour']);
    const expired = plan.parse(input({ fiveResets: NOW - 1000 }), { now: NOW });
    assert.deepStrictEqual(Object.keys(expired.windows), ['seven_day'], 'a window past its reset is dropped');
    const noPercent = plan.parse({ rate_limits: { five_hour: { resets_at: sec(NOW + HOUR) }, seven_day: 'x' } }, { now: NOW });
    assert.deepStrictEqual([noPercent.rate_limits, noPercent.windows], [true, {}]);
    const api = plan.parse(input({ extra: { rate_limits: undefined } }), { now: NOW });
    assert.deepStrictEqual([api.rate_limits, api.windows], [false, {}]);
    const junk = plan.parse('nonsense', { now: NOW });
    assert.deepStrictEqual([junk.rate_limits, junk.windows, junk.model, junk.context.used], [false, {}, null, null]);
    const noReset = plan.parse({ rate_limits: { five_hour: { used_percentage: '12' } } }, { now: NOW });
    assert.deepStrictEqual(noReset.windows.five_hour, { used: 12, resets_at: null });
});

test('the status line records the reading and prints a line of its own', t => {
    const { store, home, env } = setup(t);
    const s = fakeSession(store, { name: 't3-claude', task_id: 3 });
    const out = statusline(home, s, input({ five: 85, fiveResets: Date.now() + 2 * HOUR, weekResets: Date.now() + 72 * HOUR }), env);
    const plain = out.replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(plain, /^t3-claude #3 · Opus · ctx 8% · 5h 85% ↻\d\d:\d\d · week 41% ↻\w{3} \d\d:\d\d\n$/);
    assert.match(out, /\x1b\[33m5h 85%/, 'past the first threshold, yellow');
    const [latest] = store.planSessions();
    assert.strictEqual(latest.session_id, s.id);
    assert.strictEqual(latest.reading.windows.five_hour.used, 85);
    assert.deepStrictEqual(store.planHistory('five_hour', '2000-01-01').map(h => h.used), [85]);
});

test('the status line never fails: not JSON, an unknown session, a broken database', t => {
    const { store, home, env } = setup(t);
    const s = fakeSession(store, { name: 't1-claude' });
    assert.match(statusline(home, s, 'not json', env), /t1-claude/);
    assert.match(statusline(home, { id: 999 }, input(), env), /kanban/);
    const bad = path.join(home, 'not-a-home');
    fs.writeFileSync(bad, 'a file where a folder should be');
    assert.match(statusline(bad, s, input(), env), /kanban/);
});

test('the user\'s own status line runs with the same input and its output is shown', t => {
    const { store, home, claude, project, env } = setup(t);
    const s = fakeSession(store, { name: 't1-claude' });
    const seen = path.join(home, 'seen.json');
    fs.writeFileSync(path.join(claude, 'settings.json'), JSON.stringify({
        statusLine: { type: 'command', command: `cat > '${seen}'; printf 'theirs: user\\nsecond row\\n'`, padding: 2 },
    }));
    const data = input({ extra: { workspace: { current_dir: project, project_dir: project } } });
    assert.strictEqual(statusline(home, s, data, env), 'theirs: user\nsecond row\n');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(seen, 'utf8')), data, 'the same stdin');
    assert.strictEqual(store.planSessions().length, 1, 'recorded as well');

    // The project's settings outrank the user's, and the local ones outrank both.
    fs.writeFileSync(path.join(project, '.claude', 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'echo project' } }));
    assert.strictEqual(statusline(home, s, data, env), 'project\n');
    fs.writeFileSync(path.join(project, '.claude', 'settings.local.json'), JSON.stringify({ statusLine: { type: 'command', command: 'echo local' } }));
    assert.strictEqual(statusline(home, s, data, env), 'local\n');

    // One that fails, or prints nothing, leaves ours; one that is ours is never run again.
    fs.writeFileSync(path.join(project, '.claude', 'settings.local.json'), JSON.stringify({ statusLine: { type: 'command', command: 'exit 3' } }));
    assert.match(statusline(home, s, data, env).replace(/\x1b\[[0-9;]*m/g, ''), /t1-claude · Opus/);
    fs.writeFileSync(path.join(project, '.claude', 'settings.local.json'), JSON.stringify({ statusLine: { type: 'command', command: 'kanban hook statusline --session 1' } }));
    assert.strictEqual(statusline(home, s, data, env), 'project\n');
    assert.strictEqual(plan.isOurs(sessions.claudeSettings(store, { ...s, cwd: project }, { env }).statusLine.command), true);
});

test('the board\'s Claude settings carry the status line, with the user\'s padding and refresh', t => {
    const { store, claude, project, env } = setup(t);
    const s = fakeSession(store, { name: 't1-claude', cwd: project });
    let settings = sessions.claudeSettings(store, s, { env });
    assert.deepStrictEqual(Object.keys(settings.statusLine), ['type', 'command']);
    assert.match(settings.statusLine.command, new RegExp(`hook statusline --home '.*' --session ${s.id}$`));
    fs.writeFileSync(path.join(claude, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'x', padding: 1, refreshInterval: 10 } }));
    settings = sessions.claudeSettings(store, s, { env });
    assert.deepStrictEqual([settings.statusLine.padding, settings.statusLine.refreshInterval], [1, 10]);
    assert.ok(sessions.ORCHESTRATOR_TYPES.split(',').includes('usage.'));
});

test('history: a row when a value changes, and every so often while it holds; the latest per session', t => {
    const { store } = setup(t);
    const a = fakeSession(store, { name: 'a' }), b = fakeSession(store, { name: 'b' });
    const at = m => NOW + m * 60e3;
    const read = (s, m, five) => plan.record(store, s, plan.parse(input({ five }), { now: at(m) }), { now: at(m) });
    assert.deepStrictEqual(read(a, 0, 10).added, ['five_hour', 'seven_day']);
    assert.deepStrictEqual(read(b, 1, 10).added, [], 'the same values from another session');
    assert.deepStrictEqual(read(b, 2, 12).added, ['five_hour']);
    assert.deepStrictEqual(read(a, 2 + plan.HEARTBEAT_MS / 60e3, 12).added, ['five_hour', 'seven_day'], 'unchanged for a while');
    assert.deepStrictEqual(store.planHistory('five_hour', '2000-01-01').map(h => h.used), [10, 12, 12]);
    assert.deepStrictEqual(store.planSessions().map(r => [r.session_id, r.reading.windows.five_hour.used]), [[a.id, 12], [b.id, 12]]);
    // The history from a time on starts with the reading before it.
    assert.deepStrictEqual(store.planHistory('five_hour', new Date(at(1)).toISOString()).map(h => h.used), [10, 12, 12]);
});

test('thresholds raise one event per window per threshold, and again in the next window', t => {
    const { store } = setup(t);
    const orch = fakeSession(store, { name: 'orchestrator', role: 'orchestrator' });
    store.subscribe(orch.id, { task: 0, types: sessions.ORCHESTRATOR_TYPES });
    const s = fakeSession(store, { name: 't2-claude', task_id: 2 });
    let now = NOW;
    const read = (who, five, fiveResets = NOW + 2 * HOUR) => plan.record(store, who, plan.parse(input({ five, week: 10, fiveResets }), { now }),
        { now, thresholds: [95, 80] }).alerts;

    assert.deepStrictEqual(read(s, 50), []);
    const [first] = read(s, 81);
    assert.deepStrictEqual([first.window, first.threshold, first.thresholds, first.session], ['five_hour', 80, [80], 't2-claude']);
    assert.deepStrictEqual(read(s, 82), [], 'once');
    assert.deepStrictEqual(read(orch, 90), [], 'whichever session reads it');
    assert.deepStrictEqual(read(orch, 96).map(a => [a.threshold, a.thresholds]), [[95, [95]]]);

    // The window resets: the next one that gets there raises them again, a jump past both as one event.
    now = NOW + 3 * HOUR;
    const next = read(s, 97, NOW + 7 * HOUR);
    assert.deepStrictEqual(next.map(a => [a.threshold, a.thresholds]), [[95, [80, 95]]]);

    const events = store.events({}).filter(e => e.type === 'usage.limit');
    assert.strictEqual(events.length, 3);
    assert.deepStrictEqual([events[0].actor, events[0].session_id], ['system', null]);
    const inbox = store.inbox(orch.id, { advance: false, actionableOnly: true });
    assert.strictEqual(inbox.filter(e => e.type === 'usage.limit').length, 3, 'the orchestrator hears every one, its own readings too');
    assert.match(describe(events[1]), /Plan limit: the 5-hour window is at 96% \(past 95%\), resets in \S+ \(14:00 UTC\); read by orchestrator/);
    assert.strictEqual(store.inbox(s.id, { advance: false }).filter(e => e.type === 'usage.limit').length, 0, 'not for task agents');
    assert.deepStrictEqual(plan.record(store, s, plan.parse(input({ five: 99 }), { now }), { now, thresholds: [] }).alerts, [], 'none configured');
});

test('the report: missing, no subscription, current, stale and reset windows, and the projection', t => {
    const { store } = setup(t);
    assert.strictEqual(plan.report(store, { now: NOW }).state, 'none');
    const s = fakeSession(store, { name: 't1-claude', task_id: 1 });
    plan.record(store, s, plan.parse(input({ extra: { rate_limits: undefined } }), { now: NOW - 3 * HOUR }), { now: NOW - 3 * HOUR });
    assert.strictEqual(plan.report(store, { now: NOW }).state, 'no-limits');

    // 10% at 11:00, 16% at 11:30, 22% at 12:00: 12%/h, so 100% at 18:30, after the 14:00 reset (about 46% then).
    const read = (m, five) => {
        const now = NOW + m * 60e3;
        plan.record(store, s, plan.parse(input({ five }), { now }), { now });
    };
    read(-60, 10); read(-30, 16); read(0, 22);
    let r = plan.report(store, { now: NOW });
    assert.strictEqual(r.state, 'ok');
    assert.deepStrictEqual(r.newest.session.name, 't1-claude');
    const five = r.windows.find(w => w.name === 'five_hour');
    assert.deepStrictEqual([five.state, five.used, five.resets_at, five.session.name], ['ok', 22, '2026-12-18T14:00:00.000Z', 't1-claude']);
    assert.deepStrictEqual(five.history.map(h => h.used), [10, 16, 22]);
    assert.ok(Math.abs(five.projection.rate_per_hour - 12) < 1e-9);
    assert.deepStrictEqual([five.projection.before_reset, five.projection.at_reset, five.projection.hits_at],
        [false, 46, '2026-12-18T18:30:00.000Z']);
    assert.strictEqual(r.windows.some(w => w.name === 'spend_limit'), false, 'no spend limit without a gateway');

    // Faster: 16% at 11:30 to 52% at 12:30 is 36%/h, which reaches 100% at 13:50, before the reset.
    read(30, 52);
    const fast = plan.report(store, { now: NOW + 30 * 60e3 }).windows[0].projection;
    assert.deepStrictEqual([fast.before_reset, fast.hits_at], [true, '2026-12-18T13:50:00.000Z']);

    // An hour on, nobody has read it again: stale. After 14:00, the window has reset since.
    assert.strictEqual(plan.report(store, { now: NOW + 90 * 60e3 }).windows[0].state, 'stale');
    r = plan.report(store, { now: NOW + 2.5 * HOUR });
    assert.deepStrictEqual([r.windows[0].state, r.windows[0].projection], ['reset', null]);
    assert.strictEqual(r.windows[1].state, 'stale');

    // A spend limit shows once a reading has one.
    const spend = { used_percentage: 62.8, resets_at: sec(NOW + 9 * 24 * HOUR), used_usd: 314.12, limit_usd: 500, period: 'monthly' };
    plan.record(store, s, plan.parse(input({ spend }), { now: NOW }), { now: NOW });
    const sp = plan.report(store, { now: NOW }).windows.find(w => w.name === 'spend_limit');
    assert.deepStrictEqual([sp.used, sp.used_usd, sp.limit_usd, sp.period], [62.8, 314.12, 500, 'monthly']);
    const sum = plan.summary(plan.report(store, { now: NOW }));
    assert.deepStrictEqual(sum.windows.map(w => w.name), ['five_hour', 'seven_day', 'spend_limit']);
});

test('the projection needs some history of the same window', () => {
    const at = m => new Date(NOW + m * 60e3).toISOString();
    const resets = sec(NOW + 2 * HOUR);
    const cur = { used: 30, resets_at: resets, at: at(0) };
    assert.strictEqual(plan.projection([{ at: at(-5), used: 20, resets_at: resets }], cur, { now: NOW }), null, 'five minutes is too little');
    assert.strictEqual(plan.projection([{ at: at(-50), used: 20, resets_at: resets - 5 * 3600 }], cur, { now: NOW }), null, 'another window');
    const flat = plan.projection([{ at: at(-50), used: 30, resets_at: resets }], cur, { now: NOW });
    assert.deepStrictEqual([flat.rate_per_hour, flat.hits_at, flat.at_reset], [0, null, 30]);
    const full = plan.projection([{ at: at(-50), used: 90, resets_at: resets }], { ...cur, used: 100 }, { now: NOW });
    assert.deepStrictEqual([full.before_reset, full.hits_at], [true, at(0)]);
});

test('kanban usage --plan prints the readings; --json gives the report', t => {
    const { store, home, env } = setup(t);
    const run = (...args) => {
        const r = spawnSync(process.execPath, [KANBAN, 'usage', '--plan', '--home', home, ...args], { encoding: 'utf8', env: { ...env, NO_COLOR: '1' } });
        assert.strictEqual(r.status, 0, r.stderr);
        return r.stdout;
    };
    assert.match(run(), /No reading yet/);
    const s = fakeSession(store, { name: 't4-claude', task_id: 4 });
    const now = Date.now();
    plan.record(store, s, plan.parse(input({ five: 10, fiveResets: now + 2 * HOUR, weekResets: now + 72 * HOUR }), { now: now - 40 * 60e3 }), { now: now - 40 * 60e3 });
    plan.record(store, s, plan.parse(input({ five: 30, fiveResets: now + 2 * HOUR, weekResets: now + 72 * HOUR }), { now }), { now });
    const text = run();
    assert.match(text, /Plan limits {2}newest reading just now, from t4-claude/);
    assert.match(text, /5-hour {6}█+░+ +30% {2}resets \d\d:\d\d \(in [12]h \d+m\) {2}as of just now, t4-claude/);
    assert.match(text, /Weekly {6}█+░+ +41% {2}resets \w{3} \d\d:\d\d \(in 3d 0h\)/);
    assert.match(text, /at 30\.0%\/h over the last 40 min: 100% at \d\d:\d\d \(in 2h 20m\), before it resets|about \d+% when it resets/);
    assert.match(text, /Thresholds: 80%, 95% \(usage.planThresholds in kanban.config.json\)/);
    const r = JSON.parse(run('--json'));
    assert.deepStrictEqual([r.state, r.windows[0].used, r.windows[0].session.name], ['ok', 30, 't4-claude']);

    fs.writeFileSync(path.join(home, 'kanban.config.json'), JSON.stringify({ usage: { planThresholds: 'lots' } }));
    const bad = spawnSync(process.execPath, [KANBAN, 'usage', '--plan', '--home', home], { encoding: 'utf8', env });
    assert.match(bad.stderr, /usage.planThresholds/);
});

test('GET /api/usage/plan', async t => {
    const { store } = setup(t);
    const s = fakeSession(store, { name: 't1-claude' });
    plan.record(store, s, plan.parse(input({ fiveResets: Date.now() + HOUR, weekResets: Date.now() + 50 * HOUR })), {});
    const server = serve(store, { port: 0 });
    await new Promise(r => server.once('listening', r));
    t.after(() => new Promise(r => server.close(r)));
    const r = await (await fetch(`http://127.0.0.1:${server.address().port}/api/usage/plan`)).json();
    assert.deepStrictEqual([r.state, r.windows[0].used, r.sessions[0].model], ['ok', 23.5, 'claude-opus-5-5']);
});

const tmux = sessions.available();
test('a session started by an older board gets the status line, and the orchestrator usage events, when it resumes',
    { skip: !tmux.tmuxOk && 'needs tmux 3.2 or later' }, t => {
        const { store, home, env } = setup(t);
        Object.assign(process.env, { CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR });
        t.after(() => { delete process.env.CLAUDE_CONFIG_DIR; spawnSync('tmux', ['-L', sessions.socket(home), 'kill-server']); });
        // A stand-in for Claude Code: it has Claude's hooks, and only sleeps.
        fs.writeFileSync(path.join(home, 'kanban.config.json'), JSON.stringify({ profiles: { fake: {
            command: 'sh', args: ['-c', 'sleep 30'], resumeArgs: [], hooks: 'claude', idle: 'none', prompt: 'none',
        } } }));
        const s = sessions.spawnSession(store, { role: 'orchestrator', profile: 'fake' });
        const file = path.join(home, '.kanban', 'sessions', s.name, 'claude-settings.json');
        assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).statusLine);
        // As an older board left them: no status line, and no usage events.
        fs.writeFileSync(file, JSON.stringify({ hooks: {} }));
        store.subscribe(s.id, { task: 0, types: 'task.moved,session.,message.' });
        sessions.kill(store, s.id);
        sessions.resume(store, s.id);
        assert.match(JSON.parse(fs.readFileSync(file, 'utf8')).statusLine.command, /hook statusline/);
        assert.strictEqual(store.subscriptions(s.id)[0].types, 'task.moved,session.,message.,usage.');
        sessions.kill(store, s.id);
    });
