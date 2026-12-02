/* The same Yjs text operations run in browsers and on the server. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('yjs'));
    else root.DispatchNotes = factory(root.YJS);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Y) {
    'use strict';
    const encode = bytes => {
        if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
        let binary = ''; for (let start = 0; start < bytes.length; start += 32768) binary += String.fromCharCode(...bytes.subarray(start, start + 32768));
        return btoa(binary);
    };
    const decode = value => {
        if (typeof value !== 'string' || value.length > 400000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw Error('Invalid notes update.');
        return typeof Buffer !== 'undefined' ? new Uint8Array(Buffer.from(value, 'base64')) : Uint8Array.from(atob(value), c => c.charCodeAt(0));
    };
    function open(board) {
        const doc = new Y.Doc();
        if (board.notesState) Y.applyUpdate(doc, decode(board.notesState));
        else if (board.notes) {
            // A stable seed gives old events the same initial characters on every device.
            const ownId = doc.clientID;
            doc.clientID = 1; doc.getText('notes').insert(0, board.notes);
            doc.clientID = ownId > 1 ? ownId : 2;
        }
        return doc;
    }
    function edit(board, next) {
        if (typeof next !== 'string' || next.length > 10000) throw Error('Shift notes must be 10,000 characters or fewer.');
        const doc = open(board), text = doc.getText('notes'), before = text.toString(), vector = Y.encodeStateVector(doc);
        let start = 0, end = 0;
        while (start < before.length && start < next.length && before[start] === next[start]) start++;
        while (end < before.length - start && end < next.length - start && before[before.length - 1 - end] === next[next.length - 1 - end]) end++;
        doc.transact(() => { if (before.length - start - end) text.delete(start, before.length - start - end); if (next.length - start - end) text.insert(start, next.slice(start, next.length - end)); });
        const update = encode(Y.encodeStateAsUpdate(doc, vector)); doc.destroy(); return update;
    }
    function apply(board, update) {
        const doc = open(board);
        try {
            Y.applyUpdate(doc, decode(update));
            const notes = doc.getText('notes').toString();
            if (notes.length > 10000) throw Error('Merged shift notes exceed 10,000 characters. Review the notes before syncing.');
            return { notes, notesState: encode(Y.encodeStateAsUpdate(doc)) };
        } finally { doc.destroy(); }
    }
    return { edit, apply };
});
