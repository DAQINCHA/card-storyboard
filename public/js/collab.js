// 多人协同编辑前端引擎（阶段二）：增量 diff、离线草稿、SSE 实时通道与单卡占位锁。

const CARD_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const DRAFT_KEY_PREFIX = 'storyboard_collab_draft_';
const OPS_BATCH_LIMIT = 200;
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 10000;
const LOCK_HEARTBEAT_MS = 10000;

function normalizeCardId(value) {
    const id = typeof value === 'string' ? value.trim() : '';
    return CARD_ID_PATTERN.test(id) ? id : '';
}

function deepEqual(a, b) {
    if (a === b) return true;
    if (a === null || b === null || a === undefined || b === undefined) return (a ?? null) === (b ?? null);
    if (typeof a !== 'object' || typeof b !== 'object') return Number.isNaN(a) && Number.isNaN(b);
    if (Array.isArray(a)) {
        if (!Array.isArray(b) || a.length !== b.length) return false;
        for (let i = 0; i < a.length; i += 1) if (!deepEqual(a[i], b[i])) return false;
        return true;
    }
    return Array.isArray(b) ? false : objectsEqual(a, b, '');
}

function objectsEqual(a, b, ignoreKey) {
    let countA = 0;
    for (const k in a) {
        if (!Object.prototype.hasOwnProperty.call(a, k) || k === ignoreKey || a[k] === undefined) continue;
        countA += 1;
        if (!Object.prototype.hasOwnProperty.call(b, k) || !deepEqual(a[k], b[k])) return false;
    }
    let countB = 0;
    for (const k in b) if (Object.prototype.hasOwnProperty.call(b, k) && k !== ignoreKey && b[k] !== undefined) countB += 1;
    return countA === countB;
}

const normalizeShots = (snap) => (Array.isArray(snap?.shots) ? snap.shots.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []);

// 对称判断两张卡内容是否等价；同一图片且双方均非 data: 内联数据时忽略 imageSrc URL 差异。
function itemsEqual(left, right) {
    if (left === right) return true;
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
    const leftSrc = typeof left.imageSrc === 'string' ? left.imageSrc : '';
    const rightSrc = typeof right.imageSrc === 'string' ? right.imageSrc : '';
    const ignoreSrc = String(left.imageId || '') === String(right.imageId || '') && !leftSrc.startsWith('data:') && !rightSrc.startsWith('data:');
    return objectsEqual(left, right, ignoreSrc ? 'imageSrc' : '');
}

/** 计算两个项目快照之间的最小增量 ops（对应后端 PATCH /api/projects/:id/ops）。 */
export function computeProjectDiffOps(baseSnapshot, currentSnapshot) {
    const base = baseSnapshot || {};
    const current = currentSnapshot || {};
    const ops = [];

    const meta = {};
    if (String(base.name || '') !== String(current.name || '')) meta.name = current.name ?? '';
    if (String(base.scene || '') !== String(current.scene || '')) meta.scene = current.scene ?? '';
    if (String(base.aspectRatio || '') !== String(current.aspectRatio || '')) meta.aspectRatio = current.aspectRatio ?? '';
    if (Object.keys(meta).length > 0) ops.push({ type: 'update-meta', ...meta });

    const baseShots = normalizeShots(base);
    const currentShots = normalizeShots(current);
    const baseById = new Map();
    for (let i = 0; i < baseShots.length; i += 1) {
        const id = normalizeCardId(baseShots[i].cardId);
        if (id && !baseById.has(id)) baseById.set(id, baseShots[i]);
    }
    const currentById = new Map();
    const currentIds = new Array(currentShots.length);
    for (let i = 0; i < currentShots.length; i += 1) {
        const id = normalizeCardId(currentShots[i].cardId);
        currentIds[i] = id;
        if (id && !currentById.has(id)) currentById.set(id, currentShots[i]);
    }

    const deletedCardIds = [];
    const baseRetained = [];
    for (const id of baseById.keys()) {
        if (currentById.has(id)) baseRetained.push(id);
        else deletedCardIds.push(id);
    }
    if (deletedCardIds.length > 0) ops.push({ type: 'delete-items', cardIds: deletedCardIds });

    for (let index = 0; index < currentShots.length; index += 1) {
        const id = currentIds[index];
        if (!id) continue;
        const item = currentShots[index], baseItem = baseById.get(id);
        if (!baseItem) {
            let afterCardId = '', beforeCardId = '';
            for (let c = index - 1; c >= 0; c -= 1) if (currentIds[c]) { afterCardId = currentIds[c]; break; }
            for (let c = index + 1; c < currentIds.length; c += 1) if (currentIds[c] && baseById.has(currentIds[c])) { beforeCardId = currentIds[c]; break; }
            ops.push({ type: 'upsert-item', item: { ...item }, afterCardId, beforeCardId, insertIndex: index });
        } else if (!itemsEqual(baseItem, item)) {
            ops.push({ type: 'upsert-item', item: { ...item } });
        }
    }

    let retainedCursor = 0, orderChanged = false;
    const orderedCardIds = [];
    for (let i = 0; i < currentIds.length; i += 1) {
        const id = currentIds[i];
        if (!id) continue;
        orderedCardIds.push(id);
        if (baseById.has(id)) {
            if (baseRetained[retainedCursor] !== id) orderChanged = true;
            retainedCursor += 1;
        }
    }
    if (orderChanged && retainedCursor === baseRetained.length) ops.push({ type: 'reorder-items', orderedCardIds });
    if (base.rundown !== current.rundown && !deepEqual(base.rundown ?? null, current.rundown ?? null)) {
        ops.push({ type: 'update-rundown', rundown: current.rundown ?? { version: 1, days: [] } });
    }
    return ops;
}

const draftKey = (projectId) => `${DRAFT_KEY_PREFIX}${projectId}`;

export function saveOfflineOpsDraft(projectId, ops) {
    try {
        if (!projectId || !Array.isArray(ops) || ops.length === 0) return false;
        localStorage.setItem(draftKey(projectId), JSON.stringify({ ops, savedAt: Date.now() }));
        return true;
    } catch { return false; }
}

export function loadOfflineOpsDraft(projectId) {
    try {
        const raw = projectId ? localStorage.getItem(draftKey(projectId)) : '';
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        const ops = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.ops) ? parsed.ops : null);
        return ops && ops.length > 0 ? ops : null;
    } catch { return null; }
}

export function clearOfflineOpsDraft(projectId) {
    try { if (projectId) localStorage.removeItem(draftKey(projectId)); } catch { /* ignore */ }
}

export async function sendOps(projectId, ops, { apiRequest, clientId } = {}) {
    if (typeof apiRequest !== 'function') throw new Error('sendOps requires apiRequest');
    if (!projectId || !clientId) throw new Error('sendOps requires projectId and clientId');
    const list = Array.isArray(ops) ? ops : [];
    const sendBatch = (batch) => apiRequest(`/api/projects/${projectId}/ops`, { method: 'PATCH', body: JSON.stringify({ clientId, ops: batch }) });
    if (list.length <= OPS_BATCH_LIMIT) return sendBatch(list);
    let lastResult = null;
    for (let i = 0; i < list.length; i += OPS_BATCH_LIMIT) lastResult = await sendBatch(list.slice(i, i + OPS_BATCH_LIMIT));
    return lastResult;
}

export function createCollabClient(options = {}) {
    const { apiRequest, clientId, mode = '', onInit, onCollaborators, onLocks, onProjectUpdated, onConnectionStateChange } = options;
    if (typeof apiRequest !== 'function') throw new Error('createCollabClient requires apiRequest');

    let projectId = null, source = null, reconnectTimer = null, heartbeatTimer = null;
    let reconnectAttempt = 0, manuallyClosed = false, connectionState = 'idle', streamPaused = false, generation = 0;
    const heldLocks = new Set();
    const lockOpSeq = new Map();
    const lockIntent = new Map();

    const resetLockTracking = () => { generation += 1; lockOpSeq.clear(); lockIntent.clear(); };
    const bumpSeq = (k) => { const n = (lockOpSeq.get(k) || 0) + 1; lockOpSeq.set(k, n); return n; };
    const safe = (cb, payload) => { if (typeof cb === 'function') try { cb(payload); } catch (e) { console.error('collab callback error:', e); } };
    const emitState = (next, info = {}) => { connectionState = next; if (typeof onConnectionStateChange === 'function') try { onConnectionStateChange(next, info); } catch (e) { console.error('collab state callback error:', e); } };
    const withMine = (lock) => ({ ...lock, isMine: Boolean(lock && lock.clientId && lock.clientId === clientId) });
    const clearReconnect = () => { if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; } };
    const closeSource = () => { if (source) { try { source.close(); } catch { /* ignore */ } source = null; } };
    const stopHeartbeat = () => { if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; } };

    function reconcileHeldLocks(itemLocks) {
        heldLocks.clear();
        for (const lock of (Array.isArray(itemLocks) ? itemLocks : [])) {
            if (lock && lock.clientId === clientId && lock.itemKey) heldLocks.add(lock.itemKey);
        }
    }

    function startHeartbeat() {
        stopHeartbeat();
        heartbeatTimer = setInterval(() => {
            if (!projectId || heldLocks.size === 0) return;
            apiRequest(`/api/projects/${projectId}/item-locks`, { method: 'PATCH', body: JSON.stringify({ clientId, itemKeys: Array.from(heldLocks) }) }).catch(() => {});
        }, LOCK_HEARTBEAT_MS);
        heartbeatTimer.unref?.();
    }

    function handleInit(raw) {
        reconnectAttempt = 0;
        const data = raw && typeof raw === 'object' ? raw : {};
        const itemLocks = Array.isArray(data.itemLocks) ? data.itemLocks.map(withMine) : [];
        reconcileHeldLocks(itemLocks);
        safe(onInit, data);
        safe(onCollaborators, Array.isArray(data.collaborators) ? data.collaborators : []);
        safe(onLocks, itemLocks);
        startHeartbeat();
        emitState('connected', { canResubmitDraft: true, version: data.version });
    }

    function openStream() {
        if (!projectId || manuallyClosed || streamPaused) return;
        closeSource();
        let es;
        try {
            const modeSuffix = mode === 'delta' ? '&mode=delta' : '';
            es = new EventSource(`/api/projects/${projectId}/events?clientId=${encodeURIComponent(clientId)}${modeSuffix}`);
        } catch { scheduleReconnect(); return; }
        source = es;
        emitState(reconnectAttempt > 0 ? 'reconnecting' : 'connecting', { attempt: reconnectAttempt });

        const onFrame = (name, fn) => es.addEventListener(name, (ev) => { if (source !== es) return; try { fn(JSON.parse(ev.data)); } catch { /* ignore */ } });
        onFrame('init', handleInit);
        onFrame('collaborators', (d) => safe(onCollaborators, Array.isArray(d?.collaborators) ? d.collaborators : []));
        onFrame('locks', (d) => { const itemLocks = (Array.isArray(d?.itemLocks) ? d.itemLocks : []).map(withMine); reconcileHeldLocks(itemLocks); safe(onLocks, itemLocks); });
        onFrame('project-updated', (d) => safe(onProjectUpdated, d));
        es.onerror = () => { if (source === es && !manuallyClosed && !streamPaused) { closeSource(); scheduleReconnect(); } };
    }

    function scheduleReconnect() {
        if (!projectId || manuallyClosed || streamPaused || reconnectTimer) return;
        const delay = Math.min(RECONNECT_BASE_MS * Math.pow(2, reconnectAttempt), RECONNECT_MAX_MS);
        reconnectAttempt += 1;
        emitState('reconnecting', { attempt: reconnectAttempt, delay });
        reconnectTimer = setTimeout(() => { reconnectTimer = null; openStream(); }, delay);
    }

    function releaseLockKeepalive(pid, itemKey = '') {
        if (!pid) return;
        try {
            apiRequest(`/api/projects/${pid}/item-locks`, { method: 'DELETE', body: JSON.stringify({ itemKey, clientId }), keepalive: true }).catch(() => {});
        } catch { /* ignore */ }
    }

    function connect(nextProjectId) {
        if (!nextProjectId) return;
        resetLockTracking();
        if (projectId && projectId !== nextProjectId) {
            if (heldLocks.size > 0) releaseLockKeepalive(projectId);
            heldLocks.clear();
        }
        manuallyClosed = false; streamPaused = false; projectId = nextProjectId; reconnectAttempt = 0;
        clearReconnect();
        openStream();
    }

    function disconnect() {
        resetLockTracking();
        manuallyClosed = true; streamPaused = false;
        clearReconnect(); stopHeartbeat();
        if (projectId && heldLocks.size > 0) releaseLockKeepalive(projectId);
        closeSource();
        heldLocks.clear();
        projectId = null;
        emitState('closed', {});
    }

    async function claimLock(itemKey, { force = false } = {}) {
        const pid = projectId;
        if (!pid || !itemKey) return { ok: false, lock: null };
        if (!force && heldLocks.has(itemKey)) return { ok: true, lock: { itemKey, isMine: true }, skipped: true };
        const gen = generation, seq = bumpSeq(itemKey);
        lockIntent.set(itemKey, 'claim');
        try {
            const result = await apiRequest(`/api/projects/${pid}/item-locks`, { method: 'POST', body: JSON.stringify({ itemKey, clientId, force: Boolean(force) }) });
            if (gen !== generation || projectId !== pid || lockOpSeq.get(itemKey) !== seq) {
                if (gen !== generation || projectId !== pid || lockIntent.get(itemKey) !== 'claim') releaseLockKeepalive(pid, itemKey);
                return { ok: false, stale: true, lock: null };
            }
            heldLocks.add(itemKey);
            return { ok: true, lock: result?.lock || null, itemLocks: result?.itemLocks || null };
        } catch (error) {
            if (error?.status === 423) return { ok: false, lock: error.details || null, code: error.code || 'item_locked' };
            return { ok: false, lock: null, error };
        }
    }

    async function releaseLock(itemKey = '', { keepalive = false } = {}) {
        const pid = projectId;
        if (!pid) return { ok: false };
        if (!itemKey && heldLocks.size === 0) return { ok: true, itemLocks: null };
        const gen = generation;
        let seq = 0;
        if (itemKey) {
            seq = bumpSeq(itemKey);
            lockIntent.set(itemKey, 'release');
            heldLocks.delete(itemKey);
        } else {
            for (const key of lockOpSeq.keys()) { bumpSeq(key); lockIntent.set(key, 'release'); }
            for (const key of heldLocks) { if (!lockOpSeq.has(key)) bumpSeq(key); lockIntent.set(key, 'release'); }
            heldLocks.clear();
        }
        try {
            const result = await apiRequest(`/api/projects/${pid}/item-locks`, { method: 'DELETE', body: JSON.stringify({ itemKey: itemKey || '', clientId }), keepalive: Boolean(keepalive) });
            if (gen === generation && projectId === pid) {
                if (itemKey) { if (lockOpSeq.get(itemKey) === seq) heldLocks.delete(itemKey); }
                else for (const k of Array.from(heldLocks)) if (lockIntent.get(k) === 'release') heldLocks.delete(k);
            }
            return { ok: true, itemLocks: result?.itemLocks || null };
        } catch (error) { return { ok: false, error }; }
    }

    return {
        connect, disconnect,
        pauseStream: () => { streamPaused = true; clearReconnect(); stopHeartbeat(); closeSource(); },
        resumeStream: () => { if (streamPaused) { streamPaused = false; openStream(); } },
        claimLock, releaseLock,
        sendOps: (targetProjectId, ops) => sendOps(targetProjectId || projectId, ops, { apiRequest, clientId }),
        getState: () => connectionState,
        getHeldLocks: () => Array.from(heldLocks)
    };
}
