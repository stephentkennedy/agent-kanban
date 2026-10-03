'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const diff = require('../lib/diff');
const { fakeSession, repoFixture: fixture } = require('./helpers');

const byPath = list => Object.fromEntries(list.map(f => [f.path, f]));

test('the summary lists the branch\'s changes against the merge base, with status and counts', async t => {
    const { board, id } = fixture(t);
    const s = await diff.summary(board, id);
    assert.strictEqual(s.reason, null);
    assert.strictEqual(s.branch, 'kanban/1-review-me');
    assert.strictEqual(s.base, 'main');
    assert.strictEqual(s.ahead, 1);
    assert.strictEqual(s.behind, 1);
    assert.deepStrictEqual(s.commits.map(c => c.subject), ['work']);
    const f = byPath(s.files);
    assert.deepStrictEqual(Object.keys(f).sort(), ['added.txt', 'big.txt', 'gone.txt', 'image.bin', 'keep.txt', 'new.txt'],
        'main\'s own later commit is not part of the diff');
    assert.deepStrictEqual([f['added.txt'].status, f['added.txt'].additions, f['added.txt'].deletions], ['added', 3, 0]);
    assert.deepStrictEqual([f['keep.txt'].status, f['keep.txt'].additions, f['keep.txt'].deletions], ['modified', 1, 1]);
    assert.deepStrictEqual([f['gone.txt'].status, f['gone.txt'].deletions], ['deleted', 1]);
    assert.deepStrictEqual([f['new.txt'].status, f['new.txt'].oldPath, f['new.txt'].additions], ['renamed', 'old.txt', 1]);
    assert.deepStrictEqual([f['image.bin'].binary, f['image.bin'].large], [true, false]);
    assert.deepStrictEqual([f['big.txt'].large, f['big.txt'].additions], [true, 80]);
    assert.ok(!s.uncommitted, 'uncommitted changes only on request');
    assert.strictEqual(s.worktree, path.resolve(s.worktree));
});

test('a file\'s patch comes as hunks with line numbers; new files in full; binary and large ones flagged', async t => {
    const { board, id } = fixture(t);
    const keep = await diff.filePatch(board, id, { path: 'keep.txt' });
    assert.deepStrictEqual(keep.hunks[0].lines.map(l => [l.t, l.o ?? null, l.n ?? null, l.s]),
        [[' ', 1, 1, 'alpha'], ['-', 2, null, 'beta'], ['+', null, 2, 'BETA'], [' ', 3, 3, 'gamma']]);

    const added = await diff.filePatch(board, id, { path: 'added.txt' });
    assert.deepStrictEqual(added.hunks[0].lines.map(l => l.t + l.s), ['+one', '+two', '+three']);

    const renamed = await diff.filePatch(board, id, { path: 'new.txt' });
    assert.strictEqual(renamed.oldPath, 'old.txt');
    assert.deepStrictEqual(renamed.hunks[0].lines.filter(l => l.t !== ' ').map(l => [l.t, l.n, l.s]), [['+', 9, 'line 9']]);

    const gone = await diff.filePatch(board, id, { path: 'gone.txt' });
    assert.deepStrictEqual(gone.hunks[0].lines.map(l => l.t + l.s), ['-going']);

    const bin = await diff.filePatch(board, id, { path: 'image.bin' });
    assert.deepStrictEqual([bin.binary, bin.hunks.length], [true, 0]);

    const big = await diff.filePatch(board, id, { path: 'big.txt' });
    assert.deepStrictEqual([big.large, big.hunks.length], [true, 0]);
    const full = await diff.filePatch(board, id, { path: 'big.txt', full: true });
    assert.strictEqual(full.hunks[0].lines.length, 80);
});

test('uncommitted worktree changes are listed apart, untracked files included', async t => {
    const { board, id } = fixture(t);
    const s = await diff.summary(board, id, { uncommitted: true });
    const f = byPath(s.uncommitted.files);
    assert.deepStrictEqual(Object.keys(f).sort(), ['keep.txt', 'scratch.txt']);
    assert.deepStrictEqual([f['keep.txt'].status, f['keep.txt'].additions, f['keep.txt'].source], ['modified', 1, 'uncommitted']);
    assert.deepStrictEqual([f['scratch.txt'].status, f['scratch.txt'].untracked, f['scratch.txt'].additions], ['added', true, 2]);
    assert.ok(byPath(s.files)['keep.txt'].source === 'committed');

    const keep = await diff.filePatch(board, id, { path: 'keep.txt', source: 'uncommitted' });
    assert.deepStrictEqual(keep.hunks[0].lines.filter(l => l.t === '+').map(l => [l.n, l.s]), [[4, 'delta']]);
    const scratch = await diff.filePatch(board, id, { path: 'scratch.txt', source: 'uncommitted' });
    assert.deepStrictEqual(scratch.hunks[0].lines.map(l => l.t + l.s), ['+untracked', '+file']);
});

test('a task whose session has ended still shows its branch; without a branch it says so', async t => {
    const { board, id, idle, session, git, repo } = fixture(t);
    board.setSessionStatus(session.id, 'exited');
    assert.strictEqual((await diff.summary(board, id)).branch, 'kanban/1-review-me');

    const none = await diff.summary(board, idle);
    assert.strictEqual(none.branch, null);
    assert.match(none.reason, /#2 has no branch yet\. No agent has worked on it, and there is no branch kanban\/2-never-started\./);
    assert.deepStrictEqual(none.files, []);
    await assert.rejects(diff.filePatch(board, idle, { path: 'keep.txt' }), /no branch yet/);

    // No session record, but the configured branch exists, under the task's old title.
    git(repo, 'branch', 'kanban/2-old-title', 'main');
    assert.strictEqual((await diff.summary(board, idle)).branch, 'kanban/2-old-title');

    git(repo, 'worktree', 'remove', '--force', session.worktree);
    git(repo, 'branch', '-D', 'kanban/1-review-me');
    assert.match((await diff.summary(board, id)).reason, /no branch any more: kanban\/1-review-me is gone/);
});

test('paths and sources from a request are checked, and only paths git listed are used', async t => {
    const { board, id, idle } = fixture(t);
    await assert.rejects(diff.filePatch(board, id, { path: '../../etc/passwd' }), e => e.status === 400);
    await assert.rejects(diff.filePatch(board, id, { path: '/etc/passwd' }), e => e.status === 400);
    await assert.rejects(diff.filePatch(board, id, { path: 'a\0b' }), e => e.status === 400);
    await assert.rejects(diff.filePatch(board, id, { path: '' }), e => e.status === 400);
    await assert.rejects(diff.filePatch(board, id, { path: 'main-only.txt' }), e => e.status === 404 && /not among/.test(e.message));
    await assert.rejects(diff.filePatch(board, id, { path: '--output=/tmp/x' }), e => e.status === 404);
    await assert.rejects(diff.filePatch(board, id, { path: 'keep.txt', source: 'HEAD' }), e => e.status === 400);
    await assert.rejects(diff.filePatch(board, idle, { path: 'keep.txt' }), e => e.status === 404);
    await assert.rejects(diff.filePatch(board, 99, { path: 'keep.txt' }), e => e.status === 404);
});

test('branch names that git would read as options or ranges are refused', () => {
    for (const bad of ['-x', '--output=x', 'a..b', 'a b', 'a~1', 'a^', 'a:b', 'x.lock', 'a/', '@{-1}', 'a//b', '']) {
        assert.ok(!diff.REF.test(bad), bad);
    }
    for (const good of ['main', 'kanban/12-dark-mode', 'release/1.2', 'origin/main']) assert.ok(diff.REF.test(good), good);
    assert.throws(() => diff.checkRef('a..b', 'base'), /not a valid branch name/);
});

test('a session record with a branch that is not a valid name is ignored', async t => {
    const { board, idle } = fixture(t);
    fakeSession(board, { name: 't2-bad', task_id: idle, branch: '--upload-pack=touch /tmp/pwned' });
    const s = await diff.summary(board, idle);
    assert.strictEqual(s.branch, null);
});

test('the base branch comes from kanban.config.json', async t => {
    const { board, id, home, git, repo } = fixture(t);
    git(repo, 'branch', 'trunk', 'HEAD~1');
    fs.writeFileSync(path.join(home, 'kanban.config.json'), JSON.stringify({ review: { base: 'trunk' } }));
    const s = await diff.summary(board, id);
    assert.deepStrictEqual([s.base, s.behind], ['trunk', 0]);
    fs.writeFileSync(path.join(home, 'kanban.config.json'), JSON.stringify({ review: { base: 'nope' } }));
    assert.match((await diff.summary(board, id)).reason, /base branch nope does not exist/);
});

test('parsePatch keeps line numbers across hunks and notes a missing final newline', () => {
    const { hunks } = diff.parsePatch([
        'diff --git a/f b/f', '--- a/f', '+++ b/f',
        '@@ -1,2 +1,2 @@ fn()', ' a', '-b', '+B',
        '@@ -10 +10,2 @@', '--- not a header', '+++ nor this', '+c', '\\ No newline at end of file', '',
    ].join('\n'));
    assert.strictEqual(hunks.length, 2);
    assert.strictEqual(hunks[0].header, 'fn()');
    assert.deepStrictEqual(hunks[1].lines.map(l => [l.t, l.o ?? null, l.n ?? null, l.s, !!l.eof]),
        [['-', 10, null, '-- not a header', false], ['+', null, 10, '++ nor this', false], ['+', null, 11, 'c', true]]);
});
