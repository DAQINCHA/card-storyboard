const hasOwn = Object.prototype.hasOwnProperty;
const isObj = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const cardIdOf = (v) => (typeof v === 'string' ? v.trim() : '');

function fastClone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(fastClone);
    const out = {};
    for (const k in v) if (hasOwn.call(v, k)) out[k] = fastClone(v[k]);
    return out;
}

function fastEqual(a, b) {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return Number.isNaN(a) && Number.isNaN(b);
    if (Array.isArray(a)) {
        if (!Array.isArray(b) || a.length !== b.length) return false;
        for (let i = 0; i < a.length; i += 1) if (!fastEqual(a[i], b[i])) return false;
        return true;
    }
    if (Array.isArray(b)) return false;
    let countA = 0, countB = 0;
    for (const k in a) { if (hasOwn.call(a, k)) { countA += 1; if (!hasOwn.call(b, k) || !fastEqual(a[k], b[k])) return false; } }
    for (const k in b) if (hasOwn.call(b, k)) countB += 1;
    return countA === countB;
}

function isProjectSnap(snap) {
    if (!isObj(snap) || !Array.isArray(snap.shots)) return false;
    const seen = new Set();
    for (let i = 0; i < snap.shots.length; i += 1) {
        const id = isObj(snap.shots[i]) ? cardIdOf(snap.shots[i].cardId) : '';
        if (!id || seen.has(id)) return false;
        seen.add(id);
    }
    return true;
}

function indexShots(shots) {
    const map = new Map();
    for (let i = 0; i < shots.length; i += 1) map.set(cardIdOf(shots[i].cardId), { card: shots[i], idx: i });
    return map;
}

function anchorsFor(shots, idx, retainedMap) {
    const afterCardId = idx > 0 ? cardIdOf(shots[idx - 1].cardId) : '';
    let beforeCardId = '';
    for (let j = idx + 1; j < shots.length; j += 1) {
        const nid = cardIdOf(shots[j].cardId);
        if (retainedMap.has(nid)) { beforeCardId = nid; break; }
    }
    return { afterCardId, beforeCardId };
}

function insertCard(shots, id, card, afterId, beforeId, fallbackIdx) {
    if (shots.some((s) => cardIdOf(s?.cardId) === id)) return;
    const aIdx = afterId ? shots.findIndex((s) => cardIdOf(s?.cardId) === afterId) : -1;
    if (aIdx !== -1) { shots.splice(aIdx + 1, 0, card); return; }
    const bIdx = beforeId ? shots.findIndex((s) => cardIdOf(s?.cardId) === beforeId) : -1;
    if (bIdx !== -1) { shots.splice(bIdx, 0, card); return; }
    shots.splice(Math.max(0, Math.min(fallbackIdx, shots.length)), 0, card);
}

function diffFields(prev, next, shareTo = null, cloneFn = null) {
    const fields = {};
    let hasFields = false;
    for (const k in next) {
        if (!hasOwn.call(next, k) || k === 'shots') continue;
        const hasPrev = hasOwn.call(prev, k);
        if (hasPrev && fastEqual(prev[k], next[k])) { if (shareTo) shareTo[k] = prev[k]; }
        else {
            const val = shareTo ? cloneFn(next[k]) : next[k];
            if (shareTo) shareTo[k] = val;
            fields[k] = { hasPrev, prev: prev[k], hasNext: true, next: val };
            hasFields = true;
        }
    }
    for (const k in prev) if (hasOwn.call(prev, k) && k !== 'shots' && !hasOwn.call(next, k)) { fields[k] = { hasPrev: true, prev: prev[k], hasNext: false, next: undefined }; hasFields = true; }
    return hasFields ? fields : null;
}

export function createProjectHistory(options = {}) {
    const maxDepth = Math.max(1, Number(options.maxDepth) || 50);
    const mergeWindowMs = Math.max(0, Number(options.mergeWindowMs ?? 650));
    const cloneFn = typeof options.clone === 'function' ? options.clone : fastClone;
    const customSerialize = typeof options.serialize === 'function' ? options.serialize : null;
    const now = typeof options.now === 'function' ? options.now : () => Date.now();
    const onChange = typeof options.onChange === 'function' ? options.onChange : null;

    let past = [], future = [], hasRoot = false, currentBase = null, baseIsProjectSnap = false;
    let sealed = true, transactionDepth = 0, pendingTransactionMeta = null;

    const sameValue = (a, b) => (a === b ? true : (customSerialize ? customSerialize(a) === customSerialize(b) : fastEqual(a, b)));
    const notify = () => { onChange?.(getState()); };

    // Structurally share unchanged card/rundown/meta objects from private base.
    function shareSnapshot(base, incoming) {
        if (!isObj(base) || !isObj(incoming) || !Array.isArray(incoming.shots) || !Array.isArray(base.shots)) return cloneFn(incoming);
        const out = {};
        for (const k in incoming) if (hasOwn.call(incoming, k) && k !== 'shots') out[k] = (hasOwn.call(base, k) && sameValue(base[k], incoming[k])) ? base[k] : cloneFn(incoming[k]);
        const baseShots = base.shots, inShots = incoming.shots, shots = new Array(inShots.length);
        let baseById = null;
        for (let i = 0; i < inShots.length; i += 1) {
            const item = inShots[i], sameIdx = baseShots[i], cid = cardIdOf(item?.cardId);
            if (sameIdx && sameValue(sameIdx, item)) { shots[i] = sameIdx; continue; }
            if (cid && !(sameIdx && cardIdOf(sameIdx.cardId) === cid)) {
                if (!baseById) baseById = indexShots(baseShots);
                const matched = baseById.get(cid)?.card;
                if (matched && sameValue(matched, item)) { shots[i] = matched; continue; }
            }
            shots[i] = cloneFn(item);
        }
        out.shots = shots;
        return out;
    }

    function computePatch(prev, next) {
        if (customSerialize || !isProjectSnap(prev) || !isProjectSnap(next)) return { kind: 'snapshot', prev, next };
        const fields = diffFields(prev, next), prevShots = prev.shots, nextShots = next.shots;
        const upserts = [], inserts = [], deletes = [];
        let order = null, sameLayout = prevShots.length === nextShots.length;
        if (sameLayout) {
            for (let i = 0; i < prevShots.length; i += 1) {
                if (prevShots[i] === nextShots[i]) continue;
                const id = cardIdOf(prevShots[i].cardId);
                if (id !== cardIdOf(nextShots[i].cardId)) { sameLayout = false; upserts.length = 0; break; }
                if (!fastEqual(prevShots[i], nextShots[i])) upserts.push({ cardId: id, prevCard: prevShots[i], nextCard: nextShots[i] });
            }
        }
        if (!sameLayout) {
            const prevMap = indexShots(prevShots), nextMap = indexShots(nextShots);
            for (let i = 0; i < nextShots.length; i += 1) {
                const id = cardIdOf(nextShots[i].cardId), pe = prevMap.get(id);
                if (!pe) inserts.push({ cardId: id, nextCard: nextShots[i], ...anchorsFor(nextShots, i, prevMap), nextIdx: i });
                else if (pe.card !== nextShots[i] && !fastEqual(pe.card, nextShots[i])) upserts.push({ cardId: id, prevCard: pe.card, nextCard: nextShots[i] });
            }
            for (let i = 0; i < prevShots.length; i += 1) { const id = cardIdOf(prevShots[i].cardId); if (!nextMap.has(id)) deletes.push({ cardId: id, prevCard: prevShots[i], ...anchorsFor(prevShots, i, nextMap), prevIdx: i }); }
            const prevIds = prevShots.map((s) => cardIdOf(s.cardId)).filter((id) => nextMap.has(id));
            const nextIds = nextShots.map((s) => cardIdOf(s.cardId)).filter((id) => prevMap.has(id));
            if (prevIds.some((id, idx) => id !== nextIds[idx])) order = { prevIds, nextIds };
        }
        return { kind: 'project', fields, upserts, inserts, deletes, order };
    }

    function applyPatch(base, patch, direction) {
        if (patch.kind === 'snapshot' || !isProjectSnap(base)) return direction === 'undo' ? patch.prev : patch.next;
        const isUndo = direction === 'undo', next = { ...base };
        if (patch.fields) for (const [k, c] of Object.entries(patch.fields)) { if (isUndo ? c.hasPrev : c.hasNext) next[k] = isUndo ? c.prev : c.next; else delete next[k]; }
        let shots = base.shots.slice();
        const toRemove = isUndo ? patch.inserts : patch.deletes;
        if (toRemove.length > 0) { const rm = new Set(toRemove.map((x) => x.cardId)); shots = shots.filter((s) => !rm.has(cardIdOf(s.cardId))); }
        if (patch.upserts.length > 0) {
            const repMap = new Map(patch.upserts.map((u) => [u.cardId, isUndo ? u.prevCard : u.nextCard]));
            for (let i = 0; i < shots.length; i += 1) { const rep = repMap.get(cardIdOf(shots[i].cardId)); if (rep) shots[i] = rep; }
        }
        if (patch.order) {
            const targetIds = isUndo ? patch.order.prevIds : patch.order.nextIds, targetSet = new Set(targetIds);
            const byId = new Map(shots.filter((s) => targetSet.has(cardIdOf(s.cardId))).map((s) => [cardIdOf(s.cardId), s]));
            const ordered = targetIds.map((id) => byId.get(id)).filter(Boolean);
            let cursor = 0;
            for (let i = 0; i < shots.length; i += 1) if (targetSet.has(cardIdOf(shots[i].cardId))) shots[i] = ordered[cursor++];
        }
        for (const item of (isUndo ? patch.deletes : patch.inserts)) insertCard(shots, item.cardId, isUndo ? item.prevCard : item.nextCard, item.afterCardId, item.beforeCardId, isUndo ? item.prevIdx : item.nextIdx);
        next.shots = shots;
        return next;
    }

    const canUndo = (activeView = 'editor') => Boolean(hasRoot && past.length > 0 && (activeView !== 'rundown' || past[past.length - 1].view === 'rundown'));
    const canRedo = (activeView = 'editor') => Boolean(future.length > 0 && (activeView !== 'rundown' || future[future.length - 1].view === 'rundown'));

    function getState(activeView = 'editor') {
        const u = canUndo(activeView) ? past[past.length - 1] : null, r = canRedo(activeView) ? future[future.length - 1] : null;
        return { pastLength: past.length, futureLength: future.length, canUndo: Boolean(u), canRedo: Boolean(r), undoLabel: u ? u.label : '', undoView: u ? u.view : '', redoLabel: r ? r.label : '', redoView: r ? r.view : '' };
    }

    function reset(initialSnapshot) {
        past = []; future = []; sealed = true; transactionDepth = 0; pendingTransactionMeta = null;
        hasRoot = initialSnapshot != null;
        currentBase = hasRoot ? shareSnapshot(null, initialSnapshot) : null;
        baseIsProjectSnap = hasRoot && isProjectSnap(currentBase);
        notify();
    }

    function tryFastCommit(snapshot) {
        if (customSerialize || !baseIsProjectSnap || !isObj(snapshot) || !Array.isArray(snapshot.shots) || snapshot.shots.length !== currentBase.shots.length) return null;
        const baseShots = currentBase.shots, inShots = snapshot.shots, nextOut = {}, nextShots = new Array(inShots.length), upserts = [];
        const fields = diffFields(currentBase, snapshot, nextOut, cloneFn);
        for (let i = 0; i < inShots.length; i += 1) {
            const baseCard = baseShots[i], inCard = inShots[i], id = cardIdOf(baseCard.cardId);
            if (!isObj(inCard) || cardIdOf(inCard.cardId) !== id) return null;
            if (baseCard === inCard || fastEqual(baseCard, inCard)) nextShots[i] = baseCard;
            else { const cloned = cloneFn(inCard); nextShots[i] = cloned; upserts.push({ cardId: id, prevCard: baseCard, nextCard: cloned }); }
        }
        if (!fields && upserts.length === 0) return { unchanged: true };
        nextOut.shots = nextShots;
        return { unchanged: false, nextBase: nextOut, patch: { kind: 'project', fields, upserts, inserts: [], deletes: [], order: null } };
    }

    function commit(snapshot, meta = {}) {
        if (snapshot == null) return false;
        if (!hasRoot) { reset(snapshot); return true; }
        const fast = tryFastCommit(snapshot);
        if (fast?.unchanged) return false;
        const nextBase = fast ? fast.nextBase : shareSnapshot(currentBase, snapshot);
        if (!fast && sameValue(currentBase, nextBase)) return false;

        const timestamp = now(), view = meta.view === 'rundown' ? 'rundown' : (meta.view === 'initial' ? 'initial' : 'editor');
        const mergeKey = typeof meta.mergeKey === 'string' && meta.mergeKey ? meta.mergeKey : null, label = String(meta.label || '修改').trim() || '修改';
        const top = past.length > 0 ? past[past.length - 1] : null;
        const shouldMerge = Boolean(!sealed && !meta.immediate && mergeKey && top && top.mergeKey === mergeKey && top.view === view && (timestamp - top.timestamp) <= mergeWindowMs);
        if (shouldMerge) {
            const preTop = applyPatch(currentBase, top.patch, 'undo');
            if (sameValue(preTop, nextBase)) { past.pop(); sealed = true; }
            else past[past.length - 1] = { patch: computePatch(preTop, nextBase), label: label || top.label, view, mergeKey, timestamp };
        } else {
            past.push({ patch: fast ? fast.patch : computePatch(currentBase, nextBase), label, view, mergeKey, timestamp });
            if (past.length > maxDepth) past.splice(0, past.length - maxDepth);
            sealed = Boolean(meta.immediate || !mergeKey);
        }
        currentBase = nextBase; baseIsProjectSnap = fast ? true : isProjectSnap(nextBase); future = []; notify();
        return true;
    }

    function stepHistory(direction, activeView, mutate) {
        const isUndo = direction === 'undo';
        if (!(isUndo ? canUndo(activeView) : canRedo(activeView))) return null;
        const entry = mutate ? (isUndo ? past.pop() : future.pop()) : (isUndo ? past[past.length - 1] : future[future.length - 1]);
        const nextBase = applyPatch(currentBase, entry.patch, direction), prevSnap = currentBase;
        if (mutate) {
            if (isUndo) future.push(entry);
            else { past.push(entry); if (past.length > maxDepth) past.splice(0, past.length - maxDepth); }
            currentBase = nextBase; baseIsProjectSnap = isProjectSnap(nextBase); sealed = true; notify();
        }
        return { previousSnapshot: cloneFn(prevSnap), snapshot: cloneFn(nextBase), label: entry.label, view: entry.view };
    }

    function beginTransaction(meta = {}) { if (transactionDepth === 0) pendingTransactionMeta = { ...meta, immediate: true, mergeKey: null }; transactionDepth += 1; }
    function endTransaction(snapshotProvider, overrideMeta = null) {
        if (transactionDepth === 0 || --transactionDepth > 0) return false;
        const meta = { ...(pendingTransactionMeta || {}), ...(overrideMeta || {}), immediate: true, mergeKey: null };
        pendingTransactionMeta = null;
        return commit(typeof snapshotProvider === 'function' ? snapshotProvider() : snapshotProvider, meta);
    }

    return {
        reset, clear: () => reset(null), seal: () => { sealed = true; },
        syncRemoteBase(nextSnapshot) {
            if (!hasRoot || nextSnapshot == null) return false;
            currentBase = shareSnapshot(currentBase, nextSnapshot); baseIsProjectSnap = isProjectSnap(currentBase); sealed = true; notify();
            return true;
        },
        record(snapshot, meta = {}) { if (transactionDepth > 0) { if (!pendingTransactionMeta && meta) pendingTransactionMeta = { ...meta }; return false; } return commit(snapshot, meta); },
        beginTransaction, endTransaction,
        runTransaction(meta, action, snapshotProvider) { beginTransaction(meta); try { return action(); } finally { endTransaction(snapshotProvider, meta); } },
        undo: (activeView = 'editor') => stepHistory('undo', activeView, true),
        redo: (activeView = 'editor') => stepHistory('redo', activeView, true),
        peekUndo: (activeView = 'editor') => stepHistory('undo', activeView, false),
        peekRedo: (activeView = 'editor') => stepHistory('redo', activeView, false),
        canUndo, canRedo, getState, isInTransaction: () => transactionDepth > 0
    };
}
