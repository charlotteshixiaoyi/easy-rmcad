(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.DispatchWheelchairs = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const copy = value => JSON.parse(JSON.stringify(value));
    const statuses = ['available', 'in-use', 'needs-return', 'unavailable'];
    const placeName = place => ({ clinic: 'Clinic', table: 'Table service', scene: 'On scene', transport: 'Transporting', discharge: 'Clinic discharge' }[place] || place);
    const counts = state => ({ clinic: state.chairs.filter(c => c.status === 'available' && c.location === 'clinic').length, table: state.chairs.filter(c => c.status === 'available' && c.location === 'table').length, busy: state.chairs.filter(c => c.status === 'in-use').length, total: state.chairs.length });
    const exceptions = state => ({ pending: state.chairs.filter(c => c.status === 'needs-return').length, unavailable: state.chairs.filter(c => c.status === 'unavailable').length });
    function validate(state) {
        if (!state || !Array.isArray(state.chairs) || state.chairs.length > 100) throw Error('Invalid wheelchair inventory.');
        const ids = new Set();
        for (const c of state.chairs) {
            if (!c || typeof c.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(c.id) || ids.has(c.id) || !statuses.includes(c.status) || typeof c.location !== 'string' || c.location.length > 120 || !Number.isSafeInteger(c.version) || c.version < 0) throw Error('Invalid wheelchair record.');
            if (c.status === 'available' && !['clinic', 'table'].includes(c.location)) throw Error('An available chair needs a confirmed location.');
            if (c.status !== 'in-use' && c.callId) throw Error('A free chair cannot remain attached to a call.');
            if (c.status === 'in-use' && !c.callId && c.purpose !== 'discharge') throw Error('An occupied chair needs a call or discharge use.');
            ids.add(c.id);
        }
        const n = counts(state), x = exceptions(state);
        if (n.clinic + n.table + n.busy + x.pending + x.unavailable !== n.total) throw Error('Wheelchair inventory is inconsistent.');
        if (!Array.isArray(state.history) || !Array.isArray(state.requests) || state.history.length > 50 || state.requests.length > 128 || state.requests.some(id => typeof id !== 'string' || id.length > 100) || state.history.some(entry => !entry || typeof entry.message !== 'string' || !Number.isFinite(entry.at))) throw Error('Invalid wheelchair history.');
        return state;
    }
    function normalize(input) {
        if (!input) return create(0, 0);
        const state = copy(input); state.revision = Number.isSafeInteger(state.revision) ? state.revision : 0;
        state.history ||= []; state.requests ||= [];
        for (const c of state.chairs || []) c.version ||= 0;
        return validate(state);
    }
    function record(state, message) {
        state.revision = (state.revision || 0) + 1; state.history.unshift({ message, at: Date.now() }); state.history = state.history.slice(0, 50); validate(state);
    }
    function create(clinic = 2, table = 2) {
        if (![clinic, table].every(n => Number.isInteger(n) && n >= 0 && n <= 50)) throw Error('Enter a whole number from 0 to 50.');
        return { revision: 0, requests: [], chairs: ['clinic', 'table'].flatMap((location, index) => Array.from({ length: [clinic, table][index] }, (_, i) => ({ id: `${location}-${i + 1}`, version: 0, location, status: 'available', callId: null, teamId: null, purpose: null, taskId: null, destination: null }))), history: [] };
    }
    const allForCall = (state, callId) => callId ? state.chairs.filter(c => c.status === 'in-use' && c.callId === callId) : [];
    const forCall = (state, callId) => allForCall(state, callId)[0];
    const transportChairs = (state, callId, teamId) => {
        const attached = allForCall(state, callId).filter(c => c.purpose === 'response');
        const own = attached.filter(c => c.teamId === teamId);
        return own.length ? own : attached.filter(c => !['transport', 'clinic'].includes(c.location)).slice(0, 1);
    };
    function attach(state, { callId, teamId, source, taskId = null, purpose = 'response', additional = false, chairId }) {
        if (!additional && callId) { const existing = allForCall(state, callId).find(c => c.teamId === teamId) || forCall(state, callId); if (existing) return existing; }
        const c = chairId ? state.chairs.find(c => c.id === chairId && ['available', 'needs-return'].includes(c.status)) : state.chairs.find(c => c.status === 'available' && c.location === source);
        if (!c) throw Error(`No wheelchair is available at ${placeName(source || 'that location').toLowerCase()}.`);
        Object.assign(c, { source: c.location, status: 'in-use', location: purpose === 'discharge' ? 'discharge' : 'scene', callId: callId || null, lastCallId: null, teamId: teamId || null, lastTeamId: null, purpose, taskId, destination: null, reason: null, version: c.version + 1 });
        record(state, purpose === 'discharge' ? 'Clinic wheelchair taken for discharge.' : `Wheelchair attached from ${placeName(c.source).toLowerCase()}.`); return c;
    }
    function transport(state, options) {
        let chairs = options.chairId ? allForCall(state, options.callId).filter(c => c.id === options.chairId) : transportChairs(state, options.callId, options.teamId);
        if (!chairs.length) {
            if (allForCall(state, options.callId).length && !options.additional) throw Error('This call’s chairs are with another transport. Add another wheelchair explicitly.');
            chairs = [attach(state, options)];
        }
        for (const c of chairs) Object.assign(c, { teamId: options.teamId, location: 'transport', purpose: 'response', destination: options.destination || 'Main Medical', version: c.version + 1 });
        record(state, 'Wheelchair travelling with the transporting team.'); return chairs[0];
    }
    function arrive(state, callId, teamId, destination = 'Main Medical') {
        const chairs = allForCall(state, callId).filter(c => c.teamId === teamId && c.purpose === 'response'); if (!chairs.length) return;
        for (const c of chairs) { c.location = /^(main\s*(medical|clinic)|clinic)(?:\s*[:(].*)?$/i.test(destination) ? 'clinic' : destination; c.version++; }
        record(state, 'Wheelchair transport arrived and remains in use.');
    }
    function chair(state, id, expectedVersion) {
        const c = state.chairs.find(item => item.id === id); if (!c) throw Error('This wheelchair is no longer available.');
        if (expectedVersion !== undefined && c.version !== expectedVersion) throw Error('This wheelchair changed. Reopen its details and try again.'); return c;
    }
    function returnChair(state, chairId, location, expectedVersion) {
        if (!['clinic', 'table'].includes(location)) throw Error('Choose clinic or table service.');
        const c = chair(state, chairId, expectedVersion);
        if (!['in-use', 'needs-return'].includes(c.status)) throw Error(c.status === 'unavailable' ? 'Restore this wheelchair before making it available.' : 'This wheelchair has already been returned.');
        Object.assign(c, { status: 'available', location, callId: null, lastCallId: null, teamId: null, lastTeamId: null, purpose: null, taskId: null, destination: null, reason: null, version: c.version + 1 }); record(state, `Wheelchair available at ${placeName(location).toLowerCase()}.`);
    }
    function releaseChair(state, chairId, reason = 'Wheelchair no longer needed') {
        const c = chair(state, chairId); if (c.status !== 'in-use') return;
        Object.assign(c, { status: 'needs-return', lastCallId: c.callId, callId: null, purpose: null, reason, version: c.version + 1 }); record(state, reason + '; return location not confirmed.');
    }
    function releaseCall(state, callId, reason) { for (const c of allForCall(state, callId)) releaseChair(state, c.id, reason); }
    function clearTeam(state, callId, teamId, disposition = 'patient') {
        let returned = false;
        for (const c of allForCall(state, callId).filter(c => c.teamId === teamId && c.purpose === 'response')) {
            if (c.location === 'clinic' || ['clinic', 'table'].includes(disposition)) { returnChair(state, c.id, c.location === 'clinic' ? 'clinic' : disposition); returned = true; }
            else if (disposition === 'later') releaseChair(state, c.id, 'Team cleared; wheelchair needs return');
            else { c.teamId = null; c.version++; record(state, 'Team cleared; wheelchair remains with the patient.'); }
        }
        return returned;
    }
    function handoff(state, chairId, teamId, expectedVersion) {
        const c = chair(state, chairId, expectedVersion);
        if (!['in-use', 'needs-return'].includes(c.status)) throw Error('Only an attached chair or a chair awaiting return can be handed off.');
        if (c.teamId === teamId) return; c.teamId = teamId; c.version++; record(state, 'Wheelchair handed to another team.');
    }
    function completeDelivery(state, taskId, receivingTeamId) {
        for (const c of state.chairs.filter(c => c.status === 'in-use' && c.taskId === taskId)) {
            c.taskId = null; if (c.location === 'scene') c.teamId = receivingTeamId || null;
            c.version++; record(state, 'Wheelchair delivery completed; chair remains attached to the patient.');
        }
    }
    function unavailable(state, chairId, reason, expectedVersion) {
        if (!['Missing', 'Broken', 'Cleaning', 'Other'].includes(reason)) throw Error('Choose why the wheelchair is unavailable.');
        const c = chair(state, chairId, expectedVersion); if (c.status === 'unavailable') throw Error('This wheelchair is already unavailable.');
        Object.assign(c, { status: 'unavailable', lastCallId: c.callId || c.lastCallId, callId: null, lastTeamId: c.teamId, teamId: null, purpose: null, reason, taskId: null, version: c.version + 1 }); record(state, 'Wheelchair unavailable: ' + reason + '.');
    }
    function restore(state, chairId, location, expectedVersion) {
        const c = chair(state, chairId, expectedVersion); if (c.status !== 'unavailable' || !['clinic', 'table'].includes(location)) throw Error('Choose the location of this restored wheelchair.');
        Object.assign(c, { status: 'available', location, callId: null, lastCallId: null, teamId: null, lastTeamId: null, reason: null, taskId: null, purpose: null, version: c.version + 1 }); record(state, 'Wheelchair restored at ' + placeName(location).toLowerCase() + '.');
    }
    function move(state, source, destination) {
        if (!['clinic', 'table'].includes(source) || !['clinic', 'table'].includes(destination) || source === destination) throw Error('Choose two different locations.');
        const c = state.chairs.find(c => c.status === 'available' && c.location === source); if (!c) throw Error(`No wheelchair is available at ${placeName(source).toLowerCase()}.`);
        c.location = destination; c.version++; record(state, `One wheelchair moved from ${placeName(source).toLowerCase()} to ${placeName(destination).toLowerCase()}.`);
    }
    return { copy, counts, exceptions, validate, normalize, create, forCall, allForCall, transportChairs, attach, transport, arrive, chair, returnChair, releaseChair, releaseCall, clearTeam, handoff, completeDelivery, unavailable, restore, move, placeName };
});
