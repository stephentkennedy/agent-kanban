'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const keys = require('../web/shortcuts');

const WEB = path.join(__dirname, '..', 'web');
const SOURCES = fs.readdirSync(WEB).filter(f => f.endsWith('.js') && f !== 'shortcuts.js')
    .map(f => ({ file: f, text: fs.readFileSync(path.join(WEB, f), 'utf8') }));

// Reads of an event's key that are not keyboard keys. Each names the line it allows, so it goes stale (and fails)
// when that line changes.
const NOT_KEYBOARD = [
    ['prefs.js', "if (!e.key || !e.key.startsWith(PREFIX)) return;"],   // a storage event: the localStorage key
    ['prefs.js', "const key = e.key.slice(PREFIX.length);"],
    ['panes.js', "if (e.key !== STORE) return;"],                         // a storage event too
];

const ev = (key, mods = {}) => ({ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, ...mods });

test('every entry is well formed and in a known group', () => {
    const groups = new Set(keys.GROUPS.map(g => g[0]));
    const ids = new Set();
    for (const s of keys.SHORTCUTS) {
        assert.ok(!ids.has(s.id), `duplicate id ${s.id}`);
        ids.add(s.id);
        assert.ok(groups.has(s.group), `${s.id}: unknown group ${s.group}`);
        assert.ok(s.does && s.keys, `${s.id}: needs keys and does`);
        for (const m of s.keys.split('+').slice(0, -1)) assert.ok(['Mod', 'Ctrl', 'Shift', 'Alt'].includes(m), `${s.id}: modifier ${m}`);
    }
    assert.throws(() => keys.is(ev('x'), 'no-such-shortcut'), /No keyboard shortcut/);
});

test('a key the board handles is matched through the registry, never by comparing e.key', () => {
    const problems = [];
    for (const { file, text } of SOURCES) {
        text.split('\n').forEach((line, i) => {
            if (!/\b(?:e|ev|evt|event)\.(?:key|code|keyCode|which|charCode)\b/.test(line)) return;
            if (NOT_KEYBOARD.some(([f, allowed]) => f === file && line.trim() === allowed)) return;
            problems.push(`web/${file}:${i + 1}: ${line.trim()}`);
        });
    }
    assert.deepStrictEqual(problems, [], 'Add the key to web/shortcuts.js and match it with KanbanShortcuts.is(e, id), so the ? dialog lists it');
    for (const [file, allowed] of NOT_KEYBOARD) {
        assert.ok(SOURCES.find(s => s.file === file).text.split('\n').some(l => l.trim() === allowed), `stale exemption in ${file}: ${allowed}`);
    }
});

test('every shortcut the code names is listed, and every listed one is handled', () => {
    const used = new Set();
    for (const { file, text } of SOURCES) {
        for (const m of text.matchAll(/\b(?:keys|KanbanShortcuts)\.(?:is|label|get)\([^)'"]*['"]([^'"]+)['"]/g)) {
            assert.ok(keys.SHORTCUTS.some(s => s.id === m[1]), `web/${file} names a shortcut "${m[1]}" that is not in web/shortcuts.js`);
            used.add(m[1]);
        }
    }
    const handled = new Set();
    for (const { text } of SOURCES) for (const m of text.matchAll(/\bkeys\.is\(\s*\w+\s*,\s*'([^']+)'\)/g)) handled.add(m[1]);
    for (const s of keys.SHORTCUTS) {
        if (s.listed) assert.ok(!handled.has(s.id), `${s.id} is marked listed but is matched in code`);
        else assert.ok(handled.has(s.id), `${s.id} is in the registry but no handler matches it`);
    }
});

test('is() matches modifiers exactly', () => {
    // ? is Shift+/ on most layouts: it is ? and not /.
    assert.ok(keys.is(ev('?', { shiftKey: true }), 'help'));
    assert.ok(!keys.is(ev('?', { shiftKey: true }), 'search'));
    assert.ok(keys.is(ev('/'), 'search'));
    assert.ok(!keys.is(ev('/'), 'help'));
    assert.ok(keys.is(ev('/', { shiftKey: true }), 'search'), '/ is Shift+7 on some layouts');
    assert.ok(!keys.is(ev('/', { ctrlKey: true }), 'search'));

    assert.ok(keys.is(ev('n'), 'new-task'));
    assert.ok(!keys.is(ev('N', { shiftKey: true }), 'new-task'));
    assert.ok(!keys.is(ev('n', { metaKey: true }), 'new-task'));

    // Mod is Ctrl or Cmd, not both.
    assert.ok(keys.is(ev('s', { ctrlKey: true }), 'save'));
    assert.ok(keys.is(ev('s', { metaKey: true }), 'save'));
    assert.ok(keys.is(ev('S', { ctrlKey: true }), 'save'), 'Caps Lock on');
    assert.ok(!keys.is(ev('s'), 'save'));
    assert.ok(!keys.is(ev('s', { ctrlKey: true, metaKey: true }), 'save'));
    assert.ok(!keys.is(ev('s', { ctrlKey: true, shiftKey: true }), 'save'));

    // Ctrl is Ctrl even on a Mac (Cmd+` switches windows there).
    assert.ok(keys.is(ev('`', { ctrlKey: true }), 'tray'));
    assert.ok(!keys.is(ev('`', { metaKey: true }), 'tray'));

    assert.ok(keys.is(ev('Enter'), 'chat-send'));
    assert.ok(!keys.is(ev('Enter', { shiftKey: true }), 'chat-send'));
    assert.ok(!keys.is(ev('Enter', { isComposing: true }), 'chat-send'), 'an IME composing text keeps its Enter');
    assert.ok(keys.is(ev('Enter', { metaKey: true }), 'comment-submit'));
    assert.ok(!keys.is(ev('Enter'), 'comment-submit'));
    assert.ok(keys.is(ev('Escape'), 'close-drawer'));
});

test('labels name the platform: Cmd on a Mac, Ctrl elsewhere', () => {
    assert.strictEqual(keys.label('save', false), 'Ctrl+S');
    assert.strictEqual(keys.label('save', true), 'Cmd+S');
    assert.strictEqual(keys.label('comment-submit', true), 'Cmd+Enter');
    assert.strictEqual(keys.label('tray', true), 'Ctrl+`');
    assert.strictEqual(keys.label('close-drawer', false), 'Esc');
    assert.strictEqual(keys.label('new-task', false), 'n');
    assert.strictEqual(keys.label('chat-newline', true), 'Shift+Enter');
});

test('the dialog lists every shortcut, grouped, and says which are off in a pop-out window', () => {
    const html = keys.html({ mac: true });
    for (const s of keys.SHORTCUTS) assert.ok(html.includes(`data-shortcut="${s.id}"`), `${s.id} missing from the dialog`);
    const order = keys.GROUPS.map(([g]) => html.indexOf(`data-group="${g}"`));
    assert.ok(order.every(i => i >= 0), 'every group has a section');
    assert.deepStrictEqual(order, [...order].sort((a, b) => a - b), 'groups in order');
    assert.ok(html.includes('<kbd>Cmd</kbd>') && !/<kbd>Ctrl<\/kbd><span class="keys-plus">\+<\/span><kbd>S<\/kbd>/.test(html));
    assert.ok(keys.html({ mac: false }).includes('<kbd>Ctrl</kbd><span class="keys-plus">+</span><kbd>S</kbd>'));

    const pop = keys.html({ mac: false, popout: true });
    assert.ok(/class="keys-row off" data-shortcut="search"/.test(pop));
    assert.ok(/class="keys-row" data-shortcut="help"/.test(pop));
    assert.ok(!/keys-row off/.test(html), 'nothing is dimmed on the board');
});

test('the server serves every script and stylesheet the page loads', () => {
    const page = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
    const server = fs.readFileSync(path.join(__dirname, '..', 'lib', 'server.js'), 'utf8');
    const files = [...page.matchAll(/(?:src|href)="([\w.-]+\.(?:js|css))"/g)].map(m => m[1]);
    assert.ok(files.includes('shortcuts.js') && files.includes('shortcuts.css'));
    for (const f of files) assert.ok(server.includes(`'/${f}': ['${f}'`), `lib/server.js does not serve ${f}`);
});
