'use strict';

// Settings for agent sessions: which terminal tools ("profiles") the board can launch, how to start them,
// and where task worktrees go. Built-in defaults are merged with kanban.config.json in the tracker's home,
// which is optional and meant to be committed. Prompts are templates in prompts/: the home's own copy of a
// prompt wins over the one shipped with the tool.
//
// A profile is only ever chosen by name. Commands and arguments come from this file, never from a request.

const fs = require('node:fs');
const path = require('node:path');
const { KanbanError } = require('./store');

const TOOL_PROMPTS = path.join(__dirname, '..', 'prompts');

const DEFAULTS = {
    defaultProfile: 'claude',
    worktrees: {
        dir: '../{{repo}}-worktrees', // relative to the repository root
        branch: 'kanban/{{task.id}}-{{task.slug}}',
        base: 'HEAD',
        setup: null,                   // a shell command run in a new worktree (npm install, copying .env, ...)
    },
    nudge: { cooldownMs: 30000, quietAfterTypingMs: 15000 },
    // The board's Changes view: the branch a task branch is compared with, and when a file's patch is too big
    // to send without being asked.
    review: { base: 'main', largeLines: 1500, largeBytes: 512 * 1024 },
    // The Usage view's cost estimate: per model, in currency per million tokens. A model id matches its own
    // entry, or else the longest entry it starts with (claude-opus-5-5-20270101 is priced as claude-opus-5-5).
    // cache_read, cache_write (5-minute) and cache_write_1h default to 0.1x, 1.25x and 2x input when left
    // out. fast multiplies everything for calls made in fast mode; long replaces the rates for calls whose
    // prompt (input, cache reads and writes) is over 100,000 tokens. A home's entry replaces the default one
    // whole; null removes it. Anthropic's list prices on 2026-12-18.
    usage: {
        currency: 'USD',
        prices: {
            'claude-fable-5-2': { input: 8, output: 40, cache_read: 0.2, cache_write: 10, cache_write_1h: 16, fast: 2 },
            'claude-mythos-5-2': { input: 8, output: 40, cache_read: 0.2, cache_write: 10, cache_write_1h: 16, fast: 2 },
            'claude-fable-5-1': { input: 10, output: 50, cache_read: 0.25, cache_write: 12.5, cache_write_1h: 20 },
            'claude-mythos-5-1': { input: 10, output: 50, cache_read: 0.25, cache_write: 12.5, cache_write_1h: 20 },
            'claude-fable-5': { input: 10, output: 50, cache_read: 1, cache_write: 12.5, cache_write_1h: 20 },
            'claude-mythos-5': { input: 10, output: 50, cache_read: 1, cache_write: 12.5, cache_write_1h: 20 },
            'claude-opus-5-5': { input: 4, output: 20, cache_read: 0.2, cache_write: 5, cache_write_1h: 8, fast: 2 },
            'claude-opus-5': { input: 5, output: 25, cache_read: 0.5, cache_write: 6.25, cache_write_1h: 10, fast: 2 },
            'claude-opus-4-8': { input: 5, output: 25, cache_read: 0.5, cache_write: 6.25, cache_write_1h: 10 },
            'claude-opus-4-7': { input: 5, output: 25, cache_read: 0.5, cache_write: 6.25, cache_write_1h: 10 },
            'claude-opus-4-6': { input: 5, output: 25, cache_read: 0.5, cache_write: 6.25, cache_write_1h: 10 },
            'claude-opus-4-5': { input: 5, output: 25, cache_read: 0.5, cache_write: 6.25, cache_write_1h: 10 },
            'claude-opus-4-1': { input: 15, output: 75, cache_read: 1.5, cache_write: 18.75, cache_write_1h: 30 },
            'claude-sonnet-5-5': { input: 2, output: 10, cache_read: 0.1, cache_write: 2.5, cache_write_1h: 4 },
            'claude-sonnet-5': { input: 2, output: 10, cache_read: 0.2, cache_write: 2.5, cache_write_1h: 4 },
            'claude-sonnet-4-6': { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75, cache_write_1h: 6 },
            'claude-sonnet-4-5': { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75, cache_write_1h: 6 },
            'claude-haiku-5-5': {
                input: 0.1, output: 0.5, cache_read: 0.01, cache_write: 0.125, cache_write_1h: 0.2,
                long: { input: 0.5, output: 2.5, cache_read: 0.05, cache_write: 0.625, cache_write_1h: 1 },
            },
            'claude-haiku-4-5': { input: 1, output: 5, cache_read: 0.1, cache_write: 1.25, cache_write_1h: 2 },
        },
    },
    profiles: {
        claude: {
            label: 'Claude Code',
            command: 'claude',
            args: ['--name', '{{session.name}}', '--add-dir', '{{home}}', '--settings', '{{claudeSettings}}',
                '--append-system-prompt', '{{system}}'],
            startArgs: ['--session-id', '{{toolSession}}'],
            resumeArgs: ['--resume', '{{toolSession}}'],
            prompt: 'argv',       // argv: last argument; type: typed in once started; none
            systemPrompt: 'argv', // argv: through args ({{system}}); prepend: put before the prompt; none
            hooks: 'claude',
            idle: 'hooks',        // hooks: the tool reports itself; quiet: judged by terminal output; none
            quietMs: 8000,
            waitingPatterns: ['Do you want to', 'trust this folder', 'Enter to confirm', '❯ \\d+\\. Yes'],
            nudge: '[kanban] You have new board events.',
        },
        codex: {
            label: 'Codex CLI',
            command: 'codex',
            args: [],
            prompt: 'argv',
            systemPrompt: 'prepend',
            idle: 'quiet',
            quietMs: 5000,
            waitingPatterns: ['\\(y/n\\)', 'Allow .*\\?', 'Approve', 'Press Enter'],
            nudge: 'You have new kanban events. Run `kanban inbox` and act on them.',
        },
        shell: {
            label: 'Shell',
            command: '{{env.SHELL}}',
            args: [],
            prompt: 'none',
            systemPrompt: 'none',
            idle: 'quiet',
            quietMs: 3000,
            waitingPatterns: ['\\(y/n\\)', '\\[y/N\\]', '\\[Y/n\\]', 'Continue\\?', 'Password:'],
            nudge: null,
        },
    },
};

const PROFILE_DEFAULTS = {
    args: [], startArgs: [], resumeArgs: null, env: {}, prompt: 'argv', systemPrompt: 'none',
    hooks: null, idle: 'quiet', quietMs: 5000, waitingPatterns: [], nudge: null, typeDelayMs: 1500,
};

function load(home) {
    const file = path.join(home, 'kanban.config.json');
    let own = {};
    if (fs.existsSync(file)) {
        try {
            own = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch (e) {
            throw new KanbanError(`${file} is not valid JSON: ${e.message}`);
        }
    }
    const profiles = {};
    for (const [name, p] of Object.entries({ ...DEFAULTS.profiles, ...(own.profiles || {}) })) {
        if (p === null) continue; // a home can switch a built-in profile off
        const merged = { ...PROFILE_DEFAULTS, ...(DEFAULTS.profiles[name] || {}), ...((own.profiles || {})[name] || {}), name };
        if (typeof merged.command !== 'string' || !Array.isArray(merged.args)) {
            throw new KanbanError(`Profile "${name}" in kanban.config.json needs a "command" string and an "args" list.`);
        }
        profiles[name] = merged;
    }
    return {
        defaultProfile: own.defaultProfile || DEFAULTS.defaultProfile,
        worktrees: { ...DEFAULTS.worktrees, ...(own.worktrees || {}) },
        nudge: { ...DEFAULTS.nudge, ...(own.nudge || {}) },
        review: { ...DEFAULTS.review, ...(own.review || {}) },
        usage: usageConfig(own.usage),
        profiles,
    };
}

function usageConfig(own = {}) {
    if (own.prices != null && (typeof own.prices !== 'object' || Array.isArray(own.prices))) {
        throw new KanbanError('"usage.prices" in kanban.config.json maps model ids to prices.');
    }
    const prices = {};
    for (const [model, p] of Object.entries({ ...DEFAULTS.usage.prices, ...(own.prices || {}) })) {
        if (p === null) continue;
        if (typeof p !== 'object' || !Number.isFinite(p.input) || !Number.isFinite(p.output)) {
            throw new KanbanError(`The price of "${model}" in kanban.config.json needs "input" and "output" numbers (per million tokens).`);
        }
        prices[model] = p;
    }
    return { currency: own.currency || DEFAULTS.usage.currency, prices };
}

function profile(config, name) {
    const p = config.profiles[name || config.defaultProfile];
    if (!p) throw new KanbanError(`No profile "${name}". Profiles are: ${Object.keys(config.profiles).join(', ')}.`, 404);
    return p;
}

function promptText(home, name) {
    for (const dir of [path.join(home, 'prompts'), TOOL_PROMPTS]) {
        const file = path.join(dir, `${name}.md`);
        if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
    }
    return '';
}

// Fills {{name}} and {{a.b}} from vars. Unknown placeholders are left as they are, so a stray pair of
// braces in a prompt survives.
function render(text, vars) {
    return String(text).replace(/\{\{\s*([\w.]+)\s*\}\}/g, (whole, key) => {
        let v = vars;
        for (const part of key.split('.')) v = v == null ? undefined : v[part];
        return v == null || typeof v === 'object' ? whole : String(v);
    });
}

module.exports = { load, profile, promptText, render, DEFAULTS };
