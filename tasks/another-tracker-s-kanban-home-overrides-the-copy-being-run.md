# Another tracker's KANBAN_HOME overrides the copy being run

Running one checkout's copy of the tracker from a shell that a board started uses that board's tracker, not the copy's own folder. `main()` in `kanban.js` picks the tracker as `opts.home || process.env.KANBAN_HOME || __dirname`, and every session a board starts gets `KANBAN_HOME` set to that board's folder (`lib/sessions.js`, `exec` env). So in any shell that comes from a session (an agent's or orchestrator's Bash tool, a `!` command typed into the session, the dock's terminals), `node /other/repo/tools/kanban/kanban.js …` silently works on the first board.

## Seen
- kdnd-custom's orchestrator session created a second repository, `brigids3dforge-child`, with its own copy of the tracker in `tools/kanban`.
- The user ran `! node ~/github/brigids3dforge-child/tools/kanban/kanban.js serve --port 4478 --open` from the orchestrator's prompt. The board on 4478 showed kdnd-custom's tasks: the server process had `KANBAN_HOME=/home/steph/github/kdnd-custom/tools/kanban`.
- Nothing said which tracker it was serving. A write command (`add`, `move`, `rm`) from the same shell would have changed kdnd-custom's board instead. The orchestrator avoided that only by running `env -u KANBAN_HOME -u KANBAN_SESSION …` by hand.
- The pre-commit hook already clears `KANBAN_HOME` and `KANBAN_SESSION` for the same reason (the comment in `git-setup`), so the hazard is known for hooks but not for direct runs.

## Expected
A tracker copy run by its own path works on its own folder unless told otherwise with `--home`. If the environment points somewhere else, the command says so instead of silently using it.

## Possible fixes (pick in the design)
- Honour `KANBAN_HOME` only when it is the running script's own folder (`__dirname`), or when there is no other choice (for example the `bin/kanban` launcher on `PATH`); otherwise use `__dirname` and print a one-line note that `KANBAN_HOME` was ignored.
- Or: refuse with a clear error when `KANBAN_HOME` and `__dirname` are different trackers and `--home` was not given, naming both.
- In both cases `KANBAN_SESSION` / `KANBAN_ACTOR` from another tracker must not be used either (the session id means nothing on the other board).
- `serve` prints the tracker folder it serves, and the browser board shows the repository name (title or top bar), so a wrong board is obvious.

## Done when
- [ ] From a shell with another tracker's `KANBAN_HOME`, `KANBAN_SESSION` and `KANBAN_ACTOR` set, running a second copy by path (`board`, `add`, `serve`) uses the second copy's folder, or refuses with a message naming both folders, as the design chooses. It never changes the first board.
- [ ] Sessions, hooks and `bin/kanban` from inside a session still use their own board.
- [ ] `serve` prints the tracker folder, and the board shows which repository it is.
- [ ] Tests in `test/` cover the cases above.

## Notes
