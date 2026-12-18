// The Flow view: how work moves across the board. Cumulative flow, cycle and lead times, throughput, WIP against
// the limits, and the tasks that have sat in a column longer than usual, all from GET /api/flow. Also the timeline
// on a task's drawer, from GET /api/tasks/:id/timeline.
//
// It needs three things from app.js: window.kanbanApp.openTask, a 'kanban:change' event on the document when the
// board changes, and a call to flowView.timeline(id) when the drawer renders a task.
(function () {
    'use strict';

    const $ = sel => document.querySelector(sel);
    const esc = markdown.esc;
    const DAY = 864e5;
    const VIEW_KEY = 'kanban.view';

    const state = {
        on: false,
        data: null,
        filters: { days: '30', tag: '', type: '' },
        metric: 'cycle',     // the scatter shows cycle or lead times
        seq: 0,              // the latest request, so a slow answer cannot replace a newer one
        timelineSeq: 0,
        taskId: null,        // the task the drawer shows
    };

    async function get(url) {
        const res = await fetch(url);
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error((data && data.error) || res.statusText);
        return data;
    }

    /* ---------- formatting ---------- */

    // 45m, 5.2h, 3.4d: one decimal where it matters, none once it does not.
    function dur(ms) {
        if (ms == null) return '—';
        const m = ms / 6e4;
        if (m < 60) return `${Math.max(0, Math.round(m))}m`;
        const h = m / 60;
        if (h < 48) return `${h < 10 ? h.toFixed(1) : Math.round(h)}h`;
        const d = h / 24;
        return `${d < 10 ? d.toFixed(1) : Math.round(d)}d`;
    }
    const day = iso => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    const when = iso => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    const num = n => Number(n).toLocaleString();

    // A column keeps its color whatever the filters: the slot is its place on the board. Columns past the
    // eighth, and columns since removed, are gray.
    function colorOf(key) {
        const cols = state.data ? state.data.columns : [];
        const i = cols.findIndex(c => c.key === key);
        const c = cols[i];
        return i < 0 || i >= 8 || (c && c.removed) ? 'var(--series-other)' : `var(--series-${i + 1})`;
    }
    const labelOf = key => ((state.data && state.data.columns.find(c => c.key === key)) || {}).label || key;

    // Round tick values for an axis from 0 to max.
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
        state.on = on;
        $('#flow').hidden = !on;
        $('#board').hidden = on;
        document.body.classList.toggle('flow-on', on);
        $('#flow-btn').setAttribute('aria-pressed', String(on));
        try { localStorage.setItem(VIEW_KEY, on ? 'flow' : 'board'); } catch { /* private mode */ }
        if (on) {
            if (!location.hash) history.replaceState(null, '', '#flow');
            load();
        } else if (location.hash === '#flow') {
            history.replaceState(null, '', location.pathname);
        }
    }

    async function load() {
        const f = state.filters;
        const q = new URLSearchParams({ days: f.days, tz: String(new Date().getTimezoneOffset()) });
        if (f.tag) q.set('tag', f.tag);
        if (f.type) q.set('type', f.type);
        const seq = ++state.seq;
        try {
            const data = await get(`/api/flow?${q}`);
            if (seq !== state.seq) return;
            state.data = data;
            render();
        } catch (e) {
            if (seq === state.seq) $('#flow-body').innerHTML = `<p class="flow-empty">Could not load the flow: ${esc(e.message)}</p>`;
        }
    }

    /* ---------- the view ---------- */

    function render() {
        const d = state.data;
        if (!d || d.partial || !state.on) return;
        fillFilters(d);
        const body = $('#flow-body');
        const width = Math.max(320, body.clientWidth);
        const half = width >= 900 ? Math.floor((width - 16) / 2) : width;
        const charts = [cfdChart(d, width), scatterChart(d, half), throughputChart(d, half)];
        body.innerHTML = `
            ${tiles(d)}
            <section class="flow-card"><h2>Cumulative flow <span class="sub">tasks in each column at the end of each day</span></h2>${charts[0].html}</section>
            <div class="flow-pair">
                <section class="flow-card"><h2>${state.metric === 'cycle' ? 'Cycle time' : 'Lead time'}
                    <span class="sub">${state.metric === 'cycle' ? 'first active column to done' : 'created to done'}, by the day it was done</span>
                    <span class="seg" role="group" aria-label="Measure">
                        <button type="button" data-metric="cycle" aria-pressed="${state.metric === 'cycle'}">Cycle</button>
                        <button type="button" data-metric="lead" aria-pressed="${state.metric === 'lead'}">Lead</button>
                    </span></h2>${charts[1].html}</section>
                <section class="flow-card"><h2>Throughput <span class="sub">tasks done each week</span></h2>${charts[2].html}</section>
            </div>
            ${stuckSection(d)}
            ${currentSection(d)}
            ${wipSection(d)}
            <p class="flow-note">Computed from each task's history (<code>kanban history</code>), which kanban.jsonl keeps,
            so it covers every task since it was created. Tasks whose files have gone are left out. Times are as of ${esc(when(d.now))}.</p>`;
        charts.forEach(c => c.wire && c.wire(body));
    }

    function fillFilters(d) {
        const opts = (values, current, all) => `<option value="">${all}</option>` + values
            .map(v => `<option value="${esc(v)}"${v === current ? ' selected' : ''}>${esc(v)}</option>`).join('');
        const tags = d.facets.tags.includes(state.filters.tag) || !state.filters.tag ? d.facets.tags : [...d.facets.tags, state.filters.tag];
        $('#flow-tag').innerHTML = opts(tags, state.filters.tag, 'All tags');
        $('#flow-type').innerHTML = opts(d.facets.types, state.filters.type, 'All types');
        $('#flow-days').value = state.filters.days;
    }

    function tiles(d) {
        const weeks = Math.max(1, d.throughput.weeks.length);
        const active = d.columns.filter(c => c.kind === 'active' && !c.removed);
        const tile = (label, value, sub, flag) => `<div class="tile${flag ? ' flag' : ''}"><span class="label">${label}</span>
            <span class="value">${value}</span><span class="sub">${sub}</span></div>`;
        return `<div class="tiles">
            ${tile('Done', num(d.throughput.total), `${(d.throughput.total / weeks).toFixed(1)} a week`)}
            ${tile('Cycle time', dur(d.cycle.median), d.cycle.count ? `median · 85% within ${dur(d.cycle.p85)}` : 'nothing done in the period')}
            ${tile('Lead time', dur(d.lead.median), d.lead.count ? `median · 85% within ${dur(d.lead.p85)}` : 'nothing done in the period')}
            ${active.map(c => tile(`${esc(c.label)} now`, c.wip_limit ? `${c.count} <small>/ ${c.wip_limit}</small>` : num(c.count),
                c.wip_limit ? (c.count > c.wip_limit ? '⚠ over its limit' : 'against its limit') : 'no limit', c.wip_limit && c.count > c.wip_limit)).join('')}
            ${tile('Stuck', num(d.stuck.length), `${d.stuck.length ? '⚠ ' : ''}longer than usual in an active column`, d.stuck.length > 0)}
        </div>`;
    }

    /* ---------- tooltip ---------- */

    function tip(html, ev) {
        const el = $('#flow-tip');
        if (!html) { el.hidden = true; return; }
        el.innerHTML = html;
        el.hidden = false;
        const box = $('#flow').getBoundingClientRect();
        const w = el.offsetWidth, h = el.offsetHeight;
        let x = ev.clientX - box.left + 14, y = ev.clientY - box.top + 14;
        if (x + w > box.width - 8) x = ev.clientX - box.left - w - 14;
        if (y + h > box.height - 8) y = ev.clientY - box.top - h - 14;
        el.style.left = `${Math.max(4, x)}px`;
        el.style.top = `${Math.max(4, y)}px`;
    }
    const swatch = key => `<i class="sw" style="background:${colorOf(key)}"></i>`;

    /* ---------- cumulative flow ---------- */

    function cfdChart(d, width) {
        const height = 260, m = { l: 36, r: 12, t: 8, b: 24 };
        const pts = d.cfd;
        // Done at the bottom, the first column on top. A column with nothing in it all period is left out.
        const keys = d.columns.filter(c => pts.some(p => p.counts[c.key])).map(c => c.key);
        const stack = [...keys].reverse();
        if (!pts.length || !keys.length) return { html: '<p class="flow-empty">No tasks in this period.</p>' };
        const totals = pts.map(p => keys.reduce((s, k) => s + p.counts[k], 0));
        const yt = ticks(Math.max(...totals));
        const ymax = yt[yt.length - 1];
        const iw = width - m.l - m.r, ih = height - m.t - m.b;
        const step = pts.length > 1 ? iw / (pts.length - 1) : 0;
        const X = i => m.l + (pts.length > 1 ? i * step : iw / 2);
        const Y = v => m.t + ih - (v / ymax) * ih;
        const lower = pts.map(() => 0);
        const bands = stack.map(k => {
            const lo = [...lower];
            pts.forEach((p, i) => { lower[i] += p.counts[k]; });
            const top = pts.map((_, i) => `${X(i).toFixed(1)},${Y(lower[i]).toFixed(1)}`);
            const bottom = pts.map((_, i) => `${X(i).toFixed(1)},${Y(lo[i]).toFixed(1)}`).reverse();
            if (pts.length === 1) { top.push(`${X(0) + 1},${Y(lower[0])}`); bottom.unshift(`${X(0) + 1},${Y(lo[0])}`); }
            return `<polygon points="${[...top, ...bottom].join(' ')}" fill="${colorOf(k)}"/>
                <polyline points="${top.join(' ')}" class="gap"/>`;
        }).join('');
        const every = Math.max(1, Math.ceil(pts.length / Math.max(2, Math.floor(iw / 70))));
        const xl = pts.map((p, i) => (i % every === 0 || i === pts.length - 1) && (i === pts.length - 1 || pts.length - 1 - i >= Math.max(1, every * 0.75))
            ? `<text x="${X(i)}" y="${height - 6}" text-anchor="${i === 0 ? 'start' : i === pts.length - 1 ? 'end' : 'middle'}">${esc(day(p.day))}</text>` : '').join('');
        const grid = yt.map(v => `<line x1="${m.l}" x2="${width - m.r}" y1="${Y(v)}" y2="${Y(v)}" class="grid"/><text x="${m.l - 6}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`).join('');
        const legend = `<div class="legend">${keys.map(k => `<span>${swatch(k)}${esc(labelOf(k))}</span>`).join('')}</div>`;
        const table = `<details class="flow-table"><summary>Table</summary><div class="scroll"><table>
            <thead><tr><th>Day</th>${keys.map(k => `<th class="n">${esc(labelOf(k))}</th>`).join('')}</tr></thead>
            <tbody>${pts.slice().reverse().map(p => `<tr><td>${esc(day(p.day))}</td>${keys.map(k => `<td class="n">${p.counts[k]}</td>`).join('')}</tr>`).join('')}</tbody>
            </table></div></details>`;
        return {
            html: `${legend}<svg class="chart" id="cfd" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img"
                aria-label="Cumulative flow: tasks in each column per day">${grid}${bands}
                <line class="axis" x1="${m.l}" x2="${width - m.r}" y1="${Y(0)}" y2="${Y(0)}"/>${xl}
                <line class="cross" x1="0" x2="0" y1="${m.t}" y2="${m.t + ih}" visibility="hidden"/>
                <rect class="hit" x="${m.l}" y="${m.t}" width="${iw}" height="${ih}"/></svg>${table}`,
            wire(root) {
                const svg = root.querySelector('#cfd'), cross = svg.querySelector('.cross');
                svg.querySelector('.hit').addEventListener('mousemove', ev => {
                    const r = svg.getBoundingClientRect();
                    const x = (ev.clientX - r.left) * (width / r.width);
                    const i = pts.length > 1 ? Math.max(0, Math.min(pts.length - 1, Math.round((x - m.l) / step))) : 0;
                    cross.setAttribute('x1', X(i)); cross.setAttribute('x2', X(i)); cross.setAttribute('visibility', 'visible');
                    const p = pts[i];
                    tip(`<strong>${esc(day(p.day))}</strong>${keys.map(k => `<div class="row">${swatch(k)}<span>${esc(labelOf(k))}</span><b>${p.counts[k]}</b></div>`).join('')}
                        <div class="row total"><span>On the board</span><b>${totals[i]}</b></div>`, ev);
                });
                svg.querySelector('.hit').addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); tip(null); });
            },
        };
    }

    /* ---------- cycle and lead times ---------- */

    function scatterChart(d, width) {
        const height = 240, m = { l: 40, r: 92, t: 10, b: 24 };
        const metric = state.metric;
        const rows = d.finished.filter(x => x[metric] != null);
        const st = d[metric];
        const table = `<details class="flow-table"><summary>Table</summary><div class="scroll"><table>
            <thead><tr><th>Task</th><th>Done</th><th class="n">Cycle</th><th class="n">Lead</th><th class="n">Sent back</th></tr></thead>
            <tbody>${d.finished.slice().reverse().map(x => `<tr data-task="${x.id}" class="link"><td><span class="tid">#${x.id}</span> ${esc(x.title)}</td>
                <td>${esc(day(x.completed))}</td><td class="n">${dur(x.cycle)}</td><td class="n">${dur(x.lead)}</td>
                <td class="n">${x.backward ? x.backward : ''}${x.reopened ? ` <span class="badge">reopened${x.reopened > 1 ? ` ×${x.reopened}` : ''}</span>` : ''}</td></tr>`).join('')}</tbody>
            </table></div></details>`;
        if (!rows.length) return { html: `<p class="flow-empty">No task was done in this period${metric === 'cycle' && d.finished.length ? ' after going through an active column' : ''}.</p>${d.finished.length ? table : ''}`, wire: wireRows };
        const start = Date.parse(d.period.start), end = Date.parse(d.period.end);
        const vals = rows.map(x => x[metric] / DAY);
        const yt = ticks(Math.max(...vals, st.p85 / DAY));
        const ymax = yt[yt.length - 1];
        const iw = width - m.l - m.r, ih = height - m.t - m.b;
        const X = t => m.l + ((t - start) / Math.max(1, end - start)) * iw;
        const Y = v => m.t + ih - (v / ymax) * ih;
        const grid = yt.map(v => `<line x1="${m.l}" x2="${m.l + iw}" y1="${Y(v)}" y2="${Y(v)}" class="grid"/><text x="${m.l - 6}" y="${Y(v) + 4}" text-anchor="end">${+v.toFixed(2)}d</text>`).join('');
        const ref = (v, name, dy = 0) => `<line class="ref" x1="${m.l}" x2="${m.l + iw}" y1="${Y(v / DAY)}" y2="${Y(v / DAY)}"/>
            <text class="ref-label" x="${m.l + iw + 6}" y="${Y(v / DAY) + 4 + dy}">${name} ${dur(v)}</text>`;
        // When the two lines nearly meet, the 85th percentile's label (the higher line) moves up out of the median's way.
        const gap = Y(st.median / DAY) - Y(st.p85 / DAY);
        const refs = ref(st.median, 'median') + ref(st.p85, '85%', gap < 14 ? gap - 14 : 0);
        const dots = rows.map((x, i) => `<circle class="dot" data-i="${i}" cx="${X(Date.parse(x.completed)).toFixed(1)}" cy="${Y(x[metric] / DAY).toFixed(1)}" r="4.5"/>`).join('');
        const xt = [start, (start + end) / 2, end].map((t, i) => `<text x="${X(t)}" y="${height - 6}" text-anchor="${['start', 'middle', 'end'][i]}">${esc(day(new Date(t).toISOString()))}</text>`).join('');
        return {
            html: `<svg class="chart" id="scatter" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img"
                aria-label="${metric === 'cycle' ? 'Cycle' : 'Lead'} time of each task done in the period">${grid}
                <line class="axis" x1="${m.l}" x2="${m.l + iw}" y1="${Y(0)}" y2="${Y(0)}"/>${refs}${dots}${xt}</svg>${table}`,
            wire(root) {
                const svg = root.querySelector('#scatter');
                svg.querySelectorAll('.dot').forEach(c => {
                    const x = rows[Number(c.dataset.i)];
                    c.addEventListener('mousemove', ev => tip(`<strong>#${x.id} ${esc(x.title)}</strong>
                        <div class="row"><span>Cycle time</span><b>${dur(x.cycle)}</b></div><div class="row"><span>Lead time</span><b>${dur(x.lead)}</b></div>
                        <div class="row"><span>Done</span><b>${esc(when(x.completed))}</b></div>
                        ${x.backward ? `<div class="row"><span>Sent back</span><b>${x.backward}×</b></div>` : ''}
                        ${x.reopened ? `<div class="row"><span>Reopened</span><b>${x.reopened}×</b></div>` : ''}`, ev));
                    c.addEventListener('mouseleave', () => tip(null));
                    c.addEventListener('click', () => openTask(x.id));
                });
                wireRows(root);
            },
        };
    }

    /* ---------- throughput ---------- */

    function throughputChart(d, width) {
        const height = 240, m = { l: 32, r: 8, t: 18, b: 24 };
        const weeks = d.throughput.weeks;
        if (!weeks.length) return { html: '<p class="flow-empty">No weeks in this period.</p>' };
        const yt = ticks(Math.max(1, ...weeks.map(w => w.done)));
        const ymax = yt[yt.length - 1];
        const iw = width - m.l - m.r, ih = height - m.t - m.b;
        const band = iw / weeks.length;
        const bw = Math.min(24, Math.max(3, band - 4));
        const Y = v => m.t + ih - (v / ymax) * ih;
        const grid = yt.map(v => `<line x1="${m.l}" x2="${m.l + iw}" y1="${Y(v)}" y2="${Y(v)}" class="grid"/><text x="${m.l - 6}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`).join('');
        const every = Math.max(1, Math.ceil(weeks.length / Math.max(2, Math.floor(iw / 60))));
        const bars = weeks.map((w, i) => {
            const cx = m.l + band * (i + 0.5), x = cx - bw / 2, h = Y(0) - Y(w.done), r = Math.min(4, bw / 2, h);
            const shape = w.done ? `<path class="bar" d="M${x},${Y(0)} V${Y(w.done) + r} Q${x},${Y(w.done)} ${x + r},${Y(w.done)} H${x + bw - r} Q${x + bw},${Y(w.done)} ${x + bw},${Y(w.done) + r} V${Y(0)} Z"/>` : '';
            const label = w.done && bw >= 10 ? `<text class="cap" x="${cx}" y="${Y(w.done) - 4}" text-anchor="middle">${w.done}</text>` : '';
            const xl = i % every === 0 ? `<text x="${cx}" y="${height - 6}" text-anchor="middle">${esc(day(w.week))}</text>` : '';
            return `${shape}${label}${xl}<rect class="hit" data-i="${i}" x="${m.l + band * i}" y="${m.t}" width="${band}" height="${ih}"/>`;
        }).join('');
        return {
            html: `<svg class="chart" id="throughput" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img"
                aria-label="Tasks done each week">${grid}<line class="axis" x1="${m.l}" x2="${m.l + iw}" y1="${Y(0)}" y2="${Y(0)}"/>${bars}</svg>
                <details class="flow-table"><summary>Table</summary><table><thead><tr><th>Week of</th><th class="n">Done</th></tr></thead>
                <tbody>${weeks.slice().reverse().map(w => `<tr><td>${esc(day(w.week))}</td><td class="n">${w.done}</td></tr>`).join('')}</tbody></table></details>`,
            wire(root) {
                root.querySelectorAll('#throughput .hit').forEach(h => {
                    const w = weeks[Number(h.dataset.i)];
                    h.addEventListener('mousemove', ev => tip(`<strong>Week of ${esc(day(w.week))}</strong><div class="row"><span>Done</span><b>${w.done}</b></div>`, ev));
                    h.addEventListener('mouseleave', () => tip(null));
                });
            },
        };
    }

    /* ---------- stuck, time in column, WIP ---------- */

    function stuckSection(d) {
        if (!d.stuck.length) {
            return `<section class="flow-card"><h2>Stuck</h2><p class="flow-empty">Nothing has sat in an active column longer than usual.</p></section>`;
        }
        return `<section class="flow-card"><h2>Stuck <span class="sub">longer than usual in an active column, the worst first</span></h2>
            <ul class="stuck">${d.stuck.map(x => `<li data-task="${x.id}" class="link">
                <span class="flag-icon" aria-hidden="true">⚠</span>
                <span class="tid">#${x.id}</span><span class="title">${esc(x.title)}</span>
                <span class="where">${swatch(x.column)}${esc(labelOf(x.column))}</span>
                <span class="age"><b>${dur(x.age)}</b> · usually ${dur(x.usual)} · ${(x.age / x.usual).toFixed(1)}×</span></li>`).join('')}</ul></section>`;
    }

    function currentSection(d) {
        if (!d.current.length) return '';
        const keys = d.columns.map(c => c.key);
        const rows = d.current.map(x => {
            const total = Object.values(x.time_in).reduce((a, b) => a + b, 0) || 1;
            const strip = keys.filter(k => x.time_in[k]).map(k => `<i style="flex-grow:${x.time_in[k] / total};background:${colorOf(k)}"
                title="${esc(labelOf(k))}: ${dur(x.time_in[k])}"></i>`).join('');
            return `<tr data-task="${x.id}" class="link${x.over ? ' over' : ''}">
                <td><span class="tid">#${x.id}</span> ${esc(x.title)}</td>
                <td>${swatch(x.column)}${esc(labelOf(x.column))}</td>
                <td class="n">${x.over ? '<span class="flag-icon" title="Longer than usual">⚠</span> ' : ''}${dur(x.age)}</td>
                <td class="n muted">${x.usual != null ? dur(x.usual) : ''}</td>
                <td><span class="strip">${strip}</span></td>
                <td class="n muted">${keys.filter(k => x.time_in[k]).map(k => `${esc(labelOf(k))} ${dur(x.time_in[k])}`).join(' · ')}</td></tr>`;
        }).join('');
        return `<section class="flow-card"><h2>Time in each column <span class="sub">tasks on the board not yet done; ⚠ marks a stay longer than usual for its column</span></h2>
            <div class="scroll"><table class="current"><thead><tr><th>Task</th><th>Column</th><th class="n">There for</th><th class="n">Usual</th>
            <th>Split</th><th class="n">Time in each</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
    }

    function wipSection(d) {
        const rows = d.columns.filter(c => !c.removed).map(c => {
            const over = c.wip_limit && c.count > c.wip_limit;
            return `<tr${over ? ' class="over"' : ''}><td>${swatch(c.key)}${esc(c.label)}</td>
                <td class="n">${over ? '<span class="flag-icon" title="Over its limit">⚠</span> ' : ''}${c.count}</td>
                <td class="n">${c.wip_limit || '—'}</td><td class="n">${c.peak}</td>
                <td class="n">${c.wip_limit ? c.days_over : '—'}</td>
                <td class="n">${c.usual.p85 != null ? dur(c.usual.p85) : `<span class="muted" title="${c.usual.samples} finished stays here; it takes 5">—</span>`}</td></tr>`;
        }).join('');
        return `<section class="flow-card"><h2>Work in progress <span class="sub">every task on the board, whatever the filters</span></h2>
            <table class="wip"><thead><tr><th>Column</th><th class="n">Now</th><th class="n">Limit</th><th class="n">Peak in period</th>
            <th class="n">Days over limit</th><th class="n">Usual stay (85%)</th></tr></thead><tbody>${rows}</tbody></table>
            <p class="flow-note">A task is stuck when it has been in an active column longer than 85% of the finished stays there, or
            3 days while a column has fewer than 5 finished stays to go on.</p></section>`;
    }

    function wireRows(root) {
        root.querySelectorAll('[data-task]').forEach(el => {
            if (el.dataset.wired) return;
            el.dataset.wired = '1';
            el.addEventListener('click', () => openTask(Number(el.dataset.task)));
        });
    }

    function openTask(id) {
        if (window.kanbanApp) window.kanbanApp.openTask(id);
    }

    /* ---------- a task's timeline, in the drawer ---------- */

    const SESSION_TEXT = {
        'session.started': e => `Session ${e.session} ${e.resumed ? 'resumed' : 'started'}`,
        'session.idle': e => `Session ${e.session} finished its turn`,
        'session.waiting': e => `Session ${e.session} needs input${e.reason ? `: ${e.reason}` : ''}`,
        'session.exited': e => `Session ${e.session} exited${e.exit_code ? ` with code ${e.exit_code}` : ''}`,
        'session.lost': e => `Session ${e.session} was lost${e.reason ? `: ${e.reason}` : ''}`,
    };

    function entryText(e) {
        switch (e.kind) {
            case 'created': return { icon: '＋', text: `Created in ${e.label}` };
            case 'moved': return { icon: '→', text: `Moved to ${e.to_label}`, sub: `after ${dur(e.after)} in ${e.from_label}`, col: e.to };
            case 'archived': return { icon: '▣', text: 'Archived' };
            case 'unarchived': return { icon: '▢', text: 'Unarchived' };
            case 'changed': return { icon: '·', text: e.field === 'file' ? `File renamed to ${e.new}` : `${e.field}: ${e.old || '—'} → ${e.new || '—'}`, quiet: true };
            case 'task.claimed': return { icon: '⚑', text: `Claimed by ${e.by || e.actor}`, quiet: true };
            case 'task.released': return { icon: '⚐', text: `Released by ${e.by || e.actor}`, quiet: true };
            case 'task.missing': return { icon: '!', text: 'Its file went missing' };
            case 'task.restored': return { icon: '↺', text: 'Its file came back' };
            case 'message.posted': return { icon: '✎', text: e.review ? 'Review kept on the task' : 'Note', body: e.text };
            case 'message.sent': return { icon: '✉', text: e.review ? `Review sent to ${e.to}` : `Message to ${e.to}`, body: e.text };
            default: return SESSION_TEXT[e.kind] ? { icon: '▸', text: SESSION_TEXT[e.kind](e), session: e.kind.slice(8) } : { icon: '·', text: e.kind };
        }
    }

    async function timeline(id) {
        state.taskId = id;
        const box = $('#d-timeline-box');
        if (!box || !box.open) return;
        const seq = ++state.timelineSeq;
        let tl, cols;
        try {
            [tl, cols] = await Promise.all([get(`/api/tasks/${id}/timeline`), state.data ? null : get('/api/board').then(b => b.columns)]);
        } catch (e) {
            if (seq === state.timelineSeq) $('#d-timeline').innerHTML = `<p class="flow-empty">${esc(e.message)}</p>`;
            return;
        }
        if (seq !== state.timelineSeq) return;
        if (cols && !state.data) state.data = { columns: cols, partial: true };
        const total = tl.stays.reduce((s, x) => s + x.duration, 0) || 1;
        const strip = `<div class="tl-strip" role="img" aria-label="Time in each column">${tl.stays.map(s =>
            `<i style="flex-grow:${Math.max(s.duration / total, 0.004)};background:${colorOf(s.column)}" title="${esc(s.label)}: ${dur(s.duration)} from ${esc(when(s.from))}"></i>`).join('')}</div>`;
        const sums = {};
        tl.stays.forEach(s => { sums[s.column] = (sums[s.column] || 0) + s.duration; });
        const legend = `<div class="legend small">${Object.entries(sums).map(([k, v]) => `<span>${swatch(k)}${esc(labelOf(k))} ${dur(v)}</span>`).join('')}</div>`;
        const items = tl.entries.map(e => {
            const t = entryText(e);
            return `<li class="${t.quiet ? 'quiet' : ''}${t.session ? ' session' : ''}"${t.session ? ` data-status="${esc(t.session)}"` : ''}>
                <span class="ic" aria-hidden="true">${t.col ? swatch(t.col) : esc(t.icon)}</span>
                <time datetime="${esc(e.at)}">${esc(when(e.at))}</time>
                <span class="what">${esc(t.text)}${t.sub ? ` <span class="muted">${esc(t.sub)}</span>` : ''}${e.actor ? ` <span class="actor">${esc(e.actor)}</span>` : ''}
                ${t.body ? `<span class="body">${esc(t.body.length > 240 ? t.body.slice(0, 239) + '…' : t.body)}</span>` : ''}</span></li>`;
        }).join('');
        const note = tl.events_since ? `<p class="flow-note">Sessions and messages are kept for two weeks once read; the oldest here is from ${esc(when(tl.events_since))}.</p>` : '';
        $('#d-timeline').innerHTML = `${strip}${legend}<ol class="timeline">${items}</ol>${note}`;
    }

    /* ---------- wiring ---------- */

    $('#flow-btn').addEventListener('click', () => show(!state.on));
    $('#flow-days').addEventListener('change', e => { state.filters.days = e.target.value; load(); });
    $('#flow-tag').addEventListener('change', e => { state.filters.tag = e.target.value; load(); });
    $('#flow-type').addEventListener('change', e => { state.filters.type = e.target.value; load(); });
    $('#flow-body').addEventListener('click', e => {
        const b = e.target.closest('[data-metric]');
        if (b) { state.metric = b.dataset.metric; render(); return; }
        const row = e.target.closest('[data-task]');
        if (row) openTask(Number(row.dataset.task));
    });
    // The timeline stays open, or closed, from one task to the next and across visits.
    try { $('#d-timeline-box').open = localStorage.getItem('kanban.timeline') === 'open'; } catch { /* private mode */ }
    $('#d-timeline-box').addEventListener('toggle', () => {
        try { localStorage.setItem('kanban.timeline', $('#d-timeline-box').open ? 'open' : 'closed'); } catch { /* private mode */ }
        if ($('#d-timeline-box').open && state.taskId) timeline(state.taskId);
    });

    let pending = null;
    document.addEventListener('kanban:change', () => {
        if (state.data && state.data.partial) state.data = null; // a column may have changed
        if (!state.on) return;
        clearTimeout(pending);
        pending = setTimeout(load, 400);
    });
    // Ages and the CFD's last point move with the clock.
    setInterval(() => { if (state.on && !document.hidden) load(); }, 5 * 60e3);
    let resizeTimer = null, lastWidth = 0;
    new ResizeObserver(() => {
        const w = $('#flow-body').clientWidth;
        if (!state.on || !w || Math.abs(w - lastWidth) < 8) return;
        lastWidth = w;
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(render, 120);
    }).observe($('#flow'));

    let saved = null;
    try { saved = localStorage.getItem(VIEW_KEY); } catch { /* private mode */ }
    if (location.hash === '#flow' || (saved === 'flow' && !/^#\d/.test(location.hash))) show(true);

    window.flowView = { show, timeline, refresh: load };
})();
