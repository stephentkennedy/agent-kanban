'use strict';

// Reviews from the board's Changes view: comments on lines of a task's diff, collected in a pending review and
// sent to the task's agent as one message. The store keeps them. This module anchors a comment to the diff (the
// quoted lines are read from git, never taken from the request), works out which comments have gone out of
// date, and writes the message.

const diff = require('./diff');
const { KanbanError } = require('./store');

const QUOTE_LINES = 6;
const QUOTE_WIDTH = 240;
const MAX_RANGE = 100;

const LIVE = s => s.status !== 'exited' && s.status !== 'lost';

// The running task session a review goes to: the task's newest live one.
function liveSession(store, taskId) {
    return store.sessions({ live: true, task: taskId }).filter(s => s.role === 'task' && LIVE(s)).pop() || null;
}

const sessionInfo = s => s && { id: s.id, name: s.name, status: s.status };

/* ---------- reading ---------- */

// The task's changes, as diff.summarise gives them, with its reviews and the session a review would go to.
async function changes(store, ref, { uncommitted = false } = {}) {
    const loc = await diff.locate(store, ref);
    const out = await diff.summarise(loc, { uncommitted });
    const live = liveSession(store, loc.task.id);
    out.reviews = withReach(store, await annotate(loc, store.reviews(loc.task.id)), live);
    out.liveSession = sessionInfo(live);
    return out;
}

async function list(store, ref) {
    const loc = await diff.locate(store, ref);
    return withReach(store, await annotate(loc, store.reviews(loc.task.id)), liveSession(store, loc.task.id));
}

// A kept review is a note on the task, so a resumed session finds it in its inbox: `reaches` names the running
// session that has it (or will), so it is not sent twice by mistake.
function withReach(store, reviews, live) {
    return reviews.map(r => ({
        ...r, reaches: r.status === 'kept' && live && r.event_id && store.reaches(live.id, r.event_id) ? live.name : null,
    }));
}

// Each comment gets `where`, the list its file is in now ('committed' or 'uncommitted'), and `outdated`, true
// when the lines it quotes are no longer at that place in that file. A comment is checked against its own list
// first, so a comment on uncommitted lines the agent has since committed is still in place.
async function annotate(loc, reviews) {
    if (loc.reason) return reviews.map(r => ({ ...r, comments: r.comments.map(c => ({ ...c, outdated: null, where: null })) }));
    const lists = {};
    const filesOf = async source => {
        if (!lists[source]) lists[source] = source === 'committed' ? diff.committedFiles(loc) : diff.uncommittedFiles(loc);
        return lists[source];
    };
    const out = [];
    for (const r of reviews) {
        const comments = [];
        for (const c of r.comments) {
            let where = null, outdated = true;
            for (const source of c.source === 'uncommitted' ? ['uncommitted', 'committed'] : ['committed', 'uncommitted']) {
                if (source === 'uncommitted' && !loc.worktree) continue;
                const entry = (await filesOf(source)).find(f => f.path === c.path);
                if (!entry) continue;
                if (await anchored(loc, entry, c)) {
                    [where, outdated] = [source, false];
                    break;
                }
                where = where || source;
            }
            comments.push({ ...c, where, outdated });
        }
        out.push({ ...r, comments });
    }
    return out;
}

async function anchored(loc, entry, c) {
    const blob = c.side === 'old' ? entry.oldBlob : entry.newBlob;
    if (blob && c.blob && blob === c.blob) return true;
    if (entry.binary) return false;
    const lines = await diff.sideLines(loc, entry, c.side);
    return lines.slice(c.line - 1, c.end_line).join('\n') === c.quote;
}

/* ---------- writing ---------- */

function lineNumber(v, what) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new KanbanError(`${what} is a line number.`);
    return n;
}

// Adds a comment on lines of one side of a file in the task's diff to the pending review.
async function addComment(store, ref, body, { actor = store.actor } = {}) {
    const source = diff.checkSource(body.source);
    const side = body.side == null || body.side === 'new' ? 'new' : body.side === 'old' ? 'old' : null;
    if (!side) throw new KanbanError('side is "new" or "old".');
    const line = lineNumber(body.line, 'line');
    const end = body.end_line == null ? line : lineNumber(body.end_line, 'end_line');
    if (end < line) throw new KanbanError('end_line comes after line.');
    if (end - line >= MAX_RANGE) throw new KanbanError(`A comment covers at most ${MAX_RANGE} lines.`);
    if (!String(body.body ?? '').trim()) throw new KanbanError('A comment needs some text.');

    const loc = await diff.locate(store, ref);
    diff.needBranch(loc);
    const entry = await diff.entryOf(loc, source, body.path);
    if (entry.binary) throw new KanbanError(`${entry.path} is binary; comment on it in the overall comment.`);
    if (side === 'old' && !entry.oldBlob) throw new KanbanError(`${entry.path} is new; it has no old lines.`);
    if (side === 'new' && entry.status === 'deleted') throw new KanbanError(`${entry.path} is deleted; it has no new lines.`);
    const lines = await diff.sideLines(loc, entry, side);
    if (end > lines.length) throw new KanbanError(`${entry.path} has ${lines.length} lines on that side.`);

    const comment = store.as(actor, () => store.addReviewComment(loc.task.id, {
        path: entry.path, old_path: entry.oldPath, source, side, line, end_line: end,
        blob: side === 'old' ? entry.oldBlob : entry.newBlob, head: loc.head, branch: loc.branch,
        quote: lines.slice(line - 1, end).join('\n'), body: body.body,
    }));
    return { ...comment, where: source, outdated: false };
}

// Sends the pending review (and the optional overall comment) to the task's running agent as one message, or
// keeps it on the task when no agent is running, and says how to deliver it then.
async function submit(store, ref, { body } = {}, { actor = store.actor } = {}) {
    const loc = await diff.locate(store, ref);
    const live = liveSession(store, loc.task.id);
    const review = store.as(actor, () => store.submitReview(loc.task.id, {
        body, session: live ? live.id : null, branch: loc.branch || null, head: loc.head || null,
        render: r => reviewText(loc, r),
    }));
    return { review, delivered: !!live, session: sessionInfo(live), hint: live ? null : keptHint(store, loc.task) };
}

// Sends a kept review to the agent that is running now.
async function deliver(store, ref, reviewId, { actor = store.actor } = {}) {
    const loc = await diff.locate(store, ref);
    const live = liveSession(store, loc.task.id);
    if (!live) throw new KanbanError(`No agent is running on #${loc.task.id}. ${startHint(store, loc.task)}`, 409);
    const review = store.as(actor, () => store.deliverReview(loc.task.id, reviewId, { session: live.id, render: r => reviewText(loc, r) }));
    return { review, delivered: true, session: sessionInfo(live) };
}

function startHint(store, task) {
    const last = store.sessions({ task: task.id }).filter(s => s.role === 'task').pop();
    return last
        ? `Resume ${last.name} (Agent tab, or kanban session resume ${last.name}), or start a new agent.`
        : `Start an agent on it from the Agent tab, or with kanban session spawn ${task.id}.`;
}

function keptHint(store, task) {
    const last = store.sessions({ task: task.id }).filter(s => s.role === 'task').pop();
    return last
        ? `No agent is running on #${task.id}, so the review is kept on the task. Resume ${last.name} and it reads the review `
            + 'from its inbox, or start a new agent and use "Send to agent" on the review.'
        : `No agent is running on #${task.id}, so the review is kept on the task. Start an agent from the Agent tab, then use `
            + '"Send to agent" on the review.';
}

/* ---------- the message ---------- */

function where(c) {
    const range = c.end_line > c.line ? `${c.line}-${c.end_line}` : `${c.line}`;
    if (c.side === 'old') return `${c.old_path || c.path}, removed line${c.end_line > c.line ? 's' : ''} ${range}`;
    return `${c.path}:${range}`;
}

function quote(text) {
    const lines = String(text).split('\n');
    const shown = lines.slice(0, QUOTE_LINES).map(l => `   > ${l.length > QUOTE_WIDTH ? l.slice(0, QUOTE_WIDTH - 1) + '…' : l}`);
    if (lines.length > QUOTE_LINES) shown.push(`   > … (${lines.length - QUOTE_LINES} more line${lines.length - QUOTE_LINES === 1 ? '' : 's'})`);
    return shown;
}

// The review as the agent reads it: where each comment is (file:line, as in the diff), the lines it is about,
// and what to do.
function reviewText(loc, review) {
    const comments = review.comments || [];
    const n = comments.length;
    const at = loc.branch ? ` on ${loc.branch}${loc.head ? ` at ${loc.head.slice(0, 8)}` : ''}${loc.base ? ` (compared with ${loc.base})` : ''}` : '';
    const lines = [`Review of #${loc.task.id} "${loc.task.title}" from the board: ${n} comment${n === 1 ? '' : 's'}${at}.`];
    if (review.body) lines.push('', review.body);
    comments.forEach((c, i) => {
        lines.push('', `${i + 1}. ${where(c)}${c.source === 'uncommitted' ? ' (uncommitted)' : ''}`, ...quote(c.quote),
            ...String(c.body).split('\n').map(l => `   ${l}`));
    });
    lines.push('', `Work through ${n ? 'these' : 'this'} on your branch, then post a note on #${loc.task.id} saying what you changed.`);
    return lines.join('\n');
}

module.exports = { changes, list, annotate, addComment, submit, deliver, reviewText, liveSession };
