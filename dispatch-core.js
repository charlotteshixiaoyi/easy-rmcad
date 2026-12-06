/* Shared dispatch rules. Runs in the browser and in the Node server. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = require('./wheelchair-dispatch.js').install(factory(require('./note-crdt.js'), require('./shared-fields.js')), require('./wheelchair-model.js'));
    else root.DispatchCore = root.DispatchWheelchairRules.install(factory(root.DispatchNotes, root.DispatchFields), root.DispatchWheelchairs);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Notes, Fields) {
    'use strict';
    const REPORTERS = ['Unknown', 'Bystander', 'Friend / Family', 'GSR / Usher', 'Law Enforcement', 'OTHER', 'Security', 'Self', 'Staff (Other)', 'Rockmed'];
    const NATURES = ['Abdominal Pain', 'Allergic Reaction', 'Altered Mental Status', 'Anxiety / Panic', 'Assault', 'Behavioral / Mental Health Crisis', 'Bleeding / Wound', 'Breathing Difficulty', 'Burns', 'Cardiac Arrest, Suspected', 'Chest Pain', 'Choking', 'Diabetic Problem', 'Dizziness / Weakness', 'ETOH / Drug Intox', 'Eye Problem / Injury', 'Fall', 'General Illness', 'Gunshot / Stab Wound', 'Headache', 'Heat Illness / Dehydration', 'Injury / Trauma, Other', 'Lift / Mobility Assist', 'Nausea / Vomiting', 'Overdose / Poisoning, Suspected', 'Pregnancy / Childbirth', 'Seizure', 'Smoke / Chemical Exposure', 'Stroke, Suspected', 'Syncope', 'Unresponsive', 'Unknown Medical', 'Other, Specify'];
    // Retain earlier records and changes queued by an older client without rewriting their clinical labels.
    const NATURE_VALUES = [...NATURES, 'Assault / Battery', 'ETOH', 'Chest Pain / SOB', 'CPR in Progress', 'Lift Assist', 'OTHER', 'Possible Seizure', 'Possible Stroke', 'Smoke / Fire', 'Slip and Fall', 'Trip and Fall', 'Shooting', 'Stabbing', 'Trauma', 'IPR / Psych', 'N / V', 'Injury'];
    const RESOURCES = ['Wheelchair', 'Gurney', 'C-spine', 'O2', 'Suction', 'Red bag', 'AED', 'Supervisor', 'Doctor'];
    const SEXES = ['Unknown', 'Female', 'Male', 'Intersex'];
    const UNIT_STATUSES = ['roaming', 'dispatched', 'resource', 'onscene', 'availableonscene', 'transporting', 'transportarrived', 'atclinic', 'break', 'offduty'];
    const STAGES = { pending: 'Pending', dispatched: 'Dispatched', onscene: 'On scene', transporting: 'Transporting', arrived: 'Transport arrived', closed: 'Closed', cancelled: 'Cancelled' };
    const STAGE_ORDER = ['pending', 'dispatched', 'onscene', 'transporting', 'arrived'];
    const clone = x => JSON.parse(JSON.stringify(x));
    function fail(message) { throw new Error(message); }
    function text(value, name, max, required = false) {
        if (typeof value !== 'string') fail(`${name} must be text.`);
        value = value.trim();
        if (value.length > max || (required && !value)) fail(`${name} ${!value ? 'is required' : `must be ${max} characters or fewer`}.`);
        return value;
    }
    function choice(value, values, label) { if (!values.includes(value)) fail(`Choose a valid ${label}.`); return value; }
    function fieldText(value,name,max,shared) { const checked=text(value,name,max);if(shared){if(value.length>max)fail(`${name} must be ${max} characters or fewer.`);return value;}return checked; }
    function patient(input = {}, shared = {}) {
        const age = input.age === '' || input.age == null ? '' : Number(input.age);
        if (age !== '' && (!Number.isFinite(age) || age < 0 || age > 130)) fail('Age must be between 0 and 130 years, or left blank.');
        return { age, sex: choice(input.sex || 'Unknown', SEXES, 'sex'), chiefComplaint: fieldText(input.chiefComplaint ?? '', 'Chief complaint', 500,shared['patient.chiefComplaint']) };
    }
    function metadata(input = {}) {
        const date = text(input.date, 'Event date', 10, true);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date + 'T12:00:00Z').toISOString().slice(0, 10) !== date) fail('Choose a valid event date.');
        const result = { name: text(input.name, 'Event name', 100, true), date, venueName: text(input.venueName || '', 'Venue', 100) };
        for (const field of ['callTime', 'showTime', 'showEndTime', 'medicalEndTime']) {
            result[field] = text(input[field] || '', field, 5);
            if (result[field] && !/^([01]\d|2[0-3]):[0-5]\d$/.test(result[field])) fail('Enter times as HH:MM.');
        }
        return result;
    }
    function board(input) {
        if (!input || !Array.isArray(input.teams) || !Array.isArray(input.locations)) fail('Invalid board.');
        if (input.teams.length > 300 || input.locations.length > 200) fail('The board exceeds the supported size.');
        const ids = new Set();
        const teams = input.teams.map(t => {
            if (!t || typeof t.id !== 'string' || !/^t[a-z0-9_]+$/i.test(t.id) || ids.has(t.id)) fail('Invalid or duplicate unit ID.');
            ids.add(t.id);
            const result = { id: t.id, name: text(t.name, 'Call sign', 40, true), status: choice(t.status === 'enroute' ? 'dispatched' : t.status, UNIT_STATUSES, 'unit status'), zone: ['field-zone', 'clinic-zone'].includes(t.zone) ? t.zone : t.status === 'atclinic' ? 'clinic-zone' : 'field-zone', location: text(t.location || 'unassigned', 'Post', 100), statusSince: t.statusSince, mealBreak: null };
            if (!Number.isSafeInteger(result.statusSince) || result.statusSince <= 0) fail('Invalid unit timestamp.');
            if (t.mealBreak) {
                const { startedAt, returnedAt } = t.mealBreak;
                if (!Number.isSafeInteger(startedAt) || startedAt <= 0 || (returnedAt !== null && (!Number.isSafeInteger(returnedAt) || returnedAt < startedAt))) fail('Invalid meal break.');
                result.mealBreak = { startedAt, returnedAt };
            }
            return result;
        });
        const locationIds = new Set();
        const locations = input.locations.map(p => {
            if (!p || typeof p.id !== 'string' || !/^loc_[a-z0-9_]+$/i.test(p.id) || locationIds.has(p.id)) fail('Invalid or duplicate post ID.');
            locationIds.add(p.id);
            return { id: p.id, name: text(p.name, 'Post name', 60, true) };
        });
        const normalizedNotes = text(input.notes || '', 'Shift notes', 10000);
        if (input.notes?.length > 10000) fail('Shift notes must be 10,000 characters or fewer.');
        return { teams, locations, notes: input.notesState ? input.notes || '' : normalizedNotes, ...(input.notesState ? { notesState: text(input.notesState, 'Notes state', 400000) } : {}), venue: input.venue === 'bill-graham' ? 'bill-graham' : '', venueBoardPosts: Array.isArray(input.venueBoardPosts) ? input.venueBoardPosts.filter(x => typeof x === 'string' && /^venue-[a-z0-9-]+$/.test(x)).slice(0, 100) : [], pitSide: input.pitSide === 'stage-right' ? 'stage-right' : 'stage-left', additionalVenueLocations: Array.isArray(input.additionalVenueLocations) ? [...new Set(input.additionalVenueLocations.filter(x => ['outside', 'b', '3'].includes(x)))] : [], handoffLog: [] };
    }
    function createEvent(meta, initialBoard, context) {
        return { schemaVersion: 1, id: context.id, ...metadata(meta), status: 'open', createdAt: context.now, updatedAt: context.now, revision: 0, nextCallNumber: 1, board: board(initialBoard), calls: [] };
    }
    const active = call => !['closed', 'cancelled'].includes(call.stage);
    const assigned = call => (call.assignments || []).filter(a => a.releasedAt === null);
    const activeTasks = call => (call.resourceTasks || []).filter(task => task.completedAt === null);
    function responseGroup(call, teamId) {
        const responders = assigned(call), selected = responders.find(a => a.teamId === teamId);
        if (!selected) return [];
        const leadId = selected.attachedToTeamId || selected.teamId;
        return responders.filter(a => a.teamId === leadId || a.attachedToTeamId === leadId);
    }
    function attachedLeader(event, teamId) {
        for (const call of event.calls.filter(active)) {
            const assignment = assigned(call).find(a => a.teamId === teamId && a.attachedToTeamId);
            if (assignment) return assignment.attachedToTeamId;
        }
        return null;
    }
    function syncAttachedTeams(event, targetBoard = event.board) {
        const groups = new Map();
        for (const call of event.calls.filter(active)) for (const assignment of assigned(call)) if (assignment.attachedToTeamId) {
            const lead = assigned(call).find(a => a.teamId === assignment.attachedToTeamId && !a.attachedToTeamId);
            if (!lead || lead.teamId === assignment.teamId) fail('An attached unit needs an active original unit on the same call.');
            if (workForTeam(event, assignment.teamId).length !== 1) fail('An attached unit cannot have separate assignments.');
            if (lead.destination) assignment.destination = lead.destination;
            if (lead.transportMode) assignment.transportMode = lead.transportMode;
            if (!groups.has(lead.teamId)) groups.set(lead.teamId, new Set([lead.teamId]));
            groups.get(lead.teamId).add(assignment.teamId);
        }
        for (const [leadId, ids] of groups) {
            const lead = targetBoard.teams.find(t => t.id === leadId);
            if (!lead) fail('The original unit is missing from this response group.');
            const members = [...ids].map(id => targetBoard.teams.find(t => t.id === id));
            if (members.some(team => !team)) fail('Clear the response group before removing one of its units.');
            for (const member of members) {
                // Attachments share response status; posting locations remain independent.
                member.status = lead.status; member.statusSince = lead.statusSince;
            }
        }
    }
    const TEAM_LABELS = { roaming: 'Available', dispatched: 'Dispatched', onscene: 'On scene', availableonscene: 'Available on scene', transporting: 'Transporting', transportarrived: 'Transport arrived', atclinic: 'At Main Medical', resource: 'Resource task', break: 'Break', offduty: 'Off duty' };
    const colorForStatus = status => ['atclinic', 'transportarrived'].includes(status) ? 'blue' : status === 'resource' ? 'yellow' : status === 'transporting' ? 'amber' : ['dispatched', 'onscene', 'enroute'].includes(status) ? 'red' : 'green';
    function effectiveDestination(call) { return call.timestamps?.emsRequested ? call.ems?.destination || '' : 'Main Medical'; }
    function workForTeam(event, teamId) {
        const work = [];
        for (const call of event.calls.filter(active)) {
            for (const a of assigned(call)) if (a.teamId === teamId) work.push({ type: 'response', call, assignment: a });
            for (const task of activeTasks(call)) if (task.teamId === teamId) work.push({ type: 'resource', call, task });
        }
        return work;
    }
    function linkedCall(event, teamId) { return workForTeam(event, teamId)[0]?.call; }
    function workloadStatus(work) {
        const responses = work.filter(w => w.type === 'response');
        const arrived = responses.filter(w => w.assignment.stage === 'arrived');
        if (arrived.length) return arrived.some(w => effectiveDestination(w.call) === 'Main Medical') ? 'atclinic' : 'transportarrived';
        if (responses.some(w => w.assignment.stage === 'transporting')) return 'transporting';
        if (responses.some(w => w.assignment.stage === 'onscene')) return 'onscene';
        if (responses.length) return 'dispatched';
        return work.length ? 'resource' : 'roaming';
    }
    function teamState(event, teamOrId) {
        const team = typeof teamOrId === 'string' ? event.board.teams.find(t => t.id === teamOrId) : teamOrId;
        if (!team) return { color: 'green', status: 'roaming', label: 'Available', responseCount: 0, resourceCount: 0, occupied: false };
        const work = workForTeam(event, team.id), leadId = attachedLeader(event, team.id), lead = leadId && event.board.teams.find(t => t.id === leadId);
        const leadWork = lead ? workForTeam(event, lead.id) : null;
        const status = lead ? leadWork.length ? workloadStatus(leadWork) : lead.status : work.length ? workloadStatus(work) : team.status;
        return { color: colorForStatus(status), status, label: TEAM_LABELS[status] || status, responseCount: work.filter(w => w.type === 'response').length, resourceCount: work.filter(w => w.type === 'resource').length, occupied: work.length > 0 };
    }
    function setUnit(team, status, now) {
        if (team.status !== status) team.statusSince = now;
        team.status = status;
        // Map placement is independent of response and workload.
    }
    function reconcileTeam(event, teamId, now, fallback = 'roaming') {
        const team = event.board.teams.find(t => t.id === teamId); if (!team) return;
        const work = workForTeam(event, teamId);
        setUnit(team, work.length ? workloadStatus(work) : fallback, now);
    }
    function release(event, call, teamId, now, status = 'roaming') {
        const assignment = assigned(call).find(a => a.teamId === teamId);
        if (!assignment) fail('This unit is not assigned to the call.');
        assignment.releasedAt = now;
        reconcileTeam(event, teamId, now, status);
    }
    function emsDetails(input = {}, shared = {}) {
        return { destination: fieldText(input.destination ?? '', 'Transport destination', 100,shared['ems.destination']), agency: fieldText(input.agency ?? '', 'EMS agency', 100,shared['ems.agency']), unitIdentifier: fieldText(input.unitIdentifier ?? '', 'Responding apparatus/unit', 100,shared['ems.unitIdentifier']) };
    }
    function normalizeEvent(input) {
        const event = clone(input);
        event.board = board(event.board);
        for (const call of event.calls) {
            if(call.sharedFields){if(typeof call.sharedFields!=='object'||Array.isArray(call.sharedFields))fail('Invalid shared call fields.');for(const [path,state] of Object.entries(call.sharedFields))if(!Fields.paths.includes(path)||typeof state!=='string'||state.length>400000)fail('Invalid shared call field state.');}
            Object.assign(call, callFields(call));
            delete call.postId;
            call.resourceTasks ||= [];
            call.ems = call.timestamps.emsRequested ? emsDetails(call.ems || { destination: call.treatmentLocation || '' },call.sharedFields) : null;
            call.treatmentLocation = effectiveDestination(call);
            for (const a of call.assignments) {
                if (a.stage === 'enroute') a.stage = 'dispatched';
                a.stage ||= active(call) ? call.stage === 'pending' ? 'dispatched' : call.stage : 'dispatched';
                a.timestamps ||= { dispatched: a.assignedAt, onscene: null, transporting: null, arrived: null };
                a.stageSince ||= a.timestamps[a.stage] || a.assignedAt;
                a.history ||= [{ stage: 'dispatched', at: a.assignedAt }];
                if (a.stage !== 'dispatched' && a.history.length === 1) a.history.push({ stage: a.stage, at: a.stageSince });
            }
        }
        for (const team of event.board.teams) if (workForTeam(event, team.id).length) reconcileTeam(event, team.id, event.updatedAt || event.createdAt);
        syncAttachedTeams(event);
        return event;
    }

    function callFields(input = {}) {
        return { reporter: choice(input.reporter || 'Unknown', REPORTERS, 'reporting party'), nature: choice(input.nature || 'Unknown Medical', NATURE_VALUES, 'nature of call'), location: fieldText(input.location ?? '', 'Call location', 120,input.sharedFields?.location), patient: patient(input.patient,input.sharedFields) };
    }
    function assign(event, call, teamId, now) {
        const team = event.board.teams.find(t => t.id === teamId);
        if (!team) fail('Choose a unit from the current roster.');
        if (attachedLeader(event, team.id)) fail('This unit is attached to another unit. Use the original unit to manage its response.');
        if (assigned(call).some(a => a.teamId === team.id)) fail(`${team.name} already responds to this call.`);
        call.assignments.push({ teamId: team.id, name: team.name, assignedAt: now, releasedAt: null, stage: 'dispatched', stageSince: now, history: [{ stage: 'dispatched', at: now }], timestamps: { dispatched: now, onscene: null, transporting: null, arrived: null } });
        if (call.stage === 'pending') call.stage = 'dispatched';
        if (!call.timestamps.dispatched) call.timestamps.dispatched = now;
        reconcileTeam(event, team.id, now);
        return team;
    }
    const patchPaths = ['reporter', 'nature', 'location', 'resolution', 'patient.age', 'patient.sex', 'patient.chiefComplaint', 'ems.destination', 'ems.agency', 'ems.unitIdentifier'];
    function valueAt(call, path) { const keys = path.split('.'); return keys.length === 2 ? call[keys[0]]?.[keys[1]] ?? '' : call[path]; }
    function setAt(call, path, value) { const keys = path.split('.'); if (keys.length === 2) call[keys[0]][keys[1]] = value; else call[path] = value; }
    function resourceList(input) {
        if (!Array.isArray(input)) fail('Invalid resource list.');
        return [...new Set(input.map(x => choice(x, RESOURCES, 'resource')))];
    }
    function applyOperation(original, operation, context) {
        if (!original || original.schemaVersion !== 1 || !Array.isArray(original.calls)) fail('Invalid event.');
        const event = normalizeEvent(original), now = context.now;
        if (!Number.isSafeInteger(now) || now <= 0 || !context.actor) fail('Invalid action context.');
        const role = context.role || 'dispatcher';
        if (!['dispatcher', 'supervisor'].includes(role)) fail('This account has view-only access.');
        if (!operation || typeof operation.type !== 'string') fail('Invalid action.');
        if(operation.editId!=null&&(typeof operation.editId!=='string'||!/^[a-zA-Z0-9_-]{8,100}$/.test(operation.editId)))fail('Invalid edit identifier.');
        if (event.status === 'closed' && operation.type !== 'event.reopen') fail('This event is closed. A supervisor can reopen it.');
        const input = clone(operation.data || {});
        let message = '', callId = null, details;
        const getCall = () => {
            const c = event.calls.find(x => x.id === operation.callId);
            if (!c) fail('Call not found.');
            callId = c.id;
            return c;
        };
        if (operation.type === 'event.edit') {
            Object.assign(event, metadata(input)); message = 'Updated event details';
        } else if (operation.type === 'event.close' || operation.type === 'event.reopen') {
            if (role !== 'supervisor') fail('Only a supervisor can close or reopen an event.');
            if (operation.type === 'event.close' && event.calls.some(active)) fail('Close or cancel all open calls before closing the event.');
            event.status = operation.type === 'event.close' ? 'closed' : 'open';
            message = event.status === 'closed' ? 'Closed event' : 'Reopened event';
        } else if (operation.type === 'notes.update') {
            Object.assign(event.board, Notes.apply(event.board, input.update));
            message = 'Updated shift notes';
        } else if (operation.type === 'board.patch' || operation.type === 'board.replace') {
            if (operation.type === 'board.patch') {
                const next = clone(event.board);
                for (const patch of input.fields || []) {
                    if (!Array.isArray(patch.path) || patch.path.length < 1 || patch.path.length > 3 || patch.path.some(key => typeof key !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key))) fail('Invalid board field.');
                    const [collection, , field] = patch.path;
                    if (['teams', 'locations'].includes(collection)) {
                        if (patch.path.length < 2 || (patch.path.length === 3 && !(collection === 'teams' ? ['name', 'status', 'zone', 'location', 'statusSince', 'mealBreak'] : ['name']).includes(field))) fail('Invalid board field.');
                    } else if (patch.path.length !== 1 || !['venue', 'venueBoardPosts', 'pitSide', 'additionalVenueLocations'].includes(collection)) fail('Invalid board field.');
                    let target = next;
                    for (const key of patch.path.slice(0, -1)) {
                        target = Array.isArray(target) ? target.find(item => item.id === key) : target[key];
                        if (!target) fail('This unit or post changed. Review the board.');
                    }
                    const key = patch.path.at(-1), value = Array.isArray(target) ? target.find(item => item.id === key) : target[key];
                    if (JSON.stringify(value ?? null) !== JSON.stringify(patch.expected ?? null)) fail('This board field changed on another screen.');
                    if (Array.isArray(target)) { const index = target.findIndex(item => item.id === key); if (patch.value == null) { if (index >= 0) target.splice(index, 1); } else if (index >= 0) target[index] = clone(patch.value); else target.push(clone(patch.value)); }
                    else target[key] = clone(patch.value);
                }
                input.teams = next.teams; input.locations = next.locations;
                Object.assign(input, next);
            }
            const nextBoard = board(input);
            // Shared text has its own CRDT operation; board edits preserve that state.
            if (event.board.notesState) { nextBoard.notesState = event.board.notesState; nextBoard.notes = event.board.notes; }
            for (const team of event.board.teams) if (workForTeam(event, team.id).length) {
                const nextTeam = nextBoard.teams.find(t => t.id === team.id);
                if (!nextTeam) fail(`Complete ${team.name}'s active assignments before removing the unit.`);
                if (nextTeam.status !== team.status) fail(`Use the call or Resources controls to change ${team.name}'s active work.`);
                if (nextTeam.mealBreak?.returnedAt === null && team.mealBreak?.returnedAt !== null) fail(`Complete ${team.name}'s active assignments before starting a break.`);
            }
            syncAttachedTeams(event, nextBoard);
            const changes = [];
            for (const t of nextBoard.teams) {
                const before = event.board.teams.find(x => x.id === t.id);
                if (!before) changes.push(`Added unit ${t.name}`);
                else {
                    if (before.status !== t.status) changes.push(`${t.name}: ${before.status} to ${t.status}`);
                    if (before.location !== t.location || before.zone !== t.zone) changes.push(`${t.name}: moved to ${t.zone === 'clinic-zone' ? 'Main Medical' : t.location}`);
                    if (JSON.stringify(before.mealBreak) !== JSON.stringify(t.mealBreak)) changes.push(`${t.name}: meal break updated`);
                }
            }
            for (const t of event.board.teams) if (!nextBoard.teams.some(x => x.id === t.id)) changes.push(`Removed unit ${t.name}`);
            if (event.board.notes !== nextBoard.notes) changes.push('Updated shift notes');
            if (!changes.length && JSON.stringify(nextBoard) !== JSON.stringify(event.board)) changes.push('Updated board settings or posts');
            const boardFields = [];
            for (const collection of ['teams','locations']) for (const id of new Set([...event.board[collection],...nextBoard[collection]].map(item=>item.id))) {
                const before = event.board[collection].find(item=>item.id===id), after = nextBoard[collection].find(item=>item.id===id);
                if (!before || !after) { boardFields.push({path:[collection,id],before:before || null,after:after || null}); continue; }
                for (const key of collection === 'teams' ? ['name','status','zone','location','mealBreak'] : ['name']) {
                    if (JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null)) boardFields.push({path:[collection,id,key],before:before[key] ?? null,after:after[key] ?? null});
                }
            }
            details = { boardFields };
            event.board = nextBoard; message = changes.join('; ') || 'Saved board';
        } else if (operation.type === 'call.create') {
            if (event.calls.length >= 3000) fail('This event has reached its call limit.');
            const fields = callFields(input);
            const call = { id: operation.callId || context.newId, number: event.nextCallNumber++, ...fields, stage: 'pending', createdAt: now, updatedAt: now, createdBy: context.actor, timestamps: { created: now, dispatched: null, onscene: null, emsRequested: input.emsRequested ? now : null, transporting: null, arrived: null, closed: null }, treatmentLocation: input.emsRequested ? input.ems?.destination || '' : 'Main Medical', ems: input.emsRequested ? emsDetails(input.ems) : null, resolution: '', resources: resourceList(input.resources || []), resourceTasks: [], assignments: [] };
            if (typeof call.id !== 'string' || !/^[a-zA-Z0-9_-]{5,100}$/.test(call.id) || event.calls.some(c => c.id === call.id)) fail('Invalid call identifier.');
            event.calls.push(call);
            if (input.teamId) assign(event, call, input.teamId, now);
            callId = call.id; details = clone(call); message = `Created call #${call.number}${input.teamId ? ` and dispatched ${assigned(call)[0].name}` : ''}`;
        } else {
            const call = getCall();
            if (!['call.reopen', 'call.edit', 'call.patch', 'call.collaborate'].includes(operation.type) && !active(call)) fail('Reopen the call before changing the response.');
            if (operation.type === 'call.collaborate') {
                if(!Array.isArray(input.fields)||!input.fields.length||input.fields.length>Fields.paths.length)fail('Choose a shared call field to update.');
                details={changes:[]};call.sharedFields||={};const seen=new Set();
                for(const field of input.fields){
                    if(!field||seen.has(field.path)||!Fields.paths.includes(field.path))fail('Choose a valid shared call field.');seen.add(field.path);
                    if(field.path.startsWith('ems.')&&!call.timestamps.emsRequested)fail('Activate EMS before entering EMS details.');
                    const before=valueAt(call,field.path),result=Fields.apply(call,field.path,field.update);
                    call.sharedFields[field.path]=result.state;setAt(call,field.path,result.value);details.changes.push({field:field.path,before,after:result.value});
                }
                Object.assign(call,callFields(call));call.resolution=fieldText(call.resolution??'','Resolution',200,call.sharedFields.resolution);call.ems=call.timestamps.emsRequested?emsDetails(call.ems,call.sharedFields):null;call.treatmentLocation=effectiveDestination(call);
                message='Updated shared '+input.fields.map(field=>field.path.replace('patient.','')).join(', ')+' for call #'+call.number;
            } else if (operation.type === 'call.patch') {
                if (!Array.isArray(input.fields) || !input.fields.length || input.fields.length > patchPaths.length) fail('Choose a field to update.');
                details = { changes: [] };
                const next = clone(call);
                for (const field of input.fields) {
                    if (!field || !patchPaths.includes(field.path) || !Object.hasOwn(field, 'expected')) fail('Invalid call field update.');
                    if (JSON.stringify(valueAt(call, field.path)) !== JSON.stringify(field.expected)) fail('This field was updated elsewhere. Reload its value before editing again.');
                    if (field.path.startsWith('ems.') && !call.timestamps.emsRequested) fail('Activate EMS before entering EMS details.');
                    setAt(next, field.path, field.value);
                }
                Object.assign(next, callFields(next));
                next.resolution = fieldText(next.resolution ?? '', 'Resolution', 200,next.sharedFields?.resolution);
                next.ems = next.timestamps.emsRequested ? emsDetails(next.ems,next.sharedFields) : null;
                next.treatmentLocation = effectiveDestination(next);
                for (const field of input.fields) details.changes.push({ field: field.path, before: valueAt(call, field.path), after: valueAt(next, field.path) });
                Object.assign(call, next); message = `Updated ${input.fields.map(f => f.path.replace('patient.', '')).join(', ')} for call #${call.number}`;
            } else if (operation.type === 'call.edit') {
                const next = callFields(input);
                details = { before: callFields(call), after: next };
                Object.assign(call, next); message = `Updated details for call #${call.number}`;
            } else if (operation.type === 'call.assign') {
                if (input.attachToTeamId) {
                    const group = responseGroup(call, input.attachToTeamId), lead = group.find(a => !a.attachedToTeamId);
                    if (!lead) fail('Choose an original unit that is still responding to this call.');
                    const ids = Array.isArray(input.teamIds) ? input.teamIds : [input.teamId];
                    if (!ids.length || ids.length > 299 || new Set(ids).size !== ids.length) fail('Choose one or more different units to attach.');
                    const attached = [];
                    for (const id of ids) {
                        const team = event.board.teams.find(t => t.id === id);
                        if (!team || workForTeam(event, id).length || !['roaming','availableonscene'].includes(team.status) || team.mealBreak?.returnedAt === null) fail('Choose available units without other assignments or an active meal break.');
                        assign(event, call, id, now);
                        const assignment = assigned(call).find(a => a.teamId === id);
                        assignment.attachedToTeamId = lead.teamId; assignment.stage = lead.stage; assignment.stageSince = now;
                        assignment.history = [{ stage: 'dispatched', at: now, actor: context.actor, attachedToTeamId: lead.teamId }];
                        if (lead.stage !== 'dispatched') assignment.history.push({ stage: lead.stage, at: now, actor: context.actor, attachedToTeamId: lead.teamId });
                        assignment.timestamps[lead.stage] = now;
                        if (lead.destination) assignment.destination = lead.destination;
                        if (lead.transportMode) assignment.transportMode = lead.transportMode;
                        reconcileTeam(event, id, now); attached.push(team.name);
                    }
                    details = { originalTeamId: lead.teamId, attachedTeamIds: ids };
                    message = `Attached ${attached.join(', ')} to ${lead.name} on call #${call.number}`;
                } else {
                    const team = assign(event, call, input.teamId, now);
                    message = `Assigned ${team.name} to call #${call.number}`;
                }
            } else if (operation.type === 'call.reassign') {
                const from = assigned(call).find(a => a.teamId === input.fromTeamId);
                if (!from) fail('This assignment changed. Review the current unit before reassigning.');
                const team = assign(event, call, input.teamId, now);
                message = `Added ${team.name} to call #${call.number}; preserved ${from.name}'s assignment`;
            } else if (operation.type === 'call.release') {
                const assignment = assigned(call).find(a => a.teamId === input.teamId);
                if (!assignment) fail('Unit is not assigned to this call.');
                if (input.detachOnly && !assignment.attachedToTeamId) fail('Only an attached unit can be detached from the response group.');
                const group = input.detachOnly ? [assignment] : responseGroup(call, input.teamId);
                for (const member of group) release(event, call, member.teamId, now, input.availableOnScene ? 'availableonscene' : 'roaming');
                message = `${input.detachOnly ? 'Detached' : 'Released'} ${group.map(a => a.name).join(', ')} from call #${call.number}`;
            } else if (operation.type === 'call.progress' || operation.type === 'call.correctStage') {
                const stage = choice(input.stage, ['dispatched', 'onscene', 'transporting', 'arrived'], 'response stage');
                if (!assigned(call).length) fail('Assign a unit before updating the response stage.');
                const targets = input.teamId ? responseGroup(call, input.teamId) : assigned(call);
                if (!targets.length) fail('The selected unit is not assigned to this call.');
                if (!input.teamId && new Set(targets.map(a => a.attachedToTeamId || a.teamId)).size > 1 && operation.type !== 'call.correctStage') fail('Choose the responding unit when more than one unit is assigned.');
                if (operation.type === 'call.correctStage') text(input.reason, 'Correction reason', 200, true);
                else for (const a of targets) {
                    if (STAGE_ORDER.indexOf(stage) <= STAGE_ORDER.indexOf(a.stage)) fail('Use Correct response status to record a correction.');
                    if (stage === 'arrived' && a.stage !== 'transporting') fail('Start transport before recording transport arrival.');
                    if (stage === 'transporting' && a.stage !== 'onscene') fail('Record arrival on scene before starting transport.');
                }
                const changes = [];
                for (const a of targets) {
                    const previous = a.stage;
                    if (previous !== stage) {
                        a.stage = stage; a.stageSince = now;
                        a.history.push({ stage, at: now, actor: context.actor, correction: operation.type === 'call.correctStage' });
                    }
                    if (!a.timestamps[stage]) a.timestamps[stage] = now;
                    if (stage === 'transporting' || stage === 'arrived') a.destination = effectiveDestination(call);
                    reconcileTeam(event, a.teamId, now);
                    changes.push({ teamId: a.teamId, team: a.name, before: previous, after: stage, at: now });
                }
                if (operation.type === 'call.correctStage') call.stage = assigned(call).reduce((latest, a) => STAGE_ORDER.indexOf(a.stage) > STAGE_ORDER.indexOf(latest) ? a.stage : latest, 'dispatched');
                else if (STAGE_ORDER.indexOf(stage) > STAGE_ORDER.indexOf(call.stage)) call.stage = stage;
                if (!call.timestamps[stage]) call.timestamps[stage] = now;
                call.treatmentLocation = effectiveDestination(call);
                details = { changes };
                message = `${targets.map(a => a.name).join(', ')}: ${STAGES[stage]} for call #${call.number}${operation.type === 'call.correctStage' ? '; correction: ' + input.reason.trim() : ''}`;
            } else if (operation.type === 'call.resource.add') {
                const team = event.board.teams.find(t => t.id === input.teamId);
                if (!team) fail('Choose a supporting team from the roster.');
                if (attachedLeader(event, team.id)) fail('Assign resources to the original unit while these units are attached.');
                const resource = text(input.resource, 'Resource needed', 100, true);
                const id = operation.taskId || context.newId;
                if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{5,100}$/.test(id) || call.resourceTasks.some(t => t.id === id)) fail('Invalid resource task identifier.');
                const task = { id, teamId: team.id, name: team.name, resource, createdAt: now, createdBy: context.actor, completedAt: null, completedBy: null };
                call.resourceTasks.push(task); reconcileTeam(event, team.id, now);
                details = { task: clone(task) }; message = `Assigned ${team.name}: ${resource} for call #${call.number}`;
            } else if (operation.type === 'call.resource.complete') {
                const task = call.resourceTasks.find(t => t.id === input.taskId);
                if (!task || task.completedAt !== null) fail('This resource task is already completed or unavailable.');
                task.completedAt = now; task.completedBy = context.actor;
                reconcileTeam(event, task.teamId, now);
                details = { task: clone(task) }; message = `${task.name}: task completed (${task.resource}) for call #${call.number}`;
            } else if (operation.type === 'call.ems') {
                if (call.timestamps.emsRequested) fail('EMS has already been requested.');
                call.timestamps.emsRequested = now; call.ems = emsDetails(input); call.treatmentLocation = effectiveDestination(call);
                details = { ems: clone(call.ems) }; message = `Requested EMS for call #${call.number}`;
            } else if (operation.type === 'call.resources') {
                call.resources = resourceList(input.resources); message = `Resources for call #${call.number}: ${call.resources.join(', ') || 'none outstanding'}`;
            } else if (operation.type === 'call.close' || operation.type === 'call.cancel') {
                call.resolution = text(input.resolution ?? call.resolution ?? '', operation.type === 'call.cancel' ? 'Cancellation reason' : 'Resolution', 200, operation.type === 'call.cancel');
                for (const a of assigned(call)) release(event, call, a.teamId, now);
                for (const task of activeTasks(call)) { task.completedAt = now; task.completedBy = context.actor; reconcileTeam(event, task.teamId, now); }
                call.stage = operation.type === 'call.cancel' ? 'cancelled' : 'closed'; call.timestamps.closed = now;
                message = `${call.stage === 'closed' ? 'Closed' : 'Cancelled'} call #${call.number}${call.resolution ? ': ' + call.resolution : '; outcome not yet recorded'}`;
                call.resources = [];
            } else if (operation.type === 'call.reopen') {
                if (active(call)) fail('This call is already open.');
                const reason = text(input.reason, 'Reopen reason', 200, true);
                call.stage = 'pending'; call.resolution = ''; call.timestamps.closed = null;
                message = `Reopened call #${call.number}: ${reason}`;
            } else fail('Unknown action.');
            call.updatedAt = now;
        }
        if(callId && operation.type!=='call.collaborate') {
            const before=original.calls.find(call=>call.id===callId),after=event.calls.find(call=>call.id===callId);
            if(before&&after)for(const path of Fields.paths)if(JSON.stringify(valueAt(before,path))!==JSON.stringify(valueAt(after,path))){
                after.sharedFields||={};after.sharedFields[path]=Fields.replace(before,path,valueAt(after,path),(operation.editId||context.operationId||context.newId||context.actor+':'+now)+':'+path);
            }
        }
        syncAttachedTeams(event);
        event.revision++; event.updatedAt = now;
        return { event, audit: { at: now, actor: context.actor, role, type: operation.type, callId, message, revision: event.revision, ...(details ? { details } : {}) } };
    }
    function validateBackup(input) {
        if (!input || input.schemaVersion !== 1 || !Array.isArray(input.events) || !input.events.length || input.events.length > 500) fail('Choose a valid dispatch workspace backup.');
        const ids = new Set();
        for (const e of input.events) {
            if (!e || typeof e.id !== 'string' || ids.has(e.id) || e.schemaVersion !== 1 || !Array.isArray(e.calls) || !['open', 'closed'].includes(e.status) || !Number.isSafeInteger(e.nextCallNumber) || e.nextCallNumber < 1) fail('Invalid event in backup.');
            ids.add(e.id); metadata(e); board(e.board);
            const callIds = new Set(), numbers = new Set();
            for (const c of e.calls) {
                callFields(c);
                if (typeof c.id !== 'string' || callIds.has(c.id) || !Number.isSafeInteger(c.number) || c.number < 1 || numbers.has(c.number) || !Object.hasOwn(STAGES, c.stage) || !Array.isArray(c.assignments) || !c.timestamps) fail('Invalid call in backup.');
                callIds.add(c.id); numbers.add(c.number); resourceList(c.resources);
                for (const key of ['created', 'dispatched', 'onscene', 'emsRequested', 'transporting', 'arrived', 'closed']) if (c.timestamps[key] !== null && (!Number.isSafeInteger(c.timestamps[key]) || c.timestamps[key] <= 0)) fail('Invalid call timestamp.');
                const busyUnits = new Set();
                for (const a of c.assignments) {
                    if (typeof a.teamId !== 'string' || typeof a.name !== 'string' || !Number.isSafeInteger(a.assignedAt) || (a.releasedAt !== null && (!Number.isSafeInteger(a.releasedAt) || a.releasedAt < a.assignedAt))) fail('Invalid assignment.');
                    if (a.stage && !['dispatched', 'enroute', 'onscene', 'transporting', 'arrived'].includes(a.stage)) fail('Invalid unit response stage.');
                    if (a.attachedToTeamId != null && (typeof a.attachedToTeamId !== 'string' || a.attachedToTeamId === a.teamId)) fail('Invalid attached unit.');
                    if (a.releasedAt === null) {
                        if (!active(c) || busyUnits.has(a.teamId) || !e.board.teams.some(t => t.id === a.teamId)) fail('Invalid active unit assignment.');
                        busyUnits.add(a.teamId);
                        if (a.attachedToTeamId && !assigned(c).some(lead => lead.teamId === a.attachedToTeamId && !lead.attachedToTeamId)) fail('Attached unit has no active original unit.');
                    }
                }
                const taskIds = new Set();
                for (const task of c.resourceTasks || []) {
                    if (!task || typeof task.id !== 'string' || taskIds.has(task.id) || typeof task.teamId !== 'string' || !Number.isSafeInteger(task.createdAt) || task.createdAt <= 0 || (task.completedAt !== null && (!Number.isSafeInteger(task.completedAt) || task.completedAt < task.createdAt))) fail('Invalid resource task.');
                    text(task.resource, 'Resource needed', 100, true); taskIds.add(task.id);
                    if (task.completedAt === null && (!active(c) || !e.board.teams.some(t => t.id === task.teamId))) fail('Invalid resource assignment.');
                }
                if (c.number >= e.nextCallNumber) fail('Invalid next call number.');
            }
            for (const call of e.calls.filter(active)) for (const assignment of assigned(call)) if (assignment.attachedToTeamId && workForTeam(e, assignment.teamId).length !== 1) fail('An attached unit cannot have separate assignments.');
        }
        return clone(input);
    }
    return { REPORTERS, NATURES, RESOURCES, SEXES, UNIT_STATUSES, STAGES, STAGE_ORDER, createEvent, applyOperation, validateBackup, metadata, board, active, assigned, activeTasks, responseGroup, linkedCall, workForTeam, teamState, effectiveDestination, normalizeEvent, clone };
});
