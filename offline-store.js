(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.DispatchStorage = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const copy = value => value == null ? value : JSON.parse(JSON.stringify(value));
    class IndexedStore {
        constructor(indexedDB = globalThis.indexedDB, name = 'easy-rmcad-offline-v1') { this.indexedDB = indexedDB; this.name = name; }
        open() {
            if (!this.ready) this.ready = new Promise((resolve, reject) => {
                if (!this.indexedDB) return reject(Error('Local storage is unavailable. Use a browser that supports IndexedDB.'));
                const request = this.indexedDB.open(this.name, 1);
                request.onupgradeneeded = () => { request.result.createObjectStore('workspaces', { keyPath: 'key' }); request.result.createObjectStore('meta'); };
                request.onerror = () => reject(request.error);
                request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); this.ready = null; }; resolve(request.result); };
                request.onblocked = () => reject(Error('Close other copies of this workspace to update local storage.'));
            });
            return this.ready;
        }
        async meta(key, value) {
            const db = await this.open(), writing = arguments.length > 1;
            return new Promise((resolve, reject) => {
                const tx = db.transaction('meta', writing ? 'readwrite' : 'readonly');
                const request = writing ? tx.objectStore('meta').put(copy(value), key) : tx.objectStore('meta').get(key);
                tx.oncomplete = () => resolve(copy(writing ? value : request.result));
                tx.onerror = tx.onabort = () => reject(tx.error || Error('Local save failed.'));
            });
        }
        async read(key) {
            const db = await this.open();
            return new Promise((resolve, reject) => { const tx = db.transaction('workspaces'), request = tx.objectStore('workspaces').get(key); tx.oncomplete = () => resolve(copy(request.result)); tx.onerror = () => reject(tx.error); });
        }
        async list(userId) {
            const db = await this.open();
            return new Promise((resolve, reject) => { const tx = db.transaction('workspaces'), request = tx.objectStore('workspaces').getAll(); tx.oncomplete = () => resolve(request.result.filter(row => row.userId === userId).map(copy)); tx.onerror = () => reject(tx.error); });
        }
        async mutate(key, update) {
            const db = await this.open();
            return new Promise((resolve, reject) => {
                const tx = db.transaction('workspaces', 'readwrite'), object = tx.objectStore('workspaces'); let result, failure;
                const request = object.get(key);
                request.onsuccess = () => {
                    try { result = update(copy(request.result)); if (result) object.put({ ...copy(result), key }); else object.delete(key); }
                    catch (error) { failure = error; tx.abort(); }
                };
                tx.oncomplete = () => resolve(copy(result));
                tx.onerror = tx.onabort = () => reject(failure || tx.error || Error('Local save failed.'));
            });
        }
        async close() { if (this.ready) (await this.ready).close(); this.ready = null; }
    }
    // Explicit adapter for tests; the live app never silently falls back to memory.
    class MemoryStore {
        constructor() { this.records = new Map(); this.metadata = new Map(); this.serial = Promise.resolve(); }
        async meta(key, value) { if (arguments.length > 1) this.metadata.set(key, copy(value)); return copy(this.metadata.get(key)); }
        async read(key) { return copy(this.records.get(key)); }
        async list(userId) { return [...this.records.values()].filter(row => row.userId === userId).map(copy); }
        mutate(key, update) { const next = this.serial.catch(() => {}).then(() => { const result = update(copy(this.records.get(key))); if (result) this.records.set(key, copy(result)); else this.records.delete(key); return copy(result); }); this.serial = next; return next; }
        async close() {}
    }
    return { IndexedStore, MemoryStore };
});
