'use strict';
// The design language guide quotes every design token: its tables must say what web/tokens.css says.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const guide = fs.readFileSync(path.join(root, 'docs', 'design-language.md'), 'utf8');
const css = fs.readFileSync(path.join(root, 'web', 'tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

// The declarations of the rule that starts with this text.
function tokens(start) {
    const at = css.indexOf(start);
    assert.notStrictEqual(at, -1, `web/tokens.css has no ${start}`);
    const from = at + start.length;
    const body = css.slice(from, css.indexOf('}', from));
    return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
}

const dark = tokens(':root {');
const light = tokens('@media (prefers-color-scheme: light) {\n    :root {');
const chrome = tokens('.chrome {');

function rows(markdown) {
    return Object.fromEntries([...markdown.matchAll(/^\| `(--[\w-]+)` \| (.+) \|$/gm)]
        .map(m => [m[1], m[2].split(' | ').map(cell => cell.replace(/^`|`$/g, ''))]));
}

const [, all] = guide.split('\n## All tokens\n');
const [themes, bar] = all.split('\n### In the top bar\n');

test('the guide lists every token with its light and dark values', () => {
    const listed = rows(themes);
    assert.deepStrictEqual(Object.keys(listed).sort(), Object.keys(dark).sort());
    for (const [name, [lightValue, darkValue]] of Object.entries(listed)) {
        assert.strictEqual(darkValue, dark[name], `${name}, dark`);
        assert.strictEqual(lightValue, light[name] ?? '–', `${name}, light`);
    }
});

test('the guide lists what the top bar re-points', () => {
    const listed = Object.fromEntries(Object.entries(rows(bar)).map(([name, [value]]) => [name, value]));
    assert.deepStrictEqual(listed, chrome);
});

test('the guide\'s images and links into the repo exist', () => {
    for (const [, link] of guide.matchAll(/\]\(((?!https?:|#)[^)]+)\)/g)) {
        if (/^\.\.\/LICENSE/.test(link)) continue; // added by a separate change
        assert.ok(fs.existsSync(path.join(root, 'docs', link)), link);
    }
});
