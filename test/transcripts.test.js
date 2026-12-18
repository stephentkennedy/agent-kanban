'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tracker, fakeSession } = require('./helpers');
const transcripts = require('../lib/transcripts');
const { serve } = require('../lib/server');

const KANBAN = path.join(__dirname, '..', 'kanban.js');

/* ---------- a sample Claude Code transcript ---------- */

let n = 0;
const at = i => `2026-12-18T10:${String(i).padStart(2, '0')}:00.000Z`;
const entry = (type, fields) => ({ parentUuid: null, isSidechain: false, type, uuid: `u${++n}`, timestamp: at(n % 60), sessionId: 'abc', ...fields });
const usage = (input, output, read, write) => ({
    input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write,
    server_tool_use: { web_search_requests: 0 }, service_tier: 'standard',
});
const assistant = (id, content, u, fields = {}) => entry('assistant', {
    message: { model: 'claude-opus-5-5', id, type: 'message', role: 'assistant', content, stop_reason: null, usage: u }, ...fields,
});
const user = (content, fields = {}) => entry('user', { message: { role: 'user', content }, ...fields });

// The first part of a session: a prompt, an answer with a tool call (one line per block, the usage repeated),
// its result, a failing call, a subagent's inline sidechain, the board's events, bookkeeping to leave out.
function sampleStart() {
    const u1 = usage(3, 120, 15000, 2000);
    return [
        entry('permission-mode', { permissionMode: 'auto' }),
        user('Fix the failing test in lib/a.js'),
        entry('attachment', { attachment: { type: 'date', date: '2026-12-18' } }),
        assistant('msg_1', [{ type: 'thinking', thinking: '', signature: 'x' }], u1),
        assistant('msg_1', [{ type: 'text', text: 'Looking at the test first.' }], u1),
        assistant('msg_1', [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'npm test\n  --verbose', description: 'Run tests' } }], u1),
        user([{ type: 'tool_result', tool_use_id: 'toolu_1', content: '\n1 failing\n  a.test.js:3' }]),
        assistant('msg_2', [{ type: 'tool_use', id: 'toolu_2', name: 'Read', input: { file_path: '/repo/lib/missing.js' } }], usage(1, 40, 17000, 0)),
        user([{ type: 'tool_result', tool_use_id: 'toolu_2', is_error: true, content: [{ type: 'text', text: 'File does not exist.' }] }]),
        user('Explore the code', { isSidechain: true }),
        assistant('msg_side', [{ type: 'text', text: 'Subagent notes' }], usage(5, 5, 0, 0), { isSidechain: true }),
        entry('attachment', { attachment: { type: 'hook_additional_context', content: ['[kanban] 1 new board event for t1-claude:\n- note'] } }),
        user('Stop hook feedback:\n[kanban] 1 new board event for t1-claude:\n- message', { isMeta: true }),
        entry('attachment', { attachment: { type: 'hook_blocking_error', blockingError: { blockingError: '[kanban] 1 new board event' } } }),
        entry('system', { subtype: 'turn_duration', durationMs: 1000 }),
        user([{ type: 'text', text: '<system-reminder>noise</system-reminder>' }]),
        user('<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>'),
    ];
}

// After compaction: the marker, the summary, the conversation going on, and a call still running.
function sampleRest() {
    return [
        entry('system', { subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { trigger: 'manual', preTokens: 52000 } }),
        user('This session is being continued from a previous conversation.\nSummary: fixed a.js.', { isCompactSummary: true }),
        assistant('msg_3', [{ type: 'text', text: 'Fixed: the test passes now.' }], usage(2, 30, 9000, 500)),
        assistant('msg_4', [{ type: 'tool_use', id: 'toolu_3', name: 'Agent', input: { subagent_type: 'Explore', description: 'Find callers' } }], usage(2, 20, 9500, 0)),
        assistant('err', [{ type: 'text', text: 'API Error: overloaded' }], null, { isApiErrorMessage: true }),
    ];
}

const lines = entries => entries.map(e => JSON.stringify(e) + '\n').join('');

/* ---------- parsing ---------- */

test('a Claude Code transcript reads as prompts, answers, tool calls and markers', t => {
    const { home } = tracker(t);
    const file = path.join(home, 'abc.jsonl');
    fs.writeFileSync(file, lines([...sampleStart(), ...sampleRest()]));
    const all = new transcripts.Reader().read([file]);

    assert.deepStrictEqual(all.map(m => m.seq), all.map((_, i) => i + 1), 'numbered from 1');
    assert.deepStrictEqual(all.map(m => `${m.role}${m.kind ? ':' + m.kind : ''}${m.sidechain ? ' (side)' : ''}`), [
        'user', 'assistant', 'tool', 'tool', 'user (side)', 'assistant (side)', 'system:hook', 'system:hook', 'system:command',
        'system:compact', 'system:compact_summary', 'assistant', 'tool', 'system:error',
    ]);
    const [prompt, answer, bash, read] = all;
    assert.strictEqual(prompt.text, 'Fix the failing test in lib/a.js');
    assert.strictEqual(prompt.at, all[0].at);
    assert.strictEqual(answer.text, 'Looking at the test first.');
    assert.deepStrictEqual(bash.tool, {
        id: 'toolu_1', name: 'Bash', input: 'npm test --verbose', result: '1 failing\n  a.test.js:3', error: false, pending: false,
        detail: { input: '{\n  "command": "npm test\\n  --verbose",\n  "description": "Run tests"\n}', result: '1 failing\n  a.test.js:3' },
    });
    assert.deepStrictEqual([read.tool.input, read.tool.result, read.tool.error], ['/repo/lib/missing.js', 'File does not exist.', true]);
    assert.strictEqual(all[8].text, '/compact');
    assert.strictEqual(all[9].text, 'Conversation compacted (manual, 52,000 tokens before)');
    assert.match(all[10].text, /^This session is being continued/);
    assert.deepStrictEqual(all[12].tool, {
        id: 'toolu_3', name: 'Agent', input: 'Explore: Find callers', result: null, error: false, pending: true,
        detail: { input: '{\n  "subagent_type": "Explore",\n  "description": "Find callers"\n}', result: null },
    });

    // Usage: once per API call, on its first visible message, with the model.
    assert.deepStrictEqual(answer.usage, { model: 'claude-opus-5-5', input: 3, output: 120, cache_read: 15000, cache_write: 2000 });
    assert.strictEqual(bash.usage, undefined, 'the same call is not counted twice');
    assert.deepStrictEqual(read.usage, { model: 'claude-opus-5-5', input: 1, output: 40, cache_read: 17000, cache_write: 0 });
    assert.strictEqual(all.at(-1).usage, undefined, 'an API error has no usage');
    const total = all.filter(m => m.usage && !m.sidechain).reduce((s, m) => s + m.usage.output, 0);
    assert.strictEqual(total, 120 + 40 + 30 + 20);
});

test('select: since, last, sidechains, and next before a pending tool call', t => {
    const { home } = tracker(t);
    const file = path.join(home, 'abc.jsonl');
    fs.writeFileSync(file, lines([...sampleStart(), ...sampleRest()]));
    const all = new transcripts.Reader().read([file]);

    const main = transcripts.select(all);
    assert.strictEqual(main.messages.length, all.length - 2, 'sidechains left out');
    assert.deepStrictEqual([main.last, main.next], [14, 12], 'next is just before the pending Agent call');
    assert.strictEqual(transcripts.select(all, { sidechains: true }).messages.length, all.length);
    assert.deepStrictEqual(transcripts.select(all, { since: 11 }).messages.map(m => m.seq), [12, 13, 14]);
    assert.deepStrictEqual(transcripts.select(all, { last: 2 }).messages.map(m => m.seq), [13, 14]);
    assert.deepStrictEqual(transcripts.select(all, { since: 3, last: 1 }).messages.map(m => m.seq), [14]);

    // Paging back from the tail: before a seq, the last few; first says where the start is.
    assert.deepStrictEqual(transcripts.select(all, { before: 12, last: 3 }).messages.map(m => m.seq), [9, 10, 11]);
    assert.deepStrictEqual(transcripts.select(all, { before: 3, last: 5 }).messages.map(m => m.seq), [1, 2]);
    assert.strictEqual(main.first, 1);

    // Tool details only when asked, and never altering the reader's own messages.
    assert.strictEqual(main.messages.find(m => m.tool).tool.detail, undefined);
    assert.match(transcripts.select(all, { detail: true }).messages.find(m => m.tool).tool.detail.input, /"command"/);
    assert.ok(all.find(m => m.tool).tool.detail);
});

test('a growing transcript is read incrementally, at whole lines, with stable seqs', t => {
    const { home } = tracker(t);
    const file = path.join(home, 'abc.jsonl');
    const start = sampleStart();
    // The tool call without its result, and half a line.
    const head = start.slice(0, 6);
    const half = JSON.stringify(start[6]);
    fs.writeFileSync(file, lines(head) + half.slice(0, 20));
    const reader = new transcripts.Reader();
    let all = reader.read([file]);
    assert.strictEqual(all.length, 3);
    assert.strictEqual(all[2].tool.pending, true);
    assert.strictEqual(transcripts.select(all).next, 2);

    fs.appendFileSync(file, half.slice(20) + '\n' + lines(start.slice(7)) + lines(sampleRest()));
    all = reader.read([file]);
    assert.strictEqual(all[2].tool.pending, false, 'the result fills in the call already read');
    assert.strictEqual(all[2].tool.result, '1 failing\n  a.test.js:3');
    const once = JSON.stringify(all);
    assert.strictEqual(JSON.stringify(new transcripts.Reader().read([file])), once, 'the same as reading it in one go');

    // A file that is replaced by a shorter one is read again from the start.
    fs.writeFileSync(file, lines(head.slice(0, 2)));
    assert.deepStrictEqual(reader.read([file]).map(m => m.role), ['user']);
});

test('a new conversation after /clear follows the old one, and repeated entries are read once', t => {
    const { home } = tracker(t);
    const a = path.join(home, 'a.jsonl'), b = path.join(home, 'b.jsonl');
    const first = sampleStart().slice(0, 7);
    fs.writeFileSync(a, lines(first));
    fs.writeFileSync(b, lines([first[1], user('Start again')]));
    const all = new transcripts.Reader().read([a, b]);
    assert.deepStrictEqual(all.map(m => m.kind || m.role), ['user', 'assistant', 'tool', 'clear', 'user']);
    assert.strictEqual(all.at(-1).text, 'Start again');
});

test('tool inputs are summarised in a few words', () => {
    const s = transcripts.summarizeInput;
    assert.strictEqual(s('Bash', { command: 'git status', description: 'Status' }), 'git status');
    assert.strictEqual(s('Edit', { file_path: '/a/b.js', old_string: 'x', new_string: 'y' }), '/a/b.js');
    assert.strictEqual(s('Grep', { pattern: 'TODO', path: 'lib' }), 'TODO in lib');
    assert.strictEqual(s('TodoWrite', { todos: [{}, {}] }), '2 items');
    assert.strictEqual(s('mcp__x__y', { query: 'select 1' }), 'select 1');
    assert.strictEqual(s('Other', { n: 1 }), '{"n":1}');
    assert.strictEqual(s('Bash', { command: 'x'.repeat(500) }).length, 200);
});

test('format: prompts and answers whole, a tool call on one line', () => {
    const f = transcripts.format;
    assert.match(f({ seq: 1, at: null, role: 'user', text: 'one\ntwo' }), /^ {3}1 --:-- user {6}one\n {21}two$/);
    assert.match(f({ seq: 2, role: 'tool', tool: { name: 'Bash', input: 'npm test', result: '\n3 passed\nmore', error: false, pending: false } }),
        /Bash npm test → 3 passed$/);
    assert.match(f({ seq: 3, role: 'tool', tool: { name: 'Read', input: 'x', result: 'No such file', error: true, pending: false } }), /→ ✗ No such file$/);
    assert.match(f({ seq: 4, role: 'tool', tool: { name: 'Agent', input: 'y', result: null, error: false, pending: true } }), /→ …$/);
    assert.match(f({ seq: 5, role: 'system', kind: 'compact_summary', text: 'Summary\nline\nline' }), /\[compact_summary\] Summary \(\+2 lines\)$/);
});

/* ---------- finding a session's transcript ---------- */

// A Claude config folder of its own, so tests never read the real ~/.claude.
function claudeHome(t, home) {
    const dir = path.join(home, 'claude-config');
    const before = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = dir;
    t.after(() => { if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before; });
    return dir;
}

function hook(home, s, event, input, env) {
    const r = spawnSync(process.execPath, [KANBAN, 'hook', event, '--home', home, '--session', String(s.id)],
        { input: JSON.stringify(input), encoding: 'utf8', env });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stderr, '');
}

test('the transcript is found from the hooks, or from the tool session and cwd before they run', t => {
    const { store, home } = tracker(t);
    const dir = claudeHome(t, home);
    const id = store.add('Talk');
    const cwd = path.join(home, 'work tree_1');
    const s = fakeSession(store, { name: 't1-claude', task_id: id, profile: 'claude', cwd, tool_session: 'abc-123' });

    assert.deepStrictEqual(transcripts.locate(s), [], 'nothing yet');
    const direct = path.join(dir, 'projects', transcripts.projectSlug(cwd), 'abc-123.jsonl');
    assert.ok(transcripts.projectSlug(cwd).endsWith('-work-tree-1'));
    fs.mkdirSync(path.dirname(direct), { recursive: true });
    fs.writeFileSync(direct, '');
    assert.deepStrictEqual(transcripts.locate(s), [direct], 'by tool session in the cwd\'s folder');

    fs.rmSync(direct);
    const elsewhere = path.join(dir, 'projects', 'some-other-slug', 'abc-123.jsonl');
    fs.mkdirSync(path.dirname(elsewhere), { recursive: true });
    fs.writeFileSync(elsewhere, '');
    assert.deepStrictEqual(transcripts.locate(s, { scan: false }), []);
    assert.deepStrictEqual(transcripts.locate(s), [elsewhere], 'by tool session in any project folder');

    // The hooks record where Claude Code says the transcript is; a /clear adds a new one.
    const one = path.join(home, 'one.jsonl'), two = path.join(home, 'two.jsonl');
    fs.writeFileSync(one, '');
    fs.writeFileSync(two, '');
    hook(home, s, 'session-start', { session_id: 'abc-123', source: 'startup', transcript_path: one });
    hook(home, s, 'prompt', { session_id: 'abc-123', transcript_path: one });
    assert.deepStrictEqual(JSON.parse(store.sessionOf(s.id).transcripts), [one]);
    hook(home, s, 'session-start', { session_id: 'def-456', source: 'clear', transcript_path: two });
    const after = store.sessionOf(s.id);
    assert.deepStrictEqual(JSON.parse(after.transcripts), [one, two]);
    assert.strictEqual(after.tool_session, 'def-456');
    assert.deepStrictEqual(transcripts.locate(after), [one, two]);
});

test('without a transcript, the terminal stands in, or nothing', () => {
    const s = { cwd: '/nowhere', tool_session: null };
    assert.deepStrictEqual(transcripts.forSession(s, { scrollback: () => null }), { source: 'none', paths: [], messages: [], first: 0, last: 0, next: 0 });
    const out = transcripts.forSession(s, { scrollback: () => '$ ls\nfile\n\n' });
    assert.strictEqual(out.source, 'terminal');
    assert.deepStrictEqual(out.messages.map(m => [m.seq, m.role, m.kind, m.text]), [[1, 'system', 'terminal', '$ ls\nfile']]);
    assert.deepStrictEqual([out.last, out.next], [1, 0]);
});

/* ---------- the CLI ---------- */

function cli(home, env, ...args) {
    const r = spawnSync(process.execPath, [KANBAN, ...args, '--home', home], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', ...env } });
    assert.strictEqual(r.status, 0, r.stderr);
    return r.stdout;
}

function sessionWithTranscript(t) {
    const { store, home } = tracker(t);
    const id = store.add('Talk');
    const file = path.join(home, 'abc.jsonl');
    fs.writeFileSync(file, lines([...sampleStart(), ...sampleRest()]));
    const s = fakeSession(store, { name: 't1-claude', task_id: id, profile: 'claude' });
    store.updateSession(s.id, { transcripts: JSON.stringify([file]) });
    return { store, home, id, file, s: store.sessionOf(s.id) };
}

test('kanban session log prints the conversation readably', t => {
    const { home, file } = sessionWithTranscript(t);
    const env = { CLAUDE_CONFIG_DIR: path.join(home, 'none') };
    const out = cli(home, env, 'session', 'log', 't1-claude');
    const rows = out.trimEnd().split('\n');
    assert.match(rows[0], /^ {3}1 \d\d:\d\d user {6}Fix the failing test in lib\/a\.js$/);
    assert.match(out, /assistant Looking at the test first\./);
    assert.match(out, / {3}Bash npm test --verbose → 1 failing\n/);
    assert.match(out, / {3}Read \/repo\/lib\/missing\.js → ✗ File does not exist\.\n/);
    assert.match(out, /\[compact\] Conversation compacted \(manual, 52,000 tokens before\)/);
    assert.match(out, /Agent Explore: Find callers → …/);
    assert.doesNotMatch(out, /Subagent notes/, 'no sidechains by default');
    assert.match(cli(home, env, 'session', 'log', 't1-claude', '--sidechains'), /Subagent notes/);

    assert.deepStrictEqual(cli(home, env, 'session', 'log', 'task:1', '--last', '2').trimEnd().split('\n').map(l => l.trim().split(' ')[0]), ['13', '14']);
    assert.deepStrictEqual(cli(home, env, 'session', 'log', 't1-claude', '--since', '11').trimEnd().split('\n').map(l => l.trim().split(' ')[0]),
        ['12', '13', '14']);

    const json = JSON.parse(cli(home, env, 'session', 'log', 't1-claude', '--json', '--since', '1'));
    assert.deepStrictEqual([json.source, json.paths, json.last, json.next], ['claude', [file], 14, 12]);
    assert.deepStrictEqual(json.messages[0], {
        seq: 2, at: json.messages[0].at, role: 'assistant', text: 'Looking at the test first.',
        usage: { model: 'claude-opus-5-5', input: 3, output: 120, cache_read: 15000, cache_write: 2000 },
    });
});

test('kanban session log says so when there is no transcript', t => {
    const { store, home } = tracker(t);
    fakeSession(store, { name: 'quiet', tmux: 'kanban-test-no-such-tmux-session' });
    store.close();
    assert.match(cli(home, { CLAUDE_CONFIG_DIR: path.join(home, 'none') }, 'session', 'log', 'quiet'), /quiet has no transcript yet, and no terminal\./);
});

/* ---------- the HTTP API ---------- */

async function server(t, store) {
    const log = console.log;
    console.log = () => {};
    const srv = serve(store, { port: 0 });
    await new Promise(r => srv.once('listening', r));
    console.log = log;
    t.after(() => new Promise(r => { srv.closeAllConnections(); srv.close(r); }));
    return `http://127.0.0.1:${srv.address().port}`;
}

test('GET /api/sessions/:id/transcript, and the event stream announces new messages', async t => {
    const { store, s, file } = sessionWithTranscript(t);
    const base = await server(t, store);
    const get = async q => {
        const res = await fetch(`${base}/api/sessions/${s.id}/transcript${q}`);
        return { status: res.status, body: await res.json() };
    };

    const all = await get('');
    assert.strictEqual(all.status, 200);
    assert.deepStrictEqual(all.body.session, { id: s.id, name: 't1-claude', profile: 'claude' });
    assert.deepStrictEqual([all.body.source, all.body.last, all.body.next, all.body.messages.length], ['claude', 14, 12, 12]);
    assert.deepStrictEqual((await get('?since=12')).body.messages.map(m => m.seq), [13, 14]);
    assert.deepStrictEqual((await get('?last=1')).body.messages.map(m => m.seq), [14]);
    assert.strictEqual((await get('?sidechains=1')).body.messages.length, 14);
    assert.deepStrictEqual((await get('?before=12&last=2')).body.messages.map(m => m.seq), [10, 11]);
    assert.strictEqual(all.body.messages.find(m => m.tool).tool.detail, undefined);
    assert.deepStrictEqual((await get('?detail=1&last=1&before=5')).body.messages[0].tool.detail,
        { input: '{\n  "file_path": "/repo/lib/missing.js"\n}', result: 'File does not exist.' });
    assert.strictEqual((await fetch(`${base}/api/sessions/999/transcript`)).status, 404);

    // A page on the stream hears when the transcript grows: here, the pending Agent call finishing.
    const controller = new AbortController();
    t.after(() => controller.abort());
    const res = await fetch(`${base}/api/events`, { signal: controller.signal });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const waitFor = async re => {
        const until = Date.now() + 5000;
        while (!re.test(text)) {
            if (Date.now() > until) throw new Error(`no ${re} in ${text}`);
            const { value } = await reader.read();
            text += decoder.decode(value);
        }
        return text.match(re);
    };
    await waitFor(/event: transcript\ndata: (.*)\n/);
    text = '';
    fs.appendFileSync(file, lines([user([{ type: 'tool_result', tool_use_id: 'toolu_3', content: 'Called from b.js' }]),
        assistant('msg_5', [{ type: 'text', text: 'Done.' }], usage(1, 2, 3, 4))]));
    const [, data] = await waitFor(/event: transcript\ndata: (.*)\n/);
    assert.deepStrictEqual(JSON.parse(data), { session: s.id, last: 15, next: 15 });

    const update = (await get('?since=12')).body;
    assert.deepStrictEqual(update.messages.map(m => [m.seq, m.tool ? m.tool.result : m.text]),
        [[13, 'Called from b.js'], [14, 'API Error: overloaded'], [15, 'Done.']]);
});
