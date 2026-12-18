// Plan limits: where the account stands against its Claude plan, as Claude Code's /usage shows it. A panel at the top
// of the Usage view (a bar per window, its history with resets and a projection, each session's latest reading) and
// an indicator in the top bar, from GET /api/usage/plan. The server announces each new reading as `event: plan`,
// which app.js passes on as a 'kanban:plan' event on the document.
(function () {
    'use strict';

    const $ = sel => document.querySelector(sel);
    const esc = markdown.esc;
    const MIN = 60e3, HOUR = 36e5, DAY = 864e5;
    const SHORT = { five_hour: '5h', seven_day: 'wk', spend_limit: '$' };

    const state = { data: null, seq: 0, at: 0 };

    /* ---------- formatting ---------- */

    function span(ms) {
        const m = Math.round(Math.abs(ms) / MIN);
        if (m < 1) return 'under a minute';
        if (m < 60) return `${m} min`;
        if (m < 1440) return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
        return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
    }
    const ago = iso => `${span(Date.now() - Date.parse(iso))} ago`;
    const until = iso => `in ${span(Date.parse(iso) - Date.now())}`;
    // A clock time, with the day when it is not today.
    function clock(iso) {
        const d = new Date(iso), today = new Date();
        const t = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
        return d.toDateString() === today.toDateString() ? t : `${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} ${t}`;
    }
    const pct = v => `${v >= 10 || v === 0 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, '')}%`;

    // How near a percentage is to the limit: under the first threshold, past it, or past the last.
    function level(v, thresholds) {
        const warn = thresholds.length ? thresholds[0] : 80, alarm = thresholds.length ? thresholds[thresholds.length - 1] : 95;
        return v >= alarm ? 'alarm' : v >= warn ? 'warn' : 'ok';
    }
    // A window as it stands now: a reading taken before its reset says nothing about the window after it.
    function current(w) {
        if (w.state === 'missing' || w.used == null) return { ...w, state: 'missing' };
        if (w.resets_at && Date.parse(w.resets_at) <= Date.now()) return { ...w, state: 'reset' };
        if (w.at && Date.now() - Date.parse(w.at) > (state.data ? state.data.stale_after_ms : 30 * MIN)) return { ...w, state: 'stale' };
        return w;
    }

    async function get(url) {
        const res = await fetch(url);
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error((data && data.error) || res.statusText);
        return data;
    }

    async function load() {
        const seq = ++state.seq;
        try {
            const data = await get('/api/usage/plan');
            if (seq !== state.seq) return;
            state.data = data;
            state.at = Date.now();
            render();
        } catch (e) {
            if (seq === state.seq && usageOn()) $('#plan-panel').innerHTML = `<section class="flow-card"><p class="flow-empty">Could not load the plan limits: ${esc(e.message)}</p></section>`;
        }
    }

    const usageOn = () => !$('#usage').hidden;

    function render() {
        indicator();
        if (usageOn()) panel();
    }

    /* ---------- the top bar ---------- */

    function indicator() {
        const btn = $('#plan-ind');
        const d = state.data;
        if (!d || d.state !== 'ok') { btn.hidden = true; return; }
        const shown = d.windows.filter(w => w.name !== 'spend_limit' || w.used != null).map(current);
        btn.hidden = false;
        btn.innerHTML = shown.map(w => {
            if (w.state === 'missing') return `<span class="pi missing">${SHORT[w.name]} —</span>`;
            const v = w.state === 'reset' ? 0 : w.used;
            const lv = w.state === 'reset' ? 'ok' : level(v, d.thresholds);
            return `<span class="pi ${lv}${w.state === 'stale' ? ' stale' : ''}"><span class="pi-label">${SHORT[w.name]}</span>
                <span class="pi-meter"><i style="width:${Math.min(100, v).toFixed(1)}%"></i></span><b>${lv === 'ok' ? '' : '⚠ '}${pct(v)}</b></span>`;
        }).join('');
        btn.title = ['Plan limits (as /usage shows them)', ...shown.map(w => {
            if (w.state === 'missing') return `${w.label}: no reading`;
            if (w.state === 'reset') return `${w.label}: reset at ${clock(w.resets_at)}, after the last reading (${pct(w.used)})`;
            return `${w.label}: ${pct(w.used)} used${w.resets_at ? `, resets ${clock(w.resets_at)} (${until(w.resets_at)})` : ''}`
                + `, as of ${ago(w.at)} from ${w.session}${w.state === 'stale' ? ' (stale)' : ''}`;
        }), 'Click for the details'].join('\n');
        btn.classList.toggle('alarm', shown.some(w => w.state === 'ok' || w.state === 'stale' ? level(w.used, d.thresholds) === 'alarm' : false));
    }

    /* ---------- the panel ---------- */

    function panel() {
        const d = state.data;
        const box = $('#plan-panel');
        if (!d) return;
        const head = `<h2>Plan limits <span class="sub">as Claude Code's /usage shows them${d.newest
            ? ` · newest reading ${esc(ago(d.newest.at))}, from ${esc(d.newest.session.name)}` : ''}</span></h2>`;
        if (d.state === 'none') {
            box.innerHTML = `<section class="flow-card">${head}<p class="flow-empty">No session has read the plan limits yet. A Claude Code session the
                board starts (or resumes) reports them through its status line once it has had its first answer.</p></section>`;
            return;
        }
        if (d.state === 'no-limits') {
            box.innerHTML = `<section class="flow-card">${head}<p class="flow-empty">The sessions report no plan limits. Claude Code gives them to a
                status line only on a claude.ai Pro, Max or Ultra subscription (not with an API key or a cloud provider), or behind a
                gateway that sets a spend limit.</p></section>`;
            return;
        }
        const windows = d.windows.map(current);
        const width = Math.max(300, Math.floor((box.clientWidth || 900) - 40));
        const each = width >= 900 ? Math.floor((width - 16) / 2) : width;
        const charts = windows.filter(w => w.state !== 'missing').map(w => chart(w, d, each));
        box.innerHTML = `<section class="flow-card plan-card">${head}
            <div class="plan-rows">${windows.map(w => row(w, d)).join('')}</div>
            ${charts.length ? `<div class="plan-charts">${charts.map(c => c.html).join('')}</div>` : ''}
            ${sessionTable(d)}
            <p class="flow-note">Read from the status line of each Claude Code session the board starts: the limits belong to the account, so the
                newest reading from any session is where it stands. Use elsewhere (claude.ai, sessions the board did not start) shows only once a
                board session reads the limits again; a reading over ${span(d.stale_after_ms)} old is marked stale.
                ${d.thresholds.length ? `At ${d.thresholds.map(t => `${t}%`).join(' and ')} the orchestrator is told, once per window (<code>usage.planThresholds</code> in kanban.config.json).` : 'No thresholds are set (<code>usage.planThresholds</code> in kanban.config.json).'}</p>
        </section>`;
        charts.forEach(c => c.wire(box));
    }

    function row(w, d) {
        if (w.state === 'missing') {
            return `<div class="plan-row missing"><span class="pl-label">${esc(w.label)}</span><span class="pl-meter"></span>
                <span class="pl-pct">—</span><span class="pl-text muted">No reading of this window yet: Claude Code leaves it out until there is one.</span></div>`;
        }
        const reset = w.state === 'reset';
        const v = reset ? 0 : w.used;
        const lv = level(v, d.thresholds);
        const ticks = d.thresholds.filter(t => t < 100).map(t => `<s style="left:${t}%" title="${t}%"></s>`).join('');
        let text;
        if (reset) text = `<b>Reset at ${esc(clock(w.resets_at))}</b>, after the last reading (${pct(w.used)} ${esc(ago(w.at))}, from ${esc(w.session.name)}): 0% until a session reads it again.`;
        else {
            text = `${w.resets_at ? `Resets <b>${esc(clock(w.resets_at))}</b> <span class="muted">(${esc(until(w.resets_at))})</span>` : 'No reset time given'}
                <span class="muted"> · as of ${esc(ago(w.at))}, from <span class="nowrap">${esc(w.session.name)}</span></span>`;
            if (w.state === 'stale') text += ` <span class="plan-flag" title="Use elsewhere since then is not counted">⚠ stale</span>`;
        }
        if (w.name === 'spend_limit' && w.used_usd != null) {
            text += `<span class="muted"> · $${w.used_usd.toFixed(2)}${w.limit_usd != null ? ` of $${w.limit_usd}` : ''}${w.period ? ` ${esc(w.period)}` : ''} (estimated)</span>`;
        }
        const p = !reset && w.name === 'five_hour' && w.projection;
        const proj = p ? `<div class="pl-proj ${p.before_reset ? 'warn' : ''}">${p.before_reset
            ? `⚠ At the last ${p.basis_minutes} min's rate (${p.rate_per_hour.toFixed(1)}%/h) it reaches 100% at <b>${esc(clock(p.hits_at))}</b> (${esc(until(p.hits_at))}), before it resets.`
            : p.rate_per_hour > 0
                ? `At the last ${p.basis_minutes} min's rate (${p.rate_per_hour.toFixed(1)}%/h) it would be about ${pct(p.at_reset)} when it resets.`
                : `No use in the last ${p.basis_minutes} min.`}</div>` : '';
        return `<div class="plan-row ${lv}${reset ? ' reset' : ''}"><span class="pl-label">${esc(w.label)}</span>
            <span class="pl-meter" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${v}" aria-label="${esc(w.label)} used">
                <i style="width:${Math.min(100, v).toFixed(1)}%"></i>${ticks}</span>
            <span class="pl-pct">${lv === 'ok' ? '' : '<span aria-hidden="true">⚠ </span>'}${pct(v)}</span>
            <span class="pl-text">${text}</span>${proj}</div>`;
    }

    /* ---------- a window's history ---------- */

    // The window's percentage over time as a step line: it holds until the next reading, and drops to 0 at a reset.
    function steps(w, end) {
        const h = w.history;
        const out = [];
        const sameWindow = (a, b) => a.resets_at && b.resets_at && Math.abs(Date.parse(a.resets_at) - Date.parse(b.resets_at)) <= 15 * MIN;
        h.forEach((p, i) => {
            const t = Date.parse(p.at);
            out.push({ t, v: p.used, p });
            const next = h[i + 1];
            const nextT = next ? Date.parse(next.at) : end;
            const r = p.resets_at ? Date.parse(p.resets_at) : null;
            if (r != null && r < nextT && (!next || !sameWindow(p, next))) out.push({ t: r, v: 0, reset: true });
        });
        return out;
    }

    function chart(w, d, width) {
        const height = 170, m = { l: 38, r: 44, t: 16, b: 22 };
        const now = Date.parse(d.now);
        const from = Date.parse(w.range.from);
        const p = w.state === 'ok' && w.name === 'five_hour' ? w.projection : null;
        const reset = w.resets_at ? Date.parse(w.resets_at) : null;
        // The 5-hour chart runs on to the reset, so the projection has room.
        const to = w.name === 'five_hour' && reset && reset > now && reset - now <= 6 * HOUR ? reset : now;
        const iw = width - m.l - m.r, ih = height - m.t - m.b;
        const X = t => m.l + ((t - from) / (to - from)) * iw;
        const Y = v => m.t + ih - (Math.min(100, Math.max(0, v)) / 100) * ih;
        const pts = steps(w, now).filter(s => s.t <= now);
        const id = `plan-chart-${w.name}`;

        const grid = [0, 25, 50, 75, 100].map(v => `<line class="${v ? 'grid' : 'axis'}" x1="${m.l}" x2="${m.l + iw}" y1="${Y(v)}" y2="${Y(v)}"/>
            <text x="${m.l - 6}" y="${Y(v) + 4}" text-anchor="end">${v}%</text>`).join('');
        const thresholds = d.thresholds.filter(t => t < 100).map(t => `<line class="pl-threshold" x1="${m.l}" x2="${m.l + iw}" y1="${Y(t)}" y2="${Y(t)}"/>
            <text x="${m.l + iw + 4}" y="${Y(t) + 4}">${t}%</text>`).join('');
        // Time labels: hours on the 5-hour chart, days on the others.
        const xt = [];
        const step = to - from <= 1.5 * DAY ? 4 * HOUR : DAY;
        const first = step === DAY ? new Date(new Date(from).setHours(24, 0, 0, 0)).getTime() : Math.ceil(from / step) * step;
        for (let t = first; t <= to; t += step) xt.push(t);
        const xl = xt.filter(t => X(t) > m.l + 16 && X(t) < m.l + iw - 16).map(t => `<text x="${X(t)}" y="${height - 6}" text-anchor="middle">${esc(step === DAY
            ? new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })
            : new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }))}</text>`).join('');
        const resets = w.resets.map(r => Date.parse(r)).filter(r => r >= from && r <= now).map(r => `<line class="pl-reset" x1="${X(r)}" x2="${X(r)}" y1="${m.t}" y2="${m.t + ih}"/>
            <text class="pl-reset-label" x="${X(r) + 3}" y="${m.t + 9}">reset</text>`).join('');
        const nowLine = to > now ? `<line class="axis" x1="${X(now)}" x2="${X(now)}" y1="${m.t - 4}" y2="${m.t + ih}"/>
            <text x="${X(now)}" y="${m.t - 6}" text-anchor="middle">now</text>
            <line class="pl-reset" x1="${X(to)}" x2="${X(to)}" y1="${m.t}" y2="${m.t + ih}"/><text class="pl-reset-label" x="${X(to) - 3}" y="${m.t + 9}" text-anchor="end">resets</text>` : '';

        let line = '', tail = '', proj = '';
        if (pts.length) {
            const visible = pts.filter(s => s.t >= from);
            const before = pts.filter(s => s.t < from).pop();
            const seq = before ? [{ t: from, v: before.v }, ...visible] : visible;
            let dPath = '';
            seq.forEach((s, i) => { dPath += i ? ` H${X(s.t).toFixed(1)} V${Y(s.v).toFixed(1)}` : `M${X(s.t).toFixed(1)},${Y(s.v).toFixed(1)}`; });
            const last = seq[seq.length - 1];
            const readAt = Date.parse(w.at);
            // Solid up to the last reading; lighter from there to now, since nothing has been read since.
            if (last) {
                const lastReadX = X(Math.max(last.t, Math.min(readAt, now)));
                dPath += ` H${lastReadX.toFixed(1)}`;
                if (now > readAt + 2 * MIN) tail = `<path class="pl-tail" d="M${lastReadX.toFixed(1)},${Y(last.v).toFixed(1)} H${X(now).toFixed(1)}"/>`;
            }
            line = `<path class="pl-line" d="${dPath}"/>`;
            if (p && p.rate_per_hour > 0) {
                const endT = p.before_reset ? Date.parse(p.hits_at) : to;
                const endV = p.before_reset ? 100 : p.at_reset;
                proj = `<path class="pl-proj-line" d="M${X(readAt).toFixed(1)},${Y(w.used).toFixed(1)} L${X(Math.min(endT, to)).toFixed(1)},${Y(endV).toFixed(1)}"/>
                    <circle class="pl-proj-dot" cx="${X(Math.min(endT, to))}" cy="${Y(endV)}" r="4"/>`;
            }
        }
        const rows = w.history.slice().reverse().map(h => `<tr><td class="nowrap">${esc(clock(h.at))}</td><td class="n">${pct(h.used)}</td>
            <td class="nowrap muted">${h.resets_at ? esc(clock(h.resets_at)) : '—'}</td><td class="muted">${esc(sessionName(d, h.session_id))}</td></tr>`).join('');
        const html = `<div class="plan-chart"><h3>${esc(w.label)} <span class="sub">${w.name === 'five_hour' ? 'the last day' : w.name === 'seven_day' ? 'the last 8 days' : 'the last month'}, percent used</span></h3>
            <svg class="chart" id="${id}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img"
                aria-label="${esc(w.label)} window, percent used over time${w.resets.length ? `, with ${w.resets.length} reset${w.resets.length === 1 ? '' : 's'}` : ''}">
                ${grid}${xl}${thresholds}${resets}${nowLine}${line}${tail}${proj}
                <line class="cross" x1="0" x2="0" y1="${m.t}" y2="${m.t + ih}" visibility="hidden"/>
                <rect class="hit" x="${m.l}" y="${m.t}" width="${iw}" height="${ih}"/></svg>
            <details class="flow-table"><summary>Table</summary><div class="scroll"><table><thead><tr><th>Read at</th><th class="n">Used</th>
                <th>Resets</th><th>Session</th></tr></thead><tbody>${rows || '<tr><td colspan="4" class="muted">No readings in this period.</td></tr>'}</tbody></table></div></details></div>`;
        return {
            html,
            wire(root) {
                const svg = root.querySelector(`#${id}`);
                if (!svg) return;
                const hit = svg.querySelector('.hit'), cross = svg.querySelector('.cross');
                hit.addEventListener('mousemove', ev => {
                    const box = svg.getBoundingClientRect();
                    const x = ((ev.clientX - box.left) / box.width) * width;
                    const t = from + ((x - m.l) / iw) * (to - from);
                    cross.setAttribute('x1', x);
                    cross.setAttribute('x2', x);
                    cross.setAttribute('visibility', 'visible');
                    const at = new Date(t).toISOString();
                    if (t > now) {
                        tip(`<strong>${esc(clock(at))}</strong>${p ? `<div class="row"><span>Projected</span><b>${pct(Math.min(100, w.used + p.rate_per_hour * (t - Date.parse(w.at)) / HOUR))}</b></div>` : '<div class="row"><span>Not yet</span></div>'}`, ev);
                        return;
                    }
                    const s = pts.filter(q => q.t <= t).pop();
                    if (!s) { tip(`<strong>${esc(clock(at))}</strong><div class="row"><span>No reading yet</span></div>`, ev); return; }
                    tip(`<strong>${esc(clock(at))}</strong><div class="row"><span>Used</span><b>${pct(s.v)}</b></div>
                        <div class="row"><span>${s.reset ? 'The window reset' : `Read ${esc(clock(s.p.at))}, ${esc(sessionName(d, s.p.session_id))}`}</span></div>`, ev);
                });
                hit.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); tip(null); });
            },
        };
    }

    function sessionName(d, id) {
        const s = d.sessions.find(x => x.session.id === id);
        return s ? s.session.name : id != null ? `session ${id}` : '';
    }

    function sessionTable(d) {
        if (!d.sessions.length) return '';
        const cell = (x, name) => (x.windows[name] ? pct(x.windows[name].used) : '<span class="muted">—</span>');
        const rows = d.sessions.map(x => `<tr${x.session.task_id ? ` data-task="${x.session.task_id}" class="link"` : ''}>
            <td>${esc(x.session.name)}</td>
            <td>${x.session.role === 'orchestrator' ? '<span class="badge">orchestrator</span>' : x.session.task_id ? `<span class="tid">#${x.session.task_id}</span>` : ''}</td>
            <td class="muted nowrap" title="${esc(new Date(x.at).toLocaleString())}">${esc(ago(x.at))}</td>
            <td class="muted">${esc(x.model_name || x.model || '')}</td>
            <td class="n">${x.context && x.context.used != null ? pct(x.context.used) : '<span class="muted">—</span>'}</td>
            <td class="n">${x.cost_usd != null ? `$${x.cost_usd.toFixed(2)}` : '<span class="muted">—</span>'}</td>
            <td class="n">${x.rate_limits ? cell(x, 'five_hour') : '<span class="muted" title="This session reports no plan limits">none</span>'}</td>
            <td class="n">${x.rate_limits ? cell(x, 'seven_day') : ''}</td></tr>`).join('');
        return `<details class="flow-table plan-sessions"><summary>Each session's latest reading (${d.sessions.length})</summary><div class="scroll"><table>
            <thead><tr><th>Session</th><th>Task</th><th>Read</th><th>Model</th><th class="n" title="Context window used">Context</th>
            <th class="n" title="Claude Code's own estimate for the conversation, at list prices">Session cost</th><th class="n">5-hour</th><th class="n">Weekly</th></tr></thead>
            <tbody>${rows}</tbody></table></div></details>`;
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

    /* ---------- wiring ---------- */

    // Through the Usage button, so whichever view is showing (Flow, Settings) gives way as it does for that button.
    $('#plan-ind').addEventListener('click', () => {
        if (!usageOn()) $('#usage-btn').click();
        load();
    });
    $('#plan-panel').addEventListener('click', e => {
        const r = e.target.closest('[data-task]');
        if (r && window.kanbanApp) window.kanbanApp.openTask(Number(r.dataset.task));
    });
    // A new reading (announced at most once a second): read the report again, a few seconds apart at most.
    let pending = null;
    document.addEventListener('kanban:plan', () => {
        if (pending) return;
        pending = setTimeout(() => { pending = null; load(); }, Date.now() - state.at > 5000 ? 0 : 5000);
    });
    // The Usage view showing: the panel comes with it.
    new MutationObserver(() => { if (usageOn()) load(); }).observe($('#usage'), { attributes: true, attributeFilter: ['hidden'] });
    // Ages and resets move on without new readings.
    setInterval(() => {
        if (document.hidden || !state.data) return;
        if (usageOn() && Date.now() - state.at > 60e3) load();
        else render();
    }, 30e3);
    let resizeTimer = null, lastWidth = 0;
    new ResizeObserver(() => {
        const w = $('#plan-panel').clientWidth;
        if (!usageOn() || !w || Math.abs(w - lastWidth) < 8) return;
        lastWidth = w;
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => state.data && panel(), 120);
    }).observe($('#usage'));

    load();
    window.planView = { refresh: load };
})();
