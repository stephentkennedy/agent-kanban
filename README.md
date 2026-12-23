<p align="center">
  <img src="web/logo.svg" alt="The D&amp;K&amp;D logo of stephkennedy.dev" width="220">
</p>

<h1 align="center">Kanban</h1>

<p align="center">
  A feature tracker that lives in your repo, and a board for the agents that work on it.
</p>

Each task is a markdown file in `tasks/`. You edit it however you like: in VS Code, from the CLI, or in the
browser board. From the same board you can start coding agents (Claude Code, Codex, or any terminal tool) on
tasks, each in its own git worktree, talk to them, and review what they changed.

![The board by day: five columns of cards, two of them ringed because their agents need you, and the orchestrator's chat in its tray](docs/screenshots/board-light.webp)

![The same board at night](docs/screenshots/board-dark.webp)

**Contents:** [Getting started](#getting-started) · [Tasks are files](#tasks-are-files) · [CLI](#cli) ·
[Columns](#columns) · [The browser board](#the-browser-board) ([Settings](#settings), [Flow](#flow),
[Usage](#usage), [Plan limits](#plan-limits), [Keyboard shortcuts](#keyboard-shortcuts)) ·
[Agents and terminals](#agents-and-terminals) ([Trays and pop-outs](#trays-and-pop-outs),
[Chat or terminal](#chat-or-terminal), [Reviewing changes](#reviewing-an-agents-changes),
[Events](#events), [Profiles](#profiles-and-prompts), [Security and remote access](#security)) ·
[In git](#in-git) · [Design](#design) · [Licence](#licence)

## Getting started

Each task's column, its place in that column, its priority, type, tags and history are stored in `kanban.db`, a
SQLite file beside `tasks/`. `kanban.db` is not committed. Its text form, `kanban.jsonl`, is (see
[In git](#in-git)).

The tracker itself has no dependencies. It needs Node 22.13 or later, for the built-in `node:sqlite`.
[Agents and terminals](#agents-and-terminals) need tmux 3.2 or later, and, for terminals in the browser,
`npm install` in this folder.

```sh
cd path/to/kanban
node kanban.js git-setup        # once per clone: the pre-commit hook and the merge driver
node kanban.js                  # the board, in the terminal
node kanban.js serve --open     # the board, in a browser at http://127.0.0.1:4477/
```

To track a project of your own, copy this folder, without its `.git`, into the project's repository
(`tools/kanban` is the usual place) and run the same commands there: the tasks and the board are kept in the copy,
and committed with the project.
`skill/kanban/` is a Claude Code skill that teaches an agent to use the board; copy it to `.claude/skills/kanban/`
in the project.

Run `npm link` once to get a `kanban` command that works from any directory. It always uses this
checkout's tracker.

## Tasks are files

```
tasks/
  _template.md                    new tasks start from this; {{title}} is filled in
  dark-mode-toggle.md
  bulk-buy-shows-wrong-cost.md
```

- **The title** is the file's first `# ` heading. Without one, the file name stands in for it. Renaming a
  task from the CLI or the board rewrites that heading.
- **Progress** is the file's task-list checkboxes, `- [ ]` and `- [x]`. The cards and `kanban list` show
  it as `2/4`. You can tick checkboxes in the board's preview, and doing so edits the file.
- **Everything else**, such as status, priority, type, tags and dates, is stored in the database.
  The files stay plain markdown, with no front matter.

Files starting with `_` or `.` are ignored.

### Editing files directly

Every command, and the running server, first reconciles `kanban.db` with `tasks/`:

| You do this in `tasks/`  | The tracker does this |
| --- | --- |
| Create `something.md`   | Adds it to the first column as a new task |
| Edit a file             | Picks up the new title and checkbox progress |
| Rename a file           | Keeps the task, its column and its history. It recognises the rename by identical content, or failing that by a title no other task shares. |
| Delete a file           | Marks the task *missing* and hides it without forgetting it. If the file comes back (for example after a `git checkout`), so does the task. `kanban prune` forgets missing tasks for good. |

The browser board updates live as files change and as the CLI makes changes. If a file changes while
you have unsaved edits to it in the board, the board asks whether to load the new version or keep yours.
It never silently overwrites either one.

## CLI

A task is named by its number (`12` or `#12`) or its file name, or by enough of the start of the file
name to be unambiguous (`kanban show dark`).

```sh
kanban                                   # every column
kanban list --tag ui --type bug          # one line each; --status --priority --search --all --json
kanban list --missing                    # also tasks whose files have gone
kanban show 12                           # metadata and the markdown; --json
kanban history 12                        # every change, renames included
kanban tags                              # tags in use, with counts; --json
kanban diff 12                           # the task branch's changed files; --uncommitted, --json
kanban diff 12 lib/store.js              # one file's diff
kanban usage                             # tokens and estimated cost by model, task and session; --json
kanban usage --task 12 --since 7d        # one task; --since today, 24h, 2026-12-01 (all by default)
kanban usage --plan                      # plan limits as /usage shows them: 5-hour and weekly percent, resets; --json

kanban add "Offline progress report" --type feature --tags engine,ui --priority high
kanban add "Bulk buy rounding" --body "Steps to reproduce..."   # --body replaces the template, and the
                                         # heading comes from the title, so don't start the body with one
kanban add "Dark mode toggle" --status todo --edit     # opens $VISUAL/$EDITOR on the new file
kanban edit 12
code "$(kanban path 12)"

kanban move 12 review                    # --top, or --at 3 for a place in the column
kanban start 12                          # from a queue column to the first "active" one; a task
                                         # already active or done stays put (use move for rework)
kanban done 12                           # to the first "done" column
kanban set 12 --priority urgent --type bug --tag +engine,-ui --title "Better name"
kanban archive 12                        # hidden from the board; `list --all` shows it
kanban unarchive 12
kanban rm 12                             # deletes the task and its file; --keep-file keeps the file

kanban sync                              # reconcile now and say what changed
kanban prune
kanban export --stage                    # what the pre-commit hook runs
kanban import                            # rebuild kanban.db from kanban.jsonl
kanban help
```

Priorities are `low`, `normal`, `high` and `urgent`. Types are `feature`, `bug`, `content`, `chore`
and `idea`.

## Columns

The default columns are Backlog, To do, In progress (limit 3), Review and Done. Each column has a
*kind*:

- `queue`: work not started yet.
- `active`: work under way. A task's `started_at` is set the first time it enters one.
- `done`: finished. `completed_at` is set while the task sits in a `done` column, and cleared if it
  moves out.

```sh
kanban columns                           # --json
kanban column add blocked --label Blocked --kind active --after doing --wip 2
kanban column set doing --wip 4 --label "Doing"
kanban column set blocked --rename waiting --position 2
kanban column rm waiting --to todo       # moves its tasks out first
```

What a work-in-progress limit does is set for the whole board, and kept in `kanban.jsonl` (so it is
shared and committed):

- **warn** (the default): going over a limit turns the column's count red on the board and prints a
  warning in the CLI. Nothing is refused.
- **block**: a column at its limit shows its count in amber, and a move or a new task into it is refused, by
  the board, `kanban move`, `start`, `done` and `add`, and by `kanban session spawn` for a task its agent could not then start. The
  board asks whether to put it there anyway; the CLI takes `--force` (and a forced `session spawn` moves
  the task into the column itself). An agent is told to ask rather than force, and the refusal reaches the
  orchestrator as a `task.wip_blocked` event. Removing a column moves its tasks to the column you choose
  whatever its limit.

```sh
kanban wip                               # says which
kanban wip block                         # or warn
kanban start 7 --force                   # past a full In progress
```

## The browser board

`kanban serve [--port 4477] [--open]` listens on 127.0.0.1 only, unless you pass `--host` (see
[Remote access](#remote-access)).

The top bar has the search, the **Filter** button, how many agents need you, the plan limits, the **Flow**,
**Usage** and **Settings** views, the list of sessions, **New task**, the keyboard shortcuts (**?**) and a light
that is lit while the board is live. Clicking the current view's button again goes back to the board.

- Drag cards between columns and within a column.
- **+ Add task** at the foot of a column adds a task there. **New task** adds one to the first column.
- Click a card to open it in the drawer. You can change status, priority, type and tags, and rename it from the
  title. **Preview** renders the markdown, and you can tick its checkboxes. **Edit** edits the file itself, and
  Ctrl+S saves. **[Changes](#reviewing-an-agents-changes)** and **[Agent](#agents-and-terminals)** are for the
  agent's work.
- Below the tabs, the drawer has the task's **Activity** (with a box to post a note to its agent), **History**,
  [**Timeline**](#flow) and [**Usage**](#usage), and buttons to archive or delete it.
- **Open file** runs `$KANBAN_OPEN` on the task file, for example `KANBAN_OPEN=code kanban serve`.
  Without it, the desktop's default handler opens the file.
- The search matches a task's number, title, file name and tags. **Filter** narrows the board by type, priority
  or tag, and shows archived tasks; the button counts the filters that are on, and **Clear all** turns them off.
  Clicking a tag on a card filters by it.
- `http://127.0.0.1:4477/#12` opens task 12 directly, and `#12/changes` opens it on its
  [Changes](#reviewing-an-agents-changes) tab (`#12/agent` on its Agent tab).
- The column header's ⇡ switches a column between your own order and **attention first**, which floats
  tasks whose agent needs you to the top: blocked on a question first, then finished, then crashed.
  In progress and Review start in attention order.

### Settings

**⚙ Settings** in the top bar (or `#settings`) swaps the board for its settings. Each section says whether
it is **shared** (the board's, saved in the tracker and committed) or kept in **this browser only**, and
every change is saved as it is made.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/settings-dark.webp">
  <img src="docs/screenshots/settings-light.webp" alt="The Settings view: a table of columns with their label, key, kind, WIP limit and sort, and whether a full column warns or blocks">
</picture>

- **Columns** (shared, `kanban.jsonl`): label, key, kind, WIP limit (blank for none), sort, and order (drag
  the grip, or ↑ ↓); add a column after another; remove one, choosing where its tasks go. These go through
  the same store methods as `kanban column add|set|rm`, so the rules and the error messages are the same.
  A new key renames the status everywhere (the board asks first). Below them, whether a full column only
  warns or blocks (see [Columns](#columns)).
- **Sessions** (shared, `kanban.config.json`): the default profile, the review base branch, the worktree
  setup command and the plan limit thresholds (`80, 95`, or `none`); blank means the default. Saving changes
  only that setting's text in the file, so other keys, their order, the indentation and compact arrays stay as
  they were. A file that is not valid JSON is shown
  with its error and never written over. The rest of the file, and the usage prices, are shown read-only;
  profiles' commands are only ever changed in the file.
- **Preferences** (this browser, localStorage): Chat or Terminal first, for sessions with a transcript and
  those without; which side the orchestrator tray is on, and whether it starts collapsed; the compact task
  header on the Agent tab; desktop notifications; the theme (system, light or dark); and **Reset layout**,
  which forgets the tray and drawer widths and brings back popped-out panes. A change applies at once, in
  popped-out windows too. These are the keys the panes themselves remember (`kanban.dock-side`,
  `kanban.view.transcript`, ...), so using the panes changes them as before.

The same settings from a terminal:

```sh
kanban config                            # the file's path and every setting in effect
kanban config get review.base
kanban config set review.base develop    # a JSON value, or else text
kanban config set worktrees.setup "npm ci"
kanban config unset worktrees.setup      # back to the default
```

### Flow

**Flow** in the top bar (or `#flow`) swaps the board for a view of how work moves across it, filtered by
period, type and tag:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/flow-dark.webp">
  <img src="docs/screenshots/flow-light.webp" alt="The Flow view: tiles for tasks done, cycle and lead time, a cumulative flow chart, cycle times and weekly throughput">
</picture>

- **Cumulative flow**: how many tasks sat in each column at the end of each day.
- **Cycle time** (from the first active column to done) and **lead time** (from creation to done) of
  each task done in the period, with the median and 85th percentile.
- **Throughput**: tasks done each week.
- **Stuck**: tasks that have sat in an active column longer than 85% of the finished stays there (or
  3 days, until a column has 5 finished stays to go on). A table shows how long every task not yet done
  has spent in each column.
- **Work in progress** against each column's limit, now and at its peak, and how many days it was over.

A task reopened from done counts from its first start to its last finish. A task that went straight from
a queue to done has a lead time but no cycle time. Everything is computed from task history, the record
`kanban history` prints, which `kanban.jsonl` keeps, so it covers tasks from before the view existed.

A task's drawer has a **Timeline**: its time in each column as a strip, then its moves, field changes,
agent sessions, claims, notes and reviews in order. Sessions and messages come from events, which are
kept for two weeks once every session has read them.

Endpoints: `GET /api/flow?days=30|all&tag=…&type=…&tz=<minutes, as getTimezoneOffset gives it>` and
`GET /api/tasks/:id/timeline`.

### Usage

**Usage** in the top bar (or `#usage`) swaps the board for how many tokens the agents used and an estimate of
what they cost, for today, the last 7 or 30 days, or all time:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/usage-dark.webp">
  <img src="docs/screenshots/usage-light.webp" alt="The Usage view: the plan limits panel with its two windows and their charts, then tiles and a chart of estimated cost by model">
</picture>

- **Totals**: estimated cost, tokens and calls, output, the prompt and how much of it was read from cache,
  cache writes, and the orchestrator's share.
- **Over time**: cost or tokens each hour (a period of two days or less) or day, stacked by model. A model
  keeps its color whatever the period: models take the chart colors in the order they were first used.
- **By task** (every session on the task together, the orchestrator on its own row), **by model** (and which
  price it was costed at), and **by session**, the costliest first. A row opens its task.

A task's drawer has a **Usage** section for review: what its sessions used and cost, per session and model,
with the total in its heading even when it is closed. `kanban usage` prints the same numbers, and
`kanban usage --json` is the report the view draws.

The numbers come from each session's Claude Code transcript, its subagents' transcripts included
(`<session>/subagents/agent-*.jsonl`). Claude Code writes an API call as a line per content block, each with
the whole call's usage, so a call is counted once, with its last line's usage. What has been read of each file
is kept in `kanban.db` as hourly totals per model, so a refresh reads only what a transcript gained since
(at most every two seconds, however many pages ask), and a session whose transcript has gone (Claude Code
cleans up old ones) keeps the totals last read, marked ◌. A tool without a transcript (codex, shell) shows
no usage.

**Cost is an estimate**, worked out when asked from a price table, so changing a price changes past estimates
too. It is not what was billed: a subscription is not billed per token at all, and the table does not know
about discounts, batch or regional pricing, or web search fees. There are no network calls. The defaults
are Anthropic's list prices (USD per million tokens, from December 2026) for current Claude models, in
`lib/config.js`; `kanban.config.json` replaces an entry, adds one, or removes one with `null`:

```json
{
  "usage": {
    "currency": "USD",
    "prices": {
      "claude-opus-5-5":  { "input": 4, "output": 20, "cache_read": 0.2, "cache_write": 5, "cache_write_1h": 8, "fast": 2 },
      "claude-haiku-5-5": { "input": 0.1, "output": 0.5, "cache_read": 0.01, "cache_write": 0.125, "cache_write_1h": 0.2,
                            "long": { "input": 0.5, "output": 2.5, "cache_read": 0.05, "cache_write": 0.625, "cache_write_1h": 1 } },
      "my-model": { "input": 1, "output": 5 }
    }
  }
}
```

- `input`, `output`: per million tokens, required. `cache_read`, `cache_write` (the five-minute cache) and
  `cache_write_1h` default to 0.1×, 1.25× and 2× `input`. The transcript says which cache each write went to.
- `fast` multiplies the whole call's cost for calls made in fast mode; `long` replaces rates for calls whose
  prompt (input, cache reads and writes) is over 100,000 tokens.
- A model id matches its own entry, or the longest entry it starts with at a `-`, `.`, `@`, `:`, `[` or
  `_` (`claude-opus-5-5-20270101` is costed as `claude-opus-5-5`); a provider prefix
  (`us.anthropic.claude-…`) is looked past. A model with no entry is counted, flagged, and left out of
  the cost. A newer model without an entry of its own can match an older one this way (`claude-opus-5-6` is
  costed as `claude-opus-5`); the **By model** table says which price was used, and an entry of its own fixes it.

| Model | Input | Output | Cache read | Cache write (5 min) | Cache write (1 h) | Notes |
|---|---|---|---|---|---|---|
| claude-fable-5-2, claude-mythos-5-2 | 8 | 40 | 0.20 | 10 | 16 | fast ×2 |
| claude-fable-5-1, claude-mythos-5-1 | 10 | 50 | 0.25 | 12.50 | 20 | |
| claude-fable-5, claude-mythos-5 | 10 | 50 | 1 | 12.50 | 20 | |
| claude-opus-5-5 | 4 | 20 | 0.20 | 5 | 8 | fast ×2 |
| claude-opus-5 | 5 | 25 | 0.50 | 6.25 | 10 | fast ×2 |
| claude-opus-4-8, 4-7, 4-6, 4-5 | 5 | 25 | 0.50 | 6.25 | 10 | |
| claude-opus-4-1 | 15 | 75 | 1.50 | 18.75 | 30 | |
| claude-sonnet-5-5 | 2 | 10 | 0.10 | 2.50 | 4 | |
| claude-sonnet-5 | 2 | 10 | 0.20 | 2.50 | 4 | |
| claude-sonnet-4-6, 4-5 | 3 | 15 | 0.30 | 3.75 | 6 | |
| claude-haiku-5-5 | 0.10 | 0.50 | 0.01 | 0.125 | 0.20 | over 100k prompt: 0.50 / 2.50 / 0.05 / 0.625 / 1 |
| claude-haiku-4-5 | 1 | 5 | 0.10 | 1.25 | 2 | |

Endpoints: `GET /api/usage?since=today|7d|30d|24h|all|<date>&tz=<minutes>` and `GET /api/tasks/:id/usage`
(all time unless `since`), both returning `{ period, currency, estimate, totals, orchestrator, models,
model_order, tasks, sessions, series, unpriced }`. Each total has `calls`, `input`, `output`, `cache_read`,
`cache_write` (of which `cache_write_1h`), `tokens` (all four kinds), `cost` and `unpriced` (tokens without
a price).

### Plan limits

On a Claude subscription (Pro, Max, Ultra) what runs out is the plan's **5-hour** and **weekly** windows, the
numbers Claude Code's `/usage` shows. The top of the Usage view has a **Plan limits** panel: a bar per window
(and the spend limit, behind a Claude apps gateway that sets one) with the percent used, when it resets, and
when and from which session it was read; a chart of each window over the last day (5-hour) or 8 days
(weekly), resets marked, with the 5-hour window's projection at the last hour's burn rate (when it would reach
100%, or where it will stand at the reset); and each session's latest reading (model, context, Claude Code's
own session cost). The top bar shows both percentages, coloured past the thresholds; a click opens the panel.
`kanban usage --plan` prints the same, `--json` the report (`GET /api/usage/plan`).

Where the numbers come from: Claude Code hands a **status line** command `rate_limits` on stdin, the only
documented source. Sessions the board starts (and resumes) get `statusLine` in their `--settings` file:
`kanban hook statusline`, which records the reading in `kanban.db` (each session's latest, and a history per
window: a row when a value changes, and every 15 minutes while it holds; five weeks are kept), then prints a
line. Claude Code gives the limits only on a claude.ai subscription and after a session's first answer, and
drops a window once it resets; the panel says so when there is no reading, no subscription, a reading over 30
minutes old (use elsewhere, on claude.ai or in sessions the board did not start, is not counted until a board
session reads again), or a window that has reset since. The limits belong to the account, so the newest reading
from any session, the orchestrator's included, is where it stands. The board never calls the endpoint behind
`/usage` and never reads Claude's credentials.

**Your own status line still shows**: the board's `--settings` outranks your user and project settings, so in
a board session `kanban hook statusline` looks up the status line you would otherwise have
(`.claude/settings.local.json`, then `.claude/settings.json` in the session's project folder, then
`~/.claude/settings.json` or `$CLAUDE_CONFIG_DIR/settings.json`), runs it with the same input while it records,
and prints its output; its `padding` and `refreshInterval` are carried over when the session starts. Without
one, or if yours fails, it prints its own: `t3-claude #3 · Opus · ctx 8% · 5h 23% ↻14:00 · week 41% ↻Thu 09:00`.
A status line in managed settings outranks the board's, and then nothing is recorded.

**Thresholds** (`usage.planThresholds`, default `[80, 95]`, `[]` for none): when a window reaches one, the
board raises a `usage.limit` event, once per window per threshold (one event naming the highest when a reading
jumps past several; again in the next window). The orchestrator is subscribed to `usage.` and treats it as
something to act on: it holds off starting agents and tells the user.

### Keyboard shortcuts

**?** (or the button in the top bar) lists every shortcut, with the keys as your platform names them:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/shortcuts-dark.webp">
  <img src="docs/screenshots/shortcuts-light.webp" alt="The keyboard shortcuts dialog, grouped by where each key works">
</picture>

| Where | Keys | |
| --- | --- | --- |
| Anywhere | `?` | Show the shortcuts |
| | `` Ctrl+` `` | Show or hide the orchestrator |
| Board | `/` | Search tasks |
| | `n` | New task |
| | `Enter` | Open the focused card; in a column's new task field, add the task |
| | `Esc` | Close the filter panel, or stop adding a task |
| Task drawer | `Esc` | Close the task; in the title field, put the title back |
| | `Enter` | In the title field, rename the task |
| Edit tab | Ctrl+S | Save the markdown |
| | `Esc` | Leave the editor |
| Changes tab | Ctrl+Enter | Add the comment to the review, or save your edit |
| | `Esc` | Drop a new comment, while it is empty |
| | Shift+click | Comment on a range of lines |
| Chat | `Enter` | Send |
| | Shift+Enter | Start a new line |
| Settings | `Enter` | Save the field, or add the new column |
| | `Esc` | Put the field back as it was |

On a Mac, Ctrl+S and Ctrl+Enter are Cmd+S and Cmd+Enter. A terminal with the focus gets every key except
`` Ctrl+` ``. In a [popped-out window](#trays-and-pop-outs), which has no board, `/`, `n` and the `Esc` that closes the
task or leaves the editor do nothing.

## Agents and terminals

The board can run agents, each in a terminal you can watch and type into from the browser. Claude Code is
the default; any terminal tool can be added as a profile.

```sh
sudo apt install tmux          # or brew install tmux; 3.2 or later
npm install                    # in this folder: terminals in the browser (ws, node-pty, xterm.js)
node kanban.js serve --open
```

- **The orchestrator** runs in a tray beside the board (`` Ctrl+` `` shows or hides it). It is an agent with
  the whole board in view. It starts agents on tasks (`kanban session spawn <n>`), answers them, and asks
  you when something is yours to decide. It works in the main checkout.
- **Task agents** start from a task's **Agent** tab, or from the orchestrator. Each gets a git worktree
  of its own, beside the repository (`../<repo>-worktrees/<n>-<slug>`), on a branch of its own
  (`kanban/<n>-<slug>`). The tracker's `tasks/` and `kanban.jsonl` are left out of the worktree (sparse
  checkout), so the only task file an agent can edit is the real one. Merging a branch is your call, or
  the orchestrator's with your approval.
- **Start, Resume, Nudge, Stop.** Both panes have the same buttons. Nudge types a reminder to check the inbox;
  Stop ends the session and keeps its worktree and branch; Resume picks the conversation up again.
- **Who is working on what.** A task shows its agent's state on its card: Starting, Working, Idle,
  Needs input, Stopped (or Exited, with the code, when it failed) or Lost. History and Activity say who made every change: `user` (the board), `cli`, `file` (an
  edit to the task file nobody announced), `git`, or `agent:<session>`. A task an agent holds is
  *claimed*; `kanban claim` / `release` do it by hand.
- **When you change a task an agent holds**, the card says *changed* until the agent has read it, and the
  agent is told (`task.user_changed`).
- **Needs you.** The top bar counts agents that need you, and **Sessions** lists every session. The page title shows
  the count too, and an agent that asks a question pops up a notice (and, if you allow it, a desktop
  notification).

Sessions run in tmux on a server of their own (`tmux -L kanban-<hash>`), so they keep running when the
board's server stops. `kanban session attach <name>` opens one in your terminal.

### Trays and pop-outs

The orchestrator tray sits on the left or right (⇄ swaps it); drag its inner edge to resize it, or collapse it
to a rail that still shows its state. An open task's drawer sits beside it, so both stay in view; on a narrow
window they lie over the board instead. On the Agent tab the task's details fold into a one-line header (⌄ shows
them), so the terminal gets the height.

⧉ pops either tray out into a window of its own (`/?pane=orchestrator`, `/?pane=task&task=<n>`) while the board
shows where it went; ⇲, in that window or on the board, docks it again, as does closing the window. A window you
opened at one of those addresses yourself, which the browser will not let the board close, turns into a short
note instead (with nothing of the pane left running in it) and a button that pops the pane out again. Sizes,
side and what is popped out are remembered in the browser.

### Chat or terminal

The orchestrator tray and a task's Agent tab show their session either as a chat or as its terminal (the Chat |
Terminal switch in the pane's header; the choice is remembered, and Chat is the default for tools that keep a
transcript).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/chat-dark.webp">
  <img src="docs/screenshots/chat-light.webp" alt="A task open on its Agent tab, showing the session as a chat: prompts, tool calls on one line each, answers, and a banner saying the agent is waiting for permission">
</picture>

The chat is the conversation read from the session's transcript: your prompts, the agent's answers as markdown,
each tool call on one line (click it for its input and result), and the board's events as the hooks delivered
them. It follows new messages as they are written, unless you have scrolled up (a pill says how many are new),
and loads earlier ones as you scroll back. The box at the bottom types into the session, as `kanban session
send` does. A permission prompt needs keys, so while the session waits on one the chat says so and offers the
terminal.

### Transcripts

What a session said is read from the tool's own transcript rather than its screen. Claude Code keeps each
conversation as JSONL under `~/.claude/projects/` (`CLAUDE_CONFIG_DIR` if set); the session's hooks record
where (a `/clear` starts a new file, and both are kept in order), and before they have run it is found
from the session's Claude session id and folder. The tracker keeps no copy: the file is read on demand,
so a transcript that `~/.claude` cleanup removes is gone.

```sh
kanban session log t12-claude              # the last 30 messages: prompts, answers, a line per tool call
kanban session log t12-claude --since 140  # what came after message 140 (--all for everything)
kanban session log t12-claude --follow     # keep printing; a tool call once its result is in
kanban session log t12-claude --json       # the normalised messages, with token usage
```

Each message is `{ seq, at, role, text, kind?, tool?, usage?, sidechain? }`: `role` is `user`,
`assistant`, `tool` (one message per call: `tool.name`, `tool.input` in a few words, `tool.result` once it
is in, `tool.error`, `tool.pending`) or `system` (`kind` says which: `hook` for board events the hooks
delivered, `command` for a slash command, `compact` and `compact_summary` for a compaction, `clear` between
conversations, `error`, `meta`, `recap`, `info`). `usage` (`model`, `input`, `output`, `cache_read`,
`cache_write` tokens) is on the first message of each API call. Compaction shows its marker and summary;
the messages before it stay. A subagent's work is the one tool call that started it (older Claude Code
versions wrote it inline as a sidechain: `--sidechains` shows it). A tool without a transcript (codex,
shell) shows its terminal's scrollback as one message.

`GET /api/sessions/<id>/transcript?since=<seq>&before=<seq>&last=<n>` returns `{ session, source, paths,
messages, first, last, next }`; `source` is `claude`, `terminal` or `none`. `first` is the oldest seq there
is, so a reader paging back with `before` knows when it has reached the start; `detail=1` adds
`tool.detail` (`{ input, result }`: the input as indented JSON, and longer results) for a reader that
expands a call. `next` is the seq to ask from next time: it stays
before a tool call still waiting for its result, so the call comes again, complete (replace messages by
seq). While a page listens to `/api/events`, a live session's transcript growing is announced as
`event: transcript` with `{ session, last, next }`.

### Reviewing an agent's changes

A task's **Changes** tab shows what its branch changes, without switching worktrees: the branch against the
review base as a merge-base diff (what `git diff main...kanban/12-…` shows). Cards in Review, and cards whose
agent has a branch, have a **Changes** button that opens it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/changes-dark.webp">
  <img src="docs/screenshots/changes-light.webp" alt="The Changes tab: the branch compared with main, its files, a unified diff with a comment being written on a line, and the review box">
</picture>

- **The branch** is the one in the task's latest session record (a running session first), so it works after
  the session has ended. With no session record, it is the configured branch name (`kanban/<id>-<slug>`, any
  slug if the task has been renamed). Without a branch, the tab says so.
- **The file list** gives each file's status (added, modified, deleted, renamed), its added and removed lines,
  and how many comments it has. A file's diff is fetched when it comes into view. Binary files, and files with
  more than `largeLines` changed lines or larger than `largeBytes`, are flagged rather than shown; a large one
  loads on request. New files are shown whole.
- **Unified or Split**, remembered in the browser. New and deleted files are always shown one-sided.
- **Uncommitted** adds the changes in the worktree that has the branch checked out (staged, unstaged and
  untracked files), listed apart from the commits.
- **Reload** loads the branch again. When the agent finishes a turn, the tab offers it rather than changing the
  diff under you.
- **Viewed** collapses a file, and is remembered in the browser per task and per version of the file: a file
  that changes since is shown again.
- **Comments.** Click a line (its number or its text) to comment on it; Shift-click another line, or select text
  across lines, for a range. On a removed line the comment is on the old file. Comments collect into a pending
  review, kept on the server, and can be edited or deleted until it is sent.
- **Send review** sends the review, with the optional overall comment, to the task's running agent as one
  message (`message.sent`), so it reaches the agent like any other message. Each comment gives `file:line` on the
  branch (or `file, removed line n`), the quoted lines and the comment. It is also in the task's Activity.
- **No agent running?** The review is kept on the task as a note (`message.posted`). Resuming the agent delivers
  it from its inbox; for a new agent, **Send to agent** on the kept review sends it.
- **Earlier comments** are shown in the diff after a reload. A comment whose lines have changed since is marked
  **Outdated** and shown with the lines it quoted. The quoted lines are read from git when the comment is made.

The base and the size limits are set in `kanban.config.json` (defaults shown):

```json
{ "review": { "base": "main", "largeLines": 1500, "largeBytes": 524288 } }
```

Git runs asynchronously (`execFile`, argument lists, no shell), so a big diff does not hold up the board's
terminals. A path in a request is used only if git listed it among the branch's changes, and branch names are
checked against git's rules for ref names. Reviews are runtime state, like sessions: they live in `kanban.db`
(the `reviews` and `review_comments` tables), not in `kanban.jsonl`.

Endpoints, for scripts: `GET /api/tasks/:id/changes[?uncommitted=1]` (the summary, with the task's reviews),
`GET /api/tasks/:id/changes/file?path=…&source=committed|uncommitted[&full=1]`, `GET /api/tasks/:id/reviews`,
`POST /api/tasks/:id/review/comments` (`path`, `source`, `side` `new`/`old`, `line`, `end_line`, `body`),
`PATCH` and `DELETE /api/tasks/:id/review/comments/:comment`, `DELETE /api/tasks/:id/review` (discard),
`POST /api/tasks/:id/review/send` (`body`: the overall comment) and `POST /api/tasks/:id/reviews/:review/send`
(a kept review, to the running agent).

### Events

Every change is an event. `kanban events --follow` prints them as they happen.

- **Tasks:** `task.created`, `task.moved`, `task.reordered`, `task.updated`, `task.body_changed`, `task.claimed`,
  `task.released`, `task.user_changed`, `task.wip_blocked` (refused by a full column), `task.deleted`,
  `task.missing` and `task.restored` (its file went, or came back).
- **The board:** `column.changed`, `board.settings_changed`, `board.config_changed` and `board.imported`.
- **Sessions:** `session.started`, `session.busy`, `session.idle`, `session.waiting`, `session.exited` and
  `session.lost`.
- **Messages:** `message.posted` (a note on a task) and `message.sent` (to one session).
- **Plan limits:** `usage.limit` (a window reached a [threshold](#plan-limits)).

A session subscribes to a task or to the whole board, optionally to some types only, and reads its
**inbox**: what is new since it last looked, minus its own doings. A task agent follows its task; the
orchestrator follows the board (moves, claims, sessions, messages and plan limits, not every edit).

```sh
kanban inbox [--peek] [--wait 30]          # inside a session: what is new
kanban subscribe board --types task.moved,message.
kanban post 12 "Rebased on main; tests pass"   # a note on #12: its agent, the orchestrator, the board
kanban send orchestrator "Need a decision on the API shape"
kanban session log t12-claude              # what an agent said (see Transcripts)
kanban session peek t12-claude             # what is on its screen: a permission prompt, a menu
```

How events reach an agent: Claude Code sessions get hooks (`kanban hook …`) that add new events to its
context after a tool call or with your next prompt, and keep it going when it would stop with something
to act on. An idle agent with something to act on (a message, a change by you; for the orchestrator, an
agent going idle or needing input) gets a short nudge typed into its terminal. Tools without hooks are
judged by their screen: quiet for a few seconds means idle, or waiting when the last lines look like a
question.

### Profiles and prompts

`kanban.config.json` in the tracker's folder (optional, committed) adds profiles or changes the built-in
`claude`, `codex` and `shell`:

```json
{
  "defaultProfile": "claude",
  "worktrees": { "dir": "../{{repo}}-worktrees", "branch": "kanban/{{task.id}}-{{task.slug}}", "setup": "npm ci" },
  "nudge": { "cooldownMs": 30000, "quietAfterTypingMs": 15000 },
  "review": { "base": "main" },
  "profiles": {
    "claude": { "args": ["--permission-mode", "acceptEdits", "--name", "{{session.name}}", "--add-dir", "{{home}}",
                         "--settings", "{{claudeSettings}}", "--append-system-prompt", "{{system}}"] },
    "aider": {
      "label": "Aider", "command": "aider", "args": ["--no-auto-commits"],
      "prompt": "type", "systemPrompt": "prepend", "idle": "quiet", "quietMs": 5000,
      "waitingPatterns": ["\\(Y\\)es/\\(N\\)o"], "nudge": "Run `kanban inbox` and act on what is new."
    }
  }
}
```

A profile's `prompt` is how the first prompt is given: `argv` (the last argument), `type` (typed in once
the tool is up) or `none`. `systemPrompt` is `argv` (through `{{system}}` in `args`), `prepend` or `none`.
`idle` is `hooks` (Claude Code reports its own state), `quiet` or `none`. `startArgs` are added on a first
start and `resumeArgs` on a resume. The prompts are `prompts/protocol.md` (the rules every session gets),
`prompts/orchestrator.md` and `prompts/task.md`; a copy in the tracker's own `prompts/` folder wins.
Placeholders include `{{task.id}}`, `{{task.title}}`, `{{task.path}}`, `{{worktree}}`, `{{branch}}`,
`{{session.name}}`, `{{home}}` and `{{repoRoot}}`.

Claude Code asks whether to trust each new worktree the first time an agent starts in it; answer in the
agent's terminal. By default it also asks before running commands; the session shows **Needs input**
until you (or the orchestrator) answer. Add `--permission-mode acceptEdits`, or your own allow-list, to
the profile's `args` to be asked less.

### Security

By default the board's server listens on 127.0.0.1 only and refuses requests whose Host header is not local (DNS
rebinding). It always refuses writes and terminal connections from other origins, and accepts only JSON bodies. A
request names a profile; the command it runs comes from `kanban.config.json`. The Settings view can change
only `defaultProfile`, `review.base`, `worktrees.setup` (a command, run in new worktrees) and
`usage.planThresholds` there. Anyone who can reach the port can still drive the board and its terminals, as
anyone at the machine could.

### Remote access

`kanban serve --host 0.0.0.0` (or `KANBAN_HOST=0.0.0.0`) listens on every interface. Bound
beyond loopback, the server accepts any Host header but requires a token: open the `?token=…` URL it prints once,
and a cookie carries the token after that, for pages, the API, events and terminals. The token comes from
`KANBAN_TOKEN` or is generated into `.kanban/token` (ignored by git); delete that file to issue a new one.
Whoever has the token can type into the board's terminals, so treat it as a password.

It is plain HTTP, so use it only on a network you trust. Across any other, leave the server on 127.0.0.1 and use an
SSH tunnel, which needs neither `--host` nor a token:

```sh
ssh -L 4477:127.0.0.1:4477 you@the-machine    # then open http://127.0.0.1:4477/ here
```

A proxy that adds TLS does not work as it is: the browser then sends an `https://` origin, and the server accepts
writes and terminals only from `http://` and its own Host.

## In git

`kanban.db` is ignored. What git sees is `kanban.jsonl`, which holds the whole board as text: one line
for each column, then one line for each task, carrying its tags and history.

```json
{"id":3,"file":"bulk-buy-rounding.md","title":"Bulk buy rounding","status":"todo","position":2,"priority":"urgent","type":"bug","tags":["ui"],"created":"…","updated":"…","history":[…]}
```

- **Writing:** every change to the board rewrites `kanban.jsonl` straight away. It isn't only written
  at commit time. That way the file in your working tree is never behind the database, and a pull or
  checkout can't replace it while board changes are still uncommitted: git refuses, as it would for
  any modified file.
- **The pre-commit hook** runs `kanban export --stage`. This picks up anything that changed without a
  kanban command running, such as a task file edited in VS Code (its title or progress) or a new file
  dropped into `tasks/`, and stages `kanban.jsonl` with the commit. The hook stops a commit only when
  the board can't be read, which in practice means conflict markers were left in `kanban.jsonl`.
- **Reading:** when `kanban.jsonl` changes under the database (after a clone, pull, checkout, merge or
  rebase), the next command, or the running board, rebuilds `kanban.db` from it. A fresh clone needs
  nothing beyond `git-setup`.
- **Moving a task** gives it a position between its new neighbours, so a move changes only that task's
  line.

### Merging

`.gitattributes` gives `kanban.jsonl` a merge driver that merges the board task by task rather than
line by line:

- A task changed on only one side takes that side's version. When both sides changed a task, the
  change is merged field by field, and tag additions and removals from both sides are kept. History
  is combined.
- When both sides changed the same thing, the later change wins. For example, if both moved the same
  task, the later move wins. The driver prints what it decided.
- Two branches that each created, say, `#12` both keep their task, and theirs is renumbered.
- A task deleted on one side but edited on the other is kept.

`git-setup` registers the driver, because git config isn't committed. Without it, git falls back to a
normal text merge. If that produces conflict markers, `kanban` refuses to load the file until they're
resolved. Keeping both sides' lines is always safe: a task that appears twice keeps its first line,
and two tasks sharing an id are renumbered. The tool tells you when it does either.

`KANBAN_HOME` (or `--home <dir>`) points the tool at a different tracker directory, which is useful
for trying things out without touching the real board.

Every session a board starts has `KANBAN_HOME`, `KANBAN_SESSION` and `KANBAN_ACTOR` set for that board.
Another copy of the tracker run by its path from such a shell (say, a second project's
`tools/kanban/kanban.js`) ignores them when `KANBAN_HOME` is another copy's own folder: it uses its
own folder and says on stderr that `KANBAN_HOME` was ignored. Pass `--home` to work on the other board
on purpose. A `KANBAN_HOME` that holds no tracker code, such as a scratch folder, is still honoured.
`kanban serve` prints the tracker folder it serves, and the board shows its repository's name.

## Design

The board looks like a physical thing: raised cards in sunken wells, keys that press in, lit status lamps, in
navy and green taken from the logo, by day and by night. Every colour, material, radius and type size is a token in
[`web/tokens.css`](web/tokens.css). The [design language guide](docs/design-language.md) explains the principles,
the tokens and the components, and how to use them in another project.

## Licence

Copyright © 2026 Steph Kennedy. The repository has three parts, set out in [NOTICE](NOTICE):

- **Code: [MIT](LICENSE).** Everything that runs: `kanban.js`, `lib/`, `bin/`, `web/` (`tokens.css` included),
  `test/`, `skill/`, `prompts/` and `package.json`.
- **Documentation and design: [CC BY 4.0](LICENSE-docs).** This README, `docs/` and the design artifacts. Use them
  as you like, with credit to Steph Kennedy and a link to
  [this repository](https://github.com/stephentkennedy/agent-kanban) or [stephkennedy.dev](https://stephkennedy.dev).
- **The logo and branding: all rights reserved.** `web/logo.svg`, `web/logo-mark.svg`, `web/logo-mono.svg`,
  `web/logo-mark-mono.svg` and the stephkennedy.dev branding are under neither licence. If you fork this project,
  put your own logo in their place.
