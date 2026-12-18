'use strict';

// What a session said, as a list of messages the board and agents can read, in place of its terminal screen.
//
// Claude Code keeps each conversation as JSONL under ~/.claude/projects/<cwd slug>/<session id>.jsonl, and
// every hook payload says where (transcript_path). The hooks record that path on the session (a /clear starts
// a new file, so a session can have several); before they have run, the file is found from the session's
// tool_session and cwd. The tracker keeps no copy: the file is read on demand and normalised into one shape,
//
//   { seq, at, role: user|assistant|tool|system, text, kind?, tool?: { id, name, input, result, error, pending },
//     usage?: { model, input, output, cache_read, cache_write }, sidechain? }
//
// A tool call's input and result are a few words each; asked for, `tool.detail` has more of both ({ input, result }:
// the input as indented JSON, each up to a few thousand characters), for a reader that expands the call.
//
// where seq numbers the messages from 1 and stays the same as the file grows. A tool call is one message: its
// result is filled in when it arrives, so a reader that has seen a pending call asks again from before it
// (`next` says from where).
//
// What is shown: the main conversation, with the board's events as the hooks delivered them, local commands,
// and compaction (a marker and the summary; the earlier messages stay, as they are still in the file). A
// subagent's own conversation is not: its call and its answer are one tool message. (Older Claude Code wrote
// subagents into the same file, marked as sidechains; those are left out unless asked for. Newer versions
// write them to files of their own.) Thinking, attachments the tool adds for itself, and bookkeeping entries
// are left out.
//
// Tools without a transcript fall back to the terminal's scrollback, as one message; failing that, none.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_INPUT = 200;
const MAX_RESULT = 500;
const MAX_DETAIL = 4000;

function claudeDir() {
    return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

// Claude Code's folder name for a working directory.
function projectSlug(cwd) {
    return path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-');
}

function recordedPaths(s) {
    if (!s.transcripts) return [];
    try {
        const list = JSON.parse(s.transcripts);
        return Array.isArray(list) ? list.filter(p => typeof p === 'string') : [];
    } catch {
        return [];
    }
}

// The session's transcript files, oldest first: the ones its hooks recorded, or else the one its tool session
// id names, in its cwd's project folder or (with scan) any project folder.
function locate(s, { scan = true } = {}) {
    const recorded = recordedPaths(s).filter(p => fs.existsSync(p));
    if (recorded.length || !s.tool_session || !/^[\w-]+$/.test(s.tool_session)) return recorded;
    const projects = path.join(claudeDir(), 'projects');
    const file = `${s.tool_session}.jsonl`;
    const direct = path.join(projects, projectSlug(s.cwd), file);
    if (fs.existsSync(direct)) return [direct];
    if (!scan) return [];
    let dirs;
    try { dirs = fs.readdirSync(projects); } catch { return []; }
    for (const d of dirs) {
        const p = path.join(projects, d, file);
        if (fs.existsSync(p)) return [p];
    }
    return [];
}

// The list of recorded transcripts with this one last, if it is new. Null when nothing changes.
function withPath(s, file) {
    if (typeof file !== 'string' || !file) return null;
    const list = recordedPaths(s);
    if (list[list.length - 1] === file) return null;
    return JSON.stringify([...list.filter(p => p !== file), file]);
}

/* ---------- normalising ---------- */

const oneLine = (text, max) => {
    const s = String(text ?? '').replace(/\s+/g, ' ').trim();
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
};

// What a tool was asked to do, in a few words.
function summarizeInput(name, input) {
    if (input == null || typeof input !== 'object') return oneLine(input, MAX_INPUT);
    const pick = (...keys) => keys.map(k => input[k]).find(v => typeof v === 'string' && v.trim());
    let text;
    switch (name) {
        case 'Bash': text = pick('command'); break;
        case 'Read': case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit':
            text = pick('file_path', 'notebook_path'); break;
        case 'Grep': text = [pick('pattern'), pick('path', 'glob')].filter(Boolean).join(' in '); break;
        case 'Glob': text = pick('pattern'); break;
        case 'WebFetch': text = pick('url'); break;
        case 'WebSearch': text = pick('query'); break;
        case 'Agent': case 'Task': text = [pick('subagent_type'), pick('description')].filter(Boolean).join(': '); break;
        case 'Skill': text = pick('skill'); break;
        case 'TodoWrite': text = Array.isArray(input.todos) ? `${input.todos.length} items` : ''; break;
    }
    if (!text) text = Object.values(input).find(v => typeof v === 'string' && v.trim());
    if (!text) text = JSON.stringify(input);
    return oneLine(text, MAX_INPUT);
}

function contentText(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content.map(b => (b && b.type === 'text' ? b.text : b && b.type === 'image' ? '[image]' : '')).filter(Boolean).join('\n');
}

const clip = (text, max) => (text.length > max ? text.slice(0, max - 1) + '…' : text);

function resultSummary(content, max = MAX_RESULT) {
    return clip(contentText(content).trim(), max);
}

// A tool's whole input, readably: a single string as it is, anything else as indented JSON.
function inputDetail(input) {
    if (typeof input === 'string') return clip(input, MAX_DETAIL);
    let text;
    try { text = JSON.stringify(input, null, 2); } catch { text = String(input); }
    return clip(text ?? '', MAX_DETAIL);
}

const stripReminders = text => String(text).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();

// A slash command the user ran, or its output, as Claude Code records them in a user message.
function commandText(text) {
    const tag = name => (text.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`)) || [])[1];
    if (/^\s*<command-name>/.test(text)) return [tag('command-name'), tag('command-args')].filter(Boolean).join(' ').trim();
    if (/^\s*<local-command-std(out|err)>/.test(text)) return (tag('local-command-stdout') || tag('local-command-stderr') || '').trim();
    return null;
}

function usageOf(message) {
    const u = message && message.usage;
    if (!u || !message.model || message.model === '<synthetic>') return null;
    return {
        model: message.model, input: u.input_tokens || 0, output: u.output_tokens || 0,
        cache_read: u.cache_read_input_tokens || 0, cache_write: u.cache_creation_input_tokens || 0,
    };
}

const SYSTEM_KINDS = { compact_boundary: 'compact', local_command: 'command', informational: 'info', away_summary: 'recap' };

// Reads transcript files as they grow: each read parses only what was appended since the last one, at whole
// lines. A file that shrank or was replaced starts the reading over.
class Reader {
    constructor() {
        this.reset();
        this.usedAt = Date.now();
    }

    reset() {
        this.messages = [];
        this.files = new Map(); // path -> { offset, ino }
        this.tools = new Map(); // tool_use id -> message
        this.calls = new Map(); // API message id -> { usage, message }
        this.uuids = new Set();
    }

    read(paths) {
        this.usedAt = Date.now();
        const stats = paths.map(p => { try { return fs.statSync(p); } catch { return null; } });
        const restart = [...this.files.keys()].some(p => !paths.includes(p))
            || paths.some((p, i) => {
                const f = this.files.get(p);
                return f && (!stats[i] || stats[i].size < f.offset || stats[i].ino !== f.ino);
            });
        if (restart) this.reset();
        paths.forEach((p, i) => {
            if (!stats[i]) return;
            let f = this.files.get(p);
            if (!f) {
                if (this.files.size) this.push({ at: stats[i].birthtime.toISOString(), role: 'system', kind: 'clear', text: 'New conversation' });
                f = { offset: 0, ino: stats[i].ino };
                this.files.set(p, f);
            }
            if (stats[i].size > f.offset) f.offset += this.parse(p, f.offset, stats[i].size);
        });
        return this.messages;
    }

    // Parses the whole lines in [from, to) and says how many bytes they took.
    parse(file, from, to) {
        const buf = Buffer.alloc(to - from);
        const fd = fs.openSync(file, 'r');
        try { fs.readSync(fd, buf, 0, buf.length, from); } finally { fs.closeSync(fd); }
        const end = buf.lastIndexOf(0x0a) + 1;
        if (!end) return 0;
        for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
            if (!line.trim()) continue;
            let entry;
            try { entry = JSON.parse(line); } catch { continue; }
            if (entry && typeof entry === 'object') this.add(entry);
        }
        return end;
    }

    push(m) {
        const message = { seq: this.messages.length + 1, ...m };
        this.messages.push(message);
        return message;
    }

    add(e) {
        if (e.uuid) {
            if (this.uuids.has(e.uuid)) return;
            this.uuids.add(e.uuid);
        }
        const base = { at: e.timestamp || null, ...(e.isSidechain ? { sidechain: true } : {}) };
        const system = (kind, text) => text && this.push({ ...base, role: 'system', kind, text });
        if (e.type === 'user') this.user(e, base, system);
        else if (e.type === 'assistant') this.assistant(e, base, system);
        else if (e.type === 'system' && SYSTEM_KINDS[e.subtype]) {
            if (e.subtype === 'compact_boundary') {
                const m = e.compactMetadata || {};
                const how = [m.trigger, m.preTokens ? `${m.preTokens.toLocaleString('en')} tokens before` : ''].filter(Boolean).join(', ');
                system('compact', `Conversation compacted${how ? ` (${how})` : ''}`);
            } else {
                const text = String(e.content || '');
                system(SYSTEM_KINDS[e.subtype], commandText(text) ?? text.trim());
            }
        } else if (e.type === 'attachment' && e.attachment) {
            const a = e.attachment;
            if (a.type === 'hook_additional_context') system('hook', (Array.isArray(a.content) ? a.content.join('\n') : String(a.content || '')).trim());
            // (A Stop hook's events, hook_blocking_error, also come as a "Stop hook feedback" message: that one is kept.)
            else if (a.type === 'queued_command' && typeof a.prompt === 'string') {
                const text = stripReminders(a.prompt);
                if (text) this.push({ ...base, role: 'user', text });
            }
        }
    }

    user(e, base, system) {
        const content = e.message && e.message.content;
        if (e.isCompactSummary) return system('compact_summary', contentText(content).trim());
        if (Array.isArray(content)) {
            for (const b of content) {
                if (!b || b.type !== 'tool_result') continue;
                const call = this.tools.get(b.tool_use_id);
                if (!call) continue;
                call.tool.result = resultSummary(b.content);
                call.tool.detail.result = resultSummary(b.content, MAX_DETAIL);
                call.tool.error = !!b.is_error;
                call.tool.pending = false;
                call.done_at = base.at;
            }
        }
        const text = stripReminders(contentText(Array.isArray(content) ? content.filter(b => b && b.type !== 'tool_result') : content));
        if (!text) return;
        if (e.isMeta) {
            const feedback = text.match(/^Stop hook feedback:\s*([\s\S]*)$/);
            return feedback ? system('hook', feedback[1].trim()) : system('meta', text);
        }
        const command = commandText(text);
        if (command != null) return system('command', command);
        this.push({ ...base, role: 'user', text });
    }

    assistant(e, base, system) {
        const msg = e.message || {};
        if (e.isApiErrorMessage) return system('error', contentText(msg.content).trim());
        const emitted = [];
        for (const b of Array.isArray(msg.content) ? msg.content : []) {
            if (b && b.type === 'text' && b.text && b.text.trim()) {
                emitted.push(this.push({ ...base, role: 'assistant', text: b.text.trim() }));
            } else if (b && b.type === 'tool_use') {
                const m = this.push({
                    ...base, role: 'tool', text: '',
                    tool: {
                        id: b.id, name: b.name, input: summarizeInput(b.name, b.input), result: null, error: false, pending: true,
                        detail: { input: inputDetail(b.input), result: null },
                    },
                });
                this.tools.set(b.id, m);
                emitted.push(m);
            }
        }
        // Claude Code writes one line per content block, each with the whole call's usage: it is counted once,
        // on the call's first message, and kept up to date as later lines of the call arrive.
        const usage = usageOf(msg);
        if (!usage) return;
        const id = msg.id || e.uuid;
        const call = this.calls.get(id) || { usage: null, message: null };
        call.usage = usage;
        if (!call.message && emitted.length) call.message = emitted[0];
        if (call.message) call.message.usage = usage;
        this.calls.set(id, call);
    }
}

/* ---------- reading a session ---------- */

// The messages after `since` and before `before`, the last `last` of them, without sidechains unless asked, and
// without tool details unless asked. `last` is the newest seq; `first` the oldest that would be shown (so a reader
// paging back with `before` knows when it has reached the start); `next` is what to pass as since to be sure of
// seeing every message again that may still change (a tool call still waiting for its result).
function select(all, { since, before, last, sidechains = false, detail = false } = {}) {
    const pending = all.find(m => m.tool && m.tool.pending);
    const newest = all.length ? all[all.length - 1].seq : 0;
    let messages = all;
    if (!sidechains) messages = messages.filter(m => !m.sidechain);
    const first = messages.length ? messages[0].seq : 0;
    if (since != null && since !== '') messages = messages.filter(m => m.seq > Number(since));
    if (Number(before) > 0) messages = messages.filter(m => m.seq < Number(before));
    if (Number(last) > 0) messages = messages.slice(-Number(last));
    if (!detail) messages = messages.map(m => (m.tool ? { ...m, tool: withoutDetail(m.tool) } : m));
    return { messages, first, last: newest, next: pending ? pending.seq - 1 : newest };
}

function withoutDetail({ detail, ...tool }) {
    return tool;
}

// A session's conversation: { source: claude|terminal|none, paths, messages, last, next }. `reader` keeps the
// parse between calls (the server holds one per session); `scrollback` gives the terminal's text, for tools
// without a transcript.
function forSession(s, { since, before, last, sidechains, detail, reader, scrollback } = {}) {
    const paths = locate(s);
    if (paths.length) {
        const r = reader || new Reader();
        return { source: 'claude', paths, ...select(r.read(paths), { since, before, last, sidechains, detail }) };
    }
    const text = scrollback ? scrollback(s) : null;
    if (text && text.trim()) {
        // The screen changes as a whole, so it is always message 1, and next asks for it again.
        const messages = [{ seq: 1, at: new Date().toISOString(), role: 'system', kind: 'terminal', text: text.replace(/\s+$/, '') }];
        return { source: 'terminal', paths: [], messages, first: 1, last: 1, next: 0 };
    }
    return { source: 'none', paths: [], messages: [], first: 0, last: 0, next: 0 };
}

/* ---------- printing ---------- */

const plain = s => String(s);
const COLORS = { bold: plain, dim: plain, grey: plain, cyan: plain, red: plain, green: plain, yellow: plain };

function clock(iso) {
    const d = iso ? new Date(iso) : null;
    if (!d || isNaN(d)) return '--:--';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const firstLine = text => String(text || '').split('\n').map(l => l.trim()).find(Boolean) || '';
const indent = (text, by) => String(text).split('\n').join('\n' + ' '.repeat(by));

// One message for a terminal: prompts and answers whole, a tool call on one line, the rest as a dim line.
function format(m, c = COLORS) {
    const head = c.grey(`${String(m.seq).padStart(4)} ${clock(m.at)}`) + (m.sidechain ? c.dim(' (subagent)') : '');
    switch (m.role) {
        case 'user':
            return `${head} ${c.bold(c.yellow('user'))}      ${indent(m.text, 21)}`;
        case 'assistant':
            return `${head} ${c.bold(c.cyan('assistant'))} ${indent(m.text, 21)}`;
        case 'tool': {
            const t = m.tool;
            const outcome = t.pending ? c.grey('…')
                : t.error ? c.red(`✗ ${oneLine(firstLine(t.result), 160)}`)
                    : c.grey(oneLine(firstLine(t.result), 160) || 'done');
            return `${head}   ${c.green(t.name)} ${oneLine(t.input, 160)} ${c.grey('→')} ${outcome}`;
        }
        default: {
            const more = String(m.text).split('\n').filter(l => l.trim()).length - 1;
            const text = m.kind === 'terminal' ? indent(m.text, 4) : oneLine(firstLine(m.text), 200) + (more > 0 ? ` (+${more} lines)` : '');
            return `${head} ${c.dim(`[${m.kind || 'system'}] ${m.kind === 'terminal' ? '\n    ' : ''}${text}`)}`;
        }
    }
}

module.exports = { Reader, locate, withPath, forSession, select, format, summarizeInput, projectSlug, claudeDir };
