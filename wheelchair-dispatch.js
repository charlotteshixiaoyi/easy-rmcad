(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.DispatchWheelchairRules = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    function install(Core, W) {
        function applyOperation(original, operation, context) {
            context = { ...context, role: context?.role || 'dispatcher' };
            if (!original || original.schemaVersion !== 1 || !Array.isArray(original.calls)) throw Error('Invalid event.');
            if (!Number.isSafeInteger(context.now) || context.now <= 0 || !context.actor) throw Error('Invalid action context.');
            if (!operation || typeof operation.type !== 'string') throw Error('Invalid action.');
            if (['call.progress', 'call.correctStage', 'call.release'].includes(operation.type) && operation.data?.teamId && !operation.data.detachOnly) {
                const call = original.calls.find(c => c.id === operation.callId);
                const lead = call && Core.responseGroup(call, operation.data.teamId).find(a => !a.attachedToTeamId);
                if (lead) operation = { ...operation, data: { ...operation.data, teamId: lead.teamId } };
            }
            if (operation.wheelchairRequestId != null && (typeof operation.wheelchairRequestId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(operation.wheelchairRequestId))) throw Error('Invalid wheelchair request identifier.');
            if (!['supervisor', 'dispatcher'].includes(context.role)) throw Error('This account has view-only access.');
            let state = W.normalize(original.wheelchairInventory);
            const requestId = operation.wheelchairRequestId;
            if (requestId && state.requests.includes(requestId)) return { event: Core.clone(original), audit: { at: context.now, actor: context.actor, role: context.role, type: 'wheelchair.duplicate', message: 'Previously completed action', revision: original.revision } };
            const custom = operation.type.startsWith('wheelchair.');
            let result;
            if (custom) {
                if (!['supervisor', 'dispatcher'].includes(context.role)) throw Error('This account has view-only access.');
                if (original.status !== 'open' && !['wheelchair.return','wheelchair.restore','wheelchair.move','wheelchair.unavailable','wheelchair.handoff','wheelchair.release'].includes(operation.type)) throw Error('Reopen the show before changing wheelchair inventory.');
                result = { event: Core.clone(original), audit: { at: context.now, actor: context.actor, role: context.role, type: operation.type, callId: operation.data?.callId || null, message: 'Updated wheelchair inventory', revision: original.revision + 1 } };
                result.event.revision++; result.event.updatedAt = context.now;
            } else result = Core.applyOperation(original, operation, context);
            const data = operation.data || {}, call = result.event.calls.find(c => c.id === operation.callId || c.id === data.callId);
            const before = original.calls.find(c => c.id === operation.callId), teamId = data.teamId || (before && Core.assigned(before)[0]?.teamId);
            const responseIds = operation.data?.detachOnly ? [teamId] : before && teamId ? Core.responseGroup(before, teamId).map(a => a.teamId) : [];
            const validTeam = id => { if (!result.event.board.teams.some(t => t.id === id)) throw Error('Choose a team from this show.'); };
            const validCall = () => { if (!call || !Core.active(call)) throw Error('Choose an open call.'); };
            const completeTask = c => {
                const linked = result.event.calls.find(item => item.id === (c.callId || c.lastCallId));
                if (!c.taskId || !linked?.resourceTasks.some(t => t.id === c.taskId && t.completedAt === null) || !Core.active(linked)) return;
                result.event = Core.applyOperation(result.event, { type: 'call.resource.complete', callId: linked.id, data: { taskId: c.taskId } }, context).event;
            };
            if (custom) {
                if (operation.type === 'wheelchair.setup') {
                    if (state.chairs.some(c => c.status !== 'available')) throw Error('Resolve chairs in use, awaiting return, or unavailable before changing the total.');
                    const next = W.create(Number(data.clinic), Number(data.table)); next.history = state.history; next.requests = state.requests; next.revision = state.revision + 1;
                    next.history.unshift({ at: context.now, message: `Starting count: ${data.clinic} clinic, ${data.table} table service.` }); next.history = next.history.slice(0, 50); state = next;
                } else if (operation.type === 'wheelchair.attach') {
                    validCall(); validTeam(data.teamId); const added = W.attach(state, { ...data, additional: data.additional === true });
                    if (Core.assigned(call).find(a => a.teamId === data.teamId)?.stage === 'transporting') W.transport(state, { callId: call.id, teamId: data.teamId, chairId: added.id, destination: Core.effectiveDestination(call) });
                } else if (operation.type === 'wheelchair.transportMode') {
                    validCall(); const assignment = Core.assigned(call).find(a => a.teamId === data.teamId);
                    if (!assignment || !['onscene','transporting'].includes(assignment.stage) || !['wheelchair','walking','gurney'].includes(data.transportMode)) throw Error('Choose a team on scene or transporting.');
                    if (data.transportMode === 'wheelchair') W.transport(state, { callId: call.id, teamId: data.teamId, source: data.wheelchairSource, chairId: data.wheelchairChairId, destination: Core.effectiveDestination(call) });
                    else for (const c of W.transportChairs(state, call.id, data.teamId)) W.releaseChair(state, c.id, 'Transport changed to ' + data.transportMode);
                    assignment.transportMode = data.transportMode;
                }
                else if (operation.type === 'wheelchair.discharge') {
                    if (data.callId && (!call || !Core.active(call))) throw Error('Choose an open clinic call.');
                    W.attach(state, { callId: data.callId || null, teamId: null, source: 'clinic', purpose: 'discharge', additional: true });
                } else if (operation.type === 'wheelchair.move') W.move(state, data.source, data.destination);
                else if (operation.type === 'wheelchair.return') { const c = W.chair(state, data.chairId, data.expectedVersion); completeTask(c); W.returnChair(state, c.id, data.location, data.expectedVersion); }
                else if (operation.type === 'wheelchair.release') { const c = W.chair(state, data.chairId, data.expectedVersion); completeTask(c); W.releaseChair(state, c.id, 'Wheelchair request cancelled'); }
                else if (operation.type === 'wheelchair.handoff') { validTeam(data.teamId); const c = W.chair(state, data.chairId, data.expectedVersion); completeTask(c); c.taskId = null; W.handoff(state, c.id, data.teamId, data.expectedVersion); }
                else if (operation.type === 'wheelchair.unavailable') { const c = W.chair(state, data.chairId, data.expectedVersion); completeTask(c); W.unavailable(state, c.id, data.reason, data.expectedVersion); }
                else if (operation.type === 'wheelchair.restore') W.restore(state, data.chairId, data.location, data.expectedVersion);
                else throw Error('Unknown wheelchair action.');
            } else if (operation.type === 'call.resource.add' && String(data.resource).toLowerCase() === 'wheelchair') {
                if (W.counts(state).total === 0) throw Error('Set up wheelchair tracking first.');
                W.attach(state, { callId: call.id, teamId: data.teamId, source: data.wheelchairSource || (W.counts(state).table ? 'table' : 'clinic'), chairId: data.wheelchairChairId, taskId: operation.taskId || context.newId });
            } else if (['call.progress', 'call.correctStage'].includes(operation.type)) {
                if (data.stage === 'transporting' && data.transportMode) {
                    if (data.transportMode === 'wheelchair') W.transport(state, { callId: call.id, teamId, source: data.wheelchairSource, chairId: data.wheelchairChairId, destination: Core.effectiveDestination(call) });
                    else for (const c of W.transportChairs(state, call.id, teamId)) W.releaseChair(state, c.id, 'Transport changed to ' + data.transportMode);
                    const assignment = Core.assigned(call).find(a => a.teamId === teamId); if (assignment) assignment.transportMode = data.transportMode;
                }
                if (data.stage === 'arrived') for (const id of (data.teamId ? responseIds : Core.assigned(call).map(a => a.teamId))) W.arrive(state, call.id, id, call.assignments.find(a => a.teamId === id)?.destination || Core.effectiveDestination(call));
            } else if (operation.type === 'call.release') {
                for (const c of W.allForCall(state, call.id).filter(c => responseIds.includes(c.teamId) && c.purpose === 'response')) {
                    if (c.location === 'clinic' || ['clinic','table'].includes(data.wheelchairDisposition)) completeTask(c);
                }
                for (const id of responseIds) W.clearTeam(state, call.id, id, data.wheelchairDisposition || 'patient');
            }
            else if (['call.cancel', 'call.close'].includes(operation.type)) W.releaseCall(state, call.id, operation.type === 'call.cancel' ? 'Call cancelled' : 'Call closed');
            else if (operation.type === 'call.resource.complete') W.completeDelivery(state, data.taskId, Core.assigned(call)[0]?.teamId);
            for (const c of state.chairs) if (c.teamId && !result.event.board.teams.some(t => t.id === c.teamId)) { c.lastTeamId = c.teamId; c.teamId = null; c.version++; }
            if (requestId && (custom || state.revision !== (original.wheelchairInventory?.revision || 0))) state.requests = [...state.requests, requestId].slice(-128);
            result.event.wheelchairInventory = W.validate(state); result.audit.revision = result.event.revision;
            result.event = Core.normalizeEvent(result.event);
            if (custom) result.audit.message = state.history[0]?.message || 'Updated wheelchair inventory';
            return result;
        }
        function affectsWheelchairs(event, operation) {
            if (!event || !operation) return false;
            if (operation.type.startsWith('wheelchair.')) return true;
            const data = operation.data || {}, state = W.normalize(event.wheelchairInventory);
            if (operation.type === 'call.resource.add' && String(data.resource).toLowerCase() === 'wheelchair') return true;
            if (operation.type === 'call.resource.complete') return state.chairs.some(c => c.taskId === data.taskId && c.status === 'in-use');
            const chairs = W.allForCall(state, operation.callId);
            const call = event.calls.find(c => c.id === operation.callId);
            const responseIds = data.detachOnly ? [data.teamId] : call ? Core.responseGroup(call, data.teamId).map(a => a.teamId) : [];
            if (['call.cancel','call.close'].includes(operation.type)) return chairs.length > 0;
            if (['call.progress','call.correctStage'].includes(operation.type)) return data.transportMode === 'wheelchair' || chairs.some(c => !data.teamId || responseIds.includes(c.teamId) || data.stage === 'transporting');
            if (operation.type === 'call.release') return chairs.some(c => responseIds.includes(c.teamId));
            return false;
        }
        return { ...Core, applyOperation, affectsWheelchairs,
            validateBackup: input => { const value = Core.validateBackup(input); for (const event of value.events) event.wheelchairInventory = W.normalize(event.wheelchairInventory); return value; },
            createEvent: (...args) => ({ ...Core.createEvent(...args), wheelchairInventory: W.create(0, 0) }),
            normalizeEvent: input => ({ ...Core.normalizeEvent(input), wheelchairInventory: W.normalize(input.wheelchairInventory) })
        };
    }
    return { install };
});
