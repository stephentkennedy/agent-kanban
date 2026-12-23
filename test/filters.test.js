'use strict';

// The top bar's Filter button and its panel (web/filters.js), driven through small stand-ins for the elements.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const filters = require('../web/filters');
const keys = require('../web/shortcuts');

function element(id) {
    const listeners = {};
    const attrs = {};
    const classes = new Set();
    return {
        id,
        hidden: false,
        textContent: '',
        style: {},
        focused: false,
        addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
        setAttribute(k, v) { attrs[k] = String(v); },
        getAttribute(k) { return k in attrs ? attrs[k] : null; },
        classList: {
            toggle(c, on) { if (on) classes.add(c); else classes.delete(c); },
            contains: c => classes.has(c),
        },
        focus() { this.focused = true; },
        // Dispatch an event here and bubble it up the given parents, as the browser would.
        fire(type, init = {}, parents = []) {
            const e = { type, stopped: false, defaultPrevented: false, ...init,
                stopPropagation() { this.stopped = true; }, preventDefault() { this.defaultPrevented = true; } };
            for (const el of [this, ...parents]) {
                for (const fn of el.listeners[type] || []) fn(e);
                if (e.stopped) break;
            }
            return e;
        },
        listeners,
    };
}

function setup(initial = {}) {
    const state = { search: '', type: '', priority: '', tag: '', archived: false, ...initial };
    const el = { button: element('filter-btn'), panel: element('filter-pop'), badge: element('filter-count'), clear: element('filter-clear'), doc: element('document') };
    el.panel.hidden = true;
    let cleared = 0;
    const m = filters.menu({
        ...el, keys,
        onClear() { cleared++; Object.assign(state, { type: '', priority: '', tag: '', archived: false }); m.update(state); },
    });
    m.update(state);
    return { m, el, state, cleared: () => cleared };
}

const escape = { key: 'Escape', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false };

test('the button opens and closes the panel, and says so', () => {
    const { m, el } = setup();
    assert.strictEqual(m.isOpen(), false);
    el.button.fire('click', {}, [el.doc]);
    assert.strictEqual(el.panel.hidden, false);
    assert.strictEqual(el.button.getAttribute('aria-expanded'), 'true');
    el.button.fire('click', {}, [el.doc]);
    assert.strictEqual(el.panel.hidden, true);
    assert.strictEqual(el.button.getAttribute('aria-expanded'), 'false');
});

test('a click outside closes it; a click inside does not', () => {
    const { m, el } = setup();
    m.open();
    el.panel.fire('click', {}, [el.doc]);
    assert.strictEqual(m.isOpen(), true, 'choosing a filter keeps the panel open');
    el.doc.fire('click');
    assert.strictEqual(m.isOpen(), false);
});

test('Escape closes it, gives focus back to the button, and goes no further', () => {
    const { m, el } = setup();
    m.open();
    const e = el.panel.fire('keydown', escape, [el.doc]);
    assert.strictEqual(m.isOpen(), false);
    assert.strictEqual(el.button.focused, true);
    assert.strictEqual(e.stopped, true, 'the board does not also close the open task');
    m.open();
    el.button.fire('keydown', escape);
    assert.strictEqual(m.isOpen(), false, 'from the button too');
    const other = el.panel.fire('keydown', { ...escape, key: 'a' });
    assert.strictEqual(other.stopped, false, 'other keys pass');
    const closed = el.button.fire('keydown', escape);
    assert.strictEqual(closed.stopped, false, 'with the panel closed, Escape is the board\'s');
});

test('the count is the filters that are on, not the search', () => {
    assert.strictEqual(filters.count({ search: 'x', type: '', priority: '', tag: '', archived: false }), 0);
    assert.strictEqual(filters.count({ search: '', type: 'bug', priority: 'high', tag: '', archived: true }), 3);
    const { m, el, state } = setup();
    assert.strictEqual(el.badge.hidden, true);
    assert.strictEqual(el.button.getAttribute('aria-label'), 'Filter');
    Object.assign(state, { priority: 'high', tag: 'web' });
    m.update(state);
    assert.strictEqual(el.badge.hidden, false);
    assert.strictEqual(el.badge.textContent, '2');
    assert.strictEqual(el.button.classList.contains('filtered'), true);
    assert.strictEqual(el.button.getAttribute('aria-label'), 'Filter, 2 on');
});

test('Clear all clears through app.js and the count goes', () => {
    const { el, state, cleared } = setup({ type: 'bug', archived: true, search: 'keep' });
    assert.strictEqual(el.badge.textContent, '2');
    el.clear.fire('click', {}, [el.panel, el.doc]);
    assert.strictEqual(cleared(), 1);
    assert.deepStrictEqual(state, { search: 'keep', type: '', priority: '', tag: '', archived: false });
    assert.strictEqual(el.badge.hidden, true);
    assert.strictEqual(el.button.classList.contains('filtered'), false);
});

test('the page has the panel, the selects app.js reads, and serves the script', () => {
    const web = path.join(__dirname, '..', 'web');
    const html = fs.readFileSync(path.join(web, 'index.html'), 'utf8');
    for (const id of ['filter-btn', 'filter-count', 'filter-pop', 'filter-clear', 'filter-type', 'filter-priority', 'filter-tag', 'show-archived', 'search']) {
        assert.match(html, new RegExp(`id="${id}"`), id);
    }
    assert.ok(html.indexOf('filters.js') < html.indexOf('app.js'), 'filters.js loads before app.js');
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'lib', 'server.js'), 'utf8'), /'\/filters\.js': \['filters\.js'/);
});
