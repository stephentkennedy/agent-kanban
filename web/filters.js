// The top bar's Filter button and the panel it opens: the board's type, priority and tag selects and the archived
// toggle, gathered behind one button so the search has the room. The filters themselves are app.js's (state.filters,
// setFilter); this only opens and closes the panel, counts the filters that are on, and asks app.js to clear them.
// Loaded as a plain script (window.KanbanFilters) and by test/filters.test.js with require().
(function (root) {
    'use strict';

    // The filters the panel holds. The search box is in the bar, so it is not counted.
    const COUNTED = ['type', 'priority', 'tag', 'archived'];

    const count = filters => COUNTED.filter(k => Boolean(filters[k])).length;

    // button: the Filter button; panel: the panel, [hidden] while closed; badge: the count in the button;
    // clear: Clear all; doc: the document, whose clicks outside close the panel; keys: web/shortcuts.js;
    // onClear: called by Clear all, to set every counted filter back to its default.
    function menu({ button, panel, badge, clear, doc, keys, onClear }) {
        const isOpen = () => !panel.hidden;

        // The panel lies under the button. It is outside the top bar, so it takes the page's theme, not the bar's.
        function place() {
            if (typeof button.getBoundingClientRect !== 'function') return;
            const r = button.getBoundingClientRect();
            panel.style.left = `${Math.max(8, Math.round(r.left))}px`;
            panel.style.top = `${Math.round(r.bottom + 6)}px`;
        }

        function open() {
            place();
            panel.hidden = false;
            button.setAttribute('aria-expanded', 'true');
        }

        function close(refocus) {
            if (!isOpen()) return;
            panel.hidden = true;
            button.setAttribute('aria-expanded', 'false');
            if (refocus) button.focus();
        }

        button.addEventListener('click', e => {
            e.stopPropagation();
            if (isOpen()) close(); else open();
        });
        panel.addEventListener('click', e => e.stopPropagation());
        doc.addEventListener('click', () => close());
        // Escape closes it from inside the panel or from the button, and puts focus back on the button.
        const onKey = e => {
            if (!isOpen() || !keys.is(e, 'close-filters')) return;
            e.preventDefault();
            e.stopPropagation(); // the board's own Escape (close the task) does not fire too
            close(true);
        };
        panel.addEventListener('keydown', onKey);
        button.addEventListener('keydown', onKey);
        clear.addEventListener('click', () => onClear());

        function update(filters) {
            const n = count(filters);
            badge.textContent = n ? String(n) : '';
            badge.hidden = !n;
            button.classList.toggle('filtered', n > 0);
            button.setAttribute('aria-label', n ? `Filter, ${n} on` : 'Filter');
        }

        return { open, close, isOpen, update };
    }

    const api = { COUNTED, count, menu };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.KanbanFilters = api;
})(typeof window !== 'undefined' ? window : globalThis);
