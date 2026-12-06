/* Integrated event and call workspace. The original board remains the map renderer. */
(() => {
    'use strict';
    const C = window.DispatchCore;
    if (!C) return;
    const $ = id => document.getElementById(id);
    const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const uid = () => crypto.randomUUID ? crypto.randomUUID() : 'id_' + Date.now().toString(36) + Math.random().toString(36).slice(2);
    const OUTCOMES = ['Discharged (Self)', 'No Medical Merit', 'Refusal of Care', 'UTL / GOA', 'Transferred to EMS'];
    const CANCELLATION_REASONS = ['Cancelled by reporting party', 'Duplicate call', 'Unable to locate', 'No patient found', 'Dispatched in error'];
    const DEFAULT_VENUES = ['Bill Graham Civic Auditorium', 'Fox Theater', 'Greek Theatre', 'Shoreline', 'Civic Center Plaza'];
    const venueKey = value => String(value || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
    const clinicVisibilityKey = 'ems-dispatch-show-clinic-patients';
    let showClinicPatients = true;
    try { showClinicPatients = localStorage.getItem(clinicVisibilityKey) !== 'false'; } catch {}
    const localKey = 'ems-dispatch-training-workspace-v1';
    const roleLabel = role => ({ supervisor: 'Manager', dispatcher: 'Dispatcher', viewer: 'Viewer' }[role] || 'Unknown');
    const timeFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    const dateFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', year: 'numeric' });
    const when = n => n ? timeFormat.format(n) : 'Not recorded';
    const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    let mode = 'loading', user = null, csrf = '', current = null, audit = [], eventList = [], training = { schemaVersion: 1, events: [], audit: {} };
    let collaborativeFieldsEnabled = false;
    let applying = false, busy = false, boardTimer = null, selectedCallId = null, callFilter = 'open', query = '';
    let toastTimer, polling = false, trainingSaveFailed = false;
    let screen = 'shows', workspaceReady = false, showListPaint = '';
    const callHistory = new Map();
    const sharedMarks = new Map(), paintedSharedMarks = new Map();
    const sharedHighlightDuration = 10000;
    let sharedBaseline = null, sharedNotice = null, sharedMarkerSequence = 0;
    let queue = [], lastBoardPaint = null;
    const offlineStore = window.dispatchOfflineStore || new window.DispatchStorage.IndexedStore();
    const engines = new Map();
    let activeEngine = null, syncView = null, localWrites = 0, localSaveFailed = false, notesBase = null;
    const accountKey = account => account?.id || account?.username;
    function localWrite(promise) {
        localWrites++; if (mode === 'shared') setBusy(busy);
        return promise.then(result => { localSaveFailed = false; return result; }, error => { localSaveFailed = true; notify('This device could not save your changes. Download a backup before closing. ' + error.message, true); throw error; }).finally(() => { localWrites--; if (mode === 'shared') setBusy(busy); });
    }
    function syncLabel() {
        if (localSaveFailed) return 'Not saved on this device';
        if (localWrites) return 'Saving on this device…';
        if (!syncView) return user?.username || 'Sign in';
        if (syncView.accessDenied) return 'Access changed · Local changes preserved';
        if (syncView.authRequired) return 'Saved on this device · Sign in to sync';
        if (syncView.status === 'offline') return 'Saved on this device · Offline';
        const conflicts = queue.filter(entry => entry.status === 'conflict').length;
        if (conflicts) return `Saved on this device · ${conflicts} ${conflicts === 1 ? 'change needs' : 'changes need'} review`;
        const pending = queue.filter(entry => entry.status !== 'conflict').length;
        if (!pending && Object.keys(syncView.drafts || {}).length) return 'Saved on this device · Draft waiting to sync';
        return pending ? `Saved on this device · ${pending} waiting to sync` : 'All changes synced';
    }
    function makeEngine(eventId) {
        const key = accountKey(user) + ':' + eventId;
        if (engines.has(key)) { const existing = engines.get(key); existing.user = user;existing.collaborativeFields=collaborativeFieldsEnabled; return existing; }
        const owner = accountKey(user);
        const instance = new window.DispatchSync.Engine({ store: offlineStore, user, eventId,collaborativeFields:collaborativeFieldsEnabled,
            api: (path, options) => { if (accountKey(user) !== owner) return Promise.reject(Object.assign(Error('Sign in with the account that made these edits.'), { status: 401 })); return api(path, options); },
            onError: error => { localSaveFailed = true; notify(error.message, true); },
            onChange: view => {
                if (activeEngine !== instance || accountKey(user) !== owner || mode !== 'shared' || (dialog.open && dialog.dataset.view === 'login')) return;
                const switched = rowEventId !== view.event.id;
                receiveSharedEdits(instance.state.confirmed, instance.state.audit || [], switched || screen !== 'dispatch');
                current = view.event; audit = view.audit; queue = view.queue; syncView = view;
                applyCurrent();
                if (switched) for (const [key, draft] of Object.entries(view.drafts)) {
                    if (key === 'shift-notes') { $('shift-notes').value = draft.value; notesBase = draft.base; boardTimer = setTimeout(flushBoard, 650); }
                    else fieldDrafts.set(key, draft);
                }
                for (const entry of queue.filter(item => item.status === 'conflict' && item.operation.type === 'call.patch')) for (const field of entry.operation.data.fields) {
                    const key = fieldKey(entry.operation.callId,field.path), draft = fieldDrafts.get(key);
                    const value = field.path === 'patient.age' ? String(draft?.value ?? '').trim() === '' ? '' : Number(draft.value) : String(draft?.value ?? '').trim();
                    if (draft?.error && JSON.stringify(value) === JSON.stringify(field.value)) fieldDrafts.delete(key);
                }
                rowErrors.clear();
                for (const entry of queue.filter(item => item.status === 'conflict')) if (entry.operation.callId) rowErrors.set(entry.operation.callId, entry.error || 'This change needs review. Open Review changes above.');
                renderCalls();
            }
        });
        engines.set(key, instance); return instance;
    }
    async function rememberAccount(locked = false) {
        if (!user) return;
        await offlineStore.meta('profile:' + accountKey(user), { user, locked, lastEventId: current?.id, collaborativeFields:collaborativeFieldsEnabled });
        await offlineStore.meta('last-profile', accountKey(user));
    }
    const original = { saveBoard, renderBoard, renderVenueMap, renderVenueUnits, renderVenueInspector, renderTimestamps, updateStatus, cycleTeamStatus, moveTeam, deleteTeam, toggleMealBreak, setDispatchMode, setView, undoChange };

    Object.assign(statusNames, { dispatched: 'Dispatched', resource: 'Resource task', onscene: 'On scene', availableonscene: 'Available on scene', transportarrived: 'Transport arrived', break: 'Break', offduty: 'Off duty', roaming: 'Available' });
    const main = document.querySelector('main.wrap');
    document.body.classList.add('has-workspace');
    const content = document.createElement('div'); content.className = 'dispatch-main';
    while (main.firstChild) content.append(main.firstChild);
    const shell = document.createElement('div'); shell.className = 'workspace-shell'; shell.append(content); main.append(shell);
    const strip = document.createElement('section'); strip.className = 'event-strip'; strip.setAttribute('aria-label', 'Event and connection');
    strip.innerHTML = `<div class="event-picker"><label for="event-select">Show</label><select id="event-select" aria-label="Select show"><option>Loading shows…</option></select><span id="event-caption"></span></div>
        <label class="year-filter">Year<select id="event-year" aria-label="Filter event year"><option value="all">All years</option></select></label>
        <div class="event-buttons"><button id="new-event" class="secondary-btn" type="button">New show</button><details id="event-menu" class="event-menu"><summary>Admin tools</summary><div>
        <button type="button" data-event-tool="edit" id="event-edit-action">Show details</button><button type="button" data-event-tool="status" id="event-status-action">Close show</button>
        <button type="button" data-event-tool="users" id="manage-users-action" hidden>Manage users</button><button type="button" data-event-tool="password" id="change-password-action" hidden>Change password</button>
        <button type="button" data-event-tool="export">Download show backup</button><button type="button" data-event-tool="csv">Export calls as CSV</button><button type="button" data-event-tool="import" id="training-import-action">Restore training backup</button><button type="button" data-event-tool="example" id="training-example-action">New training example</button>
        </div></details></div>
        <div id="connection-state" role="status" aria-live="polite">Checking connection…</div>`;
    main.prepend(strip);
    const showMenu = document.createElement('section'); showMenu.id = 'show-menu'; showMenu.className = 'show-menu'; showMenu.hidden = true; showMenu.setAttribute('aria-labelledby', 'show-menu-title');
    showMenu.innerHTML = `<div class="show-menu-heading"><div><h2 id="show-menu-title" tabindex="-1">Shows</h2><p>Select a show to open dispatch.</p></div><button id="new-show" type="button" class="primary-btn" data-event-tool="create">New show</button></div>
        <div class="show-menu-filters"><label for="show-venue-filter">Venue<select id="show-venue-filter"><option value="all">All venues</option></select></label><span id="show-menu-count" role="status" aria-live="polite"></span></div>
        <div id="show-menu-connection" class="show-menu-connection" role="status" hidden><span></span><button type="button" class="secondary-btn" data-event-tool="signin" hidden>Sign in to sync</button></div>
        <div class="show-list-shell"><table class="show-list-table" role="table" aria-labelledby="show-menu-title"><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Show name</th><th scope="col" role="columnheader">Venue</th><th scope="col" role="columnheader">Date</th><th scope="col" role="columnheader"><span class="sr-only">Dispatch</span></th></tr></thead><tbody id="show-list" role="rowgroup"></tbody></table><p id="show-menu-empty" class="show-menu-empty" hidden></p></div>`;
    main.prepend(showMenu);
    const headerNav = document.createElement('nav'); headerNav.className = 'workspace-navigation'; headerNav.setAttribute('aria-label', 'Workspace'); headerNav.hidden = true;
    headerNav.innerHTML = '<button id="shows-home" type="button" class="secondary-btn" data-event-tool="shows">All shows</button><button id="top-manage-users" type="button" class="secondary-btn" data-event-tool="users" hidden>Manage users</button><button id="signout-action" type="button" class="secondary-btn" data-event-tool="logout" hidden>Log out</button>';
    document.querySelector('.header-status').append(headerNav);
    const headerStatus = document.querySelector('.header-status'), eventMenu = $('event-menu'), eventPanel = eventMenu.querySelector('div');
    eventPanel.classList.add('event-menu-panel');
    const eventSwitch = document.createElement('div'); eventSwitch.className = 'event-menu-switch';
    eventSwitch.append(strip.querySelector('.event-picker'), strip.querySelector('.year-filter'));
    eventPanel.prepend(eventSwitch, $('new-event'));
    const boardSetup = document.querySelector('.board-setup-strip');
    const boardSetupMenu = document.createElement('details'); boardSetupMenu.className = 'board-setup-menu';
    boardSetupMenu.id = 'show-setup';
    boardSetupMenu.innerHTML = '<summary>Setup</summary>';
    const setupPanel = document.createElement('div'); setupPanel.className = 'show-setup-panel';
    setupPanel.innerHTML = '<h2>Add units, posts and wheelchairs</h2><div class="setup-wheelchairs"><h3>Wheelchairs</h3><form id="setup-wheelchair-form"><div class="setup-chair-counts"><label>Clinic<input name="clinic" type="number" min="0" max="50" step="1" required></label><label>Table service<input name="table" type="number" min="0" max="50" step="1" required></label></div><p id="setup-chair-note" class="setup-chair-note" role="status" hidden></p><button type="submit" class="secondary-btn">Save wheelchair counts</button></form></div>';
    const setupMaintenance = document.createElement('details'); setupMaintenance.className = 'setup-unit-roster';
    setupMaintenance.innerHTML = '<summary>Manage units and posts</summary><div class="setup-maintenance-actions"></div>';
    setupMaintenance.querySelector('.setup-maintenance-actions').append($('edit-posts-toggle'));
    setupMaintenance.append(document.querySelector('.team-roster'));
    eventPanel.append($('event-edit-action'), setupMaintenance);
    setupPanel.insertBefore(boardSetup, setupPanel.querySelector('.setup-wheelchairs'));
    boardSetupMenu.append(setupPanel);
    headerStatus.insertBefore(boardSetupMenu, headerNav);
    eventMenu.querySelector('summary').textContent = 'Admin tools';
    const unitWorkspace = document.createElement('section'); unitWorkspace.className = 'unit-workspace'; unitWorkspace.setAttribute('aria-labelledby', 'unit-workspace-title');
    unitWorkspace.innerHTML = '<div class="unit-workspace-heading"><div class="unit-workspace-title"><h2 id="unit-workspace-title">Units</h2><button id="units-location-help" type="button" class="secondary-btn" aria-label="How unit locations work" aria-controls="dispatch-action-dropdown" aria-expanded="false" title="How unit locations work">?</button></div><button id="open-show-setup" type="button" class="secondary-btn setup-shortcut" aria-controls="show-setup" aria-expanded="false">Add units / posts</button><button id="finish-posts" type="button" class="secondary-btn" hidden>Finish editing posts</button></div><div class="unit-workspace-layout"><div class="unit-view-stack"></div></div>';
    const viewTabs = document.querySelector('.view-tabs'), unitStack = unitWorkspace.querySelector('.unit-view-stack');
    content.insertBefore(unitWorkspace, viewTabs);
    unitWorkspace.querySelector('.unit-workspace-heading').insertBefore(viewTabs, $('open-show-setup'));
    unitStack.append($('dispatch-panel'), $('venue-panel'));
    const unitSidebar = document.querySelector('.venue-sidebar');
    unitSidebar.classList.add('unit-controls-sidebar');
    unitSidebar.setAttribute('aria-label', 'Units and controls');
    unitSidebar.insertBefore($('venue-inspector'), unitSidebar.firstChild);
    unitWorkspace.querySelector('.unit-workspace-layout').append(unitSidebar);
    $('venue-search').placeholder = 'Find a unit';
    const headerDisplay = document.createElement('div'); headerDisplay.className = 'event-menu-display'; headerDisplay.innerHTML = '<span>Display</span>';
    headerDisplay.append(document.querySelector('.masthead .appearance-picker')); eventPanel.append(headerDisplay);
    headerStatus.insertBefore($('connection-state'), headerStatus.firstChild);
    headerStatus.insertBefore(eventMenu, headerNav);
    const headerMeta = document.createElement('span'); headerMeta.id = 'header-event-meta'; headerMeta.className = 'header-event-meta';
    const sharedStatus = document.createElement('span'); sharedStatus.id = 'shared-change-status'; sharedStatus.className = 'shared-change-status'; sharedStatus.hidden = true;
    sharedStatus.setAttribute('role', 'status'); sharedStatus.setAttribute('aria-live', 'polite'); sharedStatus.setAttribute('aria-atomic', 'true');
    document.querySelector('.brand h1').parentElement.append(headerMeta, sharedStatus);
    const workspaceHeader = document.querySelector('.masthead');
    function measureWorkspaceHeader() {
        document.documentElement.style.setProperty('--workspace-header-height', Math.ceil(workspaceHeader.getBoundingClientRect().height) + 'px');
    }
    measureWorkspaceHeader();
    if (window.ResizeObserver) new window.ResizeObserver(measureWorkspaceHeader).observe(workspaceHeader);
    window.addEventListener('resize', measureWorkspaceHeader);
    eventMenu.addEventListener('keydown', event => {
        if (event.key === 'Escape' && eventMenu.open) { event.preventDefault(); event.stopPropagation(); eventMenu.open = false; eventMenu.querySelector('summary').focus(); }
    });
    boardSetupMenu.addEventListener('keydown', event => {
        if (event.key === 'Escape' && boardSetupMenu.open) { event.preventDefault(); event.stopPropagation(); boardSetupMenu.open = false; boardSetupMenu.querySelector('summary').focus(); }
    });
    boardSetupMenu.addEventListener('toggle', () => {
        if (boardSetupMenu.open) { eventMenu.open = false; syncSetupWheelchairs(); }
        $('open-show-setup').setAttribute('aria-expanded', String(boardSetupMenu.open));
    });
    eventMenu.addEventListener('toggle', () => { if (eventMenu.open) boardSetupMenu.open = false; });
    $('open-show-setup').addEventListener('click', () => {
        closeInlineDropdown();
        boardSetupMenu.open = !boardSetupMenu.open; eventMenu.open = false;
        $('open-show-setup').setAttribute('aria-expanded', String(boardSetupMenu.open));
        if (boardSetupMenu.open) { syncSetupWheelchairs(); $('newTeamInput').focus({ preventScroll: true }); }
    });
    document.addEventListener('click', event => { if (!boardSetupMenu.contains(event.target) && !event.target.closest('#open-show-setup')) boardSetupMenu.open = false; });
    const banner = document.createElement('div'); banner.className = 'workspace-banner'; banner.id = 'workspace-banner'; banner.setAttribute('role', 'status'); strip.after(banner);
    const dock = document.createElement('section'); dock.id = 'call-dock'; dock.className = 'call-console'; dock.setAttribute('aria-label', 'Call logging');
    dock.innerHTML = `<div class="call-console-toolbar">
        <div class="call-console-top-row"><div class="call-console-heading"><div class="dispatch-level level-meter" data-availability-level="0" role="status" aria-live="polite" aria-atomic="true" title="Available units"><span>Level</span><strong data-level-value>0</strong></div><div class="call-console-title"><h2>Calls</h2><span class="call-counts"><span><b id="pending-count">0</b> pending</span><span><b id="active-count">0</b> assigned</span></span></div></div><div class="call-console-display"></div></div>
        <div class="call-console-bottom-row"><div class="call-console-tools"><div class="call-view-controls"><div class="call-filters" role="group" aria-label="Call list"><button type="button" data-call-filter="open" aria-pressed="true">Open <span id="open-call-count" class="call-filter-count">0</span></button><button type="button" data-call-filter="closed" aria-pressed="false">Closed <span id="closed-count" class="call-filter-count">0</span></button></div><label class="clinic-patient-toggle"><input id="show-clinic-patients" type="checkbox" role="switch">Patients in clinic</label></div><label class="call-search-field"><span class="sr-only">Find a call or unit</span><input id="call-search" type="search" placeholder="Find call or unit" maxlength="120"></label></div>
        <div class="call-console-actions"><button type="button" id="new-call" class="primary-btn">Incoming call</button></div></div></div>
        <div id="resource-summary" class="resource-summary" hidden></div><div class="call-table-scroll" id="call-scroll"><table class="dispatch-call-table" aria-label="Calls and dispatch actions"><colgroup><col class="call-id-col"><col class="call-reporter-col"><col class="call-location-col"><col class="call-unit-col"><col class="call-response-col"><col class="call-age-col"><col class="call-sex-col"><col class="call-info-col"><col class="call-nature-col"><col class="call-outcome-col"><col class="call-actions-col"></colgroup><thead><tr><th scope="col">Call</th><th scope="col">Reporting party</th><th scope="col">Location</th><th scope="col">Unit</th><th scope="col">Response</th><th scope="col">Age</th><th scope="col">Sex</th><th scope="col">CC / Notes</th><th scope="col">Nature of call</th><th scope="col">Resolution</th><th scope="col">Actions</th></tr></thead><tbody id="call-list"></tbody></table></div><datalist id="call-post-suggestions"></datalist>`;
    shell.prepend(dock);
    // Keep the same editable record when CSS presents a row as a mobile card.
    const callColumnLabels = [...dock.querySelectorAll('thead th')].map(heading => heading.textContent);
    dock.querySelector('table').setAttribute('role', 'table');
    dock.querySelector('thead').setAttribute('role', 'rowgroup');
    dock.querySelector('thead tr').setAttribute('role', 'row');
    dock.querySelector('tbody').setAttribute('role', 'rowgroup');
    for (const heading of dock.querySelectorAll('thead th')) heading.setAttribute('role', 'columnheader');
    $('show-clinic-patients').checked = showClinicPatients;
    const globalDispatchControls = document.querySelector('.dispatch-mode-controls');
    globalDispatchControls.querySelector('.dispatch-appearance').remove();
    const displayMenu = document.createElement('details'); displayMenu.className = 'call-display-menu';
    displayMenu.innerHTML = '<summary>Display</summary><div class="call-display-options"><label><input id="call-night-mode" type="checkbox" data-theme-toggle>Night mode</label></div>';
    globalDispatchControls.insertBefore(displayMenu, $('dispatch-mode-toggle'));
    dock.querySelector('.call-console-display').append(globalDispatchControls);
    dock.querySelector('.call-console-actions').prepend($('dispatch-mode-undo'));
    displayMenu.hidden = true;
    $('call-night-mode').checked = document.documentElement.dataset.theme === 'night';
    displayMenu.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !displayMenu.open) return;
        event.preventDefault(); event.stopPropagation(); displayMenu.open = false; displayMenu.querySelector('summary').focus();
    });
    document.addEventListener('click', event => { if (!displayMenu.contains(event.target)) displayMenu.open = false; });
    const columnWidthKey = 'ems-dispatch-call-column-widths-v1';
    const callTable = dock.querySelector('.dispatch-call-table');
    const callColumns = [...callTable.querySelectorAll('colgroup col')], callHeadings = [...callTable.querySelectorAll('thead th')];
    const columnMins = [44, 90, 100, 90, 190, 42, 42, 120, 120, 120, 260];
    const columnMaxes = [120, 520, 700, 420, 500, 100, 100, 900, 650, 650, 600];
    let customColumnWidths = null, columnDrag = null;
    try {
        const saved = JSON.parse(localStorage.getItem(columnWidthKey));
        if (Array.isArray(saved) && saved.length === callColumns.length && saved.every((width, index) => Number.isFinite(width) && width >= columnMins[index] && width <= columnMaxes[index])) customColumnWidths = saved;
    } catch {}
    const resetColumns = document.createElement('button'); resetColumns.id = 'reset-call-columns'; resetColumns.type = 'button'; resetColumns.className = 'secondary-btn'; resetColumns.textContent = 'Reset columns';
    globalDispatchControls.insertBefore(resetColumns, displayMenu);
    const resizeHandles = callHeadings.map((heading, index) => {
        const handle = document.createElement('button'); handle.type = 'button'; handle.className = 'call-column-resizer'; handle.dataset.columnIndex = index;
        handle.setAttribute('role', 'separator'); handle.setAttribute('aria-orientation', 'vertical'); handle.setAttribute('aria-label', `Resize ${callColumnLabels[index]} column`);
        handle.setAttribute('aria-valuemin', columnMins[index]); handle.setAttribute('aria-valuemax', columnMaxes[index]);
        handle.title = 'Drag to resize. Use arrow keys for small changes. Double-click to reset all columns.';
        heading.append(handle); return handle;
    });
    function columnSizes() { return callHeadings.map((heading, index) => Math.max(columnMins[index], Math.min(columnMaxes[index], heading.getBoundingClientRect().width || columnMins[index]))); }
    function updateResizeLabels(widths = columnSizes()) {
        resizeHandles.forEach((handle, index) => { handle.setAttribute('aria-valuenow', Math.round(widths[index])); handle.setAttribute('aria-valuetext', Math.round(widths[index]) + ' pixels'); });
    }
    function applyColumnWidths() {
        const desktop = window.innerWidth > 1000, widths = desktop ? customColumnWidths : null;
        callColumns.forEach((column, index) => { column.style.width = widths ? widths[index] + 'px' : ''; });
        const total = widths?.reduce((sum, width) => sum + width, 0);
        callTable.style.width = widths ? total + 'px' : '';
        callTable.style.minWidth = widths ? total + 'px' : '';
        callTable.style.maxWidth = widths ? 'none' : '';
        resetColumns.hidden = !desktop || !widths;
        updateResizeLabels(widths || columnSizes());
    }
    function saveColumnWidths() { try { localStorage.setItem(columnWidthKey, JSON.stringify(customColumnWidths)); } catch {} }
    function resetColumnWidths() { customColumnWidths = null; applyColumnWidths(); saveColumnWidths(); }
    function finishColumnResize(cancel = false) {
        if (!columnDrag) return;
        const drag = columnDrag; columnDrag = null;
        document.body.classList.remove('is-resizing-call-columns');
        if (cancel) customColumnWidths = drag.before;
        applyColumnWidths(); if (!cancel) saveColumnWidths();
    }
    for (const [index, handle] of resizeHandles.entries()) {
        handle.addEventListener('pointerdown', event => {
            if (event.button !== 0 || window.innerWidth <= 1000) return;
            event.preventDefault(); event.stopPropagation(); closeChoice();
            const widths = columnSizes();
            columnDrag = { index, pointerId: event.pointerId, startX: event.clientX, widths, before: customColumnWidths?.slice() || null };
            customColumnWidths = widths.slice(); applyColumnWidths();
            document.body.classList.add('is-resizing-call-columns'); handle.focus({ preventScroll: true });
            handle.setPointerCapture?.(event.pointerId);
        });
        handle.addEventListener('keydown', event => {
            if (!['ArrowLeft', 'ArrowRight'].includes(event.key) || window.innerWidth <= 1000) return;
            event.preventDefault(); event.stopPropagation(); closeChoice();
            const widths = columnSizes(), delta = (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 32 : 8);
            widths[index] = Math.max(columnMins[index], Math.min(columnMaxes[index], widths[index] + delta));
            customColumnWidths = widths; applyColumnWidths(); saveColumnWidths();
        });
        handle.addEventListener('dblclick', event => { event.preventDefault(); finishColumnResize(true); resetColumnWidths(); });
    }
    document.addEventListener('pointermove', event => {
        if (!columnDrag || event.pointerId !== columnDrag.pointerId) return;
        event.preventDefault();
        const { index, widths, startX } = columnDrag;
        customColumnWidths = widths.slice();
        customColumnWidths[index] = Math.max(columnMins[index], Math.min(columnMaxes[index], widths[index] + event.clientX - startX));
        applyColumnWidths();
    });
    document.addEventListener('pointerup', event => { if (columnDrag && event.pointerId === columnDrag.pointerId) finishColumnResize(); });
    document.addEventListener('pointercancel', event => { if (columnDrag && event.pointerId === columnDrag.pointerId) finishColumnResize(true); });
    document.addEventListener('keydown', event => { if (columnDrag && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finishColumnResize(true); } }, true);
    window.addEventListener('resize', () => { if (columnDrag) finishColumnResize(true); applyColumnWidths(); });
    window.addEventListener('blur', () => finishColumnResize(true));
    resetColumns.addEventListener('click', resetColumnWidths);
    applyColumnWidths();
    if (window.ResizeObserver) new window.ResizeObserver(() => { if (!columnDrag) updateResizeLabels(); }).observe(callTable);
    function syncPostEditing() {
        const editing = $('edit-posts-toggle').getAttribute('aria-pressed') === 'true';
        $('dispatch-panel').classList.toggle('is-editing-posts', editing);
        $('finish-posts').hidden = !editing;
        for (const button of $('field-locations').querySelectorAll('.remove-location')) button.hidden = !editing;
        for (const select of $('field-locations').querySelectorAll('.post-name-select')) select.disabled = !editing;
        for (const input of $('field-locations').querySelectorAll('.post-sign input')) input.readOnly = !editing;
    }
    $('edit-posts-toggle').addEventListener('click', () => {
        const button = $('edit-posts-toggle'), editing = button.getAttribute('aria-pressed') !== 'true';
        button.setAttribute('aria-pressed', String(editing)); button.textContent = editing ? 'Done editing' : 'Edit posts';
        if (editing) { setView('dispatch'); boardSetupMenu.open = false; eventMenu.open = false; }
        syncPostEditing();
    });
    $('finish-posts').addEventListener('click', () => $('edit-posts-toggle').click());

    const dialog = document.createElement('dialog'); dialog.id = 'workspace-dialog'; dialog.className = 'workspace-dialog'; dialog.setAttribute('aria-labelledby', 'dialog-title'); document.body.append(dialog);
    const toast = document.createElement('div'); toast.id = 'workspace-toast'; toast.className = 'workspace-toast'; toast.hidden = true; toast.setAttribute('role', 'status'); toast.setAttribute('aria-live', 'polite'); document.body.append(toast);
    const restoreInput = document.createElement('input'); restoreInput.type = 'file'; restoreInput.accept = '.json,application/json'; restoreInput.hidden = true; document.body.append(restoreInput);
    const printSheet = document.createElement('section'); printSheet.id = 'dispatch-print-sheet'; document.body.append(printSheet);
    const inlineDropdown = document.createElement('div'); inlineDropdown.id = 'dispatch-action-dropdown'; inlineDropdown.className = 'dispatch-action-dropdown'; inlineDropdown.hidden = true;
    inlineDropdown.setAttribute('role', 'group'); document.body.append(inlineDropdown);
    let inlineDropdownState = null, inlineDropdownSaving = false;
    function closeInlineDropdown(focus = false) {
        const anchor = inlineDropdownState?.anchor;
        if (anchor) anchor.setAttribute('aria-expanded', 'false');
        inlineDropdown.hidden = true; inlineDropdownState = null;
        if (focus && anchor?.isConnected !== false) anchor?.focus({ preventScroll: true });
    }
    function positionInlineDropdown() {
        if (!inlineDropdownState || inlineDropdown.hidden) return;
        const anchor = inlineDropdownState.anchor;
        if (!anchor || anchor.isConnected === false) return closeInlineDropdown();
        const rect = anchor.getBoundingClientRect(), width = Math.min(350, window.innerWidth - 24), height = window.innerHeight;
        inlineDropdown.style.width = width + 'px';
        inlineDropdown.style.maxHeight = Math.max(100, Math.min(440, height - 24)) + 'px';
        const needed = Math.min(inlineDropdown.getBoundingClientRect().height || 320, 440), below = height - rect.bottom - 18, above = rect.top - 18;
        const upwards = below < Math.min(needed, 180) && above > below;
        inlineDropdown.style.maxHeight = Math.max(80, Math.min(440, upwards ? above : below)) + 'px';
        inlineDropdown.style.left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)) + 'px';
        inlineDropdown.style.top = (upwards ? Math.max(12, rect.top - needed - 6) : Math.max(12, rect.bottom + 6)) + 'px';
    }
    function openInlineDropdown(state, html) {
        closeInlineDropdown(); closeChoice();
        eventMenu.open = false; boardSetupMenu.open = false;
        inlineDropdownState = { ...state, eventId: current.id };
        inlineDropdown.dataset.kind = state.kind; inlineDropdown.innerHTML = html; inlineDropdown.hidden = false;
        inlineDropdown.setAttribute('aria-label', state.label);
        state.anchor.setAttribute('aria-controls', inlineDropdown.id); state.anchor.setAttribute('aria-expanded', 'true');
        positionInlineDropdown();
    }
    function inlineDropdownError(message) {
        const error = inlineDropdown.querySelector('[data-dropdown-error]');
        if (error) { error.textContent = message; error.hidden = false; positionInlineDropdown(); }
    }
    function refreshInlineDropdown() {
        if (!inlineDropdownState || inlineDropdownSaving) return;
        if (inlineDropdownState.kind === 'locations') {
            if (current?.id !== inlineDropdownState.eventId || screen !== 'dispatch') return closeInlineDropdown();
            positionInlineDropdown(); return;
        }
        const state = inlineDropdownState, call = rowCall(state.callId), assignment = call && C.assigned(call).find(a => a.teamId === state.teamId);
        if (current?.id !== state.eventId || readonly() || !call || !C.active(call) || !assignment || state.anchor.closest('[data-call-id]')?.hidden) return closeInlineDropdown();
        if (state.kind === 'attach') renderAttachDropdown();
        else if (assignment.stage !== state.expectedStage) return closeInlineDropdown();
        positionInlineDropdown();
    }
    document.addEventListener('pointerdown', event => {
        if (inlineDropdownState && !inlineDropdown.contains(event.target) && !inlineDropdownState.anchor.contains(event.target)) closeInlineDropdown();
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && inlineDropdownState) { event.preventDefault(); event.stopImmediatePropagation(); closeInlineDropdown(true); }
    }, true);
    document.addEventListener('scroll', event => { if (!inlineDropdown.contains(event.target)) positionInlineDropdown(); }, true);
    window.addEventListener('resize', positionInlineDropdown);
    $('units-location-help').addEventListener('click', () => {
        if (inlineDropdownState?.kind === 'locations') return closeInlineDropdown(true);
        openInlineDropdown({ kind: 'locations', anchor: $('units-location-help'), label: 'How unit locations work' }, `<h3 class="dropdown-heading">How unit locations work</h3><ul class="unit-location-help-list"><li><strong>Posted locations:</strong> Board and Map show each team's assigned post, not the call location. The marker stays there during a call or transport, so you can still see the original post. Attached teams share response status, but keep their own posts.</li><li><strong>Clinic arrival:</strong> Recording clinic arrival moves the whole response group to Main Medical. Teams attached after arrival appear there too. Once a team is clear from clinic, you can give it a new post.</li><li><strong>Moving teams:</strong> Clearing or detaching makes a team available but leaves its marker where it is. Use <strong>Move to</strong> or drag the team to change its post.</li></ul><div class="dropdown-actions"><button type="button" class="secondary-btn" data-close-dropdown>Close</button></div>`);
    });
    document.querySelector('.venue-legend [data-status="onscene"]').textContent = 'On scene';
    const dispatchedLegend = document.createElement('span'); dispatchedLegend.dataset.status = 'dispatched'; dispatchedLegend.textContent = 'Dispatched';
    document.querySelector('.venue-legend').prepend(dispatchedLegend);
    const resourceLegend = document.createElement('span'); resourceLegend.dataset.status = 'resource'; resourceLegend.textContent = 'Resource task';
    document.querySelector('.venue-legend').append(resourceLegend);

    function notify(message, error = false) {
        clearTimeout(toastTimer); toast.textContent = message; toast.dataset.error = String(error); toast.hidden = false;
        toastTimer = setTimeout(() => { toast.hidden = true; }, error ? 14000 : 5000);
    }
    function readonly() { return screen !== 'dispatch' || !current || current.status === 'closed' || user?.role === 'viewer' || mode === 'loading' || !!syncView?.accessDenied; }
    function setBusy(value) {
        busy = value; content.inert = screen !== 'dispatch' || user?.role === 'viewer' || !current || current.status === 'closed' || !!syncView?.accessDenied;
        content.setAttribute('aria-busy', String(value));
        $('new-call').disabled = readonly(); $('new-event').disabled = value || user?.role !== 'supervisor' || mode === 'loading';
        $('edit-posts-toggle').disabled = readonly();
        if (readonly() && $('edit-posts-toggle').getAttribute('aria-pressed') === 'true') {
            $('edit-posts-toggle').setAttribute('aria-pressed', 'false'); $('edit-posts-toggle').textContent = 'Edit posts'; syncPostEditing();
        }
        $('event-select').disabled = value;
        $('new-show').disabled = value || user?.role !== 'supervisor' || mode === 'loading';
        for (const button of $('show-list').querySelectorAll('[data-open-show]')) button.disabled = value;
        updateConnectionStatus();
        boardSetup.inert = readonly() || value;
        setupMaintenance.inert = readonly() || value;
        $('open-show-setup').disabled = readonly() || value;
        syncSetupWheelchairs();
        for (const id of ['save-indicator', 'dispatch-mode-save']) {
            const indicator = $(id); if (!indicator) continue;
            const failed = localSaveFailed || trainingSaveFailed;
            indicator.textContent = failed ? 'Changes not saved on this device. Download a show backup.' : '';
            indicator.dataset.error = String(failed); indicator.hidden = !failed;
        }
        for (const fieldset of dialog.querySelectorAll('fieldset')) fieldset.disabled = value || (fieldset.id === 'resource-checks' && (readonly() || !C.active(current?.calls.find(c => c.id === selectedCallId) || { stage: 'closed' })));
    }
    function updateConnectionStatus() {
        const badge = $('connection-state'), pending = queue.filter(entry => entry.status !== 'conflict').length;
        const conflicts = queue.filter(entry => entry.status === 'conflict').length;
        let text, state;
        if (localSaveFailed || trainingSaveFailed) { text = 'Not saved'; state = 'error'; }
        else if (mode === 'training') { text = 'Training'; state = 'training'; }
        else if (mode === 'loading') { text = 'Connecting…'; state = 'loading'; }
        else if (!user) { text = 'Sign in'; state = 'auth'; }
        else if (syncView?.accessDenied) { text = 'Access changed'; state = 'error'; }
        else if (syncView?.authRequired) { text = 'Sign in to sync'; state = 'auth'; }
        else if (syncView?.status === 'offline') { text = pending ? `Offline · ${pending} pending` : 'Offline'; state = 'offline'; }
        else if (conflicts) { text = `Review ${conflicts} ${conflicts === 1 ? 'change' : 'changes'}`; state = 'review'; }
        else if (localWrites) { text = 'Saving…'; state = 'syncing'; }
        else if (pending) { text = `Syncing ${pending}`; state = 'syncing'; }
        else if (syncView?.status === 'local' || Object.keys(syncView?.drafts || {}).length) { text = 'Saved locally'; state = 'local'; }
        else { text = syncView ? 'Synced' : 'Connected'; state = 'synced'; }
        if (badge.textContent !== text) badge.textContent = text;
        badge.dataset.state = state;
        badge.title = mode === 'training' ? 'Training mode. Changes are saved in this browser.' : `${syncLabel()}${user ? ` · ${user.username} (${roleLabel(user.role)})` : ''}${typeof liveBoard!=='undefined'&&liveBoard?.live?' · Live updates connected':''}`;
        badge.setAttribute('aria-label', `${text}. ${badge.title}`);
    }
    async function api(path, options = {}) {
        const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 10000);
        try {
            const response = await fetch('./api/' + path, { credentials: 'same-origin', cache: 'no-store', ...options, headers: { ...(options.body ? { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } : {}), ...options.headers }, signal: controller.signal });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) { const e = new Error(data.error || `Request failed (${response.status}).`); e.status = response.status; e.data = data; throw e; }
            return data;
        } finally { clearTimeout(timer); }
    }
    function saveTraining() {
        const i = training.events.findIndex(e => e.id === current.id);
        if (i < 0) training.events.push(current); else training.events[i] = current;
        training.audit[current.id] = audit;
        try { localStorage.setItem(localKey, JSON.stringify(training)); trainingSaveFailed = false; }
        catch { trainingSaveFailed = true; notify('Training changes could not be saved in this browser. Download a show backup before closing.', true); $('connection-state').textContent = 'Training: not saved'; }
        eventList = training.events;
    }
    function eventVenue(venueName) {
        return /^bill\s*graham(?:\s+civic\s+auditorium)?$/i.test(String(venueName || '').trim().replace(/[-_]+/g, ' ')) ? 'bill-graham' : '';
    }
    function applyCurrent() {
        if (!current) { setBusy(busy); renderAll(); return; }
        const venue = eventVenue(current.venueName);
        const displayBoard = {
            ...current.board,
            venue,
            venueBoardPosts: venue === 'bill-graham' && current.board.venue !== venue && !current.board.venueBoardPosts?.length
                ? [...defaultVenueBoardPosts] : current.board.venueBoardPosts
        };
        $('venue-tab').hidden = !venue;
        const paintKey = current.id + ':' + JSON.stringify(displayBoard);
        if (paintKey === lastBoardPaint) { renderAll(); return; }
        lastBoardPaint = paintKey;
        applying = true;
        try {
            const b = readBoard(displayBoard);
            teams = b.teams; locations = b.locations; handoffLog = []; savedNotes = b.notes;
            selectedVenue = b.venue; venueBoardPosts = b.venueBoardPosts; pitSide = b.pitSide; additionalVenueLocations = b.additionalVenueLocations;
            const note = $('shift-notes');
            if (note && note.value !== b.notes && !boardTimer) note.value = b.notes;
            if (!teams.some(t => t.id === selectedVenueTeam)) selectedVenueTeam = null;
            if (!venue && activeView === 'venue') original.setView('dispatch');
            refresh();
        } finally { applying = false; }
        renderAll();
    }
    function renderEvents() {
        if (current) { const meta = eventList.find(e => e.id === current.id); if (meta) Object.assign(meta, { name: current.name, date: current.date, venueName: current.venueName, status: current.status, revision: current.revision }); }
        const year = $('event-year').value || 'all';
        const years = [...new Set(eventList.map(e => e.date.slice(0, 4)))].sort().reverse();
        $('event-year').innerHTML = '<option value="all">All years</option>' + years.map(y => `<option value="${esc(y)}">${esc(y)}</option>`).join('');
        $('event-year').value = years.includes(year) ? year : 'all';
        const visible = eventList.filter(e => year === 'all' || e.date.startsWith(year) || e.id === current?.id).sort((a, b) => b.date.localeCompare(a.date));
        $('event-select').innerHTML = visible.length ? visible.map(e => `<option value="${esc(e.id)}"${current?.id === e.id ? ' selected' : ''}>${esc(e.name)}${e.status === 'closed' ? ': Closed' : ''}</option>`).join('') : '<option value="">No events available</option>';
        $('event-caption').textContent = current ? `${current.date}: ${current.venueName || 'Venue not set'}${current.status === 'closed' ? ': Closed' : ''}` : 'Choose a show to begin.';
        $('event-status-action').textContent = current?.status === 'closed' ? 'Reopen show' : 'Close show';
        $('event-status-action').hidden = user?.role !== 'supervisor';
        $('event-edit-action').hidden = user?.role !== 'supervisor';
        $('manage-users-action').hidden = mode !== 'shared' || user?.role !== 'supervisor';
        $('change-password-action').hidden = mode !== 'shared' || !user;
        $('signout-action').hidden = mode !== 'shared';
        $('training-example-action').hidden = mode !== 'training'; $('training-import-action').hidden = mode !== 'training';
        let bannerHTML = mode === 'training' ? '<strong>Training</strong>' : mode === 'shared' ? `<strong>${esc(user ? roleLabel(user.role) : 'Sign in')}</strong>${current?.status === 'closed' ? '<span>Show closed</span>' : ''}` : '';
        if (current?.status === 'closed' && mode === 'training') bannerHTML += '<span>Show closed</span>';
        banner.hidden = current?.status !== 'closed';
        if (mode === 'shared' && syncView) {
            const conflicts = queue.filter(entry => entry.status === 'conflict').length;
            if (syncView.status === 'offline') bannerHTML += '<span>Offline. Keep working. Changes will sync when connected.</span><button type="button" id="retry-save" class="secondary-btn">Retry sync</button>';
            if (syncView.authRequired) bannerHTML += '<span>Your changes are saved on this device.</span><button type="button" data-event-tool="signin" class="secondary-btn">Sign in to sync</button>';
            if (conflicts) bannerHTML += `<button type="button" data-event-tool="conflicts" class="secondary-btn">Review ${conflicts} conflicting ${conflicts === 1 ? 'change' : 'changes'}</button>`;
            banner.hidden = !(current?.status === 'closed' || syncView.status === 'offline' || syncView.authRequired || syncView.accessDenied || conflicts || localSaveFailed);
        }
        // Keep action buttons in place while a field blurs or another poll arrives.
        if (banner.innerHTML !== bannerHTML) banner.innerHTML = bannerHTML;
        renderShowMenu(); renderNavigation();
        setBusy(busy);
    }
    function renderNavigation() {
        const ready = workspaceReady && !!user && !user.mustChangePassword;
        const menu = screen === 'shows';
        showMenu.hidden = !ready || !menu; shell.hidden = !ready || menu; strip.hidden = true;
        eventMenu.hidden = !ready; boardSetupMenu.hidden = !ready || menu;
        headerNav.hidden = !ready;
        $('shows-home').setAttribute('aria-current', menu ? 'page' : 'false');
        $('top-manage-users').hidden = !ready || mode !== 'shared' || user?.role !== 'supervisor';
        $('signout-action').hidden = !ready || mode !== 'shared';
        document.body.classList.toggle('is-show-menu', menu || !ready);
        const heading = document.querySelector('.brand h1');
        heading.textContent = menu || !ready ? 'Shows' : current?.name || 'Dispatch board';
        heading.title = current && !menu ? `${current.name} · ${current.date} · ${current.venueName || 'Venue not set'}` : 'Shows';
        headerMeta.textContent = current && !menu ? current.venueName || current.date : 'Event EMS';
        liveBoard?.configure(current,user,mode==='shared'&&collaborativeFieldsEnabled,ready&&!menu);
        paintSharedEdits();
        if (menu || !ready) banner.hidden = true;
    }
    function renderShowMenu() {
        const venues = new Map(DEFAULT_VENUES.map(name => [venueKey(name), name]));
        for (const event of eventList) if (event.venueName?.trim() && !venues.has(venueKey(event.venueName))) venues.set(venueKey(event.venueName), event.venueName.trim());
        const filter = $('show-venue-filter'), selected = venues.has(filter.value) ? filter.value : 'all';
        setChoices(filter, '<option value="all">All venues</option>' + [...venues].map(([key, name]) => `<option value="${esc(key)}">${esc(name)}</option>`).join(''), selected);
        const shows = eventList.filter(event => filter.value === 'all' || venueKey(event.venueName) === filter.value).slice().sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
        const paint = JSON.stringify(shows.map(event => [event.id, event.name, event.venueName, event.date, event.status]));
        if (paint !== showListPaint) {
            showListPaint = paint;
            $('show-list').innerHTML = shows.map(event => `<tr role="row"><th scope="row" role="rowheader">${esc(event.name)}${event.status === 'closed' ? '<span class="show-closed">Closed</span>' : ''}</th><td role="cell" data-label="Venue">${esc(event.venueName || 'Venue not set')}</td><td role="cell" data-label="Date"><time datetime="${esc(event.date)}">${esc(dateFormat.format(new Date(event.date + 'T12:00:00Z')))}</time></td><td role="cell" class="show-dispatch-cell"><button type="button" class="primary-btn" data-open-show="${esc(event.id)}" aria-label="Dispatch ${esc(event.name)}">Dispatch</button></td></tr>`).join('');
        }
        $('show-menu-count').textContent = `${shows.length} ${shows.length === 1 ? 'show' : 'shows'}`;
        $('new-show').hidden = user?.role !== 'supervisor';
        $('show-menu-empty').hidden = !!shows.length;
        $('show-menu-empty').textContent = eventList.length ? 'No shows match this venue.' : user?.role === 'supervisor' ? 'Create a show to get started.' : 'No shows yet. Shows created by a manager will appear here.';
        $('show-menu-connection').hidden = mode !== 'shared' || (!syncView?.authRequired && syncView?.status !== 'offline');
        $('show-menu-connection').querySelector('span').textContent = syncView?.authRequired ? 'Sign in to sync your saved changes.' : 'Offline. Saved shows are available on this device.';
        $('show-menu-connection').querySelector('button').hidden = !syncView?.authRequired;
    }
    function setScreen(value) {
        screen = value; renderEvents();
    }
    async function showShows() {
        if (boardTimer) await flushBoard();
        if (dispatchModeActive) await exitDispatchMode(false);
        $('event-menu').open = false; setScreen('shows'); $('show-menu-title').focus({ preventScroll: true });
        if (mode === 'shared') { try { await refreshEventList(); } catch {} }
    }
    function callBucket(c) { return C.active(c) ? 'open' : 'closed'; }
    const rowCache = new Map(), expandedCalls = new Set(), expandedResources = new Set(), expandedEMS = new Set(), fieldDrafts = new Map(), fieldSaves = new Map(), rowErrors = new Map(), fieldTimers = new Map(), pressedResponses = new WeakMap();
    const liveAnnouncement=document.createElement('span');liveAnnouncement.className='sr-only';liveAnnouncement.setAttribute('role','status');liveAnnouncement.setAttribute('aria-live','polite');document.body.append(liveAnnouncement);
    const liveBoard=window.DispatchLive?new window.DispatchLive.Board({
        api,
        save:operation=>{const instance=activeEngine;return localWrite(instance.enqueue(operation));},
        onInvalid:(id,message)=>showRowError(id,message),
        onConnection:connected=>{$('connection-state').dataset.live=String(connected);updateConnectionStatus();},
        onReady:revision=>{if(activeEngine?.state&&revision!==activeEngine.state.confirmed.revision)void refreshSelected();},
        onDelta:async delta=>{const instance=activeEngine;if(instance?.eventId===delta.id&&!(await instance.acceptDelta(delta)))await refreshSelected(instance);},
        onAccess:()=>{if(activeEngine)void refreshSelected();},
        resolveControl:input=>{
            if(!input?.closest)return null;
            const row=input.closest('[data-call-id]');if(!row)return null;
            const select=input.closest('.searchable-select')?.querySelector('select'),field=select||input;
            const path=field.dataset.callField||(field.hasAttribute('data-outcome-select')?'resolution':field.hasAttribute('data-unit-select')?'unit':field.hasAttribute('data-row-response')||field.hasAttribute('data-unit-response')?'response':field.hasAttribute('data-row-resources')||field.hasAttribute('data-resource-team')?'resources':field.hasAttribute('data-row-ems')?'ems':null);
            return path?{callId:row.dataset.callId,path,control:input}:null;
        },
        getTarget:(id,path)=>{const refs=rowCache.get(id);return refs&&!refs.row.hidden?sharedTarget(refs,path):null;},
        fieldLabel:path=>sharedFieldNames[path]||path,
        announce:message=>{liveAnnouncement.textContent=message;}
    }):null;
    const sharedField=path=>!!(mode==='shared'&&collaborativeFieldsEnabled&&liveBoard&&window.DispatchFields.paths.includes(path));
    let rowEventId = null, previousFilter = null;
    const valueAt = (call, path) => { const keys = path.split('.'); return keys.length === 2 ? call[keys[0]]?.[keys[1]] ?? '' : call[path]; };
    const rowCall = id => current?.calls.find(c => c.id === id);
    const fieldKey = (id, path) => id + ':' + path;
    const sharedFieldNames = { record: 'call', reporter: 'reporting party', location: 'location', unit: 'unit assignment', response: 'response status', 'patient.age': 'age', 'patient.sex': 'sex', 'patient.chiefComplaint': 'CC / Notes', nature: 'nature of call', resolution: 'resolution', ems: '911 activation', 'ems.destination': 'transport destination', 'ems.agency': 'EMS agency', 'ems.unitIdentifier': 'responding apparatus/unit', resources: 'supporting resources' };
    const sharedEffects = { 'call.assign': ['unit','response'], 'call.reassign': ['unit','response'], 'call.release': ['unit','response'], 'call.progress': ['unit','response'], 'call.correctStage': ['unit','response'], 'call.ems': ['ems'], 'call.resource.add': ['unit','resources'], 'call.resource.complete': ['unit','resources'], 'call.resources': ['resources'], 'call.close': ['unit','response','resources','resolution'], 'call.cancel': ['unit','response','resources','resolution'], 'call.reopen': ['response','resolution'] };
    const sharedColor = actor => [...String(actor)].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 0) % 4;
    const sameUser = actor => String(actor).toLocaleLowerCase('en-US') === String(user?.username || '').toLocaleLowerCase('en-US');
    function sharedValue(call, path) {
        if (!call) return null;
        if (path === 'record') return call;
        if (path === 'unit') return [call.assignments, (call.resourceTasks || []).map(task => [task.id,task.teamId,task.name,task.completedAt])];
        if (path === 'response') return [call.stage,call.assignments.map(assignment => [assignment.teamId,assignment.stage,assignment.releasedAt,assignment.destination])];
        if (path === 'resources') return [call.resources,call.resourceTasks];
        if (path === 'ems') return call.timestamps.emsRequested;
        return valueAt(call,path) ?? '';
    }
    function receiveSharedEdits(confirmed, entries, seed = false) {
        if (!confirmed) return;
        if (seed || !sharedBaseline || sharedBaseline.id !== confirmed.id) {
            sharedBaseline = C.clone(confirmed); sharedMarks.clear(); sharedNotice = null; return;
        }
        if (confirmed.revision <= sharedBaseline.revision) return;
        const before = sharedBaseline, fresh = entries.filter(entry => !entry.pending && entry.revision > before.revision && entry.revision <= confirmed.revision).sort((a,b) => a.revision-b.revision);
        const stamps = new Map();
        for (const entry of fresh) {
            if (!entry.callId) {
                for (const change of entry.details?.boardFields || []) if (change.path[0] === 'teams') {
                    const teamId = change.path[1], path = change.path[2] || 'record';
                    stamps.set(`board:${teamId}:${path}`,{ teamId,path,actor:entry.actor,at:entry.at,revision:entry.revision,type:entry.type,until:Date.now()+sharedHighlightDuration });
                }
                continue;
            }
            const paths = new Set(['record', ...(sharedEffects[entry.type] || [])]);
            if (entry.type === 'call.patch'||entry.type==='call.collaborate') for (const change of entry.details?.changes || []) if (sharedFieldNames[change.field]) paths.add(change.field);
            if (entry.type === 'call.edit') for (const path of ['reporter','location','nature','patient.age','patient.sex','patient.chiefComplaint']) {
                if (JSON.stringify(valueAt(entry.details?.before || {},path)) !== JSON.stringify(valueAt(entry.details?.after || {},path))) paths.add(path);
            }
            for (const path of paths) stamps.set(fieldKey(entry.callId,path), { callId: entry.callId, path, actor: entry.actor, at: entry.at, revision: entry.revision, type: entry.type, until: Date.now()+sharedHighlightDuration });
            if (paths.has('unit')) {
                const related = [before.calls.find(call=>call.id===entry.callId),confirmed.calls.find(call=>call.id===entry.callId)].filter(Boolean);
                const teamIds = new Set(related.flatMap(call=>[...call.assignments,...(call.resourceTasks || [])].map(item=>item.teamId)));
                for (const teamId of teamIds) stamps.set(`board:${teamId}:status`,{teamId,path:'status',actor:entry.actor,at:entry.at,revision:entry.revision,type:entry.type,until:Date.now()+sharedHighlightDuration});
            }
        }
        const changedCalls = new Map();
        for (const [key, stamp] of stamps) {
            if (stamp.teamId) {
                const oldTeam = before.board.teams.find(team=>team.id===stamp.teamId), nextTeam = confirmed.board.teams.find(team=>team.id===stamp.teamId);
                const oldValue = stamp.path === 'record' ? oldTeam : oldTeam?.[stamp.path], nextValue = stamp.path === 'record' ? nextTeam : nextTeam?.[stamp.path];
                if (!stamp.actor || sameUser(stamp.actor) || JSON.stringify(oldValue) === JSON.stringify(nextValue)) { sharedMarks.delete(key); continue; }
                sharedMarks.set(key,stamp); changedCalls.set('board:'+stamp.teamId,{...stamp,label:'unit '+(nextTeam?.name || oldTeam?.name || stamp.teamId)}); continue;
            }
            const oldCall = before.calls.find(call => call.id === stamp.callId), nextCall = confirmed.calls.find(call => call.id === stamp.callId);
            if (!stamp.actor || sameUser(stamp.actor) || JSON.stringify(sharedValue(oldCall,stamp.path)) === JSON.stringify(sharedValue(nextCall,stamp.path))) { sharedMarks.delete(key); continue; }
            sharedMarks.set(key,stamp); changedCalls.set(stamp.callId,{...stamp,label:'call #'+(nextCall?.number || oldCall?.number)});
        }
        if (changedCalls.size) {
            const latest = [...changedCalls.values()].sort((a,b)=>b.revision-a.revision)[0];
            sharedNotice = { ...latest, text: `${latest.actor} ${latest.type === 'call.close' ? 'closed' : latest.type === 'call.create' ? 'added' : 'updated'} ${latest.label}`, color: sharedColor(latest.actor) };
        }
        sharedBaseline = C.clone(confirmed);
    }
    function sharedTarget(refs,path) {
        if (path === 'record') return { target: refs.row.querySelector('th') };
        if (path === 'unit') return { target: refs.row.querySelector('.row-unit-cell') };
        if (path === 'response') return { target: refs.row.querySelector('.response-cell') };
        if (path === 'resources' || path === 'ems') return { target: path === 'resources' ? refs.resources : refs.ems };
        const field = path === 'resolution' && refs.row.querySelector('.custom-outcome').hidden ? refs.outcomeSelect : refs.fields.get(path);
        if (!field) return null;
        const widget = searchableSelects.get(field);
        return { target: widget?.host || field.parentElement, control: widget?.input || field, field };
    }
    function sharedUnitTargets(stamp) {
        const control = stamp.path === 'location' || stamp.path === 'zone' ? $('location-'+stamp.teamId) : stamp.path === 'status' ? $('status-'+stamp.teamId) : null;
        return [{target:control?.parentElement,control}, {target:$(stamp.teamId)}, {target:document.querySelector(`[data-move-team="${CSS.escape(stamp.teamId)}"]`)}].filter(item=>item.target);
    }
    function clearSharedMarker(target, marker) {
        target.classList.remove('shared-edit-mark'); target.removeAttribute('data-shared-editor'); target.removeAttribute('data-shared-color');
        if (target.title === marker.appliedTitle) target.title = marker.baseTitle;
        if (marker.control) {
            const descriptions = (marker.control.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== marker.badge.id);
            if (descriptions.length) marker.control.setAttribute('aria-describedby',descriptions.join(' ')); else marker.control.removeAttribute('aria-describedby');
        }
        marker.badge.remove(); paintedSharedMarks.delete(target);
    }
    function paintSharedEdits() {
        if (sharedBaseline && sharedBaseline.id !== current?.id) { sharedBaseline = null; sharedMarks.clear(); sharedNotice = null; }
        const available = mode === 'shared' && screen === 'dispatch', now = Date.now(), desired = new Map();
        for (const [key, stamp] of sharedMarks) {
            if (stamp.until <= now) { sharedMarks.delete(key); continue; }
            if (!available) continue;
            const refs = stamp.teamId ? null : rowCache.get(stamp.callId); if (!stamp.teamId && (!refs || refs.row.hidden)) continue;
            const targets = stamp.teamId ? sharedUnitTargets(stamp) : [sharedTarget(refs,stamp.path)];
            for (const found of targets) {
            if (!found?.target || found.target.hidden) continue;
            const draft = fieldDrafts.get(fieldKey(stamp.callId,stamp.path));
            const queued = stamp.teamId ? !!boardTimer || queue.some(entry=>entry.operation.type === 'board.replace' || entry.operation.type === 'board.patch' && entry.operation.data.fields.some(field=>field.path[0]==='teams' && field.path[1]===stamp.teamId)) : queue.some(entry => entry.operation.callId === stamp.callId && (stamp.path === 'record' || entry.operation.type === 'call.patch' && entry.operation.data.fields.some(field => field.path === stamp.path) || (sharedEffects[entry.operation.type] || []).includes(stamp.path)));
            const focusedDraft = found.target.contains(document.activeElement) && (!found.field || String(found.control.value) !== String(valueAt(rowCall(stamp.callId), stamp.path) ?? ''));
            if (draft?.dirty || draft?.error || queued || focusedDraft || (activeChoice && activeChoice.select === found.field)) continue;
            desired.set(found.target,{...found,stamp,key});
            }
        }
        for (const [target, marker] of [...paintedSharedMarks]) if (!desired.has(target) || desired.get(target).stamp.revision !== marker.revision || desired.get(target).key !== marker.key) clearSharedMarker(target,marker);
        for (const [target, item] of desired) {
            const { stamp, control, key } = item;
            const description = `${stamp.actor} updated ${stamp.teamId ? 'unit '+({name:'name',status:'status',location:'location',zone:'location',mealBreak:'meal break',record:'record'}[stamp.path] || stamp.path) : sharedFieldNames[stamp.path]} at ${when(stamp.at)}`;
            let marker = paintedSharedMarks.get(target);
            if (!marker) {
                const badge = document.createElement('span'); badge.className = 'shared-editor-badge'; badge.id = 'shared-edit-'+(++sharedMarkerSequence);
                const initials = stamp.actor.split(/[\s._-]+/).filter(Boolean).map(part=>part[0]).join('').slice(0,2).toUpperCase() || stamp.actor.slice(0,2).toUpperCase();
                badge.innerHTML = `<span aria-hidden="true">${esc(initials)}</span><span class="sr-only">${esc(description)}</span>`;
                marker = { badge,control,key,revision:stamp.revision,baseTitle:target.title || '',appliedTitle:'' }; paintedSharedMarks.set(target,marker);
                target.classList.add('shared-edit-mark'); target.dataset.sharedEditor = stamp.actor; target.dataset.sharedColor = sharedColor(stamp.actor);
                if (control) control.setAttribute('aria-describedby',[(control.getAttribute('aria-describedby') || ''),badge.id].filter(Boolean).join(' '));
            }
            if (target.title !== marker.appliedTitle) marker.baseTitle = target.title || '';
            marker.appliedTitle = [marker.baseTitle,description].filter(Boolean).join('. '); target.title = marker.appliedTitle;
            if (!target.contains(marker.badge)) target.append(marker.badge);
        }
        const showNotice = available && sharedNotice && sharedNotice.until > now;
        sharedStatus.hidden = !showNotice; headerMeta.hidden = !!showNotice;
        if (showNotice) {
            if (sharedStatus.textContent !== sharedNotice.text) sharedStatus.textContent = sharedNotice.text;
            sharedStatus.dataset.sharedColor = sharedNotice.color; sharedStatus.title = `${sharedNotice.text} at ${when(sharedNotice.at)}. Synced changes are highlighted briefly.`;
        } else if (sharedNotice?.until <= now) sharedNotice = null;
    }
    const nextResponse = stage => ({ dispatched: ['onscene', 'On scene'], onscene: ['transporting', 'Transport'], transporting: ['arrived', 'Arrived'], arrived: ['release', 'Clear unit'] }[stage]);

    function setChoices(select, html, value) {
        if (document.activeElement === select) return;
        if (select.dataset.options !== html) { select.innerHTML = html; select.dataset.options = html; }
        select.value = value;
    }
    const searchableSelects = new WeakMap();
    let activeChoice = null, choiceItems = [], choiceIndex = -1;
    const choicePopup = document.createElement('div'); choicePopup.className = 'call-choice-popup'; choicePopup.hidden = true;
    choicePopup.innerHTML = '<ul id="call-choice-list" role="listbox"></ul><p class="choice-empty" hidden>No matches. Try a different word.</p><span id="call-choice-status" class="sr-only" role="status" aria-live="polite"></span>';
    document.body.append(choicePopup);
    const choiceList = choicePopup.querySelector('ul');
    const choiceLabel = select => [...select.querySelectorAll('option')].find(option => option.value === select.value)?.textContent || select.title || '';
    const choiceWords = value => String(value).toLocaleLowerCase('en-US').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
    function closeChoice(preserveDraft = false) {
        if (!activeChoice) return;
        const widget = activeChoice; activeChoice = null;
        if (!preserveDraft && widget.field) {
            const key = fieldKey(widget.field.dataset.callId, widget.field.dataset.callField), draft = fieldDrafts.get(key);
            if (draft && !draft.dirty && !draft.error) fieldDrafts.delete(key);
        }
        widget.input.value = choiceLabel(widget.select); widget.input.placeholder = 'Type to search';
        widget.input.setAttribute('aria-expanded', 'false'); widget.input.removeAttribute('aria-activedescendant');
        choicePopup.hidden = true; choiceItems = []; choiceIndex = -1;
    }
    function positionChoice() {
        if (!activeChoice) return;
        const rect = activeChoice.input.getBoundingClientRect(), viewport = window.visualViewport;
        const left = viewport?.offsetLeft || 0, top = viewport?.offsetTop || 0;
        const width = viewport?.width || window.innerWidth, bottom = top + (viewport?.height || window.innerHeight);
        if (!rect.width || rect.bottom < top || rect.top > bottom || rect.right < left || rect.left > left + width) { closeChoice(); return; }
        const popupWidth = Math.min(Math.max(rect.width, 310), width - 24);
        const below = bottom - rect.bottom - 12, above = rect.top - top - 12, upwards = below < 180 && above > below;
        choicePopup.style.width = popupWidth + 'px';
        choicePopup.style.left = Math.max(left + 12, Math.min(rect.left, left + width - popupWidth - 12)) + 'px';
        choicePopup.style.maxHeight = Math.max(48, Math.min(320, upwards ? above : below)) + 'px';
        choicePopup.style.top = (upwards ? Math.max(top + 12, rect.top - 6 - choicePopup.getBoundingClientRect().height) : rect.bottom + 6) + 'px';
    }
    function highlightChoice(index, scroll = true) {
        choiceIndex = index;
        const options = [...choiceList.querySelectorAll('[role="option"]')];
        for (const [i, option] of options.entries()) {
            option.classList.toggle('is-active', i === index); option.setAttribute('aria-selected', String(i === index));
        }
        if (options[index]) {
            activeChoice.input.setAttribute('aria-activedescendant', options[index].id);
            if (scroll) options[index].scrollIntoView({ block: 'nearest' });
        } else activeChoice.input.removeAttribute('aria-activedescendant');
    }
    function filterChoices(query) {
        if (!activeChoice) return;
        const words = choiceWords(query);
        choiceItems = [...activeChoice.select.querySelectorAll('option')].filter(option => !option.disabled && !option.hidden).map(option => ({ value: option.value, label: option.value === '' ? 'Clear outcome' : option.textContent })).filter(option => words.every(word => choiceWords(option.label).join(' ').includes(word)));
        choiceList.innerHTML = choiceItems.map((option, index) => `<li id="call-choice-${index}" role="option" data-choice-index="${index}" aria-selected="false">${esc(option.label)}</li>`).join('');
        choicePopup.querySelector('.choice-empty').hidden = !!choiceItems.length;
        choicePopup.querySelector('[role="status"]').textContent = choiceItems.length ? `${choiceItems.length} ${choiceItems.length === 1 ? 'choice' : 'choices'} available` : 'No matching choices';
        const selected = query ? 0 : choiceItems.findIndex(option => option.value === activeChoice.select.value);
        highlightChoice(choiceItems.length ? Math.max(0, selected) : -1, false);
        positionChoice();
        if (choiceIndex >= 0) choiceList.querySelectorAll('[role="option"]')[choiceIndex]?.scrollIntoView({ block: 'nearest' });
    }
    function openChoice(widget, query = '') {
        if (widget.select.disabled) return;
        if (activeChoice && activeChoice !== widget) closeChoice();
        if (widget.field) beginField(widget.field);
        activeChoice = widget; widget.input.value = query; widget.input.placeholder = 'Type to search';
        widget.input.setAttribute('aria-expanded', 'true');
        choiceList.setAttribute('aria-label', widget.select.getAttribute('aria-label') || 'Choices');
        choicePopup.hidden = false; filterChoices(query);
    }
    async function chooseChoice(index) {
        const widget = activeChoice, item = choiceItems[index];
        if (!widget || !item || widget.select.disabled || readonly()) return;
        closeChoice(true); widget.select.value = item.value;
        if (widget.select.dataset.callField) await commitField(widget.select);
        else await changeOutcome(widget.select);
        renderCalls();
    }
    function syncSearchChoice(select) {
        let widget = searchableSelects.get(select);
        if (!widget) {
            const host = document.createElement('div'); host.className = 'searchable-select';
            host.innerHTML = `<input class="search-choice-input" data-search-choice="${esc(select.dataset.callField || 'resolution')}" type="text" role="combobox" aria-haspopup="listbox" aria-autocomplete="list" aria-expanded="false" aria-controls="call-choice-list" autocomplete="off" spellcheck="false" placeholder="Type to search"><button class="search-choice-toggle" type="button" tabindex="-1" aria-label="Show choices"><span aria-hidden="true">⌄</span></button>`;
            select.parentElement.insertBefore(host, select); host.append(select); select.hidden = true; select.setAttribute('aria-hidden', 'true'); select.setAttribute('tabindex', '-1');
            const field = select.dataset.callField ? select : rowCache.get(select.closest('[data-call-id]').dataset.callId)?.fields.get('resolution');
            widget = { host, select, field, input: host.querySelector('input'), toggle: host.querySelector('button') }; searchableSelects.set(select, widget);
            const w = widget;
            w.input.addEventListener('focus', () => openChoice(w));
            w.input.addEventListener('click', () => { if (activeChoice !== w) openChoice(w); });
            w.input.addEventListener('input', () => activeChoice === w ? filterChoices(w.input.value) : openChoice(w, w.input.value));
            w.input.addEventListener('blur', () => { if (activeChoice === w) closeChoice(); });
            w.toggle.addEventListener('mousedown', event => event.preventDefault());
            w.toggle.addEventListener('click', () => { if (activeChoice === w) closeChoice(); else { w.input.focus(); if (activeChoice !== w) openChoice(w); } });
            w.input.addEventListener('keydown', event => {
                if (event.isComposing) return;
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault(); event.stopPropagation();
                    if (activeChoice !== w) openChoice(w);
                    else if (choiceItems.length) highlightChoice(Math.max(0, Math.min(choiceItems.length - 1, choiceIndex + (event.key === 'ArrowDown' ? 1 : -1))));
                } else if (event.key === 'Enter') {
                    event.preventDefault(); event.stopPropagation();
                    if (activeChoice !== w) openChoice(w); else return chooseChoice(choiceIndex);
                } else if (event.key === 'Escape' && activeChoice === w) { event.preventDefault(); event.stopPropagation(); closeChoice(); }
                else if (event.key === 'Tab' && activeChoice === w) closeChoice();
            });
        }
        widget.input.disabled = select.disabled; widget.toggle.disabled = select.disabled;
        widget.input.setAttribute('aria-label', select.getAttribute('aria-label') || 'Choose value');
        widget.toggle.setAttribute('aria-label', 'Show choices: ' + (select.getAttribute('aria-label') || 'Choose value'));
        widget.input.title = select.title || choiceLabel(select);
        if (activeChoice !== widget) widget.input.value = choiceLabel(select);
        else if (select.disabled) closeChoice();
    }
    choicePopup.addEventListener('mousedown', event => event.preventDefault());
    choicePopup.addEventListener('click', event => { const option = event.target.closest('[data-choice-index]'); if (option) return chooseChoice(Number(option.dataset.choiceIndex)); });
    document.addEventListener('pointerdown', event => { if (activeChoice && !activeChoice.host.contains(event.target) && !choicePopup.contains(event.target)) closeChoice(); });
    document.addEventListener('scroll', event => { if (activeChoice && !choicePopup.contains(event.target)) positionChoice(); }, true);
    window.addEventListener('resize', positionChoice);
    window.visualViewport?.addEventListener('resize', positionChoice);
    const TEAM_COLOR_SYMBOLS = { green: '🟢', red: '🔴', yellow: '🟡', amber: '🟠', blue: '🔵' };
    const teamOptionsCache = new WeakMap();
    function colorTeam(node, teamId) {
        if (!node) return;
        const state = C.teamState(current, teamId); node.dataset.teamColor = state.color;
        return state;
    }
    function syncTeamOptions(select, placeholder, selected = select.value || '', excluded = new Set(), showPlace = false) {
        let cache = teamOptionsCache.get(select);
        if (!cache) { cache = new Map(); teamOptionsCache.set(select, cache); }
        let blank = cache.get('');
        if (!blank) { blank = document.createElement('option'); blank.setAttribute('value', ''); select.append(blank); cache.set('', blank); }
        blank.textContent = placeholder;
        for (const team of current.board.teams.filter(t => !excluded.has(t.id))) {
            let option = cache.get(team.id);
            if (!option) { option = document.createElement('option'); option.setAttribute('value', team.id); select.append(option); cache.set(team.id, option); }
            const state = C.teamState(current, team.id);
            const count = state.responseCount + state.resourceCount;
            option.textContent = showPlace ? `${TEAM_COLOR_SYMBOLS[state.color]} ${team.name}: ${currentTeamLocation(team.id)}` : `${TEAM_COLOR_SYMBOLS[state.color]} ${team.name}: ${state.label}${count ? `: ${count} active` : ''}`;
            option.dataset.teamColor = state.color; option.disabled = C.workForTeam(current, team.id).some(work => work.type === 'response' && work.assignment.attachedToTeamId);
            option.style.color = `var(--${{green:'success-text',red:'danger-text',yellow:'resource-text',amber:'transport-text',blue:'medical-text'}[state.color]})`;
        }
        for (const [id, option] of cache) if (id && (excluded.has(id) || !current.board.teams.some(t => t.id === id))) { option.remove(); cache.delete(id); }
        select.value = cache.has(selected) ? selected : '';
    }
    function currentTeamLocation(teamOrId) {
        const id = typeof teamOrId === 'string' ? teamOrId : teamOrId?.id;
        const team = teams.find(t => t.id === id) || current?.board.teams.find(t => t.id === id);
        return team ? (selectedVenue === 'bill-graham' ? venuePostForTeam(team)?.name : '') || teamLocationName(team) : 'Unassigned';
    }
    function isClinicDestination(value) {
        return /^(?:main\s*medical|main\s*clinic|clinic)(?:\s*[:(].*)?$/i.test(String(value || '').trim());
    }
    function arrivalDestination(call, explicitClinic = false) {
        return explicitClinic ? 'Main Medical' : String(C.effectiveDestination(call) || 'Main Medical').trim();
    }
    function inClinicCare(call) {
        if (!C.active(call) || call.stage === 'pending' || C.assigned(call).length) return false;
        const last = [...call.assignments].filter(a => a.releasedAt !== null).sort((a, b) => b.releasedAt - a.releasedAt)[0];
        return !!last && last.stage === 'arrived' && isClinicDestination(last.destination || arrivalDestination(call));
    }
    function unitForRow(call) { return C.assigned(call)[0] || null; }
    function elapsedResponse(start, now = Date.now()) {
        const seconds = Math.max(0, Math.floor((now - start) / 1000));
        const pad = value => String(value).padStart(2, '0');
        return seconds >= 3600 ? `${Math.floor(seconds / 3600)}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}` : `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
    }
    function renderResponseTimers(now = Date.now()) {
        if (!current) return;
        for (const [id, refs] of rowCache) {
            const call = rowCall(id); if (!call || refs.row.hidden) continue;
            const first = unitForRow(call), since = first?.stageSince || first?.assignedAt || (call.stage === 'pending' ? call.createdAt : null);
            refs.elapsed.hidden = !since || !C.active(call); refs.separator.hidden = refs.elapsed.hidden;
            if (since && C.active(call)) refs.elapsed.textContent = elapsedResponse(since, now);
            refs.elapsed.dataset.teamId = first?.teamId || '';
            refs.elapsed.title = first ? `Elapsed in this response stage for first assigned team ${first.name}` : 'Waiting since this call was created';
            refs.elapsed.setAttribute('aria-label', `Elapsed ${refs.elapsed.textContent} in ${refs.stage.textContent} for call ${call.number}`);
        }
    }
    function createCallRow(call) {
        const row = document.createElement('tr'); row.className = 'dispatch-call-row'; row.dataset.callId = call.id;
        row.setAttribute('role', 'row');
        row.innerHTML = `<th scope="row" class="row-call-id"><span class="call-number"></span><span class="row-save"></span></th><td class="row-reporter-cell"><select data-call-field="reporter"></select></td>
            <td><textarea class="row-location long-text" data-call-field="location" rows="1" maxlength="120"></textarea></td>
            <td class="row-unit-cell"><select class="row-unit" data-unit-select></select><div class="row-team-identifiers"><div class="unit-response-lead"><button type="button" class="unit-attach-button" data-row-attach aria-label="Add units to this response" hidden>+</button></div></div></td>
            <td class="response-cell"><div class="response-inline"><div class="response-status"><span class="row-stage"></span><span class="response-separator"> </span><span class="row-elapsed" role="timer" aria-live="off"></span></div><button type="button" class="response-button" data-row-response></button></div></td>
            <td><input class="row-age" data-call-field="patient.age" inputmode="decimal" maxlength="5"></td>
            <td><select class="row-sex" data-call-field="patient.sex"><option value="Unknown">U</option><option value="Female">F</option><option value="Male">M</option><option value="Intersex">X</option></select></td>
            <td><textarea class="row-complaint long-text" data-call-field="patient.chiefComplaint" rows="1" maxlength="500"></textarea></td>
            <td><select data-call-field="nature"></select></td>
            <td><select data-outcome-select aria-label="Outcome / resolution"></select><div class="custom-outcome" hidden><textarea class="long-text" data-call-field="resolution" rows="1" maxlength="200" aria-label="Other outcome / resolution"></textarea></div></td>
            <td><div class="call-row-actions"><button type="button" class="row-ems-button" data-row-ems aria-expanded="false">911</button><button type="button" class="row-resource-button" data-row-resources aria-expanded="false">Resources</button><button type="button" class="row-more-button" data-row-more aria-expanded="false">More</button><button type="button" class="row-close-button" data-row-close>Close</button></div></td>`;
        const alert = document.createElement('tr'); alert.className = 'call-row-alert'; alert.dataset.callId = call.id; alert.hidden = true; alert.innerHTML = '<td colspan="11" role="alert"></td>';
        const emsPanel = document.createElement('tr'); emsPanel.className = 'call-ems-row'; emsPanel.dataset.callId = call.id; emsPanel.hidden = true;
        emsPanel.id = `call-${call.id}-ems`;
        emsPanel.innerHTML = '<td colspan="11"><p class="ems-details-heading">EMS response details</p><div class="ems-details"></div></td>';
        const extra = document.createElement('tr'); extra.className = 'call-extra-row'; extra.dataset.callId = call.id; extra.hidden = true;
        extra.id = `call-${call.id}-details`;
        extra.innerHTML = '<td colspan="11"><div class="call-extra-tools"><button type="button" class="text-btn" data-row-tool="history">Activity history</button><button type="button" class="text-btn" data-row-tool="correct">Correct response status</button><button type="button" class="text-btn" data-row-tool="print">Print call record</button><button type="button" class="text-btn danger-text" data-row-tool="cancel">Cancel call</button><button type="button" class="text-btn" data-row-tool="reopen">Reopen call</button></div></td>';
        const resourcePanel = document.createElement('tr'); resourcePanel.className = 'call-resource-row'; resourcePanel.dataset.callId = call.id; resourcePanel.hidden = true;
        resourcePanel.id = `call-${call.id}-resources`;
        resourcePanel.innerHTML = `<td colspan="11"><form class="resource-task-form" aria-label="Resource assignment"><div class="resource-choice"><select name="resource" data-resource-needed required aria-label="Select resource"><option value="">Select resource</option>${options(C.RESOURCES.filter(resource => resource !== 'Supervisor'), '')}<option value="__other__">Other</option></select><label class="other-resource-field" hidden><span class="sr-only">Other resource</span><textarea class="long-text" name="otherResource" data-other-resource maxlength="100" rows="1"></textarea></label></div><select name="teamId" data-resource-team required aria-label="Select unit"></select><button type="submit" class="primary-btn" data-resource-add>Assign unit</button></form><p class="resource-legacy" hidden></p><ul class="resource-task-list"></ul><details class="row-unit-management"><summary>Response units</summary><div class="unit-response-list"></div></details></td>`;
        for (const [index, cell] of [...row.querySelectorAll('th,td')].entries()) {
            cell.dataset.label = callColumnLabels[index];
            cell.setAttribute('role', index === 0 ? 'rowheader' : 'cell');
            for (const field of cell.querySelectorAll('input,select,textarea')) {
                if (!field.hasAttribute('aria-label')) field.setAttribute('aria-label', callColumnLabels[index]);
            }
        }
        for (const panel of [alert, emsPanel, extra, resourcePanel]) {
            panel.setAttribute('role', 'row');
            panel.querySelector('td').setAttribute('role', 'cell');
        }
        const fields = new Map([...row.querySelectorAll('[data-call-field]')].map(n => [n.dataset.callField, n]));
        const refs = { row, extra, resourcePanel, emsPanel, alert, fields, unit: row.querySelector('[data-unit-select]'), attach: row.querySelector('[data-row-attach]'), response: row.querySelector('[data-row-response]'), number: row.querySelector('.call-number'), stage: row.querySelector('.row-stage'), status: row.querySelector('.response-status'), elapsed: row.querySelector('.row-elapsed'), separator: row.querySelector('.response-separator'), save: row.querySelector('.row-save'), ems: row.querySelector('[data-row-ems]'), outcomeSelect: row.querySelector('[data-outcome-select]'), resources: row.querySelector('[data-row-resources]'), more: row.querySelector('[data-row-more]'), close: row.querySelector('[data-row-close]'), teamLabels: new Map(), unitRows: new Map(), taskRows: new Map() };
        refs.more.setAttribute('aria-controls', extra.id);
        refs.resources.setAttribute('aria-controls', resourcePanel.id);
        refs.ems.setAttribute('aria-controls', emsPanel.id);
        for (const [path, input] of fields) registerCallField(input, call.id, path);
        rowCache.set(call.id, refs); $('call-list').append(row, alert, emsPanel, resourcePanel, extra); return refs;
    }
    function registerCallField(input, callId, path) { input.dataset.callId = callId; input.id = `call-${callId}-${path.replaceAll('.', '-')}`; }
    function updateAssignedTeamLabels(call, refs) {
        const primary = call.assignments[0], entries = new Map();
        if (primary) entries.set(primary.teamId, { name: primary.name, primary: true, cleared: primary.releasedAt !== null });
        for (const a of C.assigned(call)) if (!entries.has(a.teamId)) entries.set(a.teamId, { name: a.name, primary: false, attached: !!a.attachedToTeamId, response: true });
        const tasks = C.active(call) ? C.activeTasks(call) : call.resourceTasks || [];
        for (const task of tasks) if (!entries.has(task.teamId)) entries.set(task.teamId, { name: task.name, primary: false });
        const container = refs.row.querySelector('.row-team-identifiers');
        for (const [id, entry] of entries) {
            let tag = refs.teamLabels.get(id);
            if (!tag) { tag = document.createElement('span'); refs.teamLabels.set(id, tag); }
            tag.className = 'assigned-team-identifier ' + (entry.primary ? 'primary-team-identifier' : 'support-team-identifier');
            tag.textContent = entry.name + (entry.primary || entry.response && !entry.attached ? '' : entry.attached ? ' (Attached)' : ' (Support)');
            const state = colorTeam(tag, id); tag.title = `${entry.name}: ${state.label}${entry.cleared ? ' (Cleared from this call)' : ''}: ${currentTeamLocation(id)}`;
            if (id === unitForRow(call)?.teamId) {
                const lead = refs.row.querySelector('.unit-response-lead'); lead.append(tag, refs.attach); container.append(lead);
            } else if (entry.attached) {
                let attached = tag.parentElement;
                if (!attached?.classList.contains('unit-attachment')) {
                    attached = document.createElement('span'); attached.className = 'unit-attachment';
                    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'unit-detach-button'; remove.textContent = '−'; remove.dataset.rowDetach = ''; remove.dataset.teamId = id;
                    attached.append(tag, remove);
                }
                const remove = attached.querySelector('[data-row-detach]');
                remove.disabled = readonly(); remove.setAttribute('aria-label', `Detach and free ${entry.name} from call #${call.number}`); remove.title = `Detach and free ${entry.name}`;
                container.append(attached);
            } else {
                const old = tag.parentElement;
                if (old?.classList.contains('unit-attachment')) { tag.remove(); old.remove(); }
                container.append(tag);
            }
        }
        for (const [id, tag] of refs.teamLabels) if (!entries.has(id)) {
            if (tag.parentElement?.classList.contains('unit-attachment')) tag.parentElement.remove(); else tag.remove();
            refs.teamLabels.delete(id);
        }
        const lead = unitForRow(call);
        refs.attach.hidden = !C.active(call) || !lead;
        refs.attach.disabled = readonly();
        refs.attach.dataset.leadTeamId = lead?.attachedToTeamId || lead?.teamId || '';
        refs.attach.setAttribute('aria-label', `Add units or a supervisor to ${lead?.name || 'this response'} on call #${call.number}`);
        refs.attach.title = 'Attach additional units or a supervisor';
        refs.attach.setAttribute('aria-haspopup', 'listbox');
        const responders = C.assigned(call).filter(a => !a.attachedToTeamId), management = refs.resourcePanel.querySelector('.row-unit-management'); management.hidden = responders.length < 2;
        for (const a of responders) {
            let item = refs.unitRows.get(a.teamId);
            if (!item) { item = document.createElement('div'); item.className = 'unit-response-item'; item.innerHTML = '<strong></strong><span></span><button type="button" class="secondary-btn" data-unit-response></button>'; refs.resourcePanel.querySelector('.unit-response-list').append(item); refs.unitRows.set(a.teamId, item); }
            colorTeam(item, a.teamId); item.querySelector('strong').textContent = a.name; item.querySelector('span').textContent = C.STAGES[a.stage];
            const next = nextResponse(a.stage), button = item.querySelector('[data-unit-response]');
            button.hidden = !next; button.textContent = next?.[1] || ''; button.dataset.nextStage = next?.[0] || ''; button.dataset.teamId = a.teamId; button.disabled = readonly();
        }
        for (const [id, item] of refs.unitRows) if (!responders.some(a => a.teamId === id)) { item.remove(); refs.unitRows.delete(id); }
    }
    function updateOutcome(call, refs) {
        const custom = refs.outcomeSelect.dataset.custom === 'true' || !!call.resolution && !OUTCOMES.includes(call.resolution);
        setChoices(refs.outcomeSelect, '<option value="">Select outcome</option>' + options(OUTCOMES, call.resolution) + '<option value="__other__">Other</option>', custom ? '__other__' : call.resolution || '');
        refs.row.querySelector('.custom-outcome').hidden = !custom;
        refs.outcomeSelect.disabled = readonly(); refs.outcomeSelect.title = call.resolution;
        refs.outcomeSelect.setAttribute('aria-label', `Outcome / resolution for call ${call.number}`);
    }
    function supportingExclusions(call) { return new Set([call.assignments[0]?.teamId, ...C.assigned(call).map(a => a.teamId)]); }
    function updateResourcePanel(call, refs) {
        const panel = refs.resourcePanel, select = panel.querySelector('[data-resource-team]');
        const excluded = supportingExclusions(call), eligible = current.board.teams.filter(t => !excluded.has(t.id));
        syncTeamOptions(select, eligible.length ? 'Select unit' : 'No supporting units', select.value, excluded, true); colorTeam(select, select.value);
        select.disabled = readonly() || !C.active(call) || !eligible.length;
        panel.querySelector('[data-resource-needed]').disabled = readonly() || !C.active(call);
        panel.querySelector('[data-other-resource]').disabled = readonly() || !C.active(call);
        panel.querySelector('[data-resource-add]').disabled = readonly() || !C.active(call) || !eligible.length;
        const legacy = panel.querySelector('.resource-legacy'); legacy.hidden = !call.resources?.length; legacy.textContent = call.resources?.length ? 'Unassigned: ' + call.resources.join(', ') : '';
        for (const task of call.resourceTasks || []) {
            let item = refs.taskRows.get(task.id);
            if (!item) { item = document.createElement('li'); item.className = 'resource-task'; item.innerHTML = '<span class="resource-task-needed"></span><strong class="resource-task-team"></strong><span class="resource-task-state"></span><button type="button" class="secondary-btn" data-task-complete>Complete task</button>'; panel.querySelector('.resource-task-list').append(item); refs.taskRows.set(task.id, item); }
            const team = item.querySelector('.resource-task-team'); team.textContent = task.name; colorTeam(team, task.teamId); colorTeam(item, task.teamId);
            item.querySelector('.resource-task-needed').textContent = task.resource;
            item.querySelector('.resource-task-state').textContent = task.completedAt ? 'Completed' : '';
            item.dataset.completed = String(task.completedAt !== null);
            const button = item.querySelector('[data-task-complete]'); button.dataset.taskId = task.id; button.hidden = task.completedAt !== null; button.disabled = readonly() || !C.active(call);
        }
    }
    function updateCallRow(call, refs) {
        const canEdit = !readonly(), live = C.active(call), first = unitForRow(call), clinic = inClinicCare(call);
        refs.row.dataset.stage = clinic ? 'cliniccare' : live ? first?.stage || call.stage : call.stage;
        refs.row.classList.toggle('is-selected', call.id === selectedCallId);
        refs.row.dataset.expanded = String(expandedCalls.has(call.id) || expandedResources.has(call.id) || expandedEMS.has(call.id));
        refs.extra.setAttribute('aria-label', `More for call ${call.number}`); refs.resourcePanel.setAttribute('aria-label', `Resources for call ${call.number}`);
        refs.emsPanel.setAttribute('aria-label', `EMS response details for call ${call.number}`);
        refs.number.textContent = queue.some(e => e.operation.type === 'call.create' && e.operation.callId === call.id) ? 'New' : '#' + call.number;
        refs.number.setAttribute('aria-label', `Call ${call.number}`);
        const pendingCall = queue.filter(entry => entry.operation.callId === call.id);
        refs.save.textContent = pendingCall.some(entry => entry.status === 'conflict') ? 'Review' : pendingCall.length ? 'Local' : '';
        refs.save.setAttribute('aria-label', pendingCall.some(entry => entry.status === 'conflict') ? 'This change needs review' : pendingCall.length ? 'Saved on this device; waiting to sync' : '');
        const emsBox = refs.emsPanel.querySelector('.ems-details');
        emsBox.hidden = !call.timestamps.emsRequested;
        if (call.timestamps.emsRequested && !refs.fields.has('ems.destination')) {
            emsBox.innerHTML = '<div class="ems-inline-fields" aria-label="EMS details"><label><span>Transport destination</span><textarea class="long-text" data-call-field="ems.destination" maxlength="100" rows="1"></textarea></label><label><span>EMS agency</span><input data-call-field="ems.agency" maxlength="100"></label><label><span>Responding apparatus/unit</span><input data-call-field="ems.unitIdentifier" maxlength="100"></label></div>';
            for (const input of emsBox.querySelectorAll('[data-call-field]')) { registerCallField(input, call.id, input.dataset.callField); refs.fields.set(input.dataset.callField, input); }
        }
        const fieldLabels = { 'patient.chiefComplaint': 'CC / Notes', reporter: 'Reporting party', resolution: 'Outcome / resolution', 'ems.destination': 'Transport destination', 'ems.agency': 'EMS agency', 'ems.unitIdentifier': 'Responding apparatus/unit' };
        for (const [path, input] of refs.fields) {
            const draft = fieldDrafts.get(fieldKey(call.id, path));
            input.setAttribute('aria-label', `${fieldLabels[path] || path.replace('patient.', '')} for call ${call.number}`);
            if (path === 'reporter') setChoices(input, options(C.REPORTERS, call.reporter), call.reporter);
            if (path === 'nature') setChoices(input, (C.NATURES.includes(call.nature) ? '' : `<option value="${esc(call.nature)}" disabled hidden>${esc(call.nature)}</option>`) + options(C.NATURES, call.nature), call.nature);
            const nextValue = valueAt(call, path) ?? '', editing = document.activeElement === input;
            if(sharedField(path))liveBoard.bind(call,path,input);
            else if (!editing) input.value = draft?.dirty || draft?.error ? draft.value ?? input.value : nextValue;
            else if (!draft?.dirty && !draft?.error && !fieldSaves.has(fieldKey(call.id,path)) && !queue.some(entry => entry.operation.callId === call.id && entry.operation.type === 'call.patch' && entry.operation.data.fields.some(field => field.path === path))) {
                // A field left focused after saving is still eligible for shared updates.
                // Preserve its caret and move its clean editing baseline to the new value.
                if (input.value !== String(nextValue)) {
                    const start = input.selectionStart, end = input.selectionEnd, atEnd = start === input.value.length && end === start;
                    input.value = nextValue;
                    if (typeof input.setSelectionRange === 'function' && start !== null && start !== undefined) input.setSelectionRange(atEnd ? input.value.length : Math.min(start,input.value.length), atEnd ? input.value.length : Math.min(end,input.value.length));
                }
                if (draft) draft.expected = C.clone(nextValue);
            }
            input.disabled = !canEdit; input.title = path === 'patient.sex' ? call.patient.sex : String(valueAt(call, path) ?? '');
        }
        syncTeamOptions(refs.unit, 'Assign', '');
        refs.unit.hidden = call.assignments.length > 0;
        refs.unit.disabled = !canEdit || !live || call.assignments.length > 0; refs.unit.setAttribute('aria-label', `Dispatch a team to call ${call.number}`);
        colorTeam(refs.unit, first?.teamId);
        updateAssignedTeamLabels(call, refs); updateOutcome(call, refs);
        for (const select of [refs.fields.get('reporter'), refs.fields.get('nature'), refs.outcomeSelect]) syncSearchChoice(select);
        const next = first ? nextResponse(first.stage) : null;
        refs.stage.textContent = clinic ? 'In clinic care' : live && !first ? call.stage === 'pending' ? 'Pending' : 'Unassigned' : first?.stage === 'arrived' && live ? isClinicDestination(first.destination || arrivalDestination(call)) ? 'At clinic' : 'Arrived' : C.STAGES[live ? first?.stage || call.stage : call.stage];
        refs.stage.title = clinic ? 'Patient remains at Main Medical under clinic staff care' : first?.stage === 'arrived' ? 'Arrived at ' + (first.destination || C.effectiveDestination(call)) : refs.stage.textContent;
        colorTeam(refs.status, first?.teamId); if (clinic) refs.status.dataset.teamColor = 'blue';
        refs.response.hidden = !live || !next; refs.response.textContent = next?.[1] || ''; refs.response.dataset.nextStage = next?.[0] || ''; refs.response.dataset.teamId = first?.teamId || ''; refs.response.disabled = !canEdit;
        colorTeam(refs.response, first?.teamId);
        refs.response.setAttribute('aria-label', `${next?.[1] || 'Response'}${first ? ' for unit ' + first.name : ''} on call ${call.number}`);
        const emsActivated = !!call.timestamps.emsRequested, emsExpanded = emsActivated && expandedEMS.has(call.id);
        refs.ems.textContent = emsActivated ? '911 ✓' : '911'; refs.ems.dataset.activated = String(emsActivated);
        refs.ems.disabled = !emsActivated && (!canEdit || !live);
        refs.ems.setAttribute('aria-expanded', String(emsExpanded));
        refs.ems.setAttribute('aria-label', emsActivated ? `${emsExpanded ? 'Hide' : 'Show'} EMS details for call ${call.number}; 911 activated` : `Record 911 or SF Fire activation for call ${call.number} and show EMS details`);
        refs.ems.title = emsActivated ? `911 activated. Click to ${emsExpanded ? 'hide' : 'show'} EMS details.` : 'Record 911 activation and show EMS details';
        refs.emsPanel.hidden = !emsExpanded || refs.row.hidden;
        const taskCount = C.activeTasks(call).length;
        refs.resources.textContent = 'Resources'; refs.resources.title = `${taskCount} active supporting tasks`; refs.resources.setAttribute('aria-label', `Resources for call ${call.number} (${taskCount} active)`); refs.resources.dataset.requested = String(!!taskCount); refs.resources.setAttribute('aria-expanded', String(expandedResources.has(call.id)));
        refs.more.setAttribute('aria-expanded', String(expandedCalls.has(call.id)));
        refs.more.setAttribute('aria-label', `More options for call ${call.number}`);
        refs.close.textContent = live ? 'Close' : 'Reopen'; refs.close.disabled = !canEdit; refs.close.setAttribute('aria-label', `${live ? 'Close' : 'Reopen'} call ${call.number}`);
        refs.alert.hidden = !rowErrors.has(call.id); refs.alert.querySelector('td').textContent = rowErrors.get(call.id) || '';
        refs.extra.hidden = !expandedCalls.has(call.id) || refs.row.hidden; refs.resourcePanel.hidden = !expandedResources.has(call.id) || refs.row.hidden;
        updateResourcePanel(call, refs);
        for (const button of refs.extra.querySelectorAll('[data-row-tool]')) {
            const tool = button.dataset.rowTool;
            button.hidden = tool === 'reopen' ? live : ['correct', 'cancel'].includes(tool) ? !live : false;
            button.disabled = ['history', 'print'].includes(tool) ? false : !canEdit;
        }
    }

    function renderCalls() {
        if (activeChoice && rowEventId !== current?.id) closeChoice();
        if (rowEventId !== current?.id) { rowEventId = current?.id; $('call-list').innerHTML = ''; rowCache.clear(); expandedCalls.clear(); expandedResources.clear(); expandedEMS.clear(); fieldDrafts.clear(); rowErrors.clear(); previousFilter = null; }
        if (['active', 'pending'].includes(callFilter)) callFilter = 'open';
        const calls = current?.calls || [], open = calls.filter(C.active);
        $('pending-count').textContent = open.filter(c => c.stage === 'pending').length;
        $('active-count').textContent = open.filter(c => c.stage !== 'pending').length;
        $('closed-count').textContent = calls.length - open.length;
        $('open-call-count').textContent = open.length;
        for (const button of dock.querySelectorAll('[data-call-filter]')) button.setAttribute('aria-pressed', String(button.dataset.callFilter === callFilter));
        const resources = open.filter(c => C.activeTasks(c).length);
        $('resource-summary').hidden = !resources.length;
        $('resource-summary').textContent = resources.length ? 'Resources requested: ' + resources.map(c => `#${c.number} ${C.activeTasks(c).map(t => t.name + ': ' + t.resource).join(', ')}`).join(': ') : '';
        const needle = query.trim().toLowerCase(); let visibleCount = 0;
        for (const call of calls.slice().sort((a, b) => callFilter === 'closed' ? b.number - a.number : a.number - b.number)) {
            const visible = (showClinicPatients || !inClinicCare(call)) && (callFilter === 'all' || callBucket(call) === callFilter) && (!needle || `${call.number} ${call.location} ${call.patient.chiefComplaint} ${call.assignments.map(a => a.name).join(' ')}`.toLowerCase().includes(needle));
            let refs = rowCache.get(call.id); if (!visible && !refs) continue;
            refs ||= createCallRow(call); refs.row.hidden = !visible;
            updateCallRow(call, refs); refs.extra.hidden = !visible || !expandedCalls.has(call.id); refs.resourcePanel.hidden = !visible || !expandedResources.has(call.id); refs.alert.hidden = !visible || !rowErrors.has(call.id);
            if (visible) { visibleCount++; if (previousFilter !== callFilter) $('call-list').append(refs.row, refs.alert, refs.emsPanel, refs.resourcePanel, refs.extra); }
        }
        for (const [id, refs] of rowCache) if (!calls.some(c => c.id === id)) { refs.row.remove(); refs.extra.remove(); refs.resourcePanel.remove(); refs.emsPanel.remove(); refs.alert.remove(); rowCache.delete(id); expandedEMS.delete(id); }
        previousFilter = callFilter;
        if (activeChoice && activeChoice.select.closest('.dispatch-call-row')?.hidden) closeChoice();
        let empty = $('call-list').querySelector('.empty-call-table');
        if (!empty) { empty = document.createElement('tr'); empty.className = 'empty-call-table'; empty.innerHTML = '<td colspan="11"></td>'; $('call-list').append(empty); }
        empty.hidden = !!visibleCount;
        empty.querySelector('td').textContent = needle ? 'No matching calls.' : callFilter === 'closed' ? 'No closed calls.' : !showClinicPatients && open.some(inClinicCare) ? 'No visible open calls.' : 'No open calls.';
        renderResponseTimers();
        paintSharedEdits();
        liveBoard?.paint();
        $('call-post-suggestions').innerHTML = (selectedVenue === 'bill-graham' ? venuePosts : []).map(p => `<option value="${esc(p.name)}"></option>`).join('');
    }
    function showRowError(id, message) { if (id) rowErrors.set(id, message); notify(message, true); renderCalls(); }
    function beginField(input) {
        const call = rowCall(input.dataset.callId); if (!call) return;
        const key = fieldKey(call.id, input.dataset.callField);
        if (!fieldDrafts.has(key)) fieldDrafts.set(key, { expected: C.clone(valueAt(call, input.dataset.callField) ?? ''), dirty: false });
    }
    async function commitSharedField(input,replace=false) {
        const call=rowCall(input.dataset.callId),path=input.dataset.callField;if(!call||readonly())return false;
        let value=input.value;if(path==='patient.age'&&String(value).trim().endsWith('.'))value=Number(value);
        const key=fieldKey(call.id,path);clearTimeout(fieldTimers.get(key));fieldTimers.delete(key);
        try{
            const ok=await liveBoard.edit(call,path,input,value,replace);
            if(ok){fieldDrafts.delete(key);rowErrors.delete(call.id);if(activeEngine?.state.drafts?.[key])await localWrite(activeEngine.draft(key,null));}
            return ok;
        }catch(error){showRowError(call.id,error.message);return false;}
    }
    function commitField(input) {
        const call = rowCall(input.dataset.callId); if (!call || readonly()) return Promise.resolve(false);
        if(sharedField(input.dataset.callField))return commitSharedField(input);
        const path = input.dataset.callField, key = fieldKey(call.id, path), draft = fieldDrafts.get(key) || { expected: valueAt(call, path), dirty: true };
        clearTimeout(fieldTimers.get(key)); fieldTimers.delete(key);
        const value = path === 'patient.age' ? input.value.trim() === '' ? '' : Number(input.value) : input.value.trim();
        // A delayed save can enter conflict while this input still has focus.
        // Blurring to open review must not enqueue the same text a second time.
        const queuedField = [...queue].reverse().filter(entry => entry.operation.callId === call.id && entry.operation.type === 'call.patch').flatMap(entry => entry.operation.data.fields).find(field => field.path === path);
        if (queuedField && JSON.stringify(value) === JSON.stringify(queuedField.value)) {
            fieldDrafts.delete(key);
            if (mode === 'shared') void localWrite(activeEngine.draft(key, null)).catch(() => {});
            return Promise.resolve(true);
        }
        if (JSON.stringify(value) === JSON.stringify(draft.expected)) { fieldDrafts.delete(key); if (mode === 'shared') void localWrite(activeEngine.draft(key, null)).catch(() => {}); return Promise.resolve(true); }
        const fields = [{ path, expected: draft.expected, value }];
        const expectedBefore = draft.expected;
        draft.dirty = false; draft.expected = value; draft.value = input.value; fieldDrafts.set(key, draft);
        fieldSaves.set(key,(fieldSaves.get(key) || 0)+1);
        const promise = execute({ type: 'call.patch', callId: call.id, data: { fields } });
        return promise.then(async ok => { if (!ok) { draft.error = true; draft.dirty = true; draft.expected = expectedBefore; } else if (!draft.dirty) fieldDrafts.delete(key); if (mode === 'shared') await localWrite(activeEngine.draft(key, ok && !draft.dirty ? null : draft)).catch(() => {}); return ok; }).finally(() => { const remaining = (fieldSaves.get(key) || 1)-1; if (remaining) fieldSaves.set(key,remaining); else fieldSaves.delete(key); });
    }
    function focusCallRow(id, path = 'location') {
        const call = rowCall(id); if (!call) return;
        selectedCallId = id; callFilter = callBucket(call); query = ''; $('call-search').value = ''; renderCalls();
        const refs = rowCache.get(id); refs.row.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        const target = refs.fields.get(path) || refs.more; target.focus({ preventScroll: true });
    }

    function renderAudit() {
        if (dialog.open && dialog.dataset.view === 'call-history') renderHistoryPopup(dialog.dataset.callId);
    }
    function decorateUnits() {
        if (!current) return;
        document.querySelectorAll('.unit-call-label').forEach(n => n.remove());
        for (const team of current.board.teams) {
            const state = C.teamState(current, team), work = C.workForTeam(current, team.id);
            const nodes = [$(team.id), document.querySelector(`[data-team-id="${CSS.escape(team.id)}"]`), document.querySelector(`[data-move-team="${CSS.escape(team.id)}"]`), $(`status-${team.id}`)];
            for (const node of nodes) colorTeam(node, team.id);
            if ($(`status-${team.id}`)) $(`status-${team.id}`).value = team.status;
            const calls = [...new Map(work.map(w => [w.call.id, w.call])).values()];
            const badge = $(team.id);
            if (badge && calls.length) { const tag = document.createElement('span'); tag.className = 'unit-call-label'; tag.textContent = `${calls.length === 1 ? 'Call' : 'Calls'} ${calls.map(c => '#' + c.number).join(', ')}`; badge.append(tag); colorTeam(tag, team.id); }
            const heading = document.querySelector(`[data-team-id="${CSS.escape(team.id)}"] th`);
            if (heading) for (const call of calls) { const tag = document.createElement('button'); tag.type = 'button'; tag.className = 'unit-call-label text-btn'; tag.dataset.openCall = call.id; tag.textContent = '#' + call.number; colorTeam(tag, team.id); heading.append(tag); }
            const side = document.querySelector(`[data-move-team="${CSS.escape(team.id)}"] .venue-unit-state`); if (side) side.textContent = state.label;
            const post = document.querySelector(`[data-move-team="${CSS.escape(team.id)}"] .venue-unit-post`); if (post) post.textContent = currentTeamLocation(team.id);
            if (badge) badge.title = `${team.name}: ${state.label}: ${currentTeamLocation(team.id)}`;
        }
        const available = teams.filter(t => C.teamState(current, t.id).color === 'green' && !['offduty', 'break'].includes(t.status) && !isFixedPost(t) && !isOnMealBreak(t)).length;
        document.querySelectorAll('[data-level-value]').forEach(n => { n.textContent = available; });
        document.querySelectorAll('.level-meter').forEach(n => { n.dataset.empty = String(available === 0); n.dataset.availabilityLevel = String(available); });
        const selected = selectedVenueTeam && current.board.teams.find(t => t.id === selectedVenueTeam);
        if (selected) { $('venue-selected-post').textContent = currentTeamLocation(selected.id); colorTeam($('venue-selected-name'), selected.id); colorTeam($('venue-selected-status'), selected.id); colorTeam($('venue-inspector'), selected.id); $('venue-selected-status').value = selected.status; }
        const picker = $('venue-team-picker'); colorTeam(picker, selected?.id);
        for (const [id, refs] of rowCache) {
            const call = rowCall(id); if (!call) continue;
            const select = refs.resourcePanel.querySelector('[data-resource-team]');
            syncTeamOptions(select, 'Select unit', select.value, supportingExclusions(call), true);
        }
        for (const option of picker.querySelectorAll('option')) {
            const team = current.board.teams.find(t => t.id === option.value); if (!team) continue;
            const state = colorTeam(option, team.id); option.textContent = `${TEAM_COLOR_SYMBOLS[state.color]} ${team.name}: ${state.label}`;
            option.style.color = `var(--${{ green: 'success-text', red: 'danger-text', yellow: 'resource-text', amber: 'transport-text', blue: 'medical-text' }[state.color]})`;
        }
    }
    function decorateMap() {
        if (!current) return;
        $('venue-canvas').querySelectorAll('.call-map-pin').forEach(n => n.remove());
        for (const marker of document.querySelectorAll('[data-map-team]')) colorTeam(marker, marker.dataset.mapTeam);
    }

    function renderAll() {
        renderEvents(); renderCalls(); renderAudit(); renderVenueInspector(); decorateMap();
        refreshInlineDropdown();
        if (dialog.open && dialog.dataset.view === 'call') renderCallDetail();
    }
    function openDialog(title, body, view, wide = false) {
        closeInlineDropdown();
        dialog.dataset.view = view; dialog.classList.toggle('wide-dialog', wide);
        dialog.setAttribute('role', view === 'close-review' ? 'alertdialog' : 'dialog');
        if (view === 'close-review') dialog.setAttribute('aria-describedby', 'close-review-description'); else dialog.removeAttribute('aria-describedby');
        dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">${esc(title)}</h2>${view === 'login' || (view === 'password' && user?.mustChangePassword) ? '' : '<button type="button" class="dialog-close" data-close-dialog aria-label="Close dialog">×</button>'}</div>${body}<p id="dialog-error" class="dialog-error" role="alert" hidden></p>`;
        if (!dialog.open) dialog.showModal();
        dialog.scrollTop = 0;
        dialog.querySelector('input:not([type="hidden"]),select,textarea,button')?.focus({ preventScroll: true });
    }
    function dialogError(message) { if ($('dialog-error')) { $('dialog-error').textContent = message; $('dialog-error').hidden = false; } else notify(message, true); }
    function missingCloseFields(call) {
        const blank = value => value == null || String(value).trim() === '';
        const missing = [];
        const add = (key, label, condition) => { if (condition) missing.push({ key, label }); };
        add('reporter', call.reporter === 'Unknown' ? 'Reporting party (Unknown)' : 'Reporting party', blank(call.reporter) || call.reporter === 'Unknown');
        add('location', 'Location', blank(call.location));
        add('unit', 'Responding unit', !call.assignments.length);
        add('patient.age', 'Age', blank(call.patient.age));
        add('patient.sex', call.patient.sex === 'Unknown' ? 'Sex (Unknown)' : 'Sex', blank(call.patient.sex) || call.patient.sex === 'Unknown');
        add('patient.chiefComplaint', 'CC / Notes', blank(call.patient.chiefComplaint));
        add('nature', call.nature === 'Unknown Medical' ? 'Nature of call (Unknown Medical)' : 'Nature of call', blank(call.nature) || call.nature === 'Unknown Medical');
        add('resolution', 'Resolution', blank(call.resolution));
        if (call.timestamps.emsRequested) {
            add('ems.destination', 'Transport destination', blank(call.ems?.destination));
            add('ems.agency', 'EMS agency', blank(call.ems?.agency));
            add('ems.unitIdentifier', 'Responding apparatus/unit', blank(call.ems?.unitIdentifier));
        }
        return missing;
    }
    async function saveFieldsBeforeClose(id) {
        const refs = rowCache.get(id); if (!refs) return false;
        if(queue.some(entry=>entry.operation.callId===id&&entry.status==='conflict')){notify('Review the conflicting changes for this call before closing it.',true);return false;}
        closeChoice();
        for (const [path, input] of refs.fields) {
            if(sharedField(path)){const binding=liveBoard.get(id,path);if(binding){if(binding.composing||binding.invalid){notify('Finish or correct the current field before closing.',true);return false;}if(!(await binding.pending))return false;}continue;}
            const draft = fieldDrafts.get(fieldKey(id, path));
            if (draft?.dirty && !(await commitField(input))) return false;
        }
        if ([...refs.fields.keys()].some(path => fieldDrafts.get(fieldKey(id, path))?.error)) {
            notify('Correct the call details that could not be saved before closing.', true); return false;
        }
        return true;
    }
    function showCloseReview(call, missing) {
        const units = C.assigned(call), tasks = C.activeTasks(call);
        const effects = [units.length ? `release ${units.map(unit => unit.name).join(', ')}` : '', tasks.length ? `complete ${tasks.length} supporting ${tasks.length === 1 ? 'task' : 'tasks'}` : ''].filter(Boolean);
        openDialog(`Close call #${call.number}?`, `<p id="close-review-description">Are you sure? The following details are blank or marked unknown:</p><ul class="close-missing-fields">${missing.map(field => `<li data-missing-field="${esc(field.key)}">${esc(field.label)}</li>`).join('')}</ul>${effects.length ? `<p class="close-review-effects">Closing this call will also ${esc(effects.join(' and '))}.</p>` : ''}<div class="dialog-actions"><button type="button" class="secondary-btn" data-close-review-back>Keep editing</button><button type="button" class="primary-btn" data-confirm-close="${esc(call.id)}">Close anyway</button></div>`, 'close-review');
        dialog.dataset.closeEventId = current.id; dialog.dataset.closeCallId = call.id;
        dialog.dataset.closeMissing = JSON.stringify(missing.map(field => field.key));
        dialog.querySelector('[data-close-review-back]').focus({ preventScroll: true });
    }
    async function requestCloseCall(id) {
        if (readonly() || !(await saveFieldsBeforeClose(id))) return false;
        const call = rowCall(id); if (!call || !C.active(call)) return false;
        const missing = missingCloseFields(call);
        if (missing.length) { showCloseReview(call, missing); return false; }
        return execute({ type: 'call.close', callId: id, data: { resolution: call.resolution || '' } });
    }
    function resumeCloseEditing() {
        const call = rowCall(dialog.dataset.closeCallId), eventMatches = dialog.dataset.closeEventId === current?.id;
        dialog.close(); if (!call || !eventMatches) return;
        const missing = missingCloseFields(call), path = missing[0]?.key || 'location';
        if (path.startsWith('ems.')) expandedEMS.add(call.id);
        callFilter = callBucket(call); query = ''; $('call-search').value = ''; renderCalls();
        const refs = rowCache.get(call.id);
        const field = path === 'unit' ? refs.unit : path === 'resolution' ? refs.outcomeSelect : refs.fields.get(path);
        refs.row.scrollIntoView({ block: 'nearest' });
        (searchableSelects.get(field)?.input || field || refs.close).focus({ preventScroll: true });
    }
    let confirmingClose = false;
    async function confirmCloseCall(id, button) {
        if (confirmingClose || readonly() || dialog.dataset.closeEventId !== current?.id) return;
        const call = rowCall(id);
        if (!call || !C.active(call)) { dialog.close(); return; }
        const previous = new Set(JSON.parse(dialog.dataset.closeMissing || '[]')), missing = missingCloseFields(call);
        if (missing.some(field => !previous.has(field.key))) { showCloseReview(call, missing); return; }
        confirmingClose = true; button.disabled = true;
        try {
            if (!(await saveFieldsBeforeClose(id))) return;
            const latest = rowCall(id);
            if (latest && C.active(latest) && await execute({ type: 'call.close', callId: id, data: { resolution: latest.resolution || '' } })) {
                dialog.close(); $('new-call').focus({ preventScroll: true });
            }
        } finally { confirmingClose = false; button.disabled = false; }
    }
    function options(values, selected) { return values.map(v => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(v)}</option>`).join(''); }

    function openCallForm(call = null, teamId = '') {
        if (call) { expandedCalls.add(call.id); focusCallRow(call.id, 'patient.chiefComplaint'); return Promise.resolve(true); }
        if (readonly()) return Promise.resolve(false);
        const id = uid(); const promise = execute({ type: 'call.create', callId: id, data: teamId ? { teamId } : {} });
        focusCallRow(id); return promise;
    }
    function openCall(id) { focusCallRow(id); }
    function renderCallDetail() { renderCalls(); }
    function showExtra(id) { selectedCallId = id; expandedCalls.has(id) ? expandedCalls.delete(id) : expandedCalls.add(id); renderCalls(); }
    function openAttachUnits(callId, teamId) {
        const call = rowCall(callId), lead = call && C.responseGroup(call, teamId).find(a => !a.attachedToTeamId);
        if (!lead || readonly()) return;
        if (inlineDropdownState?.kind === 'attach' && inlineDropdownState.callId === callId && inlineDropdownState.teamId === lead.teamId) return closeInlineDropdown(true);
        const anchor = rowCache.get(callId)?.attach; if (!anchor) return;
        openInlineDropdown({ kind: 'attach', callId, teamId: lead.teamId, anchor, label: `Add a unit to ${lead.name}` }, '<label class="dropdown-search"><span class="sr-only">Find a unit to attach</span><input type="search" data-attach-search placeholder="Find a unit" maxlength="40"></label><div class="attach-dropdown-options" role="listbox" aria-label="Units to attach" data-attach-options></div><p class="dropdown-error" role="alert" data-dropdown-error hidden></p>');
        renderAttachDropdown(); inlineDropdown.querySelector('[data-attach-search]').focus({ preventScroll: true });
    }
    function renderAttachDropdown() {
        if (inlineDropdownState?.kind !== 'attach') return;
        const call = rowCall(inlineDropdownState.callId), list = inlineDropdown.querySelector('[data-attach-options]');
        if (!call || !list) return;
        const query = inlineDropdown.querySelector('[data-attach-search]').value.trim().toLocaleLowerCase();
        const assigned = new Set(C.assigned(call).map(a => a.teamId));
        const teams = current.board.teams.filter(team => !assigned.has(team.id)).map(team => {
            const state = C.teamState(current, team.id), location = currentTeamLocation(team.id);
            const available = !C.workForTeam(current, team.id).length && ['roaming','availableonscene'].includes(team.status) && !isOnMealBreak(team);
            return { team, state, location, available };
        }).filter(({team,state,location}) => `${team.name} ${state.label} ${location}`.toLocaleLowerCase().includes(query));
        const key = JSON.stringify(teams.map(({team,state,location,available}) => [team.id,team.name,state.color,state.label,location,available]));
        if (list.dataset.options === key) return;
        list.dataset.options = key;
        list.innerHTML = teams.map(({team,state,location,available}) => `<button type="button" role="option" aria-selected="false" aria-disabled="${!available}" class="attach-dropdown-option" data-attach-team="${esc(team.id)}" data-team-color="${state.color}" ${available ? '' : 'disabled'}><span>${TEAM_COLOR_SYMBOLS[state.color]} ${esc(team.name)}: ${esc(state.label)}</span><small>${esc(location)}${available ? '' : ' · Unavailable'}</small></button>`).join('') || '<p class="dropdown-empty">No matching units.</p>';
        for (const button of list.querySelectorAll('[data-attach-team]')) button.disabled = button.getAttribute('aria-disabled') === 'true';
    }
    inlineDropdown.addEventListener('input', event => { if (event.target.hasAttribute('data-attach-search')) { renderAttachDropdown(); positionInlineDropdown(); } });
    inlineDropdown.addEventListener('keydown', event => {
        if (inlineDropdownState?.kind !== 'attach') return;
        const choices = [...inlineDropdown.querySelectorAll('[data-attach-team]')].filter(button => !button.disabled), selected = choices.indexOf(document.activeElement);
        if (['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
            event.preventDefault();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : selected < 0 ? event.key === 'ArrowUp' ? choices.length - 1 : 0 : Math.max(0, Math.min(choices.length - 1, selected + (event.key === 'ArrowDown' ? 1 : -1)));
            choices[next]?.focus({ preventScroll: true }); choices[next]?.scrollIntoView({ block: 'nearest' });
        } else if (event.key === 'Enter' && event.target.hasAttribute('data-attach-search')) { event.preventDefault(); choices[0]?.click(); }
    });
    inlineDropdown.addEventListener('click', async event => {
        const button = event.target.closest('[data-attach-team]');
        if (!button || button.disabled || inlineDropdownState?.kind !== 'attach' || inlineDropdownSaving || readonly()) return;
        const state = inlineDropdownState;
        if (state.eventId !== current?.id) return closeInlineDropdown();
        inlineDropdownSaving = true;
        try {
            const operation = { type: 'call.assign', callId: state.callId, data: { attachToTeamId: state.teamId, teamId: button.dataset.attachTeam } };
            C.applyOperation(current, operation, { now: Math.max(Date.now(), current.updatedAt + 1), actor: user.username, role: user.role, newId: uid() });
            if (await execute(operation)) { if (inlineDropdownState === state) closeInlineDropdown(true); }
            else if (inlineDropdownState === state) inlineDropdownError('Unit availability changed. Choose an available unit.');
        } catch (error) { if (inlineDropdownState === state) inlineDropdownError(error.message); }
        finally { inlineDropdownSaving = false; refreshInlineDropdown(); }
    });
    async function loadRowHistory(id) {
        if (!rowCall(id)) return;
        const eventId = current.id; let entries = audit.filter(a => a.callId === id);
        if (mode === 'shared') {
            try { entries = (await api(`events/${encodeURIComponent(eventId)}/calls/${encodeURIComponent(id)}/audit`)).audit; }
            catch (error) { return showRowError(id, error.message); }
        }
        if (current?.id !== eventId || !rowCall(id)) return;
        callHistory.set(eventId + ':' + id, entries);
        openDialog(`Call #${rowCall(id).number} activity history`, '<ol class="call-history-popup"></ol>', 'call-history', true);
        dialog.dataset.callId = id; renderHistoryPopup(id);
    }
    function renderHistoryPopup(id) {
        const list = dialog.querySelector('.call-history-popup'); if (!list || !current) return;
        const entries = [...new Map([...(callHistory.get(current.id + ':' + id) || []), ...audit.filter(a => a.callId === id)].map(a => [a.id || `${a.at}:${a.type}:${a.revision}`, a])).values()].sort((a, b) => b.at - a.at);
        list.innerHTML = entries.map(a => `<li><time datetime="${new Date(a.at).toISOString()}" title="${new Date(a.at).toISOString()}">${esc(dateFormat.format(a.at))} ${when(a.at)} Pacific</time> ${esc(String(a.message).replace(/\s*[·|]\s*/g, ': '))} <span>(${esc(a.actor)})</span></li>`).join('') || '<li>No activity.</li>';
    }

    function openAction(type, stage, teamId = '') {
        const c = current.calls.find(x => x.id === selectedCallId); if (!c) return;
        if (type === 'close') return void requestCloseCall(c.id);
        let title, fields;
        if (type === 'progress') return void execute({ type: 'call.progress', callId: c.id, data: { stage, teamId } });
        if (type === 'correct') {
            const selectedStage = C.assigned(c).find(a => a.teamId === teamId)?.stage || c.stage;
            title = 'Correct response status'; fields = `<label>Responding unit<select name="teamId">${C.assigned(c).map(a => `<option value="${esc(a.teamId)}"${a.teamId === teamId ? ' selected' : ''}>${esc(a.name)}: ${C.STAGES[a.stage]}</option>`).join('')}</select></label><label>Correct stage<select name="stage">${['dispatched', 'onscene', 'transporting', 'arrived'].map(s => `<option value="${s}"${selectedStage === s ? ' selected' : ''}>${C.STAGES[s]}</option>`).join('')}</select></label><label>Reason<textarea class="long-text" name="reason" required maxlength="200" rows="1"></textarea></label>`;
        } else if (type === 'reopen') {
            title = 'Reopen call'; fields = '<label>Reason<textarea class="long-text" name="reason" required maxlength="200" rows="1"></textarea></label>';
        } else {
            title = type === 'cancel' ? 'Cancel call' : 'Close call';
            fields = `<label>${type === 'cancel' ? 'Cancellation reason' : 'Resolution'}<select name="resolution" required data-cancellation-reason><option value="">Select reason</option>${options(type === 'cancel' ? CANCELLATION_REASONS : OUTCOMES, '')}<option value="__other__">Other</option></select></label><label class="other-cancellation-field" hidden>Other reason<textarea class="long-text" name="customReason" data-other-cancellation maxlength="200" rows="1"></textarea></label>`;
        }
        openDialog(title, `<form id="call-action-form" data-action="${type}" data-stage="${esc(stage || '')}" data-team-id="${esc(type === 'correct' ? '' : teamId)}"><fieldset class="stack-form">${fields}<div class="dialog-actions"><button type="button" class="secondary-btn" data-back-call>Back</button><button type="submit" class="${type === 'cancel' ? 'danger-btn' : 'primary-btn'}"${type === 'cancel' ? ' data-destructive' : ''}>${esc(title)}</button></div></fieldset></form>`, 'call-action');
    }
    function openEventForm(edit = false) {
        if (busy || user?.role !== 'supervisor') return;
        const e = edit ? current : { name: '', date: today(), venueName: 'Bill Graham Civic Auditorium' }; if (!e) return;
        const venues = [...new Set([...DEFAULT_VENUES, e.venueName, ...eventList.map(event => event.venueName)].filter(Boolean))];
        openDialog(edit ? 'Show details' : 'New show', `<form id="event-form" data-edit="${edit}"><fieldset><div class="form-grid"><label class="span-two">Show name<input name="name" required maxlength="100" value="${esc(e.name)}"></label><label>Date<input name="date" type="date" required value="${esc(e.date)}"></label><label>Venue<span class="event-venue-picker"><select name="venueName" data-event-venue><option value=""${!e.venueName ? ' selected' : ''}>Select a venue</option>${venues.map(name => `<option value="${esc(name)}"${e.venueName === name ? ' selected' : ''}>${esc(name)}</option>`).join('')}<option value="__custom__">Custom venue…</option></select></span></label><label class="span-two" data-custom-venue-field hidden>Custom venue name<input name="customVenueName" maxlength="100" disabled></label>${[['callTime', 'Call time'], ['showTime', 'Show time'], ['showEndTime', 'Show end'], ['medicalEndTime', 'Medical end']].map(([key, label]) => `<label>${label}<input name="${key}" type="time" value="${esc(e[key] || '')}"></label>`).join('')}</div><div class="dialog-actions"><button type="button" class="secondary-btn" data-close-dialog>Cancel</button><button type="submit" class="primary-btn">${edit ? 'Save show details' : 'Create show'}</button></div></fieldset></form>`, 'event');
    }
    function blankBoard(venueName = '') {
        const venue = eventVenue(venueName);
        return { teams: [], locations: [], notes: '', handoffLog: [], venue, venueBoardPosts: venue ? [...defaultVenueBoardPosts] : [], pitSide: 'stage-left', additionalVenueLocations: [] };
    }
    async function switchEvent(id, { enter = true } = {}) {
        if (busy || !id) return;
        if (boardTimer) await flushBoard();
        setBusy(true);
        try {
            if (mode === 'training') { current = C.clone(training.events.find(e => e.id === id)); audit = C.clone(training.audit[id] || []); }
            else {
                const instance = makeEngine(id), cached = await offlineStore.read(instance.key);
                activeEngine = instance;
                if (cached) await instance.open();
                else await instance.open(await api('events/' + encodeURIComponent(id)));
                void refreshSelected(instance);
            }
            lastBoardPaint = null; selectedCallId = null; undoHistory.length = 0; updateUndoControls();
            if (dialog.open) dialog.close(); applyCurrent();
            if (enter) setScreen('dispatch');
            if (mode === 'shared') await rememberAccount();
        } catch (error) { notify(error.message, true); }
        finally { setBusy(false); renderAll(); }
    }
    async function refreshEventList() {
        if (mode === 'training') eventList = training.events;
        else {
            const cached = await offlineStore.list(accountKey(user));
            let remote;
            try { remote = (await api('events')).events; }
            catch (error) { if (!cached.length) throw error; }
            const visible = remote || [];
            eventList = [...visible];
            for (const item of cached) if (!eventList.some(event => event.id === item.confirmed.id) && (!remote || item.isNew)) eventList.push(item.confirmed);
        }
        renderEvents();
    }
    async function refreshSelected(instance = activeEngine) {
        if (!instance || accountKey(user) !== instance.userId) return;
        try {
            if (!instance.state.isNew) {
                const snapshot = await api('events/' + encodeURIComponent(instance.eventId));
                await instance.change(state => { state.accessDenied = false; state.authRequired = false; });
                await instance.accept(snapshot);
            }
            await instance.sync();
        } catch (error) {
            if (error.status === 401) { instance.status = 'sign-in'; await instance.change(state => { state.authRequired = true; }); }
            else if (error.status === 403 || error.status === 404) { instance.status = 'access-changed'; await instance.change(state => { state.accessDenied = true; }); }
            else { instance.status = 'offline'; instance.emit(); }
        }
    }
    async function drainQueue() { if (activeEngine) await activeEngine.sync(); }
    function execute(operation) {
        if (operation.type === 'call.resource.add' && rowCall(operation.callId) && supportingExclusions(rowCall(operation.callId)).has(operation.data?.teamId)) {
            showRowError(operation.callId, 'The dispatched unit cannot be added as a supporting resource for this call.'); return Promise.resolve(false);
        }
        const isArrival = ['call.progress', 'call.correctStage'].includes(operation.type) && operation.data?.stage === 'arrived';
        const isAttachment = operation.type === 'call.assign' && !!operation.data?.attachToTeamId;
        const before = (isArrival || isAttachment) && rowCall(operation.callId);
        if (!before) return executeOperation(operation);
        const lead = isAttachment && C.responseGroup(before, operation.data.attachToTeamId).find(a => !a.attachedToTeamId);
        if (isAttachment && lead?.stage !== 'arrived') return executeOperation(operation);
        // Validate before recording a destination or moving a unit.
        try { C.applyOperation(current, operation, { now: Math.max(Date.now(), (current.updatedAt || 0) + 1), actor: user.username, role: user.role, newId: uid() }); }
        catch { return executeOperation(operation); }
        const clinic = isClinicDestination(isAttachment ? lead.destination || arrivalDestination(before) : arrivalDestination(before, operation.data.clinicArrival));
        if (!clinic) return executeOperation(operation);
        const saves = [];
        // Calling 911 alone does not supply a different destination for our team.
        if (isArrival && before.timestamps.emsRequested && before.ems.destination !== 'Main Medical') {
            saves.push(executeOperation({ type: 'call.patch', callId: before.id, data: { fields: [{ path: 'ems.destination', expected: before.ems.destination, value: 'Main Medical' }] } }));
            if (rowCall(before.id)?.ems?.destination !== 'Main Medical') return Promise.all(saves).then(results => results.every(Boolean));
        }
        const revision = current.revision;
        saves.push(executeOperation(operation));
        const call = rowCall(operation.callId);
        if (current.revision === revision || !call) return Promise.all(saves).then(results => results.every(Boolean));
        const groupId = isAttachment ? operation.data.attachToTeamId : operation.data.teamId;
        const responders = groupId ? C.responseGroup(call, groupId) : C.assigned(call);
        const ids = new Set(responders.filter(a => a.stage === 'arrived').map(a => a.teamId));
        const board = C.clone(current.board); let changed = false;
        for (const team of board.teams) if (ids.has(team.id) && team.zone !== 'clinic-zone') { team.zone = 'clinic-zone'; changed = true; }
        // Enqueue placement immediately, ahead of a subsequent Clear unit action.
        if (changed) saves.push(executeOperation({ type: 'board.replace', data: board }));
        return Promise.all(saves).then(results => results.every(Boolean));
    }
    function executeOperation(operation) {
        if(operation.callId&&operation.type!=='call.collaborate')operation.editId||=uid();
        if (boardTimer && !['board.replace', 'board.patch', 'notes.update'].includes(operation.type)) void flushBoard();
        if (readonly() && !(operation.type === 'event.reopen' && current && user?.role === 'supervisor') && !(operation.type.startsWith('wheelchair.') && screen === 'dispatch' && current && ['dispatcher','supervisor'].includes(user?.role) && !syncView?.accessDenied)) { notify('This show is read-only.', true); return Promise.resolve(false); }
        if (operation.type === 'call.create' && !operation.callId) operation.callId = uid();
        if (operation.type === 'call.resource.add' && !operation.taskId) operation.taskId = uid();
        if (mode === 'shared' && operation.type === 'board.replace') {
            try { C.applyOperation(current, operation, { now: Date.now(), actor: user.username, role: user.role, newId: uid() }); }
            catch (error) { notify(error.message, true); applyCurrent(); return Promise.resolve(false); }
            const fields = window.DispatchSync.boardChanges(current.board, operation.data), saves = [];
            if (current.board.notes !== operation.data.notes) saves.push(executeOperation({ type: 'notes.update', data: { update: window.DispatchNotes.edit(current.board, operation.data.notes) } }));
            if (fields.length) saves.push(executeOperation({ type: 'board.patch', data: { fields } }));
            return Promise.all(saves).then(results => results.every(Boolean));
        }
        let result;
        const at = Math.max(Date.now(), (current.updatedAt || 0) + 1), newId = operation.callId || uid();
        try { result = C.applyOperation(current, operation, { now: at, actor: user.username, role: user.role, newId }); }
        catch (error) {
            if (mode === 'shared' && operation.type === 'call.patch') {
                try {
                    if (window.DispatchSync.isFieldConflict(current, operation, { now: at, actor: user.username, role: user.role, newId })) {
                        return localWrite(activeEngine.enqueue(operation)).then(() => { notify('Another dispatcher updated this field. Review both versions above.'); return true; }).catch(() => false);
                    }
                } catch (invalid) { error = invalid; }
            }
            showRowError(operation.callId, error.message); applyCurrent(); return Promise.resolve(false);
        }
        rowErrors.delete(operation.callId);
        if (!['board.replace', 'board.patch', 'notes.update', 'call.patch', 'call.edit', 'call.resources', 'call.ems'].includes(operation.type)) { undoHistory.length = 0; updateUndoControls(); }
        if (mode === 'training') {
            current = result.event; audit.push({ id: uid(), ...result.audit }); saveTraining(); applyCurrent(); return Promise.resolve(true);
        }
        current = result.event; applyCurrent();
        return localWrite(activeEngine.enqueue(operation)).catch(() => false);
    }
    async function retryQueue() { await refreshSelected(); }

    async function flushBoard() {
        if (!boardTimer) return true;
        clearTimeout(boardTimer); boardTimer = null;
        const b = JSON.parse(serializeBoard());
        if (mode === 'shared' && notesBase) {
            const base = notesBase; notesBase = null;
            const saved = await executeOperation({ type: 'notes.update', data: { update: window.DispatchNotes.edit(base, b.notes) } });
            if (saved) await localWrite(activeEngine.draft('shift-notes', null)).catch(() => {});
            const fields = window.DispatchSync.boardChanges(current.board, b);
            return fields.length ? executeOperation({ type: 'board.patch', data: { fields } }) : saved;
        }
        return execute({ type: 'board.replace', data: b });
    }
    saveBoard = function () {
        if (applying || mode === 'loading' || !current) return;
        if (readonly()) { applyCurrent(); return; }
        if (document.activeElement === $('shift-notes')) {
            if (mode === 'shared') { notesBase ||= C.clone(current.board); void localWrite(activeEngine.draft('shift-notes', { value: $('shift-notes').value, base: notesBase })).catch(() => {}); }
            clearTimeout(boardTimer); boardTimer = setTimeout(flushBoard, 650); return;
        }
        void execute({ type: 'board.replace', data: JSON.parse(serializeBoard()) });
    };
    renderBoard = function () { original.renderBoard(); syncPostEditing(); decorateUnits(); renderAudit(); };
    renderVenueMap = function () { original.renderVenueMap(); decorateMap(); };
    renderVenueUnits = function () { original.renderVenueUnits(); decorateUnits(); };
    renderVenueInspector = function () {
        original.renderVenueInspector(); decorateUnits();
        const id = selectedVenueTeam, team = current?.board.teams.find(t => t.id === id);
        const work = team ? C.workForTeam(current, id) : [], calls = [...new Map(work.map(item => [item.call.id, item.call])).values()];
        const links = $('unit-call-links'), key = calls.map(call => call.id + ':' + call.number).join(',');
        if (links.dataset.calls !== key) {
            links.replaceChildren(); links.dataset.calls = key;
            for (const call of calls) {
                const button = document.createElement('button'); button.type = 'button'; button.className = 'text-btn'; button.dataset.openCall = call.id; button.textContent = 'View call #' + call.number;
                links.append(button);
            }
        }
        const action = $('unit-call-action');
        action.setAttribute('aria-label', team ? 'Start a call with ' + team.name : 'Start a call');
        action.hidden = !team || !!work.length;
        action.disabled = readonly() || !team || !['roaming', 'availableonscene'].includes(team.status) || isOnMealBreak(team);
        for (const field of [$('venue-selected-status'), $('venue-selected-destination'), $('venue-meal-action')]) field.disabled = readonly();
        const outOfService = $('unit-out-of-service');
        outOfService.disabled = readonly() || !team || work.length > 0;
        outOfService.setAttribute('aria-label', team ? 'Take ' + team.name + ' out of service' : 'Out of service');
        outOfService.title = work.length ? 'Clear this unit from its call or resource task first.' : 'Remove this team from the active board. Past call records are kept.';
    };
    $('venue-search').addEventListener('input', decorateUnits);
    $('venue-unit-filter').addEventListener('change', decorateUnits);
    renderTimestamps = renderAudit;
    updateStatus = function (id, status) {
        if (readonly()) return notify('This show is read-only or is waiting for a save.', true);
        const c = C.linkedCall(current, id);
        if (!c) return original.updateStatus(id, status);
        const work = C.workForTeam(current, id);
        if (work.length !== 1 || work[0].type !== 'response') { notify('Update the individual call response or complete its Resources task.', true); applyCurrent(); return; }
        if (['roaming', 'availableonscene'].includes(status)) {
            const names = C.responseGroup(c, id).map(a => a.name).join(', ');
            if (confirm(`Release ${names} from call #${c.number}? The call will remain open.`)) void execute({ type: 'call.release', callId: c.id, data: { teamId: id, availableOnScene: status === 'availableonscene' } });
            else applyCurrent();
            return;
        }
        const stage = { dispatched: 'dispatched', onscene: 'onscene', transporting: 'transporting', atclinic: 'arrived', transportarrived: 'arrived' }[status];
        if (!stage) { notify(`Release the unit from call #${c.number} before taking it out of service.`, true); applyCurrent(); return; }
        selectedCallId = c.id;
        const unitStage = C.assigned(c).find(a => a.teamId === id)?.stage || c.stage;
        if (status === 'atclinic') {
            const correction = unitStage !== 'transporting';
            return execute({ type: correction ? 'call.correctStage' : 'call.progress', callId: c.id, data: { stage: 'arrived', teamId: id, clinicArrival: true, ...(correction ? { reason: 'Arrival at Main Medical recorded from unit status' } : {}) } });
        }
        if (C.STAGE_ORDER.indexOf(stage) <= C.STAGE_ORDER.indexOf(unitStage)) { openCall(c.id); notify('Use Correct stage to record a response-stage correction.'); }
        else if (stage === 'transporting' || stage === 'arrived') openAction('progress', stage, id);
        else void execute({ type: 'call.progress', callId: c.id, data: { stage, teamId: id } });
    };
    cycleTeamStatus = function (id, view, focus) {
        selectVenueTeam(id, focus);
    };
    moveTeam = function (id, locationId) {
        if (readonly()) return;
        const team = teams.find(t => t.id === id); if (!team) return;
        if (!C.workForTeam(current, id).length) return original.moveTeam(id, locationId);
        const destination = canonicalLocation(locationId);
        if (destination !== 'clinic-zone' && !validLocation(destination)) return;
        rememberChange(); const before = { ...team };
        team.zone = destination === 'clinic-zone' ? 'clinic-zone' : 'field-zone';
        if (destination !== 'clinic-zone') team.location = destination;
        recordTeamChange(team, before, Date.now()); refresh();
    };
    deleteTeam = function (id) {
        if (readonly()) return;
        const c = C.linkedCall(current, id); if (c) return notify(`Release the unit from call #${c.number} before removing it.`, true);
        original.deleteTeam(id);
    };
    toggleMealBreak = function (id) {
        if (readonly()) return;
        const c = C.linkedCall(current, id); if (c) return notify(`Release the unit from call #${c.number} before starting its meal break.`, true);
        original.toggleMealBreak(id);
    };
    undoChange = function () { if (!readonly()) original.undoChange(); };
    setView = function (view, focus) {
        return original.setView(view === 'venue' && !eventVenue(current?.venueName) ? 'dispatch' : view, focus);
    };
    setDispatchMode = function (active, restoreFocus) {
        original.setDispatchMode(active, restoreFocus);
        displayMenu.hidden = true;
        (active ? shell : unitWorkspace.querySelector('.unit-workspace-layout')).append(unitSidebar);
    };
    $('unit-call-action').addEventListener('click', () => {
        const team = current?.board.teams.find(t => t.id === selectedVenueTeam);
        if (team && !readonly() && ['roaming', 'availableonscene'].includes(team.status) && !isOnMealBreak(team)) void openCallForm(null, team.id);
    });
    $('unit-out-of-service').addEventListener('click', () => {
        const team = current?.board.teams.find(t => t.id === selectedVenueTeam);
        if (!team || readonly()) return;
        if (C.workForTeam(current, team.id).length) return notify('Clear this unit from its call or resource task before taking it out of service.', true);
        deleteTeam(team.id);
        if (!teams.some(t => t.id === team.id)) {
            selectedVenueTeam = null; renderVenueInspector();
            notify(team.name + ' is out of service and has been removed from the active board.');
            $('venue-search').focus({ preventScroll: true });
        }
    });
    unitWorkspace.addEventListener('click', event => {
        if (event.target.closest('[data-select-unit]')) boardSetupMenu.open = false;
    });
    setupPanel.addEventListener('click', event => {
        if (event.target.closest('[data-select-unit]')) boardSetupMenu.open = false;
    });

    function makeTrainingExample() {
        const now = Date.now(), b = blankBoard('Bill Graham Civic Auditorium');
        b.teams = [1, 2, 3].map((n, i) => ({ id: 't_training_' + n, name: 'TRAIN-' + n, status: 'roaming', zone: 'field-zone', location: ['venue-1-polk', 'venue-2-larkin', 'venue-1-grove'][i], statusSince: now, mealBreak: null }));
        let e = C.createEvent({ name: 'Training shift', date: today(), venueName: 'Bill Graham Civic Auditorium', callTime: '18:00', showTime: '19:00', showEndTime: '23:00', medicalEndTime: '23:30' }, b, { id: uid(), now });
        const entries = [{ id: uid(), at: now, actor: 'Training dispatcher', type: 'event.create', callId: null, message: 'Created training event' }];
        const op = (operation, at) => { const r = C.applyOperation(e, operation, { now: at, actor: 'Training dispatcher', role: 'supervisor', newId: uid() }); e = r.event; entries.push({ id: uid(), ...r.audit }); };
        op({ type: 'call.create', data: { reporter: 'Security', nature: 'Fall', location: '1st floor: Polk hallway', patient: { age: 24, sex: 'Unknown', chiefComplaint: 'Training example: ankle pain after a fall.' }, resources: [] } }, now + 1);
        op({ type: 'wheelchair.setup', data: { clinic: 2, table: 2 } }, now + 1);
        const first = e.calls[0].id;
        op({ type: 'call.assign', callId: first, data: { teamId: b.teams[0].id } }, now + 2);
        op({ type: 'call.progress', callId: first, data: { stage: 'onscene' } }, now + 3);
        op({ type: 'call.create', data: { reporter: 'Staff (Other)', nature: 'Unknown Medical', location: '2nd floor: Larkin', patient: { age: '', sex: 'Unknown', chiefComplaint: 'Training example: guest requesting assistance.' }, resources: [] } }, now + 4);
        op({ type: 'call.resource.add', callId: e.calls[1].id, taskId: uid(), data: { teamId: b.teams[2].id, resource: 'Wheelchair' } }, now + 5);
        return { event: e, audit: entries };
    }
    function startTraining() {
        mode = 'training'; user = { username: 'Training dispatcher', role: 'supervisor' };
        let restored = false;
        try { const raw = localStorage.getItem(localKey); if (raw) { training = C.validateBackup(JSON.parse(raw)); training.audit ||= {}; restored = !!training.events.length; } } catch { notify('The saved training workspace could not be restored. Your original unit-board backup is unchanged.', true); }
        if (!restored) { const sample = makeTrainingExample(); training.events = [sample.event]; training.audit = { [sample.event.id]: sample.audit }; }
        training.events = training.events.map(C.normalizeEvent);
        current = C.clone(training.events.at(-1)); audit = C.clone(training.audit[current.id] || []); eventList = training.events;
        saveTraining(); applyCurrent(); setView('venue'); workspaceReady = true; setScreen('shows');
    }
    function openLogin(message = '') {
        workspaceReady = false; screen = 'shows'; renderNavigation();
        rowEventId = null; rowCache.clear(); fieldDrafts.clear(); rowErrors.clear(); previousFilter = null;
        setBusy(false); current = null; audit = []; callHistory.clear(); content.inert = true; $('call-list').innerHTML = ''; printSheet.innerHTML = ''; $('event-select').innerHTML = '<option>Sign in to load events</option>';
        applying = true; teams = []; locations = []; handoffLog = []; savedNotes = ''; original.renderBoard(); original.renderVenueMap(); applying = false;
        openDialog('Sign in to dispatch', `<form id="login-form"><fieldset class="stack-form"><label>Username<input name="username" required autocomplete="username" maxlength="50"></label><label>Password<input name="password" type="password" required autocomplete="current-password" maxlength="256"></label><button type="submit" class="primary-btn">Sign in</button></fieldset></form>`, 'login');
        if (message) dialogError(message);
    }
    async function afterLogin() {
        if (user?.mustChangePassword) { openPasswordForm(); return; }
        if (activeEngine && activeEngine.userId !== accountKey(user)) { activeEngine = null; syncView = null; current = null; queue = []; fieldDrafts.clear(); }
        await rememberAccount();
        await refreshEventList();
        const preferred = current?.id;
        if (eventList.length) await switchEvent(eventList.some(e => e.id === preferred) ? preferred : eventList[0].id, { enter: false }); else { current = null; audit = []; renderAll(); }
        workspaceReady = true; setScreen('shows');
        await rememberAccount();
        for (const event of eventList) if (event.id !== current?.id) void (async () => { const instance = makeEngine(event.id); try { await instance.open(await api('events/' + encodeURIComponent(event.id))); await instance.sync(); } catch {} })();
    }
    async function restoreCached(signIn = false) {
        const key = await offlineStore.meta('last-profile'), profile = key && await offlineStore.meta('profile:' + key);
        if (!profile || profile.locked || profile.user.mustChangePassword) return false;
        const cached = await offlineStore.list(key); if (!cached.length) return false;
        mode = 'shared'; user = profile.user; csrf = '';collaborativeFieldsEnabled=profile.collaborativeFields===true;
        eventList = cached.map(item => item.confirmed);
        const selected = cached.find(item => item.confirmed.id === profile.lastEventId) || cached[0];
        activeEngine = makeEngine(selected.confirmed.id); await activeEngine.open();
        activeEngine.status = signIn ? 'sign-in' : 'offline';
        if (signIn) await activeEngine.change(state => { state.authRequired = true; }); else activeEngine.emit();
        workspaceReady = true; setScreen('shows'); setBusy(false); return true;
    }
    async function bootstrap() {
        content.inert = true;
        if (location.protocol === 'file:' || document.documentElement.dataset.preview === 'training') return startTraining();
        try {
            const response = await fetch('./api/session', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(7000) });
            if (response.status === 404) {
                let previouslyShared = false;
                try { previouslyShared = localStorage.getItem('ems-dispatch-shared-origin') === '1'; } catch {}
                if (previouslyShared) throw new Error('The shared server is unavailable.');
                return startTraining();
            }
            if (!response.ok) throw new Error('The shared server is unavailable.');
            const session = await response.json();
            if (session.mode !== 'shared') throw new Error('The server returned an unexpected response.');
            mode = 'shared'; user = session.user; csrf = session.csrf || '';collaborativeFieldsEnabled=session.features?.collaborativeFields===true;
            try { localStorage.setItem('ems-dispatch-shared-origin', '1'); } catch {}
            if (session.authenticated) {
                const profile = await offlineStore.meta('profile:' + accountKey(user));
                if (profile?.locked) { try { await api('logout', { method: 'POST', body: '{}' }); } catch {} user = null; csrf = ''; openLogin(); }
                else await afterLogin();
            }
            else if (!(await restoreCached(true))) openLogin(session.configured === false ? 'This workspace needs its first manager account. Contact the person hosting it to finish setup.' : '');
        } catch (error) {
            try { if (await restoreCached()) return; } catch (storageError) { notify(storageError.message, true); }
            mode = 'loading';
            banner.innerHTML = '<strong>Connection unavailable</strong><span>Reload to reconnect to shared dispatch. You can also open the standalone training file for testing.</span>';
            $('connection-state').textContent = 'Shared connection unavailable'; notify(error.message, true);
        }
    }

    function download(name, data, type = 'application/json') {
        const blob = new Blob([typeof data === 'string' ? data : JSON.stringify(data, null, 2)], { type });
        const url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
    async function exportEvent() {
        if (!current) return;
        if (boardTimer) await flushBoard();
        if (localWrites) return notify('Wait for this device to finish saving before exporting.', true);
        download(`dispatch-event-${current.date}-${current.id.slice(0, 8)}.json`, { schemaVersion: 1, exportedAt: Date.now(), events: [current], audit: { [current.id]: audit }, ...(mode === 'shared' ? { pendingChanges: queue, confirmedEvent: activeEngine.state.confirmed, fieldDrafts: { ...activeEngine.state.drafts, ...Object.fromEntries(fieldDrafts), ...(notesBase ? { 'shift-notes': { base: notesBase, value: $('shift-notes').value } } : {}) }, userId: accountKey(user) } : {}) });
    }
    function exportCsv() {
        if (!current) return;
        const cell = v => { let s = String(v ?? ''); if (/^[\s]*[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
        const iso = n => n ? new Date(n).toISOString() : '';
        const rows = [['Call', 'Stage', 'Reporting party', 'Location', 'Unit', 'Age (years)', 'Sex', 'CC / Notes', 'Nature of call', 'Outcome / resolution', 'Destination', 'EMS agency', 'EMS apparatus/unit', 'Created (UTC)', 'Dispatched (UTC)', 'On scene (UTC)', 'EMS activated (UTC)', 'Transport started (UTC)', 'Transport arrived (UTC)', 'Closed (UTC)', 'Assignment records (JSON)', 'Resource task records (JSON)', 'Earlier unassigned resource requests']];
        for (const c of current.calls) rows.push([c.number, inClinicCare(c) ? 'In clinic care' : C.STAGES[c.stage], c.reporter, c.location, C.assigned(c).map(a => a.name).join('; '), c.patient.age, c.patient.sex, c.patient.chiefComplaint, c.nature, c.resolution, C.effectiveDestination(c), c.ems?.agency || '', c.ems?.unitIdentifier || '', ...['created', 'dispatched', 'onscene', 'emsRequested', 'transporting', 'arrived', 'closed'].map(k => iso(c.timestamps[k])), JSON.stringify(c.assignments), JSON.stringify(c.resourceTasks || []), (c.resources || []).join('; ')]);
        download(`dispatch-calls-${current.date}.csv`, '\uFEFF' + rows.map(row => row.map(cell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
    }
    async function printCall() {
        const c = current.calls.find(x => x.id === selectedCallId); if (!c) return;
        let entries = audit.filter(a => a.callId === c.id);
        if (mode === 'shared') {
            try { entries = (await api(`events/${encodeURIComponent(current.id)}/calls/${encodeURIComponent(c.id)}/audit`)).audit; }
            catch { notify('The complete call record could not be loaded. Reconnect before printing.', true); return; }
        }
        const recordTime = n => n ? new Date(n).toISOString() : 'Not recorded';
        const assignments = c.assignments.map(a => `<section><h3>${esc(a.name)}</h3><p>Assigned: ${recordTime(a.assignedAt)}: ${a.releasedAt ? 'Released: ' + recordTime(a.releasedAt) : 'Still assigned'}</p><ul>${(a.history || []).map(h => `<li>${recordTime(h.at)}: ${C.STAGES[h.stage] || esc(h.stage)}${h.correction ? ' (correction)' : ''}${h.actor ? ': ' + esc(h.actor) : ''}</li>`).join('')}</ul></section>`).join('') || '<p>None</p>';
        const tasks = (c.resourceTasks || []).map(t => `<p>${esc(t.name)}: ${esc(t.resource)}: assigned ${recordTime(t.createdAt)} by ${esc(t.createdBy)}: ${t.completedAt ? 'completed ' + recordTime(t.completedAt) + ' by ' + esc(t.completedBy) : 'active'}</p>`).join('') || '<p>None</p>';
        const ems = c.timestamps.emsRequested ? `<h2>EMS details</h2><p>Activated: ${recordTime(c.timestamps.emsRequested)}</p><p>Transport destination: ${esc(c.ems?.destination || 'Not recorded')}</p><p>EMS agency: ${esc(c.ems?.agency || 'Not recorded')}</p><p>Responding apparatus/unit: ${esc(c.ems?.unitIdentifier || 'Not recorded')}</p>` : '';
        printSheet.innerHTML = `<h1>${esc(current.name)}: Call #${c.number}</h1><p>${esc(current.date)}: ${esc(current.venueName)}: ${inClinicCare(c) ? 'In clinic care' : C.STAGES[c.stage]}</p><h2>Call details</h2><p>Reporting party: ${esc(c.reporter)}</p><p>Location: ${esc(c.location)}</p><p>Age: ${c.patient.age === '' ? 'Unknown' : esc(c.patient.age)}: Sex: ${esc(c.patient.sex)}</p><p>CC / Notes: ${esc(c.patient.chiefComplaint)}</p><p>Nature of call: ${esc(c.nature)}</p><p>Outcome / resolution: ${esc(c.resolution || 'Not recorded')}</p><p>Transport destination: ${esc(C.effectiveDestination(c) || 'Not recorded')}</p>${ems}<h2>Assignments and response history</h2>${assignments}<h2>Supporting resource tasks</h2>${tasks}${c.resources?.length ? '<p>Earlier unassigned requests: ' + esc(c.resources.join(', ')) + '</p>' : ''}<h2>First recorded times (UTC)</h2>${Object.entries(c.timestamps).map(([k, n]) => `<p>${esc(k)}: ${recordTime(n)}</p>`).join('')}<h2>Activity (UTC)</h2>${entries.map(a => `<p>${recordTime(a.at)}: ${esc(a.actor)}: ${esc(a.message)}</p>`).join('')}`;
        window.print();
    }
    function reviewConflicts() {
        const conflicts = queue.filter(entry => entry.status === 'conflict');
        const official = activeEngine?.state.confirmed;
        openDialog('Review saved changes', `<p>Your edits remain saved on this device. Choose which version to use. Other calls can keep syncing.</p>${conflicts.map(entry => {
            const operation = entry.operation, call = official.calls.find(c => c.id === (operation.callId || operation.data?.callId));
            const fields = ['call.patch','call.collaborate'].includes(operation.type) ? operation.data.fields.map(field => {
                let local=field.value;
                if(operation.type==='call.collaborate')try{local=window.DispatchFields.preview(call,field.path,queue.filter(item=>item.operation.type==='call.collaborate'&&item.operation.callId===operation.callId).flatMap(item=>item.operation.data.fields.filter(change=>change.path===field.path).map(change=>change.update)));}catch{local='Local shared edit retained in the event backup';}
                return `<div class="conflict-values"><strong>${esc(sharedFieldNames[field.path] || field.path.replace('patient.', ''))}</strong><p>Synced: ${esc(valueAt(call || {}, field.path))}</p><p>Your edit: ${esc(local)}</p></div>`;
            }).join('') : `<p>${esc(entry.error || 'The saved record changed.')}</p><p>Your pending action: ${esc(operation.type.replaceAll('.', ' '))}${operation.data?.stage ? ': ' + esc(C.STAGES[operation.data.stage] || operation.data.stage) : ''}</p>`;
            return `<section class="conflict-entry"><h3>${operation.type.startsWith('wheelchair.') ? 'Wheelchairs' : call ? 'Call #' + call.number : operation.callId ? 'New call' : 'Unit board'}</h3>${fields}<div class="dialog-actions"><button type="button" class="secondary-btn" data-resolve-change="${esc(entry.requestId)}" data-keep-change="false">Use synced record</button>${user?.role === 'viewer' || syncView?.accessDenied ? '' : `<button type="button" class="primary-btn" data-resolve-change="${esc(entry.requestId)}" data-keep-change="true">${operation.type === 'call.patch' ? 'Keep my edit' : 'Retry after review'}</button>`}</div></section>`;
        }).join('') || '<p>All conflicts have been reviewed.</p>'}`, 'conflicts', true);
    }
    function openPasswordForm() {
        if (mode !== 'shared' || !user) return;
        openDialog('Change password', `<p>${user.mustChangePassword ? 'Choose your own password before opening the workspace.' : 'Changing your password signs out your other sessions.'}</p><form id="password-form"><fieldset class="stack-form"><label>Current password<input name="currentPassword" type="password" required autocomplete="current-password" maxlength="256"></label><label>New password<input name="password" type="password" required autocomplete="new-password" minlength="12" maxlength="256"></label><label>Confirm new password<input name="confirmation" type="password" required autocomplete="new-password" minlength="12" maxlength="256"></label><div class="dialog-actions"><button type="submit" class="primary-btn">Save password</button></div></fieldset></form>`, 'password');
    }
    function showTemporaryPassword(result) {
        openDialog('Temporary sign-in', `<p>Share these details directly with ${esc(result.user.username)}. They will need to choose a new password when they sign in.</p><div class="stack-form"><label>Username<input readonly value="${esc(result.user.username)}" autocomplete="off"></label><label>Temporary password<input readonly value="${esc(result.temporaryPassword)}" autocomplete="off" spellcheck="false"></label><p class="field-hint">The temporary password is shown only here. You can reset it again if needed.</p></div><div class="dialog-actions"><button type="button" class="primary-btn" data-users-back>Back to users</button></div>`, 'temporary-password');
    }
    async function manageUsers() {
        if (mode !== 'shared' || user?.role !== 'supervisor') return;
        const [accounts, history] = await Promise.all([api('users'), api('access-audit')]);
        const names = ids => ids.map(id => accounts.users.find(u => u.id === id)?.username || 'Account').join(', ') || 'none';
        const describe = entry => {
            const d = entry.details, name = d.username || accounts.users.find(u => u.id === d.userId)?.username || 'Account';
            if (entry.action === 'user.create') return `Created ${name} as ${roleLabel(d.role)}`;
            if (entry.action === 'user.update') return `${name}: ${roleLabel(d.after.role)}, ${d.after.active ? 'active' : 'disabled'}`;
            if (entry.action === 'user.password-reset') return `Reset password for ${name}`;
            if (entry.action === 'user.password-change') return `${name} changed their password`;
            if (entry.action === 'event.access') return `${eventList.find(e => e.id === d.eventId)?.name || 'Event'}: event access set for ${names(d.after)}`;
            return `Set up manager ${name}`;
        };
        openDialog('Manage users', `<p>Managers manage accounts and shows. Dispatchers can dispatch all shows. Viewers can view all shows.</p>
            <form id="new-user-form"><fieldset class="account-create form-grid"><label>Username<input name="username" required minlength="3" maxlength="50" autocomplete="off" pattern="[a-zA-Z0-9](?:[a-zA-Z0-9_.]|-){2,49}"></label><label>Role<select name="role">${['dispatcher', 'viewer', 'supervisor'].map(r => `<option value="${r}">${roleLabel(r)}</option>`).join('')}</select></label><button type="submit" class="primary-btn">Add user</button></fieldset></form>
            <div class="account-list">${accounts.users.map(account => `<form class="account-row" data-account-id="${esc(account.id)}"><fieldset><h3>${esc(account.username)}${account.id === user.id ? ' (you)' : ''}</h3><div class="account-fields"><label>Role<select name="role"${account.id === user.id ? ' disabled' : ''}>${['supervisor', 'dispatcher', 'viewer'].map(r => `<option value="${r}"${account.role === r ? ' selected' : ''}>${roleLabel(r)}</option>`).join('')}</select></label><label>Status<select name="active"${account.id === user.id ? ' disabled' : ''}><option value="true"${account.active ? ' selected' : ''}>Active</option><option value="false"${!account.active ? ' selected' : ''}>Disabled</option></select></label>${account.id === user.id ? '' : `<button type="submit" class="secondary-btn">Save user</button><button type="button" class="text-btn" data-reset-user="${esc(account.id)}" data-reset-name="${esc(account.username)}">Reset password</button>`}</div></fieldset></form>`).join('')}</div>
            <details class="account-history"><summary>Access history</summary><ol>${history.audit.map(entry => `<li><strong>${esc(entry.actor)}</strong>: ${esc(describe(entry))}<time>${esc(dateFormat.format(entry.at))} ${esc(when(entry.at))}</time></li>`).join('') || '<li>No access changes yet.</li>'}</ol></details>`, 'users', true);
    }

    $('new-call').addEventListener('click', e => e.detail > 1 ? undefined : openCallForm());
    $('new-event').addEventListener('click', () => openEventForm());
    $('event-select').addEventListener('change', e => void switchEvent(e.target.value));
    $('event-year').addEventListener('change', renderEvents);
    $('show-venue-filter').addEventListener('change', renderShowMenu);
    $('show-clinic-patients').addEventListener('change', e => {
        showClinicPatients = e.target.checked;
        try { localStorage.setItem(clinicVisibilityKey, String(showClinicPatients)); } catch {}
        renderCalls();
    });
    $('call-search').addEventListener('input', e => { query = e.target.value; renderCalls(); });
    document.addEventListener('click', async e => {
        const target = e.target.closest('[data-open-call],[data-open-show],[data-call-filter],[data-new-call],[data-event-tool],#retry-save');
        if (!target) return;
        if (target.dataset.openShow) { e.preventDefault(); await switchEvent(target.dataset.openShow); return; }
        if (target.dataset.openCall) { e.preventDefault(); openCall(target.dataset.openCall); }
        if (target.hasAttribute('data-new-call')) openCallForm();
        if (target.dataset.callFilter) { callFilter = target.dataset.callFilter; renderCalls(); }
        if (target.id === 'retry-save') {
            await retryQueue();
        }
        if (target.dataset.eventTool) {
            $('event-menu').open = false;
            boardSetupMenu.open = false;
            try {
                const action = target.dataset.eventTool;
                if (action === 'shows') await showShows();
                if (action === 'create') openEventForm();
                if (action === 'edit') openEventForm(true);
                if (action === 'status' && current && confirm(`${current.status === 'closed' ? 'Reopen' : 'Close'} this show?`)) await execute({ type: current.status === 'closed' ? 'event.reopen' : 'event.close' });
                if (action === 'signin') openLogin('Sign in with the same account to sync your saved changes.');
                if (action === 'conflicts') reviewConflicts();
                if (action === 'users') await manageUsers();
                if (action === 'password') openPasswordForm();
                if (action === 'export') await exportEvent();
                if (action === 'csv') exportCsv();
                if (action === 'import' && mode === 'training') restoreInput.click();
                if (action === 'example' && mode === 'training') {
                    const sample = makeTrainingExample(); current = sample.event; audit = sample.audit; saveTraining(); applyCurrent(); setView('venue');
                }
                if (action === 'logout' && mode === 'shared') {
                    if (boardTimer && !(await flushBoard())) return;
                    if (localWrites) return notify('Wait for this device to finish saving before signing out.', true);
                    await rememberAccount(true);
                    try { await api('logout', { method: 'POST', body: '{}' }); } catch {}
                    activeEngine = null; syncView = null; user = null; csrf = ''; eventList = []; queue = []; openLogin(); renderEvents();
                }
            } catch (error) { notify(error.message, true); }
        }
    });
    $('venue-canvas').addEventListener('click', e => {
        const pin = e.target.closest('.call-map-pin'); if (!pin) return;
        e.preventDefault(); e.stopImmediatePropagation(); openCall(pin.dataset.openCall);
    }, true);
    $('venue-canvas').addEventListener('keydown', e => {
        const pin = e.target.closest('.call-map-pin'); if (pin && ['Enter', ' '].includes(e.key)) { e.preventDefault(); e.stopImmediatePropagation(); openCall(pin.dataset.openCall); }
    }, true);
    dialog.addEventListener('cancel', e => { e.stopPropagation(); if (dialog.dataset.view === 'login' || (dialog.dataset.view === 'password' && user?.mustChangePassword) || busy) e.preventDefault(); });
    dialog.addEventListener('keydown', e => { e.stopPropagation(); });
    dialog.addEventListener('click', async e => {
        if (busy) return;
        const button = e.target.closest('button'); if (!button) return;
        if (button.hasAttribute('data-close-review-back')) { resumeCloseEditing(); return; }
        if (button.dataset.confirmClose) return confirmCloseCall(button.dataset.confirmClose, button);
        if (button.dataset.resolveChange) {
            try {
                const entry = queue.find(item => item.requestId === button.dataset.resolveChange);
                await localWrite(activeEngine.resolve(button.dataset.resolveChange, button.dataset.keepChange === 'true'));
                if(entry?.operation.type==='call.collaborate')liveBoard?.reset(entry.operation.callId,entry.operation.data.fields.map(field=>field.path));
                if (entry?.operation.type === 'call.patch') for (const field of entry.operation.data.fields) {
                    const key = fieldKey(entry.operation.callId,field.path), draft = fieldDrafts.get(key);
                    const value = field.path === 'patient.age' ? String(draft?.value ?? '').trim() === '' ? '' : Number(draft.value) : String(draft?.value ?? '').trim();
                    if (draft && JSON.stringify(value) === JSON.stringify(field.value)) { fieldDrafts.delete(key); clearTimeout(fieldTimers.get(key)); fieldTimers.delete(key); }
                }
                renderCalls(); reviewConflicts();
            }
            catch (error) { dialogError(error.message); }
            return;
        }
        if (button.hasAttribute('data-users-back')) { try { await manageUsers(); } catch (error) { dialogError(error.message); } return; }
        if (button.dataset.resetUser) {
            if (!confirm(`Reset ${button.dataset.resetName}'s password and sign out their active sessions?`)) return;
            setBusy(true);
            try { showTemporaryPassword(await api(`users/${encodeURIComponent(button.dataset.resetUser)}/password-reset`, { method: 'POST', body: '{}' })); }
            catch (error) { dialogError(error.message); }
            finally { setBusy(false); }
            return;
        }
        if (button.hasAttribute('data-close-dialog')) { dialog.close(); return; }
        if (button.hasAttribute('data-back-call')) { dialog.close(); openCall(selectedCallId); return; }
        const c = current?.calls.find(x => x.id === selectedCallId);
        if (button.dataset.releaseTeam && c) {
            await execute({ type: 'call.release', callId: c.id, data: { teamId: button.dataset.releaseTeam } });
        }
        if (button.dataset.progressStage && c) {
            if (button.dataset.progressStage === 'onscene') await execute({ type: 'call.progress', callId: c.id, data: { stage: 'onscene', ...(button.dataset.progressTeam ? { teamId: button.dataset.progressTeam } : {}) } });
            else openAction('progress', button.dataset.progressStage, button.dataset.progressTeam || '');
        }
        if (button.dataset.callAction && c) {
            const action = button.dataset.callAction;
            if (action === 'print') printCall();
            else if (action === 'edit') openCallForm(c);
            else if (action === 'ems') await execute({ type: 'call.ems', callId: c.id });
            else openAction(action);
        }
    });
    dialog.addEventListener('change', e => {
        if (e.target.hasAttribute('data-event-venue')) {
            const custom = e.target.value === '__custom__', form = e.target.closest('form');
            form.querySelector('[data-custom-venue-field]').hidden = !custom;
            const input = form.querySelector('[name="customVenueName"]');
            input.disabled = !custom; input.required = custom;
            if (custom) input.focus();
            return;
        }
        if (!e.target.hasAttribute('data-cancellation-reason')) return;
        const custom = e.target.value === '__other__', form = e.target.closest('form');
        form.querySelector('.other-cancellation-field').hidden = !custom;
        const input = form.querySelector('[data-other-cancellation]'); input.required = custom;
        if (custom) input.focus();
    });
    dialog.addEventListener('submit', async e => {
        e.preventDefault(); if (busy) return;
        const form = e.target, fields = Object.fromEntries(new FormData(form));
        try {
            if (form.id === 'login-form') {
                setBusy(true);
                try { const result = await api('login', { method: 'POST', body: JSON.stringify(fields) }); user = result.user; csrf = result.csrf;collaborativeFieldsEnabled=result.features?.collaborativeFields===true; mode = 'shared'; dialog.close(); setBusy(false); await afterLogin(); }
                finally { setBusy(false); }
            } else if (form.id === 'password-form') {
                if (fields.password !== fields.confirmation) return dialogError('The new passwords do not match.');
                const required = !!user.mustChangePassword;
                if (!required && queue.length) return dialogError('Confirm pending saves before changing your password.');
                setBusy(true);
                try {
                    const result = await api('account/password', { method: 'POST', body: JSON.stringify({ currentPassword: fields.currentPassword, password: fields.password }) });
                    user = result.user; csrf = result.csrf; dialog.close();
                    if (required) await afterLogin();
                    notify('Password changed.');
                } finally { setBusy(false); }
            } else if (form.id === 'new-user-form' || form.dataset.accountId) {
                setBusy(true);
                try {
                    if (form.id === 'new-user-form') showTemporaryPassword(await api('users', { method: 'POST', body: JSON.stringify(fields) }));
                    else {
                        await api(`users/${encodeURIComponent(form.dataset.accountId)}`, { method: 'PATCH', body: JSON.stringify({ role: fields.role, active: fields.active === 'true' }) });
                        await manageUsers(); notify('User access updated.');
                    }
                } finally { setBusy(false); }
            } else if (form.id === 'call-action-form') {
                const type = form.dataset.action;
                if (fields.resolution === '__other__') fields.resolution = fields.customReason || '';
                delete fields.customReason;
                const operation = { type: { progress: 'call.progress', correct: 'call.correctStage', close: 'call.close', cancel: 'call.cancel', reopen: 'call.reopen' }[type], callId: selectedCallId, data: { ...fields, ...(form.dataset.stage ? { stage: form.dataset.stage } : {}), ...(form.dataset.teamId ? { teamId: form.dataset.teamId } : {}) } };
                if (await execute(operation)) { const c = current.calls.find(x => x.id === selectedCallId); callFilter = callBucket(c); dialog.close(); renderCalls(); openCall(c.id); }
            } else if (form.id === 'event-form') {
                if (fields.venueName === '__custom__') {
                    fields.venueName = (fields.customVenueName || '').trim();
                    if (!fields.venueName) return dialogError('Enter a custom venue name.');
                }
                delete fields.customVenueName;
                if (form.dataset.edit === 'true') { if (await execute({ type: 'event.edit', data: fields })) dialog.close(); }
                else {
                    if (boardTimer && !(await flushBoard())) return;
                    setBusy(true);
                    try {
                        if (mode === 'training') { current = C.createEvent(fields, blankBoard(fields.venueName), { id: uid(), now: Date.now() }); audit = [{ id: uid(), at: Date.now(), actor: user.username, type: 'event.create', message: 'Created event' }]; saveTraining(); }
                        else {
                            const board = blankBoard(fields.venueName);
                            current = C.createEvent(fields, board, { id: uid(), now: Date.now() }); audit = [];
                            activeEngine = makeEngine(current.id);
                            await localWrite(activeEngine.open({ event: current, audit: [] }));
                            await localWrite(activeEngine.create(current, fields, board));
                            eventList.push(current); await rememberAccount();
                        }
                        undoHistory.length = 0; updateUndoControls(); dialog.close(); applyCurrent(); setScreen('dispatch');
                    } finally { setBusy(false); }
                }
            }
        } catch (error) { dialogError(error.message); }
    });
    restoreInput.addEventListener('change', async () => {
        const file = restoreInput.files[0]; restoreInput.value = ''; if (!file || mode !== 'training') return;
        try {
            if (file.size > 20 * 1024 * 1024) throw new Error('Choose a backup smaller than 20 MB.');
            const backup = C.validateBackup(JSON.parse(await file.text()));
            if (!confirm('Restore these events into training mode? Matching training events will be replaced.')) return;
            for (const event of backup.events) { const i = training.events.findIndex(e => e.id === event.id); if (i < 0) training.events.push(event); else training.events[i] = event; training.audit[event.id] = backup.audit?.[event.id] || []; }
            training.events = training.events.map(C.normalizeEvent);
            current = C.normalizeEvent(backup.events[0]); audit = C.clone(training.audit[current.id]); saveTraining(); applyCurrent(); notify('Training backup restored.');
        } catch (error) { notify(error.message, true); }
    });
    window.addEventListener('beforeunload', e => { if (boardTimer || localWrites || localSaveFailed) { e.preventDefault(); e.returnValue = ''; } });
    document.addEventListener('click', e => { if (!$('event-menu').contains(e.target)) $('event-menu').open = false; });
    setInterval(async () => {
        if (mode !== 'shared' || !user || busy || polling || document.hidden) return;
        polling = true;
        try {
            const profile = await offlineStore.meta('profile:' + accountKey(user));
            if (profile?.locked) { activeEngine = null; syncView = null; user = null; queue = []; eventList = []; openLogin(); renderEvents(); return; }
            const session = await api('session');
            if (!session.authenticated || accountKey(session.user) !== accountKey(user)) {
                if (activeEngine) { activeEngine.status = 'sign-in'; await activeEngine.change(state => { state.authRequired = true; }); }
                return;
            }
            user = session.user; csrf = session.csrf || '';if(session.features)collaborativeFieldsEnabled=session.features.collaborativeFields===true;
            if (screen === 'shows') await refreshEventList();
            for (const instance of engines.values()) if (instance.userId === accountKey(user)) { instance.user = user;if(instance===activeEngine&&liveBoard?.live){await instance.reload();await instance.sync();}else await refreshSelected(instance); }
        } catch { if (activeEngine) { activeEngine.status = 'offline'; activeEngine.emit(); } }
        finally { polling = false; }
    }, 3000);
    window.addEventListener('online', () => { if (mode === 'shared') void (async () => { try { const session = await api('session'); if (session.authenticated && accountKey(session.user) === accountKey(user)) { user = session.user; csrf = session.csrf; await refreshEventList(); for (const instance of engines.values()) if (instance.userId === accountKey(user)) { instance.user = user; await refreshSelected(instance); } } } catch {} })(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && activeEngine) void activeEngine.reload(); });
    dock.addEventListener('focusin', e => {
        const row = e.target.closest('[data-call-id]');
        if (row) { selectedCallId = row.dataset.callId; for (const [id, refs] of rowCache) refs.row.classList.toggle('is-selected', id === selectedCallId); }
        if (e.target.dataset.callField) beginField(e.target);
        paintSharedEdits();
    });
    dock.addEventListener('input', e => {
        const input = e.target; if (!input.dataset.callField) return;
        if(sharedField(input.dataset.callField)){
            const binding=liveBoard.get(input.dataset.callId,input.dataset.callField);
            if(binding?.composing||e.isComposing){const key=fieldKey(input.dataset.callId,input.dataset.callField);void localWrite(activeEngine.draft(key,{expected:binding?.compositionExpected??valueAt(rowCall(input.dataset.callId),input.dataset.callField),value:input.value,dirty:true,composition:true})).catch(()=>{});return;}
            void commitSharedField(input);return;
        }
        beginField(input); const key = fieldKey(input.dataset.callId, input.dataset.callField), draft = fieldDrafts.get(key);
        if (draft) { draft.dirty = true; draft.error = false; draft.value = input.value; if (mode === 'shared') void localWrite(activeEngine.draft(key, draft)).catch(() => {}); }
        clearTimeout(fieldTimers.get(key)); fieldTimers.set(key, setTimeout(() => { void commitField(input); }, 700));
        paintSharedEdits();
    });
    dock.addEventListener('compositionstart',e=>{const input=e.target;if(sharedField(input.dataset.callField)){const binding=liveBoard.get(input.dataset.callId,input.dataset.callField);binding?.startComposition();}});
    dock.addEventListener('compositionend',e=>{const input=e.target;if(sharedField(input.dataset.callField)){const binding=liveBoard.get(input.dataset.callId,input.dataset.callField);if(binding)binding.composing=false;void commitSharedField(input);}});
    dock.addEventListener('focusout', e => {
        if (e.target.dataset.callField) { void commitField(e.target); renderCalls(); }
        if (e.target.hasAttribute('data-unit-select')) renderCalls();
    });
    function activateEMS(callId) {
        if (rowCall(callId)?.timestamps.emsRequested) {
            expandedEMS.has(callId) ? expandedEMS.delete(callId) : expandedEMS.add(callId);
            renderCalls(); return Promise.resolve(true);
        }
        if (readonly()) return Promise.resolve(false);
        expandedEMS.add(callId);
        return execute({ type: 'call.ems', callId, data: {} }).then(saved => {
            if (!rowCall(callId)?.timestamps.emsRequested) expandedEMS.delete(callId);
            renderCalls(); return saved;
        });
    }
    function showResources(id) { selectedCallId = id; expandedResources.has(id) ? expandedResources.delete(id) : expandedResources.add(id); renderCalls(); }
    async function changeOutcome(input) {
        const row = input.closest('[data-call-id]'), call = rowCall(row?.dataset.callId);
        if (!call || readonly()) return;
        const refs = rowCache.get(call.id); refs.outcomeSelect.dataset.custom = String(input.value === '__other__');
        refs.row.querySelector('.custom-outcome').hidden = input.value !== '__other__';
        const text = refs.fields.get('resolution');
        if (input.value === '__other__') { text.value = OUTCOMES.includes(call.resolution) ? '' : call.resolution;if(sharedField('resolution'))await commitSharedField(text,true);text.focus(); return; }
        text.value = input.value;if(sharedField('resolution'))await commitSharedField(text,true);else await commitField(text); renderCalls();
    }
    dock.addEventListener('change', async e => {
        const input = e.target, row = input.closest('[data-call-id]'), call = rowCall(row?.dataset.callId);
        if (input.dataset.callField) return commitField(input);
        if (!call || readonly()) return;
        selectedCallId = call.id;
        if (input.hasAttribute('data-unit-select')) {
            const teamId = input.value; input.value = '';
            if (!teamId) return;
            if (call.assignments.length) return;
            await execute({ type: 'call.assign', callId: call.id, data: { teamId } });
        } else if (input.hasAttribute('data-outcome-select')) {
            await changeOutcome(input);
        } else if (input.hasAttribute('data-resource-needed')) {
            const panel = rowCache.get(call.id).resourcePanel, custom = input.value === '__other__';
            panel.querySelector('.other-resource-field').hidden = !custom; panel.querySelector('[data-other-resource]').required = custom;
            if (custom) panel.querySelector('[data-other-resource]').focus();
        } else if (input.hasAttribute('data-resource-team')) colorTeam(input, input.value);
    });
    dock.addEventListener('submit', async e => {
        if (!e.target.classList.contains('resource-task-form')) return;
        e.preventDefault(); if (readonly()) return;
        const panel = e.target.closest('[data-call-id]'), call = rowCall(panel.dataset.callId); if (!call) return;
        const teamId = e.target.querySelector('[data-resource-team]').value, resourceInput = e.target.querySelector('[data-resource-needed]');
        const resource = resourceInput.value === '__other__' ? e.target.querySelector('[data-other-resource]').value : resourceInput.value;
        const taskId = uid(), saved = execute({ type: 'call.resource.add', callId: call.id, taskId, data: { teamId, resource } });
        if (rowCall(call.id).resourceTasks.some(t => t.id === taskId)) { resourceInput.value = ''; e.target.querySelector('[data-other-resource]').value = ''; e.target.querySelector('[data-other-resource]').required = false; e.target.querySelector('.other-resource-field').hidden = true; }
        await saved;
    });
    dock.addEventListener('pointerdown', e => {
        const button = e.target.closest('[data-row-response],[data-unit-response]');
        if (button) pressedResponses.set(button, { stage: button.dataset.nextStage, teamId: button.dataset.teamId });
    });
    dock.addEventListener('click', async e => {
        const button = e.target.closest('button'), row = button?.closest('[data-call-id]');
        if (!button || !row) return;
        const call = rowCall(row.dataset.callId); if (!call) return;
        selectedCallId = call.id;
        if (button.hasAttribute('data-row-more')) { showExtra(call.id); return; }
        if (button.hasAttribute('data-row-attach')) { openAttachUnits(call.id, button.dataset.leadTeamId); return; }
        if (button.hasAttribute('data-row-resources')) { showResources(call.id); return; }
        if (button.dataset.rowTool === 'history') return loadRowHistory(call.id);
        if (button.dataset.rowTool === 'print') return printCall();
        if (button.hasAttribute('data-row-ems')) return activateEMS(call.id);
        if (readonly()) return;
        if (button.hasAttribute('data-row-detach')) {
            closeInlineDropdown();
            await execute({ type: 'call.release', callId: call.id, data: { teamId: button.dataset.teamId, detachOnly: true } });
            return;
        }
        if (button.hasAttribute('data-task-complete')) await execute({ type: 'call.resource.complete', callId: call.id, data: { taskId: button.dataset.taskId } });
        else if (button.hasAttribute('data-row-response') || button.hasAttribute('data-unit-response')) {
            const intent = pressedResponses.get(button) || { stage: button.dataset.nextStage, teamId: button.dataset.teamId }; pressedResponses.delete(button);
            if (intent.stage === 'release') await execute({ type: 'call.release', callId: call.id, data: { teamId: intent.teamId } });
            else if (intent.stage) await execute({ type: 'call.progress', callId: call.id, data: { stage: intent.stage, teamId: intent.teamId } });
        } else if (button.hasAttribute('data-row-close')) {
            if (C.active(call)) await requestCloseCall(call.id);
            else openAction('reopen');
        } else if (button.dataset.rowTool) openAction(button.dataset.rowTool, undefined, button.dataset.rowTool === 'correct' ? unitForRow(call)?.teamId || '' : '');
    });

    dock.addEventListener('keydown', e => {
        const input = e.target;
        if (!input.dataset.callField) return;
        const call = rowCall(input.dataset.callId); if (!call) return;
        if(sharedField(input.dataset.callField)&&(e.ctrlKey||e.metaKey)&&['z','y'].includes(e.key.toLowerCase())){const binding=liveBoard.get(call.id,input.dataset.callField);if(binding){e.preventDefault();e.stopPropagation();void binding.undoEdit(e.key.toLowerCase()==='y'||e.shiftKey);}return;}
        if (e.key === 'Escape') {
            const key = fieldKey(call.id, input.dataset.callField), draft = fieldDrafts.get(key);
            if (!draft?.dirty && !draft?.error) return;
            e.preventDefault(); e.stopPropagation();
            clearTimeout(fieldTimers.get(key)); fieldTimers.delete(key); fieldDrafts.delete(key); rowErrors.delete(call.id);
            if (mode === 'shared') void localWrite(activeEngine.draft(key, null)).catch(() => {});
            input.value = valueAt(call, input.dataset.callField) ?? ''; renderCalls();
        } else if (e.key === 'Enter') {
            if (input.tagName.toLowerCase() === 'textarea' && input.dataset.callField !== 'location' && !e.ctrlKey && !e.metaKey) return;
            e.preventDefault(); void commitField(input);
            if (input.dataset.callField === 'location' && !C.assigned(call).length) rowCache.get(call.id).unit.focus({ preventScroll: true });
        }
    });
    document.addEventListener('keydown', e => {
        if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'n' && !e.repeat && !dialog.open) { e.preventDefault(); void openCallForm(); }
    });

    setInterval(() => { renderResponseTimers(); paintSharedEdits(); }, 1000);
    // Wheelchair inventory is stored on the event and uses the shared action queue.
    const WC = window.DispatchWheelchairs;
    let wheelchairState = WC.create(0, 0);
    let setupChairSaving = false;
    let wcSubmitting = false, wcResumeAfterSetup = null;
    let wcQueue = Promise.resolve();
    function wcSyncState() { wheelchairState = WC.normalize(current?.wheelchairInventory); }
    function syncSetupWheelchairs() {
        const form = $('setup-wheelchair-form');
        if (!form || !current) return;
        const state = WC.normalize(current.wheelchairInventory), counts = WC.counts(state), note = $('setup-chair-note');
        const changed = form.dataset.eventId !== current.id;
        if (changed) { form.dataset.eventId = current.id; form.dataset.dirty = 'false'; note.dataset.message = ''; note.dataset.error = 'false'; }
        const locked = state.chairs.some(chair => chair.status !== 'available');
        for (const field of form.querySelectorAll('input')) {
            if (changed || form.dataset.dirty !== 'true' && document.activeElement !== field) field.value = counts[field.name || field.getAttribute('name')];
            field.disabled = readonly() || busy || setupChairSaving || locked;
        }
        form.querySelector('button[type="submit"]').disabled = readonly() || busy || setupChairSaving || locked;
        note.textContent = locked ? 'Return all wheelchairs before changing starting counts.' : note.dataset.message || '';
        note.hidden = !note.textContent;
    }
    $('setup-wheelchair-form').addEventListener('input', () => {
        $('setup-wheelchair-form').dataset.dirty = 'true';
        $('setup-chair-note').dataset.message = ''; $('setup-chair-note').dataset.error = 'false';
    });
    $('setup-wheelchair-form').addEventListener('submit', async event => {
        event.preventDefault();
        if (readonly() || busy || setupChairSaving) return;
        const form = event.target, values = new FormData(form), eventId = current.id, note = $('setup-chair-note');
        if (form.dataset.eventId !== eventId) return;
        setupChairSaving = true; note.dataset.message = ''; note.dataset.error = 'false'; syncSetupWheelchairs();
        try {
            if (['clinic', 'table'].some(name => values.get(name) == null || values.get(name) === '')) throw Error('Enter a wheelchair count for both locations.');
            await wcAction('wheelchair.setup', { clinic: Number(values.get('clinic')), table: Number(values.get('table')) });
            if (current?.id !== eventId) return;
            form.dataset.dirty = 'false'; note.dataset.message = 'Wheelchair counts saved.';
        } catch (error) {
            if (current?.id === eventId) { note.dataset.message = error.message; note.dataset.error = 'true'; }
        } finally { setupChairSaving = false; syncSetupWheelchairs(); }
    });
    function wcHome() { wcResumeAfterSetup = null; wcSyncState(); if (WC.counts(wheelchairState).total === 0) openWheelchairSetup(); else openWheelchairManager(); }
    const wcIconBody = '<circle cx="15" cy="4" r="2" fill="currentColor" stroke="none"/><path d="m13 8-2 6h7l2 6M12 10h5M9 12a5 5 0 1 0 6 7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>';
    const wcIcon = `<svg viewBox="0 0 24 24" aria-hidden="true">${wcIconBody}</svg>`;
    const wcStockLocations = [
        { place: 'clinic', post: 'clinic-zone', name: 'Clinic', board: '#clinic-zone .zone-title' },
        { place: 'table', post: 'venue-1-table-service', name: 'Table service', board: '[data-location="venue-1-table-service"] .post-sign' }
    ];
    const wcDialog = document.createElement('dialog');
    wcDialog.className = 'wc-dialog'; wcDialog.id = 'wheelchair-dialog';
    wcDialog.setAttribute('aria-labelledby', 'wc-dialog-title'); document.body.append(wcDialog);
    let wcDialogKind = '', wcPending = null;
    const wcSummary = document.createElement('button');
    wcSummary.type = 'button'; wcSummary.className = 'wc-summary'; wcSummary.id = 'wheelchair-summary';
    wcSummary.setAttribute('aria-haspopup', 'dialog');
    const wcHeading = document.createElement('div'); wcHeading.className = 'wc-heading-tools';
    const wcTitle = dock.querySelector('.call-console-heading');
    wcTitle.parentElement.insertBefore(wcHeading, wcTitle); wcHeading.append(wcTitle, wcSummary);
    wcSummary.addEventListener('click', wcHome);
    wcDialog.addEventListener('keydown', event => event.stopPropagation());
    wcDialog.addEventListener('cancel', () => { wcPending = null; wcResumeAfterSetup = null; wcDialogKind = ''; });
    wcDialog.addEventListener('click', event => {
        if (event.target.closest('[data-wc-close]')) { wcPending = null; wcResumeAfterSetup = null; wcDialogKind = ''; wcDialog.close(); }
    });

    function wcModal(title, body, kind) {
        closeInlineDropdown();
        wcDialogKind = kind;
        wcDialog.dataset.view = kind;
        wcDialog.dataset.eventId = current?.id || '';
        wcDialog.innerHTML = `<div class="wc-dialog-heading"><h2 id="wc-dialog-title" tabindex="-1">${esc(title)}</h2><button type="button" class="wc-dialog-close" data-wc-close aria-label="Close">×</button></div>${body}`;
        for (const form of wcDialog.querySelectorAll('form')) form.dataset.eventId = current?.id || '';
        const canEditWheelchairs = screen === 'dispatch' && current && ['dispatcher','supervisor'].includes(user?.role) && !syncView?.accessDenied;
        if (!canEditWheelchairs) {
            for (const input of wcDialog.querySelectorAll('input, select, button[type="submit"], [data-wc-return-view], [data-wc-return], [data-wc-release], [data-wc-move], [data-wc-discharge], [data-wc-add-view], [data-wc-unavailable-view], [data-wc-setup-view], [data-wc-handoff-view]')) input.disabled = true;
        }
        if (!wcDialog.open) wcDialog.showModal();
        $('wc-dialog-title').focus({ preventScroll: true });
    }
    function wcError(message) {
        let error = wcDialog.querySelector('.wc-error');
        if (!error) { error = document.createElement('p'); error.className = 'wc-error'; error.setAttribute('role', 'alert'); wcDialog.append(error); }
        error.textContent = message;
    }
    function wcLocation(chair) {
        if (chair.purpose === 'discharge') return 'With clinic staff for discharge';
        if (chair.location === 'scene') return current?.calls.find(c => c.id === chair.callId)?.location || 'With responding unit';
        if (chair.location === 'transport') return 'Transporting to ' + (chair.destination || 'clinic');
        return chair.location === 'clinic' ? 'At clinic, still in use' : WC.placeName(chair.location);
    }
    function badgeTeam(node, active) {
        if (!node) return;
        node.classList.toggle('wc-team-has-chair', active);
        const old = node.querySelector('.wc-team-badge');
        if (!active) { old?.remove(); return; }
        if (!old) {
            const badge = document.createElement('span'); badge.className = 'wc-team-badge';
            badge.title = 'Wheelchair attached'; badge.setAttribute('role', 'img'); badge.setAttribute('aria-label', 'Wheelchair attached');
            badge.innerHTML = wcIcon; node.append(badge);
        }
    }
    function paintWheelchairTeams() {
        const carrying = new Set(wheelchairState.chairs.filter(c => ['in-use', 'needs-return'].includes(c.status) && c.teamId).map(c => c.teamId));
        for (const refs of rowCache.values()) for (const [id, node] of refs.teamLabels) badgeTeam(node, carrying.has(id));
        for (const node of document.querySelectorAll('.venue-unit[data-move-team]')) badgeTeam(node, carrying.has(node.dataset.moveTeam));
        for (const node of document.querySelectorAll('.team-badge')) badgeTeam(node, carrying.has(node.id));
        for (const marker of document.querySelectorAll('.venue-map-unit')) {
            const old = marker.querySelector('.wc-map-badge');
            if (!carrying.has(marker.dataset.mapTeam)) { old?.remove(); continue; }
            if (old) continue;
            const ball = marker.querySelector('.venue-unit-ball'); if (!ball) continue;
            const badge = document.createElementNS('http://www.w3.org/2000/svg', 'g');
            badge.setAttribute('class', 'wc-map-badge'); badge.setAttribute('role', 'img'); badge.setAttribute('aria-label', 'Wheelchair attached');
            badge.setAttribute('transform', `translate(${Number(ball.getAttribute('cx')) + 12} ${Number(ball.getAttribute('cy')) + 9})`);
            badge.innerHTML = `<circle cx="0" cy="0" r="9"/><g transform="translate(-7 -7) scale(.58)" color="var(--ink)">${wcIconBody}</g>`;
            marker.append(badge);
        }
    }
    function addWheelchairMapStock(svg) {
        if (!svg || !current) return;
        const n = WC.counts(wheelchairState);
        for (const location of wcStockLocations) {
            let badge = svg.querySelector(`[data-wc-stock-place="${location.place}"]`);
            if (!badge) {
                const caption = svg.querySelector(`.venue-team-layer[data-venue-post="${location.post}"] .venue-side-label`);
                if (!caption) continue;
                const box = caption.getBBox();
                badge = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
                badge.setAttribute('class', 'venue-side-label wc-location-badge');
                badge.setAttribute('data-wc-stock-place', location.place);
                badge.setAttribute('x', box.x + box.width + 6);
                badge.setAttribute('y', box.y + box.height / 2 - 9);
                badge.setAttribute('width', '34'); badge.setAttribute('height', '18');
                badge.setAttribute('viewBox', '0 0 34 18'); badge.setAttribute('tabindex', '0'); badge.setAttribute('role', 'button');
                // The label arranger measures and moves this badge with the other captions.
                badge.getBBox = () => ({ x: Number(badge.getAttribute('x')), y: Number(badge.getAttribute('y')), width: 34, height: 18 });
                badge.innerHTML = `<rect x="0" y="0" width="34" height="18" rx="3"/><g transform="translate(1 1) scale(.67)" color="var(--ink)">${wcIconBody}</g><text class="wc-stock-value" x="20" y="13">${n[location.place]}</text>`;
                caption.parentElement.append(badge);
            }
            badge.querySelector('.wc-stock-value').textContent = String(n[location.place]);
            badge.setAttribute('aria-label', `${location.name}: ${n[location.place]} available wheelchairs`);
            badge.setAttribute('data-empty', String(n[location.place] === 0));
        }
    }
    function paintWheelchairStock() {
        if (!current) return;
        const n = WC.counts(wheelchairState);
        addWheelchairMapStock($('venue-canvas').querySelector('svg'));
        for (const location of wcStockLocations) {
            const target = document.querySelector(location.board); if (!target) continue;
            let badge = target.querySelector('.wc-stock-pill');
            if (!badge) {
                badge = document.createElement('button'); badge.type = 'button'; badge.className = 'wc-stock-pill';
                badge.dataset.wcStockPlace = location.place;
                badge.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); wcHome(); });
                target.append(badge);
            }
            badge.innerHTML = `${wcIcon}<b>${n[location.place]}</b>`;
            badge.title = `${location.name}: ${n[location.place]} available wheelchairs`;
            badge.setAttribute('aria-label', badge.title);
            badge.dataset.empty = String(n[location.place] === 0);
        }
    }
    for (const type of ['click', 'keydown']) $('venue-canvas').addEventListener(type, event => {
        if (!event.target.closest('.wc-location-badge')) return;
        if (type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
        event.preventDefault(); event.stopImmediatePropagation();
        if (Date.now() >= suppressVenueClickUntil) wcHome();
    }, true);
    function renderWheelchairTracking() {
        if (!current) return;
        wcSyncState();
        syncSetupWheelchairs();
        const n = WC.counts(wheelchairState), x = WC.exceptions(wheelchairState);
        wcSummary.classList.toggle('wc-needs-setup', n.total === 0);
        wcSummary.innerHTML = n.total === 0 ? '<span class="wc-caption">Wheelchairs</span><span>Not set up</span><span class="wc-manage-label">Set up</span>' : `<span class="wc-caption">Wheelchairs</span><span data-empty="${n.clinic === 0}">Clinic <b>${n.clinic}</b></span><span data-empty="${n.table === 0}">Table service <b>${n.table}</b></span><span>In use <b>${n.busy}</b></span>${x.pending ? `<span class="wc-attention">Return <b>${x.pending}</b></span>` : ''}${x.unavailable ? `<span>Unavailable <b>${x.unavailable}</b></span>` : ''}<span class="wc-manage-label">Manage</span>`;
        wcSummary.setAttribute('aria-label', n.total === 0 ? 'Wheelchairs: not set up. Set up wheelchair tracking.' : `Manage wheelchairs. ${n.clinic} available at clinic, ${n.table} at table service, ${n.busy} in use, ${x.pending} need return, ${x.unavailable} unavailable.`);
        for (const [callId, refs] of rowCache) {
            const chairs = WC.allForCall(wheelchairState, callId), chair = chairs[0];
            let note = refs.resourcePanel.querySelector('.wc-resource-note');
            if (!chair) { note?.remove(); continue; }
            if (!note) { note = document.createElement('div'); note.className = 'wc-resource-note'; refs.resourcePanel.querySelector('td').append(note); }
            note.innerHTML = `<span>${wcIcon}${chairs.length > 1 ? chairs.length + ' wheelchairs' : 'Wheelchair'} · ${esc(wcLocation(chair))}</span><button type="button" class="secondary-btn" data-wc-chair-details="${esc(chair.id)}">Manage</button>`;
        }
        paintWheelchairTeams();
        paintWheelchairStock();
    }
    dock.addEventListener('click', event => {
        const button = event.target.closest('[data-wc-chair-details]');
        if (button) { event.stopPropagation(); openWheelchairDetails(button.dataset.wcChairDetails); }
    });

    function openWheelchairManager() {
        wcSyncState();
        const n = WC.counts(wheelchairState);
        const busyChairs = wheelchairState.chairs.filter(c => c.status === 'in-use' || c.status === 'needs-return' || c.status === 'unavailable');
        const busyHTML = busyChairs.map(chair => {
            const call = current.calls.find(c => c.id === chair.callId || c.id === chair.lastCallId), team = current.board.teams.find(t => t.id === chair.teamId);
            const title = chair.status === 'needs-return' ? 'Needs return' : chair.status === 'unavailable' ? 'Unavailable' : chair.purpose === 'discharge' ? 'Clinic discharge' : `Call #${call?.number || '?'}${team ? ' · ' + esc(team.name) : ''}`;
            const subtitle = chair.status === 'unavailable' ? chair.reason : chair.status === 'needs-return' ? `${team ? team.name : call ? 'Call #' + call.number : 'Location unconfirmed'} · ${chair.reason || 'Return location unconfirmed'}` : wcLocation(chair);
            return `<div class="wc-in-use"><div><button class="wc-chair-link" type="button" data-wc-chair-details="${chair.id}">${title}</button><small>${esc(subtitle)}</small></div><button class="secondary-btn" type="button" data-wc-return-view="${chair.id}">${chair.status === 'unavailable' ? 'Restore' : 'Return'}</button></div>`;
        }).join('');
        wcModal('Wheelchairs', `
            <div class="wc-modal-counts"><div><strong class="${n.clinic ? '' : 'wc-empty'}">${n.clinic}</strong><span>Clinic</span></div><div><strong class="${n.table ? '' : 'wc-empty'}">${n.table}</strong><span>Table service</span></div><div><strong>${n.busy}</strong><span>In use</span></div></div>
            <div class="wc-in-use-list">${busyChairs.length ? busyHTML : '<p class="wc-empty-list">No chairs in use</p>'}</div>
            <div class="wc-manager-actions"><button class="secondary-btn" type="button" data-wc-move-view>Move chair</button><button class="secondary-btn" type="button" data-wc-discharge ${n.clinic ? '' : 'disabled'}>Discharge</button><details class="wc-more"><summary>More</summary><div class="wc-more-menu"><button type="button" data-wc-add-view>Add wheelchair</button><button type="button" data-wc-unavailable-view>Unavailable chair</button><button type="button" data-wc-setup-view>Starting counts</button><button type="button" data-wc-history-view>Activity</button></div></details></div>`, 'manager');
    }
    function openWheelchairMove() {
        const n = WC.counts(wheelchairState);
        wcModal('Move wheelchair', `<div class="wc-move-options"><button class="secondary-btn" type="button" data-wc-move="clinic" ${n.clinic ? '' : 'disabled'}><strong>Send to table service</strong><small>${n.clinic} available at clinic</small></button><button class="secondary-btn" type="button" data-wc-move="table" ${n.table ? '' : 'disabled'}><strong>Bring to clinic</strong><small>${n.table} available at table service</small></button></div><div class="wc-dialog-footer"><button class="secondary-btn" type="button" data-wc-back>Back</button></div>`, 'move');
    }
    function openWheelchairSetup() {
        wcSyncState(); const n = WC.counts(wheelchairState), locked = wheelchairState.chairs.some(c => c.status !== 'available') || readonly();
        wcModal(n.total === 0 ? 'Set up wheelchair tracking' : 'Starting counts', `<form id="wc-setup-form"><div class="wc-setup"><label>Clinic<input name="clinic" type="number" min="0" max="50" step="1" value="${n.clinic}" required ${locked ? 'disabled' : ''}></label><label>Table service<input name="table" type="number" min="0" max="50" step="1" value="${n.table}" required ${locked ? 'disabled' : ''}></label></div>${locked ? '<p class="wc-muted">Resolve outstanding chairs before changing the total.</p>' : ''}<div class="wc-dialog-footer"><button class="secondary-btn" type="button" ${n.total === 0 ? 'data-wc-close' : 'data-wc-back'}>${n.total === 0 ? 'Cancel' : 'Back'}</button><button class="primary-btn" type="submit" ${locked ? 'disabled' : ''}>Save</button></div></form>`, 'setup');
    }
    function openWheelchairHistory() {
        wcModal('Activity', `<ul class="wc-history">${wheelchairState.history.length ? wheelchairState.history.slice(0, 10).map(entry => `<li>${esc(entry.message)}<time>${esc(when(entry.at))}</time></li>`).join('') : '<li>No wheelchair movements yet.</li>'}</ul><div class="wc-dialog-footer"><button class="secondary-btn" type="button" data-wc-back>Back</button></div>`, 'history');
    }
    function wcChairTitle(chair) {
        const linkedId = ['in-use','needs-return'].includes(chair.status) ? chair.callId || chair.lastCallId : null;
        const c = current.calls.find(c => c.id === linkedId), team = current.board.teams.find(t => t.id === chair.teamId);
        return [c ? 'Call #' + c.number : chair.purpose === 'discharge' ? 'Clinic discharge' : WC.placeName(chair.location), team?.name].filter(Boolean).join(' · ');
    }
    function openWheelchairDetails(id) {
        wcSyncState(); const chair = WC.chair(wheelchairState, id);
        wcModal('Wheelchair', `<p>${esc(wcChairTitle(chair))}</p><div class="wc-choice-list">${chair.status !== 'unavailable' ? `<button class="secondary-btn" type="button" data-wc-return-view="${id}">Return wheelchair</button><button class="secondary-btn" type="button" data-wc-handoff-view="${id}">Hand off to unit</button>${chair.callId && current.calls.find(c => c.id === chair.callId)?.assignments.some(a => a.teamId === chair.teamId && a.releasedAt === null && ['onscene','transporting'].includes(a.stage)) ? `<button class="secondary-btn" type="button" data-wc-mode-view="${id}">Change transport method</button>` : ''}${chair.status === 'in-use' ? `<button class="secondary-btn" type="button" data-wc-release="${id}" data-version="${chair.version}">Cancel wheelchair request</button>` : ''}` : `<button class="secondary-btn" type="button" data-wc-return-view="${id}">Restore wheelchair</button>`}<button class="secondary-btn" type="button" data-wc-unavailable-view="${id}">Mark unavailable</button></div><div class="wc-dialog-footer"><button class="secondary-btn" type="button" data-wc-back>Back</button></div>`, 'chair');
    }
    function openWheelchairHandoff(id) {
        const chair = WC.chair(wheelchairState, id);
        wcModal('Hand off wheelchair', `<form id="wc-handoff-form" data-chair-id="${id}" data-version="${chair.version}"><label>Receiving unit<select name="teamId" required><option value="">Select unit</option>${current.board.teams.filter(t => t.id !== chair.teamId).map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></label><div class="wc-dialog-footer"><button class="secondary-btn" type="button" data-wc-back>Back</button><button class="primary-btn" type="submit">Hand off</button></div></form>`, 'handoff');
    }
    function openWheelchairAdd() {
        const calls = current.calls.filter(C.active);
        wcModal('Add another wheelchair', `<form id="wc-add-form"><label>Call<select name="callId" required>${calls.map(c => `<option value="${c.id}">Call #${c.number} · ${esc(c.location)}</option>`).join('')}</select></label><label>Unit<select name="teamId" required>${current.board.teams.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></label>${sourceChoices(null)}<div class="wc-dialog-footer"><button class="secondary-btn" type="button" data-wc-back>Back</button><button class="primary-btn" type="submit" ${calls.length ? '' : 'disabled'}>Add wheelchair</button></div></form>`, 'add');
    }
    function openWheelchairUnavailable(id) {
        const candidates = id ? wheelchairState.chairs.filter(c => c.id === id && c.status !== 'unavailable') : wheelchairState.chairs.filter(c => c.status === 'available');
        wcModal('Unavailable wheelchair', `<form id="wc-unavailable-form"><label>Chair<select name="chairId" required>${candidates.map((c, i) => `<option value="${c.id}">${esc(wcChairTitle(c))}${candidates.length > 1 ? ' · Chair ' + (i + 1) : ''}</option>`).join('')}</select></label><label>Reason<select name="reason" required>${['Missing','Broken','Cleaning','Other'].map(s => `<option>${s}</option>`).join('')}</select></label>${candidates.length ? '' : '<p class="wc-muted">Open a chair in use to mark it unavailable.</p>'}<div class="wc-dialog-footer"><button class="secondary-btn" type="button" data-wc-back>Back</button><button class="primary-btn" type="submit" ${candidates.length ? '' : 'disabled'}>Mark unavailable</button></div></form>`, 'unavailable');
    }
    function openWheelchairEarlyClear(operation) {
        openInlineResponseOptions(operation, 'clear', `<form id="wc-clear-form"><p class="dropdown-heading">Wheelchair after clearing</p><div class="transport-method-list">${[['patient','Stays with the patient'],['later','Needs return'],['clinic','Returned to clinic'],['table','Returned to table service']].map(([v,t]) => `<label class="transport-choice"><input type="radio" name="disposition" value="${v}" required><span>${t}</span></label>`).join('')}</div><p class="dropdown-error" role="alert" data-dropdown-error hidden></p><div class="dropdown-actions"><button class="secondary-btn" type="button" data-close-dropdown>Cancel</button><button class="primary-btn" type="submit">Clear unit</button></div></form>`);
    }
    function sourceChoices(existing) {
        if (existing) return '<p class="wc-attached">This call already has a wheelchair. It will go with the transporting unit.</p>';
        const n = WC.counts(wheelchairState), source = n.table ? 'table' : 'clinic';
        if (n.total === 0) return '<button class="secondary-btn" type="button" data-wc-resume-setup>Set up wheelchair tracking</button>';
        const pending = wheelchairState.chairs.filter(c => c.status === 'needs-return');
        return `<fieldset class="wc-source"><legend>Wheelchair from</legend>${[['table', 'Table service'], ['clinic', 'Clinic']].map(([key, label]) => `<label class="wc-choice"><input name="source" type="radio" value="${key}" ${source === key && n[key] ? 'checked' : ''} ${n[key] ? '' : 'disabled'}><span>${label}</span><em>${n[key]} available</em></label>`).join('')}${pending.map(c => `<label class="wc-choice"><input name="source" type="radio" value="chair:${c.id}"><span>${esc(wcChairTitle(c))}</span><em>Needs return</em></label>`).join('')}${n.clinic + n.table + pending.length ? '' : '<p class="wc-muted">No available wheelchair.</p>'}</fieldset>`;
    }
    function openWheelchairTransport(operation) {
        const call = rowCall(operation.callId), existing = WC.transportChairs(wheelchairState, call.id, operation.data.teamId)[0];
        const title = operation.type === 'wheelchair.transportMode' ? 'Change transport method' : 'Start transport';
        const mode = C.assigned(call).find(a => a.teamId === operation.data.teamId)?.transportMode || (existing ? 'wheelchair' : '');
        openInlineResponseOptions(operation, 'transport', `<form id="wc-transport-form"><p class="dropdown-heading">${title}</p><div class="transport-method-list">${[['wheelchair', 'Wheelchair'], ['walking', 'Ambulating / assisted walking'], ['gurney', 'Gurney']].map(([value, label]) => `<label class="transport-choice"><input name="mode" type="radio" value="${value}" required ${mode === value ? 'checked' : ''}><span>${label}</span></label>`).join('')}</div><div id="wc-transport-source" ${mode === 'wheelchair' ? '' : 'hidden'}>${sourceChoices(existing)}</div><p class="dropdown-error" role="alert" data-dropdown-error hidden></p><div class="dropdown-actions"><button class="secondary-btn" type="button" data-close-dropdown>Cancel</button><button class="primary-btn" type="submit">${title}</button></div></form>`);
    }
    function openInlineResponseOptions(operation, kind, html) {
        const call = rowCall(operation.callId), assignment = call && C.assigned(call).find(a => a.teamId === operation.data.teamId);
        if (!assignment || readonly()) return;
        if (inlineDropdownState?.kind === kind && inlineDropdownState.callId === call.id && inlineDropdownState.teamId === assignment.teamId) return closeInlineDropdown(true);
        if (wcDialog.open) wcDialog.close();
        wcPending = null; wcResumeAfterSetup = null;
        const refs = rowCache.get(call.id); if (!refs) return;
        if (refs.row.hidden) focusCallRow(call.id);
        const status = $('venue-selected-status'), anchor = document.activeElement === status ? status : refs.response;
        openInlineDropdown({ kind, callId: call.id, teamId: assignment.teamId, anchor, expectedStage: assignment.stage, operation: { ...C.clone(operation), wheelchairEventId: current.id }, label: kind === 'clear' ? 'Wheelchair after clearing' : 'Transport options' }, html);
    }
    inlineDropdown.addEventListener('change', event => {
        if (event.target.name === 'mode' || event.target.getAttribute('name') === 'mode') {
            $('wc-transport-source').hidden = event.target.value !== 'wheelchair'; positionInlineDropdown();
        }
    });
    inlineDropdown.addEventListener('click', event => {
        if (event.target.closest('[data-close-dropdown]')) { event.preventDefault(); closeInlineDropdown(true); }
        else if (event.target.closest('[data-wc-resume-setup]')) {
            event.preventDefault(); event.stopPropagation(); closeInlineDropdown(); wcResumeAfterSetup = null;
            boardSetupMenu.open = true; eventMenu.open = false;
            $('open-show-setup').setAttribute('aria-expanded', 'true'); syncSetupWheelchairs();
            $('setup-wheelchair-form').querySelector('[name="clinic"]').focus({ preventScroll: true });
        }
    });
    inlineDropdown.addEventListener('submit', async event => {
        event.preventDefault();
        if (!inlineDropdownState || inlineDropdownSaving || readonly()) return;
        const state = inlineDropdownState, form = event.target, values = new FormData(form);
        if (!state.operation || current?.id !== state.eventId) return closeInlineDropdown();
        const operation = C.clone(state.operation), disabled = new Map([...form.querySelectorAll('input,button')].map(field => [field, field.disabled]));
        inlineDropdownSaving = true;
        try {
            if (form.id === 'wc-transport-form') {
                const mode = values.get('mode'); if (!['wheelchair','walking','gurney'].includes(mode)) throw Error('Choose a transport method.');
                const source = values.get('source');
                operation.data.wheelchairTransportChosen = true; operation.data.transportMode = mode;
                if (source?.startsWith('chair:')) operation.data.wheelchairChairId = source.slice(6); else operation.data.wheelchairSource = source;
            } else if (form.id === 'wc-clear-form') {
                const disposition = values.get('disposition');
                if (!['patient','later','clinic','table'].includes(disposition)) throw Error('Choose where the wheelchair will be.');
                operation.data.wheelchairDisposition = disposition;
            } else return;
            C.applyOperation(current, operation, { now: Math.max(Date.now(), current.updatedAt + 1), actor: user.username, role: user.role, newId: uid() });
            for (const field of form.querySelectorAll('input,button')) field.disabled = true;
            if (!(await execute(operation))) throw Error('The response changed. Review its current status and try again.');
            if (inlineDropdownState === state) closeInlineDropdown(true);
        } catch (error) { if (inlineDropdownState === state) inlineDropdownError(error.message); }
        finally {
            inlineDropdownSaving = false;
            for (const [field, value] of disabled) field.disabled = value;
            refreshInlineDropdown();
        }
    });
    function openWheelchairResource(operation) {
        const call = rowCall(operation.callId), existing = WC.forCall(wheelchairState, call.id);
        wcPending = { ...operation, wheelchairEventId: current.id };
        wcModal(`Wheelchair · Call #${call.number}`, `<p>${existing ? 'Use the wheelchair already attached to this call.' : 'Choose where the supporting unit will collect the chair.'}</p><form id="wc-resource-form">${sourceChoices(existing)}<div class="wc-dialog-footer"><button class="secondary-btn" type="button" data-wc-close>Cancel</button><button class="primary-btn" type="submit">${existing ? 'Use attached wheelchair' : 'Attach wheelchair'}</button></div></form>`, 'resource');
    }
    function openWheelchairReturn(id) {
        const chair = wheelchairState.chairs.find(c => c.id === id);
        if (!chair || !['in-use','needs-return','unavailable'].includes(chair.status)) return;
        const restoring = chair.status === 'unavailable';
        wcModal(restoring ? 'Restore wheelchair' : 'Return wheelchair', `<div class="wc-choice-list"><button type="button" class="secondary-btn" data-wc-return="${id}" data-version="${chair.version}" data-restore="${restoring}" data-place="table">${restoring ? 'Available at' : 'Return to'} table service</button><button type="button" class="secondary-btn" data-wc-return="${id}" data-version="${chair.version}" data-restore="${restoring}" data-place="clinic">${restoring ? 'Available at' : 'Return to'} clinic</button></div><div class="wc-dialog-footer"><button class="secondary-btn" type="button" data-wc-back>${chair.status === 'needs-return' ? 'Later' : 'Back'}</button></div>`, 'return');
    }
    function openWheelchairDischarge() {
        const clinicCalls = current.calls.filter(c => inClinicCare(c) && !WC.forCall(wheelchairState, c.id));
        wcModal('Discharge', `<form id="wc-discharge-form"><label>Call (optional)<select name="callId"><option value="">No linked call</option>${clinicCalls.map(c => `<option value="${c.id}">Call #${c.number} · ${esc(c.location)}</option>`).join('')}</select></label><div class="wc-dialog-footer"><button class="secondary-btn" type="button" data-wc-back>Back</button><button class="primary-btn" type="submit">Take wheelchair</button></div></form>`, 'discharge');
    }
    wcDialog.addEventListener('change', event => {
        if (event.target.name === 'mode') $('wc-transport-source').hidden = event.target.value !== 'wheelchair';
    });
    async function wcAction(type, data) {
        const operation = { type, data, wheelchairRequestId: uid(), wheelchairEventId: current.id };
        C.applyOperation(current, operation, { now: Math.max(Date.now(), current.updatedAt + 1), actor: user.username, role: user.role, newId: uid() });
        if (!(await execute(operation))) throw Error('The inventory changed. Review the current details and try again.');
        wcSyncState();
    }
    wcDialog.addEventListener('click', async event => {
        const button = event.target.closest('button'); if (!button || button.disabled || wcSubmitting) return;
        if (wcDialog.dataset.eventId !== current?.id) { wcDialog.close(); notify('The show changed. Reopen wheelchair tracking.', true); return; }
        try {
            if (button.hasAttribute('data-wc-back')) { wcPending = null; wcHome(); }
            else if (button.hasAttribute('data-wc-move-view')) openWheelchairMove();
            else if (button.hasAttribute('data-wc-setup-view')) openWheelchairSetup();
            else if (button.hasAttribute('data-wc-history-view')) openWheelchairHistory();
            else if (button.hasAttribute('data-wc-return-view')) openWheelchairReturn(button.dataset.wcReturnView);
            else if (button.hasAttribute('data-wc-chair-details')) openWheelchairDetails(button.dataset.wcChairDetails);
            else if (button.hasAttribute('data-wc-handoff-view')) openWheelchairHandoff(button.dataset.wcHandoffView);
            else if (button.hasAttribute('data-wc-add-view')) openWheelchairAdd();
            else if (button.hasAttribute('data-wc-unavailable-view')) openWheelchairUnavailable(button.dataset.wcUnavailableView || null);
            else if (button.hasAttribute('data-wc-resume-setup')) { wcResumeAfterSetup = wcPending; openWheelchairSetup(); }
            else if (button.hasAttribute('data-wc-mode-view')) {
                const c = WC.chair(wheelchairState, button.dataset.wcModeView);
                openWheelchairTransport({ type: 'wheelchair.transportMode', callId: c.callId, data: { teamId: c.teamId } });
            }
            else if (button.hasAttribute('data-wc-move')) {
                wcSubmitting = true; const source = button.dataset.wcMove;
                await wcAction('wheelchair.move', { source, destination: source === 'clinic' ? 'table' : 'clinic' }); wcHome();
            } else if (button.hasAttribute('data-wc-discharge')) openWheelchairDischarge();
            else if (button.hasAttribute('data-wc-release')) {
                wcSubmitting = true;
                await wcAction('wheelchair.release', { chairId: button.dataset.wcRelease, expectedVersion: Number(button.dataset.version) });
                openWheelchairReturn(button.dataset.wcRelease);
            } else if (button.hasAttribute('data-wc-return')) {
                wcSubmitting = true;
                await wcAction(button.dataset.restore === 'true' ? 'wheelchair.restore' : 'wheelchair.return', { chairId: button.dataset.wcReturn, location: button.dataset.place, expectedVersion: Number(button.dataset.version) });
                wcHome(); notify('Wheelchair available at ' + WC.placeName(button.dataset.place).toLowerCase() + '.');
            }
        } catch (error) { wcError(error.message); }
        finally { wcSubmitting = false; }
    });
    wcDialog.addEventListener('submit', async event => {
        event.preventDefault(); if (wcSubmitting) return;
        const form = event.target, values = new FormData(form), submit = form.querySelector('button[type="submit"]');
        wcSubmitting = true; if (submit) submit.disabled = true;
        try {
            if (form.dataset.eventId !== current?.id) throw Error('The show changed. Reopen wheelchair tracking.');
            if (form.id === 'wc-setup-form') {
                await wcAction('wheelchair.setup', { clinic: Number(values.get('clinic')), table: Number(values.get('table')) });
                if (wcResumeAfterSetup) { const pending = wcResumeAfterSetup; wcResumeAfterSetup = null; if (pending.type === 'call.resource.add') openWheelchairResource(pending); else openWheelchairTransport(pending); }
                else wcHome(); return;
            }
            if (form.id === 'wc-discharge-form') { await wcAction('wheelchair.discharge', { callId: values.get('callId') || null }); wcHome(); return; }
            if (form.id === 'wc-handoff-form') { await wcAction('wheelchair.handoff', { chairId: form.dataset.chairId, teamId: values.get('teamId'), expectedVersion: Number(form.dataset.version) }); wcHome(); return; }
            if (form.id === 'wc-unavailable-form') {
                const c = WC.chair(wheelchairState, values.get('chairId'));
                await wcAction('wheelchair.unavailable', { chairId: c.id, reason: values.get('reason'), expectedVersion: c.version }); wcHome(); return;
            }
            const source = values.get('source'), sourceOptions = source?.startsWith('chair:') ? { chairId: source.slice(6) } : { source };
            if (form.id === 'wc-add-form') { await wcAction('wheelchair.attach', { callId: values.get('callId'), teamId: values.get('teamId'), ...sourceOptions, additional: true }); wcHome(); return; }
            if (!wcPending) return;
            const operation = WC.copy(wcPending);
            if (form.id === 'wc-clear-form') {
                const selected = values.get('disposition'); if (!['patient','later','clinic','table'].includes(selected)) throw Error('Choose where the wheelchair will be.');
                operation.data.wheelchairDisposition = selected;
            } else if (form.id === 'wc-transport-form') {
                const selected = values.get('mode'); if (!['wheelchair','walking','gurney'].includes(selected)) throw Error('Choose a transport method.');
                operation.data.wheelchairTransportChosen = true; operation.data.transportMode = selected;
                operation.data.wheelchairSource = sourceOptions.source; operation.data.wheelchairChairId = sourceOptions.chairId;
            } else if (form.id === 'wc-resource-form') {
                operation.data.wheelchairResourceChosen = true; operation.data.wheelchairSource = sourceOptions.source; operation.data.wheelchairChairId = sourceOptions.chairId;
            }
            if (!(await execute(operation))) throw Error('The call changed or no wheelchair is available. Review the counts and try again.');
            if (form.id === 'wc-transport-form' && dialog.querySelector('#call-action-form')?.dataset.action === 'progress') dialog.close();
            wcPending = null; wcDialogKind = ''; wcDialog.close(); renderWheelchairTracking();
        } catch (error) { wcError(error.message); }
        finally { wcSubmitting = false; if (submit) submit.disabled = false; }
    });

    const wcOriginalExecute = execute;
    const wcInFlight = new Set();
    execute = async function (operation) {
        wcSyncState();
        if (['call.progress','call.correctStage','call.release'].includes(operation.type) && operation.data?.teamId && !operation.data.detachOnly) {
            const call = rowCall(operation.callId), lead = call && C.responseGroup(call, operation.data.teamId).find(a => !a.attachedToTeamId);
            if (lead) operation = { ...operation, data: { ...operation.data, teamId: lead.teamId } };
        }
        if (operation.wheelchairEventId && operation.wheelchairEventId !== current?.id) { notify('The show changed. Reopen the action.', true); return false; }
        if (operation.type === 'call.progress' && operation.data?.stage === 'transporting' && !operation.data.wheelchairTransportChosen) { openWheelchairTransport(operation); return false; }
        if (operation.type === 'call.resource.add' && operation.data?.resource?.toLowerCase() === 'wheelchair' && !operation.data.wheelchairResourceChosen) { openWheelchairResource(operation); return false; }
        if (operation.type === 'call.release' && !operation.data.wheelchairDisposition && WC.allForCall(wheelchairState, operation.callId).some(c => c.teamId === operation.data.teamId && c.location !== 'clinic')) { openWheelchairEarlyClear(operation); return false; }
        if (!C.affectsWheelchairs(current, operation)) return wcOriginalExecute(operation);
        const intent = operation.type + ':' + (operation.callId || operation.data?.chairId || '') + ':' + (operation.data?.teamId || '');
        if (wcInFlight.has(intent)) return false;
        wcInFlight.add(intent); operation.wheelchairRequestId ||= uid(); operation.wheelchairEventId ||= current.id;
        const run = async () => {
            if (current?.id !== operation.wheelchairEventId) { notify('The show changed. Reopen the action.', true); return false; }
            const before = new Set(wheelchairState.chairs.filter(c => c.status === 'needs-return').map(c => c.id));
            const saved = await wcOriginalExecute(operation); wcSyncState();
            if (saved) {
                const newlyPending = wheelchairState.chairs.filter(c => c.status === 'needs-return' && !before.has(c.id));
                if (newlyPending.length) setTimeout(() => { if (current?.id !== operation.wheelchairEventId) return; if (newlyPending.length === 1) openWheelchairReturn(newlyPending[0].id); else openWheelchairManager(); }, 0);
            }
            renderWheelchairTracking(); return saved;
        };
        const job = wcQueue.catch(() => {}).then(() => run());
        wcQueue = job;
        try { return await job; } finally { wcInFlight.delete(intent); }
    };
    const wcBaseApply = applyCurrent;
    applyCurrent = function () { wcSyncState(); const result = wcBaseApply(); renderWheelchairTracking(); return result; };
    const wcBaseCalls = renderCalls;
    renderCalls = function () { const result = wcBaseCalls(); renderWheelchairTracking(); refreshInlineDropdown(); return result; };
    const wcBaseArrange = arrangeVenueLabels;
    arrangeVenueLabels = function (svg) { addWheelchairMapStock(svg); return wcBaseArrange(svg); };
    for (const [name, originalRenderer] of [['map', renderVenueMap], ['units', renderVenueUnits], ['board', renderBoard]]) {
        const wrapped = function (...args) { const result = originalRenderer(...args); paintWheelchairTeams(); paintWheelchairStock(); return result; };
        if (name === 'map') renderVenueMap = wrapped;
        if (name === 'units') renderVenueUnits = wrapped;
        if (name === 'board') renderBoard = wrapped;
    }


    void bootstrap();
})();
