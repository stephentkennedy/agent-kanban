'use strict';

// Edits one value in a JSON text and leaves the rest of the text as it was: other keys, their order, the
// indentation, compact arrays and the final newline. A changed value replaces only its own text; a new key goes
// after the last one in its object, indented like its siblings; a removed key takes its comma with it.
//
// Paths are lists of object keys. Only objects are walked; arrays are values like any other.

class JsonEditError extends Error {}

// A syntax tree with offsets: { type, start, end } for every value, and for an object its members
// [{ key, start (of the key), value }].
function tree(text) {
    let i = 0;
    const ws = () => { while (i < text.length && /\s/.test(text[i])) i++; };
    const fail = what => { throw new JsonEditError(`${what} at offset ${i}`); };
    function string() {
        const start = i++;
        while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
        if (i >= text.length) fail('Unterminated string');
        i++;
        return { type: 'string', start, end: i, value: JSON.parse(text.slice(start, i)) };
    }
    function value() {
        ws();
        const start = i;
        const ch = text[i];
        if (ch === '{') {
            i++;
            const members = [];
            ws();
            if (text[i] === '}') return { type: 'object', start, end: ++i, members };
            for (;;) {
                ws();
                if (text[i] !== '"') fail('Expected a key');
                const key = string();
                ws();
                if (text[i++] !== ':') fail('Expected ":"');
                members.push({ key: key.value, start: key.start, value: value() });
                ws();
                if (text[i] === ',') { i++; continue; }
                if (text[i] === '}') return { type: 'object', start, end: ++i, members };
                fail('Expected "," or "}"');
            }
        }
        if (ch === '[') {
            i++;
            ws();
            if (text[i] === ']') return { type: 'array', start, end: ++i };
            for (;;) {
                value();
                ws();
                if (text[i] === ',') { i++; continue; }
                if (text[i] === ']') return { type: 'array', start, end: ++i };
                fail('Expected "," or "]"');
            }
        }
        if (ch === '"') return string();
        const m = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i, i + 64));
        if (!m) fail('Unexpected character');
        i += m[0].length;
        return { type: 'literal', start, end: i };
    }
    const root = value();
    ws();
    if (i < text.length) fail('Unexpected text after the value');
    return root;
}

// The whitespace a line starts with, for the line holding offset at.
function lineIndent(text, at) {
    const from = text.lastIndexOf('\n', at - 1) + 1;
    return /^[ \t]*/.exec(text.slice(from))[0];
}

// The file's own indentation step: that of its first indented line, or four spaces.
function indentUnit(text) {
    const m = /\n([ \t]+)\S/.exec(text);
    return m ? m[1] : '    ';
}

// value as JSON, its later lines indented to sit at `indent`.
function render(value, indent, unit) {
    return JSON.stringify(value, null, unit).replace(/\n/g, `\n${indent}`);
}

// Sets path to value. An object along the way that is missing is made.
function set(text, path, value) {
    if (!path.length) throw new JsonEditError('A setting needs a key.');
    if (!String(text).trim()) text = '{}\n';
    const unit = indentUnit(text);
    let node = tree(text);
    for (let depth = 0; ; depth++) {
        if (node.type !== 'object') throw new JsonEditError(`"${path.slice(0, depth).join('.')}" is not an object.`);
        const key = path[depth];
        const member = node.members.find(m => m.key === key);
        if (!member) {
            // The rest of the path becomes one new member here.
            let v = value;
            for (let k = path.length - 1; k > depth; k--) v = { [path[k]]: v };
            return insert(text, node, key, v, unit);
        }
        if (depth === path.length - 1) {
            const v = member.value;
            return text.slice(0, v.start) + render(value, lineIndent(text, member.start), unit) + text.slice(v.end);
        }
        node = member.value;
    }
}

function insert(text, obj, key, value, unit) {
    const last = obj.members[obj.members.length - 1];
    if (!last) {
        const indent = lineIndent(text, obj.start);
        const inner = indent + unit;
        return text.slice(0, obj.start) + `{\n${inner}${JSON.stringify(key)}: ${render(value, inner, unit)}\n${indent}}` + text.slice(obj.end);
    }
    // An object written on one line stays on one line.
    const multiline = text.slice(obj.start, obj.members[0].start).includes('\n');
    const indent = lineIndent(text, last.start);
    const member = `${JSON.stringify(key)}: ${multiline ? render(value, indent, unit) : JSON.stringify(value)}`;
    const at = last.value.end;
    return text.slice(0, at) + (multiline ? `,\n${indent}` : ', ') + member + text.slice(at);
}

// Removes path. Nothing happens when it is not there. An object left empty by it goes too.
function unset(text, path) {
    if (!String(text).trim()) return text;
    let node = tree(text);
    for (let depth = 0; depth < path.length; depth++) {
        if (node.type !== 'object') return text;
        const i = node.members.findIndex(m => m.key === path[depth]);
        if (i < 0) return text;
        if (depth < path.length - 1) { node = node.members[i].value; continue; }
        const { members } = node;
        if (members.length === 1) {
            if (depth > 0) return unset(text, path.slice(0, depth));
            return text.slice(0, node.start) + '{}' + text.slice(node.end);
        }
        // From the end of the member before (its comma and all) to this one's end; the first member instead goes up
        // to the start of the next.
        if (i > 0) return text.slice(0, members[i - 1].value.end) + text.slice(members[i].value.end);
        return text.slice(0, members[0].start) + text.slice(members[1].start);
    }
    return text;
}

module.exports = { set, unset, tree, JsonEditError };
