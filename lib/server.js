'use strict';

// The graphical board: a small JSON API over the store, the static page in web/, a server-sent event stream
// of the board's events, and terminals for agent sessions over WebSockets. It listens on 127.0.0.1 only.
//
// Events reach the page whoever made them: this server's own writes, the CLI and agents' hooks (other
// processes, noticed through data_version), and edits to task files (the folder is watched).
//
// The terminal endpoints need the optional packages (ws, node-pty, @xterm/*) and tmux; without them the
// board works as before and says why terminals are unavailable.

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { KanbanError, PRIORITIES, TYPES, actionable, attentionRank } = require('./store');
const sessions = require('./sessions');
const config = require('./config');
const diff = require('./diff');
const review = require('./review');
const transcripts = require('./transcripts');
const flow = require('./flow');
const usage = require('./usage');
const plan = require('./plan');
const { what } = require('./describe');

const WEB = path.join(__dirname, '..', 'web');
const MODULES = path.join(__dirname, '..', 'node_modules');
const STATIC = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/docked.html': ['docked.html', 'text/html; charset=utf-8'],
    '/docked.js': ['docked.js', 'text/javascript; charset=utf-8'],
    '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
    '/markdown.js': ['markdown.js', 'text/javascript; charset=utf-8'],
    '/term.js': ['term.js', 'text/javascript; charset=utf-8'],
    '/changes.js': ['changes.js', 'text/javascript; charset=utf-8'],
    '/panes.js': ['panes.js', 'text/javascript; charset=utf-8'],
    '/chat.js': ['chat.js', 'text/javascript; charset=utf-8'],
    '/chat.css': ['chat.css', 'text/css; charset=utf-8'],
    '/tokens.css': ['tokens.css', 'text/css; charset=utf-8'],
    '/style.css': ['style.css', 'text/css; charset=utf-8'],
    '/flow.js': ['flow.js', 'text/javascript; charset=utf-8'],
    '/flow.css': ['flow.css', 'text/css; charset=utf-8'],
    '/usage.js': ['usage.js', 'text/javascript; charset=utf-8'],
    '/usage.css': ['usage.css', 'text/css; charset=utf-8'],
    '/prefs.js': ['prefs.js', 'text/javascript; charset=utf-8'],
    '/settings.js': ['settings.js', 'text/javascript; charset=utf-8'],
    '/settings.css': ['settings.css', 'text/css; charset=utf-8'],
    '/shortcuts.js': ['shortcuts.js', 'text/javascript; charset=utf-8'],
    '/filters.js': ['filters.js', 'text/javascript; charset=utf-8'],
    '/shortcuts.css': ['shortcuts.css', 'text/css; charset=utf-8'],
    '/plan.js': ['plan.js', 'text/javascript; charset=utf-8'],
    '/plan.css': ['plan.css', 'text/css; charset=utf-8'],
    '/logo.svg': ['logo.svg', 'image/svg+xml'],
    '/logo-mark.svg': ['logo-mark.svg', 'image/svg+xml'],
    '/logo-mono.svg': ['logo-mono.svg', 'image/svg+xml'],
    '/logo-mark-mono.svg': ['logo-mark-mono.svg', 'image/svg+xml'],
};
const VENDOR = {
    '/vendor/xterm.js': ['@xterm/xterm/lib/xterm.js', 'text/javascript; charset=utf-8'],
    '/vendor/xterm.css': ['@xterm/xterm/css/xterm.css', 'text/css; charset=utf-8'],
    '/vendor/addon-fit.js': ['@xterm/addon-fit/lib/addon-fit.js', 'text/javascript; charset=utf-8'],
};
// Ended sessions stay on the board this long, so a crash or a finished run is still visible.
const RECENT_MS = 24 * 3600e3;

// What the board is called: its git repository's folder name (a tracker is usually a folder inside the
// project it tracks), or the tracker folder's own name outside git.
function boardName(home) {
    const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: home, encoding: 'utf8' });
    const top = r.status === 0 ? r.stdout.trim() : '';
    return path.basename(top || home);
}

function optional(name) {
    try { return require(name); } catch { return null; }
}

function serve(store, { port = 4477, open = false, host = '127.0.0.1' } = {}) {
    // Bound beyond loopback, the board is reachable from other machines, and anyone who reaches it can type
    // into its terminals. So it then accepts any Host header but demands a secret token: opening
    // /?token=<token> once sets a cookie that every later request (pages, API, events, terminals) must carry.
    const remote = !LOOPBACK.test(host);
    const token = remote ? loadToken(store.home) : null;
    const allowedHost = req => remote || localHost(req);
    const authorized = req => !remote || safeEqual(cookie(req, TOKEN_COOKIE), token);
    // The server's own housekeeping is 'system'; each request runs as 'user'.
    store.actor = 'system';
    store.session = null;
    const clients = new Set();
    const lastTyped = new Map(); // session id -> when someone last typed into it in the browser
    const name = boardName(store.home);

    function capabilities() {
        const a = sessions.available();
        const xterm = Object.values(VENDOR).every(([file]) => fs.existsSync(path.join(MODULES, file)));
        const ws = !!optional('ws');
        const cfg = config.load(store.home);
        return {
            ...a, xterm, ws, terminals: a.tmuxOk && a.pty && xterm && ws, name, home: store.home,
            // A profile with Claude Code's hooks keeps a transcript the board can show as a chat.
            profiles: Object.values(cfg.profiles).map(p => ({ name: p.name, label: p.label || p.name, transcript: p.hooks === 'claude' })),
            defaultProfile: cfg.defaultProfile,
        };
    }

    // The agent side of the board: each task's claim, session, and whether a change by the user is still
    // unread by its agent.
    function withRuntime(tasks) {
        const { claims, sessions: bySession, unseen } = store.runtime();
        return tasks.map(t => ({
            ...t,
            claim: claims.get(t.id) || null,
            session: bySession.has(t.id) ? sessionView(bySession.get(t.id)) : null,
            user_changed_unseen: unseen.has(t.id),
        }));
    }

    function boardSessions() {
        const cutoff = Date.now() - RECENT_MS;
        return store.sessions().filter(s => !['exited', 'lost'].includes(s.status) || Date.parse(s.ended_at || s.updated_at) > cutoff)
            .map(sessionView);
    }

    // The settings in kanban.config.json the board can change. Anything else, profiles' commands above all, is
    // only ever changed in the file or with the CLI.
    const CONFIG_KEYS = ['defaultProfile', 'review.base', 'worktrees.setup', 'usage.planThresholds'];
    // Settings that are not text, as the board sends them (text), to the value the file keeps.
    const CONFIG_PARSE = {
        // "80, 95", or "none" for no thresholds.
        'usage.planThresholds': text => {
            if (/^(none|off|\[\s*\])$/i.test(text)) return [];
            const list = text.split(/[\s,;%]+/).filter(Boolean).map(Number);
            if (!list.length || list.some(n => !Number.isFinite(n) || n <= 0)) throw new KanbanError('Plan limit thresholds are percents, such as 80, 95 (or none).');
            return [...new Set(list)].sort((a, b) => a - b);
        },
    };

    function settings() {
        const out = { wip: store.wipMode(), editable: CONFIG_KEYS };
        try {
            const { file, text } = config.readOwn(store.home);
            const cfg = config.load(store.home);
            out.config = {
                file, text, exists: text !== null,
                values: Object.fromEntries(CONFIG_KEYS.map(k => [k, config.getKey(cfg, k) ?? null])),
                defaults: Object.fromEntries(CONFIG_KEYS.map(k => [k, config.getKey(config.DEFAULTS, k) ?? null])),
                profiles: Object.values(cfg.profiles).map(p => ({ name: p.name, label: p.label || p.name, command: p.command })),
                usage: cfg.usage,
            };
        } catch (e) {
            if (!(e instanceof KanbanError)) throw e;
            const f = config.file(store.home);
            out.config = { file: f, text: fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null, exists: fs.existsSync(f), error: e.message };
        }
        return out;
    }

    const routes = [
        ['GET', /^\/api\/board$/, () => {
            store.sync();
            return {
                columns: store.columns(), wip: store.wipMode(), tasks: withRuntime(store.list({ archived: true })), tags: store.tags(),
                priorities: PRIORITIES, types: TYPES, sessions: boardSessions(), lastEventId: store.lastEventId(),
            };
        }],
        ['GET', /^\/api\/tasks\/(\d+)$/, ([id]) => {
            store.sync();
            const [task] = withRuntime([store.get(id)]);
            return { ...task, history: store.history(id) };
        }],
        ['POST', /^\/api\/tasks$/, (_, body) => {
            const id = store.add(body.title, { ...body, force: !!body.force });
            return store.get(id);
        }],
        ['PATCH', /^\/api\/tasks\/(\d+)$/, ([id], body) => {
            store.update(id, body);
            return store.get(id);
        }],
        ['PUT', /^\/api\/tasks\/(\d+)\/body$/, ([id], body) => {
            store.saveBody(id, String(body.body ?? ''), body.baseHash);
            return store.get(id);
        }],
        ['POST', /^\/api\/tasks\/(\d+)\/move$/, ([id], body) => {
            store.move(id, body.status, body.index, { force: !!body.force });
            return { ok: true };
        }],
        ['POST', /^\/api\/tasks\/(\d+)\/toggle$/, ([id], body) => {
            store.toggleCheck(id, Number(body.line), body.baseHash);
            return store.get(id);
        }],
        ['POST', /^\/api\/tasks\/(\d+)\/open$/, ([id]) => {
            openFile(store.get(id, { body: false }).path);
            return { ok: true };
        }],
        ['DELETE', /^\/api\/tasks\/(\d+)$/, ([id]) => store.remove(id)],
        ['GET', /^\/api\/tasks\/(\d+)\/events$/, ([id], _, url) =>
            store.events({ task: id, limit: Number(url.searchParams.get('limit')) || 100, latest: true }).map(withText)],
        ['GET', /^\/api\/tasks\/(\d+)\/timeline$/, ([id]) => flow.timeline(store, id)],
        ['GET', /^\/api\/tasks\/(\d+)\/usage$/, ([id], _, url) => usageReport({ ...usage.options(url.searchParams), task: id })],
        ['POST', /^\/api\/tasks\/(\d+)\/messages$/, ([id], body) => ({ id: store.post(id, body.text) })],
        ['POST', /^\/api\/tasks\/(\d+)\/claim$/, ([id], body) => store.claim(id, { force: body.force })],
        ['POST', /^\/api\/tasks\/(\d+)\/release$/, ([id]) => ({ released: store.release(id, { force: true }) })],

        // A task's changes and reviews. Git runs asynchronously, so these handlers return promises, and the writes
        // that follow a git call name their actor themselves.
        ['GET', /^\/api\/tasks\/(\d+)\/changes$/, ([id], _, url) => review.changes(store, id, { uncommitted: url.searchParams.get('uncommitted') === '1' })],
        ['GET', /^\/api\/tasks\/(\d+)\/changes\/file$/, ([id], _, url) => diff.filePatch(store, id, {
            path: url.searchParams.get('path'), source: url.searchParams.get('source'), full: url.searchParams.get('full') === '1',
        })],
        ['GET', /^\/api\/tasks\/(\d+)\/reviews$/, ([id]) => review.list(store, id)],
        ['POST', /^\/api\/tasks\/(\d+)\/review\/comments$/, ([id], body) => review.addComment(store, id, body, { actor: 'user' })],
        ['PATCH', /^\/api\/tasks\/(\d+)\/review\/comments\/(\d+)$/, ([id, c], body) => store.updateReviewComment(id, c, body.body)],
        ['DELETE', /^\/api\/tasks\/(\d+)\/review\/comments\/(\d+)$/, ([id, c]) => ({ deleted: store.deleteReviewComment(id, c) })],
        ['DELETE', /^\/api\/tasks\/(\d+)\/review$/, ([id]) => ({ discarded: store.discardReview(id) })],
        ['POST', /^\/api\/tasks\/(\d+)\/review\/send$/, ([id], body) => review.submit(store, id, { body: body.body }, { actor: 'user' })],
        ['POST', /^\/api\/tasks\/(\d+)\/reviews\/(\d+)\/send$/, ([id, r]) => review.deliver(store, id, r, { actor: 'user' })],

        // Columns, through the store's own methods, so the board keeps the CLI's rules and messages.
        ['POST', /^\/api\/columns$/, (_, body) => {
            store.addColumn(String(body.key ?? ''), { label: body.label || undefined, kind: body.kind || undefined, wip_limit: wipLimit(body.wip_limit) || null, after: body.after || undefined });
            return store.columns();
        }],
        ['PATCH', /^\/api\/columns\/([a-z0-9][a-z0-9_-]*)$/, ([key], body) => {
            store.updateColumn(key, {
                sort: body.sort, label: body.label, kind: body.kind, wip_limit: wipLimit(body.wip_limit),
                rename: body.rename, position: body.position == null ? undefined : Number(body.position),
            });
            return store.column(body.rename || key);
        }],
        ['DELETE', /^\/api\/columns\/([a-z0-9][a-z0-9_-]*)$/, ([key], body) => {
            store.removeColumn(key, { moveTo: body.moveTo || undefined });
            return store.columns();
        }],

        // The Settings view: what is shared (the board's WIP behaviour, kanban.config.json) and what it may change.
        ['GET', /^\/api\/settings$/, () => settings()],
        ['PUT', /^\/api\/settings\/wip$/, (_, body) => ({ wip: store.setWipMode(body.mode) })],
        ['PUT', /^\/api\/config$/, (_, body) => {
            if (!CONFIG_KEYS.includes(body.key)) throw new KanbanError(`The board can change ${CONFIG_KEYS.join(', ')}; edit kanban.config.json for the rest.`, 403);
            let value = body.value;
            if (typeof value === 'string') value = value.trim();
            if (value !== null && value !== undefined && typeof value !== 'string') throw new KanbanError('A setting from the board is text.');
            // Blank means the default: the key leaves the file.
            const unset = value === '' || value == null;
            if (unset) value = undefined;
            else if (CONFIG_PARSE[body.key]) value = CONFIG_PARSE[body.key](value);
            if (config.setKey(store.home, body.key, value) !== null) {
                store.emit('board.config_changed', null, unset ? { key: body.key, unset: true } : { key: body.key, value });
            }
            return settings();
        }],
        ['GET', /^\/api\/events\/log$/, (_, __, url) => store.events({
            after: Number(url.searchParams.get('after')) || 0, task: url.searchParams.get('task') || undefined,
            limit: Math.min(500, Number(url.searchParams.get('limit')) || 200),
        }).map(withText)],

        // Cumulative flow, cycle and lead times, throughput and stuck tasks, from history: ?tag=&type=&days=30|all&tz=
        ['GET', /^\/api\/flow$/, (_, __, url) => flow.flow(store, flow.options(url.searchParams))],
        // Tokens and estimated cost by model, task, session and over time, from transcripts: ?since=today|7d|all|<date>&task=&tz=
        ['GET', /^\/api\/usage$/, (_, __, url) => usageReport(usage.options(url.searchParams))],
        // The plan limits (5-hour, weekly, spend limit) as the sessions' status lines last read them, with history.
        ['GET', /^\/api\/usage\/plan$/, () => plan.report(store)],

        ['GET', /^\/api\/capabilities$/, () => capabilities()],
        ['GET', /^\/api\/profiles$/, () => Object.values(config.load(store.home).profiles)
            .map(p => ({ name: p.name, label: p.label || p.name, command: p.command }))],
        ['GET', /^\/api\/sessions$/, () => {
            const { orphans } = store.as('system', () => sessions.poll(store));
            return { sessions: boardSessions(), orphans };
        }],
        ['POST', /^\/api\/sessions$/, (_, body) => sessionView(sessions.spawnSession(store, {
            role: body.role === 'orchestrator' ? 'orchestrator' : 'task', task: body.task, profile: body.profile, force: !!body.force,
            forceWip: !!body.forceWip,
        }))],
        ['GET', /^\/api\/sessions\/(\d+)$/, ([id]) => sessionView(store.sessionOf(id))],
        ['POST', /^\/api\/sessions\/(\d+)\/kill$/, ([id], body) => sessionView(sessions.kill(store, id, { worktree: body.worktree || 'keep' }))],
        ['POST', /^\/api\/sessions\/(\d+)\/resume$/, ([id]) => sessionView(sessions.resume(store, id))],
        ['POST', /^\/api\/sessions\/(\d+)\/input$/, ([id], body) => {
            sessions.send(store, id, String(body.text ?? ''), { enter: body.enter !== false });
            lastTyped.set(Number(id), Date.now());
            return { ok: true };
        }],
        ['POST', /^\/api\/sessions\/(\d+)\/nudge$/, ([id]) => sessionView(sessions.nudge(store, id))],
        ['POST', /^\/api\/sessions\/(\d+)\/messages$/, ([id], body) => ({ id: store.send(id, body.text) })],
        ['GET', /^\/api\/sessions\/(\d+)\/transcript$/, ([id], _, url) => {
            const q = k => url.searchParams.get(k) ?? undefined;
            return transcript(store.sessionOf(id), {
                since: q('since'), before: q('before'), last: q('last'), sidechains: q('sidechains') === '1', detail: q('detail') === '1',
            });
        }],
        ['GET', /^\/api\/sessions\/(\d+)\/peek$/, ([id], _, url) => ({ text: sessions.peek(store, id, { lines: url.searchParams.get('lines') }) })],
        ['GET', /^\/api\/sessions\/(\d+)\/inbox$/, ([id]) => store.inbox(Number(id), { advance: false }).map(withText)],
        ['GET', /^\/api\/sessions\/(\d+)\/subscriptions$/, ([id]) => store.subscriptions(Number(id))],
        ['POST', /^\/api\/sessions\/(\d+)\/subscriptions$/, ([id], body) => store.subscribe(Number(id), { task: body.task || 0, types: body.types })],
        ['DELETE', /^\/api\/sessions\/(\d+)\/subscriptions\/(\d+)$/, ([id, sub]) => ({ removed: store.unsubscribe(Number(id), { id: Number(sub) }) })],
    ];

    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://localhost');
        try {
            if (remote && url.searchParams.has('token')) {
                if (!safeEqual(url.searchParams.get('token'), token)) throw new KanbanError('Wrong token.', 403);
                res.writeHead(303, {
                    'Set-Cookie': `${TOKEN_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`,
                    Location: '/' + (url.hash || ''),
                });
                return res.end();
            }
            if (!authorized(req)) {
                res.writeHead(401, { 'Content-Type': 'text/plain' });
                return res.end('This board needs its token: open the URL that `kanban serve` printed (/?token=...).');
            }
            if (req.method === 'GET' && STATIC[url.pathname]) {
                const [file, type] = STATIC[url.pathname];
                res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
                return res.end(fs.readFileSync(path.join(WEB, file)));
            }
            if (req.method === 'GET' && VENDOR[url.pathname]) {
                const [file, type] = VENDOR[url.pathname];
                const full = path.join(MODULES, file);
                if (!fs.existsSync(full)) return send(res, 404, { error: 'Run npm install in the kanban folder for terminals.' });
                res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'max-age=3600' });
                return res.end(fs.readFileSync(full));
            }
            if (req.method === 'GET' && url.pathname === '/api/events') return stream(req, res);
            if (url.pathname === '/favicon.ico') return res.writeHead(204).end();
            // A page on another site can reach 127.0.0.1 through DNS rebinding; its Host header gives it away.
            if (!allowedHost(req)) throw new KanbanError('Unexpected Host header.', 403);
            for (const [method, pattern, handler] of routes) {
                const m = url.pathname.match(pattern);
                if (!m || req.method !== method) continue;
                if (method !== 'GET') {
                    // Only same-origin pages may write, so another site open in the browser cannot drive the board,
                    // or its terminals. A JSON body also cannot be sent cross-site without a CORS preflight.
                    if (!sameOrigin(req)) throw new KanbanError('Cross-origin request refused.', 403);
                    if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw new KanbanError('Send JSON.', 415);
                }
                const body = method === 'GET' ? {} : await readJson(req);
                let result = store.as('user', () => handler(m.slice(1), body, url));
                if (result && typeof result.then === 'function') result = await result;
                send(res, 200, result);
                pump();
                return;
            }
            send(res, 404, { error: 'Not found.' });
        } catch (e) {
            if (!(e instanceof KanbanError)) console.error(e);
            send(res, e.status || 500, { error: e.message, ...(e.details || {}) });
        }
    });

    /* ---------- the event stream ---------- */

    // Each event goes to the page as `event: kanban`. A batch that changed the board also sends the plain
    // `change` the page has always reloaded on.
    function stream(req, res) {
        if (!allowedHost(req)) return send(res, 403, { error: 'Unexpected Host header.' });
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write('retry: 2000\n\n');
        // A reconnecting page says what it saw last, and gets what it missed.
        const last = Number(req.headers['last-event-id']);
        if (last > 0) {
            const missed = store.events({ after: last, limit: 1000 });
            if (missed.length) {
                missed.forEach(e => res.write(frame(e)));
                res.write('event: change\ndata: {}\n\n');
            }
        }
        clients.add(res);
        req.on('close', () => clients.delete(res));
    }

    const frame = e => `id: ${e.id}\nevent: kanban\ndata: ${JSON.stringify(withText(e))}\n\n`;
    const boardEvent = e => /^(task|board|column)\./.test(e.type);

    let cursor = store.lastEventId();
    function pump() {
        try {
            for (;;) {
                const batch = store.events({ after: cursor, limit: 500 });
                if (!batch.length) return;
                cursor = batch[batch.length - 1].id;
                for (const res of clients) {
                    batch.forEach(e => res.write(frame(e)));
                    if (batch.some(boardEvent)) res.write('event: change\ndata: {}\n\n');
                }
                if (batch.some(e => actionable(e, 'orchestrator'))) setTimeout(nudgeIdle, 2000).unref();
                if (batch.length < 500) return;
            }
        } catch (e) {
            console.error(e.message);
        }
    }

    /* ---------- usage ---------- */

    // The transcripts are read for what they gained at most every couple of seconds, however many pages ask.
    let usageRead = 0;
    function usageReport(opts) {
        const fresh = Date.now() - usageRead > 2000;
        if (fresh) usageRead = Date.now();
        return usage.report(store, { ...opts, refresh: fresh });
    }

    /* ---------- transcripts ---------- */

    // A reader per session keeps its transcript parsed, so a poll or an announcement reads only what was added.
    const readers = new Map();
    function transcript(s, opts = {}) {
        if (!readers.has(s.id)) readers.set(s.id, new transcripts.Reader());
        const out = transcripts.forSession(s, { ...opts, reader: readers.get(s.id), scrollback: x => sessions.scrollback(store.home, x) });
        return { session: { id: s.id, name: s.name, profile: s.profile }, ...out };
    }

    // While a page is listening, a live session's transcript growing (or a tool call in it finishing) is
    // announced as `event: transcript` with { session, last, next }: the page then asks for what is new.
    // These are not board events, so they are not stored, and a page that reconnects asks again.
    const announced = new Map(); // session id -> 'last:next'
    function announceTranscripts() {
        if (!clients.size) return;
        const live = store.sessions({ live: true });
        const ids = new Set(live.map(s => s.id));
        for (const [id, r] of readers) if (!ids.has(id) && Date.now() - r.usedAt > 600e3) readers.delete(id);
        for (const s of live) {
            const paths = transcripts.locate(s, { scan: false });
            if (!paths.length) continue;
            if (!readers.has(s.id)) readers.set(s.id, new transcripts.Reader());
            const { last, next } = transcripts.select(readers.get(s.id).read(paths));
            const key = `${last}:${next}`;
            if (announced.get(s.id) === key) continue;
            announced.set(s.id, key);
            const data = `event: transcript\ndata: ${JSON.stringify({ session: s.id, last, next })}\n\n`;
            for (const res of clients) res.write(data);
        }
    }

    // A new plan limits reading from any session is announced as `event: plan` with the summary the top bar shows.
    let planSeen = null;
    function announcePlan() {
        if (!clients.size) return;
        const at = store.planLatestAt();
        if (at === planSeen) return;
        planSeen = at;
        const data = `event: plan\ndata: ${JSON.stringify(plan.summary(plan.report(store)))}\n\n`;
        for (const res of clients) res.write(data);
    }

    /* ---------- watching ---------- */

    // External edits: the tasks folder is watched, and data_version reveals commits by other processes.
    let timer = null;
    const onFileChange = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            try {
                const r = store.sync();
                r.notices.forEach(n => console.log(n));
                pump();
            } catch (e) {
                console.error(e.message);
            }
        }, 150);
    };
    const watchers = [
        fs.watch(store.tasksDir, onFileChange),
        // kanban.jsonl changes under us on a pull, checkout or merge. Git replaces the file, so the folder is watched.
        fs.watch(store.home, (event, name) => { if (name === path.basename(store.exportPath)) onFileChange(); }),
    ];
    let version = store.dataVersion();
    let closed = false;
    const timers = [];
    timers.push(setInterval(() => {
        const v = store.dataVersion();
        if (v !== version) { version = v; pump(); }
    }, 500).unref());
    // Pings are events rather than comments, so the page can tell a quiet stream from a dead one.
    timers.push(setInterval(() => { for (const res of clients) res.write('event: ping\ndata: {}\n\n'); }, 25000).unref());
    timers.push(setInterval(() => {
        try { announceTranscripts(); } catch (e) { console.error(`Reading transcripts: ${e.message}`); }
        try { announcePlan(); } catch (e) { console.error(`Reading plan limits: ${e.message}`); }
    }, 1000).unref());

    // Sessions: whether each is still there, and for tools without hooks whether it is working, idle or
    // asking something. Idle sessions with something to act on are nudged.
    const watchSessions = () => {
        try {
            if (!sessions.available().tmux || !store.sessions({ live: true }).length) return;
            store.as('system', () => sessions.poll(store));
            nudgeIdle();
            pump();
        } catch (e) {
            console.error(`Watching sessions: ${e.message}`);
        }
    };
    watchSessions();
    timers.push(setInterval(watchSessions, 2000).unref());
    // Events every live session has read, and that are a fortnight old, are forgotten.
    // So is the plan limits history older than five weeks.
    const prune = () => { try { store.pruneEvents(); store.prunePlan(); } catch (e) { console.error(e.message); } };
    prune();
    timers.push(setInterval(prune, 6 * 3600e3).unref());
    // Closing the server (in tests) stops the watching too.
    server.on('close', () => {
        closed = true;
        watchers.forEach(w => w.close());
        timers.forEach(clearInterval);
        clearTimeout(timer);
    });

    // Types the profile's nudge into an idle session that has events to act on, unless it was nudged
    // recently or someone has just been typing into it.
    function nudgeIdle() {
        if (closed || !sessions.available().tmuxOk) return;
        let cfg;
        try { cfg = config.load(store.home); } catch (e) { return console.error(e.message); }
        const now = Date.now();
        for (const s of store.sessions({ live: true })) {
            const p = cfg.profiles[s.profile];
            if (s.status !== 'idle' || !p || !p.nudge) continue;
            if (s.nudged_at && now - Date.parse(s.nudged_at) < cfg.nudge.cooldownMs) continue;
            if (now - (lastTyped.get(s.id) || 0) < cfg.nudge.quietAfterTypingMs) continue;
            if (!store.inbox(s.id, { advance: false, actionableOnly: true }).length) continue;
            try {
                sessions.nudge(store, s.id);
            } catch (e) {
                console.error(`Nudging ${s.name}: ${e.message}`);
            }
        }
    }

    /* ---------- terminals ---------- */

    let wss;
    server.on('upgrade', (req, socket, head) => {
        const url = new URL(req.url, 'http://localhost');
        const m = url.pathname.match(/^\/api\/sessions\/(\d+)\/term$/);
        // A WebSocket is not bound by CORS, so the Origin check is the whole defence against another site
        // open in the same browser.
        if (!m || !allowedHost(req) || !authorized(req) || req.headers.origin !== `http://${req.headers.host}`) {
            socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
            return;
        }
        const WS = optional('ws');
        const pty = optional('node-pty');
        if (!WS || !pty) {
            socket.end('HTTP/1.1 501 Not Implemented\r\n\r\n');
            return;
        }
        wss = wss || new WS.WebSocketServer({ noServer: true });
        wss.handleUpgrade(req, socket, head, ws => attachTerminal(ws, pty, Number(m[1]), url));
    });

    // Each viewer is its own tmux client of the session, so several can watch one terminal.
    function attachTerminal(ws, pty, id, url) {
        let s;
        try {
            s = store.sessionOf(id);
            sessions.requireTmux();
        } catch (e) {
            return ws.close(4004, e.message.slice(0, 120));
        }
        const size = (v, d) => Math.max(10, Math.min(500, Number(v) || d));
        const [cmd, args] = sessions.attachCommand(store.home, s, { readOnly: url.searchParams.get('ro') === '1' });
        const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
        delete env.TMUX;
        let term;
        try {
            term = pty.spawn(cmd, args, {
                name: 'xterm-256color', cols: size(url.searchParams.get('cols'), 100), rows: size(url.searchParams.get('rows'), 30),
                cwd: store.home, env,
            });
        } catch (e) {
            return ws.close(4000, e.message.slice(0, 120));
        }
        let paused = false;
        const resumeWhenDrained = () => {
            if (ws.bufferedAmount < 256e3) { paused = false; term.resume(); } else setTimeout(resumeWhenDrained, 50);
        };
        term.onData(data => {
            if (ws.readyState !== ws.OPEN) return;
            ws.send(data);
            if (!paused && ws.bufferedAmount > 1e6) {
                paused = true;
                term.pause();
                setTimeout(resumeWhenDrained, 50);
            }
        });
        term.onExit(() => { if (ws.readyState === ws.OPEN) ws.close(4000, 'Detached'); });
        ws.on('message', raw => {
            let msg;
            try { msg = JSON.parse(raw); } catch { return; }
            if (msg.t === 'i' && typeof msg.d === 'string') {
                term.write(msg.d);
                lastTyped.set(s.id, Date.now());
            } else if (msg.t === 'r') {
                try { term.resize(size(msg.c, 100), size(msg.r, 30)); } catch { /* the client has gone */ }
            }
        });
        ws.on('close', () => { try { term.kill(); } catch { /* already gone */ } });
    }

    server.listen(port, host, () => {
        const p = server.address().port;
        const url = `http://127.0.0.1:${p}/` + (remote ? `?token=${token}` : '');
        console.log(`Kanban board for ${name} at ${url}  (Ctrl+C to stop)`);
        if (remote) {
            const addrs = host === '0.0.0.0' || host === '::' ? lanAddresses() : [host];
            for (const a of addrs) console.log(`  remote: http://${a.includes(':') ? `[${a}]` : a}:${p}/?token=${token}`);
            console.log(`  Listening on ${host}; plain HTTP, so use it on a network you trust. Token: ${path.join(store.home, '.kanban', 'token')}`);
        }
        console.log(`Tracker: ${store.home}`);
        const a = sessions.available();
        if (!a.tmux) console.log('Agent sessions are off: install tmux 3.2 or later.');
        else if (!a.pty || !optional('ws')) console.log('Terminals in the browser are off: run npm install in the kanban folder.');
        if (open) openFile(url);
    });
    server.on('error', e => {
        console.error(e.code === 'EADDRINUSE' ? `Port ${port} is in use; try --port <n>.` : e.message);
        process.exit(1);
    });
    return server;
}

const withText = e => ({ ...e, text: what(e) });

// What the page needs to know about a session.
function sessionView(s) {
    return {
        id: s.id, name: s.name, role: s.role, profile: s.profile, task_id: s.task_id, status: s.status,
        status_reason: s.status_reason, attention: attentionRank(s), attention_since: s.attention_since, exit_code: s.exit_code,
        worktree: s.worktree, branch: s.branch, cwd: s.cwd, created_at: s.created_at, updated_at: s.updated_at, ended_at: s.ended_at,
        worktreeRemoved: s.worktreeRemoved,
    };
}

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|localhost|::1)$/;
const TOKEN_COOKIE = 'kanban_token';

// KANBAN_TOKEN, or a random token kept in .kanban/token (ignored by git) so the URL survives restarts.
function loadToken(home) {
    if (process.env.KANBAN_TOKEN) return process.env.KANBAN_TOKEN;
    const file = path.join(home, '.kanban', 'token');
    try { const t = fs.readFileSync(file, 'utf8').trim(); if (t) return t; } catch { /* make one */ }
    const t = crypto.randomBytes(24).toString('base64url');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, t + '\n', { mode: 0o600 });
    return t;
}

function cookie(req, name) {
    for (const part of (req.headers.cookie || '').split(';')) {
        const i = part.indexOf('=');
        if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
    }
    return null;
}

function safeEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const x = Buffer.from(a), y = Buffer.from(b);
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function lanAddresses() {
    return Object.values(require('node:os').networkInterfaces()).flat()
        .filter(i => i && !i.internal && i.family === 'IPv4').map(i => i.address);
}

function localHost(req) {
    return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host || '');
}

function sameOrigin(req) {
    const origin = req.headers.origin;
    return !origin || origin === `http://${req.headers.host}`;
}

function readJson(req) {
    return new Promise((resolve, reject) => {
        let data = '';
        req.setEncoding('utf8');
        req.on('data', chunk => {
            data += chunk;
            if (data.length > 5e6) reject(new KanbanError('Request too large.', 413));
        });
        req.on('end', () => {
            try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new KanbanError('Body is not JSON.')); }
        });
        req.on('error', reject);
    });
}

// A WIP limit from the board: a whole number, with 0, blank or null for none; undefined leaves it alone.
function wipLimit(v) {
    if (v === undefined) return undefined;
    if (v === null || v === '') return 0;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) throw new KanbanError('A WIP limit is a whole number (0 or blank for none).');
    return n;
}

function send(res, status, value) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value ?? null));
}

// "Open file" uses KANBAN_OPEN when set (e.g. "code" or "subl"), otherwise the desktop's default handler.
function openFile(target) {
    const cmd = process.env.KANBAN_OPEN
        || (process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open');
    const child = spawn(cmd, [target], { detached: true, stdio: 'ignore', shell: process.platform === 'win32' });
    child.on('error', e => console.error(`Could not run ${cmd}: ${e.message}`));
    child.unref();
}

module.exports = { serve, boardName };
