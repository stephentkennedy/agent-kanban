'use strict';

// The Settings view's shared settings: columns over the API, WIP limits that block (board, CLI, spawn, force), and
// writing kanban.config.json without losing what else is in it.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Store } = require('../lib/store');
const { format, parse, merge } = require('../lib/exportfile');
const jsonedit = require('../lib/jsonedit');
const config = require('../lib/config');
const sessions = require('../lib/sessions');
const { serve } = require('../lib/server');
const { tracker } = require('./helpers');

const KANBAN = path.join(__dirname, '..', 'kanban.js');
const cli = (home, ...args) => spawnSync(process.execPath, [KANBAN, '--home', home, ...args], {
    encoding: 'utf8', env: { ...process.env, KANBAN_SESSION: '', KANBAN_ACTOR: '', KANBAN_HOME: '', NO_COLOR: '1' },
});

async function server(t, store) {
    const log = console.log;
    console.log = () => {};
    const srv = serve(store, { port: 0 });
    await new Promise(r => srv.once('listening', r));
    console.log = log;
    t.after(() => new Promise(r => srv.close(r)));
    const base = `http://127.0.0.1:${srv.address().port}`;
    return async (method, url, body) => {
        const res = await fetch(base + url, {
            method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, body: await res.json() };
    };
}

// A board whose In progress takes one task, holding #1 there, with #2 waiting in To do.
function fullBoard(t, { mode = 'block' } = {}) {
    const { home, store } = tracker(t);
    store.updateColumn('doing', { wip_limit: 1 });
    const a = store.add('First', { status: 'todo' });
    const b = store.add('Second', { status: 'todo' });
    store.move(a, 'doing');
    store.setWipMode(mode);
    return { home, store, a, b };
}

/* ---------- kanban.jsonl ---------- */

test('the WIP behaviour rides on kanban.jsonl\'s header, and only when it is not the default', t => {
    const cols = [{ key: 'todo', label: 'To do', kind: 'queue', wip: null }];
    assert.ok(!format({ columns: cols, tasks: [] }).split('\n')[0].includes('wip'));
    const text = format({ columns: cols, tasks: [], settings: { wip: 'block' } });
    assert.strictEqual(JSON.parse(text.split('\n')[0]).wip, 'block');
    assert.strictEqual(parse(text).settings.wip, 'block');
    assert.strictEqual(parse(format({ columns: cols, tasks: [] })).settings.wip, 'warn');

    // A merge keeps the side that changed it.
    const base = format({ columns: cols, tasks: [] });
    assert.strictEqual(parse(merge(base, base, text).text).settings.wip, 'block');
    assert.strictEqual(parse(merge(text, text, base).text).settings.wip, 'warn');

    // And a rebuild of kanban.db from the file keeps it.
    const { home, store } = tracker(t);
    store.setWipMode('block');
    assert.match(fs.readFileSync(path.join(home, 'kanban.jsonl'), 'utf8').split('\n')[0], /"wip":"block"/);
    store.close();
    fs.rmSync(path.join(home, 'kanban.db'));
    const again = new Store(home);
    t.after(() => again.close());
    again.sync();
    assert.strictEqual(again.wipMode(), 'block');
    assert.throws(() => again.setWipMode('stop'), /one of: warn, block/);
});

/* ---------- WIP limits that block ---------- */

test('warn, the default, lets a move past the limit through', t => {
    const { store, b } = fullBoard(t, { mode: 'warn' });
    store.move(b, 'doing');
    assert.strictEqual(store.columns().find(c => c.key === 'doing').count, 2);
});

test('block refuses a move or a new task into a full column unless forced, and says why', t => {
    const { store, a, b } = fullBoard(t);
    assert.throws(() => store.move(b, 'doing'), e => {
        assert.strictEqual(e.status, 409);
        assert.deepStrictEqual(e.details, { code: 'wip', column: 'doing', label: 'In progress', limit: 1, count: 1, task: b });
        assert.match(e.message, /In progress is full: 1 of its WIP limit of 1.*--force/);
        return true;
    });
    assert.strictEqual(store.get(b).status, 'todo');
    assert.throws(() => store.add('Third', { status: 'doing' }), /A new task was not put there/);

    // Reordering inside the full column, or moving the task already there, is fine.
    store.move(a, 'doing', 0);
    // An archived task does not count.
    store.update(a, { archived: true });
    store.move(b, 'doing');
    store.update(a, { archived: false });
    // Forced, it goes through.
    const c = store.add('Third', { status: 'doing', force: true });
    assert.strictEqual(store.get(c).status, 'doing');
    store.move(c, 'todo');
    store.move(c, 'doing', undefined, { force: true });
    assert.strictEqual(store.columns().find(x => x.key === 'doing').count, 3);
});

test('a refused move is recorded for the orchestrator, but not when the user made it on the board', t => {
    const { store, b } = fullBoard(t);
    const before = store.lastEventId();
    store.as('agent:t2-claude', () => assert.throws(() => store.move(b, 'doing'), /As an agent, do not force it/));
    store.as('user', () => assert.throws(() => store.move(b, 'doing'), /full/));
    const events = store.events({ after: before });
    assert.deepStrictEqual(events.map(e => [e.type, e.actor, e.task_id]), [['task.wip_blocked', 'agent:t2-claude', b]]);
    assert.deepStrictEqual(events[0].payload, { to: 'doing', label: 'In progress', limit: 1, count: 1 });
    assert.ok(require('../lib/store').actionable(events[0], 'orchestrator'));
    assert.ok(!require('../lib/store').actionable(events[0], 'task'));
});

test('removing a column moves its tasks to the chosen column even past its limit', t => {
    const { store, b } = fullBoard(t);
    store.addColumn('ready', { label: 'Ready', after: 'todo' });
    store.move(b, 'ready');
    store.removeColumn('ready', { moveTo: 'doing' });
    assert.strictEqual(store.get(b).status, 'doing');
});

test('kanban move, start, add and done refuse a full column, and --force goes through', t => {
    const { home, store, b } = fullBoard(t);
    store.close();
    let r = cli(home, 'start', String(b));
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /In progress is full/);
    r = cli(home, 'move', String(b), 'doing');
    assert.strictEqual(r.status, 1);
    r = cli(home, 'add', 'Third', '--status', 'doing');
    assert.strictEqual(r.status, 1);
    r = cli(home, 'start', String(b), '--force');
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /In progress now has 2 tasks against a limit of 1/);
    r = cli(home, 'wip');
    assert.match(r.stdout, /^block/);
    r = cli(home, 'wip', 'warn');
    assert.match(r.stdout, /^warn/);
    assert.strictEqual(cli(home, 'add', 'Third', '--status', 'doing').status, 0);
});

test('session spawn is refused for a task its agent could not start, before anything is made', { skip: !sessions.available().tmuxOk && 'needs tmux 3.2 or later' }, t => {
    const { store, b } = fullBoard(t);
    assert.throws(() => sessions.spawnSession(store, { task: b, profile: 'shell' }), e => e.details && e.details.code === 'wip');
    assert.strictEqual(store.sessions().length, 0);
});

test('a forced spawn moves the task into the full column itself', { skip: !sessions.available().tmuxOk && 'needs tmux 3.2 or later' }, t => {
    const { home: tmp, store: s0 } = tracker(t);
    s0.close();
    const repo = path.join(tmp, 'repo');
    const home = path.join(repo, 'kanban');
    fs.mkdirSync(path.join(home, 'tasks'), { recursive: true });
    const git = (...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: repo, encoding: 'utf8' });
    git('init', '-q');
    const store = new Store(home);
    t.after(() => {
        spawnSync('tmux', ['-L', sessions.socket(home), 'kill-server']);
        store.close();
    });
    store.updateColumn('doing', { wip_limit: 1 });
    const a = store.add('First', { status: 'doing' });
    const b = store.add('Second', { status: 'todo' });
    store.setWipMode('block');
    git('add', '-A');
    git('commit', '-qm', 'init');
    void a;

    assert.throws(() => store.as('agent:orchestrator', () => sessions.spawnSession(store, { task: b, profile: 'shell' })), /In progress is full/);
    assert.ok(store.events({ latest: true, limit: 1 })[0].type === 'task.wip_blocked');
    const s = sessions.spawnSession(store, { task: b, profile: 'shell', forceWip: true });
    assert.strictEqual(store.get(b).status, 'doing');
    sessions.kill(store, s.id, { worktree: 'force' });
});

/* ---------- kanban.config.json ---------- */

test('editing JSON text changes only the value, and keeps keys, order, compact arrays and indentation', () => {
    const text = '{\n  "profiles": {"mine": {"command": "aider", "args": ["--yes", "--no"]}},\n  "review": {\n    "base": "main"\n  },\n  "custom": 1\n}\n';
    assert.strictEqual(jsonedit.set(text, ['review', 'base'], 'develop'), text.replace('"main"', '"develop"'));
    assert.strictEqual(jsonedit.set(text, ['review', 'largeLines'], 50),
        text.replace('"base": "main"\n', '"base": "main",\n    "largeLines": 50\n'));
    assert.strictEqual(jsonedit.set(text, ['worktrees', 'setup'], 'npm ci'), text.replace('"custom": 1\n', '"custom": 1,\n  "worktrees": {\n    "setup": "npm ci"\n  }\n'));
    assert.strictEqual(jsonedit.set(text, ['profiles', 'mine', 'label'], 'Mine'), text.replace('"--no"]}}', '"--no"], "label": "Mine"}}'));
    // Removing the only key of an object takes the object too; the first member takes the comma after it.
    assert.strictEqual(jsonedit.unset(text, ['review', 'base']), text.replace(',\n  "review": {\n    "base": "main"\n  }', ''));
    assert.strictEqual(jsonedit.unset(text, ['profiles']), text.replace('"profiles": {"mine": {"command": "aider", "args": ["--yes", "--no"]}},\n  ', ''));
    assert.strictEqual(jsonedit.unset(text, ['nope', 'x']), text);
    assert.strictEqual(jsonedit.set('', ['defaultProfile'], 'codex'), '{\n    "defaultProfile": "codex"\n}\n');
    assert.strictEqual(jsonedit.set('{"a": "\\"}"}', ['b'], true), '{"a": "\\"}", "b": true}');
    assert.throws(() => jsonedit.set(text, ['custom', 'x'], 1), /"custom" is not an object/);
    for (const [k, v] of [[['review', 'base'], 'x'], [['new'], { a: [1, 2] }]]) JSON.parse(jsonedit.set(text, k, v));
});

test('config.setKey writes one setting, keeps the rest, and refuses a bad file or a bad result', t => {
    const { home } = tracker(t);
    const file = path.join(home, 'kanban.config.json');
    assert.strictEqual(config.readOwn(home).text, null);
    config.setKey(home, 'review.base', 'develop');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '{\n    "review": {\n        "base": "develop"\n    }\n}\n');

    const own = '{\n  "myTool": {"keep": [1, 2]},\n  "defaultProfile": "claude",\n  "review": {"base": "main", "largeLines": 50}\n}\n';
    fs.writeFileSync(file, own);
    config.setKey(home, 'defaultProfile', 'codex');
    config.setKey(home, 'worktrees.setup', 'npm install');
    const text = fs.readFileSync(file, 'utf8');
    assert.strictEqual(text, own.replace('"claude"', '"codex"').replace('"largeLines": 50}\n', '"largeLines": 50},\n  "worktrees": {\n    "setup": "npm install"\n  }\n'));
    assert.deepStrictEqual(JSON.parse(text).myTool, { keep: [1, 2] });
    assert.strictEqual(config.load(home).worktrees.setup, 'npm install');
    assert.strictEqual(config.setKey(home, 'defaultProfile', 'codex'), null, 'no change, no write');
    config.setKey(home, 'defaultProfile', undefined);
    assert.strictEqual(config.load(home).defaultProfile, 'claude');

    // A profile that does not exist, or a result load() refuses, is not written.
    const now = fs.readFileSync(file, 'utf8');
    assert.throws(() => config.setKey(home, 'defaultProfile', 'nope'), /There is no profile "nope"/);
    assert.throws(() => config.setKey(home, 'usage.prices', 3), /maps model ids to prices/);
    assert.throws(() => config.setKey(home, 'myTool.keep.x', 1), /not an object/);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), now);

    // A malformed file is reported and left alone.
    fs.writeFileSync(file, '{ "review": { "base": "main", } ');
    assert.throws(() => config.setKey(home, 'review.base', 'x'), e => e.status === 409 && /not valid JSON/.test(e.message));
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '{ "review": { "base": "main", } ');
});

test('kanban config get, set and unset', t => {
    const { home, store } = tracker(t);
    store.close();
    fs.writeFileSync(path.join(home, 'kanban.config.json'), '{\n  "other": true\n}\n');
    let r = cli(home, 'config', 'set', 'review.base', 'develop');
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /Saved: review.base = "develop"/);
    assert.strictEqual(cli(home, 'config', 'get', 'review.base').stdout, 'develop\n');
    assert.strictEqual(cli(home, 'config', 'set', 'review.largeLines', '200').status, 0);
    assert.strictEqual(JSON.parse(cli(home, 'config', 'get', 'review').stdout).largeLines, 200);
    assert.strictEqual(fs.readFileSync(path.join(home, 'kanban.config.json'), 'utf8'),
        '{\n  "other": true,\n  "review": {\n    "base": "develop",\n    "largeLines": 200\n  }\n}\n');
    assert.strictEqual(cli(home, 'config', 'unset', 'review').status, 0);
    assert.strictEqual(cli(home, 'config', 'get', 'review.base').stdout, 'main\n');
    r = cli(home, 'config', 'get', 'nope');
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /no setting "nope"/);
    r = cli(home, 'config');
    assert.match(r.stdout, /review\.base\s+"main"/);
    const s = new Store(home);
    t.after(() => s.close());
    assert.ok(s.events({ latest: true, limit: 5 }).some(e => e.type === 'board.config_changed' && e.payload.key === 'review.base'));
});

/* ---------- over HTTP ---------- */

test('the API edits columns with the CLI\'s rules', async t => {
    const { store } = tracker(t);
    const a = store.add('In review', { status: 'review' });
    const api = await server(t, store);

    let r = await api('POST', '/api/columns', { key: 'qa', label: 'QA', kind: 'active', wip_limit: '2', after: 'review' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(r.body.map(c => c.key), ['backlog', 'todo', 'doing', 'review', 'qa', 'done']);
    assert.strictEqual(r.body[4].wip_limit, 2);
    r = await api('POST', '/api/columns', { key: 'Bad Key', label: 'x' });
    assert.deepStrictEqual([r.status, r.body.error], [400, 'A column key is lower-case letters, digits, - and _.']);
    r = await api('POST', '/api/columns', { key: 'qa' });
    assert.deepStrictEqual([r.status, r.body.error], [400, 'Column "qa" already exists.']);

    r = await api('PATCH', '/api/columns/review', { label: 'Code review', wip_limit: '3', kind: 'active', sort: 'manual' });
    assert.deepStrictEqual([r.status, r.body.label, r.body.wip_limit, r.body.sort], [200, 'Code review', 3, 'manual']);
    r = await api('PATCH', '/api/columns/review', { wip_limit: '' });
    assert.strictEqual(r.body.wip_limit, null);
    r = await api('PATCH', '/api/columns/review', { wip_limit: '-1' });
    assert.strictEqual(r.status, 400);
    r = await api('PATCH', '/api/columns/review', { kind: 'sideways' });
    assert.deepStrictEqual([r.status, r.body.error], [400, 'Column kind is one of: queue, active, done.']);
    r = await api('PATCH', '/api/columns/review', { label: '  ' });
    assert.strictEqual(r.status, 400);
    r = await api('PATCH', '/api/columns/review', { rename: 'qa' });
    assert.deepStrictEqual([r.status, r.body.error], [400, 'Column "qa" already exists.']);

    // A new key takes the column's tasks with it.
    r = await api('PATCH', '/api/columns/review', { rename: 'checking' });
    assert.strictEqual(r.body.key, 'checking');
    assert.strictEqual(store.get(a).status, 'checking');
    r = await api('PATCH', '/api/columns/checking', { position: 0 });
    assert.strictEqual(store.columns()[0].key, 'checking');

    r = await api('DELETE', '/api/columns/checking', {});
    assert.deepStrictEqual([r.status, r.body.error], [400, 'Column "checking" still has 1 task(s); move them first or pass a column to move them to.']);
    r = await api('DELETE', '/api/columns/checking', { moveTo: 'qa' });
    assert.strictEqual(r.status, 200);
    assert.ok(!r.body.some(c => c.key === 'checking'));
    assert.strictEqual(store.get(a).status, 'qa');

    // Each change is the user's, and is an event the other boards hear.
    const events = store.events({ latest: true, limit: 50 }).filter(e => e.type === 'column.changed');
    assert.ok(events.length >= 6 && events.every(e => e.actor === 'user'));
});

test('the API blocks a move into a full column with what the board needs to ask, and forces it when told', async t => {
    const { store, b } = fullBoard(t);
    const api = await server(t, store);
    let r = await api('POST', `/api/tasks/${b}/move`, { status: 'doing' });
    assert.strictEqual(r.status, 409);
    assert.deepStrictEqual([r.body.code, r.body.column, r.body.label, r.body.limit, r.body.count], ['wip', 'doing', 'In progress', 1, 1]);
    assert.ok(!store.events({ latest: true, limit: 3 }).some(e => e.type === 'task.wip_blocked'), 'the user is asked; nothing is recorded');
    r = await api('POST', '/api/tasks', { title: 'New', status: 'doing' });
    assert.strictEqual(r.body.code, 'wip');
    r = await api('POST', `/api/tasks/${b}/move`, { status: 'doing', force: true });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(store.get(b).status, 'doing');

    r = await api('GET', '/api/board');
    assert.strictEqual(r.body.wip, 'block');
    r = await api('PUT', '/api/settings/wip', { mode: 'warn' });
    assert.deepStrictEqual(r.body, { wip: 'warn' });
    r = await api('PUT', '/api/settings/wip', { mode: 'never' });
    assert.strictEqual(r.status, 400);
    assert.strictEqual(store.events({ latest: true, limit: 5 }).filter(e => e.type === 'board.settings_changed').pop().actor, 'user');
});

test('the API reads and writes kanban.config.json safely, and only the settings the board may change', async t => {
    const { home, store } = tracker(t);
    const file = path.join(home, 'kanban.config.json');
    const own = '{\n  "profiles": {"mine": {"command": "aider", "args": []}},\n  "x-note": "kept"\n}\n';
    fs.writeFileSync(file, own);
    const api = await server(t, store);

    let r = await api('GET', '/api/settings');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual([r.body.wip, r.body.config.file, r.body.config.text, r.body.config.values['review.base']], ['warn', file, own, 'main']);
    assert.ok(r.body.config.profiles.some(p => p.name === 'mine'));
    assert.ok(r.body.config.usage.prices['claude-opus-5-5']);

    r = await api('PUT', '/api/config', { key: 'defaultProfile', value: 'mine' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    r = await api('PUT', '/api/config', { key: 'review.base', value: ' develop ' });
    r = await api('PUT', '/api/config', { key: 'worktrees.setup', value: 'npm ci' });
    assert.deepStrictEqual(r.body.config.values, { defaultProfile: 'mine', 'review.base': 'develop', 'worktrees.setup': 'npm ci', 'usage.planThresholds': [80, 95] });
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '{\n  "profiles": {"mine": {"command": "aider", "args": []}},\n  "x-note": "kept",\n'
        + '  "defaultProfile": "mine",\n  "review": {\n    "base": "develop"\n  },\n  "worktrees": {\n    "setup": "npm ci"\n  }\n}\n');
    // Blank brings back the default.
    r = await api('PUT', '/api/config', { key: 'worktrees.setup', value: '' });
    assert.strictEqual(r.body.config.values['worktrees.setup'], null);
    assert.ok(!('worktrees' in JSON.parse(fs.readFileSync(file, 'utf8'))));

    r = await api('PUT', '/api/config', { key: 'profiles.mine.command', value: 'rm' });
    assert.strictEqual(r.status, 403);
    r = await api('PUT', '/api/config', { key: 'defaultProfile', value: 'nope' });
    assert.strictEqual(r.status, 400);
    const ev = store.events({ latest: true, limit: 10 }).filter(e => e.type === 'board.config_changed');
    assert.deepStrictEqual(ev.map(e => [e.actor, e.payload.key]), [['user', 'defaultProfile'], ['user', 'review.base'], ['user', 'worktrees.setup'], ['user', 'worktrees.setup']]);

    // Plan limit thresholds are typed as a list of percents, or none.
    r = await api('PUT', '/api/config', { key: 'usage.planThresholds', value: '95, 70%' });
    assert.deepStrictEqual(r.body.config.values['usage.planThresholds'], [70, 95]);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).usage, { planThresholds: [70, 95] });
    r = await api('PUT', '/api/config', { key: 'usage.planThresholds', value: 'none' });
    assert.deepStrictEqual(r.body.config.values['usage.planThresholds'], []);
    r = await api('PUT', '/api/config', { key: 'usage.planThresholds', value: 'lots' });
    assert.strictEqual(r.status, 400);
    r = await api('PUT', '/api/config', { key: 'usage.planThresholds', value: '' });
    assert.deepStrictEqual(r.body.config.values['usage.planThresholds'], [80, 95], 'blank is the default');

    // A malformed file is shown with its error, and never written over.
    fs.writeFileSync(file, '{ nope');
    r = await api('GET', '/api/settings');
    assert.match(r.body.config.error, /is not valid JSON/);
    assert.strictEqual(r.body.config.text, '{ nope');
    r = await api('PUT', '/api/config', { key: 'review.base', value: 'x' });
    assert.strictEqual(r.status, 409);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '{ nope');
});
