// Every keyboard shortcut the board has, in one list. The key handlers match keys through it (is(e, id)), the
// hints in the page name keys through it (label(id)), and the help dialog (?) is drawn from it, so a new shortcut is
// one entry here and test/shortcuts.test.js fails when a handler checks a key that is not listed.
// Loaded as a plain script (window.KanbanShortcuts) and by the tests with require().
(function (root) {
    'use strict';

    // Where a shortcut works, in the order the dialog lists them.
    const GROUPS = [
        ['anywhere', 'Anywhere'],
        ['board', 'Board'],
        ['drawer', 'Task drawer'],
        ['edit', 'Edit tab'],
        ['changes', 'Changes tab'],
        ['chat', 'Chat'],
        ['settings', 'Settings'],
        ['popout', 'Pop-out windows'],
    ];

    // keys: modifiers then the key, joined by '+'; the key as KeyboardEvent.key gives it, a letter in lower case.
    //   Mod is Cmd on a Mac and Ctrl elsewhere; Ctrl is Ctrl everywhere.
    // where: when it works, if narrower than the group ("in the title field").
    // popout: false for a key that does nothing in a pop-out window (it needs the board).
    // listed: a shortcut only listed, not matched by is(): the browser's own, or a click with a key held.
    const SHORTCUTS = [
        { id: 'help', keys: '?', group: 'anywhere', does: 'Show these keyboard shortcuts' },
        { id: 'tray', keys: 'Ctrl+`', group: 'anywhere', does: 'Show or hide the orchestrator' },

        { id: 'search', keys: '/', group: 'board', does: 'Search tasks', popout: false },
        { id: 'new-task', keys: 'n', group: 'board', does: 'New task', popout: false },
        { id: 'open-card', keys: 'Enter', group: 'board', does: 'Open the focused card' },
        { id: 'quick-add', keys: 'Enter', group: 'board', where: "in a column's new task field", does: 'Add the task' },
        { id: 'quick-add-cancel', keys: 'Escape', group: 'board', where: "in a column's new task field", does: 'Stop adding' },
        { id: 'close-filters', keys: 'Escape', group: 'board', where: 'in the filter panel', does: 'Close the filters', popout: false },

        { id: 'close-drawer', keys: 'Escape', group: 'drawer', does: 'Close the task', popout: false },
        { id: 'title-save', keys: 'Enter', group: 'drawer', where: 'in the title field', does: 'Rename the task' },
        { id: 'title-revert', keys: 'Escape', group: 'drawer', where: 'in the title field', does: 'Put the title back' },

        { id: 'save', keys: 'Mod+s', group: 'edit', does: 'Save the markdown' },
        { id: 'leave-editor', keys: 'Escape', group: 'edit', does: 'Leave the editor', popout: false },

        { id: 'comment-submit', keys: 'Mod+Enter', group: 'changes', where: 'in a comment box', does: 'Add the comment to the review, or save your edit' },
        { id: 'comment-cancel', keys: 'Escape', group: 'changes', where: 'while it is empty', does: 'Drop a new comment' },
        { id: 'comment-range', keys: 'Shift+Click', group: 'changes', does: 'Comment on a range: click the first line, Shift+click the last', listed: true },

        { id: 'chat-send', keys: 'Enter', group: 'chat', where: 'in the message box', does: 'Send' },
        { id: 'chat-newline', keys: 'Shift+Enter', group: 'chat', where: 'in the message box', does: 'Start a new line', listed: true },

        { id: 'setting-save', keys: 'Enter', group: 'settings', does: 'Save the field, or add the column from the new column row' },
        { id: 'setting-revert', keys: 'Escape', group: 'settings', does: 'Put the field back as it was' },
    ];

    const BY_ID = new Map(SHORTCUTS.map(s => [s.id, s]));

    const nav = root.navigator || {};
    const MAC = /mac|iphone|ipad|ipod/i.test((nav.userAgentData && nav.userAgentData.platform) || nav.platform || '');

    function parse(keys) {
        const parts = keys.split('+');
        const key = parts.pop();
        const mods = new Set(parts);
        return { key, mod: mods.has('Mod'), ctrl: mods.has('Ctrl'), shift: mods.has('Shift'), alt: mods.has('Alt') };
    }

    function get(id) {
        const s = BY_ID.get(id);
        if (!s) throw new Error(`No keyboard shortcut "${id}" in web/shortcuts.js`);
        return s;
    }

    // Whether a keydown is the shortcut. The modifiers must be exactly those listed (Mod: Ctrl or Cmd). Shift counts for
    // letters and named keys (Enter, Escape) but not for other characters, which already say it: '?' is Shift+/ on
    // most layouts, and '/' is Shift+7 on some.
    function is(e, id) {
        const k = parse(get(id).keys);
        if (e.isComposing) return false;
        if (k.key.length === 1) {
            const letter = /[a-z]/i.test(k.key);
            if (letter ? (e.key || '').toLowerCase() !== k.key : e.key !== k.key) return false;
            if (letter && !!e.shiftKey !== k.shift) return false;
        } else if (e.key !== k.key || !!e.shiftKey !== k.shift) {
            return false;
        }
        if (!!e.altKey !== k.alt) return false;
        if (k.mod) return !!e.ctrlKey !== !!e.metaKey;
        return !!e.ctrlKey === k.ctrl && !e.metaKey;
    }

    const NAMES = { Escape: 'Esc', ' ': 'Space', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };

    // A shortcut's keys as this platform names them, one string per key: ['Cmd', 'S'].
    function parts(keys, mac = MAC) {
        const k = parse(keys);
        const out = [];
        if (k.ctrl) out.push('Ctrl');
        if (k.mod) out.push(mac ? 'Cmd' : 'Ctrl');
        if (k.alt) out.push(mac ? 'Option' : 'Alt');
        if (k.shift) out.push('Shift');
        // A letter alone is typed as it is; after a modifier it is named as on the keycap.
        out.push(NAMES[k.key] || (out.length && k.key.length === 1 ? k.key.toUpperCase() : k.key));
        return out;
    }

    const label = (id, mac = MAC) => parts(get(id).keys, mac).join('+');

    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const kbd = (keys, mac) => parts(keys, mac).map(p => `<kbd>${esc(p)}</kbd>`).join('<span class="keys-plus">+</span>');

    // The dialog's body. popout: drawn in a pop-out window, where the board's keys are off.
    function html({ mac = MAC, popout = false } = {}) {
        const off = SHORTCUTS.filter(s => s.popout === false);
        return GROUPS.map(([group, title]) => {
            let rows;
            if (group === 'popout') {
                const keys = [...new Set(off.map(s => s.keys))].map(k => kbd(k, mac)).join(', ');
                rows = `<p class="keys-note">A task or the orchestrator in a window of its own has no board, so ${keys} do nothing there
                    (${esc(off.map(s => s.does.toLowerCase()).join(', '))}). Every other key works as it does on the board.</p>`;
            } else {
                const list = SHORTCUTS.filter(s => s.group === group);
                if (!list.length) return '';
                rows = `<dl class="keys-list">${list.map(s => {
                    const dim = popout && s.popout === false;
                    return `<div class="keys-row${dim ? ' off' : ''}" data-shortcut="${esc(s.id)}">
                        <dt>${kbd(s.keys, mac)}</dt>
                        <dd>${esc(s.does)}${s.where ? ` <span class="keys-where">${esc(s.where)}</span>` : ''}${dim ? ' <span class="keys-where">(not in this window)</span>' : ''}</dd>
                    </div>`;
                }).join('')}</dl>`;
            }
            return `<section class="keys-group" data-group="${group}"><h3>${esc(title)}</h3>${rows}</section>`;
        }).join('');
    }

    /* ---------- the dialog ---------- */

    let dialog = null;
    let opener = null;

    const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

    function build() {
        const doc = root.document;
        dialog = doc.createElement('dialog');
        dialog.className = 'keys-help';
        dialog.setAttribute('aria-labelledby', 'keys-help-title');
        dialog.innerHTML = `<div class="keys-inner" tabindex="-1">
            <div class="keys-head">
                <h2 id="keys-help-title">Keyboard shortcuts</h2>
                <button type="button" class="icon" data-close title="Close (Esc)" aria-label="Close">&times;</button>
            </div>
            <div class="keys-body">${html({ popout: doc.body.classList.contains('popout') })}</div>
        </div>`;
        dialog.querySelector('[data-close]').addEventListener('click', close);
        // A click inside focuses .keys-inner, so keys still reach the dialog. A click on the backdrop (the dialog
        // element itself, outside .keys-inner) closes it.
        dialog.addEventListener('click', e => { if (e.target === dialog) close(); });
        dialog.addEventListener('keydown', e => {
            // The dialog is modal: the board's own keys wait until it closes. Esc closes it (the dialog's cancel).
            e.stopPropagation();
            if (is(e, 'help')) { e.preventDefault(); return close(); }
            if (e.key !== 'Tab') return; // Tab is the browser's focus key, not one of the board's shortcuts
            // Tab and Shift+Tab go round the dialog's own controls, never out to the page or the browser.
            const items = [...dialog.querySelectorAll(FOCUSABLE)].filter(el => !el.disabled && el.getClientRects().length);
            if (!items.length) return;
            const at = items.indexOf(doc.activeElement);
            const next = e.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at + 1) % items.length;
            e.preventDefault();
            items[next].focus();
        });
        dialog.addEventListener('close', () => {
            const back = opener;
            opener = null;
            if (back && back.isConnected && typeof back.focus === 'function') back.focus();
        });
        doc.body.appendChild(dialog);
    }

    function open() {
        if (!dialog) build();
        if (dialog.open) return;
        opener = root.document.activeElement;
        dialog.showModal();
        dialog.querySelector('[data-close]').focus();
    }

    function close() {
        if (dialog && dialog.open) dialog.close();
    }

    const isOpen = () => !!dialog && dialog.open;

    const api = { GROUPS, SHORTCUTS, MAC, get, is, parts, label, html, open, close, isOpen };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.KanbanShortcuts = api;
})(typeof window !== 'undefined' ? window : globalThis);
