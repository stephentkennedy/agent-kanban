'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Store } = require('../lib/store');

// A fresh tracker in a temporary folder, removed when the test ends.
function tracker(t, opts) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-test-'));
    const store = new Store(home, opts);
    t.after(() => {
        try { store.close(); } catch { /* already closed */ }
        fs.rmSync(home, { recursive: true, force: true });
    });
    return { home, store };
}

// A session row without tmux behind it, for testing the store's side of sessions.
function fakeSession(store, fields = {}) {
    const name = fields.name || `s${Math.random().toString(36).slice(2, 7)}`;
    return store.createSession({ name, role: 'task', profile: 'shell', tmux: name, cwd: store.home, ...fields });
}

// A repository with the tracker in kanban/, a task branch with every kind of change, a commit on main after the
// branch left it, and a worktree with uncommitted changes.
function repoFixture(t) {
    const { store, home: tmp } = tracker(t);
    store.close();
    const repo = path.join(tmp, 'repo');
    const home = path.join(repo, 'kanban');
    fs.mkdirSync(path.join(home, 'tasks'), { recursive: true });
    const git = (cwd, ...args) => {
        const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
        assert.strictEqual(r.status, 0, r.stderr);
        return r.stdout;
    };
    const write = (dir, file, text) => fs.writeFileSync(path.join(dir, file), text);
    const lines = (n, word = 'line') => Array.from({ length: n }, (_, i) => `${word} ${i + 1}`).join('\n') + '\n';

    git(repo, 'init', '-q', '-b', 'main');
    write(repo, 'keep.txt', 'alpha\nbeta\ngamma\n');
    write(repo, 'old.txt', lines(8));
    write(repo, 'gone.txt', 'going\n');
    write(repo, 'image.bin', Buffer.from([0, 1, 2, 3]));
    write(home, 'kanban.config.json', JSON.stringify({ review: { largeLines: 50 } }));
    const board = new Store(home);
    t.after(() => board.close());
    const id = board.add('Review me');
    const idle = board.add('Never started');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'base');

    git(repo, 'checkout', '-qb', 'kanban/1-review-me');
    write(repo, 'keep.txt', 'alpha\nBETA\ngamma\n');
    git(repo, 'mv', 'old.txt', 'new.txt');
    write(repo, 'new.txt', lines(8) + 'line 9\n');
    fs.rmSync(path.join(repo, 'gone.txt'));
    write(repo, 'added.txt', 'one\ntwo\nthree\n');
    write(repo, 'image.bin', Buffer.from([0, 9, 9, 9, 9]));
    write(repo, 'big.txt', lines(80));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'work');
    git(repo, 'checkout', '-q', 'main');
    write(repo, 'main-only.txt', 'not part of the branch\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'main moves on');

    const wt = path.join(tmp, 'wt');
    git(repo, 'worktree', 'add', '-q', wt, 'kanban/1-review-me');
    write(wt, 'keep.txt', 'alpha\nBETA\ngamma\ndelta\n');
    write(wt, 'scratch.txt', 'untracked\nfile\n');
    const session = fakeSession(board, { name: 't1-shell', task_id: id, branch: 'kanban/1-review-me', worktree: wt, cwd: wt });
    return { repo, home, board, id, idle, wt, session, git, write };
}

module.exports = { tracker, fakeSession, repoFixture };
