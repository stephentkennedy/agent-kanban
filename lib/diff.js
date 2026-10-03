'use strict';

// A task's changes, for review in the board: the task's branch against the base branch as a merge-base diff
// (what `git diff base...branch` shows), and, on request, the uncommitted changes in the worktree that has the
// branch checked out.
//
// Git runs through execFile with argument lists, never a shell, and asynchronously, so a big diff does not hold
// up the server's terminals and event stream. Nothing from a request reaches git as it came: the branch comes
// from the task's session record (or the configured branch name), the base from kanban.config.json, and a path
// is only accepted when git itself listed it among the changes.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { KanbanError, slugify } = require('./store');
const config = require('./config');

const ZERO = /^0+$/;
const MAX_LIST = 32 * 1024 * 1024;   // the file list of one diff
const MAX_PATCH = 8 * 1024 * 1024;   // one file's patch, even when asked for in full
const MAX_BLOB = 4 * 1024 * 1024;    // a file read for a comment's quoted lines
const MAX_COMMITS = 100;
const STATUS = { A: 'added', M: 'modified', T: 'modified', D: 'deleted', R: 'renamed', C: 'copied' };
const LIVE = s => s.status !== 'exited' && s.status !== 'lost';

// Settings and environment that would change git's output are pinned; optional locks are off, so reading a
// worktree an agent is working in never takes its index lock.
const GIT_FLAGS = ['-c', 'core.quotepath=false', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false',
    '-c', 'diff.relative=false'];
const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '-M', '--src-prefix=a/', '--dst-prefix=b/'];

function gitEnv() {
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_EXTERNAL_DIFF', 'GIT_PAGER']) delete env[k];
    return env;
}

// Resolves with git's output. A listed exit code other than 0 is not an error (`diff --no-index` exits 1 when
// the files differ); output beyond maxBuffer is refused rather than cut off.
function git(cwd, args, { allow = [0], maxBuffer = MAX_LIST, input } = {}) {
    return new Promise((resolve, reject) => {
        const child = execFile('git', [...GIT_FLAGS, ...args], { cwd, encoding: 'utf8', maxBuffer, env: gitEnv(), windowsHide: true },
            (err, stdout, stderr) => {
                if (!err) return resolve(stdout);
                if (err.code === 'ENOENT') return reject(new KanbanError('git is not installed.', 501));
                if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(new KanbanError('That diff is too large to show here.', 413));
                if (typeof err.code === 'number' && allow.includes(err.code)) return resolve(stdout);
                reject(new KanbanError(`git ${args[0]} failed: ${String(stderr || err.message).trim().split('\n')[0]}`, 500));
            });
        child.stdin.on('error', () => { /* git left without reading its input */ });
        child.stdin.end(input == null ? undefined : input);
    });
}

/* ---------- validation ---------- */

// git check-ref-format's rules, so a name can never be read as an option or a revision range.
const REF = /^(?!-)(?!.*\.\.)(?!.*@\{)(?!.*\/\/)(?!.*\/\.)(?!.*\.lock(?:\/|$))[^\x00-\x20\x7f~^:?*[\\]+(?<![./])$/;

function checkRef(name, what) {
    if (typeof name !== 'string' || name.length > 255 || !REF.test(name)) throw new KanbanError(`${what} "${name}" is not a valid branch name.`);
    return name;
}

// A path from a request. It is only ever looked up in a file list git produced, but it is checked first so
// nonsense is turned away plainly.
function checkPath(p) {
    if (typeof p !== 'string' || !p || p.length > 4096 || p.includes('\0')) throw new KanbanError('A file path is needed.');
    if (path.isAbsolute(p) || p.split(/[\\/]/).includes('..')) throw new KanbanError(`"${p}" is not a path inside the repository.`);
    return p;
}

function checkSource(s) {
    if (s == null || s === '') return 'committed';
    if (s !== 'committed' && s !== 'uncommitted') throw new KanbanError('source is "committed" or "uncommitted".');
    return s;
}

/* ---------- where the changes are ---------- */

async function repoRoot(dir) {
    try {
        return (await git(dir, ['rev-parse', '--show-toplevel'])).trim() || null;
    } catch {
        return null;
    }
}

async function commitOf(root, rev) {
    const out = await git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`], { allow: [0, 1, 128] });
    return out.trim() || null;
}

const branchExists = async (root, branch) => !!(await commitOf(root, `refs/heads/${branch}`));

// The task's branch: its newest session's (a live one first), or failing that the configured branch name,
// with any slug if the task has been renamed since.
async function findBranch(store, task, root, cfg) {
    const records = store.sessions({ task: task.id }).filter(s => s.branch).reverse();
    const ordered = [...records.filter(LIVE), ...records.filter(s => !LIVE(s))];
    for (const s of ordered) {
        if (REF.test(s.branch) && await branchExists(root, s.branch)) return { branch: s.branch, session: s };
    }
    const vars = slug => ({ repo: path.basename(root), task: { id: task.id, slug, title: task.title } });
    const named = config.render(cfg.worktrees.branch, vars(slugify(task.title)));
    if (REF.test(named) && await branchExists(root, named)) return { branch: named, session: ordered[0] || null };
    if (/\{\{\s*task\.slug\s*\}\}/.test(cfg.worktrees.branch) && !/\{\{\s*task\.title\s*\}\}/.test(cfg.worktrees.branch)) {
        const pattern = config.render(cfg.worktrees.branch, vars('*'));
        const out = await git(root, ['for-each-ref', '--format=%(refname)', '--', `refs/heads/${pattern}`]);
        const found = out.split('\n').filter(Boolean).map(r => r.slice('refs/heads/'.length)).filter(b => REF.test(b));
        if (found.length === 1) return { branch: found[0], session: ordered[0] || null };
    }
    return { branch: null, named, session: ordered[0] || null };
}

// The worktree that has the branch checked out, if any.
async function worktreeOf(root, branch) {
    const out = await git(root, ['worktree', 'list', '--porcelain']);
    let dir = null;
    for (const line of out.split('\n')) {
        if (line.startsWith('worktree ')) dir = line.slice(9);
        else if (line === `branch refs/heads/${branch}` && dir && fs.existsSync(dir)) return path.resolve(dir);
    }
    return null;
}

// Everything the diff of a task is computed from. Without a branch (or a base, or a repository) it says why in
// `reason` instead.
async function locate(store, ref) {
    const task = store.get(ref, { body: false });
    const out = { task: { id: task.id, title: task.title, status: task.status } };
    const root = await repoRoot(store.home);
    if (!root) return { ...out, reason: 'This tracker is not in a git repository, so there are no branches to compare.' };
    const cfg = config.load(store.home);
    const base = checkRef(cfg.review.base, 'The review base in kanban.config.json,');
    const found = await findBranch(store, task, root, cfg);
    const session = found.session ? { id: found.session.id, name: found.session.name, status: found.session.status } : null;
    Object.assign(out, { root, base, session });
    if (!found.branch) {
        return {
            ...out,
            reason: found.session
                ? `#${task.id} has no branch any more: ${found.session.branch || found.named} is gone.`
                : `#${task.id} has no branch yet. No agent has worked on it, and there is no branch ${found.named}.`,
        };
    }
    const [baseSha, head] = await Promise.all([commitOf(root, base), commitOf(root, `refs/heads/${found.branch}`)]);
    Object.assign(out, { branch: found.branch, head });
    if (!baseSha) return { ...out, reason: `The base branch ${base} does not exist. Set "review": { "base": "…" } in kanban.config.json.` };
    const mergeBase = (await git(root, ['merge-base', baseSha, head], { allow: [0, 1] })).trim();
    if (!mergeBase) return { ...out, reason: `${found.branch} has no history in common with ${base}.` };
    return { ...out, baseSha, mergeBase, worktree: await worktreeOf(root, found.branch), cfg };
}

/* ---------- file lists ---------- */

// Parses `git diff --raw --numstat -z --no-abbrev`: the raw records (modes, blobs, status, paths) come first,
// then the numstat records (line counts, '-' for binary) in the same order.
function parseList(out) {
    const tok = out.split('\0');
    const files = [];
    let i = 0;
    while (i < tok.length && tok[i].startsWith(':')) {
        const [oldMode, newMode, oldBlob, newBlob, code] = tok[i].slice(1).split(' ');
        const letter = code[0];
        const two = letter === 'R' || letter === 'C';
        const f = {
            path: two ? tok[i + 2] : tok[i + 1], oldPath: two ? tok[i + 1] : null, status: STATUS[letter] || 'modified',
            oldMode, newMode, oldBlob: ZERO.test(oldBlob) ? null : oldBlob, newBlob: ZERO.test(newBlob) ? null : newBlob,
            additions: 0, deletions: 0, binary: false,
        };
        if (letter === 'A') f.oldMode = null;
        if (letter === 'D') { f.newMode = null; f.oldPath = null; }
        files.push(f);
        i += two ? 3 : 2;
    }
    for (const f of files) {
        if (i >= tok.length) break;
        const [a, d, name] = tok[i].split('\t');
        f.binary = a === '-';
        f.additions = f.binary ? 0 : Number(a);
        f.deletions = f.binary ? 0 : Number(d);
        i += name === '' ? 3 : 1;
    }
    return files;
}

// Flags files whose patch is not sent unless asked for: many changed lines, or a big file.
async function flagLarge(root, files, cfg) {
    const blobs = [...new Set(files.flatMap(f => [f.oldBlob, f.newBlob]).filter(Boolean))];
    const sizes = new Map();
    if (blobs.length) {
        const out = await git(root, ['cat-file', '--batch-check=%(objectname) %(objectsize)'], { input: blobs.join('\n') + '\n' });
        for (const line of out.split('\n')) {
            const [sha, size] = line.split(' ');
            if (size && /^\d+$/.test(size)) sizes.set(sha, Number(size));
        }
    }
    for (const f of files) {
        if (f.size == null) f.size = sizes.get(f.newBlob) ?? sizes.get(f.oldBlob) ?? 0;
        f.large = !f.binary && (f.additions + f.deletions > cfg.review.largeLines || f.size > cfg.review.largeBytes);
    }
    return files;
}

// A commit range's files never change, so their list is kept for the patches that follow.
const listCache = new Map();
async function committedFiles(loc) {
    const key = `${loc.root}\0${loc.mergeBase}\0${loc.head}\0${loc.cfg.review.largeLines}\0${loc.cfg.review.largeBytes}`;
    if (listCache.has(key)) return listCache.get(key);
    const out = await git(loc.root, ['diff', '--raw', '--numstat', '-z', '--no-abbrev', ...DIFF_FLAGS, loc.mergeBase, loc.head]);
    const files = await flagLarge(loc.root, parseList(out), loc.cfg);
    for (const f of files) {
        f.source = 'committed';
        // The patch and "viewed" are tied to both sides, so a file is new again when either changes.
        f.version = `${f.oldBlob || ''}:${f.newBlob || ''}`;
    }
    listCache.set(key, files);
    if (listCache.size > 20) listCache.delete(listCache.keys().next().value);
    return files;
}

// What the worktree has that its last commit does not: staged and unstaged edits, and untracked files.
async function uncommittedFiles(loc) {
    const wt = loc.worktree;
    const [tracked, others] = await Promise.all([
        git(wt, ['diff', '--raw', '--numstat', '-z', '--no-abbrev', ...DIFF_FLAGS, 'HEAD']),
        git(wt, ['ls-files', '--others', '--exclude-standard', '-z']),
    ]);
    const files = parseList(tracked);
    for (const p of others.split('\0').filter(Boolean)) {
        const f = { path: p, oldPath: null, status: 'added', untracked: true, oldMode: null, newMode: null, oldBlob: null, newBlob: null, additions: 0, deletions: 0, binary: false };
        const file = worktreeFile(wt, p);
        if (file && file.stat.isFile() && file.stat.size <= loc.cfg.review.largeBytes) {
            const buf = await fs.promises.readFile(file.full);
            f.binary = buf.subarray(0, 8000).includes(0);
            if (!f.binary) f.additions = buf.length ? buf.toString('utf8').split('\n').length - (buf[buf.length - 1] === 10 ? 1 : 0) : 0;
        }
        f.size = file ? file.stat.size : 0;
        files.push(f);
    }
    await flagLarge(loc.root, files, loc.cfg);
    for (const f of files) {
        const file = f.status === 'deleted' ? null : worktreeFile(wt, f.path);
        if (file && f.size < file.stat.size) f.size = file.stat.size;
        if (file && !f.binary && file.stat.size > loc.cfg.review.largeBytes) f.large = true;
        f.source = 'uncommitted';
        // Changes when the file does, so "viewed" is forgotten for a file edited since.
        f.version = file ? hashOf(`${loc.head}:${file.stat.mtimeMs}:${file.stat.size}`) : `deleted:${f.oldBlob}`;
    }
    return files;
}

// A file in the worktree, by a path git listed, if it is really inside it. Symbolic links are not followed.
function worktreeFile(wt, p) {
    const full = path.resolve(wt, p);
    if (!full.startsWith(wt + path.sep)) return null;
    let stat;
    try {
        stat = fs.lstatSync(full);
        const dir = fs.realpathSync(path.dirname(full));
        const top = fs.realpathSync(wt);
        if (dir !== top && !dir.startsWith(top + path.sep)) return null;
    } catch {
        return null;
    }
    return { full, stat };
}

function hashOf(text) {
    return crypto.createHash('sha1').update(text).digest('hex');
}

/* ---------- the summary ---------- */

// The task's changes: the branch, its commits, and its changed files with their counts. uncommitted adds the
// worktree's own changes, listed apart.
async function summary(store, ref, { uncommitted = false } = {}) {
    const loc = await locate(store, ref);
    return summarise(loc, { uncommitted });
}

async function summarise(loc, { uncommitted = false } = {}) {
    const out = {
        task: loc.task, base: loc.base || null, branch: loc.branch || null, head: loc.head || null, mergeBase: loc.mergeBase || null,
        session: loc.session || null, worktree: loc.worktree || null, reason: loc.reason || null,
    };
    if (loc.reason) return { ...out, files: [], commits: [] };
    const [files, log, ahead, behind] = await Promise.all([
        committedFiles(loc),
        git(loc.root, ['log', '-z', `--max-count=${MAX_COMMITS}`, '--format=%H%x1f%aI%x1f%an%x1f%s', `${loc.mergeBase}..${loc.head}`]),
        git(loc.root, ['rev-list', '--count', `${loc.mergeBase}..${loc.head}`]),
        git(loc.root, ['rev-list', '--count', `${loc.mergeBase}..${loc.baseSha}`]),
    ]);
    out.commits = log.split('\0').filter(Boolean).map(l => {
        const [sha, at, author, subject] = l.replace(/^\n/, '').split('\x1f');
        return { sha, at, author, subject };
    });
    out.ahead = Number(ahead.trim());
    out.behind = Number(behind.trim());
    out.files = files.map(publicFile);
    out.additions = files.reduce((n, f) => n + f.additions, 0);
    out.deletions = files.reduce((n, f) => n + f.deletions, 0);
    if (uncommitted && loc.worktree) {
        const wt = await uncommittedFiles(loc);
        out.uncommitted = { files: wt.map(publicFile), additions: wt.reduce((n, f) => n + f.additions, 0), deletions: wt.reduce((n, f) => n + f.deletions, 0) };
    }
    return out;
}

function publicFile(f) {
    return {
        path: f.path, oldPath: f.oldPath, status: f.status, additions: f.additions, deletions: f.deletions, binary: f.binary,
        large: f.large, size: f.size, source: f.source, untracked: !!f.untracked, version: f.version,
        mode: f.oldMode && f.newMode && f.oldMode !== f.newMode ? [f.oldMode, f.newMode] : null,
    };
}

/* ---------- one file ---------- */

async function filesOf(loc, source) {
    if (source === 'committed') return committedFiles(loc);
    if (!loc.worktree) throw new KanbanError(`No worktree has ${loc.branch} checked out, so there are no uncommitted changes to show.`, 404);
    return uncommittedFiles(loc);
}

async function entryOf(loc, source, p) {
    checkPath(p);
    const entry = (await filesOf(loc, source)).find(f => f.path === p);
    if (!entry) throw new KanbanError(`${p} is not among the ${source} changes of ${loc.branch}.`, 404);
    return entry;
}

function needBranch(loc) {
    if (loc.reason) throw new KanbanError(loc.reason, 404);
}

// One file's patch, parsed into hunks. A binary file is only flagged; a large one is flagged unless full.
async function filePatch(store, ref, { path: p, source, full = false } = {}) {
    source = checkSource(source);
    const loc = await locate(store, ref);
    needBranch(loc);
    const entry = await entryOf(loc, source, p);
    const out = { path: entry.path, oldPath: entry.oldPath, status: entry.status, source, head: loc.head, version: entry.version };
    if (entry.binary) return { ...out, binary: true, hunks: [] };
    if (entry.large && !full) return { ...out, large: true, additions: entry.additions, deletions: entry.deletions, size: entry.size, hunks: [] };
    const paths = entry.oldPath ? [entry.oldPath, entry.path] : [entry.path];
    let text;
    if (source === 'committed') {
        text = await git(loc.root, ['diff', ...DIFF_FLAGS, loc.mergeBase, loc.head, '--', ...paths], { maxBuffer: MAX_PATCH });
    } else if (entry.untracked) {
        text = await git(loc.worktree, ['diff', '--no-index', ...DIFF_FLAGS, '--', '/dev/null', entry.path], { allow: [0, 1], maxBuffer: MAX_PATCH });
    } else {
        text = await git(loc.worktree, ['diff', ...DIFF_FLAGS, 'HEAD', '--', ...paths], { maxBuffer: MAX_PATCH });
    }
    const parsed = parsePatch(text);
    return { ...out, ...parsed };
}

// A unified diff of one file as hunks of lines: t is ' ', '-' or '+', o and n the old and new line numbers.
function parsePatch(text) {
    const hunks = [];
    let binary = false;
    let h = null, oldLeft = 0, newLeft = 0, o = 0, n = 0;
    for (const line of text.split('\n')) {
        if (h && (oldLeft > 0 || newLeft > 0)) {
            const t = line[0];
            if (t === ' ') { h.lines.push({ t, o: o++, n: n++, s: line.slice(1) }); oldLeft--; newLeft--; continue; }
            if (t === '-') { h.lines.push({ t, o: o++, s: line.slice(1) }); oldLeft--; continue; }
            if (t === '+') { h.lines.push({ t, n: n++, s: line.slice(1) }); newLeft--; continue; }
            if (t === '\\') { if (h.lines.length) h.lines[h.lines.length - 1].eof = true; continue; }
            // An empty line where a context line was due: some tools strip the trailing space.
            if (line === '') { h.lines.push({ t: ' ', o: o++, n: n++, s: '' }); oldLeft--; newLeft--; continue; }
        }
        if (h && line.startsWith('\\')) { if (h.lines.length) h.lines[h.lines.length - 1].eof = true; continue; }
        const m = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/);
        if (m) {
            h = { oldStart: Number(m[1]), oldLines: m[2] === undefined ? 1 : Number(m[2]), newStart: Number(m[3]), newLines: m[4] === undefined ? 1 : Number(m[4]), header: m[5], lines: [] };
            [o, n, oldLeft, newLeft] = [h.oldStart, h.newStart, h.oldLines, h.newLines];
            hunks.push(h);
        } else if (/^Binary files .* differ$/.test(line)) {
            binary = true;
        }
    }
    return { hunks, binary };
}

/* ---------- file contents, for quotes and outdated comments ---------- */

const blobCache = new Map();
async function blobLines(root, sha) {
    if (!sha) return [];
    if (blobCache.has(sha)) return blobCache.get(sha);
    const lines = splitLines(await git(root, ['cat-file', 'blob', sha], { maxBuffer: MAX_BLOB }));
    blobCache.set(sha, lines);
    if (blobCache.size > 50) blobCache.delete(blobCache.keys().next().value);
    return lines;
}

function splitLines(text) {
    if (!text) return [];
    const lines = text.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    return lines;
}

// The lines of one side of a changed file: 'old' is the base's version (or, uncommitted, the last commit's),
// 'new' the branch's (or the worktree's).
async function sideLines(loc, entry, side) {
    if (side === 'old') return blobLines(loc.root, entry.oldBlob);
    if (entry.source === 'committed') return blobLines(loc.root, entry.newBlob);
    if (entry.status === 'deleted') return [];
    const file = worktreeFile(loc.worktree, entry.path);
    if (!file || file.stat.size > MAX_BLOB) return [];
    if (file.stat.isSymbolicLink()) return [await fs.promises.readlink(file.full)];
    if (!file.stat.isFile()) return [];
    return splitLines(await fs.promises.readFile(file.full, 'utf8'));
}

module.exports = {
    summary, summarise, filePatch, locate, committedFiles, uncommittedFiles, entryOf, sideLines, needBranch,
    parseList, parsePatch, checkPath, checkRef, checkSource, git, REF,
};
