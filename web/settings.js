// The Settings view: the board's columns and what a WIP limit does (shared: kanban.jsonl), the session settings in
// kanban.config.json (shared), and this browser's preferences (localStorage, through web/prefs.js).
//
// It is a view beside the board, the Flow view and the Usage view rather than a dialog: it is long, it has a URL
// (#settings), and the orchestrator tray stays beside it. Every change is saved as it is made, through the same API
// and store methods as the CLI, so the rules and the messages are the CLI's.
//
// It needs from app.js a 'kanban:change' event on the document when the board changes, and app.js applies a
// preference as soon as web/prefs.js says it changed.
(function () {
    'use strict';

    const $ = sel => document.querySelector(sel);
    const esc = markdown.esc;
    const prefs = window.KanbanPrefs;
    const panes = window.KanbanPanes;
    const keys = window.KanbanShortcuts;

    const state = {
        on: false,
        columns: null,
        settings: null,
        removing: null,     // the column whose "remove" row is open
        stale: false,       // a change arrived while the user was typing; render when they leave the field
        dragKey: null,
        seq: 0,
    };

    async function api(method, url, body) {
        const write = method !== 'GET';
        const res = await fetch(url, {
            method,
            headers: write ? { 'Content-Type': 'application/json' } : {},
            body: write ? JSON.stringify(body || {}) : undefined,
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error((data && data.error) || res.statusText);
        return data;
    }

    function toast(message, isError) {
        const el = $('#toast');
        el.textContent = message;
        el.className = 'toast' + (isError ? ' error' : '');
        el.onclick = null;
        el.hidden = false;
        clearTimeout(toast.timer);
        toast.timer = setTimeout(() => { el.hidden = true; }, Math.max(isError ? 5000 : 2000, message.length * 60));
    }
    const fail = e => toast(e.message, true);

    /* ---------- showing the view ---------- */

    function show(on) {
        if (on) {
            if (window.flowView) window.flowView.show(false);
            if (window.usageView) window.usageView.show(false);
        }
        state.on = on;
        $('#settings').hidden = !on;
        $('#board').hidden = on || !$('#flow').hidden || !$('#usage').hidden;
        document.body.classList.toggle('settings-on', on);
        $('#settings-btn').setAttribute('aria-pressed', String(on));
        if (on) {
            history.replaceState(null, '', '#settings');
            load();
        } else if (location.hash === '#settings') {
            history.replaceState(null, '', location.pathname);
        }
    }

    async function load() {
        const seq = ++state.seq;
        try {
            const [board, settings] = await Promise.all([api('GET', '/api/board'), api('GET', '/api/settings')]);
            if (seq !== state.seq) return;
            state.columns = board.columns;
            state.settings = settings;
            render();
        } catch (e) {
            if (seq === state.seq) $('#settings-body').innerHTML = `<p class="flow-empty">Could not load the settings: ${esc(e.message)}</p>`;
        }
    }

    // A re-render would take the field from under someone typing in it: wait until they leave it.
    function typing() {
        const a = document.activeElement;
        return a && $('#settings').contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && a.type !== 'radio' && a.type !== 'checkbox';
    }

    function render() {
        if (!state.on || !state.settings) return;
        if (typing()) { state.stale = true; return; }
        state.stale = false;
        const body = $('#settings-body');
        const scroll = body.scrollTop;
        body.innerHTML = columnsSection() + sessionsSection() + prefsSection();
        body.scrollTop = scroll;
    }

    const scope = shared => shared
        ? `<span class="scope shared" title="Saved for the board: everyone using this tracker, and committed with it">Shared · ${esc(shared)}</span>`
        : '<span class="scope local" title="Kept in this browser only (localStorage)">This browser only</span>';

    const options = (values, current, label = v => v) =>
        values.map(v => `<option value="${esc(v)}"${v === current ? ' selected' : ''}>${esc(label(v))}</option>`).join('');

    /* ---------- columns ---------- */

    // Kind: queue (waiting; `kanban start` takes a task from one), active (being worked on), done.
    const KINDS = { queue: 'Queue', active: 'Active', done: 'Done' };
    const SORTS = { manual: 'Your order', attention: 'Needs you first' };

    function columnsSection() {
        const cols = state.columns;
        const block = state.settings.wip === 'block';
        const rows = cols.map((c, i) => {
            const over = c.wip_limit && c.count > c.wip_limit;
            const removing = state.removing === c.key;
            const others = cols.filter(o => o.key !== c.key);
            return `
            <tr data-key="${esc(c.key)}" draggable="false"${removing ? ' class="removing"' : ''}>
                <td class="order">
                    <span class="grip" title="Drag to reorder" draggable="true">⋮⋮</span>
                    <button type="button" class="icon" data-act="up" title="Move left"${i === 0 ? ' disabled' : ''}>↑</button>
                    <button type="button" class="icon" data-act="down" title="Move right"${i === cols.length - 1 ? ' disabled' : ''}>↓</button>
                </td>
                <td><input data-field="label" value="${esc(c.label)}" aria-label="Label of ${esc(c.key)}"></td>
                <td><input data-field="rename" class="key" value="${esc(c.key)}" aria-label="Key of ${esc(c.label)}" spellcheck="false"
                    title="The status name tasks, the CLI and agents use (kanban move 7 ${esc(c.key)})"></td>
                <td><select data-field="kind" aria-label="Kind of ${esc(c.label)}" title="Queue: waiting (kanban start takes a task from one). Active: being worked on. Done: finished.">${options(Object.keys(KINDS), c.kind, k => KINDS[k])}</select></td>
                <td><input data-field="wip_limit" class="wip" type="number" min="0" step="1" value="${c.wip_limit || ''}" placeholder="none"
                    aria-label="WIP limit of ${esc(c.label)}" title="Work-in-progress limit: blank or 0 for none"></td>
                <td><select data-field="sort" aria-label="Sort of ${esc(c.label)}" title="Needs you first: tasks whose agent needs you float to the top">${options(Object.keys(SORTS), c.sort, k => SORTS[k])}</select></td>
                <td class="n${over ? ' over' : ''}">${c.count}${c.wip_limit ? ` / ${c.wip_limit}` : ''}</td>
                <td><button type="button" class="danger" data-act="remove"${cols.length === 1 ? ' disabled title="The board needs at least one column"' : ''}>Remove</button></td>
            </tr>
            ${removing ? `<tr class="remove-row" data-key="${esc(c.key)}"><td></td><td colspan="7">
                ${c.count ? `Remove <b>${esc(c.label)}</b> and move its ${c.count} task${c.count === 1 ? '' : 's'} to
                    <select data-field="moveTo" aria-label="Move its tasks to">${options(others.map(o => o.key), (others.find(o => o.kind === c.kind) || others[0] || {}).key, k => cols.find(o => o.key === k).label)}</select>`
                : `Remove <b>${esc(c.label)}</b>? It has no tasks.`}
                <button type="button" class="danger" data-act="remove-confirm">Remove column</button>
                <button type="button" data-act="remove-cancel">Cancel</button>
            </td></tr>` : ''}`;
        }).join('');
        return `
        <section class="settings-card" id="settings-columns">
            <h2>Columns ${scope('kanban.jsonl')}</h2>
            <p class="hint">Changes are saved as you make them, with the rules of <code>kanban column add|set|rm</code>. Renaming a key renames
                that status everywhere: every task in the column, the CLI (<code>kanban move 7 &lt;key&gt;</code>) and what agents are told; the history keeps the old name.</p>
            <div class="scroll">
            <table class="settings-table columns-table">
                <thead><tr><th>Order</th><th>Label</th><th>Key</th><th>Kind</th><th>WIP limit</th><th>Sort</th><th class="n">Tasks</th><th></th></tr></thead>
                <tbody>${rows}</tbody>
                <tfoot><tr class="add-row">
                    <td></td>
                    <td><input id="col-new-label" placeholder="Label" aria-label="New column label"></td>
                    <td><input id="col-new-key" class="key" placeholder="key" aria-label="New column key" spellcheck="false"></td>
                    <td><select id="col-new-kind" aria-label="New column kind">${options(Object.keys(KINDS), 'queue', k => KINDS[k])}</select></td>
                    <td><input id="col-new-wip" class="wip" type="number" min="0" step="1" placeholder="none" aria-label="New column WIP limit"></td>
                    <td colspan="2"><select id="col-new-after" aria-label="Place after">${options(cols.map(c => c.key), cols[cols.length - 1].key, k => `after ${cols.find(c => c.key === k).label}`)}</select></td>
                    <td><button type="button" class="primary" data-act="add">Add column</button></td>
                </tr></tfoot>
            </table>
            </div>
            <h3>When a column reaches its WIP limit ${scope('kanban.jsonl')}</h3>
            <div class="choices" role="radiogroup" aria-label="WIP limit behaviour">
                <label><input type="radio" name="wip-mode" value="warn"${block ? '' : ' checked'}>
                    <span><b>Warn</b> — the column shows <i>n / limit</i>, in red when over. Nothing is refused.</span></label>
                <label><input type="radio" name="wip-mode" value="block"${block ? ' checked' : ''}>
                    <span><b>Block</b> — a move or a new task into a full column is refused: on the board (which asks whether to force it),
                    by <code>kanban move</code>, <code>start</code>, <code>add</code> (unless <code>--force</code>) and by <code>kanban session spawn</code>.
                    Agents are told to ask rather than force, and the orchestrator hears of it.</span></label>
            </div>
        </section>`;
    }

    async function columnChange(key, field, input) {
        const c = state.columns.find(x => x.key === key);
        let value = input.value;
        if (field === 'label') {
            value = value.trim();
            if (value === c.label) return;
        }
        if (field === 'wip_limit' && (Number(value) || null) === (c.wip_limit || null)) return;
        if (field === 'rename') {
            value = value.trim();
            if (value === key) return;
            const n = c.count;
            if (!confirm(`Rename the status "${key}" to "${value}"?\n\nEvery task in ${c.label}${n ? ` (${n})` : ''} moves with it, and from now on the CLI and agents `
                + `use "${value}" (kanban move 7 ${value}). Agents already running were told "${key}". The history keeps the old name.`)) {
                input.value = key;
                return;
            }
        }
        try {
            await api('PATCH', `/api/columns/${encodeURIComponent(key)}`, { [field]: value });
            toast(`Saved ${field === 'rename' ? 'the key' : field === 'wip_limit' ? 'the WIP limit' : `the ${field}`} of ${field === 'label' ? value : c.label}`);
        } catch (e) {
            fail(e);
        }
        load();
    }

    async function moveColumn(key, position) {
        try {
            await api('PATCH', `/api/columns/${encodeURIComponent(key)}`, { position });
        } catch (e) { fail(e); }
        load();
    }

    async function addColumn() {
        const key = $('#col-new-key').value.trim();
        const label = $('#col-new-label').value.trim();
        if (!key && !label) return toast('Give the new column a label and a key.', true);
        try {
            await api('POST', '/api/columns', {
                key: key || label.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, ''),
                label: label || key, kind: $('#col-new-kind').value, wip_limit: $('#col-new-wip').value, after: $('#col-new-after').value,
            });
            toast(`Added ${label || key}`);
            await load();
        } catch (e) { fail(e); }
    }

    async function removeColumn(key) {
        const sel = document.querySelector('#settings [data-field="moveTo"]');
        try {
            await api('DELETE', `/api/columns/${encodeURIComponent(key)}`, { moveTo: sel ? sel.value : undefined });
            state.removing = null;
            toast(`Removed ${key}`);
        } catch (e) { fail(e); }
        load();
    }

    async function setWipMode(mode) {
        try {
            await api('PUT', '/api/settings/wip', { mode });
            toast(mode === 'block' ? 'Full columns now refuse moves' : 'Full columns now only warn');
        } catch (e) { fail(e); }
        load();
    }

    /* ---------- sessions: kanban.config.json ---------- */

    function sessionsSection() {
        const cfg = state.settings.config;
        const broken = !!cfg.error;
        const v = cfg.values || {}, d = cfg.defaults || {};
        const dis = broken ? ' disabled' : '';
        const field = (key, label, input, help) => `
            <div class="field">
                <label for="cfg-${key.replace('.', '-')}">${label}</label>
                ${input}
                <span class="hint">${help} <code>${esc(key)}</code></span>
            </div>`;
        const profiles = cfg.profiles || [];
        return `
        <section class="settings-card" id="settings-sessions">
            <h2>Sessions ${scope('kanban.config.json')}</h2>
            <p class="hint">In <code class="copy" title="Click to copy" data-copy="${esc(cfg.file)}">${esc(cfg.file)}</code>${cfg.exists ? '' : ' (not there yet: every setting is at its default, and the file is made on the first change)'}.
                Saving changes only that setting's text in the file; the rest of it stays as it is. Blank means the default.</p>
            ${broken ? `<div class="banner">${esc(cfg.error)} Fix the file by hand; the board will not write over it.</div>` : ''}
            ${field('defaultProfile', 'Default tool for new sessions',
                `<select id="cfg-defaultProfile" data-config="defaultProfile"${dis}>${profiles.map(p => `<option value="${esc(p.name)}"${p.name === v.defaultProfile ? ' selected' : ''}>${esc(p.label)} (${esc(p.name)})</option>`).join('')}</select>`,
                'What Start agent and Start (the orchestrator) offer first. Profiles are defined in the file (<code>kanban profiles</code>).')}
            ${field('review.base', 'Review base branch',
                `<input id="cfg-review-base" data-config="review.base" value="${esc(v['review.base'] ?? '')}" placeholder="${esc(d['review.base'] ?? '')}" spellcheck="false"${dis}>`,
                'The branch a task\'s Changes are compared with.')}
            ${field('worktrees.setup', 'Worktree setup command',
                `<input id="cfg-worktrees-setup" data-config="worktrees.setup" value="${esc(v['worktrees.setup'] ?? '')}" placeholder="none, e.g. npm install" spellcheck="false"${dis}>`,
                'A shell command run in each new task worktree before its agent starts.')}
            ${field('usage.planThresholds', 'Plan limit thresholds',
                `<input id="cfg-usage-planThresholds" data-config="usage.planThresholds" value="${esc(listText(v['usage.planThresholds']))}" placeholder="${esc(listText(d['usage.planThresholds']))}" spellcheck="false"${dis}>`,
                'Percents of the 5-hour, weekly or spend-limit window at which the orchestrator is told (once per window), e.g. 80, 95; none for no warnings.')}
            ${usagePrices(cfg)}
            <details class="file-box">
                <summary>The whole file${cfg.exists ? '' : ' (none yet)'}</summary>
                <p class="hint">Read-only here: edit it by hand, or use <code>kanban config set &lt;key&gt; &lt;value&gt;</code>. Profiles' commands are never changed from the board.</p>
                <pre>${cfg.exists ? esc(cfg.text) : '{}'}</pre>
            </details>
        </section>`;
    }

    function usagePrices(cfg) {
        if (!cfg.usage) return '';
        const { prices = {}, currency, ...rest } = cfg.usage;
        const n = x => (x == null ? '—' : Number(x).toLocaleString(undefined, { maximumFractionDigits: 4 }));
        const rows = Object.entries(prices).map(([model, p]) => `<tr><td><code>${esc(model)}</code></td><td class="n">${n(p.input)}</td><td class="n">${n(p.output)}</td>
            <td class="n">${n(p.cache_read ?? p.input * 0.1)}</td><td class="n">${n(p.cache_write ?? p.input * 1.25)}</td><td class="n">${n(p.cache_write_1h ?? p.input * 2)}</td>
            <td>${[p.fast ? `fast ×${n(p.fast)}` : '', p.long ? 'long-context rates' : ''].filter(Boolean).join(', ')}</td></tr>`).join('');
        const others = Object.entries(rest).map(([k, val]) => `<div class="field ro"><span>usage.${esc(k)}</span><code>${esc(JSON.stringify(val))}</code></div>`).join('');
        return `
            <details class="file-box">
                <summary>Usage prices (${Object.keys(prices).length} models, ${esc(currency)} per million tokens)</summary>
                <p class="hint">Read-only here: the Usage view's cost estimate. Change them in <code>usage.prices</code> in the file; an entry there replaces the built-in one.</p>
                ${others}
                <div class="scroll"><table class="settings-table prices">
                    <thead><tr><th>Model</th><th class="n">Input</th><th class="n">Output</th><th class="n">Cache read</th><th class="n">Cache write</th><th class="n">Cache write 1h</th><th></th></tr></thead>
                    <tbody>${rows}</tbody>
                </table></div>
            </details>`;
    }

    // A list setting shows as "80, 95"; an empty one as "none".
    const listText = v => (Array.isArray(v) ? (v.length ? v.join(', ') : 'none') : v ?? '');

    async function configChange(key, input) {
        const value = input.value.trim();
        const cfg = state.settings.config;
        if (listText(cfg.values[key]) === value) return;
        try {
            const next = await api('PUT', '/api/config', { key, value });
            state.settings = next;
            toast(value ? `Saved ${key}` : `${key} is back to its default`);
        } catch (e) { fail(e); }
        load();
    }

    /* ---------- preferences: this browser ---------- */

    function prefsSection() {
        const view = kind => prefs.get(`view.${kind}`) || (kind === 'transcript' ? 'chat' : 'terminal');
        const seg = (name, current, choices) => `<span class="pick" role="radiogroup">${choices.map(([v, l]) =>
            `<label><input type="radio" name="${name}" value="${v}"${v === current ? ' checked' : ''}><span>${l}</span></label>`).join('')}</span>`;
        const notifyOk = window.Notification && Notification.permission === 'granted';
        const row = (label, control, help) => `<div class="pref"><div><b>${label}</b>${help ? `<span class="hint">${help}</span>` : ''}</div>${control}</div>`;
        const popped = panes.poppedKeys ? panes.poppedKeys() : [];
        return `
        <section class="settings-card" id="settings-prefs">
            <h2>Preferences ${scope(null)}</h2>
            <p class="hint">They take effect at once, here and in popped-out windows.</p>
            ${row('Sessions with a transcript (Claude Code)', seg('pref-view-transcript', view('transcript'), [['chat', 'Chat'], ['terminal', 'Terminal']]),
                'How a session first shows in the Agent tab and the tray. The Chat | Terminal switch on a pane changes this too.')}
            ${row('Sessions without one (Codex, a shell)', seg('pref-view-plain', view('plain'), [['chat', 'Chat'], ['terminal', 'Terminal']]))}
            ${row('Orchestrator tray', seg('pref-dock-side', prefs.get('dock-side') === 'left' ? 'left' : 'right', [['left', 'Left'], ['right', 'Right']]))}
            ${row('Tray collapsed', `<input type="checkbox" id="pref-dock-collapsed"${prefs.get('dock-collapsed') ? ' checked' : ''}>`,
                'Start with the orchestrator tray folded to a rail (Ctrl+` opens it).')}
            ${row('Compact task header on the Agent tab', `<input type="checkbox" id="pref-compact"${prefs.get('drawer-details') === '1' ? '' : ' checked'}>`,
                'Hide priority, type, tags and the file row while the Agent tab is open, for a taller terminal. ⌄ in the header shows them.')}
            ${row('Desktop notifications', `<input type="checkbox" id="pref-notify"${prefs.get('notify') === '1' && notifyOk ? ' checked' : ''}>`,
                window.Notification ? (Notification.permission === 'denied' ? 'This browser has blocked notifications for the board; allow them in its site settings.' : 'When an agent needs your input.') : 'This browser has no desktop notifications.')}
            ${row('Theme', seg('pref-theme', prefs.theme(), [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]),
                'Open terminals take the new colors when they next open.')}
            ${row('Layout', '<button type="button" data-act="reset-layout">Reset layout</button>',
                `Forget the tray and drawer widths${popped.length ? ` and bring back the ${popped.length} popped-out pane${popped.length === 1 ? '' : 's'}` : ' and bring back any popped-out pane'}.`)}
        </section>`;
    }

    // prefs.set tells this window's listeners (app.js applies it); the storage event tells the other windows.
    const setPref = (key, value) => prefs.set(key, value);

    async function prefChange(el) {
        switch (el.name || el.id) {
            case 'pref-view-transcript': return setPref('view.transcript', el.value);
            case 'pref-view-plain': return setPref('view.plain', el.value);
            case 'pref-dock-side': return setPref('dock-side', el.value === 'left' ? 'left' : '');
            case 'pref-dock-collapsed': return setPref('dock-collapsed', el.checked ? '1' : '');
            case 'pref-compact': return setPref('drawer-details', el.checked ? '' : '1');
            case 'pref-theme': return setPref('theme', el.value === 'system' ? null : el.value);
            case 'pref-notify': {
                if (el.checked && window.Notification && Notification.permission !== 'granted') {
                    el.checked = (await Notification.requestPermission()) === 'granted';
                    if (!el.checked) toast('The browser did not allow notifications.', true);
                }
                return setPref('notify', el.checked ? '1' : '');
            }
        }
    }

    function resetLayout() {
        for (const key of ['dock-w', 'drawer-w', 'drawer-w-wide']) prefs.set(key, null);
        for (const key of panes.poppedKeys ? panes.poppedKeys() : []) panes.bringBack(key);
        toast('Layout reset');
        render();
    }

    /* ---------- wiring ---------- */

    const body = $('#settings-body');
    body.addEventListener('change', e => {
        const el = e.target;
        const row = el.closest('tr[data-key]');
        if (el.dataset.field && row && el.dataset.field !== 'moveTo') return columnChange(row.dataset.key, el.dataset.field, el);
        if (el.name === 'wip-mode') return setWipMode(el.value);
        if (el.dataset.config) return configChange(el.dataset.config, el);
        if (el.closest('#settings-prefs')) return prefChange(el);
    });
    // Enter in a field saves it (by leaving it); Escape puts the value back.
    body.addEventListener('keydown', e => {
        const el = e.target;
        if (el.tagName !== 'INPUT' || el.type === 'checkbox' || el.type === 'radio') return;
        if (keys.is(e, 'setting-save')) {
            e.preventDefault();
            if (el.closest('.add-row')) return addColumn();
            el.blur();
        } else if (keys.is(e, 'setting-revert')) {
            el.value = el.defaultValue;
            el.blur();
        }
    });
    body.addEventListener('focusout', () => setTimeout(() => { if (state.stale && !typing()) render(); }, 0));
    body.addEventListener('click', e => {
        const copy = e.target.closest('[data-copy]');
        if (copy) return navigator.clipboard.writeText(copy.dataset.copy).then(() => toast('Path copied'), fail);
        const b = e.target.closest('button[data-act]');
        if (!b) return;
        const row = b.closest('tr[data-key]');
        const key = row && row.dataset.key;
        const i = key ? state.columns.findIndex(c => c.key === key) : -1;
        switch (b.dataset.act) {
            case 'up': return moveColumn(key, i - 1);
            case 'down': return moveColumn(key, i + 1);
            case 'remove': state.removing = key; return render();
            case 'remove-cancel': state.removing = null; return render();
            case 'remove-confirm': return removeColumn(key);
            case 'add': return addColumn();
            case 'reset-layout': return resetLayout();
        }
    });

    // Reordering by dragging a row's grip.
    body.addEventListener('dragstart', e => {
        const grip = e.target.closest && e.target.closest('.grip');
        if (!grip) return;
        state.dragKey = grip.closest('tr').dataset.key;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', state.dragKey);
        grip.closest('tr').classList.add('dragging');
    });
    body.addEventListener('dragover', e => {
        if (!state.dragKey) return;
        const row = e.target.closest('.columns-table tbody tr[data-key]:not(.remove-row)');
        if (!row) return;
        e.preventDefault();
        body.querySelectorAll('.drop-before, .drop-after').forEach(r => r.classList.remove('drop-before', 'drop-after'));
        const r = row.getBoundingClientRect();
        row.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
    });
    body.addEventListener('drop', e => {
        if (!state.dragKey) return;
        const row = e.target.closest('.columns-table tbody tr[data-key]');
        e.preventDefault();
        const from = state.columns.findIndex(c => c.key === state.dragKey);
        const key = state.dragKey;
        state.dragKey = null;
        if (!row) return render();
        let to = state.columns.findIndex(c => c.key === row.dataset.key);
        if (row.classList.contains('drop-after')) to++;
        if (to > from) to--;
        if (to === from) return render();
        moveColumn(key, to);
    });
    body.addEventListener('dragend', () => {
        state.dragKey = null;
        body.querySelectorAll('.dragging, .drop-before, .drop-after').forEach(r => r.classList.remove('dragging', 'drop-before', 'drop-after'));
    });

    $('#settings-btn').addEventListener('click', () => show(!state.on));
    // The other views' buttons take over from this one.
    document.addEventListener('click', e => {
        if (state.on && e.target.closest && e.target.closest('#flow-btn, #usage-btn')) show(false);
    }, true);

    let pending = null;
    document.addEventListener('kanban:change', () => {
        if (!state.on) return;
        clearTimeout(pending);
        pending = setTimeout(load, 300);
    });
    // A preference changed in another window: show it.
    prefs.onChange(() => { if (state.on) render(); });

    if (location.hash === '#settings') show(true);

    window.settingsView = { show, refresh: load };
})();
