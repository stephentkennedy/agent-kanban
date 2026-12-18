// The task drawer's Changes tab: the task branch's diff against the review base, file by file, in unified or split
// form, with line comments that collect into a review for the task's agent. A file's patch is fetched when it
// comes into view, and kept while the file is unchanged. Which files are viewed is remembered in this browser,
// per task and per version of each file.
(function () {
    'use strict';

    const esc = window.markdown.esc;
    const keys = window.KanbanShortcuts;
    const STATUS = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', copied: 'C' };

    function remember(key, value) {
        try {
            if (value === undefined) return localStorage.getItem(`kanban.${key}`);
            if (value === null) localStorage.removeItem(`kanban.${key}`);
            else localStorage.setItem(`kanban.${key}`, value);
        } catch { return null; }
        return null;
    }

    const fmt = iso => iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const size = n => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`;
    const counts = (a, d) => `<span class="add">+${a}</span> <span class="del">−${d}</span>`;
    const keyOf = f => `${f.source}:${f.path}`;

    class View {
        constructor(host, { api, toast, fail, onSent }) {
            Object.assign(this, { host, api, toast, fail, onSent });
            this.taskId = null;
            this.data = null;
            this.patches = new Map();   // source:path:version -> patch, or a promise of one
            this.toggled = new Map();   // file key -> expanded (true) or collapsed (false), when the user chose
            this.mode = remember('diff-mode') === 'split' ? 'split' : 'unified';
            this.uncommitted = remember('diff-uncommitted') === '1';
            this.draft = null;          // the comment being written: { key, side, line, end }
            this.anchor = null;         // the last line clicked, for Shift-click ranges
            this.editing = null;        // the id of the pending comment being edited
            this.observer = new IntersectionObserver(entries => entries.forEach(e => {
                if (e.isIntersecting) this.loadPatch(e.target.dataset.key);
            }), { rootMargin: '800px 0px' });
            host.addEventListener('click', e => this.onClick(e));
            host.addEventListener('change', e => this.onChange(e));
            host.addEventListener('submit', e => this.onSubmit(e));
            host.addEventListener('keydown', e => this.onKey(e));
            host.addEventListener('mouseup', e => this.onMouseUp(e));
            host.addEventListener('input', e => {
                if (e.target.matches('[data-overall]')) remember(`review-draft.${this.taskId}`, e.target.value || null);
            });
        }

        // Shows a task's changes, reloading them; a different task starts afresh.
        open(task) {
            if (task.id !== this.taskId) {
                this.taskId = task.id;
                this.data = null;
                this.toggled.clear();
                this.draft = this.anchor = this.editing = null;
                this.host.innerHTML = '<p class="hint">Loading the changes…</p>';
            }
            return this.load();
        }

        // Whether reloading now would throw away something the user is typing.
        busy() {
            const typing = [...this.host.querySelectorAll('.cmt-form textarea, .cmt textarea')].some(t => t.value.trim());
            return typing || this.editing != null;
        }

        async load() {
            const id = this.taskId;
            let data;
            try {
                data = await this.api('GET', `/api/tasks/${id}/changes${this.uncommitted ? '?uncommitted=1' : ''}`);
            } catch (e) {
                if (this.taskId === id) this.host.innerHTML = `<p class="banner"><span>${esc(e.message)}</span><button type="button" data-a="reload">Try again</button></p>`;
                return;
            }
            if (this.taskId !== id) return;
            this.data = data;
            this.files = new Map([...data.files, ...(data.uncommitted ? data.uncommitted.files : [])].map(f => [keyOf(f), f]));
            this.viewed = this.readViewed();
            this.render();
        }

        /* ---------- comments ---------- */

        reviews() {
            return (this.data && this.data.reviews) || [];
        }

        pending() {
            return this.reviews().find(r => r.status === 'pending') || null;
        }

        // Every comment, with its review, in the order made.
        allComments() {
            return this.reviews().slice().reverse().flatMap(r => r.comments.map(c => ({ ...c, review: r })));
        }

        commentsFor(f) {
            return this.allComments().filter(c => c.where === f.source && c.path === f.path);
        }

        /* ---------- viewed ---------- */

        readViewed() {
            try { return JSON.parse(remember(`diff-viewed.${this.taskId}`) || '{}'); } catch { return {}; }
        }

        isViewed(f) {
            return this.viewed[keyOf(f)] === f.version;
        }

        setViewed(f, on) {
            if (on) this.viewed[keyOf(f)] = f.version;
            else delete this.viewed[keyOf(f)];
            // Entries for files no longer in the diff are dropped.
            const keep = Object.fromEntries(Object.entries(this.viewed).filter(([k]) => this.files.has(k)));
            remember(`diff-viewed.${this.taskId}`, JSON.stringify(keep));
        }

        expanded(f) {
            const key = keyOf(f);
            return this.toggled.has(key) ? this.toggled.get(key) : !this.isViewed(f);
        }

        /* ---------- rendering ---------- */

        render() {
            const d = this.data;
            this.observer.disconnect();
            if (d.reason) {
                this.host.innerHTML = `<div class="changes-empty"><p>${esc(d.reason)}</p></div>
                    <div class="review-box" data-review-box>${this.reviewBox()}</div>`;
                return;
            }
            const groups = [['committed', d.files, null]];
            if (d.uncommitted) groups.push(['uncommitted', d.uncommitted.files, d.worktree]);
            const lost = this.allComments().filter(c => !c.where);
            this.host.innerHTML = `
                <div class="changes-head">
                    <div class="changes-title">
                        <code title="The task's branch">${esc(d.branch)}</code> <span class="hint">compared with</span> <code>${esc(d.base)}</code>
                        <span class="hint">· ${plural(d.ahead, 'commit')}${d.behind ? `, ${d.base} is ${d.behind} ahead` : ''} · ${plural(d.files.length, 'file')}</span>
                        ${counts(d.additions, d.deletions)}
                    </div>
                    <div class="changes-tools">
                        <div class="seg" role="group" aria-label="Diff layout">
                            <button type="button" data-mode="unified" aria-pressed="${this.mode === 'unified'}">Unified</button>
                            <button type="button" data-mode="split" aria-pressed="${this.mode === 'split'}">Split</button>
                        </div>
                        <label class="toggle" title="${d.worktree ? esc(d.worktree) : 'No worktree has this branch checked out'}">
                            <input type="checkbox" data-a="uncommitted"${this.uncommitted ? ' checked' : ''}${d.worktree ? '' : ' disabled'}> Uncommitted</label>
                        <button type="button" data-a="reload" title="Load the branch again">Reload</button>
                    </div>
                </div>
                <div class="banner info" data-notice hidden><span></span><button type="button" data-a="reload">Reload</button></div>
                ${d.commits.length ? `<details class="commits"><summary>${plural(d.ahead, 'commit')}</summary><ol>${d.commits.map(c => `
                    <li><code>${esc(c.sha.slice(0, 8))}</code> ${esc(c.subject)} <span class="hint">${esc(c.author)}, ${esc(fmt(c.at))}</span></li>`).join('')}</ol></details>` : ''}
                <div class="changes-body">
                    <nav class="file-list" aria-label="Changed files">
                        ${groups.map(([source, files, where]) => this.fileList(source, files, where)).join('')}
                    </nav>
                    <div class="files">
                        ${d.files.length || (d.uncommitted && d.uncommitted.files.length) ? '' : `<p class="hint">${esc(d.branch)} has no changes against ${esc(d.base)} yet.</p>`}
                        ${groups.map(([source, files]) => `${source === 'uncommitted' && files.length ? `<h3 class="files-group">Uncommitted, in <code>${esc(d.worktree)}</code></h3>` : ''}
                            ${files.map(f => this.fileSection(f)).join('')}`).join('')}
                        ${lost.length ? `<section class="file lost"><header class="file-head"><span class="path">Comments on files no longer in the diff</span></header>
                            <div class="file-comments">${lost.map(c => this.commentCard(c, { quote: true, where: true })).join('')}</div></section>` : ''}
                    </div>
                </div>
                <div class="review-box" data-review-box>${this.reviewBox()}</div>`;
            this.host.querySelectorAll('.file[data-key]').forEach(el => {
                if (el.querySelector('.file-body:not([hidden])')) this.observer.observe(el);
            });
        }

        fileList(source, files, worktree) {
            if (source === 'uncommitted') {
                if (!files.length) return `<p class="hint">No uncommitted changes in ${esc(worktree)}.</p>`;
            } else if (!files.length) return '';
            const head = source === 'uncommitted' ? `<div class="file-list-group">Uncommitted</div>` : '';
            return head + '<ol>' + files.map(f => {
                const n = this.commentsFor(f).length;
                return `<li data-key="${esc(keyOf(f))}"${this.isViewed(f) ? ' class="viewed"' : ''}>
                    <span class="st" data-status="${f.status}" title="${f.status}${f.untracked ? ', untracked' : ''}">${STATUS[f.status] || 'M'}</span>
                    <a href="#" data-goto="${esc(keyOf(f))}" title="${esc(f.oldPath ? `${f.oldPath} → ${f.path}` : f.path)}"><bdi>${esc(f.path)}</bdi></a>
                    ${n ? `<span class="cmt-count" title="${plural(n, 'comment')}">${n}</span>` : ''}
                    <span class="nums">${f.binary ? 'bin' : counts(f.additions, f.deletions)}</span></li>`;
            }).join('') + '</ol>';
        }

        fileSection(f) {
            const key = keyOf(f);
            const open = this.expanded(f);
            const n = this.commentsFor(f).length;
            return `<section class="file" data-key="${esc(key)}">
                <header class="file-head">
                    <button type="button" class="icon fold" data-a="fold" aria-expanded="${open}" title="${open ? 'Collapse' : 'Expand'}">${open ? '▾' : '▸'}</button>
                    <span class="st" data-status="${f.status}">${STATUS[f.status] || 'M'}</span>
                    <span class="path">${f.oldPath ? `${esc(f.oldPath)} <span class="hint">→</span> ` : ''}${esc(f.path)}</span>
                    ${f.untracked ? '<span class="badge">untracked</span>' : ''}
                    ${f.mode ? `<span class="badge" title="File mode">${esc(f.mode[0])} → ${esc(f.mode[1])}</span>` : ''}
                    ${n ? `<span class="cmt-count">${plural(n, 'comment')}</span>` : ''}
                    <span class="nums">${f.binary ? 'binary' : counts(f.additions, f.deletions)}</span>
                    <label class="viewed" title="Viewed files stay collapsed until they change"><input type="checkbox" data-a="viewed"${this.isViewed(f) ? ' checked' : ''}> Viewed</label>
                </header>
                <div class="file-body"${open ? '' : ' hidden'}>${open ? this.fileBody(f) : ''}</div>
            </section>`;
        }

        patchKey(f) {
            return `${keyOf(f)}:${f.version}`;
        }

        loadPatch(key, { full = false } = {}) {
            const f = this.files && this.files.get(key);
            if (!f) return;
            const pk = this.patchKey(f);
            const have = this.patches.get(pk);
            if (have && !(full && have.large)) return;
            const id = this.taskId;
            const url = `/api/tasks/${id}/changes/file?source=${f.source}&path=${encodeURIComponent(f.path)}${full ? '&full=1' : ''}`;
            const loading = this.api('GET', url).then(
                p => p,
                e => ({ error: e.message }),
            ).then(p => {
                if (this.patches.get(pk) !== loading) return;
                this.patches.set(pk, p);
                if (p.head && f.source === 'committed' && this.data && p.head !== this.data.head) {
                    this.notice('The branch has new commits since this list was loaded.');
                }
                if (this.taskId === id) this.renderFile(key);
            });
            this.patches.set(pk, loading);
            if (this.patches.size > 400) this.patches.delete(this.patches.keys().next().value);
        }

        // A banner offering to reload, e.g. when the branch has new commits.
        notice(text) {
            const el = this.host.querySelector('[data-notice]');
            if (!el) return;
            el.querySelector('span').textContent = text;
            el.hidden = false;
        }

        renderFile(key) {
            const f = this.files.get(key);
            const el = this.host.querySelector(`.file[data-key="${CSS.escape(key)}"]`);
            if (!f || !el) return;
            const open = this.expanded(f);
            const fold = el.querySelector('[data-a=fold]');
            fold.textContent = open ? '▾' : '▸';
            fold.setAttribute('aria-expanded', String(open));
            fold.title = open ? 'Collapse' : 'Expand';
            el.querySelector('[data-a=viewed]').checked = this.isViewed(f);
            const n = this.commentsFor(f).length;
            const count = el.querySelector('.file-head .cmt-count');
            if (count) count.textContent = n ? plural(n, 'comment') : '';
            else if (n) el.querySelector('.file-head .nums').insertAdjacentHTML('beforebegin', `<span class="cmt-count">${plural(n, 'comment')}</span>`);
            const body = el.querySelector('.file-body');
            body.hidden = !open;
            body.innerHTML = open ? this.fileBody(f) : '';
            if (open) this.observer.observe(el);
            else this.observer.unobserve(el);
            const item = this.host.querySelector(`.file-list li[data-key="${CSS.escape(key)}"]`);
            if (item) item.classList.toggle('viewed', this.isViewed(f));
        }

        fileBody(f) {
            const p = this.patches.get(this.patchKey(f));
            const note = html => `<div class="file-note">${html}</div>`;
            if (!p || p.then) return note('Loading…');
            const comments = this.commentsFor(f);
            if (p.error) return note(`${esc(p.error)} <button type="button" data-a="retry">Try again</button>`);
            if (p.binary) return note('Binary file, not shown.') + this.looseComments(comments, new Set());
            if (p.large) {
                return note(`A large diff: ${f.additions + f.deletions} changed lines${f.size ? `, ${size(f.size)}` : ''}. `
                    + '<button type="button" data-a="full">Load it</button>') + this.looseComments(comments, new Set());
            }
            if (!p.hunks.length) {
                const why = f.status === 'renamed' ? 'Renamed, with no changes.' : f.mode ? 'Only the file mode changed.' : 'No changes to show.';
                return note(why) + this.looseComments(comments, new Set());
            }
            const placed = new Set();
            // A new or deleted file has one side only, so it is never split.
            const split = this.mode === 'split' && f.status !== 'added' && f.status !== 'deleted';
            const table = split ? this.splitTable(f, p, comments, placed) : this.unifiedTable(f, p, comments, placed);
            return this.looseComments(comments, placed) + table;
        }

        // Comments that are not at a line on show: outdated ones, and ones on lines outside the diff's hunks.
        looseComments(comments, placed) {
            const loose = comments.filter(c => !placed.has(c.id));
            if (!loose.length) return '';
            return `<div class="file-comments">${loose.map(c => this.commentCard(c, { quote: true, where: true })).join('')}</div>`;
        }

        // The comments (and the comment being written) that go under a line: comments sit under their last line.
        threadAt(f, comments, placed, side, line) {
            if (!line) return '';
            const here = comments.filter(c => !c.outdated && c.side === side && c.end_line === line && !placed.has(c.id));
            here.forEach(c => placed.add(c.id));
            const d = this.draft;
            const form = d && d.key === keyOf(f) && d.side === side && d.end === line ? this.commentForm(d) : '';
            if (!here.length && !form) return '';
            return here.map(c => this.commentCard(c)).join('') + form;
        }

        selected(f, side, line) {
            const d = this.draft;
            return !!(d && line && d.key === keyOf(f) && d.side === side && line >= d.line && line <= d.end);
        }

        unifiedTable(f, p, comments, placed) {
            const rows = [];
            for (const h of p.hunks) {
                rows.push(`<tr class="hunk"><td class="num" colspan="2"></td><td class="code">@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@ ${esc(h.header)}</td></tr>`);
                for (const l of h.lines) {
                    const cls = l.t === '+' ? 'add' : l.t === '-' ? 'del' : 'ctx';
                    const side = l.t === '-' ? 'old' : 'new';
                    const line = l.t === '-' ? l.o : l.n;
                    const sel = this.selected(f, 'old', l.o) || this.selected(f, 'new', l.n);
                    rows.push(`<tr class="l ${cls}${sel ? ' sel' : ''}">`
                        + `<td class="num" data-side="old" data-line="${l.o || ''}">${l.o || ''}</td>`
                        + `<td class="num" data-side="new" data-line="${l.n || ''}">${l.n || ''}</td>`
                        + `<td class="code" data-side="${side}" data-line="${line}"><span class="sign">${l.t === ' ' ? ' ' : l.t}</span>${esc(l.s)}${l.eof ? '<span class="eof" title="No newline at end of file">⏎̸</span>' : ''}</td></tr>`);
                    const thread = this.threadAt(f, comments, placed, 'old', l.t !== '+' ? l.o : null)
                        + this.threadAt(f, comments, placed, 'new', l.t !== '-' ? l.n : null);
                    if (thread) rows.push(`<tr class="thread"><td colspan="3">${thread}</td></tr>`);
                }
            }
            return `<table class="diff unified"><colgroup><col class="c-num"><col class="c-num"><col></colgroup><tbody>${rows.join('')}</tbody></table>`;
        }

        splitTable(f, p, comments, placed) {
            const rows = [];
            const cell = (l, side) => {
                if (!l) return '<td class="num empty"></td><td class="code empty"></td>';
                const n = side === 'old' ? l.o : l.n;
                const cls = l.t === '+' ? 'add' : l.t === '-' ? 'del' : 'ctx';
                return `<td class="num ${cls}" data-side="${side}" data-line="${n}">${n}</td>`
                    + `<td class="code ${cls}${this.selected(f, side, n) ? ' sel' : ''}" data-side="${side}" data-line="${n}">${esc(l.s)}${l.eof ? '<span class="eof" title="No newline at end of file">⏎̸</span>' : ''}</td>`;
            };
            const row = (left, right) => {
                rows.push(`<tr class="l">${cell(left, 'old')}${cell(right, 'new')}</tr>`);
                const thread = this.threadAt(f, comments, placed, 'old', left && left.o) + this.threadAt(f, comments, placed, 'new', right && right.n);
                if (thread) rows.push(`<tr class="thread"><td colspan="4">${thread}</td></tr>`);
            };
            for (const h of p.hunks) {
                rows.push(`<tr class="hunk"><td class="num"></td><td class="code" colspan="3">@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@ ${esc(h.header)}</td></tr>`);
                // Removed lines pair up with the added lines that follow them.
                for (let i = 0; i < h.lines.length;) {
                    const l = h.lines[i];
                    if (l.t === ' ') { row(l, l); i++; continue; }
                    const dels = [], adds = [];
                    while (i < h.lines.length && h.lines[i].t === '-') dels.push(h.lines[i++]);
                    while (i < h.lines.length && h.lines[i].t === '+') adds.push(h.lines[i++]);
                    for (let k = 0; k < Math.max(dels.length, adds.length); k++) row(dels[k], adds[k]);
                }
            }
            return `<table class="diff split"><colgroup><col class="c-num"><col><col class="c-num"><col></colgroup><tbody>${rows.join('')}</tbody></table>`;
        }

        lines(c) {
            const range = c.end_line > c.line ? `lines ${c.line}–${c.end_line}` : `line ${c.line}`;
            return c.side === 'old' ? `old ${range}` : range;
        }

        commentCard(c, { quote = false, where = false } = {}) {
            const r = c.review;
            const pending = r.status === 'pending';
            const badge = pending ? '<span class="badge pending">Pending</span>'
                : r.status === 'kept' ? `<span class="badge kept" title="No agent was running">Kept, not sent</span>`
                : `<span class="badge sent" title="${esc(fmt(r.sent_at))}">Sent</span>`;
            const editing = pending && this.editing === c.id;
            const place = where ? `${esc(c.path)}${c.source === 'uncommitted' ? ' (uncommitted)' : ''}, ` : '';
            return `<div class="cmt${pending ? ' pending' : ''}${c.outdated ? ' outdated' : ''}" data-id="${c.id}">
                <div class="cmt-head">
                    <b>${place}${this.lines(c)}</b> ${badge}
                    ${c.outdated ? '<span class="badge outdated" title="These lines have changed since the comment was made">Outdated</span>' : ''}
                    <span class="spacer"></span>
                    ${pending && !editing ? '<button type="button" data-a="edit">Edit</button><button type="button" class="danger" data-a="delete">Delete</button>' : ''}
                </div>
                ${quote || c.outdated ? `<pre class="quote">${esc(c.quote)}</pre>` : ''}
                ${editing ? `<form class="cmt-edit" data-a="save-edit"><textarea rows="3" aria-label="Comment">${esc(c.body)}</textarea>
                    <div class="cmt-actions"><span class="hint">${keys.label('comment-submit')} saves</span><button type="button" data-a="cancel-edit">Cancel</button><button class="primary">Save</button></div></form>`
                    : `<div class="cmt-body">${esc(c.body)}</div>`}
            </div>`;
        }

        commentForm(d) {
            const range = d.end > d.line ? `lines ${d.line}–${d.end}` : `line ${d.line}`;
            return `<form class="cmt-form" data-a="comment">
                <div class="hint">Comment on ${d.side === 'old' ? 'old ' : ''}${range}. Shift-click another line for a range.</div>
                <textarea rows="3" placeholder="What should the agent change?" aria-label="Comment"></textarea>
                <div class="cmt-actions"><span class="hint">${keys.label('comment-submit')} adds it</span><button type="button" data-a="cancel">Cancel</button>
                    <button class="primary">Add to review</button></div>
            </form>`;
        }

        reviewBox() {
            const d = this.data;
            const pending = this.pending();
            const n = pending ? pending.comments.length : 0;
            const s = d.liveSession;
            const kept = this.reviews().filter(r => r.status === 'kept');
            const sent = this.reviews().filter(r => r.status === 'sent');
            const target = s ? `Goes to <b>${esc(s.name)}</b> as one message.`
                : 'No agent is running on this task: the review will be kept on the task until you resume or start one.';
            const draft = remember(`review-draft.${this.taskId}`) || '';
            return `
                <div class="review-head">
                    <strong>${n ? `Pending review · ${plural(n, 'comment')}` : 'Review'}</strong>
                    <span class="hint">${n ? target : 'Click a line in the diff to comment on it; Shift-click for a range.'}</span>
                </div>
                <textarea data-overall rows="2" placeholder="Overall comment (optional)" aria-label="Overall comment">${esc(draft)}</textarea>
                <div class="review-actions">
                    ${sent.length ? `<span class="hint">${plural(sent.length, 'review')} sent before; their comments are in the diff.</span>` : ''}
                    <span class="spacer"></span>
                    ${pending ? '<button type="button" class="danger" data-a="discard">Discard</button>' : ''}
                    <button type="button" class="primary" data-a="send">Send review</button>
                </div>
                ${kept.map(r => `<div class="kept-review">
                    <span>A review with ${plural(r.comments.length, 'comment')} from ${esc(fmt(r.submitted_at))} is kept on the task: no agent was running.
                        ${r.reaches ? `${esc(r.reaches)} has it in its inbox.` : ''}</span>
                    <button type="button" data-a="deliver" data-review="${r.id}"${s ? '' : ' disabled title="Start or resume an agent first"'}>${r.reaches ? 'Send again' : 'Send to agent'}</button>
                </div>`).join('')}`;
        }

        renderReviewBox() {
            const box = this.host.querySelector('[data-review-box]');
            if (box) box.innerHTML = this.reviewBox();
            this.host.querySelectorAll('.file-list li[data-key]').forEach(li => {
                const f = this.files.get(li.dataset.key);
                const n = f ? this.commentsFor(f).length : 0;
                let badge = li.querySelector('.cmt-count');
                if (!n) { if (badge) badge.remove(); return; }
                if (!badge) {
                    li.querySelector('.nums').insertAdjacentHTML('beforebegin', '<span class="cmt-count"></span>');
                    badge = li.querySelector('.cmt-count');
                }
                badge.textContent = n;
                badge.title = plural(n, 'comment');
            });
        }

        /* ---------- events ---------- */

        lineAt(td) {
            const line = Number(td.dataset.line);
            if (!line) return null;
            const file = td.closest('.file[data-key]');
            return file ? { key: file.dataset.key, side: td.dataset.side, line } : null;
        }

        startDraft(at, extend) {
            if (this.draft && this.busy() && !confirm('Discard the comment you are writing?')) return;
            const a = this.anchor;
            if (extend && a && a.key === at.key && a.side === at.side) {
                this.draft = { key: at.key, side: at.side, line: Math.min(a.line, at.line), end: Math.max(a.line, at.line) };
            } else {
                this.draft = { key: at.key, side: at.side, line: at.line, end: at.line };
                this.anchor = at;
            }
            const old = this.host.querySelector('.cmt-form');
            const oldKey = old && old.closest('.file[data-key]').dataset.key;
            if (oldKey && oldKey !== at.key) this.renderFile(oldKey);
            this.renderFile(at.key);
            const form = this.host.querySelector('.cmt-form textarea');
            if (form) form.focus();
        }

        onMouseUp(e) {
            // A text selection across lines of one side of a file comments on those lines.
            const sel = window.getSelection();
            if (!sel || sel.isCollapsed || !e.target.closest('.diff')) return;
            const cellOf = node => (node && (node.nodeType === 1 ? node : node.parentElement)).closest('td[data-line]');
            const a = cellOf(sel.anchorNode), b = cellOf(sel.focusNode);
            if (!a || !b || a === b) return;
            const from = this.lineAt(a), to = this.lineAt(b);
            if (!from || !to || from.key !== to.key || from.side !== to.side || from.line === to.line) return;
            this.anchor = from;
            this.startDraft(to, true);
        }

        async onClick(e) {
            const t = e.target;
            const a = t.closest('[data-a]');
            const act = a && a.dataset.a;
            if (t.closest('[data-mode]')) {
                this.mode = t.closest('[data-mode]').dataset.mode;
                remember('diff-mode', this.mode);
                this.render();
                return;
            }
            if (t.closest('[data-goto]')) {
                e.preventDefault();
                const key = t.closest('[data-goto]').dataset.goto;
                this.toggled.set(key, true);
                this.renderFile(key);
                const el = this.host.querySelector(`.file[data-key="${CSS.escape(key)}"]`);
                if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
                return;
            }
            const file = t.closest('.file[data-key]');
            const key = file && file.dataset.key;
            if (act === 'reload') return this.busy() && !confirm('Reloading discards the comment you are writing. Reload?') ? null : this.load();
            if (act === 'fold') {
                const f = this.files.get(key);
                this.toggled.set(key, !this.expanded(f));
                return this.renderFile(key);
            }
            if (act === 'full') return this.loadPatch(key, { full: true });
            if (act === 'retry') {
                this.patches.delete(this.patchKey(this.files.get(key)));
                this.renderFile(key);
                return this.loadPatch(key);
            }
            if (act === 'cancel') {
                this.draft = null;
                return this.renderFile(key);
            }
            if (act === 'edit') {
                this.editing = Number(t.closest('.cmt').dataset.id);
                this.rerenderComments();
                const area = this.host.querySelector('.cmt-edit textarea');
                if (area) { area.focus(); area.setSelectionRange(area.value.length, area.value.length); }
                return;
            }
            if (act === 'cancel-edit') {
                this.editing = null;
                return this.rerenderComments();
            }
            if (act === 'delete') return this.deleteComment(Number(t.closest('.cmt').dataset.id));
            if (act === 'send') return this.send();
            if (act === 'discard') return this.discard();
            if (act === 'deliver') return this.deliver(Number(a.dataset.review));
            if (act) return;
            const td = t.closest('.diff td[data-line]');
            if (!td || t.closest('.thread')) return;
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed && String(sel).trim()) return;
            const at = this.lineAt(td);
            if (at) this.startDraft(at, e.shiftKey);
        }

        onChange(e) {
            const t = e.target;
            if (t.matches('[data-a=uncommitted]')) {
                this.uncommitted = t.checked;
                remember('diff-uncommitted', t.checked ? '1' : null);
                return this.load();
            }
            if (t.matches('[data-a=viewed]')) {
                const key = t.closest('.file[data-key]').dataset.key;
                const f = this.files.get(key);
                this.setViewed(f, t.checked);
                this.toggled.set(key, !t.checked);
                this.renderFile(key);
                // Ticking a file as viewed moves on to the next one.
                if (t.checked) {
                    const el = this.host.querySelector(`.file[data-key="${CSS.escape(key)}"]`);
                    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: 'start' });
                }
            }
        }

        onSubmit(e) {
            e.preventDefault();
            const form = e.target;
            if (form.matches('.cmt-form')) return this.addComment(form);
            if (form.matches('.cmt-edit')) return this.saveEdit(form);
        }

        onKey(e) {
            if (keys.is(e, 'comment-submit') && e.target.matches('.cmt-form textarea, .cmt-edit textarea')) {
                e.preventDefault();
                e.target.form.requestSubmit();
            } else if (keys.is(e, 'comment-cancel') && e.target.matches('.cmt-form textarea') && !e.target.value.trim()) {
                e.stopPropagation();
                const key = e.target.closest('.file[data-key]').dataset.key;
                this.draft = null;
                this.renderFile(key);
            }
        }

        // Re-renders every open file that shows comments, after one changed.
        rerenderComments() {
            this.host.querySelectorAll('.file[data-key]').forEach(el => {
                const f = this.files.get(el.dataset.key);
                if (f && this.expanded(f) && (this.commentsFor(f).length || el.querySelector('.cmt'))) this.renderFile(el.dataset.key);
            });
            const lost = this.host.querySelector('.file.lost .file-comments');
            if (lost) lost.innerHTML = this.allComments().filter(c => !c.where).map(c => this.commentCard(c, { quote: true, where: true })).join('');
            this.renderReviewBox();
        }

        async addComment(form) {
            const d = this.draft;
            const body = form.querySelector('textarea').value.trim();
            if (!d || !body) return;
            const f = this.files.get(d.key);
            const button = form.querySelector('button.primary');
            button.disabled = true;
            try {
                const c = await this.api('POST', `/api/tasks/${this.taskId}/review/comments`, {
                    path: f.path, source: f.source, side: d.side, line: d.line, end_line: d.end, body,
                });
                let pending = this.pending();
                if (!pending) {
                    pending = { id: c.review_id, status: 'pending', comments: [] };
                    this.data.reviews.unshift(pending);
                }
                pending.comments.push(c);
                this.draft = null;
                this.renderFile(d.key);
                this.renderReviewBox();
            } catch (e) {
                button.disabled = false;
                this.fail(e);
            }
        }

        async saveEdit(form) {
            const id = this.editing;
            const body = form.querySelector('textarea').value.trim();
            if (!body) return this.fail(new Error('A comment needs some text; use Delete to remove it.'));
            try {
                const c = await this.api('PATCH', `/api/tasks/${this.taskId}/review/comments/${id}`, { body });
                const pending = this.pending();
                const i = pending.comments.findIndex(x => x.id === id);
                if (i >= 0) pending.comments[i] = { ...pending.comments[i], body: c.body, updated_at: c.updated_at };
                this.editing = null;
                this.rerenderComments();
            } catch (e) { this.fail(e); }
        }

        async deleteComment(id) {
            if (!confirm('Delete this comment?')) return;
            try {
                await this.api('DELETE', `/api/tasks/${this.taskId}/review/comments/${id}`);
                const pending = this.pending();
                pending.comments = pending.comments.filter(c => c.id !== id);
                if (!pending.comments.length) this.data.reviews = this.reviews().filter(r => r !== pending);
                if (this.editing === id) this.editing = null;
                this.rerenderComments();
            } catch (e) { this.fail(e); }
        }

        async discard() {
            const pending = this.pending();
            if (!pending || !confirm(`Discard the pending review and its ${plural(pending.comments.length, 'comment')}?`)) return;
            try {
                await this.api('DELETE', `/api/tasks/${this.taskId}/review`);
                this.data.reviews = this.reviews().filter(r => r !== pending);
                this.rerenderComments();
            } catch (e) { this.fail(e); }
        }

        async send() {
            const area = this.host.querySelector('[data-overall]');
            const body = area ? area.value.trim() : '';
            const pending = this.pending();
            if (!pending && !body) return this.fail(new Error('Add a comment on a line, or an overall comment, first.'));
            if (this.host.querySelector('.cmt-form textarea') && this.host.querySelector('.cmt-form textarea').value.trim()
                && !confirm('The comment you are writing has not been added. Send the review without it?')) return;
            const button = this.host.querySelector('[data-a=send]');
            if (button) button.disabled = true;
            try {
                const r = await this.api('POST', `/api/tasks/${this.taskId}/review/send`, { body });
                remember(`review-draft.${this.taskId}`, null);
                this.draft = null;
                if (r.delivered) this.toast(`Review sent to ${r.session.name}`);
                else this.toast(r.hint, false);
                if (this.onSent) this.onSent(r);
                await this.load();
            } catch (e) {
                if (button) button.disabled = false;
                this.fail(e);
            }
        }

        async deliver(reviewId) {
            try {
                const r = await this.api('POST', `/api/tasks/${this.taskId}/reviews/${reviewId}/send`);
                this.toast(`Review sent to ${r.session.name}`);
                if (this.onSent) this.onSent(r);
                await this.load();
            } catch (e) { this.fail(e); }
        }
    }

    window.KanbanChanges = { View };
})();
