'use strict';

// Which tracker folder a command works on, and whether the environment's session and actor belong to it.
//
// A board sets KANBAN_HOME, KANBAN_SESSION and KANBAN_ACTOR for every session it starts, so any shell that
// comes from a session carries them. Running a different copy of the tracker by its path from such a shell
// must not silently work on that board: a KANBAN_HOME that is another tracker copy's own folder (it holds a
// kanban.js) is ignored, and the copy uses its own folder. A KANBAN_HOME that holds no tracker code (a scratch
// folder, or a board served with --home) is still honoured, and so is --home.

const fs = require('node:fs');
const path = require('node:path');

// The variables a board sets for its sessions. They describe that board only.
const SESSION_VARS = ['KANBAN_HOME', 'KANBAN_SESSION', 'KANBAN_ACTOR', 'KANBAN_TASK', 'KANBAN_WORKTREE'];

function real(dir) {
    const abs = path.resolve(dir);
    try { return fs.realpathSync(abs); } catch { return abs; }
}

const isTrackerCopy = dir => fs.existsSync(path.join(dir, 'kanban.js'));

// own: the folder of the kanban.js being run. flag: --home, if given.
// Returns { home, ignored, trustEnv }: ignored is the KANBAN_HOME that was passed over (or null), and trustEnv
// says whether KANBAN_SESSION and KANBAN_ACTOR may be used (they belong to the board KANBAN_HOME names).
function resolveHome({ own, flag, env = process.env }) {
    // Paths are compared by where they really lead, but used as given: tmux sockets are named after the path.
    const envHome = env.KANBAN_HOME ? path.resolve(env.KANBAN_HOME) : null;
    const foreign = !!envHome && real(envHome) !== real(own) && isTrackerCopy(envHome);
    const home = flag ? path.resolve(flag) : (envHome && !foreign ? envHome : own);
    const trustEnv = !envHome || real(home) === real(envHome);
    return { home, ignored: foreign && !flag ? envHome : null, trustEnv };
}

// Forgets another board's session variables, so this command and anything it starts (sessions, git) do not
// act for that board.
function clearSessionEnv(env = process.env) {
    for (const k of SESSION_VARS) delete env[k];
}

module.exports = { resolveHome, clearSessionEnv, SESSION_VARS };
