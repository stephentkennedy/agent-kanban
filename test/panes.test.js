'use strict';

// web/panes.js in a pop-out window, run in a fake browser: what a pane does when it goes back into the board, both
// when the browser lets it close its window and when it does not. And web/docked.js, the page it leaves for then.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const docked = require('../web/docked');
const { serve } = require('../lib/server');
const { tracker } = require('./helpers');

const WEB = path.join(__dirname, '..', 'web');
const PANES = fs.readFileSync(path.join(WEB, 'panes.js'), 'utf8');

// Loads panes.js as the page at url. closable: whether window.close() works (a window the board opened) or is
// refused (one the user opened by hand). The board's end of the channel is `board`.
function popout(t, url, { closable }) {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const u = new URL(url, 'http://localhost:4477');
    const channels = [];
    class BroadcastChannel {
        constructor() { this.onmessage = null; channels.push(this); }
        postMessage(data) { for (const c of channels) if (c !== this && c.onmessage) c.onmessage({ data }); }
        close() { channels.splice(channels.indexOf(this), 1); }
    }
    const heard = [];
    const board = new BroadcastChannel();
    board.onmessage = ({ data }) => heard.push(JSON.parse(JSON.stringify(data)));   // out of the page's realm
    const handlers = {};
    const win = {
        BroadcastChannel,
        closed: false,
        closes: 0,
        close() { win.closes++; if (closable) win.closed = true; },
        focus() {},
        addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
        location: {
            search: u.search, hash: u.hash, host: u.host, replaced: null,
            replace(to) { win.location.replaced = to; },
        },
        localStorage: { getItem: () => null, setItem() {} },
        setTimeout, setInterval, clearTimeout, URLSearchParams,
    };
    win.window = win;
    vm.runInNewContext(PANES, win);
    const pagehide = () => (handlers.pagehide || []).forEach(fn => fn({}));
    return { win, board, heard, pagehide, panes: win.KanbanPanes };
}

test('brought back from the board, a pop-out the browser will not close leaves for the docked page', t => {
    const { win, board, heard, pagehide, panes } = popout(t, '/?pane=task&task=4#4/changes', { closable: false });
    assert.strictEqual(panes.self, 'task:4');
    assert.deepStrictEqual(heard, [{ t: 'hello', key: 'task:4' }]);

    board.postMessage({ t: 'close', key: 'task:3' });           // another pane's: not this one
    t.mock.timers.tick(1000);
    assert.strictEqual(win.closes, 0);

    board.postMessage({ t: 'close', key: 'task:4' });
    assert.strictEqual(win.closes, 1);
    assert.strictEqual(win.location.replaced, null, 'gives the window a moment to close first');
    t.mock.timers.tick(300);
    assert.strictEqual(win.location.replaced, '/docked.html?pane=task&task=4&why=docked#4/changes');

    pagehide();                                                  // leaving: it does not say bye as well
    assert.deepStrictEqual(heard, [{ t: 'hello', key: 'task:4' }]);
});

test('brought back, a pop-out the board opened closes as before', t => {
    const { win, board, heard, pagehide } = popout(t, '/?pane=orchestrator', { closable: true });
    board.postMessage({ t: 'close', key: 'orchestrator' });
    t.mock.timers.tick(1000);
    assert.strictEqual(win.closes, 1);
    assert.strictEqual(win.location.replaced, null);
    pagehide();
    assert.deepStrictEqual(heard, [{ t: 'hello', key: 'orchestrator' }]);
});

test('docked or left from inside, a pop-out tells the board and leaves for the docked page if it cannot close', t => {
    const a = popout(t, '/?pane=orchestrator', { closable: false });
    a.panes.dock();
    assert.deepStrictEqual(a.heard.at(-1), { t: 'dock', key: 'orchestrator' });
    t.mock.timers.tick(300);
    assert.strictEqual(a.win.location.replaced, '/docked.html?pane=orchestrator&why=docked');
    t.mock.timers.reset();

    const b = popout(t, '/?pane=task&task=7#7', { closable: false });
    b.panes.leave('deleted');
    assert.deepStrictEqual(b.heard.at(-1), { t: 'dock', key: 'task:7', info: { gone: true } });
    t.mock.timers.tick(300);
    assert.strictEqual(b.win.location.replaced, '/docked.html?pane=task&task=7&why=deleted#7');
});

test('the docked page says why, and reopens the same pane unless its task is gone', () => {
    assert.strictEqual(docked.note('?pane=orchestrator&why=docked'), 'This pane is back in the board. You can close this window.');
    assert.strictEqual(docked.note('?pane=task&task=7&why=deleted'), 'That task was deleted. You can close this window.');
    assert.strictEqual(docked.note(''), 'This pane is back in the board. You can close this window.');

    assert.strictEqual(docked.reopenUrl('?pane=orchestrator&why=docked', ''), '/?pane=orchestrator');
    assert.strictEqual(docked.reopenUrl('?pane=task&task=4&why=docked', '#4/changes'), '/?pane=task&task=4#4/changes');
    assert.strictEqual(docked.reopenUrl('?pane=task&task=4&why=closed', '#4'), '/?pane=task&task=4#4');
    assert.strictEqual(docked.reopenUrl('?pane=task&task=4&why=deleted', '#4'), null);
    assert.strictEqual(docked.reopenUrl('?pane=task&why=docked', ''), null);
    assert.strictEqual(docked.reopenUrl('?pane=nonsense', ''), null);
});

test('the server serves the docked page, which runs nothing of the board', async t => {
    const { store } = tracker(t);
    const srv = serve(store, { port: 0 });
    await new Promise(r => srv.once('listening', r));
    t.after(() => new Promise(r => srv.close(r)));
    const base = `http://127.0.0.1:${srv.address().port}`;
    const page = await fetch(`${base}/docked.html?pane=orchestrator&why=docked`);
    assert.strictEqual(page.status, 200);
    const html = await page.text();
    assert.deepStrictEqual([...html.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]), ['prefs.js', 'docked.js']);
    const js = await (await fetch(`${base}/docked.js`)).text();
    assert.doesNotMatch(js, /EventSource|WebSocket|BroadcastChannel|setInterval/);
});

test('the board and the docked page use the logo mark as their favicon, served as SVG', async t => {
    const { store } = tracker(t);
    const srv = serve(store, { port: 0 });
    await new Promise(r => srv.once('listening', r));
    t.after(() => new Promise(r => srv.close(r)));
    const base = `http://127.0.0.1:${srv.address().port}`;
    for (const page of ['/', '/docked.html']) {
        const html = await (await fetch(base + page)).text();
        assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="logo-mark.svg">/);
    }
    for (const name of ['logo', 'logo-mark', 'logo-mono', 'logo-mark-mono']) {
        const res = await fetch(`${base}/${name}.svg`);
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.headers.get('content-type'), 'image/svg+xml');
        assert.match(await res.text(), /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 \d+ \d+"/);
    }
});
