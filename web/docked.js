// The page a pop-out leaves for when it has gone back into the board and its window cannot be closed
// (web/panes.js, closeSelf). It says why, and its button opens the same pane here again: the pop-out page then
// tells the board it is out, as any pop-out does.
(function () {
    'use strict';

    const NOTES = {
        docked: 'This pane is back in the board.',
        closed: 'The task is closed.',
        deleted: 'That task was deleted.',
    };

    // The pop-out page to reopen, from this page's query (pane, task, why) and fragment; null when there is none.
    function reopenUrl(search, hash) {
        const q = new URLSearchParams(search);
        const why = q.get('why');
        q.delete('why');
        const pane = q.get('pane');
        if (why === 'deleted') return null;
        if (pane !== 'orchestrator' && !(pane === 'task' && Number(q.get('task')) > 0)) return null;
        return `/?${q}${hash || ''}`;
    }

    function note(search) {
        const why = new URLSearchParams(search).get('why');
        return `${NOTES[why] || NOTES.docked} You can close this window.`;
    }

    if (typeof module === 'object' && module.exports) {
        module.exports = { reopenUrl, note };
        return;
    }

    document.getElementById('docked-note').textContent = note(location.search);
    const url = reopenUrl(location.search, location.hash);
    const button = document.getElementById('docked-reopen');
    button.hidden = !url;
    button.addEventListener('click', () => location.replace(url));
})();
