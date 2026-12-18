// The Usage view: tokens the agents used and an estimate of what they cost, by task, session and model and over
// time, from GET /api/usage. Also the Usage section of a task's drawer, from GET /api/tasks/:id/usage.
//
// It needs from app.js what the Flow view does: window.kanbanApp.openTask, a 'kanban:change' event on the document
// when the board changes, and a call to usageView.task(id) when the drawer renders a task.
(function () {
    'use strict';

    const $ = sel => document.querySelector(sel);
    const esc = markdown.esc;
    const VIEW_KEY = 'kanban.view';
    const tz = () => String(new Date().getTimezoneOffset());

    const state = {
        on: false,
        data: null,
        since: '7d',
        metric: 'cost',     // the chart shows cost or tokens
        seq: 0,
        order: [],          // models in the order they were first used: each keeps its color
        taskId: null,       // the task the drawer shows
        taskSeq: 0,
        taskAt: 0,          // when the drawer's usage was last asked for
    };

    async function get(url) {
        const res = await fetch(url);
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error((data && data.error) || res.statusText);
        return data;
    }

    /* ---------- formatting ---------- */

    function compact(n) {
        n = Number(n) || 0;
        const abs = Math.abs(n);
        const fix = (v, unit) => `${v >= 100 ? Math.round(v) : v >= 10 ? v.toFixed(1).replace(/\.0$/, '') : v.toFixed(2).replace(/\.?0+$/, '')}${unit}`;
        if (abs >= 1e9) return fix(n / 1e9, 'B');
        if (abs >= 1e6) return fix(n / 1e6, 'M');
        if (abs >= 1e3) return fix(n / 1e3, 'k');
        return String(Math.round(n));
    }
    const num = n => Number(n || 0).toLocaleString();
    function money(v, currency) {
        const cur = currency || (state.data && state.data.currency) || 'USD';
        if (v > 0 && v < 0.01) return `<${money(0.01, cur)}`;
        try {
            return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, maximumFractionDigits: 2 }).format(v);
        } catch {
            return `${v.toFixed(2)} ${cur}`;
        }
    }
    const when = iso => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
    const slotLabel = (iso, unit) => (unit === 'hour'
        ? new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric' })
        : new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));

    // A model keeps its color whatever the period: the slot is its place in the order models were first used.
    // Past the eighth, gray.
    function colorOf(model) {
        const i = state.order.indexOf(model);
        return i < 0 || i >= 8 ? 'var(--series-other)' : `var(--series-${i + 1})`;
    }
    const swatch = model => `<i class="sw" style="background:${colorOf(model)}"></i>`;
    function learnOrder(d) {
        for (const m of d.model_order || []) if (!state.order.includes(m)) state.order.push(m);
    }

    function ticks(max, count = 4) {
        if (max <= 0) return [0, 1];
        const raw = max / count;
        const mag = 10 ** Math.floor(Math.log10(raw));
        const step = [1, 2, 2.5, 5, 10].map(s => s * mag).find(s => s >= raw);
        const out = [];
        for (let v = 0; v <= max + step * 0.001; v += step) out.push(+v.toFixed(10));
        if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
        return out;
    }

    /* ---------- showing the view ---------- */

    function show(on) {
        if (on && window.flowView) window.flowView.show(false);
        state.on = on;
        $('#usage').hidden = !on;
        // The board comes back unless the Flow view is taking over.
        $('#board').hidden = on || !$('#flow').hidden;
        document.body.classList.toggle('usage-on', on);
        $('#usage-btn').setAttribute('aria-pressed', String(on));
        if (on) {
            try { localStorage.setItem(VIEW_KEY, 'usage'); } catch { /* private mode */ }
            if (!location.hash || location.hash === '#flow') history.replaceState(null, '', '#usage');
            load();
        } else if (location.hash === '#usage') {
            history.replaceState(null, '', location.pathname);
            try { localStorage.setItem(VIEW_KEY, 'board'); } catch { /* private mode */ }
        }
    }

    async function load() {
        const seq = ++state.seq;
        try {
            const data = await get(`/api/usage?${new URLSearchParams({ since: state.since, tz: tz() })}`);
            if (seq !== state.seq) return;
            state.data = data;
            learnOrder(data);
            render();
        } catch (e) {
            if (seq === state.seq) $('#usage-body').innerHTML = `<p class="flow-empty">Could not load the usage: ${esc(e.message)}</p>`;
        }
    }

    /* ---------- the view ---------- */

    function render() {
        const d = state.data;
        if (!d || !state.on) return;
        $('#usage-since').value = state.since;
        const body = $('#usage-body');
        if (!d.totals.calls) {
            body.innerHTML = `${tiles(d)}<p class="flow-empty">No agent session used any tokens ${state.since === 'all' ? 'yet' : 'in this period'}.
                Usage is read from the transcripts Claude Code keeps for each session.</p>${note(d)}`;
            return;
        }
        const width = Math.max(320, body.clientWidth);
        const chart = timeChart(d, width);
        body.innerHTML = `
            ${tiles(d)}
            <section class="flow-card"><h2>Over time <span class="sub">${state.metric === 'cost' ? 'estimated cost' : 'tokens'} by model, each ${d.period.unit}</span>
                <span class="seg" role="group" aria-label="Measure">
                    <button type="button" data-metric="cost" aria-pressed="${state.metric === 'cost'}">Cost</button>
                    <button type="button" data-metric="tokens" aria-pressed="${state.metric === 'tokens'}">Tokens</button>
                </span></h2>${chart.html}</section>
            ${taskSection(d)}
            ${modelSection(d)}
            ${sessionSection(d)}
            ${note(d)}`;
        chart.wire(body);
    }

    function tiles(d) {
        const t = d.totals, o = d.orchestrator;
        const input = t.input + t.cache_read + t.cache_write;
        const tile = (label, value, sub, flag) => `<div class="tile${flag ? ' flag' : ''}"><span class="label">${label}</span>
            <span class="value">${value}</span><span class="sub">${sub}</span></div>`;
        return `<div class="tiles">
            ${tile('Estimated cost', money(t.cost), t.unpriced ? `⚠ ${compact(t.unpriced)} tokens have no price` : 'at list prices; not a bill', t.unpriced > 0)}
            ${tile('Tokens', compact(t.tokens), `${num(t.calls)} calls`)}
            ${tile('Output', compact(t.output), `${t.calls ? compact(t.output / t.calls) : 0} a call`)}
            ${tile('Prompt', compact(input), `${input ? Math.round((t.cache_read / input) * 100) : 0}% read from cache`)}
            ${tile('Cache writes', compact(t.cache_write), t.cache_write_1h ? `${Math.round((t.cache_write_1h / t.cache_write) * 100)}% for an hour` : 'for five minutes')}
            ${tile('Orchestrator', money(o.cost), t.cost ? `${Math.round((o.cost / t.cost) * 100)}% of the cost` : `${compact(o.tokens)} tokens`)}
        </div>`;
    }

    function note(d) {
        const gone = d.sessions.filter(s => s.gone).length;
        return `<p class="flow-note">Counted from each session's Claude Code transcript, subagents included; each API call once.
            Cost is an estimate from the price table (<code>usage.prices</code> in kanban.config.json, per million tokens), not what was billed:
            a subscription is not billed per token at all.${d.unpriced.length ? ` No price for ${d.unpriced.map(esc).join(', ')}: add one to count it.` : ''}
            ${gone ? `${gone} session${gone === 1 ? '' : 's'} marked ◌ keep${gone === 1 ? 's' : ''} the totals last read: the transcript has gone.` : ''}
            As of ${esc(when(d.now))}.</p>`;
    }

    /* ---------- over time ---------- */

    function timeChart(d, width) {
        const height = 240, m = { l: 52, r: 8, t: 14, b: 24 };
        const pts = d.series;
        const value = x => (state.metric === 'cost' ? x.cost : x.tokens);
        const models = state.order.filter(mo => d.models.some(x => x.model === mo));
        const fmt = v => (state.metric === 'cost' ? money(v) : compact(v));
        const yt = ticks(Math.max(...pts.map(value), state.metric === 'cost' ? 0.01 : 1));
        const ymax = yt[yt.length - 1];
        const iw = width - m.l - m.r, ih = height - m.t - m.b;
        const band = iw / Math.max(1, pts.length);
        const bw = Math.min(28, Math.max(2, band - Math.min(6, band * 0.25)));
        const Y = v => m.t + ih - (v / ymax) * ih;
        const grid = yt.map(v => `<line x1="${m.l}" x2="${m.l + iw}" y1="${Y(v)}" y2="${Y(v)}" class="grid"/>
            <text x="${m.l - 6}" y="${Y(v) + 4}" text-anchor="end">${esc(state.metric === 'cost' ? money(v).replace(/\.00$/, '') : compact(v))}</text>`).join('');
        const every = Math.max(1, Math.ceil(pts.length / Math.max(2, Math.floor(iw / 64))));
        const bars = pts.map((p, i) => {
            const cx = m.l + band * (i + 0.5), x = cx - bw / 2;
            let base = 0;
            const segs = models.filter(mo => p.models[mo] && value(p.models[mo]) > 0);
            const shapes = segs.map((mo, k) => {
                const v = value(p.models[mo]);
                const y0 = Y(base), y1 = Y(base + v);
                base += v;
                const top = k === segs.length - 1;
                const h = Math.max(0, y0 - y1 - (k > 0 ? 2 : 0)); // a 2px gap of surface between segments
                if (h <= 0) return '';
                const yb = y1 + h;
                if (!top) return `<rect x="${x}" y="${y1}" width="${bw}" height="${h}" fill="${colorOf(mo)}"/>`;
                const r = Math.min(4, bw / 2, h);
                return `<path fill="${colorOf(mo)}" d="M${x},${yb} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + bw - r} Q${x + bw},${y1} ${x + bw},${y1 + r} V${yb} Z"/>`;
            }).join('');
            const xl = i % every === 0 ? `<text x="${cx}" y="${height - 6}" text-anchor="middle">${esc(slotLabel(p.at, d.period.unit))}</text>` : '';
            return `${shapes}${xl}<rect class="hit" data-i="${i}" x="${m.l + band * i}" y="${m.t}" width="${band}" height="${ih}"/>`;
        }).join('');
        const legend = models.length > 1 ? `<div class="legend">${models.map(mo => `<span>${swatch(mo)}${esc(mo)}</span>`).join('')}</div>` : '';
        const rows = pts.filter(p => p.calls).slice().reverse().map(p => `<tr><td>${esc(slotLabel(p.at, d.period.unit))}</td>
            ${models.map(mo => `<td class="n">${p.models[mo] ? fmt(value(p.models[mo])) : ''}</td>`).join('')}<td class="n"><b>${fmt(value(p))}</b></td></tr>`).join('');
        return {
            html: `${legend}<svg class="chart" id="usage-chart" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img"
                aria-label="${state.metric === 'cost' ? 'Estimated cost' : 'Tokens'} each ${d.period.unit}, by model">${grid}
                <line class="axis" x1="${m.l}" x2="${m.l + iw}" y1="${Y(0)}" y2="${Y(0)}"/>${bars}</svg>
                <details class="flow-table"><summary>Table</summary><div class="scroll"><table><thead><tr><th>${d.period.unit === 'hour' ? 'Hour' : 'Day'}</th>
                ${models.map(mo => `<th class="n">${esc(mo)}</th>`).join('')}<th class="n">Total</th></tr></thead><tbody>${rows}</tbody></table></div></details>`,
            wire(root) {
                root.querySelectorAll('#usage-chart .hit').forEach(h => {
                    const p = pts[Number(h.dataset.i)];
                    h.addEventListener('mousemove', ev => tip(`<strong>${esc(slotLabel(p.at, d.period.unit))}</strong>
                        ${models.filter(mo => p.models[mo]).reverse().map(mo => `<div class="row">${swatch(mo)}<span>${esc(mo)}</span><b>${fmt(value(p.models[mo]))}</b></div>`).join('')}
                        <div class="row total"><span>${num(p.calls)} calls</span><b>${fmt(value(p))}</b></div>`, ev));
                    h.addEventListener('mouseleave', () => tip(null));
                });
            },
        };
    }

    function tip(html, ev) {
        const el = $('#usage-tip');
        if (!html) { el.hidden = true; return; }
        el.innerHTML = html;
        el.hidden = false;
        const box = $('#usage').getBoundingClientRect();
        const w = el.offsetWidth, h = el.offsetHeight;
        let x = ev.clientX - box.left + 14, y = ev.clientY - box.top + $('#usage').scrollTop + 14;
        if (x + w > box.width - 8) x = ev.clientX - box.left - w - 14;
        if (ev.clientY - box.top + h + 14 > box.height - 8) y -= h + 28;
        el.style.left = `${Math.max(4, x)}px`;
        el.style.top = `${Math.max(4, y)}px`;
    }

    /* ---------- tables ---------- */

    // The token columns every table shares, and a bar of the row's share of the cost.
    const HEAD = '<th class="n">Calls</th><th class="n">Input</th><th class="n">Output</th><th class="n">Cache read</th><th class="n">Cache write</th><th class="n">Cost</th><th></th>';
    function cells(x, max) {
        const share = max > 0 ? Math.max(0.01, x.cost / max) : 0;
        return `<td class="n">${num(x.calls)}</td><td class="n" title="${num(x.input)}">${compact(x.input)}</td>
            <td class="n" title="${num(x.output)}">${compact(x.output)}</td><td class="n" title="${num(x.cache_read)}">${compact(x.cache_read)}</td>
            <td class="n" title="${num(x.cache_write)}">${compact(x.cache_write)}</td>
            <td class="n"><b>${money(x.cost)}</b>${x.unpriced ? ' <span class="flag-icon" title="Some tokens have no price">⚠</span>' : ''}</td>
            <td class="share"><i style="width:${(share * 100).toFixed(1)}%"></i></td>`;
    }

    function taskSection(d) {
        const max = Math.max(d.orchestrator.cost, ...d.tasks.map(t => t.cost));
        const orch = d.orchestrator.calls ? `<tr class="orch"><td><span class="badge">orchestrator</span></td><td class="n muted">${d.sessions.filter(s => s.role === 'orchestrator').length}</td>${cells(d.orchestrator, max)}</tr>` : '';
        const rows = d.tasks.map(t => `<tr${t.task_id ? ` data-task="${t.task_id}" class="link"` : ''}>
            <td>${t.task_id ? `<span class="tid">#${t.task_id}</span> ${esc(t.title || '(task gone)')}` : '<span class="muted">No task</span>'}</td>
            <td class="n muted">${t.sessions.length}</td>${cells(t, max)}</tr>`).join('');
        return `<section class="flow-card"><h2>By task <span class="sub">every session on a task, the orchestrator on its own</span></h2>
            <div class="scroll"><table class="usage-table"><thead><tr><th>Task</th><th class="n">Sessions</th>${HEAD}</tr></thead>
            <tbody>${orch}${rows}</tbody></table></div></section>`;
    }

    function modelSection(d) {
        const max = Math.max(...d.models.map(x => x.cost));
        const rows = d.models.map(x => `<tr><td>${swatch(x.model)}${esc(x.model)}</td>
            <td class="muted">${x.price ? (x.price === x.model ? 'its own' : `as ${esc(x.price)}`) : '<span class="flag-icon">⚠</span> no price'}</td>${cells(x, max)}</tr>`).join('');
        return `<section class="flow-card"><h2>By model</h2>
            <div class="scroll"><table class="usage-table"><thead><tr><th>Model</th><th>Price</th>${HEAD}</tr></thead><tbody>${rows}</tbody></table></div></section>`;
    }

    function sessionRows(list, max) {
        return list.map(s => `<tr${s.task_id ? ` data-task="${s.task_id}" class="link"` : ''}>
            <td>${esc(s.name)}${s.gone ? ` <span class="muted" title="${s.gone} of its ${s.files} transcript files have gone: these are the totals last read">◌</span>` : ''}</td>
            <td>${s.role === 'orchestrator' ? '<span class="badge">orchestrator</span>' : s.task_id ? `<span class="tid">#${s.task_id}</span>` : ''}</td>
            <td class="muted models">${s.models.map(mo => `${swatch(mo)}${esc(mo)}`).join(' ')}</td>
            <td class="muted nowrap" title="Started ${esc(when(s.created_at))}">${esc(when(s.last_at))}</td>
            ${cells(s, max)}</tr>`).join('');
    }

    function sessionSection(d) {
        const max = Math.max(...d.sessions.map(s => s.cost));
        return `<section class="flow-card"><h2>By session <span class="sub">the costliest first</span></h2>
            <div class="scroll"><table class="usage-table"><thead><tr><th>Session</th><th>Task</th><th>Models</th><th>Last used</th>${HEAD}</tr></thead>
            <tbody>${sessionRows(d.sessions, max)}</tbody></table></div></section>`;
    }

    /* ---------- a task's usage, in the drawer ---------- */

    async function task(id, { force = false } = {}) {
        if (id !== state.taskId) { force = true; $('#d-usage-sum').textContent = ''; $('#d-usage').innerHTML = ''; }
        state.taskId = id;
        if (!force && Date.now() - state.taskAt < 5000) return;
        state.taskAt = Date.now();
        const seq = ++state.taskSeq;
        let d;
        try {
            d = await get(`/api/tasks/${id}/usage?${new URLSearchParams({ since: 'all', tz: tz() })}`);
        } catch (e) {
            if (seq === state.taskSeq) $('#d-usage').innerHTML = `<p class="flow-empty">${esc(e.message)}</p>`;
            return;
        }
        if (seq !== state.taskSeq) return;
        learnOrder(d);
        const t = d.totals;
        $('#d-usage-sum').textContent = t.calls ? `${money(t.cost, d.currency)} · ${compact(t.tokens)} tokens` : '';
        if (!t.calls) {
            $('#d-usage').innerHTML = '<p class="flow-empty">No agent session on this task has used any tokens yet.</p>';
            return;
        }
        const models = d.models.map(x => `<span>${swatch(x.model)}${esc(x.model)} <b>${money(x.cost, d.currency)}</b>
            <span class="muted">${compact(x.tokens)}</span></span>`).join('');
        $('#d-usage').innerHTML = `<div class="usage-line">
                <span><b>${money(t.cost, d.currency)}</b> <span class="muted">estimated</span></span>
                <span><b>${num(t.calls)}</b> <span class="muted">calls</span></span>
                <span><b>${compact(t.input + t.cache_read + t.cache_write)}</b> <span class="muted">prompt, ${t.input + t.cache_read + t.cache_write ? Math.round((t.cache_read / (t.input + t.cache_read + t.cache_write)) * 100) : 0}% cached</span></span>
                <span><b>${compact(t.output)}</b> <span class="muted">output</span></span>
            </div>
            <div class="legend small">${models}</div>
            <div class="scroll"><table class="usage-table small"><thead><tr><th>Session</th><th>Last used</th><th class="n">Calls</th>
                <th class="n">Tokens</th><th class="n">Output</th><th class="n">Cost</th></tr></thead>
            <tbody>${d.sessions.map(s => `<tr><td>${esc(s.name)}${s.gone ? ' <span class="muted" title="Its transcript has gone: these are the totals last read">◌</span>' : ''}</td>
                <td class="muted nowrap">${esc(when(s.last_at))}</td><td class="n">${num(s.calls)}</td>
                <td class="n" title="${num(s.input)} input, ${num(s.cache_read)} cache read, ${num(s.cache_write)} cache write, ${num(s.output)} output">${compact(s.tokens)}</td>
                <td class="n">${compact(s.output)}</td><td class="n"><b>${money(s.cost, d.currency)}</b></td></tr>`).join('')}</tbody></table></div>
            <p class="flow-note">An estimate from the price table in kanban.config.json${d.unpriced.length ? `; no price for ${d.unpriced.map(esc).join(', ')}` : ''}. <a href="#usage" data-usage-view>All usage</a></p>`;
    }

    /* ---------- wiring ---------- */

    // Showing the Flow view hides this one (this runs before the Flow button's own handler).
    document.addEventListener('click', e => {
        if (state.on && e.target.closest && e.target.closest('#flow-btn')) show(false);
    }, true);
    $('#usage-btn').addEventListener('click', () => show(!state.on));
    $('#usage-since').addEventListener('change', e => { state.since = e.target.value; load(); });
    $('#usage-body').addEventListener('click', e => {
        const b = e.target.closest('[data-metric]');
        if (b) { state.metric = b.dataset.metric; render(); return; }
        const row = e.target.closest('[data-task]');
        if (row && window.kanbanApp) window.kanbanApp.openTask(Number(row.dataset.task));
    });
    $('#d-usage').addEventListener('click', e => {
        if (!e.target.closest('[data-usage-view]')) return;
        e.preventDefault();
        show(true);
    });
    // Open unless closed once: the section stays as it was left, from one task to the next and across visits.
    try { $('#d-usage-box').open = localStorage.getItem('kanban.usage-box') !== 'closed'; } catch { /* private mode */ }
    $('#d-usage-box').addEventListener('toggle', () => {
        try { localStorage.setItem('kanban.usage-box', $('#d-usage-box').open ? 'open' : 'closed'); } catch { /* private mode */ }
        if ($('#d-usage-box').open && state.taskId) task(state.taskId, { force: true });
    });

    let pending = null;
    document.addEventListener('kanban:change', () => {
        if (!state.on) return;
        clearTimeout(pending);
        pending = setTimeout(load, 1000);
    });
    // Live sessions keep using tokens without any change on the board.
    setInterval(() => {
        if (document.hidden) return;
        if (state.on) load();
        if (state.taskId && !$('#drawer').hidden) task(state.taskId);
    }, 30e3);
    let resizeTimer = null, lastWidth = 0;
    new ResizeObserver(() => {
        const w = $('#usage-body').clientWidth;
        if (!state.on || !w || Math.abs(w - lastWidth) < 8) return;
        lastWidth = w;
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(render, 120);
    }).observe($('#usage'));

    let saved = null;
    try { saved = localStorage.getItem(VIEW_KEY); } catch { /* private mode */ }
    if (location.hash === '#usage' || (saved === 'usage' && !/^#(\d|flow)/.test(location.hash))) show(true);

    window.usageView = { show, task, refresh: load };
})();
