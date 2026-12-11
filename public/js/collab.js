// 多人协同编辑前端引擎（阶段二）
// 纯 ES 模块，零外部依赖：负责增量 diff、离线草稿、SSE 实时通道与单卡占位锁。

const CARD_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const DRAFT_KEY_PREFIX = 'storyboard_collab_draft_';

function normalizeCardId(value) {
    const id = typeof value === 'string' ? value.trim() : '';
    return CARD_ID_PATTERN.test(id) ? id : '';
}

// 稳定序列化：递归按 key 排序，避免对象字段顺序不同造成“假差异”。
function stableStringify(value) {
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value === undefined ? null : value);
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => stableStringify(item)).join(',')}]`;
    }
    const keys = Object.keys(value).sort();
    const parts = keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`);
    return `{${parts.join(',')}}`;
}

function normalizeShots(snapshot) {
    return Array.isArray(snapshot?.shots)
        ? snapshot.shots.filter((item) => item && typeof item === 'object' && !Array.isArray(item))
        : [];
}

// 判断两张卡内容是否等价。图片 id 相同且当前图片不是 data: 内联数据时，
// 忽略 imageSrc 的差异（服务端回填的是 URL，本地可能是空串），避免无意义重复提交。
function itemsEqual(left, right) {
    const a = { ...left };
    const b = { ...right };
    const sameImageId = String(left?.imageId || '') === String(right?.imageId || '');
    if (sameImageId && typeof right?.imageSrc === 'string' && !right.imageSrc.startsWith('data:')) {
        delete a.imageSrc;
        delete b.imageSrc;
    }
    return stableStringify(a) === stableStringify(b);
}

/**
 * 计算两个项目快照之间的最小增量 ops（对应后端 PATCH /api/projects/:id/ops）。
 * 快照结构：{ name, scene, aspectRatio, shots, rundown }
 * 返回空数组表示没有任何变化。
 */
export function computeProjectDiffOps(baseSnapshot, currentSnapshot) {
    const base = baseSnapshot || {};
    const current = currentSnapshot || {};
    const ops = [];

    // —— meta ——
    const meta = {};
    if (String(base.name || '') !== String(current.name || '')) meta.name = current.name ?? '';
    if (String(base.scene || '') !== String(current.scene || '')) meta.scene = current.scene ?? '';
    if (String(base.aspectRatio || '') !== String(current.aspectRatio || '')) meta.aspectRatio = current.aspectRatio ?? '';
    if (Object.keys(meta).length > 0) {
        ops.push({ type: 'update-meta', ...meta });
    }

    // —— shots ——
    const baseShots = normalizeShots(base);
    const currentShots = normalizeShots(current);
    const baseById = new Map();
    baseShots.forEach((item) => {
        const id = normalizeCardId(item.cardId);
        if (id && !baseById.has(id)) baseById.set(id, item);
    });
    const currentById = new Map();
    currentShots.forEach((item) => {
        const id = normalizeCardId(item.cardId);
        if (id && !currentById.has(id)) currentById.set(id, item);
    });

    // 删除：基线里存在、当前已不存在
    const deletedCardIds = [];
    baseById.forEach((_item, id) => {
        if (!currentById.has(id)) deletedCardIds.push(id);
    });
    if (deletedCardIds.length > 0) {
        ops.push({ type: 'delete-items', cardIds: deletedCardIds });
    }

    // 新增 / 修改：按当前顺序处理，保证插入锚点已就位
    currentShots.forEach((item, index) => {
        const id = normalizeCardId(item.cardId);
        if (!id) return;
        if (!baseById.has(id)) {
            // 新增：用当前顺序里紧邻的前驱/后继作为锚点。由于按当前顺序依次提交，
            // 前驱（哪怕也是本轮新增）在服务端应用该 op 时已经存在。
            let afterCardId = '';
            for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
                const prevId = normalizeCardId(currentShots[cursor]?.cardId);
                if (prevId) { afterCardId = prevId; break; }
            }
            let beforeCardId = '';
            for (let cursor = index + 1; cursor < currentShots.length; cursor += 1) {
                const nextId = normalizeCardId(currentShots[cursor]?.cardId);
                if (nextId) { beforeCardId = nextId; break; }
            }
            ops.push({
                type: 'upsert-item',
                item: { ...item },
                afterCardId,
                beforeCardId,
                insertIndex: index
            });
            return;
        }
        // 修改：仅内容变化时才提交
        if (!itemsEqual(baseById.get(id), item)) {
            ops.push({ type: 'upsert-item', item: { ...item } });
        }
    });

    // 排序：只看“保留项”的相对顺序是否变化，避免新增/删除引起的假排序
    const baseRetained = baseShots
        .map((item) => normalizeCardId(item.cardId))
        .filter((id) => id && currentById.has(id));
    const currentRetained = currentShots
        .map((item) => normalizeCardId(item.cardId))
        .filter((id) => id && baseById.has(id));
    const orderChanged = baseRetained.length === currentRetained.length
        && baseRetained.some((id, index) => id !== currentRetained[index]);
    if (orderChanged) {
        const orderedCardIds = currentShots
            .map((item) => normalizeCardId(item.cardId))
            .filter(Boolean);
        ops.push({ type: 'reorder-items', orderedCardIds });
    }

    // —— rundown ——
    if (stableStringify(base.rundown ?? null) !== stableStringify(current.rundown ?? null)) {
        ops.push({ type: 'update-rundown', rundown: current.rundown ?? { version: 1, days: [] } });
    }

    return ops;
}

// =========================================================
// 离线草稿（localStorage）
// =========================================================

function draftKey(projectId) {
    return `${DRAFT_KEY_PREFIX}${projectId}`;
}

export function saveOfflineOpsDraft(projectId, ops) {
    try {
        if (!projectId || !Array.isArray(ops) || ops.length === 0) return false;
        localStorage.setItem(draftKey(projectId), JSON.stringify({ ops, savedAt: Date.now() }));
        return true;
    } catch {
        // 容量超限 / 隐私模式等异常下安全降级，不崩溃
        return false;
    }
}

export function loadOfflineOpsDraft(projectId) {
    try {
        if (!projectId) return null;
        const raw = localStorage.getItem(draftKey(projectId));
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        const ops = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.ops) ? parsed.ops : null);
        return ops && ops.length > 0 ? ops : null;
    } catch {
        return null;
    }
}

export function clearOfflineOpsDraft(projectId) {
    try {
        if (!projectId) return;
        localStorage.removeItem(draftKey(projectId));
    } catch {
        // ignore
    }
}

// =========================================================
// 增量提交（PATCH /api/projects/:id/ops）
// =========================================================

export async function sendOps(projectId, ops, { apiRequest, clientId } = {}) {
    if (typeof apiRequest !== 'function') {
        throw new Error('sendOps requires apiRequest');
    }
    if (!projectId || !clientId) {
        throw new Error('sendOps requires projectId and clientId');
    }
    return apiRequest(`/api/projects/${projectId}/ops`, {
        method: 'PATCH',
        body: JSON.stringify({ clientId, ops: Array.isArray(ops) ? ops : [] })
    });
}

// =========================================================
// 协同客户端：SSE + 单卡锁
// =========================================================

const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 10000;
const LOCK_HEARTBEAT_MS = 10000;

export function createCollabClient(options = {}) {
    const {
        apiRequest,
        clientId,
        onInit,
        onCollaborators,
        onLocks,
        onProjectUpdated,
        onConnectionStateChange
    } = options;
    if (typeof apiRequest !== 'function') {
        throw new Error('createCollabClient requires apiRequest');
    }

    let projectId = null;
    let source = null;
    let reconnectTimer = null;
    let heartbeatTimer = null;
    let reconnectAttempt = 0;
    let manuallyClosed = false;
    let connectionState = 'idle';
    let streamPaused = false;
    const heldLocks = new Set();

    function safe(callback, payload) {
        if (typeof callback !== 'function') return;
        try { callback(payload); } catch (error) { console.error('collab callback error:', error); }
    }

    function emitState(next, info = {}) {
        connectionState = next;
        if (typeof onConnectionStateChange !== 'function') return;
        try {
            onConnectionStateChange(next, info);
        } catch (error) {
            console.error('collab state callback error:', error);
        }
    }

    function withMine(lock) {
        return { ...lock, isMine: Boolean(lock && lock.clientId && lock.clientId === clientId) };
    }

    function reconcileHeldLocks(itemLocks) {
        const mine = new Set();
        (Array.isArray(itemLocks) ? itemLocks : []).forEach((lock) => {
            if (lock && lock.clientId === clientId && lock.itemKey) mine.add(lock.itemKey);
        });
        heldLocks.clear();
        mine.forEach((key) => heldLocks.add(key));
    }

    function closeSource() {
        if (source) {
            try { source.close(); } catch { /* ignore */ }
            source = null;
        }
    }

    function stopHeartbeat() {
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        heartbeatTimer = null;
    }

    function startHeartbeat() {
        stopHeartbeat();
        heartbeatTimer = setInterval(() => {
            const pid = projectId;
            if (!pid || heldLocks.size === 0) return;
            apiRequest(`/api/projects/${pid}/item-locks`, {
                method: 'PATCH',
                body: JSON.stringify({ clientId, itemKeys: Array.from(heldLocks) })
            }).catch(() => { /* 下一轮再续期 */ });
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
            es = new EventSource(`/api/projects/${projectId}/events?clientId=${encodeURIComponent(clientId)}`);
        } catch {
            scheduleReconnect();
            return;
        }
        source = es;
        emitState(reconnectAttempt > 0 ? 'reconnecting' : 'connecting', { attempt: reconnectAttempt });

        es.addEventListener('init', (event) => {
            try { handleInit(JSON.parse(event.data)); } catch { /* ignore malformed frame */ }
        });
        es.addEventListener('collaborators', (event) => {
            try {
                const data = JSON.parse(event.data);
                safe(onCollaborators, Array.isArray(data?.collaborators) ? data.collaborators : []);
            } catch { /* ignore */ }
        });
        es.addEventListener('locks', (event) => {
            try {
                const data = JSON.parse(event.data);
                const itemLocks = (Array.isArray(data?.itemLocks) ? data.itemLocks : []).map(withMine);
                reconcileHeldLocks(itemLocks);
                safe(onLocks, itemLocks);
            } catch { /* ignore */ }
        });
        es.addEventListener('project-updated', (event) => {
            try { safe(onProjectUpdated, JSON.parse(event.data)); } catch { /* ignore */ }
        });
        es.onerror = () => {
            if (manuallyClosed || streamPaused) return;
            closeSource();
            scheduleReconnect();
        };
    }

    function scheduleReconnect() {
        if (!projectId || manuallyClosed || streamPaused || reconnectTimer) return;
        const delay = Math.min(RECONNECT_BASE_MS * Math.pow(2, reconnectAttempt), RECONNECT_MAX_MS);
        reconnectAttempt += 1;
        emitState('reconnecting', { attempt: reconnectAttempt, delay });
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            openStream();
        }, delay);
    }

    // 暂停实时通道（例如导出 PDF 期间）：只关连接、停心跳与重连，
    // 不清 projectId、不释放已持有的锁，也不发出 closed 状态。
    function pauseStream() {
        streamPaused = true;
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        stopHeartbeat();
        closeSource();
    }

    function resumeStream() {
        if (!streamPaused) return;
        streamPaused = false;
        openStream();
    }

    function releaseAllKeepalive(pid) {
        if (!pid) return;
        try {
            apiRequest(`/api/projects/${pid}/item-locks`, {
                method: 'DELETE',
                body: JSON.stringify({ itemKey: '', clientId }),
                keepalive: true
            }).catch(() => { /* 页面关闭时尽力而为 */ });
        } catch {
            // ignore
        }
    }

    function connect(nextProjectId) {
        if (!nextProjectId) return;
        const previousProjectId = projectId;
        if (previousProjectId && previousProjectId !== nextProjectId) {
            // 切换项目前，先尽力释放旧项目的锁
            if (heldLocks.size > 0) releaseAllKeepalive(previousProjectId);
            heldLocks.clear();
        }
        manuallyClosed = false;
        streamPaused = false;
        projectId = nextProjectId;
        reconnectAttempt = 0;
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        openStream();
    }

    function disconnect() {
        manuallyClosed = true;
        streamPaused = false;
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        stopHeartbeat();
        const pid = projectId;
        if (pid && heldLocks.size > 0) releaseAllKeepalive(pid);
        closeSource();
        heldLocks.clear();
        projectId = null;
        emitState('closed', {});
    }

    async function claimLock(itemKey, { force = false } = {}) {
        const pid = projectId;
        if (!pid || !itemKey) return { ok: false, lock: null };
        if (!force && heldLocks.has(itemKey)) {
            return { ok: true, lock: { itemKey, isMine: true }, skipped: true };
        }
        try {
            const result = await apiRequest(`/api/projects/${pid}/item-locks`, {
                method: 'POST',
                body: JSON.stringify({ itemKey, clientId, force: Boolean(force) })
            });
            heldLocks.add(itemKey);
            return { ok: true, lock: result?.lock || null, itemLocks: result?.itemLocks || null };
        } catch (error) {
            if (error && error.status === 423) {
                return { ok: false, lock: error.details || null, code: error.code || 'item_locked' };
            }
            return { ok: false, lock: null, error };
        }
    }

    async function releaseLock(itemKey = '', { keepalive = false } = {}) {
        const pid = projectId;
        if (!pid) return { ok: false };
        if (!itemKey && heldLocks.size === 0) return { ok: true, itemLocks: null };
        try {
            const result = await apiRequest(`/api/projects/${pid}/item-locks`, {
                method: 'DELETE',
                body: JSON.stringify({ itemKey: itemKey || '', clientId }),
                keepalive: Boolean(keepalive)
            });
            if (itemKey) heldLocks.delete(itemKey);
            else heldLocks.clear();
            return { ok: true, itemLocks: result?.itemLocks || null };
        } catch (error) {
            return { ok: false, error };
        }
    }

    function sendOpsForClient(targetProjectId, ops) {
        return sendOps(targetProjectId || projectId, ops, { apiRequest, clientId });
    }

    return {
        connect,
        disconnect,
        pauseStream,
        resumeStream,
        claimLock,
        releaseLock,
        sendOps: sendOpsForClient,
        getState: () => connectionState,
        getHeldLocks: () => Array.from(heldLocks)
    };
}
