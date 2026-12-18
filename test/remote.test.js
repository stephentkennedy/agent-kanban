'use strict';

// Remote access: `serve --host 0.0.0.0` takes any Host header but wants the token, as a ?token= link once and a
// cookie after that, for pages, the API and the event stream. Bound to loopback (the default) nothing changes:
// no token, and a foreign Host header is refused.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { serve } = require('../lib/server');
const { tracker } = require('./helpers');

async function start(t, store, opts) {
    const log = console.log;
    console.log = () => {};
    const srv = serve(store, { port: 0, ...opts });
    await new Promise(r => srv.once('listening', r));
    console.log = log;
    t.after(() => new Promise(r => { srv.closeAllConnections?.(); srv.close(r); }));
    return srv.address().port;
}

// One request to 127.0.0.1 with the Host header and cookie given; the event stream is cut off after its headers.
function request(port, url, { host = `127.0.0.1:${port}`, cookie } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.get({ host: '127.0.0.1', port, path: url, headers: { Host: host, ...(cookie && { Cookie: cookie }) } }, res => {
            const out = { status: res.statusCode, headers: res.headers };
            if (res.headers['content-type'] === 'text/event-stream') {
                res.destroy();
                return resolve(out);
            }
            res.resume();
            res.on('end', () => resolve(out));
        });
        req.on('error', reject);
    });
}

test('bound beyond loopback, every path wants the token, from any host name', async t => {
    const { store } = tracker(t);
    const prev = process.env.KANBAN_TOKEN;
    process.env.KANBAN_TOKEN = 'sekret-token';
    t.after(() => { if (prev === undefined) delete process.env.KANBAN_TOKEN; else process.env.KANBAN_TOKEN = prev; });
    const port = await start(t, store, { host: '0.0.0.0' });
    const lan = { host: `192.168.1.20:${port}` };

    for (const url of ['/', '/api/board', '/api/events'])
        assert.strictEqual((await request(port, url, lan)).status, 401, `${url} without the token`);
    assert.strictEqual((await request(port, '/?token=wrong', lan)).status, 403);

    const login = await request(port, '/?token=sekret-token', lan);
    assert.strictEqual(login.status, 303);
    const cookie = login.headers['set-cookie'][0].split(';')[0];
    assert.match(login.headers['set-cookie'][0], /HttpOnly/);

    for (const url of ['/', '/api/board', '/api/events'])
        assert.strictEqual((await request(port, url, { ...lan, cookie })).status, 200, `${url} with the cookie`);
    assert.strictEqual((await request(port, '/api/board', { ...lan, cookie: 'kanban_token=nope' })).status, 401);
});

test('without KANBAN_TOKEN the token is made once into .kanban/token and kept', async t => {
    const { home, store } = tracker(t);
    const prev = process.env.KANBAN_TOKEN;
    delete process.env.KANBAN_TOKEN;
    t.after(() => { if (prev !== undefined) process.env.KANBAN_TOKEN = prev; });
    const port = await start(t, store, { host: '0.0.0.0' });
    const file = path.join(home, '.kanban', 'token');
    const token = fs.readFileSync(file, 'utf8').trim();
    assert.ok(token.length >= 24);
    assert.strictEqual((fs.statSync(file).mode & 0o077), 0, 'readable by its owner only');
    assert.strictEqual((await request(port, `/?token=${token}`)).status, 303);
    const again = await start(t, store, { host: '0.0.0.0' });
    assert.strictEqual(fs.readFileSync(file, 'utf8').trim(), token);
    assert.strictEqual((await request(again, `/?token=${token}`)).status, 303);
});

test('on loopback (the default) there is no token, and a foreign Host header is refused', async t => {
    const { store } = tracker(t);
    const port = await start(t, store);
    assert.strictEqual((await request(port, '/')).status, 200);
    assert.strictEqual((await request(port, '/api/board')).status, 200);
    assert.strictEqual((await request(port, '/api/events')).status, 200);
    assert.strictEqual((await request(port, '/api/board', { host: `evil.example:${port}` })).status, 403);
    assert.strictEqual((await request(port, '/api/events', { host: `evil.example:${port}` })).status, 403);
});
