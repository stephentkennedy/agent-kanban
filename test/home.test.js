'use strict';

// A shell that a board started carries that board's KANBAN_HOME, KANBAN_SESSION and KANBAN_ACTOR. Another copy
// of the tracker run by its path from that shell must work on its own folder, never on the first board.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { Store } = require('../lib/store');
const { resolveHome } = require('../lib/home');
const { fakeSession } = require('./helpers');

const SOURCE = path.join(__dirname, '..');

// A copy of the tracker's code in its own folder, which is also its board, as in a project's tools/kanban.
function copy(t, label) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `kanban-${label}-`));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.copyFileSync(path.join(SOURCE, 'kanban.js'), path.join(dir, 'kanban.js'));
    for (const sub of ['lib', 'bin', 'web', 'prompts']) fs.cpSync(path.join(SOURCE, sub), path.join(dir, sub), { recursive: true });
    return dir;
}

function board(t, home) {
    const store = new Store(home);
    t.after(() => { try { store.close(); } catch { /* closed */ } });
    return store;
}

// Two trackers: A has a session (the shell we run from belongs to it), B is the copy run by its path.
function setup(t) {
    const a = copy(t, 'a');
    const b = copy(t, 'b');
    const storeA = board(t, a);
    storeA.add('Only on A');
    const s = fakeSession(storeA, { name: 't1-a' });
    const storeB = board(t, b);
    fakeSession(storeB, { name: 't1-b' }); // same id as A's session: it must not be taken for it
    storeA.close();
    storeB.close();
    const env = { ...process.env, NO_COLOR: '1', KANBAN_HOME: a, KANBAN_SESSION: String(s.id), KANBAN_ACTOR: 'agent:t1-a' };
    return { a, b, s, env };
}

function run(script, args, env) {
    return spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8' });
}

const titles = home => {
    const store = new Store(home);
    try { return store.list({ archived: true }).map(t => t.title); } finally { store.close(); }
};

test('resolveHome: another copy\'s folder is ignored; a scratch folder and --home are honoured', t => {
    const { a, b } = setup(t);
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-scratch-'));
    t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

    assert.deepStrictEqual(resolveHome({ own: b, env: { KANBAN_HOME: a } }), { home: b, ignored: a, trustEnv: false });
    assert.deepStrictEqual(resolveHome({ own: a, env: { KANBAN_HOME: a } }), { home: a, ignored: null, trustEnv: true });
    assert.deepStrictEqual(resolveHome({ own: b, env: { KANBAN_HOME: scratch } }), { home: scratch, ignored: null, trustEnv: true });
    assert.deepStrictEqual(resolveHome({ own: b, env: {} }), { home: b, ignored: null, trustEnv: true });
    assert.deepStrictEqual(resolveHome({ own: b, env: { KANBAN_HOME: '' } }), { home: b, ignored: null, trustEnv: true });
    // --home names the board; the environment's session is that board's only if it is the same one.
    assert.deepStrictEqual(resolveHome({ own: b, flag: a, env: { KANBAN_HOME: a } }), { home: a, ignored: null, trustEnv: true });
    assert.deepStrictEqual(resolveHome({ own: a, flag: b, env: { KANBAN_HOME: a } }), { home: b, ignored: null, trustEnv: false });
});

test('a second copy run by its path works on its own folder and says KANBAN_HOME was ignored', t => {
    const { a, b, env } = setup(t);
    const script = path.join(b, 'kanban.js');

    const added = run(script, ['add', 'Made on B'], env);
    assert.strictEqual(added.status, 0, added.stderr);
    assert.ok(added.stderr.includes(a) && added.stderr.includes(b), `names both folders: ${added.stderr}`);
    assert.deepStrictEqual(titles(a), ['Only on A'], 'A is untouched');
    assert.deepStrictEqual(titles(b), ['Made on B']);

    const shown = run(script, ['board'], env);
    assert.strictEqual(shown.status, 0, shown.stderr);
    assert.match(shown.stdout, /Made on B/);
    assert.doesNotMatch(shown.stdout, /Only on A/);

    // A's session and actor mean nothing on B, even where B has a session with the same id.
    const who = JSON.parse(run(script, ['whoami', '--json'], env).stdout);
    assert.strictEqual(who.home, b);
    assert.strictEqual(who.actor, 'cli');
    assert.strictEqual(who.session, null);

    assert.strictEqual(run(script, ['list', '--quiet'], env).stderr, '', '--quiet keeps the note out');
});

test('bin/kanban and --home still use the board the session belongs to', t => {
    const { a, b, s, env } = setup(t);

    const own = run(path.join(a, 'kanban.js'), ['whoami', '--json'], env);
    assert.strictEqual(own.stderr, '');
    const who = JSON.parse(own.stdout);
    assert.deepStrictEqual([who.home, who.actor, who.session.id], [a, 'agent:t1-a', s.id]);

    const viaBin = spawnSync(path.join(a, 'bin', 'kanban'), ['add', 'Made on A'], { env, encoding: 'utf8' });
    assert.strictEqual(viaBin.status, 0, viaBin.stderr);
    assert.strictEqual(viaBin.stderr, '');
    assert.deepStrictEqual(titles(a).sort(), ['Made on A', 'Only on A']);
    assert.deepStrictEqual(titles(b), []);

    // Asked for by name, A's board is used from B's copy too, as A's session.
    const named = JSON.parse(run(path.join(b, 'kanban.js'), ['whoami', '--json', '--home', a], env).stdout);
    assert.deepStrictEqual([named.home, named.actor], [a, 'agent:t1-a']);
});

function freePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer().listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        }).on('error', reject);
    });
}

test('serve from a second copy serves its own folder and says which', async t => {
    const { a, b, env } = setup(t);
    const port = await freePort();
    const child = spawn(process.execPath, [path.join(b, 'kanban.js'), 'serve', '--port', String(port)], { env });
    t.after(() => child.kill());
    let out = '';
    let err = '';
    child.stderr.on('data', d => { err += d; });
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`serve did not start: ${out}${err}`)), 10000);
        child.stdout.on('data', d => { out += d; if (/Tracker: .*\n/.test(out)) { clearTimeout(timer); resolve(); } });
        child.on('exit', code => { clearTimeout(timer); reject(new Error(`serve exited (${code}): ${err}`)); });
    });
    assert.ok(out.includes(`Tracker: ${b}\n`), out);
    assert.ok(err.includes(a), err);

    const caps = await (await fetch(`http://127.0.0.1:${port}/api/capabilities`)).json();
    assert.strictEqual(caps.home, b);
    assert.strictEqual(caps.name, path.basename(b), 'outside git, the board is named after its folder');
    const boardData = await (await fetch(`http://127.0.0.1:${port}/api/board`)).json();
    assert.deepStrictEqual(boardData.tasks.map(x => x.title), []);
});
