// Trays popped out into their own windows. The board's orchestrator tray and task drawer can each open in a
// window of their own (/?pane=orchestrator, /?pane=task&task=<n>); while one is out, the board hides that tray.
//
// The windows talk over a BroadcastChannel:
//   pop-out → board   hello {key, info}  I am open (on load, and in answer to every ping)
//                     bye {key}          I am going away: closed, or reloading (a reload says hello again)
//                     dock {key, info}   put me back in the board (the Dock button); I close myself
//   board → pop-out   ping               who is out there?
//                     close {key}        the user brought this tray back from the board: close yourself (or, when
//                                        the browser will not let it, leave for /docked.html)
//                     focus {key}        come to the front
// The board remembers which panes are out (localStorage), so a reload of the board hides them again at once,
// then asks; a pane that does not answer is taken to be gone and comes back.
(function () {
    'use strict';

    const params = new URLSearchParams(location.search);
    const task = Number(params.get('task')) || null;
    const self = params.get('pane') === 'orchestrator' ? 'orchestrator'
        : params.get('pane') === 'task' && task ? `task:${task}` : null;

    const STORE = 'kanban.popped';
    const GRACE = 2500;     // a pane that said bye has this long to say hello again (a reload) before it is docked
    const ANSWER = 1500;    // how long a pane has to answer a ping
    const PING = 5000;

    const channel = 'BroadcastChannel' in window ? new BroadcastChannel('kanban-panes') : null;
    const post = msg => { if (channel) channel.postMessage(msg); };
    const listeners = [];
    const emit = (key, out, info) => listeners.forEach(fn => fn(key, out, info || {}));

    const popped = new Map();    // key → time last heard from
    const leaving = new Map();   // key → timer that docks a pane which said bye
    let lastPing = 0;
    let gone = false;           // this pop-out has docked or been closed: it does not say bye as well

    function save() {
        try { localStorage.setItem(STORE, JSON.stringify([...popped.keys()])); } catch { /* private mode */ }
    }

    function mark(key, info) {
        clearTimeout(leaving.get(key));
        leaving.delete(key);
        const known = popped.has(key);
        popped.set(key, Date.now());
        if (!known) {
            save();
            emit(key, true, info);
        }
    }

    function unmark(key, info) {
        clearTimeout(leaving.get(key));
        leaving.delete(key);
        if (!popped.delete(key)) return;
        save();
        emit(key, false, info);
    }

    // Window names include the host, so two boards on different ports keep their pop-outs apart.
    const windowName = key => `kanban-${location.host}-${key}`.replace(/[^\w-]/g, '-');

    // Tries to close this window. A browser that refuses (a window the user opened by hand, not through the board's
    // pop-out button) is sent on to /docked.html instead: a page of its own, so nothing of the pane is left running
    // here (its event stream, terminal sockets, chats, timers and listeners all go with this page). That page says
    // why, and offers to pop the pane out again. why: 'docked', 'closed' (the task's drawer was closed) or 'deleted'.
    const CLOSE_WAIT = 300;
    function closeSelf(why) {
        window.close();
        setTimeout(() => {
            if (window.closed) return;
            location.replace(dockedUrl(why));
        }, CLOSE_WAIT);
    }

    // /docked.html with this pane's own query (pane, task) and fragment (the tab), so it can reopen the same pane.
    function dockedUrl(why) {
        const q = new URLSearchParams(location.search);
        q.set('why', why);
        return `/docked.html?${q}${location.hash}`;
    }

    if (channel) {
        channel.onmessage = ({ data: m }) => {
            if (!m || typeof m !== 'object') return;
            if (self) {
                // A pop-out window answers the board.
                if (m.t === 'ping') post({ t: 'hello', key: self });
                else if (m.t === 'close' && m.key === self) {
                    gone = true;
                    closeSelf('docked');
                } else if (m.t === 'focus' && m.key === self) window.focus();
                return;
            }
            if (m.t === 'hello') mark(m.key, m.info);
            else if (m.t === 'dock') unmark(m.key, { ...m.info, docked: true });
            else if (m.t === 'bye' && popped.has(m.key)) {
                clearTimeout(leaving.get(m.key));
                leaving.set(m.key, setTimeout(() => unmark(m.key, { closed: true }), GRACE));
            }
        };
    }

    if (self) {
        post({ t: 'hello', key: self });
        window.addEventListener('pagehide', () => { if (!gone) post({ t: 'bye', key: self }); });
        window.addEventListener('pageshow', e => { if (e.persisted) post({ t: 'hello', key: self }); });
    } else {
        // The board: start from what was out when it was last open, then ask who is still there.
        try {
            for (const key of JSON.parse(localStorage.getItem(STORE)) || []) popped.set(key, 0);
        } catch { /* nothing remembered */ }
        const sweep = () => {
            if (lastPing) {
                for (const [key, heard] of popped) {
                    if (heard < lastPing && !leaving.has(key)) unmark(key, { lost: true });
                }
            }
            lastPing = Date.now();
            post({ t: 'ping' });
        };
        lastPing = Date.now();
        post({ t: 'ping' });
        setTimeout(sweep, ANSWER);
        setInterval(sweep, PING);
        // Another board window popping a pane out or back keeps this one in step.
        window.addEventListener('storage', e => {
            if (e.key !== STORE) return;
            let keys = [];
            try { keys = JSON.parse(e.newValue) || []; } catch { /* treat as none */ }
            for (const key of keys) if (!popped.has(key)) mark(key);
            for (const key of [...popped.keys()]) if (!keys.includes(key)) unmark(key, { elsewhere: true });
        });
    }

    window.KanbanPanes = {
        self,                   // 'orchestrator', 'task:<n>', or null in the board itself
        task,                   // the task a task pop-out shows
        supported: !!channel,
        isPopped: key => popped.has(key),
        poppedKeys: () => [...popped.keys()],

        // Opens a pane in its own window; false when the browser blocked the window.
        popOut(key, url, { width = 960, height = 820 } = {}) {
            const left = Math.max(0, (window.screenX || 0) + window.outerWidth - width - 40);
            const top = Math.max(0, (window.screenY || 0) + 40);
            const w = window.open(url, windowName(key), `popup,width=${width},height=${height},left=${left},top=${top}`);
            if (!w) return false;
            mark(key);
            return true;
        },

        // Brings a popped-out pane back from the board: its window closes itself.
        bringBack(key) {
            post({ t: 'close', key });
            unmark(key, { docked: true });
        },

        // Puts the focus on a pane's window; false when there is no such window to go to.
        focus(key) {
            post({ t: 'focus', key });
            let w = null;
            try { w = window.open('', windowName(key)); } catch { return false; }
            if (!w) return false;
            try {
                if (w.location.href === 'about:blank') {
                    w.close();
                    return false;
                }
            } catch { /* another origin: leave it */ }
            w.focus();
            return true;
        },

        // In a pop-out: go back into the board, and close this window.
        dock(info) {
            if (!self) return;
            gone = true;
            post({ t: 'dock', key: self, info });
            closeSelf('docked');
        },

        // In a pop-out: the pane has nothing to show any more; the board does not reopen it. why: 'closed' (the user
        // closed the task) or 'deleted' (the task was deleted).
        leave(why) {
            if (!self) return;
            gone = true;
            post({ t: 'dock', key: self, info: { gone: true } });
            closeSelf(why);
        },

        // fn(key, out, info): a pane went out (out true) or came back. info.docked: the user asked for it back;
        // info.closed: its window was closed; info.lost: its window stopped answering; info.elsewhere: another board window brought it back; info.tab: the tab it was on.
        onChange(fn) { listeners.push(fn); },
    };
})();
