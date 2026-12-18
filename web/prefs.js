// This browser's preferences: the kanban.* keys in localStorage that the panes already keep (which side the tray is
// on, its width, Chat or Terminal, ...), and the theme. The Settings view writes them here, and every window of the
// board (the board itself and its pop-outs) hears of a change at once: this window through onChange, the others
// through the storage event, which the browser sends to every other window of the same origin.
//
// Loaded first, in <head>, so the theme is set before the page is drawn.
(function () {
    'use strict';

    const PREFIX = 'kanban.';
    const listeners = [];

    function get(key) {
        try { return localStorage.getItem(PREFIX + key); } catch { return null; }
    }

    // null or undefined removes the key.
    function set(key, value) {
        try {
            if (value == null) localStorage.removeItem(PREFIX + key);
            else localStorage.setItem(PREFIX + key, String(value));
        } catch { /* private mode: the change lasts as long as the page */ }
        listeners.forEach(fn => fn(key));
        if (key === 'theme') applyTheme();
    }

    function onChange(fn) { listeners.push(fn); }

    window.addEventListener('storage', e => {
        if (!e.key || !e.key.startsWith(PREFIX)) return;
        const key = e.key.slice(PREFIX.length);
        if (key === 'theme') applyTheme();
        listeners.forEach(fn => fn(key));
    });

    /* ---------- theme ---------- */

    // The stylesheets give dark colors by default and light ones under @media (prefers-color-scheme: light). To let
    // the user pick, each light :root rule is turned (once, here) into two: one that applies with the system's light
    // mode unless dark is chosen, and one that applies whenever light is chosen. The palettes stay written once.
    const done = new WeakSet();
    function themeRules() {
        for (const sheet of document.styleSheets) {
            if (done.has(sheet)) continue;
            let rules;
            try { rules = sheet.cssRules; } catch { continue; }
            if (!rules) continue;
            done.add(sheet);
            for (let i = rules.length - 1; i >= 0; i--) {
                const media = rules[i];
                if (!(media instanceof CSSMediaRule) || !/prefers-color-scheme:\s*light/.test(media.media.mediaText)) continue;
                for (const rule of [...media.cssRules]) {
                    if (!(rule instanceof CSSStyleRule) || rule.selectorText !== ':root') continue;
                    sheet.insertRule(`:root[data-theme="light"] { ${rule.style.cssText} }`, i + 1);
                    rule.selectorText = ':root:not([data-theme="dark"])';
                }
            }
        }
    }

    function theme() {
        const t = get('theme');
        return t === 'light' || t === 'dark' ? t : 'system';
    }

    function applyTheme() {
        const t = theme();
        if (t === 'system') delete document.documentElement.dataset.theme;
        else document.documentElement.dataset.theme = t;
    }

    applyTheme();
    document.addEventListener('DOMContentLoaded', themeRules);
    window.addEventListener('load', themeRules);

    window.KanbanPrefs = { get, set, onChange, theme, applyTheme };
})();
