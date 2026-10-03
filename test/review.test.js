'use strict';

const test = require('node:test');
const assert = require('node:assert');
const review = require('../lib/review');
const { serve } = require('../lib/server');
const { fakeSession, repoFixture } = require('./helpers');

// Three comments: a changed line, a range of a new file, and a removed line.
async function threeComments(board, id) {
    const a = await review.addComment(board, id, { path: 'keep.txt', line: 2, body: 'Why upper case?' }, { actor: 'user' });
    const b = await review.addComment(board, id, { path: 'added.txt', line: 1, end_line: 2, body: 'Name these.' }, { actor: 'user' });
    const c = await review.addComment(board, id, { path: 'gone.txt', side: 'old', line: 1, body: 'Was this used?' }, { actor: 'user' });
    return [a, b, c];
}

test('a comment quotes its lines from git, not from the request', async t => {
    const { board, id } = repoFixture(t);
    const [a, b, c] = await threeComments(board, id);
    assert.deepStrictEqual([a.quote, a.side, a.source, a.outdated], ['BETA', 'new', 'committed', false]);
    assert.strictEqual(b.quote, 'one\ntwo');
    assert.strictEqual(c.quote, 'going');
    const forged = await review.addComment(board, id, { path: 'keep.txt', line: 1, quote: 'forged', body: 'x' });
    assert.strictEqual(forged.quote, 'alpha');
    const pending = board.pendingReview(id);
    assert.deepStrictEqual(pending.comments.map(x => x.path), ['keep.txt', 'added.txt', 'gone.txt', 'keep.txt']);
    assert.strictEqual(pending.branch, 'kanban/1-review-me');
});

test('comments are checked against the diff', async t => {
    const { board, id } = repoFixture(t);
    const add = body => review.addComment(board, id, { body: 'x', ...body });
    await assert.rejects(add({ path: 'keep.txt', line: 4 }), /has 3 lines/);
    await assert.rejects(add({ path: 'keep.txt', line: 0 }), /line number/);
    await assert.rejects(add({ path: 'keep.txt', line: 2, end_line: 1 }), /end_line comes after line/);
    await assert.rejects(add({ path: 'keep.txt', line: 1, side: 'left' }), /side is/);
    await assert.rejects(add({ path: 'added.txt', line: 1, side: 'old' }), /is new; it has no old lines/);
    await assert.rejects(add({ path: 'gone.txt', line: 1 }), /is deleted/);
    await assert.rejects(add({ path: 'image.bin', line: 1 }), /binary/);
    await assert.rejects(add({ path: 'main-only.txt', line: 1 }), e => e.status === 404);
    await assert.rejects(add({ path: '../outside', line: 1 }), e => e.status === 400);
    await assert.rejects(add({ path: 'keep.txt', line: 1, body: '  ' }), /needs some text/);
    assert.strictEqual(board.pendingReview(id), null, 'nothing was stored');
});

test('pending comments can be edited and deleted; a review left empty goes', async t => {
    const { board, id } = repoFixture(t);
    const [a, b] = await threeComments(board, id);
    board.updateReviewComment(id, a.id, 'Why upper case here?');
    board.deleteReviewComment(id, b.id);
    assert.deepStrictEqual(board.pendingReview(id).comments.map(c => c.body), ['Why upper case here?', 'Was this used?']);
    assert.throws(() => board.updateReviewComment(id, 999, 'x'), /No comment 999/);
    assert.ok(board.discardReview(id));
    assert.strictEqual(board.pendingReview(id), null);
    const one = await review.addComment(board, id, { path: 'keep.txt', line: 1, body: 'x' });
    board.deleteReviewComment(id, one.id);
    assert.deepStrictEqual(board.reviews(id), []);
});

test('sending a review delivers one message to the running agent, and records it in the task\'s activity', async t => {
    const { board, id, session } = repoFixture(t);
    board.subscribe(session.id, { task: id });
    await threeComments(board, id);
    const r = await review.submit(board, id, { body: 'Nearly there.' }, { actor: 'user' });
    assert.strictEqual(r.delivered, true);
    assert.strictEqual(r.session.name, 't1-shell');
    assert.strictEqual(r.review.status, 'sent');

    const inbox = board.inbox(session.id);
    assert.strictEqual(inbox.length, 1, 'one message');
    const [m] = inbox;
    assert.deepStrictEqual([m.type, m.actor, m.actionable, m.payload.review, m.payload.comments], ['message.sent', 'user', true, r.review.id, 3]);
    const text = m.payload.text;
    assert.match(text, /^Review of #1 "Review me" from the board: 3 comments on kanban\/1-review-me at [0-9a-f]{8} \(compared with main\)\./);
    assert.match(text, /\nNearly there\.\n/);
    assert.match(text, /1\. keep\.txt:2\n   > BETA\n   Why upper case\?/);
    assert.match(text, /2\. added\.txt:1-2\n   > one\n   > two\n   Name these\./);
    assert.match(text, /3\. gone\.txt, removed line 1\n   > going\n   Was this used\?/);

    const activity = board.events({ task: id, latest: true });
    assert.ok(activity.some(e => e.id === m.id), 'the task\'s activity has it');
    assert.strictEqual(board.pendingReview(id), null);
    assert.throws(() => board.updateReviewComment(id, r.review.comments[0].id, 'later'), /has been sent/);
    await assert.rejects(review.submit(board, id, {}), /nothing to send/);
});

test('with no agent running, a review is kept on the task, and sent once one runs', async t => {
    const { board, id, session } = repoFixture(t);
    board.subscribe(session.id, { task: id });
    board.setSessionStatus(session.id, 'exited');
    await threeComments(board, id);
    const r = await review.submit(board, id, {}, { actor: 'user' });
    assert.deepStrictEqual([r.delivered, r.review.status], [false, 'kept']);
    assert.match(r.hint, /No agent is running on #1, so the review is kept on the task\. Resume t1-shell/);
    // A resumed session finds it in its inbox, as a note on its task.
    const noted = board.inbox(session.id, { advance: false });
    assert.deepStrictEqual(noted.map(e => [e.type, e.payload.review]), [['message.posted', r.review.id]]);

    await assert.rejects(review.deliver(board, id, r.review.id), e => e.status === 409 && /Resume t1-shell/.test(e.message));
    // Resumed, the same session has it already, and the review says so.
    board.restartSession(session.id);
    assert.strictEqual((await review.list(board, id))[0].reaches, 't1-shell');
    board.setSessionStatus(session.id, 'exited');
    const fresh = fakeSession(board, { name: 't1-shell-2', task_id: id });
    const sent = await review.deliver(board, id, r.review.id, { actor: 'user' });
    assert.deepStrictEqual([sent.review.status, sent.session.name], ['sent', 't1-shell-2']);
    assert.strictEqual((await review.list(board, id))[0].reaches, null, 'a new session does not have it');
    const got = board.inbox(fresh.id);
    assert.strictEqual(got.length, 1);
    assert.match(got[0].payload.text, /3 comments/);
});

test('a comment is outdated once the lines it quotes change; one on unchanged lines stays in place', async t => {
    const { board, id, wt, git, write } = repoFixture(t);
    const [a, b] = await threeComments(board, id);
    await review.submit(board, id, {}, { actor: 'user' });
    write(wt, 'keep.txt', 'alpha\nBeta\ngamma\n');
    write(wt, 'added.txt', 'one\ntwo\nthree\nfour\n');
    git(wt, 'commit', '-qam', 'review fixes');
    const [sent] = await review.list(board, id);
    const by = Object.fromEntries(sent.comments.map(c => [c.id, c]));
    assert.deepStrictEqual([by[a.id].outdated, by[a.id].where], [true, 'committed']);
    assert.deepStrictEqual([by[b.id].outdated, by[b.id].where], [false, 'committed'], 'lines 1-2 of added.txt are unchanged');
});

test('a comment on uncommitted lines stays in place once they are committed', async t => {
    const { board, id, wt, git } = repoFixture(t);
    const c = await review.addComment(board, id, { path: 'keep.txt', source: 'uncommitted', line: 4, body: 'And delta?' });
    assert.deepStrictEqual([c.quote, c.source], ['delta', 'uncommitted']);
    git(wt, 'commit', '-qam', 'delta');
    const [pending] = await review.list(board, id);
    assert.deepStrictEqual([pending.comments[0].outdated, pending.comments[0].where], [false, 'committed']);
});

test('deleting a task deletes its reviews', async t => {
    const { board, id } = repoFixture(t);
    await threeComments(board, id);
    board.remove(id);
    assert.strictEqual(board.db.prepare('SELECT count(*) AS n FROM review_comments').get().n, 0);
});

test('the review comments survive reopening the database', async t => {
    const { board, id, home } = repoFixture(t);
    await threeComments(board, id);
    await review.submit(board, id, {}, { actor: 'user' });
    const { Store } = require('../lib/store');
    const again = new Store(home);
    t.after(() => again.close());
    const [r] = again.reviews(id);
    assert.deepStrictEqual(r.comments.map(c => `${c.path}:${c.line}`), ['keep.txt:2', 'added.txt:1', 'gone.txt:1']);
});

/* ---------- over HTTP ---------- */

async function server(t, board) {
    const log = console.log;
    console.log = () => {};
    const srv = serve(board, { port: 0 });
    await new Promise(r => srv.once('listening', r));
    console.log = log;
    t.after(() => new Promise(r => srv.close(r)));
    const base = `http://127.0.0.1:${srv.address().port}`;
    return async (method, url, body, headers = {}) => {
        const res = await fetch(base + url, {
            method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
            body: body ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, body: await res.json() };
    };
}

test('the HTTP API: changes, a file, comments, and sending a review', async t => {
    const { board, id, session } = repoFixture(t);
    board.subscribe(session.id, { task: id });
    const api = await server(t, board);

    const changes = await api('GET', `/api/tasks/${id}/changes?uncommitted=1`);
    assert.strictEqual(changes.status, 200);
    assert.strictEqual(changes.body.files.length, 6);
    assert.strictEqual(changes.body.uncommitted.files.length, 2);
    assert.deepStrictEqual(changes.body.liveSession, { id: session.id, name: 't1-shell', status: 'starting' });

    const file = await api('GET', `/api/tasks/${id}/changes/file?path=${encodeURIComponent('new.txt')}`);
    assert.deepStrictEqual([file.status, file.body.oldPath], [200, 'old.txt']);
    assert.strictEqual((await api('GET', `/api/tasks/${id}/changes/file?path=..%2F..%2Fetc%2Fpasswd`)).status, 400);
    assert.strictEqual((await api('GET', `/api/tasks/${id}/changes/file?path=main-only.txt`)).status, 404);
    assert.strictEqual((await api('GET', `/api/tasks/${id}/changes/file?path=keep.txt&source=..`)).status, 400);

    for (const line of [1, 2, 3]) {
        const r = await api('POST', `/api/tasks/${id}/review/comments`, { path: 'keep.txt', line, body: `Comment ${line}` });
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    }
    const refused = await api('POST', `/api/tasks/${id}/review/comments`, { path: 'keep.txt', line: 1, body: 'x' }, { Origin: 'http://evil.example' });
    assert.strictEqual(refused.status, 403);
    const edited = await api('PATCH', `/api/tasks/${id}/review/comments/${board.pendingReview(id).comments[2].id}`, { body: 'Comment three' });
    assert.strictEqual(edited.body.body, 'Comment three');

    const sent = await api('POST', `/api/tasks/${id}/review/send`, { body: 'Overall fine.' });
    assert.deepStrictEqual([sent.status, sent.body.delivered, sent.body.review.comments.length], [200, true, 3]);
    const inbox = board.inbox(session.id);
    assert.strictEqual(inbox.length, 1);
    assert.match(inbox[0].payload.text, /1\. keep\.txt:1\n   > alpha\n   Comment 1\n\n2\. keep\.txt:2\n   > BETA\n   Comment 2\n\n3\. keep\.txt:3\n   > gamma\n   Comment three/);
    const events = await api('GET', `/api/tasks/${id}/events`);
    assert.ok(events.body.some(e => e.type === 'message.sent' && e.payload.review === sent.body.review.id && /^Message to t1-shell: Review of #1/.test(e.text)));

    // Reloading the page: the sent comments come back with the changes.
    const again = await api('GET', `/api/tasks/${id}/changes`);
    assert.deepStrictEqual(again.body.reviews[0].comments.map(c => [c.line, c.outdated, c.where]),
        [[1, false, 'committed'], [2, false, 'committed'], [3, false, 'committed']]);
});
