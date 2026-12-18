// A session as a conversation: what it said, read from its transcript (GET /api/sessions/:id/transcript), with a
// box to answer it. The chat mounts into a pane next to the session's terminal; the page shows one or the other.
//
// It loads the tail of the conversation first and earlier messages as the reader scrolls up. While the page's
// event stream announces the transcript growing (`event: transcript`, passed in through notify), it asks for
// what is new: a tool call still waiting for its result comes again, and its message is redrawn in place.
(function () {
    'use strict';

    const esc = s => window.markdown.esc(s);
    const keys = window.KanbanShortcuts;
    const PAGE = 60;          // messages per request
    const NEAR_BOTTOM = 48;   // px from the bottom that still counts as following
    const NEAR_TOP = 300;     // px from the top that loads earlier messages
    const LIVE = s => !!s && s.status !== 'exited' && s.status !== 'lost';

    async function getJson(url) {
        const res = await fetch(url);
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error((data && data.error) || res.statusText);
        return data;
    }

    async function postJson(url, body) {
        const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error((data && data.error) || res.statusText);
        return data;
    }

    const clock = iso => {
        const d = iso ? new Date(iso) : null;
        return d && !isNaN(d) ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    };
    const stamp = iso => {
        const d = iso ? new Date(iso) : null;
        return d && !isNaN(d) ? d.toLocaleString() : '';
    };

    // Markdown for the chat: checkboxes are for reading here, not for ticking.
    function md(text) {
        return window.markdown.render(text).replace(/<input type="checkbox"/g, '<input type="checkbox" disabled');
    }

    // The board's events as the hooks delivered them ("[kanban] 2 new board events for …").
    const isBoardEvent = text => /^\s*\[kanban\]/.test(text || '');

    const STATUS = { busy: 'Working', idle: 'Idle', waiting: 'Waiting for you', starting: 'Starting', exited: 'Ended', lost: 'Gone' };

    /* ---------- the view: Chat or Terminal ---------- */

    // Remembered separately for sessions that keep a transcript and those that do not: Chat is the default for
    // the first, Terminal for the second.
    const hasTranscript = (session, caps) => {
        const p = caps && caps.profiles && caps.profiles.find(x => x.name === session.profile);
        return !!(p && p.transcript);
    };
    const viewKey = (session, caps) => `kanban.view.${hasTranscript(session, caps) ? 'transcript' : 'plain'}`;

    function viewFor(session, caps) {
        if (!session) return 'terminal';
        let stored = null;
        try { stored = localStorage.getItem(viewKey(session, caps)); } catch { /* storage off */ }
        if (stored === 'chat' || stored === 'terminal') return stored;
        return hasTranscript(session, caps) ? 'chat' : 'terminal';
    }

    function rememberView(session, caps, view) {
        try { localStorage.setItem(viewKey(session, caps), view); } catch { /* storage off */ }
    }

    // A Chat | Terminal switch, drawn into `slot`. onPick(view) is called when the user picks one.
    function renderToggle(slot, view, onPick) {
        if (!slot.firstChild) {
            slot.innerHTML = '<span class="view-toggle" role="group" aria-label="Show the session as">'
                + '<button type="button" data-view="chat" title="The conversation, from the session\'s transcript">Chat</button>'
                + '<button type="button" data-view="terminal" title="The session\'s terminal">Terminal</button></span>';
        }
        slot.onclick = e => {
            const b = e.target.closest('button[data-view]');
            if (b && b.getAttribute('aria-pressed') !== 'true') onPick(b.dataset.view);
        };
        slot.querySelectorAll('button[data-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
    }

    /* ---------- the chat ---------- */

    class Chat {
        // host: the pane the chat goes into. onTerminal(): show the terminal (to answer a prompt that needs keys).
        // onError(err): report a failure. task: whether the status line names the session's task.
        constructor(host, { onTerminal, onError } = {}) {
            this.onTerminal = onTerminal;
            this.onError = onError || (e => console.error(e));
            this.el = document.createElement('div');
            this.el.className = 'chat-host';
            this.el.hidden = true;
            this.el.innerHTML = `
                <div class="chat-status"></div>
                <div class="chat-scroll" tabindex="0" aria-live="polite">
                    <div class="chat-top"></div>
                    <ol class="chat-list"></ol>
                </div>
                <button type="button" class="chat-pill" hidden>New messages ↓</button>
                <div class="chat-waiting" hidden></div>
                <form class="chat-compose">
                    <textarea rows="1" aria-label="Message to the session"></textarea>
                    <button class="primary" type="submit">Send</button>
                </form>`;
            host.appendChild(this.el);
            const q = sel => this.el.querySelector(sel);
            Object.assign(this, {
                statusEl: q('.chat-status'), scroller: q('.chat-scroll'), topEl: q('.chat-top'), list: q('.chat-list'),
                pill: q('.chat-pill'), waitingEl: q('.chat-waiting'), form: q('.chat-compose'), input: q('.chat-compose textarea'),
            });
            this.session = null;
            this.reset();

            this.scroller.addEventListener('scroll', () => this.onScroll(), { passive: true });
            this.pill.addEventListener('click', () => this.toBottom());
            this.form.addEventListener('submit', e => { e.preventDefault(); this.send(); });
            this.input.addEventListener('keydown', e => {
                if (keys.is(e, 'chat-send')) { e.preventDefault(); this.send(); }
            });
            this.input.addEventListener('input', () => this.fitInput());
            this.waitingEl.addEventListener('click', e => { if (e.target.closest('[data-a=terminal]') && this.onTerminal) this.onTerminal(); });
            // What is expanded stays expanded when its message is redrawn (a tool call's result arriving). The click is
            // noted rather than the toggle that follows it, as the redraw can come between the two.
            this.list.addEventListener('click', e => {
                const summary = e.target.closest('summary');
                const li = summary && summary.closest('li[data-seq]');
                if (li) this.expanded[summary.parentElement.open ? 'delete' : 'add'](Number(li.dataset.seq));
            });
        }

        reset() {
            this.messages = new Map(); // seq -> message
            this.expanded = new Set(); // seqs of expanded tool calls and summaries
            this.first = 0;            // the oldest seq there is
            this.oldest = 0;           // the oldest seq loaded
            this.next = 0;             // ask from after this for what is new
            this.source = null;
            this.loaded = false;
            this.unseen = 0;
            this.following = true;
            this.fetching = null;
            this.again = false;
            this.stale = false;
            this.loadingOlder = false;
            this.gen = (this.gen || 0) + 1; // answers for an earlier session are dropped
            if (this.list) {
                this.list.innerHTML = '';
                this.topEl.innerHTML = '';
                this.pill.hidden = true;
            }
        }

        // Shows a session: loads its conversation when it is a different one, otherwise only redraws the status.
        open(session) {
            const same = this.session && this.session.id === session.id;
            this.session = session;
            this.renderStatus();
            if (same && this.loaded) return;
            if (!same) {
                this.reset();
                this.input.value = '';
            }
            this.load();
        }

        show(on) {
            const was = !this.el.hidden;
            this.el.hidden = !on;
            if (on && !was) {
                if (this.stale) { this.stale = false; this.refresh(); }
                if (this.following) requestAnimationFrame(() => this.toBottom());
            }
        }

        // Asks again for what is new, after the page's event stream was lost for a while.
        refresh() {
            if (this.session && this.loaded) this.fetchNew();
        }

        get visible() {
            return !this.el.hidden;
        }

        focus() {
            if (LIVE(this.session)) this.input.focus();
        }

        dispose() {
            this.gen++;
            clearTimeout(this.terminalTimer);
            this.el.remove();
            this.session = null;
        }

        // The page's event stream: { session, last, next } when a session's transcript has grown.
        notify(e) {
            if (!this.session || e.session !== this.session.id || !this.loaded) return;
            // A hidden chat asks when it shows again.
            if (this.visible) this.fetchNew(); else this.stale = true;
        }

        url(params) {
            const q = new URLSearchParams({ detail: '1', ...params });
            return `/api/sessions/${this.session.id}/transcript?${q}`;
        }

        async load() {
            const gen = this.gen;
            this.topEl.innerHTML = '<span class="hint">Loading…</span>';
            try {
                const out = await getJson(this.url({ last: PAGE }));
                if (gen !== this.gen) return;
                this.source = out.source;
                this.first = out.first;
                this.next = out.next;
                this.loaded = true;
                this.add(out.messages, { initial: true });
                this.renderTop();
                this.watchTerminal();
                this.toBottom();
                // A short tail may not fill the pane, so there is nothing to scroll: load more until it does.
                this.maybeOlder();
            } catch (e) {
                if (gen !== this.gen) return;
                this.topEl.innerHTML = `<span class="hint">Could not read the conversation: ${esc(e.message)}</span>`;
            }
        }

        // New and changed messages; one request at a time, and one more if anything was announced meanwhile.
        async fetchNew() {
            if (this.fetching) { this.again = true; return; }
            const gen = this.gen;
            this.fetching = getJson(this.url({ since: this.next }));
            try {
                const out = await this.fetching;
                if (gen !== this.gen) return;
                // The terminal stands in for a tool without a transcript: it is always the one message, redrawn.
                if (out.source !== this.source) { this.source = out.source; this.first = out.first; }
                this.next = out.next;
                this.add(out.messages);
                this.renderTop();
                this.watchTerminal();
            } catch (e) {
                if (gen === this.gen) this.onError(e);
            } finally {
                if (gen === this.gen) {
                    this.fetching = null;
                    if (this.again) { this.again = false; this.fetchNew(); }
                }
            }
        }

        async loadOlder() {
            if (this.loadingOlder || !this.oldest || this.oldest <= this.first) return;
            this.loadingOlder = true;
            const gen = this.gen;
            this.topEl.innerHTML = '<span class="hint">Loading earlier messages…</span>';
            try {
                const out = await getJson(this.url({ before: this.oldest, last: PAGE }));
                if (gen !== this.gen) return;
                this.first = out.first;
                if (!out.messages.length) this.oldest = this.first; // nothing before: the start
                this.prepend(out.messages);
            } catch (e) {
                if (gen === this.gen) this.onError(e);
            } finally {
                if (gen === this.gen) {
                    this.loadingOlder = false;
                    this.renderTop();
                    this.maybeOlder();
                }
            }
        }

        // A tool without a transcript shows its terminal's text, which nothing announces: it is read again every few
        // seconds while the chat shows it.
        watchTerminal() {
            clearTimeout(this.terminalTimer);
            if (this.source !== 'terminal' || !LIVE(this.session)) return;
            const gen = this.gen;
            this.terminalTimer = setTimeout(() => {
                if (gen !== this.gen) return;
                if (this.visible) this.fetchNew(); else this.stale = true;
            }, 3000);
        }

        maybeOlder() {
            if (this.visible && this.scroller.scrollTop < NEAR_TOP && this.oldest > this.first) this.loadOlder();
        }

        renderTop() {
            const s = this.session;
            const parts = [];
            if (this.source === 'none' && !this.messages.size) {
                parts.push(`<span class="hint">${LIVE(s) ? 'Nothing said yet.' : 'This session left no transcript.'}</span>`);
            } else if (this.source === 'terminal') {
                parts.push(`<span class="hint">${esc(s.profile)} keeps no transcript: this is its terminal's text.</span>`);
            } else if (this.oldest > this.first) {
                parts.push('<button type="button" class="link" data-a="older">Load earlier messages</button>');
            } else if (this.messages.size) {
                parts.push('<span class="hint">Start of the conversation</span>');
            }
            this.topEl.innerHTML = parts.join('');
            const older = this.topEl.querySelector('[data-a=older]');
            if (older) older.onclick = () => this.loadOlder();
        }

        /* ---------- messages ---------- */

        add(messages, { initial = false } = {}) {
            if (!messages.length) return;
            const atBottom = this.following;
            let added = 0;
            for (const m of messages) {
                const had = this.messages.has(m.seq);
                this.messages.set(m.seq, m);
                const li = this.item(m);
                const old = had && this.list.querySelector(`li[data-seq="${m.seq}"]`);
                if (old) old.replaceWith(li);
                else {
                    // Normally the newest; a message older than one shown goes in its place.
                    const last = this.list.lastElementChild;
                    const after = !last || Number(last.dataset.seq) < m.seq ? null
                        : [...this.list.children].find(x => Number(x.dataset.seq) > m.seq);
                    this.list.insertBefore(li, after || null);
                    if (!initial && !isQuiet(m)) added++;
                }
                if (!this.oldest || m.seq < this.oldest) this.oldest = m.seq;
            }
            if (atBottom) this.toBottom();
            else if (added) {
                this.unseen += added;
                this.pill.textContent = `${this.unseen} new message${this.unseen === 1 ? '' : 's'} ↓`;
                this.pill.hidden = false;
            }
        }

        prepend(messages) {
            if (!messages.length) return;
            const before = this.scroller.scrollHeight;
            const frag = document.createDocumentFragment();
            for (const m of messages) {
                if (this.messages.has(m.seq)) continue;
                this.messages.set(m.seq, m);
                frag.appendChild(this.item(m));
                if (!this.oldest || m.seq < this.oldest) this.oldest = m.seq;
            }
            this.list.insertBefore(frag, this.list.firstChild);
            // Keep what the reader was looking at in place.
            this.scroller.scrollTop += this.scroller.scrollHeight - before;
        }

        item(m) {
            const li = document.createElement('li');
            li.dataset.seq = m.seq;
            const time = `<time datetime="${esc(m.at || '')}" title="${esc(stamp(m.at))}">${esc(clock(m.at))}</time>`;
            const board = (m.role === 'user' || (m.role === 'system' && m.kind === 'hook')) && isBoardEvent(m.text);
            if (board) {
                li.className = 'msg board-event';
                const [head, ...rest] = m.text.trim().split('\n');
                li.innerHTML = `<div class="who">${time}<span>Board</span></div>
                    <div class="bubble"><div class="event-head">${esc(head.replace(/^\s*\[kanban\]\s*/, ''))}</div>
                    ${rest.join('\n').trim() ? `<div class="md">${md(rest.join('\n'))}</div>` : ''}</div>`;
                return li;
            }
            switch (m.role) {
                case 'user':
                    li.className = 'msg user';
                    li.innerHTML = `<div class="who">${time}<span>You</span></div><div class="bubble md">${md(m.text)}</div>`;
                    break;
                case 'assistant':
                    li.className = 'msg assistant';
                    li.innerHTML = `<div class="who">${time}<span>${esc(this.session ? this.session.name : 'Agent')}</span></div>`
                        + `<div class="bubble md">${md(m.text)}</div>`;
                    break;
                case 'tool':
                    li.className = 'msg tool';
                    li.innerHTML = toolHtml(m, this.expanded.has(m.seq));
                    break;
                default:
                    li.className = `msg system kind-${(m.kind || 'system').replace(/[^\w-]/g, '')}`;
                    li.innerHTML = systemHtml(m, time, this.expanded.has(m.seq));
            }
            return li;
        }

        /* ---------- scrolling ---------- */

        onScroll() {
            const s = this.scroller;
            this.following = s.scrollHeight - s.scrollTop - s.clientHeight < NEAR_BOTTOM;
            if (this.following) {
                this.unseen = 0;
                this.pill.hidden = true;
            }
            this.maybeOlder();
        }

        toBottom() {
            this.scroller.scrollTop = this.scroller.scrollHeight;
            this.following = true;
            this.unseen = 0;
            this.pill.hidden = true;
        }

        /* ---------- status and answering ---------- */

        renderStatus() {
            const s = this.session;
            if (!s) return;
            const live = LIVE(s);
            const bits = [
                `<span class="state"><i class="dot" data-status="${esc(s.status)}"></i>${esc(STATUS[s.status] || s.status)}</span>`,
                s.task_id != null ? `<span>task <b>#${esc(s.task_id)}</b></span>` : `<span>${esc(s.role || '')}</span>`,
                s.branch ? `<span>branch <code>${esc(s.branch)}</code></span>` : '',
                `<span class="hint">${esc(s.name)} · ${esc(s.profile)}</span>`,
            ];
            this.statusEl.innerHTML = bits.filter(Boolean).join('');
            this.statusEl.dataset.status = s.status;

            // A permission prompt is answered with keys, in the terminal.
            const waiting = s.status === 'waiting';
            this.waitingEl.hidden = !waiting;
            if (waiting) {
                this.waitingEl.innerHTML = `<span><b>Waiting for you</b>${s.status_reason ? `: ${esc(s.status_reason)}` : ''}.
                    A prompt like this is answered with keys in the terminal.</span>
                    ${this.onTerminal ? '<button type="button" class="primary" data-a="terminal">Answer in the terminal</button>' : ''}`;
            }
            this.input.disabled = !live;
            this.form.querySelector('button').disabled = !live;
            this.input.placeholder = live ? `Message ${s.name}…` : 'The session has ended: resume it to talk to it.';
            this.input.title = live ? `${keys.label('chat-send')} sends; ${keys.label('chat-newline')} starts a new line` : '';
        }

        async send() {
            const text = this.input.value.replace(/\s+$/, '');
            if (!text.trim() || !this.session || !LIVE(this.session)) return;
            const button = this.form.querySelector('button');
            button.disabled = true;
            try {
                await postJson(`/api/sessions/${this.session.id}/input`, { text });
                this.input.value = '';
                this.fitInput();
                this.toBottom();
            } catch (e) {
                this.onError(e);
            } finally {
                button.disabled = !LIVE(this.session);
            }
        }

        fitInput() {
            this.input.style.height = 'auto';
            this.input.style.height = `${Math.min(this.input.scrollHeight + 2, 200)}px`;
        }
    }

    // Messages that do not count as news for the "new messages" pill.
    const isQuiet = m => m.role === 'system' && ['meta', 'info', 'command'].includes(m.kind);

    function toolHtml(m, open) {
        const t = m.tool;
        const d = t.detail || {};
        const state = t.pending ? 'pending' : t.error ? 'error' : 'done';
        const icon = { pending: '<i class="spin" aria-label="Running"></i>', error: '✗', done: '✓' }[state];
        const firstLine = String(t.result || '').split('\n').map(l => l.trim()).find(Boolean) || '';
        const outcome = t.pending ? '' : t.error ? firstLine : '';
        return `<details class="tool-call" data-state="${state}"${open ? ' open' : ''}>
            <summary title="${esc(stamp(m.at))}"><span class="icon">${icon}</span><b>${esc(t.name)}</b>
                <span class="tool-input">${esc(t.input)}</span>${outcome ? `<span class="tool-error">${esc(outcome)}</span>` : ''}</summary>
            <div class="tool-body">
                <div class="label">Input</div><pre>${esc(d.input != null ? d.input : t.input)}</pre>
                <div class="label">${t.pending ? 'Running…' : t.error ? 'Error' : 'Result'}</div>
                ${t.pending ? '' : `<pre>${esc((d.result != null ? d.result : t.result) || '(no output)')}</pre>`}
            </div>
        </details>`;
    }

    function systemHtml(m, time, open) {
        const text = String(m.text || '');
        switch (m.kind) {
            case 'compact': case 'clear':
                return `<div class="divider"><span>${esc(text)}</span></div>`;
            case 'compact_summary': case 'recap':
                return `<details${open ? ' open' : ''}><summary>${m.kind === 'recap' ? 'Recap' : 'Summary of the earlier conversation'}</summary>`
                    + `<div class="md">${md(text)}</div></details>`;
            case 'command':
                return `<div class="line">${time}<code>${esc(text)}</code></div>`;
            case 'terminal':
                return `<pre class="terminal-text">${esc(text)}</pre>`;
            case 'error':
                return `<div class="line error">${time}<span>${esc(text)}</span></div>`;
            default: {
                const [head, ...rest] = text.split('\n');
                if (!rest.join('').trim()) return `<div class="line">${time}<span>${esc(head)}</span></div>`;
                return `<details${open ? ' open' : ''}><summary>${time}${esc(head)}</summary><pre>${esc(rest.join('\n').trim())}</pre></details>`;
            }
        }
    }

    window.KanbanChat = { Chat, viewFor, rememberView, renderToggle, hasTranscript };
})();
