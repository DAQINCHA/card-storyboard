import { ApiError, apiRequest } from './js/api.js';
import { bootstrapAccess, createAvatarElement } from './js/auth.js';
import { openSharingDialog } from './js/sharing.js';
import {
    DEFAULT_SCENE_HEADER_COLOR,
    DEFAULT_TEXT_COLOR_TOKEN,
    TEXT_COLOR_OPTIONS,
    buildPresetSceneColorRows,
    isLightSceneHeaderColor,
    normalizeSceneHeaderColor
} from './js/color-utils.js';
import {
    cleanupEditableFieldMarkup,
    getEditableFieldHtml,
    getEditablePlainText,
    insertPlainTextIntoEditableField,
    isEditableShotField,
    setEditableFieldContent
} from './js/editable-utils.js';
import {
    buildPrintImageUrlMap,
    compressUploadImageToDataUrl,
    copyImageSrcToClipboard,
    waitForImagesDecoded
} from './js/image-utils.js';
import {
    perfMeasureAsync,
    perfMeasureSync,
    perfNow,
    perfRecord,
    perfState
} from './js/perf.js';
import {
    PROJECT_STORAGE_KEY,
    VIEW_STORAGE_KEY,
    normalizeProjectId,
    resolveRouteFromHistoryState,
    resolveRouteFromLocation,
    syncBrowserHistory
} from './js/router.js';
import { createRundownController } from './js/rundown.js';
import { createProjectHistory } from './js/history.js';
import {
    cacheImageSourceToRecovery,
    createImageRecoveryCache
} from './js/image-recovery-cache.js';
import {
    clearOfflineOpsDraft,
    computeProjectDiffOps,
    createCollabClient,
    loadOfflineOpsDraft,
    saveOfflineOpsDraft
} from './js/collab.js';

const ACCESS_ROLE_LABELS = Object.freeze({
    anonymous: '只读',
    viewer: '只读',
    owner: '所有者',
    editor: '可编辑',
    admin: '管理员'
});

const SHOT_SIZE_OPTIONS = Object.freeze(['大特写', '特写', '近景', '中景', '全景', '远景']);
const CAMERA_MOVEMENT_OPTIONS = Object.freeze([
    '固定', '推进', '拉远', '摇', '移', '前进跟', '后退跟', '环绕', '长镜头'
]);

document.addEventListener('DOMContentLoaded', async () => {
    const copyrightYear = document.getElementById('copyright-year');
    if (copyrightYear) {
        const currentYear = String(new Date().getFullYear());
        copyrightYear.textContent = currentYear;
        copyrightYear.dateTime = currentYear;
    }

    const accessContext = await bootstrapAccess();
    if (!accessContext) {
        document.documentElement.classList.remove('preload-view-home', 'preload-view-editor');
        return;
    }
    const isShareMode = accessContext.mode === 'share';

    // —— 移动查看模式（<= 768px）：只读、不抢编辑锁 ——
    const MOBILE_VIEW_QUERY = '(max-width: 768px)';
    const mobileViewMedia = typeof window.matchMedia === 'function'
        ? window.matchMedia(MOBILE_VIEW_QUERY)
        : null;
    let isMobileView = Boolean(mobileViewMedia && mobileViewMedia.matches);
    const appUser = accessContext.user || null;
    const homeView = document.getElementById('home-view');
    const editorView = document.getElementById('editor-view');
    const rundownView = document.getElementById('rundown-view');
    const rundownPrintRoot = document.getElementById('rundown-print-root');
    const projectsGrid = document.getElementById('projects-grid');
    const projectSortSelect = document.getElementById('project-sort');
    const projectSearchInput = document.getElementById('project-search');
    const projectCardTemplate = document.getElementById('project-card-template');

    const storyboardGrid = document.getElementById('storyboard-grid');
    const addShotBtn = document.getElementById('add-shot-btn');
    const template = document.getElementById('shot-template');
    const addDropdownToggle = document.getElementById('add-dropdown-toggle');
    const addDropdownMenu = document.getElementById('add-dropdown-menu');
    const exportPdfBtn = document.getElementById('export-pdf-btn');
    const exportDropdownToggle = document.getElementById('export-dropdown-toggle');
    const exportDropdownMenu = document.getElementById('export-dropdown-menu');
    const openRundownBtn = document.getElementById('open-rundown-btn');
    const multiSelectToggleBtn = document.getElementById('multi-select-toggle-btn');
    const backToHomeBtn = document.getElementById('back-to-home-btn');
    const undoBtn = document.getElementById('undo-btn');
    const redoBtn = document.getElementById('redo-btn');
    const aspectRatioSelect = document.getElementById('aspect-ratio-select');
    const projectAccessBadge = document.getElementById('project-access-badge');
    const projectTotalDuration = document.getElementById('project-total-duration');
    const manageSharingBtn = document.getElementById('manage-sharing-btn');
    const editLockBanner = document.getElementById('edit-lock-banner');
    const mobileProjectBar = document.querySelector('.mobile-project-bar');
    const mobileBackToHomeBtn = document.getElementById('mobile-back-to-home-btn');
    const mobileProjectTitle = document.getElementById('mobile-project-title');
    const mobileSceneJumpBtn = document.getElementById('mobile-scene-jump-btn');
    const mobileTotalDuration = document.getElementById('mobile-total-duration');
    const mobileOpenRundownBtn = document.getElementById('mobile-open-rundown-btn');
    const homeHeader = document.querySelector('.home-header');
    const mobileHomeSearchBtn = document.getElementById('mobile-home-search-btn');
    const mobileHomeSearchCancelBtn = document.getElementById('mobile-home-search-cancel-btn');
    const appContainer = document.querySelector('.app-container');
    const projectHeader = document.querySelector('.project-header');
    const headerTextInputs = projectHeader ? projectHeader.querySelectorAll('.flex-1 .header-input') : [];
    const projectInput = headerTextInputs[0] || null;
    const sceneInput = headerTextInputs[1] || null;
    if (sceneInput) {
        sceneInput.readOnly = true;
        sceneInput.placeholder = '自动关联当前场标题';
        sceneInput.setAttribute('aria-label', '当前场标题（自动）');
    }

    const printPages = document.createElement('div');
    printPages.id = 'print-pages';
    printPages.className = 'print-pages';
    document.body.appendChild(printPages);

    const multiSelectPanel = document.createElement('div');
    multiSelectPanel.className = 'multi-select-float-panel';
    multiSelectPanel.setAttribute('aria-hidden', 'true');
    const multiSelectGroupBtn = document.createElement('button');
    multiSelectGroupBtn.type = 'button';
    multiSelectGroupBtn.className = 'multi-select-action-btn group';
    multiSelectGroupBtn.textContent = '编组';
    const multiSelectUngroupBtn = document.createElement('button');
    multiSelectUngroupBtn.type = 'button';
    multiSelectUngroupBtn.className = 'multi-select-action-btn';
    multiSelectUngroupBtn.textContent = '取消编组';
    const multiSelectGroupDivider = document.createElement('div');
    multiSelectGroupDivider.className = 'multi-select-divider';
    const multiSelectDeleteBtn = document.createElement('button');
    multiSelectDeleteBtn.type = 'button';
    multiSelectDeleteBtn.className = 'multi-select-action-btn danger';
    multiSelectDeleteBtn.textContent = '批量删除所选镜头';
    const multiSelectDivider = document.createElement('div');
    multiSelectDivider.className = 'multi-select-divider';
    const multiSelectMoveTitle = document.createElement('div');
    multiSelectMoveTitle.className = 'multi-select-move-title';
    multiSelectMoveTitle.textContent = '批量移动到其他场';
    const multiSelectMoveList = document.createElement('div');
    multiSelectMoveList.className = 'multi-select-move-list';
    multiSelectPanel.appendChild(multiSelectGroupBtn);
    multiSelectPanel.appendChild(multiSelectUngroupBtn);
    multiSelectPanel.appendChild(multiSelectGroupDivider);
    multiSelectPanel.appendChild(multiSelectDeleteBtn);
    multiSelectPanel.appendChild(multiSelectDivider);
    multiSelectPanel.appendChild(multiSelectMoveTitle);
    multiSelectPanel.appendChild(multiSelectMoveList);
    document.body.appendChild(multiSelectPanel);
    const textColorPalette = document.createElement('div');
    textColorPalette.className = 'text-color-floating-palette';
    textColorPalette.setAttribute('aria-hidden', 'true');
    document.body.appendChild(textColorPalette);
    const clipboardToast = document.createElement('div');
    clipboardToast.className = 'clipboard-toast';
    clipboardToast.setAttribute('aria-live', 'polite');
    clipboardToast.setAttribute('aria-atomic', 'true');
    document.body.appendChild(clipboardToast);

    // —— 全屏大图灯箱（分镜页与 Rundown 页共用，只读/手机端点击图片触发） ——
    const shotLightbox = document.createElement('div');
    shotLightbox.id = 'shot-lightbox';
    shotLightbox.className = 'shot-lightbox';
    shotLightbox.setAttribute('aria-hidden', 'true');
    shotLightbox.innerHTML = `
        <div class="shot-lightbox-topbar">
            <span class="shot-lightbox-shot-label"></span>
            <span class="shot-lightbox-counter"></span>
            <button type="button" class="shot-lightbox-close" aria-label="关闭大图">&times;</button>
        </div>
        <div class="shot-lightbox-stage">
            <button type="button" class="shot-lightbox-nav prev" aria-label="上一张">&lsaquo;</button>
            <img class="shot-lightbox-image" src="" alt="参考图大图">
            <button type="button" class="shot-lightbox-nav next" aria-label="下一张">&rsaquo;</button>
        </div>
        <div class="shot-lightbox-infobar">
            <div class="shot-lightbox-tags"></div>
            <div class="shot-lightbox-text"></div>
            <div class="shot-lightbox-text is-note"></div>
        </div>
    `;
    document.body.appendChild(shotLightbox);
    const lightboxLabel = shotLightbox.querySelector('.shot-lightbox-shot-label');
    const lightboxCounter = shotLightbox.querySelector('.shot-lightbox-counter');
    const lightboxImage = shotLightbox.querySelector('.shot-lightbox-image');
    const lightboxTags = shotLightbox.querySelector('.shot-lightbox-tags');
    const lightboxText = shotLightbox.querySelector('.shot-lightbox-text');
    const lightboxNote = shotLightbox.querySelector('.shot-lightbox-text.is-note');
    const lightboxPrevBtn = shotLightbox.querySelector('.shot-lightbox-nav.prev');
    const lightboxNextBtn = shotLightbox.querySelector('.shot-lightbox-nav.next');
    let lightboxItems = [];
    let lightboxIndex = 0;

    // —— 场次快速跳转底部抽屉（仅手机端） ——
    const sceneSheetBackdrop = document.createElement('div');
    sceneSheetBackdrop.id = 'mobile-scene-sheet';
    sceneSheetBackdrop.className = 'mobile-scene-sheet-backdrop';
    sceneSheetBackdrop.hidden = true;
    sceneSheetBackdrop.innerHTML = `
        <div class="mobile-scene-sheet" role="dialog" aria-modal="true" aria-label="场次快速跳转">
            <div class="mobile-scene-sheet-header">
                <h2>跳转到场次</h2>
                <button type="button" class="mobile-scene-sheet-close" aria-label="关闭">&times;</button>
            </div>
            <div class="mobile-scene-sheet-list"></div>
        </div>
    `;
    document.body.appendChild(sceneSheetBackdrop);
    const sceneSheetList = sceneSheetBackdrop.querySelector('.mobile-scene-sheet-list');

    let projectsCache = [];
    let currentProjectId = null;
    let currentProject = null;
    let currentRundown = { version: 1, days: [] };
    let currentProjectVersion = null;
    let currentCapabilities = {};
    let editLeaseToken = '';
    let editLockHeartbeatTimer = null;
    let editLockHeartbeatPromise = null;
    let projectPresenceHeartbeatTimer = null;
    let projectPresenceHeartbeatPromise = null;
    let adminPresenceRefreshPromise = null;
    let editorReadOnly = true;
    let saveConflictActive = false;
    let shotCount = 0;
    let isPrintLayoutReady = false;
    let activePrintBlobRevoker = null;
    let isPreparingPrint = false;
    let collabPausedForPrint = false;
    let hoveredImageUploadContext = null;
    let isRestoringState = false;
    let saveTimer = null;
    let hasUnsavedChanges = false;
    let pendingSavePromise = null;
    let saveStatusState = 'saved';
    let saveStatusElement = null;
    let takeoverNoticeShown = false;
    let searchTimer = null;
    const PRELOAD_HOME_CLASS = 'preload-view-home';
    const PRELOAD_EDITOR_CLASS = 'preload-view-editor';
    const DEFAULT_NEW_PROJECT_SHOT_COUNT = 5;
    const EDIT_LOCK_HEARTBEAT_MS = 3000;
    const PROJECT_PRESENCE_ID = typeof globalThis.crypto?.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-presence`;
    const ADMIN_PROJECT_GROUPS_KEY = 'storyboard:admin-project-groups-collapsed';
    const PINNED_PROJECTS_KEY = `storyboard:pinned-project-ids:${appUser?.id || 'anonymous'}`;
    const PRESET_SCENE_COLOR_ROWS = buildPresetSceneColorRows();
    let pinnedProjectIds = loadPinnedProjectIds();
    let sceneDividerTriggerEl = null;
    let draggingSceneContext = null;
    let pendingHeaderSyncRaf = null;
    let pendingSceneHeaderSyncRaf = null;
    let pendingShotGroupFrameRaf = null;
    let pendingCardInsertRaf = null;
    let cardInsertLayer = null;
    let storyboardSortable = null;
    let isMultiSelectMode = false;
    let hoveredShotUnitId = '';
    let selectedShotCards = new Set();
    let lastMultiSelectPointer = null;
    let previousDocumentTitleBeforePrint = null;
    let activeTextColorRange = null;
    let activeTextColorField = null;
    let lastTextColorPointer = null;
    let clipboardToastHideTimer = null;
    const IS_APPLE_PLATFORM = /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || '');
    const UNDO_SHORTCUT_LABEL = IS_APPLE_PLATFORM ? '⌘Z' : 'Ctrl+Z';
    const REDO_SHORTCUT_LABEL = IS_APPLE_PLATFORM ? '⇧⌘Z' : 'Ctrl+Shift+Z';
    const imageRecoveryCache = createImageRecoveryCache();
    const knownServerImageIds = new Set();
    const pendingImageCachePromises = new Set();
    const pendingDeletionTasks = new Set();
    let historyInputTimer = null;
    let pendingHistoryInputMeta = null;
    let editorCardKeySequence = 0;

    // —— 多人协同编辑状态（阶段二） ——
    let collabClient = null;
    let collabConnectionState = 'idle';
    let lastSyncedSnapshot = null;
    let activeCollaborators = [];
    let currentProjectItemLocks = [];
    let remoteItemLocks = new Map();
    let offlineDraftPending = false;
    let activeLockItemKey = '';
    let focusReleaseTimer = null;
    let metaReleaseTimer = null;
    let orderLockHeld = false;
    let rundownLockHeld = false;
    let lockBlockedItemKeys = new Set();

    const projectHistory = createProjectHistory({
        maxDepth: 50,
        mergeWindowMs: 650,
        onChange: () => updateHistoryButtons()
    });

    const rundownController = createRundownController({
        view: rundownView,
        printRoot: rundownPrintRoot,
        onBack: () => returnToStoryboardFromRundown(),
        onUndo: () => performUndo(),
        onRedo: () => performRedo(),
        onCommitInput: () => sealHistoryInput(),
        onPreviewImages: (items, startIndex) => openShotLightbox(items, startIndex),
        onBeforePrint: () => pauseCollabForPrint(),
        onAfterPrint: () => resumeCollabAfterPrint(),
        onChange: (nextRundown, meta = {}) => {
            currentRundown = nextRundown;
            claimRundownLock();
            recordHistoryCheckpoint(meta.label || '修改拍摄计划', {
                view: 'rundown',
                mergeKey: meta.mergeKey || null,
                immediate: meta.immediate !== false && !meta.mergeKey
            });
            scheduleSaveState();
        }
    });

    function loadCollapsedAdminGroups() {
        try {
            const value = JSON.parse(localStorage.getItem(ADMIN_PROJECT_GROUPS_KEY) || '{}');
            return value && typeof value === 'object' ? value : {};
        } catch {
            return {};
        }
    }

    function saveCollapsedAdminGroups(groups) {
        try { localStorage.setItem(ADMIN_PROJECT_GROUPS_KEY, JSON.stringify(groups)); } catch {}
    }

    // 根据左侧空白区能否容纳完整单行内容，动态切换胶囊模式，确保状态文字永不换行。
    function syncEditLockCompactMode() {
        if (!editLockBanner) return;
        if (editLockBanner.classList.contains('hidden')) {
            editLockBanner.classList.remove('is-compact-pill');
            return;
        }
        if (editLockBanner.dataset.tone === 'conflict') {
            editLockBanner.classList.remove('is-compact-pill');
            return;
        }
        const rootStyles = getComputedStyle(document.documentElement);
        const desktopContentWidth = parseFloat(rootStyles.getPropertyValue('--desktop-content-width')) || 1505;
        const availableWidth = Math.floor((window.innerWidth - desktopContentWidth) / 2 - 28);
        if (availableWidth <= 0) {
            editLockBanner.classList.add('is-compact-pill');
            return;
        }
        const main = editLockBanner.querySelector('.edit-lock-main');
        if (!main) {
            editLockBanner.classList.remove('is-compact-pill');
            return;
        }
        // 同步无闪烁测量：临时恢复完整单行布局，按自然宽度展开。
        editLockBanner.classList.remove('is-compact-pill');
        editLockBanner.classList.add('is-measuring');
        const cs = getComputedStyle(editLockBanner);
        const horizontalChrome = Math.ceil(
            parseFloat(cs.paddingLeft) +
            parseFloat(cs.paddingRight) +
            parseFloat(cs.borderLeftWidth) +
            parseFloat(cs.borderRightWidth)
        );
        const requiredWidth = main.scrollWidth + horizontalChrome;
        editLockBanner.classList.remove('is-measuring');
        const shouldCompact = requiredWidth > Math.min(420, availableWidth);
        editLockBanner.classList.toggle('is-compact-pill', shouldCompact);
    }

    let pendingEditLockCompactRaf = 0;
    window.addEventListener('resize', () => {
        if (pendingEditLockCompactRaf) return;
        pendingEditLockCompactRaf = requestAnimationFrame(() => {
            pendingEditLockCompactRaf = 0;
            syncEditLockCompactMode();
        });
    });

    function renderSaveStatus() {
        if (!saveStatusElement) return;
        const displayState = saveStatusState === 'error'
            ? 'error'
            : (saveStatusState === 'saved' ? 'saved' : 'saving');
        const labels = {
            saved: '已保存',
            saving: '保存中…',
            error: '保存失败'
        };
        saveStatusElement.dataset.state = displayState;
        saveStatusElement.querySelector('.save-status-label').textContent = labels[displayState];
        saveStatusElement.classList.remove('hidden');
        if (editLockBanner?.dataset.tone === 'editing') editLockBanner.dataset.saveState = displayState;
        syncEditLockCompactMode();
    }

    function setSaveStatusState(state) {
        saveStatusState = state;
        renderSaveStatus();
        rundownController.setSaveState(state);
    }

    function setLockBanner(message = '', options = {}) {
        if (!editLockBanner) return;
        editLockBanner.innerHTML = '';
        editLockBanner.classList.remove('is-multi-collab');
        saveStatusElement = null;
        const hasContent = Boolean(message || options.stateText);
        editLockBanner.classList.toggle('hidden', !hasContent);
        editLockBanner.classList.toggle('has-save-status', Boolean(hasContent && options.showSaveStatus));
        editLockBanner.classList.toggle('has-readonly-status', Boolean(hasContent && options.showReadonlyStatus));
        const hasActions = Boolean(hasContent && (options.force || options.reload || options.saveCopy));
        editLockBanner.classList.toggle('has-actions', hasActions);
        editLockBanner.classList.toggle('has-editor', Boolean(hasContent && options.editor));
        if (!hasContent) {
            delete editLockBanner.dataset.tone;
            delete editLockBanner.dataset.saveState;
            editLockBanner.removeAttribute('title');
            syncEditLockCompactMode();
            return;
        }
        let tone = 'readonly';
        if (options.tone) {
            tone = options.tone;
        } else if (options.reload || options.saveCopy) {
            tone = 'conflict';
        } else if (options.force) {
            tone = 'locked';
        } else if (options.showSaveStatus) {
            tone = 'editing';
        }
        editLockBanner.dataset.tone = tone;

        const main = document.createElement('div');
        main.className = 'edit-lock-main';
        if (options.editor) {
            main.appendChild(createAvatarElement({
                name: options.editor.name || '',
                username: options.editor.username || '',
                avatarUrl: options.editor.avatarUrl || '',
                className: 'edit-lock-avatar'
            }));
        }
        const text = document.createElement('span');
        text.className = 'edit-lock-message';
        if (options.stateText) {
            if (options.editor?.name) {
                const nameSpan = document.createElement('span');
                nameSpan.className = 'edit-lock-name';
                nameSpan.textContent = options.editor.name;
                text.appendChild(nameSpan);
            }
            const stateSpan = document.createElement('span');
            stateSpan.className = 'edit-lock-state';
            stateSpan.textContent = options.stateText;
            text.appendChild(stateSpan);
            if (options.detailText) {
                const detailSpan = document.createElement('span');
                detailSpan.className = 'edit-lock-detail';
                detailSpan.textContent = options.detailText;
                text.appendChild(detailSpan);
            }
        } else {
            text.textContent = message;
        }
        main.appendChild(text);
        if (options.showSaveStatus) {
            const status = document.createElement('span');
            status.className = 'save-status-indicator';
            status.setAttribute('role', 'status');
            status.setAttribute('aria-live', 'polite');
            const dot = document.createElement('span');
            dot.className = 'save-status-dot';
            dot.setAttribute('aria-hidden', 'true');
            const label = document.createElement('span');
            label.className = 'save-status-label';
            label.textContent = '已保存';
            status.append(dot, label);
            saveStatusElement = status;
            main.appendChild(status);
            renderSaveStatus();
        } else if (options.showReadonlyStatus) {
            const status = document.createElement('span');
            status.className = 'save-status-indicator';
            status.dataset.state = 'readonly';
            status.setAttribute('role', 'status');
            status.setAttribute('aria-live', 'polite');
            const dot = document.createElement('span');
            dot.className = 'save-status-dot';
            dot.setAttribute('aria-hidden', 'true');
            const label = document.createElement('span');
            label.className = 'save-status-label';
            label.textContent = '只读';
            status.append(dot, label);
            main.appendChild(status);
        }
        editLockBanner.appendChild(main);

        const actions = hasActions ? document.createElement('div') : null;
        if (actions) actions.className = 'edit-lock-actions';
        if (options.force) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'secondary-btn compact-btn';
            button.textContent = '强制接管';
            button.addEventListener('click', () => acquireCurrentProjectLock(true));
            (actions || editLockBanner).appendChild(button);
        }
        if (options.reload) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'secondary-btn compact-btn';
            button.textContent = '重新载入服务器版本';
            button.addEventListener('click', () => openProject(currentProjectId, { flushSave: false, replaceHistory: true }));
            (actions || editLockBanner).appendChild(button);
        }
        if (options.saveCopy) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'secondary-btn compact-btn';
            button.textContent = '将本地内容另存为副本';
            button.addEventListener('click', saveLocalStateAsCopy);
            (actions || editLockBanner).appendChild(button);
        }
        if (actions) editLockBanner.appendChild(actions);
        let collabPopover = null;
        if (options.editor && tone !== 'conflict') {
            collabPopover = createCollabPopover([{
                userId: options.showSaveStatus ? accessContext?.user?.id : null,
                displayName: options.editor.name,
                username: options.editor.username,
                avatarUrl: options.editor.avatarUrl,
                canEdit: !options.showReadonlyStatus
            }]);
            editLockBanner.appendChild(collabPopover);
        }
        if (collabPopover) {
            editLockBanner.removeAttribute('title');
        } else {
            const titleParts = [];
            if (options.stateText) {
                if (options.editor?.name) titleParts.push(options.editor.name);
                titleParts.push(options.stateText);
                if (options.detailText) titleParts.push(options.detailText);
                if (options.showReadonlyStatus) titleParts.push('（只读）');
            }
            editLockBanner.title = titleParts.length ? titleParts.join('') : message;
        }
        if (tone === 'editing') editLockBanner.dataset.saveState = saveStatusState;
        syncEditLockCompactMode();
    }

    window.addEventListener('storyboard-avatar-updated', (event) => {
        const user = accessContext?.user;
        if (!user) return;
        const detail = event.detail || {};
        if (Number(detail.userId) !== Number(user.id)) return;
        user.avatarUrl = detail.avatarUrl || '';
        if (editLockBanner
            && !editLockBanner.classList.contains('hidden')
            && editLockBanner.dataset.tone === 'editing') {
            const selfName = user.displayName || user.username || '';
            setLockBanner('', {
                showSaveStatus: true,
                editor: { name: selfName, username: user.username || '', avatarUrl: user.avatarUrl || '' },
                stateText: '正在编辑'
            });
        }
    });

    function showTakeoverNotice(error) {
        if (error?.code !== 'edit_lock_lost') return '';
        const holder = error.details?.displayName || error.details?.username;
        if (!holder) return '';
        const holderLabel = error.details?.isMine ? `${holder}（另一个标签页）` : holder;
        if (!takeoverNoticeShown) {
            takeoverNoticeShown = true;
            const backdrop = document.createElement('div');
            backdrop.className = 'takeover-alert-backdrop';
            const dialog = document.createElement('section');
            dialog.className = 'takeover-alert-dialog';
            dialog.setAttribute('role', 'alertdialog');
            dialog.setAttribute('aria-modal', 'true');
            dialog.setAttribute('aria-labelledby', 'takeover-alert-title');

            const icon = document.createElement('div');
            icon.className = 'takeover-alert-icon';
            icon.setAttribute('aria-hidden', 'true');
            icon.textContent = '!';
            const title = document.createElement('h2');
            title.id = 'takeover-alert-title';
            title.textContent = '编辑已被接管';
            const message = document.createElement('p');
            message.className = 'takeover-alert-message';
            message.textContent = `项目编辑权已被“${holderLabel}”接管。`;
            const detail = document.createElement('p');
            detail.className = 'takeover-alert-detail';
            detail.textContent = hasUnsavedChanges
                ? '当前页面已切换为只读，本地仍有尚未保存的修改。请另存为副本，或确认后重新载入服务器版本。'
                : '当前页面已切换为只读，后续修改不会自动保存。';
            const actions = document.createElement('div');
            actions.className = 'takeover-alert-actions';
            const acknowledge = document.createElement('button');
            acknowledge.type = 'button';
            acknowledge.className = 'primary-btn';
            acknowledge.textContent = '知道了';
            acknowledge.addEventListener('click', () => backdrop.remove());
            if (hasUnsavedChanges && currentCapabilities.canDuplicate) {
                const saveCopy = document.createElement('button');
                saveCopy.type = 'button';
                saveCopy.className = 'secondary-btn';
                saveCopy.textContent = '将本地内容另存为副本';
                saveCopy.addEventListener('click', () => {
                    backdrop.remove();
                    saveLocalStateAsCopy();
                });
                actions.appendChild(saveCopy);
            }
            actions.appendChild(acknowledge);
            dialog.append(icon, title, message, detail, actions);
            backdrop.appendChild(dialog);
            document.body.appendChild(backdrop);
            window.setTimeout(() => acknowledge.focus(), 0);
        }
        return holderLabel;
    }

    function applyEditorAccess() {
        // 手机查看模式强制只读：不依赖锁状态，不弹键盘、不触发上传
        // 桌面端：有编辑权限即可编辑，不再依赖整本 editLeaseToken（改为单卡占位锁）
        const canEdit = Boolean(!isMobileView && currentCapabilities.canEdit && !isShareMode && !saveConflictActive);
        editorReadOnly = !canEdit;
        if (editorReadOnly && isMultiSelectMode) {
            setMultiSelectMode(false);
        }
        editorView.classList.toggle('is-readonly', editorReadOnly);
        rundownController.setReadOnly(editorReadOnly);
        if (projectInput) projectInput.readOnly = editorReadOnly;
        if (aspectRatioSelect) aspectRatioSelect.disabled = editorReadOnly;
        [addShotBtn, addDropdownToggle, multiSelectToggleBtn].forEach((button) => { if (button) button.disabled = editorReadOnly; });
        storyboardGrid.querySelectorAll('.rich-text-input, .scene-divider-label-text').forEach((field) => {
            field.setAttribute('contenteditable', canEdit ? 'true' : 'false');
            field.setAttribute('aria-readonly', editorReadOnly ? 'true' : 'false');
        });
        storyboardGrid.querySelectorAll('input, button, select').forEach((control) => { control.disabled = editorReadOnly; });
        if (storyboardSortable) storyboardSortable.option('disabled', editorReadOnly || isMultiSelectMode);
        if (projectAccessBadge) {
            const accessRole = String(currentProject?.accessRole || '').toLowerCase();
            projectAccessBadge.textContent = ACCESS_ROLE_LABELS[accessRole] || accessRole;
            projectAccessBadge.dataset.role = accessRole;
            projectAccessBadge.classList.toggle('hidden', !accessRole);
            if (projectHeader) {
                if (accessRole) projectHeader.dataset.accessRole = accessRole;
                else delete projectHeader.dataset.accessRole;
            }
        }
        if (manageSharingBtn) manageSharingBtn.classList.toggle('hidden', !currentCapabilities.canManageMembers);
        updateHistoryButtons();
        applyRemoteItemLocksToDom();
    }

    // =========================================================
    // 移动查看模式（<= 768px）辅助逻辑
    // =========================================================

    function applyMobileViewClass() {
        document.documentElement.classList.toggle('is-mobile-view', isMobileView);
    }

    function syncMobileSceneJump() {
        if (!mobileSceneJumpBtn) return;
        const segments = getSceneSegments();
        if (segments.length === 0) {
            mobileSceneJumpBtn.hidden = true;
            return;
        }
        // 仅有一个默认场次且无自定义场名时隐藏该胶囊
        if (segments.length === 1) {
            const single = segments[0];
            const hasCustomName = Boolean(
                single.divider
                && normalizeSceneDividerLabel(single.divider.querySelector('.scene-divider-label-text')?.textContent || '')
            );
            if (!hasCustomName) {
                mobileSceneJumpBtn.hidden = true;
                return;
            }
        }
        const activeLabel = sceneInput?.value || getSceneSegmentDisplayLabel(segments[0]);
        mobileSceneJumpBtn.hidden = false;
        mobileSceneJumpBtn.dataset.jumpable = segments.length >= 2 ? 'true' : 'false';
        if (mobileSceneJumpBtn.textContent !== activeLabel) {
            mobileSceneJumpBtn.textContent = activeLabel;
        }
    }

    function syncMobileProjectBar() {
        if (!mobileProjectBar) return;
        if (mobileProjectTitle) {
            const name = (projectInput ? projectInput.value : '').trim();
            mobileProjectTitle.textContent = name || '未命名项目';
        }
        syncMobileSceneJump();
        if (mobileTotalDuration && projectTotalDuration) {
            const match = /总时长\s+(.+)$/.exec(projectTotalDuration.textContent || '');
            const value = match ? match[1] : '0s';
            const hasScenePill = Boolean(mobileSceneJumpBtn && !mobileSceneJumpBtn.hidden);
            mobileTotalDuration.textContent = hasScenePill ? `· ${value}` : `总时长 ${value}`;
            mobileTotalDuration.hidden = false;
        }
    }

    function buildSceneSheetItems(segments) {
        sceneSheetList.innerHTML = '';
        const currentSegment = resolveCurrentSceneSegment(segments);
        segments.forEach((segment) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'mobile-scene-sheet-item';
            if (currentSegment && segment.index === currentSegment.index) {
                button.classList.add('is-current');
            }
            const label = document.createElement('span');
            label.className = 'mobile-scene-sheet-label';
            label.textContent = getSceneSegmentDisplayLabel(segment);
            const count = document.createElement('span');
            count.className = 'mobile-scene-sheet-count';
            count.textContent = `${segment.cards.length}镜 · ${formatShotDurationNumber(sumSceneCardsDuration(segment.cards))}s`;
            button.append(label, count);
            button.addEventListener('click', () => {
                if (segment.divider && segment.divider.dataset.collapsed === 'true') {
                    applySceneDividerCollapsedState(segment.divider, false, false);
                }
                const target = getSceneSegmentStartElement(segment);
                closeMobileSceneSheet();
                requestAnimationFrame(() => {
                    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                });
            });
            sceneSheetList.appendChild(button);
        });
    }

    function openMobileSceneSheet() {
        if (!isMobileView) return;
        const segments = getSceneSegments();
        if (segments.length === 0) return;
        buildSceneSheetItems(segments);
        sceneSheetBackdrop.hidden = false;
        document.body.style.overflow = 'hidden';
    }

    function closeMobileSceneSheet() {
        if (sceneSheetBackdrop.hidden) return;
        sceneSheetBackdrop.hidden = true;
        if (!shotLightbox.classList.contains('is-open')) {
            document.body.style.overflow = '';
        }
    }

    sceneSheetBackdrop.addEventListener('click', (event) => {
        if (event.target === sceneSheetBackdrop) closeMobileSceneSheet();
    });
    sceneSheetBackdrop.querySelector('.mobile-scene-sheet-close')?.addEventListener('click', closeMobileSceneSheet);

    // =========================================================
    // 全屏大图灯箱
    // =========================================================

    function buildLightboxItemFromCard(card, sceneLabel = '') {
        const shotNumber = card.querySelector('.shot-index')?.textContent?.trim() || '';
        const timeInput = card.querySelector('.shot-time-input');
        const duration = (timeInput?.value || '').trim();
        const sizeSelect = card.querySelector('.shot-size-select');
        const moveSelect = card.querySelector('.camera-movement-select');
        const checkedRadio = card.querySelector('.shot-camera-move input[type="radio"]:checked');
        const tags = [];
        if (sceneLabel) tags.push(sceneLabel);
        if (checkedRadio?.value) tags.push(toChineseMoveLabel(checkedRadio.value));
        if (sizeSelect?.value) tags.push(sizeSelect.value);
        if (moveSelect?.value) tags.push(moveSelect.value);
        if (card.querySelector('.vfx-checkbox input[type="checkbox"]')?.checked) tags.push('VFX');
        if (duration) tags.push(`${duration}s`);
        const actionField = card.querySelector('.text-action');
        const dialogueField = card.querySelector('.text-dialogue');
        return {
            src: card.querySelector('.shot-image-preview')?.src || '',
            shotNumber,
            tags,
            action: getEditablePlainText(actionField).trim(),
            note: getEditablePlainText(dialogueField).trim()
        };
    }

    function collectEditorLightboxItems() {
        // 用场次分段计算每张卡真实所属场次，而不是当前视口的 sceneInput
        const segments = getSceneSegments();
        const items = [];
        storyboardGrid.querySelectorAll('.shot-card').forEach((card) => {
            const preview = card.querySelector('.shot-image-preview');
            if (!preview || preview.style.display === 'none' || !preview.src) return;
            const sceneIndex = getSceneIndexForCard(card, segments);
            const sceneLabel = sceneIndex >= 0 ? getSceneSegmentDisplayLabel(segments[sceneIndex]) : '';
            items.push({ ...buildLightboxItemFromCard(card, sceneLabel), src: preview.src, card });
        });
        return items;
    }

    function renderShotLightbox() {
        const item = lightboxItems[lightboxIndex];
        if (!item) return;
        if (lightboxImage.src !== item.src) lightboxImage.src = item.src;
        lightboxLabel.textContent = item.shotNumber ? `SHOT #${item.shotNumber}` : '参考图';
        lightboxCounter.textContent = lightboxItems.length > 1
            ? `${lightboxIndex + 1} / ${lightboxItems.length}`
            : '';
        lightboxTags.innerHTML = '';
        (item.tags || []).forEach((tag) => {
            const tagEl = document.createElement('span');
            tagEl.className = 'shot-lightbox-tag';
            tagEl.textContent = tag;
            lightboxTags.appendChild(tagEl);
        });
        lightboxText.textContent = item.action || '';
        lightboxText.style.display = item.action ? '' : 'none';
        lightboxNote.textContent = item.note || '';
        lightboxNote.style.display = item.note ? '' : 'none';
        lightboxPrevBtn.disabled = lightboxIndex <= 0;
        lightboxNextBtn.disabled = lightboxIndex >= lightboxItems.length - 1;
        shotLightbox.classList.remove('is-clean');
    }

    function openShotLightbox(items, startIndex = 0) {
        if (!Array.isArray(items) || items.length === 0) return;
        lightboxItems = items;
        lightboxIndex = Math.min(Math.max(Number(startIndex) || 0, 0), items.length - 1);
        renderShotLightbox();
        shotLightbox.classList.add('is-open');
        shotLightbox.setAttribute('aria-hidden', 'false');
        document.body.style.overflow = 'hidden';
    }

    function closeShotLightbox() {
        if (!shotLightbox.classList.contains('is-open')) return;
        shotLightbox.classList.remove('is-open');
        shotLightbox.classList.remove('is-clean');
        shotLightbox.setAttribute('aria-hidden', 'true');
        lightboxImage.src = '';
        lightboxItems = [];
        if (sceneSheetBackdrop.hidden) {
            document.body.style.overflow = '';
        }
    }

    function stepShotLightbox(delta) {
        const nextIndex = lightboxIndex + delta;
        if (nextIndex < 0 || nextIndex >= lightboxItems.length) return;
        lightboxIndex = nextIndex;
        renderShotLightbox();
    }

    shotLightbox.querySelector('.shot-lightbox-close')?.addEventListener('click', closeShotLightbox);
    lightboxPrevBtn.addEventListener('click', () => stepShotLightbox(-1));
    lightboxNextBtn.addEventListener('click', () => stepShotLightbox(1));
    lightboxImage.addEventListener('click', () => {
        shotLightbox.classList.toggle('is-clean');
    });

    let lightboxTouchStart = null;
    shotLightbox.addEventListener('touchstart', (event) => {
        if (event.touches.length !== 1) return;
        const touch = event.touches[0];
        lightboxTouchStart = { x: touch.clientX, y: touch.clientY };
    }, { passive: true });
    shotLightbox.addEventListener('touchend', (event) => {
        if (!lightboxTouchStart || event.changedTouches.length !== 1) return;
        const touch = event.changedTouches[0];
        const dx = touch.clientX - lightboxTouchStart.x;
        const dy = touch.clientY - lightboxTouchStart.y;
        lightboxTouchStart = null;
        if (Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.4) {
            stepShotLightbox(dx < 0 ? 1 : -1);
        }
    }, { passive: true });

    // =========================================================
    // 移动端顶栏按钮 & 断点切换
    // =========================================================

    mobileBackToHomeBtn?.addEventListener('click', () => {
        if (isShareMode) return;
        navigateToHome().catch((error) => {
            console.error('Navigate home failed:', error);
            alert('返回主页失败，请稍后重试。');
        });
    });

    // 主页手机端可折叠搜索框
    function setMobileHomeSearchOpen(open) {
        if (!homeHeader) return;
        homeHeader.classList.toggle('is-mobile-search-open', open);
        if (open) {
            projectSearchInput?.focus();
        } else if (projectSearchInput && projectSearchInput.value) {
            projectSearchInput.value = '';
            refreshProjects();
        }
    }

    mobileHomeSearchBtn?.addEventListener('click', () => setMobileHomeSearchOpen(true));
    mobileHomeSearchCancelBtn?.addEventListener('click', () => setMobileHomeSearchOpen(false));

    mobileOpenRundownBtn?.addEventListener('click', () => {
        openRundownView().catch((error) => {
            console.error('Open rundown failed:', error);
            window.alert(error.message || '打开 Rundown 失败。');
        });
    });

    mobileSceneJumpBtn?.addEventListener('click', () => {
        if (mobileSceneJumpBtn.dataset.jumpable !== 'true') return;
        openMobileSceneSheet();
    });

    async function handleMobileViewChange() {
        const wasMobileView = isMobileView;
        isMobileView = Boolean(mobileViewMedia && mobileViewMedia.matches);
        if (wasMobileView === isMobileView) return;
        applyMobileViewClass();
        setMultiSelectMode(false);
        closeAllColorPalettes();
        hideTextColorPalette();
        addDropdownMenu.classList.remove('show');
        exportDropdownMenu.classList.remove('show');
        exportDropdownToggle.setAttribute('aria-expanded', 'false');

        if (isMobileView) {
            // 切入手机态：先把未保存内容落库，再释放单卡锁，避免手机端占锁
            if (currentProjectId && !isShareMode) {
                try {
                    await flushPendingSave();
                } catch (error) {
                    console.warn('Flush save before mobile switch failed:', error);
                }
                activeLockItemKey = '';
                if (collabClient) {
                    try { await collabClient.releaseLock(''); } catch { /* ignore */ }
                }
            }
        }

        if (!isMobileView) {
            // 切回桌面态：收起手机端搜索展开态
            homeHeader?.classList.remove('is-mobile-search-open');
        }

        applyEditorAccess();
        scheduleSyncProjectHeaderWidth(true);
        scheduleSyncSceneHeaderInputByViewport();
        scheduleSyncShotGroupFrames();
        syncMobileProjectBar();
    }

    if (mobileViewMedia) {
        const addMediaListener = (handler) => {
            if (typeof mobileViewMedia.addEventListener === 'function') {
                mobileViewMedia.addEventListener('change', handler);
            } else if (typeof mobileViewMedia.addListener === 'function') {
                mobileViewMedia.addListener(handler);
            }
        };
        addMediaListener(() => { void handleMobileViewChange(); });
    }
    applyMobileViewClass();

    function stopLockHeartbeat() {
        if (editLockHeartbeatTimer) clearInterval(editLockHeartbeatTimer);
        editLockHeartbeatTimer = null;
        editLockHeartbeatPromise = null;
    }

    async function heartbeatCurrentProjectLock() {
        if (editLockHeartbeatPromise) {
            return editLockHeartbeatPromise;
        }
        if (!editLeaseToken || !currentProjectId || isShareMode) {
            return false;
        }

        const projectId = currentProjectId;
        const lease = editLeaseToken;
        const heartbeatPromise = (async () => {
            try {
                await apiRequest(`/api/projects/${projectId}/lock`, {
                    method: 'PATCH', headers: { 'X-Edit-Lease': lease }
                });
                return currentProjectId === projectId && editLeaseToken === lease;
            } catch (error) {
                if (currentProjectId !== projectId || editLeaseToken !== lease) {
                    return false;
                }
                if (error.status === 423 || error.status === 404) {
                    const takeoverHolder = showTakeoverNotice(error);
                    editLeaseToken = '';
                    saveConflictActive = true;
                    stopLockHeartbeat();
                    setLockBanner(
                        takeoverHolder
                            ? `编辑权已被 ${takeoverHolder} 接管，本地内容不会继续自动保存。`
                            : '编辑权已失效，本地内容不会继续自动保存。',
                        {
                            reload: true,
                            saveCopy: hasUnsavedChanges,
                            editor: error.details
                                ? { name: takeoverHolder, username: error.details.username || '', avatarUrl: error.details.avatarUrl || '' }
                                : null
                        }
                    );
                    applyEditorAccess();
                }
                return false;
            }
        })();

        editLockHeartbeatPromise = heartbeatPromise;
        try {
            return await heartbeatPromise;
        } finally {
            if (editLockHeartbeatPromise === heartbeatPromise) {
                editLockHeartbeatPromise = null;
            }
        }
    }

    function startLockHeartbeat() {
        stopLockHeartbeat();
        if (!editLeaseToken || !currentProjectId) return;
        editLockHeartbeatTimer = setInterval(() => {
            heartbeatCurrentProjectLock();
        }, EDIT_LOCK_HEARTBEAT_MS);
    }

    async function releaseCurrentLock() {
        stopLockHeartbeat();
        const projectId = currentProjectId;
        const lease = editLeaseToken;
        editLeaseToken = '';
        if (!projectId || !lease || isShareMode) return;
        try {
            await apiRequest(`/api/projects/${projectId}/lock`, {
                method: 'DELETE', headers: { 'X-Edit-Lease': lease }, keepalive: true
            });
        } catch {
            // The lease will expire automatically.
        }
    }

    function stopProjectPresenceHeartbeat() {
        if (projectPresenceHeartbeatTimer) clearInterval(projectPresenceHeartbeatTimer);
        projectPresenceHeartbeatTimer = null;
        projectPresenceHeartbeatPromise = null;
    }

    async function heartbeatProjectPresence() {
        if (projectPresenceHeartbeatPromise || !currentProjectId || isShareMode) return false;
        const projectId = currentProjectId;
        projectPresenceHeartbeatPromise = apiRequest(`/api/projects/${projectId}/presence`, {
            method: 'PATCH', headers: { 'X-Project-Presence': PROJECT_PRESENCE_ID }
        })
            .then(() => true)
            .catch(() => false)
            .finally(() => { projectPresenceHeartbeatPromise = null; });
        return projectPresenceHeartbeatPromise;
    }

    async function releaseProjectPresence() {
        stopProjectPresenceHeartbeat();
        const projectId = currentProjectId;
        if (!projectId || isShareMode) return;
        try {
            await apiRequest(`/api/projects/${projectId}/presence`, {
                method: 'DELETE', headers: { 'X-Project-Presence': PROJECT_PRESENCE_ID }, keepalive: true
            });
        } catch {
            // The presence will expire automatically.
        }
    }

    async function startProjectPresence() {
        if (!currentProjectId || isShareMode) return;
        stopProjectPresenceHeartbeat();
        try {
            await apiRequest(`/api/projects/${currentProjectId}/presence`, {
                method: 'POST', headers: { 'X-Project-Presence': PROJECT_PRESENCE_ID }
            });
            projectPresenceHeartbeatTimer = setInterval(() => { heartbeatProjectPresence(); }, 10000);
        } catch (error) {
            console.warn('Project presence unavailable:', error);
        }
    }

    async function acquireCurrentProjectLock(force = false) {
        if (!currentProjectId || !currentCapabilities.canEdit || isShareMode) return false;
        try {
            const lock = await apiRequest(`/api/projects/${currentProjectId}/lock`, {
                method: 'POST', body: JSON.stringify({ force })
            });
            editLeaseToken = lock.leaseToken;
            currentProjectVersion = lock.version;
            saveConflictActive = false;
            takeoverNoticeShown = false;
            setSaveStatusState(hasUnsavedChanges ? 'unsaved' : 'saved');
            const selfName = accessContext.user?.displayName || accessContext.user?.username || '';
            setLockBanner('', {
                showSaveStatus: true,
                editor: {
                    name: selfName,
                    username: accessContext.user?.username || '',
                    avatarUrl: accessContext.user?.avatarUrl || ''
                },
                stateText: '正在编辑'
            });
            applyEditorAccess();
            startLockHeartbeat();
            return true;
        } catch (error) {
            editLeaseToken = '';
            const holder = error.details?.displayName || error.details?.username || '另一位用户';
            setLockBanner('', {
                force: Boolean(currentCapabilities.canForceLock),
                editor: {
                    name: holder,
                    username: error.details?.username || '',
                    avatarUrl: error.details?.avatarUrl || ''
                },
                stateText: '正在编辑',
                showReadonlyStatus: true
            });
            applyEditorAccess();
            return false;
        }
    }

    async function saveLocalStateAsCopy() {
        if (!currentProjectId || !currentCapabilities.canDuplicate) return;
        const snapshot = buildStateSnapshot();
        try {
            const created = await apiRequest('/api/projects', {
                method: 'POST',
                body: JSON.stringify({ name: `${snapshot.name || '未命名项目'} 冲突副本`, sourceProjectId: currentProjectId })
            });
            const lock = await apiRequest(`/api/projects/${created.id}/lock`, { method: 'POST', body: '{}' });
            const saved = await apiRequest(`/api/projects/${created.id}`, {
                method: 'PUT',
                headers: { 'X-Edit-Lease': lock.leaseToken },
                body: JSON.stringify({ ...snapshot, baseVersion: created.version })
            });
            currentProjectId = saved.id;
            editLeaseToken = lock.leaseToken;
            saveConflictActive = false;
            applyProjectToEditor(saved);
            // 副本已保存：释放整本锁，改走单卡协同
            await releaseCurrentLock();
            teardownCollab();
            lastSyncedSnapshot = cloneSnapshot(saved);
            currentProjectItemLocks = Array.isArray(saved.itemLocks) ? saved.itemLocks : [];
            rebuildRemoteItemLocks();
            ensureCollabClient().connect(saved.id);
            switchToEditor({ syncHistory: true, replaceHistory: false });
            setLockBanner('本地内容已另存为新项目。');
        } catch (error) {
            alert(error.message || '另存为副本失败。');
        }
    }
    function clearPreloadViewClasses() {
        document.documentElement.classList.remove(PRELOAD_HOME_CLASS, PRELOAD_EDITOR_CLASS);
    }
    function switchToHome(options = {}) {
        const { syncHistory = true, replaceHistory = false } = options;
        clearPreloadViewClasses();
        setMultiSelectMode(false);
        homeView.classList.remove('hidden');
        editorView.classList.add('hidden');
        rundownView.classList.add('hidden');
        sessionStorage.setItem(VIEW_STORAGE_KEY, 'home');
        sessionStorage.removeItem(PROJECT_STORAGE_KEY);
        if (syncHistory) {
            syncBrowserHistory({ view: 'home' }, replaceHistory);
        }
    }

    function switchToEditor(options = {}) {
        const { syncHistory = true, replaceHistory = false } = options;
        clearPreloadViewClasses();
        homeView.classList.add('hidden');
        editorView.classList.remove('hidden');
        rundownView.classList.add('hidden');
        sessionStorage.setItem(VIEW_STORAGE_KEY, 'editor');
        if (currentProjectId) {
            sessionStorage.setItem(PROJECT_STORAGE_KEY, String(currentProjectId));
        }
        if (syncHistory && currentProjectId) {
            syncBrowserHistory({ view: 'editor', projectId: currentProjectId }, replaceHistory);
        }
        scheduleSyncProjectHeaderWidth(true);
        scheduleSyncSceneHeaderInputByViewport();
        scheduleSyncShotGroupFrames();
        syncMobileProjectBar();
        updateHistoryButtons();
    }

    function syncShareViewHistory(viewName, replaceHistory = false) {
        if (!isShareMode) return;
        const params = new URLSearchParams(window.location.search);
        if (viewName === 'rundown') params.set('view', 'rundown');
        else params.delete('view');
        const nextUrl = `${window.location.pathname}${params.toString() ? `?${params}` : ''}${window.location.hash}`;
        const method = replaceHistory ? 'replaceState' : 'pushState';
        window.history[method]({ app: 'storyboard-share', view: viewName }, '', nextUrl);
    }

    function switchToRundown(options = {}) {
        const { syncHistory = true, replaceHistory = false } = options;
        clearPreloadViewClasses();
        setMultiSelectMode(false);
        homeView.classList.add('hidden');
        editorView.classList.add('hidden');
        rundownView.classList.remove('hidden');
        sessionStorage.setItem(VIEW_STORAGE_KEY, 'rundown');
        if (syncHistory) {
            if (isShareMode) syncShareViewHistory('rundown', replaceHistory);
            else syncBrowserHistory({ view: 'rundown', projectId: currentProjectId }, replaceHistory);
        }
        updateHistoryButtons();
    }

    async function openRundownView(options = {}) {
        const { syncHistory = true, replaceHistory = false, flushSave = true } = options;
        if (!currentProject) return false;
        flushPendingDeletionTasks();
        flushPendingHistoryInput();
        if (flushSave && !await flushPendingSave()) {
            window.alert('当前分镜尚未保存，暂时无法进入 Rundown。');
            return false;
        }
        const projectForRundown = { ...currentProject, rundown: currentRundown };
        rundownController.open(projectForRundown, { readOnly: editorReadOnly });
        claimRundownLock();
        switchToRundown({ syncHistory, replaceHistory });
        return true;
    }

    function returnToStoryboardFromRundown() {
        flushPendingHistoryInput();
        releaseRundownLock();
        switchToEditor({ syncHistory: !isShareMode, replaceHistory: false });
        if (isShareMode) syncShareViewHistory('editor', false);
    }

    function scheduleSyncProjectHeaderWidth(runDouble = false) {
        if (pendingHeaderSyncRaf) {
            cancelAnimationFrame(pendingHeaderSyncRaf);
        }

        pendingHeaderSyncRaf = requestAnimationFrame(() => {
            pendingHeaderSyncRaf = null;
            syncProjectHeaderWidth();
            if (runDouble) {
                requestAnimationFrame(syncProjectHeaderWidth);
            }
        });
    }

    function syncProjectHeaderWidth() {
        const perfMeta = {
            inEditor: !editorView.classList.contains('hidden'),
            availableWidth: 0,
            itemCount: 0,
            cardCount: 0,
            targetColumns: 0
        };

        perfMeasureSync('syncProjectHeaderWidth', () => {
            if (!projectHeader || !storyboardGrid || editorView.classList.contains('hidden')) {
                return;
            }

            const availableWidth = Math.max(0, storyboardGrid.clientWidth);
            perfMeta.availableWidth = Math.round(availableWidth);
            if (availableWidth > 0) {
                storyboardGrid.style.setProperty('--storyboard-content-width', `${Math.round(availableWidth)}px`);
            } else {
                storyboardGrid.style.removeProperty('--storyboard-content-width');
            }

            projectHeader.style.width = '';
            projectHeader.style.maxWidth = '';
            projectHeader.style.marginLeft = '';
            projectHeader.style.marginRight = '';

            const items = Array.from(storyboardGrid.children).filter((item) => !item.classList.contains('scene-divider-trigger'));
            const allCards = items.filter((item) => item.classList.contains('shot-card'));
            perfMeta.itemCount = items.length;
            perfMeta.cardCount = allCards.length;
            if (allCards.length === 0) {
                storyboardGrid.style.setProperty('--grid-columns', '1');
                return;
            }

            let hasDivider = false;
            let dividerCount = 0;
            let currentSceneCount = 0;
            let maxSceneCount = 0;
            items.forEach((item) => {
                if (item.classList.contains('scene-divider')) {
                    hasDivider = true;
                    dividerCount += 1;
                    maxSceneCount = Math.max(maxSceneCount, currentSceneCount);
                    currentSceneCount = 0;
                    return;
                }
                if (item.classList.contains('shot-card')) {
                    currentSceneCount += 1;
                }
            });
            maxSceneCount = Math.max(maxSceneCount, currentSceneCount);
            const sceneCount = hasDivider ? dividerCount : 1;
            const targetSceneCards = hasDivider ? maxSceneCount : allCards.length;

            const gridComputedStyle = window.getComputedStyle(storyboardGrid);
            const rootComputedStyle = window.getComputedStyle(document.documentElement);
            const gridGap = Number.parseFloat(gridComputedStyle.columnGap) || 20;
            const shotCardWidth = Number.parseFloat(rootComputedStyle.getPropertyValue('--shot-card-width')) || 285;
            const maxColumnsByWidth = Math.max(1, Math.floor((availableWidth + gridGap) / (shotCardWidth + gridGap)));
            // 手机端强制单列铺满，不做多列/居中排版
            const targetColumns = isMobileView ? 1 : Math.max(1, Math.min(targetSceneCards, maxColumnsByWidth));
            perfMeta.targetColumns = targetColumns;
            storyboardGrid.style.setProperty('--grid-columns', String(targetColumns));

            // Center each visible scene within the shared target column width.
            allCards.forEach((card) => {
                card.style.gridColumnStart = '';
            });
            let visibleSceneCards = [];
            const flushVisibleScene = () => {
                if (visibleSceneCards.length === 0) {
                    return;
                }
                const sceneVisibleCount = visibleSceneCards.length;
                const shouldCenterThisScene = sceneCount === 1;
                const startColumn = shouldCenterThisScene && sceneVisibleCount < targetColumns
                    ? Math.floor((targetColumns - sceneVisibleCount) / 2) + 1
                    : 1;
                // 卡片组不再强制挤在同一行：只给这一场的第一张指定起始列，
                // 其余交给网格自动排，排不下就在行尾自然换行，
                // 换行处的连接带由 renderShotGroupFrames 补。
                visibleSceneCards[0].style.gridColumnStart = String(startColumn);
                visibleSceneCards = [];
            };

            items.forEach((item) => {
                if (item.classList.contains('scene-divider')) {
                    flushVisibleScene();
                    return;
                }
                if (!item.classList.contains('shot-card')) {
                    return;
                }
                if (!item.classList.contains('scene-collapsed-hidden')) {
                    visibleSceneCards.push(item);
                }
            });
            flushVisibleScene();
        }, () => perfMeta);
        scheduleSyncShotGroupFrames();
        scheduleSyncCardInsertTriggers();
    }

    function clearTextSelection() {
        const selection = window.getSelection && window.getSelection();
        if (selection && selection.rangeCount > 0) {
            selection.removeAllRanges();
        }
    }

    function closeAllColorPalettes() {
        document.querySelectorAll('.scene-color-palette.show').forEach((palette) => {
            palette.classList.remove('show');
        });
    }

    function hideTextColorPalette() {
        textColorPalette.classList.remove('show');
        textColorPalette.setAttribute('aria-hidden', 'true');
        activeTextColorRange = null;
        activeTextColorField = null;
    }

    function showTextColorPaletteAt(clientX, clientY) {
        const fallbackX = window.innerWidth / 2;
        const fallbackY = window.innerHeight / 2;
        const nextX = Number.isFinite(clientX) ? clientX : (lastTextColorPointer?.x ?? fallbackX);
        const nextY = Number.isFinite(clientY) ? clientY : (lastTextColorPointer?.y ?? fallbackY);
        lastTextColorPointer = { x: nextX, y: nextY };

        textColorPalette.classList.add('show');
        textColorPalette.setAttribute('aria-hidden', 'false');

        const offset = 10;
        const margin = 8;
        const rect = textColorPalette.getBoundingClientRect();
        const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
        const maxTop = Math.max(margin, window.innerHeight - rect.height - margin);
        const left = Math.max(margin, Math.min(nextX + offset, maxLeft));
        const top = Math.max(margin, Math.min(nextY + offset, maxTop));
        textColorPalette.style.left = `${Math.round(left)}px`;
        textColorPalette.style.top = `${Math.round(top)}px`;
    }

    function restoreActiveTextColorSelection() {
        if (!activeTextColorRange || !activeTextColorField || !activeTextColorField.isConnected) {
            return null;
        }

        activeTextColorField.focus();
        const selection = window.getSelection && window.getSelection();
        if (!selection) {
            return null;
        }
        selection.removeAllRanges();
        selection.addRange(activeTextColorRange);
        return selection;
    }

    function cacheActiveTextColorSelection(field, clientX = null, clientY = null) {
        if (!isEditableShotField(field)) {
            hideTextColorPalette();
            return;
        }

        const selection = window.getSelection && window.getSelection();
        if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
            hideTextColorPalette();
            return;
        }

        const range = selection.getRangeAt(0);
        if (!field.contains(range.commonAncestorContainer)) {
            hideTextColorPalette();
            return;
        }

        activeTextColorField = field;
        activeTextColorRange = range.cloneRange();

        const rect = range.getBoundingClientRect();
        const anchorX = Number.isFinite(clientX) ? clientX : (rect.left + (rect.width / 2));
        const anchorY = Number.isFinite(clientY) ? clientY : rect.bottom;
        showTextColorPaletteAt(anchorX, anchorY);
    }

    function resolveDefaultTextColorValue(field) {
        if (field?.classList?.contains('text-dialogue')) {
            return 'var(--primary-color)';
        }
        return 'var(--text-main)';
    }

    function applyColorToActiveSelection(colorValue) {
        if (!colorValue) {
            return;
        }

        const selection = restoreActiveTextColorSelection();
        if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
            hideTextColorPalette();
            return;
        }

        const isDefaultColor = colorValue === DEFAULT_TEXT_COLOR_TOKEN;
        const targetColorValue = isDefaultColor
            ? resolveDefaultTextColorValue(activeTextColorField)
            : colorValue;

        let applied = false;
        if (!isDefaultColor && typeof document.execCommand === 'function') {
            try {
                document.execCommand('styleWithCSS', false, true);
                applied = document.execCommand('foreColor', false, targetColorValue);
            } catch {
                applied = false;
            }
        }

        if (!applied) {
            const range = selection.getRangeAt(0);
            const span = document.createElement('span');
            span.style.color = targetColorValue;
            const extracted = range.extractContents();
            span.appendChild(extracted);
            range.insertNode(span);
        }

        cleanupEditableFieldMarkup(activeTextColorField);
        autoResizeTextarea(activeTextColorField);
        commitEditorChange('更改文字颜色');
        hideTextColorPalette();
    }

    TEXT_COLOR_OPTIONS.forEach((item) => {
        const swatch = document.createElement('button');
        swatch.type = 'button';
        swatch.className = 'text-color-swatch';
        swatch.style.background = item.swatch || item.value;
        swatch.title = `应用${item.label}`;
        swatch.setAttribute('aria-label', `应用${item.label}`);
        swatch.addEventListener('mousedown', (event) => {
            event.preventDefault();
            event.stopPropagation();
            applyColorToActiveSelection(item.value);
        });
        textColorPalette.appendChild(swatch);
    });
    textColorPalette.addEventListener('mousedown', (event) => {
        event.preventDefault();
        event.stopPropagation();
    });

    function isSceneDividerShot(item) {
        return Boolean(item && typeof item === 'object' && item.type === 'scene-divider');
    }

    function normalizeSceneDividerLabel(value) {
        return (value || '').replace(/\s+/g, ' ').trim();
    }

    function countStoryboardCards(items) {
        if (!Array.isArray(items)) {
            return 0;
        }
        return items.filter((item) => !isSceneDividerShot(item)).length;
    }

    function getAllSceneDividers() {
        return Array.from(storyboardGrid.querySelectorAll('.scene-divider'));
    }

    function getFollowingSceneCards(divider) {
        const cards = [];
        let current = divider?.nextElementSibling || null;
        while (current) {
            if (current.classList.contains('scene-divider') || current.classList.contains('scene-divider-trigger')) {
                break;
            }
            if (current.classList.contains('shot-card')) {
                cards.push(current);
            }
            current = current.nextElementSibling;
        }
        return cards;
    }

    function updateMultiSelectToggleButton() {
        if (!multiSelectToggleBtn) {
            return;
        }
        multiSelectToggleBtn.classList.toggle('is-active', isMultiSelectMode);
        multiSelectToggleBtn.setAttribute('aria-pressed', isMultiSelectMode ? 'true' : 'false');
    }

    function hideMultiSelectPanel() {
        multiSelectPanel.classList.remove('show');
        multiSelectPanel.setAttribute('aria-hidden', 'true');
    }

    function showMultiSelectPanelAt(clientX, clientY) {
        const fallbackX = window.innerWidth / 2;
        const fallbackY = window.innerHeight / 2;
        const nextX = Number.isFinite(clientX) ? clientX : (lastMultiSelectPointer?.x ?? fallbackX);
        const nextY = Number.isFinite(clientY) ? clientY : (lastMultiSelectPointer?.y ?? fallbackY);
        lastMultiSelectPointer = { x: nextX, y: nextY };

        multiSelectPanel.classList.add('show');
        multiSelectPanel.setAttribute('aria-hidden', 'false');

        const offset = 12;
        const margin = 8;
        const panelRect = multiSelectPanel.getBoundingClientRect();
        const maxLeft = Math.max(margin, window.innerWidth - panelRect.width - margin);
        const maxTop = Math.max(margin, window.innerHeight - panelRect.height - margin);
        const left = Math.max(margin, Math.min(nextX + offset, maxLeft));
        const top = Math.max(margin, Math.min(nextY + offset, maxTop));
        multiSelectPanel.style.left = `${Math.round(left)}px`;
        multiSelectPanel.style.top = `${Math.round(top)}px`;
    }

    function getSceneSegments() {
        const trigger = ensureSceneDividerTrigger();
        const items = Array.from(storyboardGrid.children).filter((item) => item !== trigger);
        const hasDivider = items.some((item) => item.classList.contains('scene-divider'));
        if (!hasDivider) {
            return [{
                index: 0,
                divider: null,
                label: '第1场',
                cards: items.filter((item) => item.classList.contains('shot-card'))
            }];
        }

        const segments = [];
        let currentSegment = null;
        items.forEach((item) => {
            if (item.classList.contains('scene-divider')) {
                const rawLabel = normalizeSceneDividerLabel(item.querySelector('.scene-divider-label-text')?.textContent || '');
                currentSegment = {
                    index: segments.length,
                    divider: item,
                    label: rawLabel || `第${segments.length + 1}场`,
                    cards: []
                };
                segments.push(currentSegment);
                return;
            }
            if (!item.classList.contains('shot-card')) {
                return;
            }
            if (!currentSegment) {
                currentSegment = {
                    index: segments.length,
                    divider: null,
                    label: `第${segments.length + 1}场`,
                    cards: []
                };
                segments.push(currentSegment);
            }
            currentSegment.cards.push(item);
        });

        if (segments.length === 0) {
            return [{
                index: 0,
                divider: null,
                label: '第1场',
                cards: []
            }];
        }
        return segments;
    }

    function getSceneSegmentDisplayLabel(segment) {
        const normalized = normalizeSceneDividerLabel(segment?.label || '');
        if (normalized) {
            return normalized;
        }
        const fallbackIndex = Number.isInteger(segment?.index) ? segment.index + 1 : 1;
        return `第${fallbackIndex}场`;
    }

    function getSceneSegmentStartElement(segment) {
        if (!segment || typeof segment !== 'object') {
            return null;
        }
        if (segment.divider && segment.divider.isConnected) {
            return segment.divider;
        }

        const cards = Array.isArray(segment.cards) ? segment.cards : [];
        const firstVisibleCard = cards.find((card) => (
            card
            && card.isConnected
            && card.classList.contains('shot-card')
            && !card.classList.contains('scene-collapsed-hidden')
        ));
        if (firstVisibleCard) {
            return firstVisibleCard;
        }
        return cards.find((card) => card && card.isConnected && card.classList.contains('shot-card')) || null;
    }

    function resolveCurrentSceneSegment(segments) {
        const sceneSegments = Array.isArray(segments) && segments.length > 0
            ? segments
            : getSceneSegments();
        if (sceneSegments.length === 0) {
            return null;
        }

        const anchorY = projectHeader
            ? projectHeader.getBoundingClientRect().bottom + 8
            : 0;
        let activeSegment = sceneSegments[0];
        let firstSegmentWithStart = null;
        let hasMatchedAnchor = false;

        sceneSegments.forEach((segment) => {
            const startEl = getSceneSegmentStartElement(segment);
            if (!startEl) {
                return;
            }
            if (!firstSegmentWithStart) {
                firstSegmentWithStart = segment;
            }
            if (startEl.getBoundingClientRect().top <= anchorY) {
                activeSegment = segment;
                hasMatchedAnchor = true;
            }
        });

        if (hasMatchedAnchor) {
            return activeSegment;
        }
        return firstSegmentWithStart || activeSegment;
    }

    function syncSceneHeaderInputByViewport() {
        if (!sceneInput || editorView.classList.contains('hidden')) {
            return;
        }
        const segments = getSceneSegments();
        const activeSegment = resolveCurrentSceneSegment(segments);
        const nextLabel = getSceneSegmentDisplayLabel(activeSegment);
        if (sceneInput.value !== nextLabel) {
            sceneInput.value = nextLabel;
        }
        syncMobileSceneJump();
    }

    function scheduleSyncSceneHeaderInputByViewport() {
        if (pendingSceneHeaderSyncRaf) {
            cancelAnimationFrame(pendingSceneHeaderSyncRaf);
        }
        pendingSceneHeaderSyncRaf = requestAnimationFrame(() => {
            pendingSceneHeaderSyncRaf = null;
            syncSceneHeaderInputByViewport();
        });
    }

    function getSceneIndexForCard(card, segments) {
        for (let i = 0; i < segments.length; i += 1) {
            if (segments[i].cards.includes(card)) {
                return i;
            }
        }
        return -1;
    }

    function getSelectedShotCardsInDomOrder() {
        return Array.from(storyboardGrid.querySelectorAll('.shot-card.multi-selected'));
    }

    function normalizeShotUnitId(value) {
        return typeof value === 'string' ? value.trim() : '';
    }

    function getShotCardUnitId(card) {
        return normalizeShotUnitId(card?.dataset?.shotUnitId);
    }

    function isShotCardGrouped(card) {
        return Boolean(card?.classList?.contains('shot-grouped'));
    }

    // 外框描边宽度：与 CSS 里 .shot-group-frame-seg 的 border-width 保持一致
    const SHOT_GROUP_FRAME_BORDER_WIDTH = 1.5;

    // 按行把组内的卡片切成一段段，每段一个外框；卡片换行时断成两段。
    // 用 getBoundingClientRect 而不是 offsetLeft/offsetWidth：后两者是整数，
    // 卡片在网格里常带小数坐标，取整会让外框偏出 0.5~1px（边框被卡片盖住或露缝）
    function buildShotGroupRows(cards, originRect) {
        const visibleEntries = cards
            .filter((card) => card && card.offsetParent !== null)
            .map((card) => {
                const rect = card.getBoundingClientRect();
                return {
                    card,
                    left: rect.left - originRect.left,
                    top: rect.top - originRect.top,
                    right: rect.right - originRect.left,
                    bottom: rect.bottom - originRect.top
                };
            })
            .sort((left, right) => left.top - right.top || left.left - right.left);
        if (visibleEntries.length === 0) {
            return [];
        }

        const rowTolerance = 3;
        const rows = [];
        visibleEntries.forEach((entry) => {
            let row = rows.find((candidate) => Math.abs(candidate.top - entry.top) <= rowTolerance);
            if (!row) {
                row = { top: entry.top, entries: [] };
                rows.push(row);
            }
            row.entries.push(entry);
        });
        rows.sort((left, right) => left.top - right.top);

        return rows.map((row) => {
            row.entries.sort((left, right) => left.left - right.left);
            return {
                left: Math.min(...row.entries.map((entry) => entry.left)),
                top: Math.min(...row.entries.map((entry) => entry.top)),
                right: Math.max(...row.entries.map((entry) => entry.right)),
                bottom: Math.max(...row.entries.map((entry) => entry.bottom)),
                entries: row.entries,
                cards: row.entries.map((entry) => entry.card)
            };
        });
    }

    // 组里换行时，行尾卡片右侧、下一行首卡左侧各伸出一条斜线带，标记"这组还在继续"
    function buildShotGroupWrapBands(rows, borderWidth, fallbackGap = 20) {
        if (rows.length < 2) {
            return [];
        }
        const rowGaps = [];
        rows.forEach((row) => {
            for (let index = 1; index < row.entries.length; index += 1) {
                const gapWidth = row.entries[index].left - row.entries[index - 1].right;
                if (gapWidth > 0) {
                    rowGaps.push(gapWidth);
                }
            }
        });
        const columnGap = rowGaps.length > 0 ? Math.min(...rowGaps) : fallbackGap;
        const bandWidth = Math.max(4, Math.round(columnGap / 2));

        const bands = [];
        for (let index = 1; index < rows.length; index += 1) {
            const previousRow = rows[index - 1];
            const currentRow = rows[index];
            const lastEntry = previousRow.entries[previousRow.entries.length - 1];
            const firstEntry = currentRow.entries[0];
            // 高度取外框的上下边界，正好把那一侧的边框盖住，看起来像外框"流出去"
            bands.push({
                left: lastEntry.right,
                top: previousRow.top - borderWidth,
                right: lastEntry.right + bandWidth,
                bottom: previousRow.bottom + borderWidth
            });
            bands.push({
                left: firstEntry.left - bandWidth,
                top: currentRow.top - borderWidth,
                right: firstEntry.left,
                bottom: currentRow.bottom + borderWidth
            });
        }
        return bands;
    }

    function renderShotGroupFrames(grid) {
        if (!grid) {
            return;
        }
        grid.querySelectorAll(':scope > .shot-group-frame-layer').forEach((layer) => layer.remove());
        grid.querySelectorAll(':scope > .shot-card').forEach((card) => {
            card.classList.remove('is-group-first', 'is-group-edge-start', 'is-group-edge-end', 'is-group-hovered');
        });

        const cardsByUnitId = new Map();
        grid.querySelectorAll(':scope > .shot-card.shot-grouped').forEach((card) => {
            const shotUnitId = getShotCardUnitId(card);
            if (!shotUnitId) {
                return;
            }
            if (!cardsByUnitId.has(shotUnitId)) {
                cardsByUnitId.set(shotUnitId, []);
            }
            const unitCards = cardsByUnitId.get(shotUnitId);
            unitCards.push(card);
            // 必须在测量（buildShotGroupRows）之前恢复 is-group-first：
            // 手机端非首卡顶栏被 CSS 隐藏，若测量时首卡状态未就位，顶栏高度会算错
            card.classList.toggle('is-group-first', unitCards.length === 1);
        });
        if (cardsByUnitId.size === 0) {
            return;
        }

        // 打组卡片尺寸监听：字体/图片加载完成后外框高度自动重算，避免滞后
        if (shotGroupResizeObserver) {
            shotGroupObservedCards.forEach((card) => {
                if (!card.isConnected) {
                    shotGroupResizeObserver.unobserve(card);
                    shotGroupObservedCards.delete(card);
                }
            });
            cardsByUnitId.forEach((cards) => cards.forEach((card) => {
                if (!shotGroupObservedCards.has(card)) {
                    shotGroupObservedCards.add(card);
                    shotGroupResizeObserver.observe(card);
                }
            }));
        }

        const layer = document.createElement('div');
        layer.classList.add('shot-group-frame-layer');
        layer.setAttribute('aria-hidden', 'true');
        // 先把图层挂上去，才能用它的 rect 作为坐标原点（= 网格内容区左上角）
        grid.insertBefore(layer, grid.firstChild);
        const originRect = layer.getBoundingClientRect();

        // 上面已经把 is-group-hovered 清掉，此时量到的是卡片静止位置；
        // 否则悬停时卡片带 translate(-1px,-1px)，外框会被量偏
        const rowsByUnitId = new Map();
        cardsByUnitId.forEach((cards, shotUnitId) => {
            rowsByUnitId.set(shotUnitId, buildShotGroupRows(cards, originRect));
        });

        cardsByUnitId.forEach((cards, shotUnitId) => {
            const isHovered = !grid.classList.contains('is-multi-select')
                && !grid.classList.contains('is-sorting')
                && (hoveredShotUnitId === shotUnitId || cards.some((card) => card.matches(':hover')));
            cards.forEach((card) => card.classList.toggle('is-group-hovered', isHovered));

            const rows = rowsByUnitId.get(shotUnitId) || [];
            if (rows.length === 0) {
                return;
            }

            const body = document.createElement('div');
            body.classList.add('shot-group-frame-body');
            body.classList.toggle('is-hovered', isHovered);
            body.dataset.shotUnitId = shotUnitId;

            if (isMobileView) {
                // 手机单列：整组垂直合并成一个外框，斜线背景自然填满卡片间隙；
                // 不绘制左右伸出的斜线带，避免窄屏横向溢出
                const firstRow = rows[0];
                const lastRow = rows[rows.length - 1];
                const left = Math.min(...rows.map((row) => row.left));
                const right = Math.max(...rows.map((row) => row.right));
                firstRow.cards[0].classList.add('is-group-edge-start');
                const lastRowCards = lastRow.cards;
                lastRowCards[lastRowCards.length - 1].classList.add('is-group-edge-end');
                const frame = document.createElement('div');
                frame.classList.add('shot-group-frame-seg');
                frame.dataset.shotUnitId = shotUnitId;
                frame.style.left = `${left - SHOT_GROUP_FRAME_BORDER_WIDTH}px`;
                frame.style.top = `${firstRow.top - SHOT_GROUP_FRAME_BORDER_WIDTH}px`;
                frame.style.width = `${right - left + SHOT_GROUP_FRAME_BORDER_WIDTH * 2}px`;
                frame.style.height = `${lastRow.bottom - firstRow.top + SHOT_GROUP_FRAME_BORDER_WIDTH * 2}px`;
                body.appendChild(frame);
                layer.appendChild(body);
                return;
            }

            rows.forEach((row) => {
                // 每段首尾卡片的圆角比外框外沿小一个描边宽度，正好贴住边框内沿
                row.cards[0].classList.add('is-group-edge-start');
                row.cards[row.cards.length - 1].classList.add('is-group-edge-end');

                // 外框用普通 div + CSS 边框：和卡片自己的边框同一套渲染，粗细、圆角都不会有偏差
                const frame = document.createElement('div');
                frame.classList.add('shot-group-frame-seg');
                frame.dataset.shotUnitId = shotUnitId;
                frame.style.left = `${row.left - SHOT_GROUP_FRAME_BORDER_WIDTH}px`;
                frame.style.top = `${row.top - SHOT_GROUP_FRAME_BORDER_WIDTH}px`;
                frame.style.width = `${row.right - row.left + SHOT_GROUP_FRAME_BORDER_WIDTH * 2}px`;
                frame.style.height = `${row.bottom - row.top + SHOT_GROUP_FRAME_BORDER_WIDTH * 2}px`;
                body.appendChild(frame);
            });

            // 换行处的斜线带最后画，压在外框线上，像外框顺着这一侧继续出去
            buildShotGroupWrapBands(rows, SHOT_GROUP_FRAME_BORDER_WIDTH).forEach((band) => {
                const bandEl = document.createElement('div');
                bandEl.classList.add('shot-group-wrap-band');
                bandEl.setAttribute('aria-hidden', 'true');
                bandEl.style.left = `${band.left}px`;
                bandEl.style.top = `${band.top}px`;
                bandEl.style.width = `${band.right - band.left}px`;
                bandEl.style.height = `${band.bottom - band.top}px`;
                body.appendChild(bandEl);
            });

            layer.appendChild(body);
        });
    }

    function scheduleSyncShotGroupFrames() {
        if (pendingShotGroupFrameRaf) {
            cancelAnimationFrame(pendingShotGroupFrameRaf);
        }
        pendingShotGroupFrameRaf = requestAnimationFrame(() => {
            pendingShotGroupFrameRaf = null;
            renderShotGroupFrames(storyboardGrid);
        });
        scheduleSyncCardInsertTriggers();
    }

    // 打组卡片尺寸变化（字体 / 图片加载）时重算外框；已观察过的卡不重复观察，
    // 避免每次重渲染都触发 ResizeObserver 初始回调造成死循环
    const shotGroupResizeObserver = typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => scheduleSyncShotGroupFrames())
        : null;
    const shotGroupObservedCards = new Set();
    if (document.fonts?.ready) {
        document.fonts.ready.then(() => scheduleSyncShotGroupFrames()).catch(() => {});
    }

    const CARD_INSERT_TRIGGER_SIZE = 18;
    const CARD_INSERT_TRIGGER_PADDING = 2;
    const cardInsertSerials = new WeakMap();
    let cardInsertSerialSeed = 0;

    function getCardInsertSerial(card) {
        let serial = cardInsertSerials.get(card);
        if (!serial) {
            cardInsertSerialSeed += 1;
            serial = cardInsertSerialSeed;
            cardInsertSerials.set(card, serial);
        }
        return serial;
    }

    function ensureCardInsertLayer() {
        if (cardInsertLayer && cardInsertLayer.isConnected && cardInsertLayer.parentElement === storyboardGrid) {
            return cardInsertLayer;
        }
        const layer = document.createElement('div');
        layer.className = 'card-insert-layer';
        layer.addEventListener('click', handleCardInsertTriggerClick);
        storyboardGrid.insertBefore(layer, storyboardGrid.firstChild);
        cardInsertLayer = layer;
        return layer;
    }

    function buildCardInsertTriggers() {
        const domCards = Array.from(storyboardGrid.children)
            .filter((item) => item.classList.contains('shot-card'));
        const visibleEntries = domCards
            .map((card, domIndex) => ({ card, domIndex }))
            .filter(({ card }) => card.offsetParent !== null)
            .map(({ card, domIndex }) => ({
                card,
                domIndex,
                left: card.offsetLeft,
                top: card.offsetTop,
                right: card.offsetLeft + card.offsetWidth,
                bottom: card.offsetTop + card.offsetHeight
            }))
            .sort((left, right) => left.top - right.top || left.left - right.left);
        if (visibleEntries.length === 0) {
            return { triggers: [], signature: '' };
        }

        const rowTolerance = 3;
        const rows = [];
        visibleEntries.forEach((entry) => {
            let row = rows.find((candidate) => Math.abs(candidate.top - entry.top) <= rowTolerance);
            if (!row) {
                row = { entries: [] };
                rows.push(row);
            }
            row.entries.push(entry);
        });
        rows.sort((left, right) => left.entries[0].top - right.entries[0].top);
        rows.forEach((row) => {
            row.entries.sort((left, right) => left.left - right.left);
            row.top = Math.min(...row.entries.map((entry) => entry.top));
            row.bottom = Math.max(...row.entries.map((entry) => entry.bottom));
            row.left = row.entries[0].left;
            row.right = row.entries[row.entries.length - 1].right;
        });

        const columnGap = Number.parseFloat(window.getComputedStyle(storyboardGrid).columnGap) || 20;
        const zoneWidth = columnGap + CARD_INSERT_TRIGGER_PADDING;
        const triggers = [];

        rows.forEach((row, rowIndex) => {
            const zoneTop = row.top;
            const zoneHeight = Math.max(row.bottom - row.top, CARD_INSERT_TRIGGER_SIZE);
            row.entries.forEach((entry, entryIndex) => {
                // 行首卡片用自身左侧的空隙，其余卡片用与前一张卡片之间的空隙
                const centerX = entryIndex === 0
                    ? row.left - columnGap / 2
                    : (row.entries[entryIndex - 1].right + entry.left) / 2;
                triggers.push({
                    anchorCardIndex: entry.domIndex,
                    left: centerX - zoneWidth / 2,
                    top: zoneTop,
                    width: zoneWidth,
                    height: zoneHeight
                });
            });

            // 行末卡片右侧的加号与下一行行首的加号指向同一个插入位置
            const nextRow = rows[rowIndex + 1] || null;
            const trailingCenterX = row.right + columnGap / 2;
            triggers.push({
                anchorCardIndex: nextRow ? nextRow.entries[0].domIndex : null,
                left: trailingCenterX - zoneWidth / 2,
                top: zoneTop,
                width: zoneWidth,
                height: zoneHeight
            });
        });

        const signature = triggers
            .map((trigger) => [
                trigger.anchorCardIndex === null
                    ? 'end'
                    : getCardInsertSerial(domCards[trigger.anchorCardIndex]),
                Math.round(trigger.left),
                Math.round(trigger.top),
                Math.round(trigger.width),
                Math.round(trigger.height)
            ].join(':'))
            .join('|');
        return { triggers, signature };
    }

    function createCardInsertTriggerElement(trigger) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'card-insert-trigger';
        button.disabled = editorReadOnly;
        button.tabIndex = -1;
        button.setAttribute('aria-label', '在此处新增分镜');
        button.dataset.anchorCardIndex = trigger.anchorCardIndex === null ? '' : String(trigger.anchorCardIndex);
        button.style.left = `${Math.round(trigger.left)}px`;
        button.style.top = `${Math.round(trigger.top)}px`;
        button.style.width = `${Math.round(trigger.width)}px`;
        button.style.height = `${Math.round(trigger.height)}px`;
        button.innerHTML = '<span class="card-insert-trigger-dot" aria-hidden="true">'
            + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"'
            + '><path d="M12 4.5v15M4.5 12h15" /></svg></span>';
        return button;
    }

    function renderCardInsertTriggers() {
        if (!storyboardGrid) {
            return;
        }
        const layer = ensureCardInsertLayer();
        const { triggers, signature } = buildCardInsertTriggers();
        if (layer.dataset.signature === signature) {
            return;
        }
        layer.dataset.signature = signature;
        const fragment = document.createDocumentFragment();
        triggers.forEach((trigger) => {
            fragment.appendChild(createCardInsertTriggerElement(trigger));
        });
        layer.replaceChildren(fragment);
    }

    function scheduleSyncCardInsertTriggers() {
        if (pendingCardInsertRaf) {
            cancelAnimationFrame(pendingCardInsertRaf);
        }
        pendingCardInsertRaf = requestAnimationFrame(() => {
            pendingCardInsertRaf = null;
            renderCardInsertTriggers();
        });
    }

    function insertShotBeforeCard(anchorCard) {
        if (editorReadOnly || isMultiSelectMode) {
            return;
        }
        const beforeNode = anchorCard
            && anchorCard.isConnected
            && anchorCard.parentElement === storyboardGrid
            ? anchorCard
            : null;
        if (anchorCard && !beforeNode) {
            scheduleSyncCardInsertTriggers();
            return;
        }
        const newCard = addShot(true, null, { beforeNode, historyLabel: '插入分镜' });
        newCard?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }

    function handleCardInsertTriggerClick(event) {
        const trigger = event.target instanceof Element
            ? event.target.closest('.card-insert-trigger')
            : null;
        if (!trigger || trigger.parentElement !== cardInsertLayer) {
            return;
        }
        event.preventDefault();
        const anchorCardIndex = trigger.dataset.anchorCardIndex || '';
        const anchorCard = anchorCardIndex === ''
            ? null
            : (Array.from(storyboardGrid.children)
                .filter((item) => item.classList.contains('shot-card'))[Number(anchorCardIndex)] || null);
        insertShotBeforeCard(anchorCard);
    }

    function getShotGroupUnitIdFromPointerTarget(target) {
        if (!(target instanceof Element)) {
            return '';
        }
        const card = target.closest('.shot-card.shot-grouped');
        if (card?.parentElement === storyboardGrid) {
            return getShotCardUnitId(card);
        }
        const groupElement = target.closest('.shot-group-frame-layer [data-shot-unit-id]');
        return normalizeShotUnitId(groupElement?.dataset.shotUnitId);
    }

    function setShotGroupHoverState(shotUnitId, isHovered) {
        const normalizedUnitId = normalizeShotUnitId(shotUnitId);
        if (!normalizedUnitId) {
            return;
        }
        const shouldHover = Boolean(isHovered)
            && !storyboardGrid.classList.contains('is-multi-select')
            && !storyboardGrid.classList.contains('is-sorting');
        if (shouldHover) {
            hoveredShotUnitId = normalizedUnitId;
        } else if (hoveredShotUnitId === normalizedUnitId) {
            hoveredShotUnitId = '';
        }
        storyboardGrid.querySelectorAll(':scope > .shot-card.shot-grouped').forEach((card) => {
            if (getShotCardUnitId(card) === normalizedUnitId) {
                card.classList.toggle('is-group-hovered', shouldHover);
            }
        });
        storyboardGrid.querySelectorAll(':scope > .shot-group-frame-layer [data-shot-unit-id]')
            .forEach((groupElement) => {
                if (normalizeShotUnitId(groupElement.dataset.shotUnitId) === normalizedUnitId) {
                    groupElement.classList.toggle('is-hovered', shouldHover);
                }
            });
    }

    storyboardGrid.addEventListener('mouseover', (event) => {
        const shotUnitId = getShotGroupUnitIdFromPointerTarget(event.target);
        if (!shotUnitId) {
            return;
        }
        if (getShotGroupUnitIdFromPointerTarget(event.relatedTarget) === shotUnitId) {
            return;
        }
        setShotGroupHoverState(shotUnitId, true);
    });

    storyboardGrid.addEventListener('mouseout', (event) => {
        const shotUnitId = getShotGroupUnitIdFromPointerTarget(event.target);
        if (!shotUnitId) {
            return;
        }
        if (getShotGroupUnitIdFromPointerTarget(event.relatedTarget) === shotUnitId) {
            return;
        }
        setShotGroupHoverState(shotUnitId, false);
    });

    function getShotGroupCards(card) {
        const shotUnitId = getShotCardUnitId(card);
        if (!card || !shotUnitId || !isShotCardGrouped(card)) {
            return [];
        }
        return Array.from(storyboardGrid.querySelectorAll(':scope > .shot-card.shot-grouped'))
            .filter((item) => getShotCardUnitId(item) === shotUnitId);
    }

    // 组内运镜四选一共用一个选项：改任意一张，组里其他卡片跟着变
    function syncShotGroupCameraMove(card) {
        const groupCards = getShotGroupCards(card);
        if (groupCards.length < 2) {
            return;
        }
        const targetValue = card.querySelector('.shot-camera-move input[type="radio"]:checked')?.value;
        if (!targetValue) {
            return;
        }
        groupCards.forEach((other) => {
            if (other === card) {
                return;
            }
            other.querySelectorAll('.shot-camera-move input[type="radio"]').forEach((radio) => {
                if (radio.value === targetValue) {
                    radio.checked = true;
                }
            });
            // 同步卡片显示状态，保持手机端 .radio-label.is-selected 一致
            syncShotCardDisplayState(other);
        });
    }

    storyboardGrid.addEventListener('change', (event) => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement) || input.type !== 'radio' || !input.checked) {
            return;
        }
        if (!input.closest('.shot-camera-move')) {
            return;
        }
        const card = input.closest('.shot-card');
        if (card) {
            syncShotGroupCameraMove(card);
        }
    });

    function applySceneHeaderColorToCard(card, newColor) {
        if (!card || !newColor) {
            return;
        }
        const header = card.querySelector('.shot-header');
        const colorWrapper = card.querySelector('.color-picker-wrapper');
        const colorTrigger = card.querySelector('.scene-color-trigger');
        if (!header || !colorWrapper || !colorTrigger) {
            return;
        }
        const readableColor = normalizeSceneHeaderColor(newColor);
        colorWrapper.dataset.color = readableColor;
        const usesWritingAreaBackground = readableColor === DEFAULT_SCENE_HEADER_COLOR;
        colorTrigger.style.backgroundColor = usesWritingAreaBackground ? '' : readableColor;
        header.style.backgroundColor = usesWritingAreaBackground ? '' : readableColor;
        header.classList.toggle('light-scene-header', isLightSceneHeaderColor(readableColor));
        card.querySelectorAll('.scene-color-option').forEach((option) => {
            option.classList.toggle('active', option.dataset.color === readableColor);
        });
    }

    // 组内共用一个场景颜色：改第一张，整组跟着变
    function syncShotGroupSceneColor(card, newColor) {
        const groupCards = getShotGroupCards(card);
        if (groupCards.length < 2) {
            return;
        }
        groupCards.forEach((other) => {
            if (other !== card) {
                applySceneHeaderColorToCard(other, newColor);
            }
        });
    }

    function areShotCardsContiguousInSameScene(cards) {
        const normalizedCards = Array.from(new Set(cards || []))
            .filter((card) => card && card.classList?.contains('shot-card'));
        if (normalizedCards.length < 2) {
            return false;
        }
        const allCards = Array.from(storyboardGrid.querySelectorAll('.shot-card'));
        const indexes = normalizedCards
            .map((card) => allCards.indexOf(card))
            .sort((left, right) => left - right);
        if (indexes.some((index) => index < 0)) {
            return false;
        }
        const areContiguous = indexes.every((index, position) => {
            return position === 0 || index === indexes[position - 1] + 1;
        });
        if (!areContiguous) {
            return false;
        }
        const segments = getSceneSegments();
        const sceneIndexes = new Set(
            normalizedCards.map((card) => getSceneIndexForCard(card, segments))
        );
        return sceneIndexes.size === 1 && !sceneIndexes.has(-1);
    }

    function createShotUnitId() {
        if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
            return `shot-unit-${globalThis.crypto.randomUUID()}`;
        }
        return `shot-unit-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }

    // 稳定的卡片/分隔线 id（后端 STABLE_ID_PATTERN: [A-Za-z0-9_-]{1,100}）
    function normalizeCardId(value) {
        const id = typeof value === 'string' ? value.trim() : '';
        return /^[A-Za-z0-9_-]{1,100}$/.test(id) ? id : '';
    }

    function createStableCardId(prefix = 'card-') {
        if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
            return `${prefix}${globalThis.crypto.randomUUID()}`;
        }
        return `${prefix}${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    }

    function createUniqueShotUnitId(usedUnitIds = null) {
        const used = usedUnitIds || new Set(
            Array.from(storyboardGrid.querySelectorAll('.shot-card'))
                .map(getShotCardUnitId)
                .filter(Boolean)
        );
        let shotUnitId = createShotUnitId();
        while (used.has(shotUnitId)) {
            shotUnitId = createShotUnitId();
        }
        used.add(shotUnitId);
        return shotUnitId;
    }

    function reconcileShotUnits() {
        const cards = Array.from(storyboardGrid.querySelectorAll('.shot-card'));
        const usedUnitIds = new Set(cards.map(getShotCardUnitId).filter(Boolean));
        cards.forEach((card) => {
            let shotUnitId = getShotCardUnitId(card);
            if (!shotUnitId) {
                shotUnitId = createUniqueShotUnitId(usedUnitIds);
                card.dataset.shotUnitId = shotUnitId;
            }
        });

        const cardsByUnitId = new Map();
        cards.forEach((card) => {
            const shotUnitId = getShotCardUnitId(card);
            if (!cardsByUnitId.has(shotUnitId)) cardsByUnitId.set(shotUnitId, []);
            cardsByUnitId.get(shotUnitId).push(card);
        });
        cardsByUnitId.forEach((unitCards) => {
            if (unitCards.length > 1
                && !areShotCardsContiguousInSameScene(unitCards)) {
                unitCards.slice(1).forEach((card) => {
                    card.dataset.shotUnitId = createUniqueShotUnitId(usedUnitIds);
                });
            }
        });

        const unitCounts = new Map();
        cards.forEach((card) => {
            const shotUnitId = getShotCardUnitId(card);
            unitCounts.set(shotUnitId, (unitCounts.get(shotUnitId) || 0) + 1);
        });
        cards.forEach((card) => {
            const grouped = (unitCounts.get(getShotCardUnitId(card)) || 0) > 1;
            card.classList.toggle('shot-grouped', grouped);
            if (!grouped) {
                card.classList.remove('is-group-hovered', 'is-group-first', 'is-group-edge-start', 'is-group-edge-end');
            }
        });

        // 组内运镜四选一共用一个值，统一跟第一张卡对齐
        const groupedCardsByUnitId = new Map();
        cards.forEach((card) => {
            if ((unitCounts.get(getShotCardUnitId(card)) || 0) < 2) {
                return;
            }
            const shotUnitId = getShotCardUnitId(card);
            if (!groupedCardsByUnitId.has(shotUnitId)) groupedCardsByUnitId.set(shotUnitId, []);
            groupedCardsByUnitId.get(shotUnitId).push(card);
        });
        groupedCardsByUnitId.forEach((unitCards) => {
            if (unitCards.length < 2) {
                return;
            }
            // 共用的把手 / SHOT# / 时长 / VFX / 颜色只留在第一张卡上
            unitCards.forEach((card, index) => card.classList.toggle('is-group-first', index === 0));
            const leadingValue = unitCards[0].querySelector('.shot-camera-move input[type="radio"]:checked')?.value;
            if (!leadingValue) {
                return;
            }
            unitCards.slice(1).forEach((card) => {
                card.querySelectorAll('.shot-camera-move input[type="radio"]').forEach((radio) => {
                    if (radio.value === leadingValue && !radio.checked) {
                        radio.checked = true;
                    }
                });
            });
        });
    }

    function groupSelectedShots() {
        if (editorReadOnly) {
            return;
        }
        const selectedCards = getSelectedShotCardsInDomOrder();
        if (selectedCards.length < 2) {
            return;
        }
        if (!areShotCardsContiguousInSameScene(selectedCards)) {
            window.alert('请选择同一场内连续的卡片进行打组。');
            return;
        }
        const scheduledIds = new Set((currentRundown.days || []).flatMap((day) => day.items || [])
            .filter((item) => item.type === 'shot')
            .map((item) => item.shotUnitId));
        const selectedUnitIds = [...new Set(selectedCards.map((card) => card.dataset.shotUnitId).filter(Boolean))];
        const scheduledSelectedIds = selectedUnitIds.filter((id) => scheduledIds.has(id));
        const selectedCardSet = new Set(selectedCards);
        const allCards = Array.from(storyboardGrid.querySelectorAll('.shot-card'));
        const partiallySelectedScheduledUnits = new Set(selectedUnitIds.filter((shotUnitId) => {
            if (!scheduledIds.has(shotUnitId)) return false;
            const unitCards = allCards.filter((card) => getShotCardUnitId(card) === shotUnitId);
            return unitCards.length > 1 && unitCards.some((card) => !selectedCardSet.has(card));
        }));
        const confirmationMessages = [];
        if (partiallySelectedScheduledUnits.size > 0) {
            confirmationMessages.push('所选卡片包含已排入 Rundown 的镜头组的一部分。打组后，该排期会转移到新镜头组，原镜头组将不再保留该排期。');
        }
        if (scheduledSelectedIds.length > 1) {
            confirmationMessages.push('所选镜头中有多个已经排入 Rundown。打组后只保留拍摄顺序最早的一项。');
        }
        if (confirmationMessages.length > 0 && !window.confirm(`${confirmationMessages.join('\n\n')}\n\n是否继续？`)) {
            return;
        }
        const orderedScheduledItems = [...(currentRundown.days || [])]
            .sort((left, right) => String(left.date || '').localeCompare(String(right.date || '')))
            .flatMap((day) => day.items || []);
        const keptScheduledId = orderedScheduledItems.find((item) => scheduledSelectedIds.includes(item.shotUnitId))?.shotUnitId;
        const shotUnitId = keptScheduledId || selectedCards[0].dataset.shotUnitId || createShotUnitId();
        if (scheduledSelectedIds.length > 0) {
            (currentRundown.days || []).forEach((day) => {
                day.items = (day.items || []).filter((item) => item.type !== 'shot' || !selectedUnitIds.includes(item.shotUnitId) || item.shotUnitId === keptScheduledId);
            });
        }
        const usedUnitIds = new Set(allCards.map(getShotCardUnitId).filter(Boolean));
        selectedUnitIds.forEach((selectedUnitId) => {
            const remainingCards = allCards.filter((card) => (
                !selectedCardSet.has(card) && getShotCardUnitId(card) === selectedUnitId
            ));
            if (remainingCards.length === 0) return;
            const remainingUnitId = createUniqueShotUnitId(usedUnitIds);
            remainingCards.forEach((card) => {
                card.dataset.shotUnitId = remainingUnitId;
            });
        });
        selectedCards.forEach((card) => {
            card.dataset.shotUnitId = shotUnitId;
        });
        reconcileShotUnits();
        updateShotNumbers();
        commitEditorChange('镜头编组');
        setMultiSelectMode(false);
    }

    function ungroupSelectedShots() {
        if (editorReadOnly) {
            return;
        }
        const selectedCards = getSelectedShotCardsInDomOrder();
        if (!selectedCards.some(isShotCardGrouped)) {
            return;
        }
        const allCards = Array.from(storyboardGrid.querySelectorAll('.shot-card'));
        const selectedCardSet = new Set(selectedCards);
        const usedUnitIds = new Set(allCards.map(getShotCardUnitId).filter(Boolean));
        const selectedByUnitId = new Map();
        selectedCards.filter(isShotCardGrouped).forEach((card) => {
            const shotUnitId = getShotCardUnitId(card);
            if (!selectedByUnitId.has(shotUnitId)) selectedByUnitId.set(shotUnitId, []);
            selectedByUnitId.get(shotUnitId).push(card);
        });
        selectedByUnitId.forEach((unitSelectedCards, shotUnitId) => {
            const hasUnselectedCards = allCards.some((card) => (
                !selectedCardSet.has(card) && getShotCardUnitId(card) === shotUnitId
            ));
            unitSelectedCards.forEach((card, index) => {
                if (!hasUnselectedCards && index === 0) return;
                card.dataset.shotUnitId = createUniqueShotUnitId(usedUnitIds);
            });
        });
        reconcileShotUnits();
        updateShotNumbers();
        commitEditorChange('取消编组');
        setMultiSelectMode(false);
    }

    function pruneSelectedShotCards() {
        selectedShotCards.forEach((card) => {
            if (!card || !card.isConnected || !card.classList.contains('shot-card')) {
                selectedShotCards.delete(card);
            }
        });
    }

    function clearSelectedShotCards() {
        selectedShotCards.forEach((card) => {
            card.classList.remove('multi-selected');
        });
        selectedShotCards.clear();
        hideMultiSelectPanel();
    }

    function shotCardHasUserContent(card) {
        if (!card || !card.classList?.contains('shot-card')) {
            return false;
        }

        const timeInput = card.querySelector('.shot-time-input');
        if ((typeof timeInput?.value === 'string' && timeInput.value.trim()) || card.dataset.legacyTimeRange) {
            return true;
        }

        const preview = card.querySelector('.shot-image-preview');
        const hasImage = Boolean(preview && preview.style.display !== 'none' && preview.src);
        if (hasImage) {
            return true;
        }

        const textFields = card.querySelectorAll('.text-action, .text-dialogue');
        const hasTextContent = Array.from(textFields).some((field) => {
            return Boolean(getEditablePlainText(field).trim());
        });
        if (hasTextContent) {
            return true;
        }

        const detailSelects = card.querySelectorAll('.shot-size-select, .camera-movement-select');
        return Array.from(detailSelects).some((select) => Boolean(select.value));
    }

    function sanitizeShotDurationInput(value) {
        const digitsAndDots = String(value || '').replace(/[^0-9.]/g, '');
        const firstDotIndex = digitsAndDots.indexOf('.');
        if (firstDotIndex === -1) {
            return digitsAndDots;
        }
        return `${digitsAndDots.slice(0, firstDotIndex + 1)}${digitsAndDots.slice(firstDotIndex + 1).replace(/\./g, '')}`;
    }

    function normalizeSavedShotDuration(value) {
        const normalized = typeof value === 'string' ? value.trim() : '';
        const match = normalized.match(/^((?:\d+(?:\.\d*)?)|(?:\.\d+))\s*s?$/i);
        return match ? match[1] : '';
    }

    function parseShotDuration(value) {
        const normalized = typeof value === 'string' ? value.trim() : '';
        if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) {
            return null;
        }
        const seconds = Number(normalized);
        return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
    }

    function formatShotDurationNumber(value, fractionDigits = 10) {
        if (!Number.isFinite(value) || value <= 0) {
            return '0';
        }
        return Number(value.toFixed(fractionDigits)).toString();
    }

    function sumSceneCardsDuration(cards) {
        if (!Array.isArray(cards)) {
            return 0;
        }
        return cards.reduce((total, card) => {
            const input = card?.querySelector('.shot-time-input');
            const seconds = parseShotDuration(input?.value || '');
            return total + (seconds ?? 0);
        }, 0);
    }

    function stepShotDurationValue(value, step) {
        const normalized = sanitizeShotDurationInput(value);
        const currentSeconds = parseShotDuration(normalized) ?? 0;
        const fractionDigits = Math.min(
            10,
            Math.max(1, normalized.includes('.') ? normalized.split('.')[1].length : 0)
        );
        return formatShotDurationNumber(Math.max(0, currentSeconds + step), fractionDigits);
    }

    function updateTotalDuration() {
        if (!projectTotalDuration) {
            return;
        }
        const totalSeconds = Array.from(storyboardGrid.querySelectorAll('.shot-time-input'))
            .reduce((total, input) => {
                const seconds = parseShotDuration(input.value);
                return total + (seconds ?? 0);
            }, 0);
        const formattedTotal = formatShotDurationNumber(totalSeconds);
        projectTotalDuration.textContent = `总时长 ${formattedTotal}s`;
        projectTotalDuration.setAttribute('aria-label', `全片总时长 ${formattedTotal} 秒`);
        refreshSceneDividerShotCounts();
        syncMobileProjectBar();
    }

    // 手机端卡片信息极简化：为每张卡同步「有无内容」状态与已选支撑方式标记
    function syncShotCardDisplayState(card) {
        if (!card || !card.classList?.contains('shot-card')) {
            return;
        }
        const shotTimeInput = card.querySelector('.shot-time-input');
        const vfxCheckbox = card.querySelector('.vfx-checkbox input[type="checkbox"]');
        const shotSizeSelect = card.querySelector('.shot-size-select');
        const cameraMovementSelect = card.querySelector('.camera-movement-select');
        const actionField = card.querySelector('.text-action');
        const dialogueField = card.querySelector('.text-dialogue');
        card.dataset.hasTime = String(Boolean((shotTimeInput?.value || '').trim()));
        card.dataset.hasVfx = String(Boolean(vfxCheckbox?.checked));
        card.dataset.hasSize = String(Boolean(shotSizeSelect?.value));
        card.dataset.hasMovement = String(Boolean(cameraMovementSelect?.value));
        card.dataset.hasAction = String(Boolean(getEditablePlainText(actionField).trim()));
        card.dataset.hasDialogue = String(Boolean(getEditablePlainText(dialogueField).trim()));
        card.querySelectorAll('.shot-camera-move .radio-label').forEach((label) => {
            const radio = label.querySelector('input[type="radio"]');
            label.classList.toggle('is-selected', Boolean(radio?.checked));
        });

        // 手机端参数标签条：机位支撑 + 景别 + 运镜 合并为同一行统一风格只读标签
        let paramsBar = card.querySelector('.shot-mobile-params');
        const details = card.querySelector('.shot-details');
        if (!paramsBar && details) {
            paramsBar = document.createElement('div');
            paramsBar.className = 'shot-mobile-params';
            paramsBar.setAttribute('aria-hidden', 'true');
            details.prepend(paramsBar);
        }
        if (paramsBar) {
            const checkedRadio = card.querySelector('.shot-camera-move input[type="radio"]:checked');
            const tags = [];
            if (checkedRadio?.value) tags.push(toChineseMoveLabel(checkedRadio.value));
            if (shotSizeSelect?.value) tags.push(shotSizeSelect.value);
            if (cameraMovementSelect?.value) tags.push(cameraMovementSelect.value);
            paramsBar.replaceChildren(...tags.map((tag) => {
                const tagElement = document.createElement('span');
                tagElement.className = 'shot-mobile-param-tag';
                tagElement.textContent = tag;
                return tagElement;
            }));
        }
    }

    function shouldConfirmShotDeletion(cards) {
        const uniqueCards = Array.from(new Set(
            (Array.isArray(cards) ? cards : []).filter((card) => card && card.classList?.contains('shot-card'))
        ));
        return uniqueCards.some((card) => shotCardHasUserContent(card));
    }

    function deleteShotCards(cards, options = {}) {
        const { exitMultiSelectAfterDone = false } = options;
        const uniqueCards = Array.from(new Set(
            (Array.isArray(cards) ? cards : []).filter((card) => card && card.classList?.contains('shot-card'))
        ));
        if (uniqueCards.length === 0) {
            return;
        }

        if (hoveredImageUploadContext && uniqueCards.some((card) => card.contains(hoveredImageUploadContext.container))) {
            hoveredImageUploadContext = null;
        }

        queueCardImagesForRecovery(uniqueCards);

        uniqueCards.forEach((card) => {
            selectedShotCards.delete(card);
            card.classList.remove('multi-selected');
            card.style.opacity = '0';
            card.style.transform = 'scale(0.95)';
        });
        refreshMultiSelectPanel();

        const historyLabel = uniqueCards.length > 1
            ? `删除 ${uniqueCards.length} 个分镜`
            : '删除分镜';
        registerPendingDeletionTask(200, () => {
            uniqueCards.forEach((card) => {
                if (card.isConnected) {
                    card.remove();
                }
            });
            reconcileShotUnits();
            updateShotNumbers();
            commitEditorChange(historyLabel);
            if (exitMultiSelectAfterDone) {
                setMultiSelectMode(false);
            }
        });
    }

    function deleteSelectedShotsWithConfirm() {
        if (editorReadOnly) {
            return;
        }
        const selectedCards = getSelectedShotCardsInDomOrder();
        if (selectedCards.length === 0) {
            return;
        }
        if (shouldConfirmShotDeletion(selectedCards)) {
            const confirmed = window.confirm(`确认批量删除已选中的 ${selectedCards.length} 个镜头？`);
            if (!confirmed) {
                return;
            }
        }
        deleteShotCards(selectedCards, { exitMultiSelectAfterDone: true });
    }

    function moveSelectedShotsToScene(sceneIndex) {
        if (editorReadOnly) {
            return;
        }
        const segments = getSceneSegments();
        if (segments.length < 2) {
            return;
        }

        const targetScene = segments.find((segment) => segment.index === sceneIndex);
        if (!targetScene) {
            return;
        }

        const selectedCards = getSelectedShotCardsInDomOrder();
        if (selectedCards.length === 0) {
            return;
        }

        let insertBefore = null;
        if (targetScene.divider) {
            insertBefore = targetScene.divider.nextElementSibling;
            while (insertBefore && !insertBefore.classList.contains('scene-divider') && !insertBefore.classList.contains('scene-divider-trigger')) {
                insertBefore = insertBefore.nextElementSibling;
            }
        } else {
            insertBefore = ensureSceneDividerTrigger();
        }

        selectedCards.forEach((card) => {
            storyboardGrid.insertBefore(card, insertBefore);
        });

        updateShotNumbers();
        commitEditorChange('移动镜头到其他场');
        setMultiSelectMode(false);
    }

    function refreshMoveTargets() {
        multiSelectMoveList.innerHTML = '';
        const scenes = getSceneSegments();
        const selectedCards = getSelectedShotCardsInDomOrder();
        const selectedSceneIndexes = new Set();
        selectedCards.forEach((card) => {
            const index = getSceneIndexForCard(card, scenes);
            if (index >= 0) {
                selectedSceneIndexes.add(index);
            }
        });
        const singleSourceScene = selectedSceneIndexes.size === 1
            ? Array.from(selectedSceneIndexes)[0]
            : -1;

        const addDisabledMoveOption = (text) => {
            const disabledBtn = document.createElement('button');
            disabledBtn.type = 'button';
            disabledBtn.className = 'multi-select-action-btn is-disabled';
            disabledBtn.textContent = text;
            disabledBtn.disabled = true;
            multiSelectMoveList.appendChild(disabledBtn);
        };

        if (scenes.length < 2) {
            addDisabledMoveOption('批量移动到其他场（需至少 2 场）');
            return;
        }

        let optionCount = 0;
        scenes.forEach((scene) => {
            if (singleSourceScene >= 0 && scene.index === singleSourceScene) {
                return;
            }
            const moveBtn = document.createElement('button');
            moveBtn.type = 'button';
            moveBtn.className = 'multi-select-action-btn';
            moveBtn.textContent = `移动到 ${scene.label}`;
            moveBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                moveSelectedShotsToScene(scene.index);
            });
            multiSelectMoveList.appendChild(moveBtn);
            optionCount += 1;
        });

        if (optionCount === 0) {
            addDisabledMoveOption('没有可移动的其他场');
        }
    }

    function refreshMultiSelectPanel(clientX = null, clientY = null) {
        pruneSelectedShotCards();
        if (!isMultiSelectMode || selectedShotCards.size === 0) {
            hideMultiSelectPanel();
            return;
        }
        const selectedCards = getSelectedShotCardsInDomOrder();
        const canGroup = selectedCards.length >= 2 && areShotCardsContiguousInSameScene(selectedCards);
        multiSelectGroupBtn.disabled = !canGroup;
        multiSelectGroupBtn.classList.toggle('is-disabled', !canGroup);
        multiSelectGroupBtn.title = canGroup
            ? '让这些卡片共享同一个镜头序号'
            : '请选择同一场内连续的卡片';
        multiSelectUngroupBtn.classList.toggle(
            'hidden',
            !selectedCards.some(isShotCardGrouped)
        );
        refreshMoveTargets();
        showMultiSelectPanelAt(clientX, clientY);
    }

    function toggleShotCardSelection(card, clientX, clientY) {
        if (!card || !card.classList.contains('shot-card')) {
            return;
        }
        if (selectedShotCards.has(card)) {
            selectedShotCards.delete(card);
            card.classList.remove('multi-selected');
        } else {
            selectedShotCards.add(card);
            card.classList.add('multi-selected');
        }
        refreshMultiSelectPanel(clientX, clientY);
    }

    function setMultiSelectMode(enabled) {
        const nextEnabled = Boolean(enabled);
        if (isMultiSelectMode === nextEnabled) {
            refreshMultiSelectPanel();
            return;
        }

        if (nextEnabled && hoveredShotUnitId) {
            setShotGroupHoverState(hoveredShotUnitId, false);
        }
        isMultiSelectMode = nextEnabled;
        storyboardGrid.classList.toggle('is-multi-select', isMultiSelectMode);
        if (storyboardSortable) {
            storyboardSortable.option('disabled', isMultiSelectMode || editorReadOnly);
        }
        if (!isMultiSelectMode) {
            clearSelectedShotCards();
        } else {
            refreshMultiSelectPanel();
        }
        updateMultiSelectToggleButton();
    }

    function refreshSceneDividerShotCounts() {
        getAllSceneDividers().forEach((divider) => {
            const countNode = divider.querySelector('.scene-divider-shot-count');
            if (!countNode) {
                return;
            }

            const cards = getFollowingSceneCards(divider);
            const shotCount = cards.length;
            const totalSeconds = sumSceneCardsDuration(cards);
            const formattedDuration = formatShotDurationNumber(totalSeconds);

            countNode.textContent = `${shotCount}镜`;

            const durationNode = divider.querySelector('.scene-divider-duration');
            if (durationNode) {
                durationNode.textContent = `${formattedDuration}s`;
                durationNode.dataset.empty = String(totalSeconds <= 0);
            }

            const metaNode = divider.querySelector('.scene-divider-meta');
            if (metaNode) {
                metaNode.setAttribute('aria-label', `本场 ${shotCount} 个镜头，共 ${formattedDuration} 秒`);
            }
        });
    }

    function applySceneDividerCollapsedState(divider, collapsed, shouldSave = false) {
        if (!divider) {
            return;
        }

        divider.dataset.collapsed = collapsed ? 'true' : 'false';
        divider.classList.toggle('is-collapsed', collapsed);

        const toggleBtn = divider.querySelector('.scene-divider-toggle-btn');
        if (toggleBtn) {
            toggleBtn.textContent = collapsed ? '▸' : '▾';
            toggleBtn.title = collapsed ? '展开该场' : '折叠该场';
            toggleBtn.setAttribute('aria-label', collapsed ? '展开该场' : '折叠该场');
            toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        }

        const sceneCards = getFollowingSceneCards(divider);
        sceneCards.forEach((card) => {
            card.classList.toggle('scene-collapsed-hidden', collapsed);
        });

        if (shouldSave) {
            scheduleSyncProjectHeaderWidth(false);
            scheduleSyncSceneHeaderInputByViewport();
        }
        scheduleSyncShotGroupFrames();

        if (shouldSave && !isRestoringState) {
            commitEditorChange(collapsed ? '折叠场次' : '展开场次');
        }
    }

    function applyAllSceneDividerStates() {
        storyboardGrid.querySelectorAll('.shot-card.scene-collapsed-hidden').forEach((card) => {
            card.classList.remove('scene-collapsed-hidden');
        });

        getAllSceneDividers().forEach((divider) => {
            const collapsed = divider.dataset.collapsed === 'true';
            applySceneDividerCollapsedState(divider, collapsed, false);
        });
    }

    function addSceneDividerFromTrigger() {
        runEditorTransaction('添加场分界线', () => {
            const existingDividers = getAllSceneDividers();
            if (existingDividers.length === 0) {
                addSceneDivider({ animate: false, shouldSave: false, insertAtTop: true, dividerData: { label: '第1场' } });
            }
            addSceneDivider({ animate: true, shouldSave: true });
        });
    }

    function removeOnlyLeadingSceneDividerIfNeeded() {
        const allDividers = getAllSceneDividers();
        if (allDividers.length !== 1) {
            return false;
        }

        const trigger = ensureSceneDividerTrigger();
        const firstContentItem = Array.from(storyboardGrid.children).find((child) => (
            child !== trigger && !child.classList.contains('shot-group-frame-layer')
        ));
        if (!firstContentItem || !firstContentItem.classList.contains('scene-divider')) {
            return false;
        }

        firstContentItem.remove();
        return true;
    }

    function ensureFirstSceneDividerWhenSegmented() {
        const allDividers = getAllSceneDividers();
        if (allDividers.length === 0) {
            return false;
        }

        const trigger = ensureSceneDividerTrigger();
        const firstContentItem = Array.from(storyboardGrid.children).find((child) => (
            child !== trigger
            && !child.classList.contains('shot-group-frame-layer')
            && !child.classList.contains('card-insert-layer')
        ));
        if (firstContentItem && firstContentItem.classList.contains('scene-divider')) {
            return false;
        }

        const leadingDivider = createSceneDividerElement(false, { label: '第1场' });
        prependStoryboardItem(leadingDivider);
        applySceneDividerCollapsedState(leadingDivider, false, false);
        return true;
    }

    function ensureSceneDividerTrigger() {
        if (!storyboardGrid) {
            return null;
        }

        if (sceneDividerTriggerEl && sceneDividerTriggerEl.isConnected) {
            return sceneDividerTriggerEl;
        }

        const existingTrigger = storyboardGrid.querySelector('.scene-divider-trigger');
        if (existingTrigger) {
            sceneDividerTriggerEl = existingTrigger;
            return sceneDividerTriggerEl;
        }

        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'scene-divider-trigger';
        trigger.innerHTML = '<span class="scene-divider-trigger-label">点击添加场划分线</span>';
        trigger.addEventListener('click', () => {
            addSceneDividerFromTrigger();
        });
        storyboardGrid.appendChild(trigger);
        sceneDividerTriggerEl = trigger;
        return sceneDividerTriggerEl;
    }

    function placeSceneDividerTriggerAtEnd() {
        const trigger = ensureSceneDividerTrigger();
        if (trigger && trigger.parentElement === storyboardGrid && storyboardGrid.lastElementChild !== trigger) {
            storyboardGrid.appendChild(trigger);
        }
    }

    function appendStoryboardItem(node) {
        const trigger = ensureSceneDividerTrigger();
        if (trigger && trigger.parentElement === storyboardGrid) {
            storyboardGrid.insertBefore(node, trigger);
            return;
        }
        storyboardGrid.appendChild(node);
    }

    function prependStoryboardItem(node) {
        const trigger = ensureSceneDividerTrigger();
        const firstContentChild = Array.from(storyboardGrid.children).find((child) => (
            child !== trigger
            && !child.classList.contains('shot-group-frame-layer')
            && !child.classList.contains('card-insert-layer')
        ));
        if (firstContentChild) {
            storyboardGrid.insertBefore(node, firstContentChild);
            return;
        }
        if (trigger && trigger.parentElement === storyboardGrid) {
            storyboardGrid.insertBefore(node, trigger);
            return;
        }
        storyboardGrid.appendChild(node);
    }

    function serializeStoryboardItem(item) {
        if (!item || !item.classList) {
            return null;
        }

        if (item.classList.contains('shot-card')) {
            return serializeCard(item);
        }
        if (item.classList.contains('scene-divider')) {
            const label = item.querySelector('.scene-divider-label-text');
            return {
                type: 'scene-divider',
                label: normalizeSceneDividerLabel(label?.textContent || ''),
                collapsed: item.dataset.collapsed === 'true',
                cardId: String(item.dataset.cardId || '').trim()
            };
        }
        return null;
    }

    function startSceneDragContext(divider) {
        if (!divider) {
            return;
        }

        const cards = getFollowingSceneCards(divider);
        draggingSceneContext = { divider, cards };
        divider.classList.add('is-scene-dragging');
        cards.forEach((card) => card.classList.add('scene-drag-follow'));
    }

    function moveSceneCardsAfterDraggedDivider() {
        if (!draggingSceneContext || !draggingSceneContext.divider) {
            return;
        }

        const { divider, cards } = draggingSceneContext;
        for (let i = cards.length - 1; i >= 0; i -= 1) {
            storyboardGrid.insertBefore(cards[i], divider.nextSibling);
        }
    }

    function clearSceneDragContext() {
        if (!draggingSceneContext) {
            return;
        }

        draggingSceneContext.divider?.classList.remove('is-scene-dragging');
        draggingSceneContext.cards?.forEach((card) => {
            card.classList.remove('scene-drag-follow');
        });
        draggingSceneContext = null;
    }

    function createSceneDividerElement(animate = true, dividerData = null) {
        const divider = document.createElement('div');
        divider.className = 'scene-divider';
        divider.dataset.collapsed = 'false';
        divider.dataset.cardId = normalizeCardId(dividerData?.cardId) || createStableCardId('div-');

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'scene-divider-toggle-btn';
        toggleBtn.textContent = '▾';
        toggleBtn.title = '折叠该场';
        toggleBtn.setAttribute('aria-label', '折叠该场');
        toggleBtn.setAttribute('aria-expanded', 'true');

        const lineLeft = document.createElement('div');
        lineLeft.className = 'scene-divider-line scene-divider-drag-zone';
        lineLeft.title = '拖动调整场顺序';

        const label = document.createElement('div');
        label.className = 'scene-divider-label';
        const labelText = document.createElement('span');
        labelText.className = 'scene-divider-label-text';
        labelText.contentEditable = editorReadOnly ? 'false' : 'true';
        labelText.setAttribute('aria-readonly', editorReadOnly ? 'true' : 'false');
        labelText.dataset.placeholder = '点击添加场次描述';
        labelText.setAttribute('role', 'textbox');
        labelText.setAttribute('aria-label', '场次描述');
        const meta = document.createElement('span');
        meta.className = 'scene-divider-meta';
        const shotCount = document.createElement('span');
        shotCount.className = 'scene-divider-shot-count';
        shotCount.textContent = '0镜';
        const metaSep = document.createElement('span');
        metaSep.className = 'scene-divider-meta-sep';
        metaSep.setAttribute('aria-hidden', 'true');
        metaSep.textContent = '·';
        const duration = document.createElement('span');
        duration.className = 'scene-divider-duration';
        duration.dataset.empty = 'true';
        duration.textContent = '0s';
        meta.append(shotCount, metaSep, duration);
        label.appendChild(labelText);
        label.appendChild(meta);

        const lineRight = document.createElement('div');
        lineRight.className = 'scene-divider-line scene-divider-drag-zone';
        lineRight.title = '拖动调整场顺序';

        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'scene-divider-delete-btn';
        deleteBtn.title = '删除场划分线';
        deleteBtn.setAttribute('aria-label', '删除场划分线');
        deleteBtn.innerHTML = '&times;';

        const initialLabel = normalizeSceneDividerLabel(dividerData?.label || '');
        if (initialLabel) {
            labelText.textContent = initialLabel;
        }

        toggleBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            const nextCollapsed = divider.dataset.collapsed !== 'true';
            applySceneDividerCollapsedState(divider, nextCollapsed, true);
        });

        // 手机查看模式：点整条分割线也能折叠/展开该场，方便单手操作
        divider.addEventListener('click', (event) => {
            if (!isMobileView) return;
            if (event.target.closest('.scene-divider-toggle-btn, .scene-divider-delete-btn')) return;
            const nextCollapsed = divider.dataset.collapsed !== 'true';
            applySceneDividerCollapsedState(divider, nextCollapsed, true);
        });

        labelText.addEventListener('keydown', (event) => {
            if (editorReadOnly) {
                return;
            }
            if (event.key === 'Enter') {
                event.preventDefault();
                labelText.blur();
            }
        });
        const dividerHistoryKey = `scene-divider-label:${++editorCardKeySequence}`;
        labelText.addEventListener('blur', () => {
            if (editorReadOnly) {
                return;
            }
            const normalized = normalizeSceneDividerLabel(labelText.textContent || '');
            labelText.textContent = normalized;
            scheduleSyncSceneHeaderInputByViewport();
            if (!isRestoringState) {
                commitEditorChange('修改场次标题', { mergeKey: dividerHistoryKey, immediate: false });
                sealHistoryInput();
            }
        });
        labelText.addEventListener('input', () => {
            if (editorReadOnly) {
                return;
            }
            scheduleSyncSceneHeaderInputByViewport();
            if (!isRestoringState) {
                commitEditorChange('修改场次标题', { mergeKey: dividerHistoryKey, immediate: false });
            }
        });
        label.addEventListener('click', () => {
            if (editorReadOnly) {
                return;
            }
            labelText.focus();
        });

        deleteBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            const sceneCards = getFollowingSceneCards(divider);
            if (sceneCards.length > 0) {
                const confirmed = window.confirm('确认删除这个场分界线？');
                if (!confirmed) {
                    return;
                }
            }
            divider.style.opacity = '0';
            divider.style.transform = 'translateY(-5px)';
            registerPendingDeletionTask(180, () => {
                if (divider.isConnected) {
                    divider.remove();
                }
                removeOnlyLeadingSceneDividerIfNeeded();
                updateShotNumbers();
                commitEditorChange('删除场分界线');
            });
        });

        divider.appendChild(toggleBtn);
        divider.appendChild(lineLeft);
        divider.appendChild(label);
        divider.appendChild(lineRight);
        divider.appendChild(deleteBtn);

        if (animate) {
            divider.style.opacity = '0';
            divider.style.transform = 'translateY(8px)';
            divider.style.transition = 'opacity 0.24s ease, transform 0.24s ease';
            requestAnimationFrame(() => {
                divider.style.opacity = '1';
                divider.style.transform = 'translateY(0)';
            });
        }

        return divider;
    }

    function addSceneDivider(options = {}) {
        const {
            animate = true,
            shouldSave = true,
            insertAtTop = false,
            dividerData = null
        } = options;

        const divider = createSceneDividerElement(animate, dividerData);
        if (insertAtTop) {
            prependStoryboardItem(divider);
        } else {
            appendStoryboardItem(divider);
        }

        const collapsed = Boolean(dividerData && typeof dividerData === 'object' && dividerData.collapsed);
        applySceneDividerCollapsedState(divider, collapsed, false);
        if (!isRestoringState) {
            updateShotNumbers();
        }
        if (shouldSave && !isRestoringState) {
            commitEditorChange('添加场分界线');
        }
        return divider;
    }

    function serializeCard(card) {
        const colorWrapper = card.querySelector('.color-picker-wrapper');
        const vfxCheckbox = card.querySelector('.vfx-checkbox input[type="checkbox"]');
        const shotTimeInput = card.querySelector('.shot-time-input');
        const checkedMove = card.querySelector('.shot-camera-move input[type="radio"]:checked');
        const actionText = card.querySelector('.text-action');
        const shotSizeSelect = card.querySelector('.shot-size-select');
        const cameraMovementSelect = card.querySelector('.camera-movement-select');
        const dialogueText = card.querySelector('.text-dialogue');
        const preview = card.querySelector('.shot-image-preview');
        const hasImage = preview?.style.display !== 'none' && Boolean(preview?.getAttribute('src'));

        return {
            shotUnitId: String(card.dataset.shotUnitId || '').trim() || createShotUnitId(),
            cardId: String(card.dataset.cardId || '').trim(),
            headerColor: colorWrapper?.dataset.color || '',
            vfx: Boolean(vfxCheckbox?.checked),
            timeRange: (typeof shotTimeInput?.value === 'string' ? shotTimeInput.value.trim() : '')
                || card.dataset.legacyTimeRange
                || '',
            move: checkedMove?.value || 'Static固定',
            action: getEditablePlainText(actionText),
            shotSize: shotSizeSelect?.value || '',
            cameraMovement: cameraMovementSelect?.value || '',
            camera: card.dataset.legacyCamera || '',
            dialogue: getEditablePlainText(dialogueText),
            actionHtml: getEditableFieldHtml(actionText),
            cameraHtml: card.dataset.legacyCameraHtml || '',
            dialogueHtml: getEditableFieldHtml(dialogueText),
            imageId: card.dataset.imageId || '',
            imageSrc: hasImage ? (preview?.src || '') : '',
            hasImage
        };
    }

    function cloneHistoryValue(value) {
        if (typeof structuredClone === 'function') {
            return structuredClone(value);
        }
        return JSON.parse(JSON.stringify(value));
    }

    function getActiveHistoryView() {
        if (rundownView && !rundownView.classList.contains('hidden')) {
            return 'rundown';
        }
        if (editorView && !editorView.classList.contains('hidden')) {
            return 'editor';
        }
        return 'home';
    }

    function syncKnownServerImageIds(shots) {
        knownServerImageIds.clear();
        (Array.isArray(shots) ? shots : []).forEach((shot) => {
            if (!shot || isSceneDividerShot(shot)) {
                return;
            }
            const imageId = typeof shot.imageId === 'string' ? shot.imageId.trim() : '';
            if (shot.hasImage && imageId) {
                knownServerImageIds.add(imageId);
            }
        });
    }

    function trackImageCachePromise(promise) {
        if (!promise) {
            return;
        }
        pendingImageCachePromises.add(promise);
        promise.finally(() => {
            pendingImageCachePromises.delete(promise);
        });
    }

    function queueCardImagesForRecovery(cardsOrEntries) {
        const items = Array.isArray(cardsOrEntries) ? cardsOrEntries : [cardsOrEntries];
        items.forEach((item) => {
            if (!item) {
                return;
            }
            let imageId = '';
            let imageSrc = '';
            let imageElement = null;
            if (item instanceof Element) {
                imageId = String(item.dataset.imageId || '').trim();
                imageElement = item.querySelector('.shot-image-preview');
                imageSrc = imageElement?.style.display !== 'none' ? (imageElement?.src || '') : '';
            } else {
                imageId = String(item.imageId || '').trim();
                imageSrc = typeof item.imageSrc === 'string' ? item.imageSrc : '';
                imageElement = item.imageElement || null;
            }
            if (!imageId) {
                return;
            }
            // 一旦图片准备被移除或替换，先移出已知服务端集合，防止飞行中 PUT 导致的竞态。
            knownServerImageIds.delete(imageId);
            if (!imageSrc || imageRecoveryCache.has(imageId)) {
                return;
            }
            trackImageCachePromise(
                cacheImageSourceToRecovery(imageRecoveryCache, { imageId, imageSrc, imageElement }).catch(() => false)
            );
        });
    }

    function buildHistorySnapshot() {
        const raw = buildStateSnapshot();
        const shots = (Array.isArray(raw.shots) ? raw.shots : []).map((shot) => {
            if (!shot || isSceneDividerShot(shot)) {
                return { ...shot };
            }
            const copy = { ...shot };
            const imageId = typeof copy.imageId === 'string' ? copy.imageId.trim() : '';
            if (copy.hasImage && imageId) {
                if (typeof copy.imageSrc === 'string' && copy.imageSrc.startsWith('data:image/')) {
                    imageRecoveryCache.set(imageId, copy.imageSrc);
                }
                copy.imageId = imageId;
                copy.imageSrc = '';
                copy.hasImage = true;
            } else {
                copy.imageId = '';
                copy.imageSrc = '';
                copy.hasImage = false;
            }
            return copy;
        });
        return {
            name: raw.name,
            scene: raw.scene,
            aspectRatio: raw.aspectRatio,
            shots,
            rundown: cloneHistoryValue(raw.rundown || { version: 1, days: [] })
        };
    }

    function materializeSnapshotForRender(snapshot) {
        const projectId = currentProjectId;
        const shots = (Array.isArray(snapshot?.shots) ? snapshot.shots : []).map((shot) => {
            if (!shot || isSceneDividerShot(shot)) {
                return { ...shot };
            }
            const copy = { ...shot };
            const imageId = typeof copy.imageId === 'string' ? copy.imageId.trim() : '';
            if (copy.hasImage && imageId) {
                if (knownServerImageIds.has(imageId) && projectId) {
                    copy.imageSrc = `/api/projects/${projectId}/images/${encodeURIComponent(imageId)}`;
                } else if (imageRecoveryCache.has(imageId)) {
                    copy.imageSrc = imageRecoveryCache.get(imageId);
                } else if (projectId) {
                    copy.imageSrc = `/api/projects/${projectId}/images/${encodeURIComponent(imageId)}`;
                } else {
                    copy.hasImage = false;
                    copy.imageId = '';
                    copy.imageSrc = '';
                }
            } else {
                copy.hasImage = false;
                copy.imageId = '';
                copy.imageSrc = '';
            }
            return copy;
        });
        return {
            name: snapshot?.name || '',
            scene: snapshot?.scene || '',
            aspectRatio: snapshot?.aspectRatio || '16/9',
            shots,
            rundown: cloneHistoryValue(snapshot?.rundown || { version: 1, days: [] })
        };
    }

    function updateHistoryButtons() {
        const editable = Boolean(currentProjectId && !editorReadOnly && !saveConflictActive);
        const editorState = projectHistory.getState('editor');
        const rundownState = projectHistory.getState('rundown');

        const editorUndoTitle = editorState.canUndo && editorState.undoLabel
            ? `撤销：${editorState.undoLabel} (${UNDO_SHORTCUT_LABEL})`
            : `撤销 (${UNDO_SHORTCUT_LABEL})`;
        const editorRedoTitle = editorState.canRedo && editorState.redoLabel
            ? `重做：${editorState.redoLabel} (${REDO_SHORTCUT_LABEL})`
            : `重做 (${REDO_SHORTCUT_LABEL})`;
        if (undoBtn) {
            undoBtn.disabled = !editable || !editorState.canUndo;
            undoBtn.title = editorUndoTitle;
            undoBtn.setAttribute('aria-label', editorUndoTitle);
        }
        if (redoBtn) {
            redoBtn.disabled = !editable || !editorState.canRedo;
            redoBtn.title = editorRedoTitle;
            redoBtn.setAttribute('aria-label', editorRedoTitle);
        }

        const rundownUndoTitle = rundownState.canUndo && rundownState.undoLabel
            ? `撤销：${rundownState.undoLabel} (${UNDO_SHORTCUT_LABEL})`
            : `撤销 (${UNDO_SHORTCUT_LABEL})`;
        const rundownRedoTitle = rundownState.canRedo && rundownState.redoLabel
            ? `重做：${rundownState.redoLabel} (${REDO_SHORTCUT_LABEL})`
            : `重做 (${REDO_SHORTCUT_LABEL})`;
        rundownController.setHistoryState({
            canUndo: editable && rundownState.canUndo,
            canRedo: editable && rundownState.canRedo,
            undoTitle: rundownUndoTitle,
            redoTitle: rundownRedoTitle
        });
    }

    function cancelPendingDeletionTasks() {
        pendingDeletionTasks.forEach((task) => {
            clearTimeout(task.timerId);
        });
        pendingDeletionTasks.clear();
    }

    function flushPendingDeletionTasks() {
        if (pendingDeletionTasks.size === 0) {
            return;
        }
        const tasks = Array.from(pendingDeletionTasks);
        pendingDeletionTasks.clear();
        tasks.forEach((task) => {
            clearTimeout(task.timerId);
            task.flush();
        });
    }

    function registerPendingDeletionTask(delayMs, flush) {
        const task = {
            timerId: null,
            flush: () => {
                if (!pendingDeletionTasks.has(task)) {
                    return;
                }
                pendingDeletionTasks.delete(task);
                flush();
            }
        };
        task.timerId = setTimeout(() => {
            task.flush();
        }, delayMs);
        pendingDeletionTasks.add(task);
        return task;
    }

    function clearPendingHistoryInputTimer() {
        if (historyInputTimer) {
            clearTimeout(historyInputTimer);
            historyInputTimer = null;
        }
        pendingHistoryInputMeta = null;
    }

    function flushPendingHistoryInput({ seal = true } = {}) {
        if (historyInputTimer) {
            clearTimeout(historyInputTimer);
            historyInputTimer = null;
        }
        const meta = pendingHistoryInputMeta;
        pendingHistoryInputMeta = null;
        if (meta && !isRestoringState && currentProjectId && !editorReadOnly && !saveConflictActive) {
            projectHistory.record(buildHistorySnapshot(), {
                label: meta.label,
                view: meta.view,
                mergeKey: meta.mergeKey,
                immediate: false
            });
        }
        if (seal) {
            projectHistory.seal();
        }
    }

    function sealHistoryInput() {
        flushPendingHistoryInput({ seal: true });
    }

    function recordHistoryCheckpoint(label, options = {}) {
        if (isRestoringState || !currentProjectId || editorReadOnly || saveConflictActive) {
            return;
        }
        const view = options.view === 'rundown' ? 'rundown' : 'editor';
        const mergeKey = typeof options.mergeKey === 'string' && options.mergeKey ? options.mergeKey : null;
        const immediate = options.immediate === true || !mergeKey;

        if (projectHistory.isInTransaction()) {
            return;
        }

        if (immediate) {
            flushPendingHistoryInput({ seal: true });
            projectHistory.record(buildHistorySnapshot(), {
                label,
                view,
                mergeKey: null,
                immediate: true
            });
            return;
        }

        if (pendingHistoryInputMeta && (pendingHistoryInputMeta.mergeKey !== mergeKey || pendingHistoryInputMeta.view !== view)) {
            flushPendingHistoryInput({ seal: true });
        }

        pendingHistoryInputMeta = { label, view, mergeKey };
        if (historyInputTimer) {
            clearTimeout(historyInputTimer);
        }
        historyInputTimer = setTimeout(() => {
            historyInputTimer = null;
            const meta = pendingHistoryInputMeta;
            pendingHistoryInputMeta = null;
            if (!meta || isRestoringState || !currentProjectId || editorReadOnly || saveConflictActive) {
                return;
            }
            projectHistory.record(buildHistorySnapshot(), {
                label: meta.label,
                view: meta.view,
                mergeKey: meta.mergeKey,
                immediate: false
            });
        }, 240);
    }

    function commitEditorChange(label, options = {}) {
        recordHistoryCheckpoint(label, { view: 'editor', ...options });
        scheduleSaveState();
    }

    function runEditorTransaction(label, action) {
        if (isRestoringState || !currentProjectId || editorReadOnly || saveConflictActive) {
            return action();
        }
        flushPendingDeletionTasks();
        flushPendingHistoryInput({ seal: true });
        projectHistory.beginTransaction({ label, view: 'editor' });
        try {
            return action();
        } finally {
            const changed = projectHistory.endTransaction(() => buildHistorySnapshot(), { label, view: 'editor' });
            if (changed) {
                scheduleSaveState();
            }
        }
    }

    function resetProjectHistoryState() {
        cancelPendingDeletionTasks();
        clearPendingHistoryInputTimer();
        pendingImageCachePromises.clear();
        imageRecoveryCache.clear();
        knownServerImageIds.clear();
        projectHistory.clear();
        updateHistoryButtons();
    }

    function applyHistorySnapshot(result, direction) {
        if (!result || !result.snapshot || !currentProjectId) {
            return;
        }
        const activeView = getActiveHistoryView();
        const scrollX = window.scrollX;
        const scrollY = window.scrollY;
        const materialized = materializeSnapshotForRender(result.snapshot);

        closeAllColorPalettes();
        hideTextColorPalette();
        addDropdownMenu.classList.remove('show');
        exportDropdownMenu.classList.remove('show');
        exportDropdownToggle.setAttribute('aria-expanded', 'false');

        renderEditorSnapshot(materialized, { seedEmptyProject: false });
        currentRundown = materialized.rundown;
        if (currentProject) {
            currentProject = {
                ...currentProject,
                name: materialized.name,
                scene: materialized.scene,
                aspectRatio: materialized.aspectRatio,
                shots: materialized.shots,
                rundown: currentRundown
            };
        }
        if (activeView === 'rundown') {
            rundownController.applyRundownState(currentRundown, currentProject);
        } else {
            rundownController.acceptSavedRundown(currentRundown);
        }

        scheduleSaveState();
        updateHistoryButtons();

        requestAnimationFrame(() => {
            window.scrollTo(scrollX, scrollY);
        });

        const verb = direction === 'redo' ? '已重做' : '已撤销';
        const scopePrefix = activeView === 'editor' && result.view === 'rundown' ? '（拍摄计划）' : '';
        showClipboardToast(`${verb}${scopePrefix}：${result.label}`);
    }

    // =========================================================
    // 个人增量撤销 / 重做：只把「本人这一步」的补丁应用到 DOM
    // =========================================================

    function extractDeltaLockKeys(deltaOps) {
        const keys = new Set();
        (Array.isArray(deltaOps) ? deltaOps : []).forEach((op) => {
            if (!op || typeof op.type !== 'string') return;
            if (op.type === 'update-meta') {
                keys.add('meta');
                return;
            }
            if (op.type === 'upsert-item') {
                const cardId = normalizeCardId(op.item?.cardId);
                if (cardId) keys.add(`card:${cardId}`);
                return;
            }
            if (op.type === 'delete-items') {
                (op.cardIds || []).forEach((id) => {
                    const cardId = normalizeCardId(id);
                    if (cardId) keys.add(`card:${cardId}`);
                });
                return;
            }
            if (op.type === 'reorder-items') {
                keys.add('order');
                return;
            }
            if (op.type === 'update-rundown') {
                keys.add('rundown');
            }
        });
        return keys;
    }

    function findBlockingRemoteLockKey(deltaOps) {
        const keys = extractDeltaLockKeys(deltaOps);
        for (const key of keys) {
            if (remoteItemLocks.has(key)) {
                return key;
            }
        }
        return '';
    }

    function getStoryboardContentNodes() {
        if (!storyboardGrid) return [];
        return Array.from(storyboardGrid.children).filter((node) => (
            node.classList.contains('shot-card') || node.classList.contains('scene-divider')
        ));
    }

    function createStoryboardItemForData(item) {
        if (isSceneDividerShot(item)) {
            return addSceneDivider({ animate: false, shouldSave: false, dividerData: item });
        }
        return addShot(false, item);
    }

    function updateStoryboardItemInPlace(existingEl, item) {
        if (!existingEl || !existingEl.isConnected) {
            return null;
        }
        const replacement = createStoryboardItemForData(item);
        if (replacement && existingEl.isConnected) {
            existingEl.replaceWith(replacement);
        }
        return replacement;
    }

    function repositionStoryboardItem(node, op) {
        if (!node || node.parentElement !== storyboardGrid) return;
        const others = getStoryboardContentNodes().filter((el) => el !== node);
        const afterId = normalizeCardId(op?.afterCardId);
        if (afterId) {
            const index = others.findIndex((el) => normalizeCardId(el.dataset.cardId) === afterId);
            if (index >= 0) {
                const next = others[index + 1] || null;
                if (next) storyboardGrid.insertBefore(node, next);
                else appendStoryboardItem(node);
                return;
            }
        }
        const beforeId = normalizeCardId(op?.beforeCardId);
        if (beforeId) {
            const target = others.find((el) => normalizeCardId(el.dataset.cardId) === beforeId);
            if (target) {
                storyboardGrid.insertBefore(node, target);
                return;
            }
        }
        const insertIndex = Number.isInteger(op?.insertIndex) ? op.insertIndex : -1;
        if (insertIndex >= 0) {
            const target = others[insertIndex] || null;
            if (target) {
                storyboardGrid.insertBefore(node, target);
                return;
            }
        }
        appendStoryboardItem(node);
    }

    function applyHistoryReorder(orderedCardIds) {
        const ordered = (Array.isArray(orderedCardIds) ? orderedCardIds : [])
            .map((id) => normalizeCardId(id))
            .filter(Boolean);
        if (ordered.length === 0) {
            return;
        }
        const byId = new Map();
        getStoryboardContentNodes().forEach((node) => {
            const id = normalizeCardId(node.dataset.cardId);
            if (id && !byId.has(id)) byId.set(id, node);
        });
        const desired = ordered
            .map((id) => byId.get(id))
            .filter((node) => node && node.isConnected);
        desired.forEach((node, index) => {
            if (index === 0) {
                const first = getStoryboardContentNodes()[0];
                if (first === node) return;
                if (first) storyboardGrid.insertBefore(node, first);
                else appendStoryboardItem(node);
                return;
            }
            const prev = desired[index - 1];
            if (!prev) return;
            if (node.previousElementSibling === prev) return;
            storyboardGrid.insertBefore(node, prev.nextSibling);
        });
    }

    function applyHistoryDeltaOps(deltaOps, result, direction) {
        if (!currentProjectId || !result) {
            return;
        }
        const ops = Array.isArray(deltaOps) ? deltaOps : [];
        const scrollX = window.scrollX;
        const scrollY = window.scrollY;
        let rundownTouched = false;

        isRestoringState = true;
        try {
            ops.forEach((op) => {
                if (!op || typeof op.type !== 'string') return;
                if (op.type === 'update-meta') {
                    if (Object.prototype.hasOwnProperty.call(op, 'name') && projectInput) {
                        projectInput.value = op.name || '';
                    }
                    if (Object.prototype.hasOwnProperty.call(op, 'scene') && sceneInput) {
                        sceneInput.value = op.scene || '';
                    }
                    if (Object.prototype.hasOwnProperty.call(op, 'aspectRatio') && aspectRatioSelect) {
                        const target = op.aspectRatio || '16/9';
                        const hasOption = Array.from(aspectRatioSelect.options).some((option) => option.value === target);
                        aspectRatioSelect.value = hasOption ? target : '16/9';
                        document.documentElement.style.setProperty('--shot-aspect', aspectRatioSelect.value);
                    }
                    return;
                }
                if (op.type === 'delete-items') {
                    const ids = new Set((op.cardIds || []).map((id) => normalizeCardId(id)).filter(Boolean));
                    if (ids.size === 0) return;
                    getStoryboardContentNodes().forEach((node) => {
                        if (ids.has(normalizeCardId(node.dataset.cardId)) && node.isConnected) {
                            node.remove();
                        }
                    });
                    return;
                }
                if (op.type === 'upsert-item') {
                    const item = op.item;
                    const cardId = normalizeCardId(item?.cardId);
                    if (!cardId) return;
                    const existing = getStoryboardContentNodes().find(
                        (node) => normalizeCardId(node.dataset.cardId) === cardId
                    );
                    if (existing) {
                        updateStoryboardItemInPlace(existing, item);
                        return;
                    }
                    const node = createStoryboardItemForData(item);
                    repositionStoryboardItem(node, op);
                    return;
                }
                if (op.type === 'reorder-items') {
                    applyHistoryReorder(op.orderedCardIds);
                    return;
                }
                if (op.type === 'update-rundown') {
                    currentRundown = cloneHistoryValue(op.rundown || { version: 1, days: [] });
                    rundownTouched = true;
                }
            });
        } finally {
            isRestoringState = false;
        }

        if (currentProject) {
            const domSnapshot = buildStateSnapshot();
            currentProject = {
                ...currentProject,
                name: domSnapshot.name,
                scene: domSnapshot.scene,
                aspectRatio: domSnapshot.aspectRatio,
                shots: domSnapshot.shots,
                rundown: currentRundown
            };
        }

        if (rundownTouched) {
            if (getActiveHistoryView() === 'rundown') {
                rundownController.applyRundownState(currentRundown, currentProject);
            } else {
                rundownController.acceptSavedRundown(currentRundown);
            }
        }

        updateShotNumbers();
        applyEditorAccess();
        projectHistory.syncRemoteBase(buildHistorySnapshot());
        scheduleSaveState();

        requestAnimationFrame(() => {
            window.scrollTo(scrollX, scrollY);
        });

        const verb = direction === 'redo' ? '已重做' : '已撤销';
        const scopePrefix = getActiveHistoryView() === 'editor' && result.view === 'rundown' ? '（拍摄计划）' : '';
        showClipboardToast(`${verb}${scopePrefix}：${result.label}`);
    }

    function performUndo() {
        if (!currentProjectId || editorReadOnly || saveConflictActive) {
            return false;
        }
        const activeView = getActiveHistoryView();
        if (activeView !== 'editor' && activeView !== 'rundown') {
            return false;
        }
        flushPendingDeletionTasks();
        flushPendingHistoryInput({ seal: true });
        const preview = projectHistory.peekUndo(activeView);
        if (!preview) {
            return false;
        }
        const deltaOps = computeProjectDiffOps(
            materializeSnapshotForRender(preview.previousSnapshot),
            materializeSnapshotForRender(preview.snapshot)
        );
        const blockedKey = findBlockingRemoteLockKey(deltaOps);
        if (blockedKey) {
            const lock = remoteItemLocks.get(blockedKey);
            const holder = lock?.displayName || lock?.username || '协作者';
            showClipboardToast(`${holder} 正在编辑该卡片，暂时无法撤销`);
            return false;
        }
        const result = projectHistory.undo(activeView);
        if (!result) {
            return false;
        }
        applyHistoryDeltaOps(deltaOps, result, 'undo');
        return true;
    }

    function performRedo() {
        if (!currentProjectId || editorReadOnly || saveConflictActive) {
            return false;
        }
        const activeView = getActiveHistoryView();
        if (activeView !== 'editor' && activeView !== 'rundown') {
            return false;
        }
        flushPendingDeletionTasks();
        flushPendingHistoryInput({ seal: true });
        const preview = projectHistory.peekRedo(activeView);
        if (!preview) {
            return false;
        }
        const deltaOps = computeProjectDiffOps(
            materializeSnapshotForRender(preview.previousSnapshot),
            materializeSnapshotForRender(preview.snapshot)
        );
        const blockedKey = findBlockingRemoteLockKey(deltaOps);
        if (blockedKey) {
            const lock = remoteItemLocks.get(blockedKey);
            const holder = lock?.displayName || lock?.username || '协作者';
            showClipboardToast(`${holder} 正在编辑该卡片，暂时无法重做`);
            return false;
        }
        const result = projectHistory.redo(activeView);
        if (!result) {
            return false;
        }
        applyHistoryDeltaOps(deltaOps, result, 'redo');
        return true;
    }

    function buildStateSnapshot() {
        const perfMeta = { shotItems: 0, outputShots: 0 };
        return perfMeasureSync('buildStateSnapshot', () => {
            const shotItems = Array.from(storyboardGrid.children)
                .filter((item) => !item.classList.contains('scene-divider-trigger'));
            perfMeta.shotItems = shotItems.length;
            const shots = shotItems
                .map(serializeStoryboardItem)
                .filter(Boolean);
            perfMeta.outputShots = shots.length;
            return {
                name: projectInput ? projectInput.value : '',
                scene: currentProject?.scene ?? lastSyncedSnapshot?.scene ?? '',
                aspectRatio: aspectRatioSelect ? aspectRatioSelect.value : '16/9',
                shots,
                rundown: currentRundown
            };
        }, () => perfMeta);
    }

    function syncSavedImageReferences(payloadShots, savedShots, saveProjectId) {
        if (currentProjectId !== saveProjectId) {
            return;
        }

        const savedById = new Map();
        (Array.isArray(savedShots) ? savedShots : []).forEach((shot) => {
            if (!shot || isSceneDividerShot(shot)) return;
            const cardId = normalizeCardId(shot.cardId);
            if (cardId && !savedById.has(cardId)) savedById.set(cardId, shot);
        });
        const payloadById = new Map();
        (Array.isArray(payloadShots) ? payloadShots : []).forEach((shot) => {
            if (!shot || isSceneDividerShot(shot)) return;
            const cardId = normalizeCardId(shot.cardId);
            if (cardId && !payloadById.has(cardId)) payloadById.set(cardId, shot);
        });

        storyboardGrid.querySelectorAll('.shot-card').forEach((card) => {
            const cardId = normalizeCardId(card.dataset.cardId);
            if (!cardId) return;
            const savedShot = savedById.get(cardId);
            const payloadShot = payloadById.get(cardId);
            if (!payloadShot || !savedShot) {
                return;
            }

            const payloadImageId = typeof payloadShot.imageId === 'string' ? payloadShot.imageId : '';
            if ((card.dataset.imageId || '') !== payloadImageId) {
                return;
            }

            const preview = card.querySelector('.shot-image-preview');
            const placeholder = card.querySelector('.image-placeholder');
            const imageContainer = card.querySelector('.shot-image-container');
            const savedImageId = typeof savedShot.imageId === 'string' ? savedShot.imageId : '';
            const savedImageSrc = typeof savedShot.imageSrc === 'string' ? savedShot.imageSrc : '';
            if (savedShot.hasImage && savedImageId && savedImageSrc) {
                card.dataset.imageId = savedImageId;
                preview.src = savedImageSrc;
                preview.style.display = 'block';
                placeholder.style.display = 'none';
                imageContainer.classList.add('has-image');
                return;
            }

            delete card.dataset.imageId;
            preview.src = '';
            preview.style.display = 'none';
            placeholder.style.display = 'flex';
            imageContainer.classList.remove('has-image');
        });
    }

    function collectSaveMergeProtection() {
        const protectedCardIds = new Set();
        const focusInfo = getCardLockInfo(document.activeElement);
        if (focusInfo) protectedCardIds.add(focusInfo.cardId);
        if (collabClient && typeof collabClient.getHeldLocks === 'function') {
            collabClient.getHeldLocks().forEach((key) => {
                if (typeof key === 'string' && key.startsWith('card:')) {
                    const cardId = normalizeCardId(key.slice(5));
                    if (cardId) protectedCardIds.add(cardId);
                }
            });
        }
        if (activeLockItemKey.startsWith('card:')) {
            const cardId = normalizeCardId(activeLockItemKey.slice(5));
            if (cardId) protectedCardIds.add(cardId);
        }
        let protectMeta = isMetaFocused();
        let protectRundown = getActiveHistoryView() === 'rundown';
        if (hasUnsavedChanges && lastSyncedSnapshot) {
            const localDiff = computeProjectDiffOps(lastSyncedSnapshot, buildStateSnapshot());
            localDiff.forEach((op) => {
                if (op.type === 'upsert-item' && op.item?.cardId) {
                    const cardId = normalizeCardId(op.item.cardId);
                    if (cardId) protectedCardIds.add(cardId);
                } else if (op.type === 'delete-items') {
                    (op.cardIds || []).forEach((id) => {
                        const cardId = normalizeCardId(id);
                        if (cardId) protectedCardIds.add(cardId);
                    });
                } else if (op.type === 'update-meta') {
                    protectMeta = true;
                } else if (op.type === 'update-rundown') {
                    protectRundown = true;
                }
            });
        }
        return { protectedCardIds, protectMeta, protectRundown };
    }

    async function saveState() {
        if (isRestoringState || !currentProjectId || editorReadOnly || saveConflictActive) {
            return;
        }
        if (pendingSavePromise) {
            return pendingSavePromise;
        }
        if (!hasUnsavedChanges) {
            return;
        }
        if (!lastSyncedSnapshot) {
            lastSyncedSnapshot = cloneSnapshot(currentProject || {});
        }

        const saveProjectId = currentProjectId;
        const snapshot = buildStateSnapshot();
        const ops = computeProjectDiffOps(lastSyncedSnapshot, snapshot);
        if (ops.length === 0) {
            hasUnsavedChanges = false;
            setSaveStatusState('saved');
            return;
        }

        // 命中他人占锁的 op 单独剥离，避免一张被锁卡片阻塞其他卡片的正常保存。
        const runnableOps = [];
        const blockedOps = [];
        ops.forEach((op) => {
            const touchedKeys = extractDeltaLockKeys([op]);
            let blocked = false;
            touchedKeys.forEach((key) => {
                if (remoteItemLocks.has(key)) blocked = true;
            });
            (blocked ? blockedOps : runnableOps).push(op);
        });
        if (runnableOps.length === 0) {
            hasUnsavedChanges = true;
            const blockedKeys = Array.from(extractDeltaLockKeys(blockedOps));
            blockedKeys.forEach((key) => {
                if (remoteItemLocks.has(key)) lockBlockedItemKeys.add(key);
            });
            const blockingLock = blockedKeys.map((key) => remoteItemLocks.get(key)).find(Boolean);
            const holder = blockingLock?.displayName || blockingLock?.username || '协作者';
            showClipboardToast(`${holder} 正在编辑该卡片，稍后会自动重试保存`);
            setSaveStatusState('unsaved');
            renderCollabStatusBanner();
            return;
        }

        const perfMeta = {
            projectId: saveProjectId,
            payloadShots: Array.isArray(snapshot.shots) ? snapshot.shots.length : 0,
            opCount: runnableOps.length
        };
        // 被他人占锁的改动留在本地差异里，等锁释放后再自动补交。
        hasUnsavedChanges = blockedOps.length > 0;
        if (saveStatusState !== 'error') setSaveStatusState('saving');
        const client = ensureCollabClient();

        pendingSavePromise = perfMeasureAsync('saveState', async () => {
            if (pendingImageCachePromises.size > 0) {
                await Promise.allSettled(Array.from(pendingImageCachePromises));
                if (isRestoringState || currentProjectId !== saveProjectId || editorReadOnly || saveConflictActive) {
                    return;
                }
            }
            const result = await client.sendOps(saveProjectId, runnableOps);
            if (currentProjectId !== saveProjectId) {
                return;
            }
            if (result && Number.isInteger(result.version)) {
                currentProjectVersion = result.version;
            }
            const savedProject = result?.project || null;
            if (savedProject) {
                currentProject = savedProject;
                syncKnownServerImageIds(savedProject.shots);
                // 保存回包里可能已经包含队友刚提交、但还没经 SSE 刷入本地 DOM 的改动。
                // 先把本人正在输入 / 持有锁 / 仍有未保存改动的卡片保护起来，再与服务端对齐，
                // 既不会把队友的最新修改覆盖回去，也不会打断用户正在继续输入的卡片。
                const { protectedCardIds, protectMeta, protectRundown } = collectSaveMergeProtection();
                isRestoringState = true;
                try {
                    reconcileRemoteStoryboard(savedProject, protectedCardIds);
                    if (!protectMeta) {
                        if (projectInput && projectInput.value !== (savedProject.name || '')) {
                            projectInput.value = savedProject.name || '';
                        }
                        const aspect = savedProject.aspectRatio || '16/9';
                        if (aspectRatioSelect && aspectRatioSelect.value !== aspect) {
                            const hasOption = Array.from(aspectRatioSelect.options).some((option) => option.value === aspect);
                            if (hasOption) {
                                aspectRatioSelect.value = aspect;
                                document.documentElement.style.setProperty('--shot-aspect', aspect);
                            }
                        }
                    }
                    if (!protectRundown) {
                        currentRundown = savedProject.rundown || { version: 1, days: [] };
                        try { rundownController.acceptSavedRundown(currentRundown); } catch { /* ignore */ }
                    }
                } finally {
                    isRestoringState = false;
                }
                // 以服务端归一化结果作为基线：图片 id 与 URL 才能对齐，避免重复上传
                lastSyncedSnapshot = cloneSnapshot(savedProject);
                scheduleSyncSceneHeaderInputByViewport();
                updateShotNumbers();
                applyEditorAccess();
            } else {
                lastSyncedSnapshot = snapshot;
                scheduleSyncSceneHeaderInputByViewport();
            }
            // 合并远端改动完成后同步历史基线，避免之后的撤销把队友的卡片一起撤回。
            if (!hasUnsavedChanges && !isRestoringState) {
                projectHistory.syncRemoteBase(buildHistorySnapshot());
            }
            syncSavedImageReferences(snapshot.shots, savedProject?.shots, saveProjectId);
            clearOfflineOpsDraft(saveProjectId);
            offlineDraftPending = false;
            if (!hasUnsavedChanges) {
                setSaveStatusState('saved');
            }
            updateProjectCacheAfterSave(saveProjectId, savedProject, snapshot);
            renderCollabStatusBanner();
        }, () => perfMeta).catch((error) => {
            console.error('Save failed:', error);
            handleSaveFailure(error, saveProjectId, ops);
        }).finally(() => {
            pendingSavePromise = null;
            if (hasUnsavedChanges
                && !isRestoringState
                && currentProjectId
                && !saveConflictActive
                && !offlineDraftPending
                && lockBlockedItemKeys.size === 0) {
                scheduleSaveState();
            }
        });

        return pendingSavePromise;
    }

    function restoreLockedCardFromBaseline(itemKey) {
        if (!lastSyncedSnapshot || !itemKey || !itemKey.startsWith('card:')) return;
        const cardId = normalizeCardId(itemKey.slice(5));
        if (!cardId) return;
        // 只还原服务端已存在的卡片；本人刚新建、还没上过服务端的卡片保留本地草稿。
        const serverShot = (Array.isArray(lastSyncedSnapshot.shots) ? lastSyncedSnapshot.shots : [])
            .find((shot) => normalizeCardId(shot?.cardId) === cardId);
        if (!serverShot) return;
        const existing = getStoryboardContentNodes().find(
            (el) => normalizeCardId(el.dataset.cardId) === cardId
        );
        isRestoringState = true;
        try {
            if (existing) {
                updateStoryboardItemInPlace(existing, serverShot);
            } else if (!isSceneDividerShot(serverShot)) {
                addShot(false, serverShot);
            }
        } finally {
            isRestoringState = false;
        }
        updateShotNumbers();
    }

    function handleSaveFailure(error, saveProjectId, ops) {
        // 单卡被他人占锁：刷新锁状态，提示本次对该卡的改动未覆盖，其他卡片继续保存
        if (error instanceof ApiError && error.status === 423 && error.code === 'item_locked') {
            const lock = error.details;
            hasUnsavedChanges = true;
            setSaveStatusState('error');
            if (lock && lock.itemKey) {
                remoteItemLocks.set(lock.itemKey, lock);
                // 仅标记“等这张卡解锁后再补交”，不再用它拦截其他卡片的保存
                lockBlockedItemKeys.add(lock.itemKey);
                applyRemoteItemLocksToDom();
                restoreLockedCardFromBaseline(lock.itemKey);
            }
            const holder = lock?.displayName || lock?.username || '协作者';
            showClipboardToast(`${holder} 正在编辑该卡片，本次对该卡的改动未覆盖`);
            renderCollabStatusBanner();
            const lockedKeys = lock && lock.itemKey ? new Set([lock.itemKey]) : new Set();
            const remainingOps = (Array.isArray(ops) ? ops : []).filter((op) => {
                const keys = extractDeltaLockKeys([op]);
                for (const key of keys) {
                    if (lockedKeys.has(key)) return false;
                }
                return true;
            });
            if (remainingOps.length > 0) {
                scheduleSaveState();
            }
            return;
        }
        // 版本冲突 / 编辑锁丢失（旧整本锁路径）：进入冲突只读，避免覆盖
        if (error instanceof ApiError && (error.status === 409 || error.status === 423)) {
            const takeoverHolder = error.status === 423 ? showTakeoverNotice(error) : '';
            hasUnsavedChanges = true;
            saveConflictActive = true;
            editLeaseToken = '';
            stopLockHeartbeat();
            setLockBanner(
                error.status === 409
                    ? '服务器上已有更新；已停止自动保存以避免覆盖。'
                    : (takeoverHolder
                        ? `编辑权已被 ${takeoverHolder} 接管；已停止自动保存。`
                        : '编辑锁已失效；已停止自动保存。'),
                {
                    reload: true,
                    saveCopy: true,
                    showSaveStatus: true,
                    editor: error.status === 423 && error.details
                        ? { name: takeoverHolder, username: error.details.username || '', avatarUrl: error.details.avatarUrl || '' }
                        : null
                }
            );
            applyEditorAccess();
            return;
        }
        // 网络错误等非业务拒绝：转存离线草稿，等 SSE 重连后自动补交
        hasUnsavedChanges = true;
        offlineDraftPending = true;
        saveOfflineOpsDraft(saveProjectId, ops);
        setSaveStatusState('error');
        renderCollabStatusBanner();
    }

    function updateProjectCacheAfterSave(saveProjectId, savedProject, snapshot) {
        const source = savedProject || {
            name: snapshot.name,
            scene: snapshot.scene,
            aspectRatio: snapshot.aspectRatio,
            shots: snapshot.shots,
            updatedAt: new Date().toISOString(),
            version: currentProjectVersion
        };
        projectsCache = projectsCache.map((project) => {
            if (project.id !== saveProjectId) {
                return project;
            }
            return {
                ...project,
                name: source.name,
                scene: source.scene,
                aspectRatio: source.aspectRatio,
                updatedAt: source.updatedAt || project.updatedAt,
                version: source.version || project.version,
                shotCount: countStoryboardCards(source.shots),
                previewImage: (source.shots || []).find((shot) => shot && shot.hasImage && shot.imageSrc)?.imageSrc || ''
            };
        });
    }

    function scheduleSaveState() {
        if (isRestoringState || !currentProjectId || editorReadOnly || saveConflictActive) {
            return;
        }
        hasUnsavedChanges = true;
        // 被他人占锁的 item 已在 saveState 里单独过滤，不再阻塞其他卡片的保存
        // 离线暂存中：不反复重试，等 SSE 重连成功后再补交
        if (offlineDraftPending) {
            renderCollabStatusBanner();
            return;
        }
        if (saveStatusState !== 'error') setSaveStatusState('unsaved');

        if (saveTimer) {
            clearTimeout(saveTimer);
        }
        const scheduledAt = perfNow();
        saveTimer = setTimeout(() => {
            saveTimer = null;
            perfRecord('saveStateDebounceDelay', perfNow() - scheduledAt, {
                projectId: currentProjectId
            });
            saveState();
        }, 180);
    }

    async function flushPendingSave() {
        flushPendingDeletionTasks();
        flushPendingHistoryInput({ seal: true });
        if (saveTimer) {
            clearTimeout(saveTimer);
            saveTimer = null;
        }
        if (pendingSavePromise) {
            await pendingSavePromise;
        }
        if (!hasUnsavedChanges) {
            return !saveConflictActive;
        }
        await saveState();
        return !hasUnsavedChanges && !saveConflictActive;
    }

    function discardPendingLocalChanges() {
        cancelPendingDeletionTasks();
        clearPendingHistoryInputTimer();
        if (saveTimer) {
            clearTimeout(saveTimer);
            saveTimer = null;
        }
        hasUnsavedChanges = false;
        saveConflictActive = false;
        lockBlockedItemKeys.clear();
        setSaveStatusState('saved');
    }

    async function prepareToLeaveCurrentProject() {
        if (!currentProjectId || isShareMode) return true;
        const saved = await flushPendingSave();
        if (saved) return true;
        const confirmed = window.confirm('当前修改尚未保存。退出项目后，这些修改将会丢失。\n\n确定仍要退出吗？');
        if (!confirmed) return false;
        discardPendingLocalChanges();
        return true;
    }

    function updateShotNumbers() {
        const perfMeta = { cardCount: 0, insertedLeadingDivider: false };
        perfMeasureSync('updateShotNumbers', () => {
            const insertedLeadingDivider = ensureFirstSceneDividerWhenSegmented();
            const cards = storyboardGrid.querySelectorAll('.shot-card');
            const unitNumbers = new Map();
            let nextShotNumber = 1;
            perfMeta.cardCount = cards.length;
            perfMeta.insertedLeadingDivider = insertedLeadingDivider;
            reconcileShotUnits();
            cards.forEach((card) => {
                const shotUnitId = getShotCardUnitId(card);
                let shotNumber = unitNumbers.get(shotUnitId);
                if (!shotNumber) {
                    shotNumber = nextShotNumber;
                    unitNumbers.set(shotUnitId, shotNumber);
                    nextShotNumber += 1;
                }
                card.querySelector('.shot-index').textContent = shotNumber;
            });
            updateTotalDuration();
            refreshSceneDividerShotCounts();
            placeSceneDividerTriggerAtEnd();
            applyAllSceneDividerStates();
            syncProjectHeaderWidth();
            syncSceneHeaderInputByViewport();
            scheduleSyncShotGroupFrames();
            refreshMultiSelectPanel();
            if (insertedLeadingDivider && !isRestoringState) {
                scheduleSaveState();
            }
        }, () => perfMeta);
    }

    function autoResizeTextarea(textarea) {
        textarea.style.height = 'auto';
        textarea.style.height = `${textarea.scrollHeight}px`;
        scheduleSyncShotGroupFrames();
    }

    function isCopyShortcut(event) {
        if (!(event.metaKey || event.ctrlKey)) {
            return false;
        }
        if (event.shiftKey || event.altKey) {
            return false;
        }
        return event.key && event.key.toLowerCase() === 'c';
    }

    function isEditableElement(element) {
        if (!(element instanceof Element)) {
            return false;
        }
        if (element.isContentEditable) {
            return true;
        }
        return Boolean(element.closest('input, textarea, [contenteditable="true"]'));
    }

    function hasActiveEditableSelection() {
        const activeElement = document.activeElement;
        if (!isEditableElement(activeElement)) {
            return false;
        }

        if (activeElement instanceof HTMLInputElement || activeElement instanceof HTMLTextAreaElement) {
            if (typeof activeElement.selectionStart !== 'number' || typeof activeElement.selectionEnd !== 'number') {
                return false;
            }
            return activeElement.selectionStart !== activeElement.selectionEnd;
        }

        const selection = window.getSelection ? window.getSelection() : null;
        return Boolean(selection && !selection.isCollapsed && selection.toString());
    }

    function getActiveHoveredImageUploadContext() {
        if (!hoveredImageUploadContext
            || !hoveredImageUploadContext.card?.isConnected
            || !hoveredImageUploadContext.container?.isConnected
            || !storyboardGrid.contains(hoveredImageUploadContext.card)) {
            hoveredImageUploadContext = null;
            return null;
        }
        return hoveredImageUploadContext;
    }

    function clipboardHasImage(clipboardData) {
        return Array.from(clipboardData?.items || [])
            .some((item) => typeof item.type === 'string' && item.type.startsWith('image/'));
    }

    function getHoveredImageSrc() {
        const imageContext = getActiveHoveredImageUploadContext();
        if (!imageContext?.preview) {
            return '';
        }
        if (imageContext.preview.style.display === 'none') {
            return '';
        }
        return imageContext.preview.src || '';
    }

    function showClipboardToast(message = '') {
        clipboardToast.textContent = message;
        clipboardToast.classList.add('show');
        if (clipboardToastHideTimer) {
            clearTimeout(clipboardToastHideTimer);
        }
        clipboardToastHideTimer = window.setTimeout(() => {
            clipboardToast.classList.remove('show');
            clipboardToastHideTimer = null;
        }, 1500);
    }

    function createClientImageId() {
        if (window.crypto && typeof window.crypto.randomUUID === 'function') {
            return window.crypto.randomUUID();
        }
        return `image-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }

    async function applyImageToCard(file, imageContext) {
        if (!file || !file.type || !file.type.startsWith('image/')) {
            return;
        }

        try {
            const hadPreviousImage = Boolean(
                imageContext.card.dataset.imageId
                && imageContext.preview.style.display !== 'none'
                && imageContext.preview.src
            );
            if (hadPreviousImage) {
                queueCardImagesForRecovery(imageContext.card);
            }
            const compressedImageSrc = await compressUploadImageToDataUrl(file);
            const nextImageId = createClientImageId();
            imageRecoveryCache.set(nextImageId, compressedImageSrc);
            imageContext.card.dataset.imageId = nextImageId;
            imageContext.preview.src = compressedImageSrc;
            imageContext.preview.style.display = 'block';
            imageContext.placeholder.style.display = 'none';
            imageContext.container.classList.add('has-image');
            commitEditorChange(hadPreviousImage ? '更换参考图' : '添加参考图');
        } catch (error) {
            console.error('Apply image failed:', error);
            alert('图片处理失败，请重试。');
        }
    }

    function clearImageFromCard(imageContext) {
        queueCardImagesForRecovery(imageContext.card);
        imageContext.preview.src = '';
        imageContext.preview.style.display = 'none';
        imageContext.placeholder.style.display = 'flex';
        imageContext.container.classList.remove('has-image');
        imageContext.fileInput.value = '';
        delete imageContext.card.dataset.imageId;
        commitEditorChange('删除参考图');
    }

    function toChineseMoveLabel(rawValue = '') {
        const map = {
            'Static固定': '三角架',
            'Dolly轨道': '轨道',
            'Gimbal稳定器': '稳定器',
            'HH手持': '手持'
        };
        if (map[rawValue]) {
            return map[rawValue];
        }

        const chineseOnly = rawValue.replace(/[A-Za-z\s]/g, '').trim();
        return chineseOnly || rawValue;
    }

    function formatDateYYYYMMDD(date = new Date()) {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        return `${year}${month}${day}`;
    }

    function sanitizeFileNameSegment(value = '') {
        return value
            .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function buildExportPdfDefaultName() {
        const projectName = sanitizeFileNameSegment(projectInput ? projectInput.value : '');
        const safeProjectName = projectName || '未命名项目';
        return `${safeProjectName}_${formatDateYYYYMMDD()}`;
    }

    function applyExportPdfDocumentTitle() {
        if (previousDocumentTitleBeforePrint === null) {
            previousDocumentTitleBeforePrint = document.title;
        }
        document.title = buildExportPdfDefaultName();
    }

    function restoreDocumentTitleAfterPrint() {
        if (previousDocumentTitleBeforePrint === null) {
            return;
        }
        document.title = previousDocumentTitleBeforePrint;
        previousDocumentTitleBeforePrint = null;
    }

    function createPrintTextBlockFromField(sourceField) {
        const className = ((sourceField?.className || 'auto-resize-textarea')
            .replace(/\brich-text-input\b/g, '')
            .replace(/\s+/g, ' ')
            .trim()) || 'auto-resize-textarea';
        const printText = document.createElement('div');
        printText.className = `${className} print-text-block`;
        if (getEditablePlainText(sourceField).trim()) {
            printText.innerHTML = sourceField?.innerHTML || '';
        }
        return printText;
    }

    function createPrintShotSelectRow(card) {
        const row = document.createElement('div');
        row.className = 'shot-select-row shot-select-row-print';
        const values = [
            ['景别', card.querySelector('.shot-size-select')?.value || ''],
            ['运镜', card.querySelector('.camera-movement-select')?.value || '']
        ];

        values.forEach(([labelText, value], index) => {
            const field = document.createElement('div');
            field.className = 'shot-select-print-field';
            const label = document.createElement('span');
            label.className = 'shot-select-print-label';
            label.textContent = `${labelText}：`;
            const selectedValue = document.createElement('span');
            selectedValue.className = 'shot-select-print-value';
            selectedValue.textContent = value || '—';
            field.appendChild(label);
            field.appendChild(selectedValue);
            row.appendChild(field);

            if (index === 0) {
                const separator = document.createElement('span');
                separator.className = 'shot-select-divider';
                separator.setAttribute('aria-hidden', 'true');
                row.appendChild(separator);
            }
        });

        return row;
    }

    function pauseCollabForPrint() {
        if (!collabClient || collabPausedForPrint) return;
        collabPausedForPrint = true;
        try { collabClient.pauseStream(); } catch { /* ignore */ }
    }

    function resumeCollabAfterPrint() {
        if (!collabClient || !collabPausedForPrint) return;
        collabPausedForPrint = false;
        try { collabClient.resumeStream(); } catch { /* ignore */ }
    }

    function appendPrintShotGroupConnectors(grid, entries, columnCount = 5) {
        for (let index = 1; index < entries.length; index += 1) {
            const previous = entries[index - 1];
            const current = entries[index];
            const shotUnitId = isShotCardGrouped(current.card) ? getShotCardUnitId(current.card) : '';
            const isConnected = shotUnitId
                && shotUnitId === getShotCardUnitId(previous.card)
                && current.slotIndex === previous.slotIndex + 1
                && Math.floor(current.slotIndex / columnCount) === Math.floor(previous.slotIndex / columnCount);
            if (!isConnected) {
                continue;
            }
            const connector = document.createElement('div');
            connector.className = 'print-shot-group-connector';
            connector.dataset.shotUnitId = shotUnitId;
            connector.setAttribute('aria-hidden', 'true');
            // 预留了最左边一列，所以卡片从第 2 列开始，连接列依次后移一格
            connector.style.gridColumn = String((previous.slotIndex % columnCount) * 2 + 3);
            connector.style.gridRow = String(Math.floor(previous.slotIndex / columnCount) + 1);
            grid.appendChild(connector);
        }
    }

    // PDF 里卡片组换行时，行尾卡片右边、下一行首卡左边各补一条斜线带。
    // 两条都落在网格预留的空列里（右边用它后面那格连接列，左边用最左侧预留列），不压卡片内容。
    // continuation 用来处理「这一组被分页切断」的情况：本页最后一张连着下一页、本页第一张接着上一页。
    function appendPrintShotGroupWrapBands(grid, entries, columnCount = 5, continuation = null) {
        for (let index = 1; index < entries.length; index += 1) {
            const previous = entries[index - 1];
            const current = entries[index];
            const shotUnitId = isShotCardGrouped(current.card) ? getShotCardUnitId(current.card) : '';
            const isConnected = shotUnitId
                && shotUnitId === getShotCardUnitId(previous.card)
                && current.slotIndex === previous.slotIndex + 1;
            if (!isConnected) {
                continue;
            }
            const previousRow = Math.floor(previous.slotIndex / columnCount);
            const currentRow = Math.floor(current.slotIndex / columnCount);
            if (currentRow !== previousRow + 1) {
                continue;
            }
            appendPrintWrapBand(grid, shotUnitId, (previous.slotIndex % columnCount) * 2 + 3, previousRow + 1);
            appendPrintWrapBand(grid, shotUnitId, 1, currentRow + 1);
        }

        if (!continuation || entries.length === 0) {
            return;
        }
        const lastEntry = entries[entries.length - 1];
        if (continuation.continuesOnNext && isShotCardGrouped(lastEntry.card)) {
            const lastRow = Math.floor(lastEntry.slotIndex / columnCount);
            appendPrintWrapBand(
                grid,
                getShotCardUnitId(lastEntry.card),
                (lastEntry.slotIndex % columnCount) * 2 + 3,
                lastRow + 1
            );
        }
        const firstEntry = entries[0];
        if (continuation.continuesFromPrevious && isShotCardGrouped(firstEntry.card)) {
            const firstRow = Math.floor(firstEntry.slotIndex / columnCount);
            appendPrintWrapBand(grid, getShotCardUnitId(firstEntry.card), 1, firstRow + 1);
        }
    }

    function appendPrintWrapBand(grid, shotUnitId, gridColumn, gridRow) {
        const band = document.createElement('div');
        band.className = 'print-shot-group-connector print-shot-group-wrap-band';
        band.dataset.shotUnitId = shotUnitId;
        band.setAttribute('aria-hidden', 'true');
        band.style.gridColumn = String(gridColumn);
        band.style.gridRow = String(gridRow);
        grid.appendChild(band);
    }

    // 组的外框：每一行一段，跨度从首卡列到末卡列（含中间的连接列），最后画，压在卡片之上
    function appendPrintShotGroupFrames(grid, entries, printCards, columnCount = 5) {
        const segments = [];
        let current = null;
        entries.forEach(({ card, slotIndex }, entryIndex) => {
            const shotUnitId = isShotCardGrouped(card) ? getShotCardUnitId(card) : '';
            const row = Math.floor(slotIndex / columnCount);
            const continuesSegment = shotUnitId
                && current
                && current.shotUnitId === shotUnitId
                && current.row === row
                && slotIndex === current.lastSlotIndex + 1;
            if (continuesSegment) {
                current.lastSlotIndex = slotIndex;
                current.lastEntryIndex = entryIndex;
                return;
            }
            current = shotUnitId
                ? {
                    shotUnitId,
                    row,
                    firstSlotIndex: slotIndex,
                    lastSlotIndex: slotIndex,
                    firstEntryIndex: entryIndex,
                    lastEntryIndex: entryIndex
                }
                : null;
            if (current) {
                segments.push(current);
            }
        });

        segments.forEach((segment) => {
            // 段首段尾的卡片圆角比外框外沿小一个描边宽度，正好贴住边框内沿
            const startCard = printCards[segment.firstEntryIndex];
            const endCard = printCards[segment.lastEntryIndex];
            if (startCard) {
                startCard.classList.add('is-print-run-start');
            }
            if (endCard) {
                endCard.classList.add('is-print-run-end');
            }

            const startColumn = (segment.firstSlotIndex % columnCount) * 2 + 2;
            const endColumn = (segment.lastSlotIndex % columnCount) * 2 + 2;
            const frame = document.createElement('div');
            frame.className = 'print-shot-group-frame';
            frame.dataset.shotUnitId = segment.shotUnitId;
            frame.setAttribute('aria-hidden', 'true');
            frame.style.gridColumn = `${startColumn} / ${endColumn + 1}`;
            frame.style.gridRow = String(segment.row + 1);
            grid.appendChild(frame);
        });
    }

    function paginatePrintCards(cards, columnCount = 5, rowCount = 2) {
        const pageCapacity = columnCount * rowCount;
        const pages = [];
        let pageEntries = [];
        let nextSlot = 0;
        const flushPage = () => {
            if (pageEntries.length > 0) {
                pages.push(pageEntries);
                pageEntries = [];
            }
            nextSlot = 0;
        };

        // 卡片按顺序一张张往下排，排满一页就翻页。
        // 卡片组不再被整体挪行或挪页，可以跨行、也可以跨页。
        cards.forEach((card) => {
            if (nextSlot >= pageCapacity) {
                flushPage();
            }
            pageEntries.push({ card, slotIndex: nextSlot });
            nextSlot += 1;
        });
        flushPage();
        return pages;
    }

    function createPrintCard(card, printIndex, options = {}) {
        // 组内共用信息（SHOT#、时长、VFX）只印在组的第一张卡上，其余卡片留空标题条
        const { isUnitFirst = true, imageUrlMap = null } = options;
        const cardClone = document.createElement('article');
        cardClone.className = 'shot-card';
        const shotUnitId = getShotCardUnitId(card);
        if (isShotCardGrouped(card)) {
            cardClone.classList.add('shot-grouped');
        }
        cardClone.dataset.shotUnitId = shotUnitId;

        const sourceHeader = card.querySelector('.shot-header');
        const header = document.createElement('header');
        header.className = 'shot-header';
        if (sourceHeader && sourceHeader.style.backgroundColor) {
            header.style.backgroundColor = sourceHeader.style.backgroundColor;
        }
        header.classList.toggle(
            'light-scene-header',
            Boolean(sourceHeader?.classList.contains('light-scene-header'))
        );

        const headerLeft = document.createElement('div');
        headerLeft.className = 'header-left-actions';
        if (isUnitFirst) {
            const shotNumber = document.createElement('div');
            shotNumber.className = 'shot-number';
            const sourceShotNumber = card.querySelector('.shot-index')?.textContent?.trim() || String(printIndex);
            shotNumber.innerHTML = `SHOT #<span class="shot-index">${sourceShotNumber}</span>`;
            headerLeft.appendChild(shotNumber);
        }

        const sourceTimeInput = card.querySelector('.shot-time-input');
        const timeRange = (sourceTimeInput?.value || '').trim();
        let headerCenter = null;
        if (isUnitFirst && /\d/.test(timeRange)) {
            headerCenter = document.createElement('div');
            headerCenter.className = 'header-center-actions';
            const printTimeValue = document.createElement('span');
            printTimeValue.className = 'shot-time-print-value';
            printTimeValue.textContent = `${timeRange}s`;
            printTimeValue.setAttribute('aria-label', `镜头时长 ${timeRange} 秒`);
            headerCenter.appendChild(printTimeValue);
        }

        const headerRight = document.createElement('div');
        headerRight.className = 'header-right-actions';
        if (isUnitFirst) {
            const sourceVfx = card.querySelector('.vfx-checkbox input[type="checkbox"]');
            const shotVfx = document.createElement('div');
            shotVfx.className = 'shot-vfx';
            const vfxLabel = document.createElement('label');
            vfxLabel.className = 'vfx-checkbox';
            const vfxInput = document.createElement('input');
            vfxInput.type = 'checkbox';
            vfxInput.checked = Boolean(sourceVfx?.checked);
            const vfxCircle = document.createElement('span');
            vfxCircle.className = 'vfx-circle';
            vfxLabel.appendChild(vfxInput);
            vfxLabel.appendChild(vfxCircle);
            vfxLabel.appendChild(document.createTextNode('VFX'));
            shotVfx.appendChild(vfxLabel);
            headerRight.appendChild(shotVfx);
        }

        header.appendChild(headerLeft);
        if (headerCenter) {
            header.appendChild(headerCenter);
        }
        header.appendChild(headerRight);
        cardClone.appendChild(header);

        const imageContainer = document.createElement('div');
        imageContainer.className = 'shot-image-container';
        const sourcePreview = card.querySelector('.shot-image-preview');
        const hasImage = Boolean(sourcePreview && sourcePreview.style.display !== 'none' && sourcePreview.src);
        if (hasImage) {
            imageContainer.classList.add('has-image');
            const preview = document.createElement('img');
            preview.className = 'shot-image-preview';
            preview.alt = sourcePreview.alt || 'Shot Preview';
            // 优先复用导出前统一编码好的 blob:/data: URL，避免打印时重新解码原图
            const sourceSrc = sourcePreview.currentSrc || sourcePreview.src || '';
            const mappedSrc = imageUrlMap && typeof imageUrlMap.get === 'function'
                ? imageUrlMap.get(sourceSrc)
                : '';
            preview.src = mappedSrc || sourcePreview.src;
            preview.decoding = 'sync';
            preview.loading = 'eager';
            preview.style.display = 'block';
            imageContainer.appendChild(preview);
        }
        cardClone.appendChild(imageContainer);

        const moveRow = document.createElement('div');
        moveRow.className = 'shot-camera-move';
        const sourceLabels = card.querySelectorAll('.shot-camera-move .radio-label');
        const printRadioGroupName = `print-camera-move-${printIndex}`;
        sourceLabels.forEach((sourceLabel) => {
            const sourceRadio = sourceLabel.querySelector('input[type="radio"]');
            const label = document.createElement('label');
            label.className = 'radio-label';

            const radio = document.createElement('input');
            radio.type = 'radio';
            radio.name = printRadioGroupName;
            radio.value = sourceRadio?.value || '';
            radio.checked = Boolean(sourceRadio?.checked);

            const custom = document.createElement('span');
            custom.className = 'radio-custom';

            const textEl = document.createElement('span');
            textEl.className = 'radio-label-text';
            textEl.textContent = toChineseMoveLabel(radio.value);

            label.appendChild(radio);
            label.appendChild(custom);
            label.appendChild(textEl);
            moveRow.appendChild(label);
        });
        cardClone.appendChild(moveRow);

        const details = document.createElement('div');
        details.className = 'shot-details';
        details.appendChild(createPrintShotSelectRow(card));
        const firstDivider = document.createElement('div');
        firstDivider.className = 'divider';
        details.appendChild(firstDivider);
        details.appendChild(createPrintTextBlockFromField(card.querySelector('.text-action')));
        const secondDivider = document.createElement('div');
        secondDivider.className = 'divider';
        details.appendChild(secondDivider);
        details.appendChild(createPrintTextBlockFromField(card.querySelector('.text-dialogue')));
        cardClone.appendChild(details);

        return cardClone;
    }

    // 打印页头：只构造展示需要的轻量结构，不克隆原 header 里的按钮、SVG 和重复 id
    function createPrintHeader(sceneLabel = '') {
        const header = document.createElement('header');
        header.className = 'project-header print-project-header';

        const duration = document.createElement('div');
        duration.className = 'project-total-duration';
        duration.textContent = projectTotalDuration ? projectTotalDuration.textContent : '';
        header.appendChild(duration);

        const projectGroup = document.createElement('div');
        projectGroup.className = 'header-group flex-1';
        const projectLabel = document.createElement('span');
        projectLabel.className = 'header-label';
        projectLabel.textContent = 'PROJECT 项目';
        const projectValue = document.createElement('div');
        projectValue.className = 'header-input print-header-value';
        projectValue.textContent = projectInput ? projectInput.value : '';
        projectGroup.appendChild(projectLabel);
        projectGroup.appendChild(projectValue);
        header.appendChild(projectGroup);

        const sceneGroup = document.createElement('div');
        sceneGroup.className = 'header-group flex-1';
        const sceneHeading = document.createElement('span');
        sceneHeading.className = 'header-label';
        sceneHeading.textContent = 'SCENE 场景';
        const sceneValue = document.createElement('div');
        sceneValue.className = 'header-input print-header-value';
        sceneValue.textContent = sceneLabel || (sceneInput ? sceneInput.value : '');
        sceneGroup.appendChild(sceneHeading);
        sceneGroup.appendChild(sceneValue);
        header.appendChild(sceneGroup);

        return header;
    }

    function createPrintPage(entries, startIndex, sceneLabel = '', continuation = null, options = {}) {
        const { imageUrlMap = null, firstCardByUnitId = null } = options;
        const page = document.createElement('section');
        page.className = 'print-page';
        const pageContent = document.createElement('div');
        pageContent.className = 'print-page-content';

        pageContent.appendChild(createPrintHeader(sceneLabel));

        const grid = document.createElement('div');
        grid.className = 'storyboard-grid print-grid';

        const printColumnCount = 5;
        // 组内共用信息只印在组的第一张卡上：firstCardByUnitId 由 buildPrintLayout 统一算好传入
        const unitFirstMap = firstCardByUnitId instanceof Map ? firstCardByUnitId : new Map();

        const printCards = [];
        entries.forEach(({ card, slotIndex }, cardOffset) => {
            const unitId = getShotCardUnitId(card);
            const isUnitFirst = !isShotCardGrouped(card) || unitFirstMap.get(unitId) === card;
            const printCard = createPrintCard(card, startIndex + cardOffset + 1, { isUnitFirst, imageUrlMap });
            printCard.style.gridColumn = String((slotIndex % printColumnCount) * 2 + 2);
            printCard.style.gridRow = String(Math.floor(slotIndex / printColumnCount) + 1);
            grid.appendChild(printCard);
            printCards.push(printCard);
        });
        appendPrintShotGroupConnectors(grid, entries, printColumnCount);
        appendPrintShotGroupWrapBands(grid, entries, printColumnCount, continuation);
        appendPrintShotGroupFrames(grid, entries, printCards, printColumnCount);

        pageContent.appendChild(grid);
        page.appendChild(pageContent);

        return page;
    }

    function buildPrintLayout(imageUrlMap = null) {
        printPages.innerHTML = '';
        let printAspect = '';
        if (aspectRatioSelect && aspectRatioSelect.value) {
            printAspect = aspectRatioSelect.value;
            printPages.dataset.printAspect = printAspect;
        } else {
            delete printPages.dataset.printAspect;
        }
        const headerSource = appContainer.querySelector('.project-header');
        const cardsPerPage = 10;
        const pagesFragment = document.createDocumentFragment();
        if (!headerSource) {
            return;
        }

        // 组内共用信息只印在组的第一张卡上：整轮排版只按文档顺序找一次组首卡
        const firstCardByUnitId = new Map();
        storyboardGrid.querySelectorAll('.shot-card').forEach((card) => {
            const unitId = getShotCardUnitId(card);
            if (unitId && !firstCardByUnitId.has(unitId)) {
                firstCardByUnitId.set(unitId, card);
            }
        });
        const pageOptions = { imageUrlMap, firstCardByUnitId };

        const sceneSegments = getSceneSegments();
        const groupsToPrint = sceneSegments
            .map((segment) => ({
                sceneLabel: getSceneSegmentDisplayLabel(segment),
                cards: segment.cards.filter((item) => item && item.classList?.contains('shot-card'))
            }))
            .filter((segment) => segment.cards.length > 0);

        if (groupsToPrint.length === 0) {
            const fallbackLabel = getSceneSegmentDisplayLabel(sceneSegments[0]);
            pagesFragment.appendChild(createPrintPage([], 0, fallbackLabel, null, pageOptions));
            printPages.appendChild(pagesFragment);
            isPrintLayoutReady = true;
            return;
        }

        let printedCardCount = 0;
        // 同一镜头组的卡片如果被分页切开，本页最后一张 / 第一张要各留一条延伸出去的斜线
        const isSameShotUnit = (leftCard, rightCard) => Boolean(leftCard && rightCard)
            && isShotCardGrouped(rightCard)
            && getShotCardUnitId(leftCard) === getShotCardUnitId(rightCard);

        groupsToPrint.forEach((group) => {
            const printPagesForScene = paginatePrintCards(group.cards, 5, cardsPerPage / 5);
            printPagesForScene.forEach((pageEntries, pageIndex) => {
                const previousPageEntries = printPagesForScene[pageIndex - 1] || [];
                const nextPageEntries = printPagesForScene[pageIndex + 1] || [];
                const continuation = {
                    continuesFromPrevious: isSameShotUnit(
                        previousPageEntries[previousPageEntries.length - 1]?.card,
                        pageEntries[0]?.card
                    ),
                    continuesOnNext: isSameShotUnit(
                        pageEntries[pageEntries.length - 1]?.card,
                        nextPageEntries[0]?.card
                    )
                };
                pagesFragment.appendChild(
                    createPrintPage(pageEntries, printedCardCount, group.sceneLabel, continuation, pageOptions)
                );
                printedCardCount += pageEntries.length;
            });
        });
        printPages.appendChild(pagesFragment);

        isPrintLayoutReady = true;
    }

    function clearPrintLayout() {
        printPages.innerHTML = '';
        delete printPages.dataset.printAspect;
        isPrintLayoutReady = false;
        if (typeof activePrintBlobRevoker === 'function') {
            try { activePrintBlobRevoker(); } catch { /* ignore */ }
        }
        activePrintBlobRevoker = null;
    }

    function formatUpdatedTime(value) {
        if (!value) {
            return '';
        }
        return `最近修改 ${value}`;
    }

    function loadPinnedProjectIds() {
        try {
            const raw = localStorage.getItem(PINNED_PROJECTS_KEY);
            if (!raw) {
                return [];
            }

            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) {
                return [];
            }

            const uniqueIds = [];
            parsed.forEach((value) => {
                const id = Number(value);
                if (Number.isInteger(id) && id > 0 && !uniqueIds.includes(id)) {
                    uniqueIds.push(id);
                }
            });
            return uniqueIds;
        } catch (_error) {
            return [];
        }
    }

    function persistPinnedProjectIds() {
        try {
            localStorage.setItem(PINNED_PROJECTS_KEY, JSON.stringify(pinnedProjectIds));
        } catch (error) {
            console.warn('Persist pinned projects failed:', error);
        }
    }

    function isProjectPinned(projectId) {
        const normalizedId = Number(projectId);
        return Number.isInteger(normalizedId) && pinnedProjectIds.includes(normalizedId);
    }

    function sortProjectsByPinned(projects) {
        const pinnedSet = new Set(pinnedProjectIds);
        const pinnedMap = new Map();
        const unpinned = [];

        projects.forEach((project) => {
            const projectId = Number(project.id);
            if (pinnedSet.has(projectId)) {
                pinnedMap.set(projectId, project);
            } else {
                unpinned.push(project);
            }
        });

        const pinned = pinnedProjectIds
            .map((projectId) => pinnedMap.get(projectId))
            .filter(Boolean);

        return [...pinned, ...unpinned];
    }

    function updatePinButtonState(pinBtn, pinned) {
        if (!pinBtn) {
            return;
        }
        const label = pinned ? '取消置顶' : '置顶项目';
        pinBtn.title = label;
        pinBtn.setAttribute('aria-label', label);
        pinBtn.setAttribute('aria-pressed', pinned ? 'true' : 'false');
    }

    function removeProjectPin(projectId) {
        const normalizedId = Number(projectId);
        if (!Number.isInteger(normalizedId) || normalizedId <= 0) {
            return;
        }

        const nextPinnedIds = pinnedProjectIds.filter((id) => id !== normalizedId);
        if (nextPinnedIds.length === pinnedProjectIds.length) {
            return;
        }

        pinnedProjectIds = nextPinnedIds;
        persistPinnedProjectIds();
    }

    function toggleProjectPin(projectId) {
        const normalizedId = Number(projectId);
        if (!Number.isInteger(normalizedId) || normalizedId <= 0) {
            return;
        }

        const targetIndex = pinnedProjectIds.indexOf(normalizedId);
        if (targetIndex >= 0) {
            pinnedProjectIds.splice(targetIndex, 1);
        } else {
            pinnedProjectIds.unshift(normalizedId);
        }

        persistPinnedProjectIds();
        projectsCache = sortProjectsByPinned(projectsCache);
        renderProjects();
    }

    async function deleteProject(projectId, projectName) {
        const label = (projectName || '该项目').trim();
        const confirmed = window.confirm(`确认删除“${label}”？此操作不可恢复。`);
        if (!confirmed) {
            return;
        }

        try {
            await apiRequest(`/api/projects/${projectId}`, { method: 'DELETE' });
            removeProjectPin(projectId);
            if (currentProjectId === projectId) {
                currentProjectId = null;
            }
            await refreshProjects();
        } catch (error) {
            console.error('Delete project failed:', error);
            alert('删除项目失败，请稍后重试。');
        }
    }

    async function duplicateProject(projectId) {
        try {
            const source = await apiRequest(`/api/projects/${projectId}`);
            const sourceName = (source?.name || '未命名项目').toString().trim() || '未命名项目';
            const duplicateName = `${sourceName} 副本`;

            await apiRequest('/api/projects', {
                method: 'POST',
                body: JSON.stringify({
                    name: duplicateName,
                    sourceProjectId: projectId
                })
            });

            await refreshProjects();
        } catch (error) {
            console.error('Duplicate project failed:', error);
            alert('复制项目失败，请稍后重试。');
        }
    }

    async function renameProject(projectId, nextName) {
        let lease = '';
        try {
            const source = await apiRequest(`/api/projects/${projectId}`);
            if (!source.capabilities?.canEdit) {
                throw new Error('你没有编辑此项目的权限。');
            }
            const lock = await apiRequest(`/api/projects/${projectId}/lock`, {
                method: 'POST', body: JSON.stringify({ force: false })
            });
            lease = lock.leaseToken;
            await apiRequest(`/api/projects/${projectId}`, {
                method: 'PUT',
                headers: { 'X-Edit-Lease': lease },
                body: JSON.stringify({ name: nextName, baseVersion: source.version })
            });
            return true;
        } catch (error) {
            console.error('Rename project failed:', error);
            alert(error.status === 423 ? '项目正在由其他用户编辑，暂时不能重命名。' : (error.message || '修改项目名称失败。'));
            return false;
        } finally {
            if (lease) {
                apiRequest(`/api/projects/${projectId}/lock`, {
                    method: 'DELETE', headers: { 'X-Edit-Lease': lease }
                }).catch(() => {});
            }
        }
    }

    function startInlineProjectRename(project, titleElement) {
        if (!titleElement || titleElement.dataset.editing === 'true') {
            return;
        }

        const originalName = (project?.name || titleElement.textContent || '未命名项目').toString().trim() || '未命名项目';
        let isFinalized = false;

        const cleanup = () => {
            titleElement.dataset.editing = 'false';
            titleElement.removeAttribute('contenteditable');
            titleElement.removeAttribute('role');
            titleElement.removeAttribute('aria-label');
            titleElement.removeEventListener('blur', onBlur);
            titleElement.removeEventListener('keydown', onKeyDown);
        };

        const cancelEdit = () => {
            if (isFinalized) {
                return;
            }
            isFinalized = true;
            titleElement.textContent = originalName;
            cleanup();
        };

        const commitEdit = async () => {
            if (isFinalized) {
                return;
            }
            isFinalized = true;

            const nextName = (titleElement.textContent || '').replace(/\s+/g, ' ').trim();
            cleanup();

            if (!nextName) {
                titleElement.textContent = originalName;
                return;
            }
            if (nextName === originalName) {
                titleElement.textContent = originalName;
                return;
            }

            const renamed = await renameProject(project.id, nextName);
            if (!renamed) {
                titleElement.textContent = originalName;
                return;
            }

            project.name = nextName;
            titleElement.textContent = nextName;
            await refreshProjects();
        };

        const onBlur = () => {
            void commitEdit();
        };

        const onKeyDown = (event) => {
            if (event.key === 'Enter') {
                event.preventDefault();
                titleElement.blur();
                return;
            }

            if (event.key === 'Escape') {
                event.preventDefault();
                cancelEdit();
            }
        };

        titleElement.dataset.editing = 'true';
        titleElement.setAttribute('contenteditable', 'true');
        titleElement.setAttribute('role', 'textbox');
        titleElement.setAttribute('aria-label', '项目名称');
        titleElement.focus();
        titleElement.addEventListener('blur', onBlur);
        titleElement.addEventListener('keydown', onKeyDown);

        const selection = window.getSelection && window.getSelection();
        if (selection) {
            const range = document.createRange();
            range.selectNodeContents(titleElement);
            selection.removeAllRanges();
            selection.addRange(range);
        }
    }

    function renderProjects() {
        projectsGrid.innerHTML = '';
        const isAdminHome = Boolean(appUser?.isAdmin);
        projectsGrid.classList.toggle('is-admin-grouped', isAdminHome);

        const createProjectCard = () => {
            const createWrap = document.createElement('article');
            createWrap.className = 'new-project-card';
            createWrap.innerHTML = `
                <button type="button" class="new-project-btn" id="create-project-btn">+</button>
                <p class="new-project-title">创建新项目</p>
            `;
            createWrap.querySelector('#create-project-btn').addEventListener('click', async () => {
                try {
                    const created = await apiRequest('/api/projects', {
                        method: 'POST'
                    });
                    await refreshProjects();
                    await openProject(created.id);
                } catch (error) {
                    console.error('Create project failed:', error);
                    alert('创建项目失败，请检查服务是否已启动。');
                }
            });
            return createWrap;
        };

        const createProjectElement = (project) => {
            const fragment = projectCardTemplate.content.cloneNode(true);
            const card = fragment.querySelector('.project-card');
            const cover = fragment.querySelector('.project-card-cover');
            const coverInner = fragment.querySelector('.project-card-cover-inner');
            const duplicateBtn = fragment.querySelector('.project-duplicate-btn');
            const deleteBtn = fragment.querySelector('.project-delete-btn');
            const pinBtn = fragment.querySelector('.project-pin-btn');
            const title = fragment.querySelector('.project-card-title');
            const updated = fragment.querySelector('.project-card-updated');
            const pinned = isProjectPinned(project.id);
            const accessRole = String(project.accessRole || '').toLowerCase();

            title.textContent = project.name || '未命名项目';
            updated.textContent = formatUpdatedTime(project.updatedAt);
            if (accessRole) card.dataset.accessRole = accessRole;
            card.classList.toggle('pinned', pinned);
            updatePinButtonState(pinBtn, pinned);
            const hasPreviewImage = Boolean(project.previewImage);
            card.classList.toggle('no-preview', !hasPreviewImage);

            if (hasPreviewImage) {
                coverInner.style.backgroundImage = `url(${project.previewImage})`;
            }

            cover.addEventListener('click', () => {
                openProject(project.id).catch((error) => {
                    console.error('Open project failed:', error);
                    alert('打开项目失败。');
                });
            });

            if (project.capabilities?.canEdit) {
                title.addEventListener('click', (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    if (isMobileView) {
                        // 手机端禁止行内改名：点标题直接打开项目
                        openProject(project.id).catch((error) => {
                            console.error('Open project failed:', error);
                            alert('打开项目失败。');
                        });
                        return;
                    }
                    startInlineProjectRename(project, title);
                });
            } else {
                title.classList.add('is-readonly');
                if (isMobileView) {
                    // 手机端只读项目同样点标题直接打开
                    title.addEventListener('click', (event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        openProject(project.id).catch((error) => {
                            console.error('Open project failed:', error);
                            alert('打开项目失败。');
                        });
                    });
                }
            }

            if (deleteBtn) {
                deleteBtn.classList.toggle('hidden', !project.capabilities?.canDelete);
                deleteBtn.addEventListener('click', (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    deleteProject(project.id, project.name);
                });
            }

            if (duplicateBtn) {
                duplicateBtn.classList.toggle('hidden', !project.capabilities?.canDuplicate);
                duplicateBtn.addEventListener('click', (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    duplicateProject(project.id);
                });
            }

            if (pinBtn) {
                pinBtn.addEventListener('click', (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    toggleProjectPin(project.id);
                });
            }

            card.dataset.projectId = String(project.id);
            return fragment;
        };

        if (!isAdminHome) {
            projectsCache.forEach((project) => projectsGrid.appendChild(createProjectElement(project)));
            projectsGrid.appendChild(createProjectCard());
            return;
        }

        const groupsByOwner = new Map();
        const currentOwner = {
            id: appUser.id,
            username: appUser.username,
            displayName: appUser.displayName || appUser.username
        };
        groupsByOwner.set(String(currentOwner.id), { owner: currentOwner, projects: [] });

        projectsCache.forEach((project) => {
            const owner = project.owner || currentOwner;
            const key = String(owner.id ?? owner.username);
            if (!groupsByOwner.has(key)) groupsByOwner.set(key, { owner, projects: [] });
            groupsByOwner.get(key).projects.push(project);
        });

        const groups = Array.from(groupsByOwner.values()).sort((left, right) => {
            const leftIsCurrent = Number(left.owner.id) === Number(appUser.id);
            const rightIsCurrent = Number(right.owner.id) === Number(appUser.id);
            if (leftIsCurrent !== rightIsCurrent) return leftIsCurrent ? -1 : 1;
            return String(left.owner.displayName || left.owner.username).localeCompare(
                String(right.owner.displayName || right.owner.username),
                'zh-Hans-CN'
            );
        });

        groups.forEach(({ owner, projects }) => {
            const section = document.createElement('section');
            section.className = 'account-project-group';
            const groupKey = String(owner.id ?? owner.username);
            const collapsedGroups = loadCollapsedAdminGroups();
            const isCollapsed = Boolean(collapsedGroups[groupKey]);

            const divider = document.createElement('header');
            divider.className = 'account-project-divider';
            divider.innerHTML = `
                <button type="button" class="scene-divider-toggle-btn account-project-collapse-btn" aria-label="折叠项目" aria-expanded="true">▾</button>
                <span class="account-project-divider-line" aria-hidden="true"></span>
                <div class="account-project-divider-label">
                    <span class="account-project-online-dot" aria-hidden="true"></span>
                    <strong class="account-project-owner"></strong>
                    <span class="account-project-meta"></span>
                </div>
                <span class="account-project-divider-line" aria-hidden="true"></span>
            `;
            divider.querySelector('.account-project-owner').textContent = owner.displayName || owner.username;
            divider.querySelector('.account-project-meta').textContent = `@${owner.username} · ${projects.length} 个项目`;
            const onlineDot = divider.querySelector('.account-project-online-dot');
            onlineDot.dataset.userId = String(owner.id);
            onlineDot.title = '当前未打开项目';

            const grid = document.createElement('div');
            grid.className = 'account-project-grid';
            projects.forEach((project) => grid.appendChild(createProjectElement(project)));
            if (Number(owner.id) === Number(appUser.id)) grid.appendChild(createProjectCard());

            const collapseButton = divider.querySelector('.account-project-collapse-btn');
            const setCollapsed = (nextCollapsed) => {
                section.classList.toggle('is-collapsed', nextCollapsed);
                collapseButton.setAttribute('aria-expanded', String(!nextCollapsed));
                collapseButton.setAttribute('aria-label', nextCollapsed ? '展开项目' : '折叠项目');
                collapseButton.textContent = nextCollapsed ? '▸' : '▾';
                const nextGroups = loadCollapsedAdminGroups();
                if (nextCollapsed) nextGroups[groupKey] = true;
                else delete nextGroups[groupKey];
                saveCollapsedAdminGroups(nextGroups);
            };
            collapseButton.addEventListener('click', () => setCollapsed(!section.classList.contains('is-collapsed')));
            setCollapsed(isCollapsed);

            section.appendChild(divider);
            section.appendChild(grid);
            projectsGrid.appendChild(section);
        });
    }

    async function refreshAdminPresence() {
        if (!appUser?.isAdmin || adminPresenceRefreshPromise) return adminPresenceRefreshPromise;
        adminPresenceRefreshPromise = (async () => {
            try {
                const payload = await apiRequest('/api/admin/project-presence');
                const activeUserIds = new Set((payload?.userIds || []).map(String));
                projectsGrid.querySelectorAll('.account-project-online-dot[data-user-id]').forEach((dot) => {
                    const isOnline = activeUserIds.has(dot.dataset.userId);
                    dot.classList.toggle('is-online', isOnline);
                    dot.title = isOnline ? '已打开项目' : '当前未打开项目';
                });
            } catch (error) {
                console.warn('Refresh project presence failed:', error);
            }
        })();
        try {
            return await adminPresenceRefreshPromise;
        } finally {
            adminPresenceRefreshPromise = null;
        }
    }

    async function refreshProjects() {
        const perfMeta = {
            sort: projectSortSelect.value,
            searchLength: projectSearchInput.value.trim().length,
            projectCount: 0
        };
        const params = new URLSearchParams();
        params.set('sort', projectSortSelect.value);
        const keyword = projectSearchInput.value.trim();
        if (keyword) {
            params.set('search', keyword);
        }

        await perfMeasureAsync('refreshProjects', async () => {
            try {
                const projects = await apiRequest(`/api/projects?${params.toString()}`);
                perfMeta.projectCount = Array.isArray(projects) ? projects.length : 0;
                projectsCache = sortProjectsByPinned(projects);
                renderProjects();
                await refreshAdminPresence();
            } catch (error) {
                console.error('Load project list failed:', error);
                projectsGrid.innerHTML = '<p style="color:#ef4444;font-size:1rem;">项目列表加载失败，请检查服务端是否已正常启动。</p>';
            }
        }, () => perfMeta);
    }

    function renderEditorSnapshot(snapshot, options = {}) {
        const { seedEmptyProject = false } = options;
        setMultiSelectMode(false);
        isRestoringState = true;
        try {
            if (projectInput) {
                projectInput.value = snapshot?.name || '';
            }
            if (sceneInput) {
                sceneInput.value = snapshot?.scene || '';
            }

            const targetAspect = snapshot?.aspectRatio || '16/9';
            const hasOption = Array.from(aspectRatioSelect.options).some((option) => option.value === targetAspect);
            aspectRatioSelect.value = hasOption ? targetAspect : '16/9';
            document.documentElement.style.setProperty('--shot-aspect', aspectRatioSelect.value);

            hoveredImageUploadContext = null;
            storyboardGrid.innerHTML = '';
            sceneDividerTriggerEl = null;
            cardInsertLayer = null;
            shotCount = 0;
            const shots = Array.isArray(snapshot?.shots) ? snapshot.shots : [];
            if (shots.length === 0 && seedEmptyProject) {
                for (let i = 0; i < DEFAULT_NEW_PROJECT_SHOT_COUNT; i += 1) {
                    addShot(false);
                }
            } else {
                shots.forEach((shotData) => {
                    if (isSceneDividerShot(shotData)) {
                        addSceneDivider({ animate: false, shouldSave: false, dividerData: shotData });
                        return;
                    }
                    addShot(false, shotData);
                });
            }
            updateShotNumbers();
        } finally {
            isRestoringState = false;
            applyEditorAccess();
        }
    }

    function applyProjectToEditor(project) {
        const perfStartedAt = perfNow();
        const perfMeta = {
            projectId: project?.id || null,
            incomingShots: Array.isArray(project?.shots) ? project.shots.length : 0,
            renderedCards: 0,
            renderedDividers: 0
        };
        resetProjectHistoryState();
        currentProject = project;
        currentProjectId = project.id;
        currentProjectVersion = project.version;
        currentRundown = project.rundown || { version: 1, days: [] };
        currentCapabilities = project.capabilities || {};
        takeoverNoticeShown = false;
        sessionStorage.setItem(PROJECT_STORAGE_KEY, String(project.id));
        syncKnownServerImageIds(project.shots);

        renderEditorSnapshot(project, { seedEmptyProject: true });
        hasUnsavedChanges = false;
        setSaveStatusState('saved');
        projectHistory.reset(buildHistorySnapshot());
        updateHistoryButtons();

        if (perfState.enabled) {
            perfMeta.renderedCards = storyboardGrid.querySelectorAll('.shot-card').length;
            perfMeta.renderedDividers = storyboardGrid.querySelectorAll('.scene-divider').length;
        }
        perfRecord('applyProjectToEditor', perfNow() - perfStartedAt, perfMeta);
    }

    // =========================================================
    // 多人协同：SSE / 单卡占位锁 / 增量刷新
    // =========================================================

    function normalizeSnapshotShot(shot) {
        if (!shot || typeof shot !== 'object') return shot;
        if (isSceneDividerShot(shot)) {
            return {
                type: 'scene-divider',
                label: typeof shot.label === 'string' ? shot.label : '',
                collapsed: Boolean(shot.collapsed),
                cardId: normalizeCardId(shot.cardId)
            };
        }
        // 与 serializeCard 的输出字段对齐，避免服务端缺失可选字段时被误判为“有改动”
        return {
            shotUnitId: typeof shot.shotUnitId === 'string' ? shot.shotUnitId : '',
            cardId: normalizeCardId(shot.cardId),
            headerColor: typeof shot.headerColor === 'string' && shot.headerColor ? shot.headerColor : DEFAULT_SCENE_HEADER_COLOR,
            vfx: Boolean(shot.vfx),
            timeRange: typeof shot.timeRange === 'string' ? shot.timeRange : '',
            move: typeof shot.move === 'string' && shot.move ? shot.move : 'Static固定',
            action: typeof shot.action === 'string' ? shot.action : '',
            shotSize: typeof shot.shotSize === 'string' ? shot.shotSize : '',
            cameraMovement: typeof shot.cameraMovement === 'string' ? shot.cameraMovement : '',
            camera: typeof shot.camera === 'string' ? shot.camera : '',
            dialogue: typeof shot.dialogue === 'string' ? shot.dialogue : '',
            actionHtml: typeof shot.actionHtml === 'string' ? shot.actionHtml : '',
            cameraHtml: typeof shot.cameraHtml === 'string' ? shot.cameraHtml : '',
            dialogueHtml: typeof shot.dialogueHtml === 'string' ? shot.dialogueHtml : '',
            imageId: typeof shot.imageId === 'string' ? shot.imageId : '',
            imageSrc: typeof shot.imageSrc === 'string' ? shot.imageSrc : '',
            hasImage: Boolean(shot.hasImage)
        };
    }

    function cloneSnapshot(project) {
        const shots = Array.isArray(project?.shots)
            ? project.shots.map((shot) => normalizeSnapshotShot(shot))
            : [];
        let rundown;
        try {
            rundown = project?.rundown ? JSON.parse(JSON.stringify(project.rundown)) : { version: 1, days: [] };
        } catch {
            rundown = { version: 1, days: [] };
        }
        return {
            name: project?.name || '',
            scene: project?.scene || '',
            aspectRatio: project?.aspectRatio || '16/9',
            shots,
            rundown
        };
    }

    function ensureCollabClient() {
        if (collabClient) return collabClient;
        collabClient = createCollabClient({
            apiRequest,
            clientId: PROJECT_PRESENCE_ID,
            onInit: handleCollabInit,
            onCollaborators: handleCollaborators,
            onLocks: handleLocks,
            onProjectUpdated: applyRemoteProjectUpdate,
            onConnectionStateChange: handleCollabConnectionState
        });
        return collabClient;
    }

    function teardownCollab() {
        if (focusReleaseTimer) { clearTimeout(focusReleaseTimer); focusReleaseTimer = null; }
        if (metaReleaseTimer) { clearTimeout(metaReleaseTimer); metaReleaseTimer = null; }
        activeLockItemKey = '';
        orderLockHeld = false;
        rundownLockHeld = false;
        if (collabClient) {
            try { collabClient.disconnect(); } catch { /* ignore */ }
        }
        remoteItemLocks = new Map();
        activeCollaborators = [];
        currentProjectItemLocks = [];
        collabConnectionState = 'idle';
        lastSyncedSnapshot = null;
        offlineDraftPending = false;
        collabPausedForPrint = false;
        lockBlockedItemKeys.clear();
    }

    function rebuildRemoteItemLocks() {
        remoteItemLocks = new Map();
        (currentProjectItemLocks || []).forEach((lock) => {
            if (!lock || !lock.itemKey) return;
            const isMine = Boolean(lock.clientId && lock.clientId === PROJECT_PRESENCE_ID);
            if (!isMine) remoteItemLocks.set(lock.itemKey, lock);
        });
    }

    function handleCollabInit(data) {
        if (Array.isArray(data?.collaborators)) activeCollaborators = data.collaborators;
        if (Array.isArray(data?.itemLocks)) {
            currentProjectItemLocks = data.itemLocks;
            rebuildRemoteItemLocks();
        }
        applyRemoteItemLocksToDom();
        renderCollabStatusBanner();
    }

    function handleCollaborators(list) {
        activeCollaborators = Array.isArray(list) ? list : [];
        renderCollabStatusBanner();
    }

    function handleLocks(list) {
        currentProjectItemLocks = Array.isArray(list) ? list : [];
        rebuildRemoteItemLocks();
        applyRemoteItemLocksToDom();
        if (lockBlockedItemKeys.size > 0) {
            Array.from(lockBlockedItemKeys).forEach((key) => {
                if (!remoteItemLocks.has(key)) lockBlockedItemKeys.delete(key);
            });
        }
        renderCollabStatusBanner();
        if (lockBlockedItemKeys.size === 0 && hasUnsavedChanges && !saveConflictActive && !editorReadOnly) {
            scheduleSaveState();
        }
    }

    function handleCollabConnectionState(state, info = {}) {
        collabConnectionState = state;
        if (state === 'connected') {
            offlineDraftPending = Boolean(currentCapabilities.canEdit && loadOfflineOpsDraft(currentProjectId));
            if (info && info.canResubmitDraft) {
                resubmitOfflineDraft();
            }
        }
        renderCollabStatusBanner();
    }

    async function resubmitOfflineDraft() {
        if (!currentProjectId || isShareMode || !currentCapabilities.canEdit) return;
        const projectId = currentProjectId;
        const draft = loadOfflineOpsDraft(projectId);
        if (!draft || draft.length === 0) {
            offlineDraftPending = false;
            return;
        }
        // 同一会话里若仍有未保存改动，直接重新 diff 全量提交，避免漏掉草稿之后的编辑
        if (hasUnsavedChanges && lastSyncedSnapshot) {
            offlineDraftPending = false;
            scheduleSaveState();
            return;
        }
        try {
            const result = await ensureCollabClient().sendOps(projectId, draft);
            if (currentProjectId !== projectId) return;
            clearOfflineOpsDraft(projectId);
            offlineDraftPending = false;
            if (result && Number.isInteger(result.version)) currentProjectVersion = result.version;
            if (result?.project) {
                currentProject = result.project;
                syncKnownServerImageIds(result.project.shots);
                lastSyncedSnapshot = cloneSnapshot(result.project);
                if (!hasUnsavedChanges) {
                    applyProjectToEditor(result.project);
                    switchToEditor({ syncHistory: false });
                }
            }
            setSaveStatusState('saved');
            renderCollabStatusBanner();
        } catch {
            offlineDraftPending = true;
            saveOfflineOpsDraft(projectId, draft);
            renderCollabStatusBanner();
        }
    }

    function createSaveStatusIndicator() {
        const status = document.createElement('span');
        status.className = 'save-status-indicator';
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'polite');
        const dot = document.createElement('span');
        dot.className = 'save-status-dot';
        dot.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        label.className = 'save-status-label';
        label.textContent = '已保存';
        status.append(dot, label);
        saveStatusElement = status;
        return status;
    }

    function createCollabPopover(members) {
        const list = Array.isArray(members) ? members : [];
        const popover = document.createElement('div');
        popover.className = 'edit-lock-collab-popover';
        popover.setAttribute('role', 'tooltip');

        const title = document.createElement('div');
        title.className = 'edit-lock-collab-popover-title';
        title.textContent = list.length === 1
            ? '当前编辑者'
            : `在线协作者（${list.length}）`;
        popover.appendChild(title);

        const ul = document.createElement('ul');
        ul.className = 'edit-lock-collab-popover-list';
        const currentUserId = Number(accessContext?.user?.id);
        list.forEach((member) => {
            const li = document.createElement('li');
            li.className = 'edit-lock-collab-popover-item';
            const name = member.displayName || member.username || '';
            li.appendChild(createAvatarElement({
                name,
                username: member.username || '',
                avatarUrl: member.avatarUrl || '',
                className: 'edit-lock-popover-avatar'
            }));
            const nameSpan = document.createElement('span');
            nameSpan.className = 'edit-lock-popover-name';
            nameSpan.textContent = name;
            li.appendChild(nameSpan);
            if (member.userId != null && Number(member.userId) === currentUserId) {
                const selfTag = document.createElement('span');
                selfTag.className = 'edit-lock-popover-tag';
                selfTag.textContent = '我';
                li.appendChild(selfTag);
            }
            if (member.canEdit === false) {
                const readonlyTag = document.createElement('span');
                readonlyTag.className = 'edit-lock-popover-tag is-readonly';
                readonlyTag.textContent = '只读';
                li.appendChild(readonlyTag);
            }
            ul.appendChild(li);
        });
        popover.appendChild(ul);
        return popover;
    }

    function orderCollaboratorsWithSelfFirst(members) {
        const list = Array.isArray(members) ? members : [];
        const currentUserId = Number(accessContext?.user?.id);
        if (!Number.isFinite(currentUserId)) return list;
        return [...list].sort((left, right) => {
            const leftIsSelf = left?.userId != null && Number(left.userId) === currentUserId ? 0 : 1;
            const rightIsSelf = right?.userId != null && Number(right.userId) === currentUserId ? 0 : 1;
            return leftIsSelf - rightIsSelf;
        });
    }

    function buildMultiCollabBanner(members) {
        if (!editLockBanner) return;
        const orderedMembers = orderCollaboratorsWithSelfFirst(members);
        editLockBanner.innerHTML = '';
        saveStatusElement = null;
        editLockBanner.classList.remove('hidden', 'has-actions', 'has-readonly-status');
        editLockBanner.classList.add('has-editor', 'has-save-status', 'is-multi-collab');
        editLockBanner.dataset.tone = 'editing';

        const main = document.createElement('div');
        main.className = 'edit-lock-main';
        const stack = document.createElement('div');
        stack.className = 'edit-lock-avatar-stack';
        const visible = orderedMembers.slice(0, 3);
        visible.forEach((member) => {
            stack.appendChild(createAvatarElement({
                name: member.displayName || member.username || '',
                username: member.username || '',
                avatarUrl: member.avatarUrl || '',
                className: 'edit-lock-stack-avatar'
            }));
        });
        if (orderedMembers.length > visible.length) {
            const more = document.createElement('span');
            more.className = 'edit-lock-avatar-more';
            more.textContent = `+${orderedMembers.length - visible.length}`;
            stack.appendChild(more);
        }
        main.appendChild(stack);

        const text = document.createElement('span');
        text.className = 'edit-lock-message';
        const count = document.createElement('span');
        count.className = 'edit-lock-name';
        count.textContent = `${orderedMembers.length} 人协同中`;
        text.appendChild(count);
        main.appendChild(text);
        main.appendChild(createSaveStatusIndicator());
        editLockBanner.appendChild(main);
        editLockBanner.appendChild(createCollabPopover(orderedMembers));
        editLockBanner.removeAttribute('title');
        renderSaveStatus();
        syncEditLockCompactMode();
    }

    function renderCollabStatusBanner() {
        if (!editLockBanner || isShareMode || isMobileView) return;
        if (!currentProjectId || saveConflictActive) return;

        const self = accessContext?.user || {};
        const selfName = self.displayName || self.username || '我';
        const canEdit = Boolean(currentCapabilities.canEdit);

        if (!canEdit) {
            const editors = activeCollaborators.filter((member) => member && member.canEdit);
            const holder = editors[0] || null;
            if (holder) {
                setLockBanner('', {
                    editor: {
                        name: holder.displayName || holder.username || '',
                        username: holder.username || '',
                        avatarUrl: holder.avatarUrl || ''
                    },
                    stateText: '正在编辑',
                    showReadonlyStatus: true
                });
            } else {
                setLockBanner('你对该项目拥有只读权限。');
            }
            return;
        }

        if (collabConnectionState === 'reconnecting' || offlineDraftPending) {
            setLockBanner('网络已断开，改动已暂存本地，正在重连…', { tone: 'offline' });
            return;
        }

        if (activeCollaborators.length > 1) {
            buildMultiCollabBanner(activeCollaborators);
            return;
        }

        setLockBanner('', {
            showSaveStatus: true,
            editor: {
                name: selfName,
                username: self.username || '',
                avatarUrl: self.avatarUrl || ''
            },
            stateText: '正在编辑'
        });
    }

    function setCardControlsDisabled(card, disabled) {
        card.querySelectorAll('[contenteditable]').forEach((el) => {
            el.setAttribute('contenteditable', disabled ? 'false' : (editorReadOnly ? 'false' : 'true'));
            el.setAttribute('aria-readonly', (disabled || editorReadOnly) ? 'true' : 'false');
        });
        card.querySelectorAll('input, select, button').forEach((control) => {
            if (control.closest('.card-remote-lock-badge')) return;
            control.disabled = disabled ? true : Boolean(editorReadOnly);
        });
    }

    function renderCardLockBadge(card, lock, itemKey) {
        const isShotCard = card.classList.contains('shot-card');
        const mount = isShotCard ? card.querySelector('.header-right-actions') : card;
        if (!mount) return;
        let badge = card.querySelector('.card-remote-lock-badge');
        const name = lock.displayName || lock.username || '协作者';
        const canTakeover = Boolean(currentCapabilities.canForceLock);
        const signature = `${lock.userId || ''}|${lock.avatarUrl || ''}|${name}|${canTakeover ? '1' : '0'}`;
        if (badge && badge.dataset.lockSignature === signature) {
            if (badge.parentElement !== mount) mount.appendChild(badge);
            return;
        }
        if (!badge) {
            badge = document.createElement('div');
            badge.className = 'card-remote-lock-badge';
        }
        badge.innerHTML = '';
        badge.dataset.lockSignature = signature;
        badge.appendChild(createAvatarElement({
            name,
            username: lock.username || '',
            avatarUrl: lock.avatarUrl || '',
            className: 'card-remote-lock-avatar'
        }));
        if (canTakeover) {
            badge.title = `${name}正在编辑（点击接管）`;
            badge.classList.add('is-takeoverable');
            badge.onclick = (event) => {
                event.stopPropagation();
                event.preventDefault();
                if (window.confirm(`确认强制接管 ${name} 对这张卡片的编辑？`)) {
                    forceTakeoverCardLock(itemKey);
                }
            };
        } else {
            badge.title = `${name}正在编辑`;
            badge.classList.remove('is-takeoverable');
            badge.onclick = null;
        }
        if (badge.parentElement !== mount) {
            mount.appendChild(badge);
        }
    }

    async function forceTakeoverCardLock(itemKey) {
        if (!collabClient) return;
        const result = await collabClient.claimLock(itemKey, { force: true });
        if (result && result.ok) {
            remoteItemLocks.delete(itemKey);
            applyRemoteItemLocksToDom();
            activeLockItemKey = itemKey;
        } else if (result && result.lock) {
            showClipboardToast(`${result.lock.displayName || result.lock.username || '协作者'} 正在编辑该卡片`);
        }
    }

    function applyMetaLockToDom() {
        const metaLock = remoteItemLocks.get('meta');
        const locked = Boolean(metaLock) && !editorReadOnly;
        const name = metaLock ? (metaLock.displayName || metaLock.username || '协作者') : '';
        if (projectInput) {
            projectInput.readOnly = editorReadOnly || locked;
            if (locked) projectInput.title = `${name}正在编辑项目信息`;
            else projectInput.removeAttribute('title');
        }
        if (aspectRatioSelect) {
            aspectRatioSelect.disabled = editorReadOnly || locked;
            if (locked) aspectRatioSelect.title = `${name}正在编辑项目信息`;
            else aspectRatioSelect.removeAttribute('title');
        }
        if (projectHeader) projectHeader.classList.toggle('is-meta-remote-locked', locked);
    }

    function applyRemoteItemLocksToDom() {
        if (!storyboardGrid) return;
        storyboardGrid.querySelectorAll('.shot-card, .scene-divider').forEach((card) => {
            const cardId = normalizeCardId(card.dataset.cardId);
            const itemKey = cardId ? `card:${cardId}` : '';
            const lock = itemKey ? remoteItemLocks.get(itemKey) : null;
            if (lock) {
                card.classList.add('is-remote-locked');
                setCardControlsDisabled(card, true);
                renderCardLockBadge(card, lock, itemKey);
            } else {
                card.classList.remove('is-remote-locked');
                const badge = card.querySelector('.card-remote-lock-badge');
                if (badge) badge.remove();
                setCardControlsDisabled(card, false);
            }
        });
        applyMetaLockToDom();
    }

    function getCardLockInfo(target) {
        if (!(target instanceof Element)) return null;
        const card = target.closest('.shot-card, .scene-divider');
        if (!card || !storyboardGrid.contains(card)) return null;
        const cardId = normalizeCardId(card.dataset.cardId);
        if (!cardId) return null;
        return { card, cardId, itemKey: `card:${cardId}` };
    }

    function claimCardLock(itemKey) {
        if (!collabClient || editorReadOnly || isShareMode || !itemKey) return;
        if (remoteItemLocks.has(itemKey)) return;
        if (activeLockItemKey && activeLockItemKey !== itemKey) {
            const previous = activeLockItemKey;
            if (focusReleaseTimer) { clearTimeout(focusReleaseTimer); focusReleaseTimer = null; }
            focusReleaseTimer = setTimeout(() => {
                focusReleaseTimer = null;
                if (activeLockItemKey !== previous) releaseCardLock(previous);
            }, 250);
        }
        activeLockItemKey = itemKey;
        collabClient.claimLock(itemKey).then((result) => {
            if (result && result.ok === false && result.lock) {
                remoteItemLocks.set(itemKey, result.lock);
                applyRemoteItemLocksToDom();
                showClipboardToast(`${result.lock.displayName || result.lock.username || '协作者'} 正在编辑该卡片`);
            }
        }).catch(() => {});
    }

    function releaseCardLock(itemKey) {
        if (!collabClient || !itemKey) return;
        if (activeLockItemKey === itemKey) activeLockItemKey = '';
        collabClient.releaseLock(itemKey).catch(() => {});
    }

    function scheduleReleaseCard(itemKey) {
        if (!itemKey) return;
        if (focusReleaseTimer) { clearTimeout(focusReleaseTimer); focusReleaseTimer = null; }
        focusReleaseTimer = setTimeout(() => {
            focusReleaseTimer = null;
            if (activeLockItemKey !== itemKey) return;
            if (itemKey.startsWith('card:')) {
                const cardId = normalizeCardId(itemKey.slice(5));
                const cardEl = cardId
                    ? getStoryboardContentNodes().find((el) => normalizeCardId(el.dataset.cardId) === cardId)
                    : null;
                const active = document.activeElement;
                if (cardEl && active && cardEl.contains(active)) return;
            }
            activeLockItemKey = '';
            releaseCardLock(itemKey);
        }, 250);
    }

    function handleStoryboardPointerDown(event) {
        if (editorReadOnly || isShareMode) return;
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (target.closest('.card-remote-lock-badge')) return;
        const info = getCardLockInfo(target);
        if (!info) return;
        if (remoteItemLocks.has(info.itemKey)) {
            event.preventDefault();
            event.stopPropagation();
            const lock = remoteItemLocks.get(info.itemKey);
            showClipboardToast(`${lock?.displayName || lock?.username || '协作者'} 正在编辑该卡片`);
            return;
        }
        claimCardLock(info.itemKey);
    }

    function handleStoryboardFocusIn(event) {
        if (editorReadOnly || isShareMode) return;
        const info = getCardLockInfo(event.target);
        if (!info) return;
        if (remoteItemLocks.has(info.itemKey)) {
            if (typeof event.target.blur === 'function') event.target.blur();
            const lock = remoteItemLocks.get(info.itemKey);
            showClipboardToast(`${lock?.displayName || lock?.username || '协作者'} 正在编辑该卡片`);
            return;
        }
        claimCardLock(info.itemKey);
    }

    function handleStoryboardFocusOut(event) {
        if (editorReadOnly || isShareMode) return;
        const info = getCardLockInfo(event.target);
        if (!info) return;
        const next = event.relatedTarget;
        if (next instanceof Element && info.card.contains(next)) return;
        // 点击非聚焦控件时 relatedTarget 为 null，也要在 250ms 后尝试释放；
        // 定时器内会再次检查焦点是否仍在这张卡里。
        if (next instanceof Element && storyboardGrid.contains(next)) return; // 另一张卡由它的 focusin 处理
        scheduleReleaseCard(info.itemKey);
    }

    function claimMetaLock() {
        if (!collabClient || editorReadOnly || isShareMode) return;
        if (remoteItemLocks.has('meta')) return;
        collabClient.claimLock('meta').then((result) => {
            if (result && result.ok === false && result.lock) {
                remoteItemLocks.set('meta', result.lock);
                applyMetaLockToDom();
                showClipboardToast(`${result.lock.displayName || result.lock.username || '协作者'} 正在编辑项目信息`);
            }
        }).catch(() => {});
    }

    function scheduleReleaseMeta() {
        if (metaReleaseTimer) { clearTimeout(metaReleaseTimer); metaReleaseTimer = null; }
        metaReleaseTimer = setTimeout(() => {
            metaReleaseTimer = null;
            const active = document.activeElement;
            if (active === projectInput || active === aspectRatioSelect) return;
            if (collabClient) collabClient.releaseLock('meta').catch(() => {});
        }, 300);
    }

    function claimOrderLock() {
        if (!collabClient || editorReadOnly || isShareMode || orderLockHeld) return;
        orderLockHeld = true;
        collabClient.claimLock('order').then((result) => {
            if (result && result.ok === false && result.lock) {
                orderLockHeld = false;
                showClipboardToast(`${result.lock.displayName || result.lock.username || '协作者'} 正在调整排序`);
            }
        }).catch(() => { orderLockHeld = false; });
    }

    function releaseOrderLock() {
        if (!collabClient || !orderLockHeld) return;
        orderLockHeld = false;
        collabClient.releaseLock('order').catch(() => {});
    }

    function claimRundownLock() {
        if (!collabClient || editorReadOnly || isShareMode || rundownLockHeld) return;
        rundownLockHeld = true;
        collabClient.claimLock('rundown').then((result) => {
            if (result && result.ok === false && result.lock) {
                rundownLockHeld = false;
                showClipboardToast(`${result.lock.displayName || result.lock.username || '协作者'} 正在编辑 Rundown`);
            }
        }).catch(() => { rundownLockHeld = false; });
    }

    function releaseRundownLock() {
        if (!collabClient || !rundownLockHeld) return;
        rundownLockHeld = false;
        collabClient.releaseLock('rundown').catch(() => {});
    }

    function isMetaFocused() {
        const active = document.activeElement;
        if (!active) return false;
        return active === projectInput || active === aspectRatioSelect;
    }

    function stableStringifyLocal(value) {
        if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
        if (Array.isArray(value)) return `[${value.map((item) => stableStringifyLocal(item)).join(',')}]`;
        return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringifyLocal(value[key])}`).join(',')}}`;
    }

    function itemsContentEqualLocal(left, right) {
        const a = { ...left };
        const b = { ...right };
        const sameImageId = String(left?.imageId || '') === String(right?.imageId || '');
        if (sameImageId && typeof right?.imageSrc === 'string' && !right.imageSrc.startsWith('data:')) {
            delete a.imageSrc;
            delete b.imageSrc;
        }
        return stableStringifyLocal(a) === stableStringifyLocal(b);
    }

    function isRemoteItemUnchanged(el, item) {
        const local = serializeStoryboardItem(el);
        if (!local) return false;
        return itemsContentEqualLocal(local, item);
    }

    function reconcileRemoteStoryboard(project, protectedCardIds) {
        const remoteShots = (Array.isArray(project?.shots) ? project.shots : []).map((shot) => normalizeSnapshotShot(shot));
        const remoteIds = new Set(remoteShots.map((item) => normalizeCardId(item?.cardId)).filter(Boolean));
        const existing = new Map();
        storyboardGrid.querySelectorAll(':scope > .shot-card, :scope > .scene-divider').forEach((el) => {
            const id = normalizeCardId(el.dataset.cardId);
            if (id && !existing.has(id)) existing.set(id, el);
        });

        remoteShots.forEach((item) => {
            const id = normalizeCardId(item?.cardId);
            if (!id) return;
            const isDivider = isSceneDividerShot(item);
            const current = existing.get(id);
            if (current) {
                if (protectedCardIds.has(id)) return;
                if (isRemoteItemUnchanged(current, item)) return;
                const replacement = isDivider
                    ? addSceneDivider({ animate: false, shouldSave: false, dividerData: item })
                    : addShot(false, item);
                if (replacement) {
                    if (current.isConnected) current.replaceWith(replacement);
                    existing.set(id, replacement);
                }
                return;
            }
            // 本地已删除（受保护）的卡片不要被远端重新创建，保留删除意图待下次保存
            if (protectedCardIds.has(id)) return;
            const created = isDivider
                ? addSceneDivider({ animate: false, shouldSave: false, dividerData: item })
                : addShot(false, item);
            if (created) existing.set(id, created);
        });
        existing.forEach((el, id) => {
            if (!remoteIds.has(id) && !protectedCardIds.has(id) && el.isConnected) {
                el.remove();
            }
        });

        // 仅移动错位节点，按远端顺序重排，尽量不打断当前焦点
        const desired = remoteShots
            .map((item) => existing.get(normalizeCardId(item?.cardId)))
            .filter((el) => el && el.isConnected);
        desired.forEach((node, index) => {
            const prev = index > 0 ? desired[index - 1] : null;
            if (prev) {
                if (node.previousElementSibling === prev) return;
                storyboardGrid.insertBefore(node, prev.nextElementSibling);
            } else {
                const first = getStoryboardContentNodes()[0];
                if (first === node) return;
                if (first) storyboardGrid.insertBefore(node, first);
                else appendStoryboardItem(node);
            }
        });
    }

    function updateBaselineFromRemote(project) {
        // 基线始终代表“服务端最新状态”。受保护的本地改动不在 DOM 上被覆盖，
        // 但仍会相对新基线呈现为差异，下一次保存时自然提交。
        lastSyncedSnapshot = cloneSnapshot(project);
    }

    function applyRemoteProjectUpdate(payload) {
        if (!payload || !payload.project) return;
        if (payload.actorClientId && payload.actorClientId === PROJECT_PRESENCE_ID) return;
        const project = payload.project;
        if (!currentProjectId || project.id !== currentProjectId) return;
        if (isShareMode) return;

        const localSnapshot = buildStateSnapshot();
        const localDiff = lastSyncedSnapshot ? computeProjectDiffOps(lastSyncedSnapshot, localSnapshot) : [];
        const protectedCardIds = new Set();
        const focusInfo = getCardLockInfo(document.activeElement);
        if (focusInfo) protectedCardIds.add(focusInfo.cardId);
        if (collabClient && typeof collabClient.getHeldLocks === 'function') {
            collabClient.getHeldLocks().forEach((key) => {
                if (typeof key === 'string' && key.startsWith('card:')) protectedCardIds.add(key.slice(5));
            });
        }
        if (activeLockItemKey.startsWith('card:')) protectedCardIds.add(activeLockItemKey.slice(5));
        localDiff.forEach((op) => {
            if (op.type === 'upsert-item' && op.item && op.item.cardId) protectedCardIds.add(op.item.cardId);
            if (op.type === 'delete-items') (op.cardIds || []).forEach((id) => protectedCardIds.add(id));
        });
        const localMetaChanged = localDiff.some((op) => op.type === 'update-meta');
        const localRundownChanged = localDiff.some((op) => op.type === 'update-rundown');

        isRestoringState = true;
        try {
            if (!localMetaChanged && !isMetaFocused()) {
                if (projectInput && projectInput.value !== (project.name || '')) projectInput.value = project.name || '';
                const aspect = project.aspectRatio || '16/9';
                if (aspectRatioSelect && aspectRatioSelect.value !== aspect) {
                    aspectRatioSelect.value = aspect;
                    document.documentElement.style.setProperty('--shot-aspect', aspect);
                }
            }
            reconcileRemoteStoryboard(project, protectedCardIds);
            if (!localRundownChanged && getActiveHistoryView() !== 'rundown') {
                currentRundown = project.rundown || { version: 1, days: [] };
                try { rundownController.acceptSavedRundown(currentRundown); } catch { /* ignore */ }
            }
            if (payload.version !== undefined) currentProjectVersion = payload.version;
            currentProject = { ...(currentProject || {}), ...project };
            updateBaselineFromRemote(project);
        } finally {
            isRestoringState = false;
        }
        updateShotNumbers();
        scheduleSyncSceneHeaderInputByViewport();
        // 合并远端改动完成后同步历史基线（syncRemoteBase 不触碰 DOM，不会打断当前输入焦点）。
        if (localDiff.length === 0 && !pendingHistoryInputMeta) {
            projectHistory.syncRemoteBase(buildHistorySnapshot());
        }
        applyEditorAccess();
        renderCollabStatusBanner();
    }

    async function openProject(projectId, options = {}) {
        const {
            syncHistory = true,
            replaceHistory = false,
            flushSave = true
        } = options;

        const normalizedProjectId = normalizeProjectId(projectId);
        if (!normalizedProjectId) {
            throw new Error('Invalid project id');
        }

        if (flushSave && !await prepareToLeaveCurrentProject()) {
            switchToEditor({ syncHistory: true, replaceHistory: true });
            return false;
        }
        // 断开旧项目的实时通道与单卡锁
        teardownCollab();
        await releaseProjectPresence();
        const project = await apiRequest(`/api/projects/${normalizedProjectId}`);
        editLeaseToken = '';
        saveConflictActive = false;
        applyProjectToEditor(project);
        // 记录归一化后的基线快照，并同步初始单卡锁
        lastSyncedSnapshot = cloneSnapshot(project);
        currentProjectItemLocks = Array.isArray(project.itemLocks) ? project.itemLocks : [];
        rebuildRemoteItemLocks();
        switchToEditor({ syncHistory, replaceHistory });
        await startProjectPresence();
        // 非匿名分享：建立 SSE 实时通道（不再抢整本编辑锁）
        ensureCollabClient().connect(project.id);
        applyEditorAccess();
        if (!isMobileView) {
            if (currentCapabilities.canEdit) {
                setSaveStatusState(hasUnsavedChanges ? 'unsaved' : 'saved');
            }
            renderCollabStatusBanner();
        }
        return true;
    }

    if (typeof Sortable !== 'undefined') {
        storyboardSortable = new Sortable(storyboardGrid, {
            animation: 250,
            draggable: '.shot-card, .scene-divider',
            handle: '.drag-handle, .scene-divider-drag-zone',
            chosenClass: 'sortable-chosen',
            ghostClass: 'sortable-ghost',
            dragClass: 'sortable-drag',
            onStart: function (evt) {
                clearTextSelection();
                claimOrderLock();
                if (hoveredShotUnitId) {
                    setShotGroupHoverState(hoveredShotUnitId, false);
                }
                storyboardGrid.classList.add('is-sorting');
                document.body.classList.add('is-sorting');
                if (evt.item && evt.item.classList.contains('scene-divider')) {
                    startSceneDragContext(evt.item);
                }
            },
            onEnd: function (evt) {
                storyboardGrid.classList.remove('is-sorting');
                document.body.classList.remove('is-sorting');
                clearTextSelection();

                if (draggingSceneContext && evt.item === draggingSceneContext.divider) {
                    moveSceneCardsAfterDraggedDivider();
                }

                updateShotNumbers();
                commitEditorChange('调整排序');
                releaseOrderLock();

                if (evt.item) {
                    evt.item.classList.add('drag-settled');
                    setTimeout(() => evt.item.classList.remove('drag-settled'), 320);
                }
                clearSceneDragContext();
            }
        });
    }

    function resolveShotSelectValue(savedValue, legacyCameraText, allowedValues) {
        const normalizedSavedValue = typeof savedValue === 'string' ? savedValue.trim() : '';
        if (allowedValues.includes(normalizedSavedValue)) {
            return normalizedSavedValue;
        }

        const normalizedLegacyText = typeof legacyCameraText === 'string' ? legacyCameraText.trim() : '';
        if (!normalizedLegacyText) {
            return '';
        }

        return [...allowedValues]
            .sort((left, right) => right.length - left.length)
            .find((value) => normalizedLegacyText.includes(value)) || '';
    }

    function addShot(animate = true, shotData = null, options = {}) {
        const perfStartedAt = perfNow();
        const { beforeNode = null, historyLabel = '添加分镜' } = options;
        const perfMeta = {
            animate: Boolean(animate),
            hasShotData: Boolean(shotData),
            restoring: isRestoringState,
            totalCards: 0
        };
        shotCount++;
        const editorCardKey = ++editorCardKeySequence;
        const clone = template.content.cloneNode(true);
        const card = clone.querySelector('.shot-card');
        card.dataset.shotUnitId = typeof shotData?.shotUnitId === 'string' && shotData.shotUnitId.trim()
            ? shotData.shotUnitId.trim()
            : createShotUnitId();
        card.dataset.cardId = normalizeCardId(shotData?.cardId) || createStableCardId('card-');

        const radios = clone.querySelectorAll('input[type="radio"]');
        const uniqueId = `camera-move-${Date.now()}-${shotCount}`;
        radios.forEach((radio) => {
            radio.name = uniqueId;
        });

        const deleteBtn = clone.querySelector('.delete-shot-btn');
        deleteBtn.addEventListener('click', () => {
            if (shouldConfirmShotDeletion([card])) {
                const confirmed = window.confirm('确认删除这个镜头？');
                if (!confirmed) {
                    return;
                }
            }
            deleteShotCards([card]);
        });

        const imageContainer = clone.querySelector('.shot-image-container');
        const fileInput = clone.querySelector('.image-upload');
        const preview = clone.querySelector('.shot-image-preview');
        const placeholder = clone.querySelector('.image-placeholder');
        const replaceImageBtn = clone.querySelector('.replace-image-btn');
        const deleteImageBtn = clone.querySelector('.delete-image-btn');
        const imageContext = { card, container: imageContainer, fileInput, preview, placeholder };

        const vfxCheckbox = clone.querySelector('.vfx-checkbox input[type="checkbox"]');
        const shotTimeInput = clone.querySelector('.shot-time-input');
        const shotTimeInputSizer = clone.querySelector('.shot-time-input-sizer');
        const shotTimeDecrement = clone.querySelector('.shot-time-decrement');
        const shotTimeIncrement = clone.querySelector('.shot-time-increment');
        const actionField = clone.querySelector('.text-action');
        const shotSizeSelect = clone.querySelector('.shot-size-select');
        const cameraMovementSelect = clone.querySelector('.camera-movement-select');
        const dialogueField = clone.querySelector('.text-dialogue');

        preview.draggable = false;
        imageContainer.addEventListener('dragstart', (e) => e.preventDefault());
        preview.addEventListener('dragstart', (e) => e.preventDefault());

        imageContainer.addEventListener('click', () => {
            if (editorReadOnly) {
                // 只读 / 手机查看模式：禁止弹出上传，改为打开全屏灯箱
                if (preview.style.display !== 'none' && preview.src) {
                    const items = collectEditorLightboxItems();
                    const index = items.findIndex((item) => item.card === card);
                    openShotLightbox(items, Math.max(index, 0));
                }
                return;
            }
            fileInput.click();
        });

        fileInput.addEventListener('click', (e) => e.stopPropagation());
        imageContainer.addEventListener('mouseenter', () => {
            hoveredImageUploadContext = imageContext;
        });
        imageContainer.addEventListener('mouseleave', () => {
            if (hoveredImageUploadContext?.container === imageContainer) {
                hoveredImageUploadContext = null;
            }
        });

        replaceImageBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            fileInput.click();
        });
        deleteImageBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            clearImageFromCard(imageContext);
        });

        fileInput.addEventListener('change', (e) => {
            const file = e.target.files[0];
            if (file) {
                applyImageToCard(file, imageContext);
            }
        });

        const textFields = clone.querySelectorAll('.auto-resize-textarea');
        textFields.forEach((field) => {
            const isActionField = field.classList.contains('text-action');
            const textLabel = isActionField ? '编辑镜头内容' : '编辑备注';
            const textMergeKey = `shot-text:${editorCardKey}:${isActionField ? 'action' : 'dialogue'}`;
            field.addEventListener('paste', (event) => {
                // Chrome keeps a contenteditable field focused after the pointer moves away.
                // Let image pastes bubble to the hovered card's image handler instead of
                // consuming them as empty plain text here.
                if (!isMultiSelectMode
                    && !editorReadOnly
                    && getActiveHoveredImageUploadContext()
                    && clipboardHasImage(event.clipboardData)) {
                    return;
                }
                const plainText = event.clipboardData?.getData('text/plain') || '';
                event.preventDefault();
                event.stopPropagation();
                hideTextColorPalette();
                insertPlainTextIntoEditableField(field, plainText);
                cleanupEditableFieldMarkup(field);
                autoResizeTextarea(field);
                commitEditorChange(textLabel);
            });
            field.addEventListener('input', () => {
                cleanupEditableFieldMarkup(field);
                autoResizeTextarea(field);
                hideTextColorPalette();
                syncShotCardDisplayState(card);
                commitEditorChange(textLabel, { mergeKey: textMergeKey, immediate: false });
            });
            field.addEventListener('blur', () => {
                cleanupEditableFieldMarkup(field);
                autoResizeTextarea(field);
                syncShotCardDisplayState(card);
                sealHistoryInput();
            });
            field.addEventListener('mousedown', () => {
                hideTextColorPalette();
            });
            field.addEventListener('mouseup', (event) => {
                window.setTimeout(() => {
                    cacheActiveTextColorSelection(field, event.clientX, event.clientY);
                }, 0);
            });
            field.addEventListener('keyup', () => {
                window.setTimeout(() => {
                    cacheActiveTextColorSelection(field);
                }, 0);
            });
            requestAnimationFrame(() => autoResizeTextarea(field));
        });

        const colorWrapper = clone.querySelector('.color-picker-wrapper');
        const colorTrigger = clone.querySelector('.scene-color-trigger');
        const colorPalette = clone.querySelector('.scene-color-palette');
        const defaultColor = DEFAULT_SCENE_HEADER_COLOR;

        function setHeaderColor(newColor, shouldSave = true) {
            if (!newColor) {
                return;
            }
            applySceneHeaderColorToCard(card, newColor);
            if (shouldSave) {
                scheduleSaveState();
            }
        }

        PRESET_SCENE_COLOR_ROWS.forEach((row, rowIndex) => {
            row.forEach((hex, columnIndex) => {
                const colorOption = document.createElement('button');
                colorOption.type = 'button';
                colorOption.className = 'scene-color-option';
                colorOption.dataset.color = hex;
                colorOption.style.backgroundColor = hex;
                colorOption.setAttribute('aria-label', `选择第${rowIndex + 1}行第${columnIndex + 1}列颜色`);
                colorPalette.appendChild(colorOption);
            });
        });

        const toggleColorPalette = (event) => {
            event.stopPropagation();
            addDropdownMenu.classList.remove('show');
            const willOpen = !colorPalette.classList.contains('show');
            closeAllColorPalettes();
            if (willOpen) {
                colorPalette.classList.add('show');
            }
        };

        colorWrapper.addEventListener('click', (event) => {
            if (event.target !== colorWrapper) {
                return;
            }
            if (event.target.closest('.scene-color-palette')) {
                return;
            }
            toggleColorPalette(event);
        });

        colorTrigger.addEventListener('click', toggleColorPalette);

        colorPalette.addEventListener('click', (event) => {
            event.stopPropagation();
            const option = event.target.closest('.scene-color-option');
            if (!option) {
                return;
            }

            setHeaderColor(option.dataset.color, false);
            syncShotGroupSceneColor(card, option.dataset.color);
            commitEditorChange('更改场景颜色');
            colorPalette.classList.remove('show');
        });

        if (vfxCheckbox) {
            vfxCheckbox.addEventListener('change', () => {
                syncShotCardDisplayState(card);
                commitEditorChange('切换 VFX');
            });
        }
        const syncShotTimeInputSizer = () => {
            if (!shotTimeInput || !shotTimeInputSizer) {
                return;
            }
            shotTimeInputSizer.dataset.value = shotTimeInput.value || shotTimeInput.placeholder || ' ';
        };
        const shotTimeMergeKey = `shot-time:${editorCardKey}`;
        if (shotTimeInput) {
            shotTimeInput.addEventListener('input', () => {
                delete card.dataset.legacyTimeRange;
                shotTimeInput.placeholder = '时长';
                shotTimeInput.removeAttribute('title');
                const sanitizedValue = sanitizeShotDurationInput(shotTimeInput.value);
                if (shotTimeInput.value !== sanitizedValue) {
                    shotTimeInput.value = sanitizedValue;
                }
                syncShotTimeInputSizer();
                updateTotalDuration();
                syncShotCardDisplayState(card);
                commitEditorChange('修改镜头时长', { mergeKey: shotTimeMergeKey, immediate: false });
            });
            shotTimeInput.addEventListener('blur', () => {
                sealHistoryInput();
            });
        }
        const stepShotDuration = (step) => {
            if (!shotTimeInput) {
                return;
            }
            shotTimeInput.value = stepShotDurationValue(shotTimeInput.value, step);
            shotTimeInput.dispatchEvent(new Event('input', { bubbles: true }));
        };
        if (shotTimeDecrement) {
            shotTimeDecrement.addEventListener('click', () => stepShotDuration(-0.1));
        }
        if (shotTimeIncrement) {
            shotTimeIncrement.addEventListener('click', () => stepShotDuration(0.1));
        }
        if (shotSizeSelect) {
            shotSizeSelect.addEventListener('change', () => {
                syncShotCardDisplayState(card);
                commitEditorChange('更改景别');
            });
        }
        if (cameraMovementSelect) {
            cameraMovementSelect.addEventListener('change', () => {
                syncShotCardDisplayState(card);
                commitEditorChange('更改运镜');
            });
        }
        radios.forEach((radio) => radio.addEventListener('change', () => {
            syncShotCardDisplayState(card);
            syncShotGroupCameraMove(card);
            commitEditorChange('更改拍摄设备');
        }));

        if (shotData && typeof shotData === 'object') {
            if (typeof shotData.headerColor === 'string' && shotData.headerColor) {
                setHeaderColor(shotData.headerColor, false);
            } else {
                setHeaderColor(defaultColor, false);
            }

            if (vfxCheckbox) {
                vfxCheckbox.checked = Boolean(shotData.vfx);
            }
            if (shotTimeInput) {
                const savedTimeRange = typeof shotData.timeRange === 'string' ? shotData.timeRange.trim() : '';
                const normalizedDuration = normalizeSavedShotDuration(savedTimeRange);
                shotTimeInput.value = normalizedDuration;
                if (savedTimeRange && !normalizedDuration) {
                    card.dataset.legacyTimeRange = savedTimeRange;
                    shotTimeInput.placeholder = '需重填';
                    shotTimeInput.title = `旧格式时长“${savedTimeRange}”未计入总时长，请按秒数重填。`;
                } else {
                    delete card.dataset.legacyTimeRange;
                    shotTimeInput.placeholder = '时长';
                    shotTimeInput.removeAttribute('title');
                }
            }

            if (typeof shotData.move === 'string') {
                const targetRadio = Array.from(radios).find((radio) => radio.value === shotData.move);
                if (targetRadio) {
                    targetRadio.checked = true;
                }
            }

            const legacyCamera = typeof shotData.camera === 'string' ? shotData.camera : '';
            const legacyCameraHtml = typeof shotData.cameraHtml === 'string' ? shotData.cameraHtml : '';
            card.dataset.legacyCamera = legacyCamera;
            card.dataset.legacyCameraHtml = legacyCameraHtml;
            if (shotSizeSelect) {
                shotSizeSelect.value = resolveShotSelectValue(
                    shotData.shotSize,
                    legacyCamera,
                    SHOT_SIZE_OPTIONS
                );
            }
            if (cameraMovementSelect) {
                cameraMovementSelect.value = resolveShotSelectValue(
                    shotData.cameraMovement,
                    legacyCamera,
                    CAMERA_MOVEMENT_OPTIONS
                );
            }

            setEditableFieldContent(
                actionField,
                typeof shotData.actionHtml === 'string' ? shotData.actionHtml : '',
                typeof shotData.action === 'string' ? shotData.action : ''
            );
            setEditableFieldContent(
                dialogueField,
                typeof shotData.dialogueHtml === 'string' ? shotData.dialogueHtml : '',
                typeof shotData.dialogue === 'string' ? shotData.dialogue : ''
            );

            if (shotData.hasImage && typeof shotData.imageSrc === 'string' && shotData.imageSrc) {
                if (typeof shotData.imageId === 'string' && shotData.imageId) {
                    card.dataset.imageId = shotData.imageId;
                }
                preview.src = shotData.imageSrc;
                preview.style.display = 'block';
                placeholder.style.display = 'none';
                imageContainer.classList.add('has-image');
            } else {
                delete card.dataset.imageId;
                preview.src = '';
                preview.style.display = 'none';
                placeholder.style.display = 'flex';
                imageContainer.classList.remove('has-image');
            }
        } else {
            setHeaderColor(defaultColor, false);
            if (shotTimeInput) {
                shotTimeInput.value = '';
                shotTimeInput.placeholder = '时长';
                shotTimeInput.removeAttribute('title');
            }
            delete card.dataset.legacyTimeRange;
            delete card.dataset.legacyCamera;
            delete card.dataset.legacyCameraHtml;
            if (shotSizeSelect) {
                shotSizeSelect.value = '';
            }
            if (cameraMovementSelect) {
                cameraMovementSelect.value = '';
            }
            setEditableFieldContent(actionField, '', '');
            setEditableFieldContent(dialogueField, '', '');
        }

        syncShotTimeInputSizer();
        syncShotCardDisplayState(card);

        if (beforeNode && beforeNode.parentElement === storyboardGrid) {
            storyboardGrid.insertBefore(clone, beforeNode);
        } else {
            appendStoryboardItem(clone);
        }

        if (animate) {
            card.style.opacity = '0';
            card.style.transform = 'translateY(20px)';
            card.style.transition = 'all 0.4s cubic-bezier(0.16, 1, 0.3, 1)';
            void card.offsetWidth;
            card.style.opacity = '1';
            card.style.transform = 'translateY(0)';
        }

        if (!isRestoringState) {
            updateShotNumbers();
            commitEditorChange(historyLabel);
        }
        if (perfState.enabled) {
            perfMeta.totalCards = storyboardGrid.querySelectorAll('.shot-card').length;
        }
        perfRecord('addShot', perfNow() - perfStartedAt, perfMeta);
        return card;
    }

    document.addEventListener('paste', (e) => {
        if (isMultiSelectMode || editorReadOnly) {
            return;
        }
        const imageContext = getActiveHoveredImageUploadContext();
        if (!imageContext) {
            return;
        }

        const items = e.clipboardData?.items;
        if (!items) {
            return;
        }

        const imageItem = Array.from(items).find((item) => item.type.startsWith('image/'));
        if (!imageItem) {
            return;
        }

        const file = imageItem.getAsFile();
        if (!file) {
            return;
        }

        e.preventDefault();
        applyImageToCard(file, imageContext);
    });

    updateMultiSelectToggleButton();
    multiSelectPanel.addEventListener('click', (event) => {
        event.stopPropagation();
    });
    multiSelectGroupBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        groupSelectedShots();
    });
    multiSelectUngroupBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        ungroupSelectedShots();
    });
    multiSelectDeleteBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        deleteSelectedShotsWithConfirm();
    });
    if (multiSelectToggleBtn) {
        multiSelectToggleBtn.addEventListener('click', () => {
            setMultiSelectMode(!isMultiSelectMode);
        });
    }
    storyboardGrid.addEventListener('click', (event) => {
        if (!isMultiSelectMode) {
            return;
        }
        const card = event.target.closest('.shot-card');
        if (!card || !storyboardGrid.contains(card)) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        toggleShotCardSelection(card, event.clientX, event.clientY);
    }, true);

    // —— 单卡占位锁交互 ——
    storyboardGrid.addEventListener('pointerdown', handleStoryboardPointerDown, true);
    storyboardGrid.addEventListener('focusin', handleStoryboardFocusIn, true);
    storyboardGrid.addEventListener('focusout', handleStoryboardFocusOut, true);
    [projectInput, aspectRatioSelect].forEach((control) => {
        if (!control) return;
        control.addEventListener('pointerdown', claimMetaLock);
        control.addEventListener('focus', claimMetaLock);
        control.addEventListener('blur', scheduleReleaseMeta);
    });
    document.addEventListener('pointerdown', (event) => {
        if (editorReadOnly || isShareMode) return;
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (target.closest('.card-remote-lock-badge')) return;
        const inMeta = target === projectInput || target === aspectRatioSelect
            || Boolean(target.closest('#aspect-ratio-select'));
        if (getActiveHistoryView() === 'editor' && activeLockItemKey.startsWith('card:')) {
            const inTextColorPalette = Boolean(target.closest('.text-color-floating-palette'));
            if (!inTextColorPalette) {
                const lockedCardId = normalizeCardId(activeLockItemKey.slice(5));
                const lockedCard = lockedCardId
                    ? getStoryboardContentNodes().find((el) => normalizeCardId(el.dataset.cardId) === lockedCardId)
                    : null;
                if (!lockedCard || !lockedCard.contains(target)) {
                    scheduleReleaseCard(activeLockItemKey);
                }
            }
        }
        if (!inMeta) {
            scheduleReleaseMeta();
        }
    }, true);
    function resolveHistoryShortcut(event) {
        if (event.isComposing || event.keyCode === 229 || event.altKey) {
            return null;
        }
        const primaryModifier = IS_APPLE_PLATFORM
            ? event.metaKey && !event.ctrlKey
            : event.ctrlKey && !event.metaKey;
        if (!primaryModifier) {
            return null;
        }
        const key = String(event.key || '').toLowerCase();
        if (key === 'z') {
            return event.shiftKey ? 'redo' : 'undo';
        }
        if (!IS_APPLE_PLATFORM && !event.shiftKey && key === 'y') {
            return 'redo';
        }
        return null;
    }

    function isModalElementVisible(element) {
        if (!(element instanceof Element) || !element.isConnected) {
            return false;
        }
        if (element.closest('[hidden], .hidden, [aria-hidden="true"]')) {
            return false;
        }
        let node = element;
        while (node && node !== document.documentElement) {
            const style = window.getComputedStyle(node);
            if (style.display === 'none' || style.visibility === 'hidden') {
                return false;
            }
            node = node.parentElement;
        }
        return true;
    }

    function hasOpenModalDialog() {
        if (shotLightbox.classList.contains('is-open')) {
            return true;
        }
        const modalElements = document.querySelectorAll(
            '.app-dialog-backdrop, .takeover-alert-backdrop, [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]'
        );
        return Array.from(modalElements).some(isModalElementVisible);
    }

    function shouldIgnoreHistoryShortcut(event) {
        const activeView = getActiveHistoryView();
        if (activeView !== 'editor' && activeView !== 'rundown') {
            return true;
        }
        if (editorReadOnly || saveConflictActive || !currentProjectId) {
            return true;
        }
        if (hasOpenModalDialog()) {
            return true;
        }
        const target = event.target instanceof Element ? event.target : null;
        if (!target) {
            return false;
        }
        if (target.closest('#rundown-search, #project-search, .app-dialog')) {
            return true;
        }
        if (isEditableElement(target) && !target.closest('#editor-view, #rundown-view')) {
            return true;
        }
        return false;
    }

    undoBtn?.addEventListener('click', () => performUndo());
    redoBtn?.addEventListener('click', () => performRedo());

    document.addEventListener('keydown', (event) => {
        const historyAction = resolveHistoryShortcut(event);
        if (historyAction && !shouldIgnoreHistoryShortcut(event)) {
            event.preventDefault();
            if (historyAction === 'undo') {
                performUndo();
            } else {
                performRedo();
            }
            return;
        }

        if (shotLightbox.classList.contains('is-open')) {
            if (event.key === 'Escape') {
                event.preventDefault();
                closeShotLightbox();
                return;
            }
            if (event.key === 'ArrowLeft') {
                event.preventDefault();
                stepShotLightbox(-1);
                return;
            }
            if (event.key === 'ArrowRight') {
                event.preventDefault();
                stepShotLightbox(1);
                return;
            }
        }
        if (event.key === 'Escape' && !sceneSheetBackdrop.hidden) {
            event.preventDefault();
            closeMobileSceneSheet();
            return;
        }
        if (event.key === 'Escape'
            && homeHeader?.classList.contains('is-mobile-search-open')) {
            event.preventDefault();
            setMobileHomeSearchOpen(false);
            return;
        }

        if (isCopyShortcut(event) && getActiveHoveredImageUploadContext()) {
            if (hasActiveEditableSelection()) {
                return;
            }

            const hoveredImageSrc = getHoveredImageSrc();
            if (hoveredImageSrc) {
                event.preventDefault();
                copyImageSrcToClipboard(hoveredImageSrc).then((copied) => {
                    if (!copied) {
                        alert('复制图片失败，请检查浏览器剪贴板权限。');
                        return;
                    }
                    showClipboardToast('已复制到剪切板');
                }).catch((error) => {
                    console.error('Copy image failed:', error);
                    alert('复制图片失败，请检查浏览器剪贴板权限。');
                });
                return;
            }
        }

        if (event.key === 'Escape' && isMultiSelectMode) {
            clearSelectedShotCards();
            return;
        }
        if (event.key === 'Escape') {
            hideTextColorPalette();
        }
    });

    addShotBtn.addEventListener('click', () => addShot(true));

    addDropdownToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        closeAllColorPalettes();
        exportDropdownMenu.classList.remove('show');
        exportDropdownToggle.setAttribute('aria-expanded', 'false');
        addDropdownMenu.classList.toggle('show');
    });

    exportDropdownToggle.addEventListener('click', (event) => {
        event.stopPropagation();
        closeAllColorPalettes();
        addDropdownMenu.classList.remove('show');
        const expanded = exportDropdownMenu.classList.toggle('show');
        exportDropdownToggle.setAttribute('aria-expanded', String(expanded));
    });

    document.addEventListener('click', (event) => {
        if (event.target.closest('.color-picker-wrapper')) {
            return;
        }
        addDropdownMenu.classList.remove('show');
        exportDropdownMenu.classList.remove('show');
        exportDropdownToggle.setAttribute('aria-expanded', 'false');
        closeAllColorPalettes();
        if (!event.target.closest('.text-color-floating-palette') && !event.target.closest('.rich-text-input')) {
            hideTextColorPalette();
        }
    });

    const dropdownItems = addDropdownMenu.querySelectorAll('.dropdown-item');
    dropdownItems.forEach((item) => {
        item.addEventListener('click', (e) => {
            const count = parseInt(e.target.dataset.addCount, 10);
            if (Number.isInteger(count) && count > 0) {
                runEditorTransaction(`添加 ${count} 个分镜`, () => {
                    for (let i = 0; i < count; i++) {
                        addShot(false);
                    }
                });
            }
            addDropdownMenu.classList.remove('show');
        });
    });

    async function navigateToHome(options = {}) {
        const {
            syncHistory = true,
            replaceHistory = false,
            flushSave = true
        } = options;

        if (isShareMode) return;
        if (flushSave && !await prepareToLeaveCurrentProject()) {
            switchToEditor({ syncHistory: true, replaceHistory: true });
            return false;
        }
        resetProjectHistoryState();
        await releaseCurrentLock();
        await releaseProjectPresence();
        teardownCollab();
        switchToHome({ syncHistory, replaceHistory });
        await refreshProjects();
        return true;
    }

    backToHomeBtn.addEventListener('click', () => {
        navigateToHome().catch((error) => {
            console.error('Navigate home failed:', error);
            alert('返回主页失败，请稍后重试。');
        });
    });

    if (isShareMode) backToHomeBtn.classList.add('hidden');
    if (isShareMode) mobileBackToHomeBtn?.classList.add('hidden');
    manageSharingBtn?.addEventListener('click', () => {
        if (currentProject && currentCapabilities.canManageMembers) openSharingDialog(currentProject);
    });

    exportPdfBtn.addEventListener('click', async () => {
        if (isPreparingPrint) return;
        isPreparingPrint = true;
        const previousDisabled = exportPdfBtn.disabled;
        exportPdfBtn.disabled = true;
        exportPdfBtn.setAttribute('aria-busy', 'true');
        try {
            clearSelectedShotCards();
            // 先把已加载的截图统一编码成内存 blob，打印页直接复用，减少排版解码开销
            const sourceImages = storyboardGrid.querySelectorAll('.shot-image-preview');
            const { urlMap, revokeAll } = await buildPrintImageUrlMap(sourceImages);
            if (typeof activePrintBlobRevoker === 'function') {
                try { activePrintBlobRevoker(); } catch { /* ignore */ }
            }
            activePrintBlobRevoker = revokeAll;
            buildPrintLayout(urlMap);
            await waitForImagesDecoded(printPages);
            applyExportPdfDocumentTitle();
            pauseCollabForPrint();
            // 让出一帧再唤出打印，给浏览器一点时间完成排版
            await new Promise((resolve) => {
                requestAnimationFrame(() => setTimeout(resolve, 30));
            });
            window.print();
        } catch (error) {
            console.error('Export PDF failed:', error);
            clearPrintLayout();
            restoreDocumentTitleAfterPrint();
            resumeCollabAfterPrint();
            window.alert('导出 PDF 失败，请稍后重试。');
        } finally {
            exportPdfBtn.disabled = previousDisabled;
            exportPdfBtn.removeAttribute('aria-busy');
            isPreparingPrint = false;
        }
    });

    openRundownBtn?.addEventListener('click', () => {
        exportDropdownMenu.classList.remove('show');
        exportDropdownToggle.setAttribute('aria-expanded', 'false');
        openRundownView().catch((error) => {
            console.error('Open rundown failed:', error);
            window.alert(error.message || '打开 Rundown 失败。');
        });
    });

    aspectRatioSelect.addEventListener('change', (e) => {
        document.documentElement.style.setProperty('--shot-aspect', e.target.value);
        scheduleSyncShotGroupFrames();
        commitEditorChange('切换画幅');
    });

    if (projectInput) {
        projectInput.addEventListener('input', () => {
            commitEditorChange('修改项目名', { mergeKey: 'project-name', immediate: false });
        });
        projectInput.addEventListener('blur', () => {
            sealHistoryInput();
        });
    }

    projectSortSelect.addEventListener('change', () => {
        refreshProjects();
    });

    projectSearchInput.addEventListener('input', () => {
        if (searchTimer) {
            clearTimeout(searchTimer);
        }
        searchTimer = setTimeout(() => {
            searchTimer = null;
            refreshProjects();
        }, 180);
    });

    window.addEventListener('beforeprint', () => {
        hideMultiSelectPanel();
        // Rundown 导出有自己的打印 DOM，这里不要再构建主分镜打印布局（会触发 no-store 图片重拉）
        if (document.body.classList.contains('printing-rundown')) return;
        if (!isPrintLayoutReady) {
            buildPrintLayout();
            pauseCollabForPrint();
        }
    });

    window.addEventListener('afterprint', () => {
        clearPrintLayout();
        restoreDocumentTitleAfterPrint();
        resumeCollabAfterPrint();
    });

    window.addEventListener('resize', () => {
        scheduleSyncProjectHeaderWidth(false);
        scheduleSyncSceneHeaderInputByViewport();
        scheduleSyncShotGroupFrames();
        refreshMultiSelectPanel();
        hideTextColorPalette();
    });
    const heartbeatAfterPageResume = () => {
        if (!document.hidden) {
            heartbeatCurrentProjectLock();
            heartbeatProjectPresence();
        }
    };
    document.addEventListener('visibilitychange', heartbeatAfterPageResume);
    window.addEventListener('pageshow', heartbeatAfterPageResume);
    window.addEventListener('focus', heartbeatAfterPageResume);
    window.addEventListener('scroll', () => {
        scheduleSyncSceneHeaderInputByViewport();
    }, { passive: true });
    if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => {
            if (!editorView.classList.contains('hidden')) {
                scheduleSyncProjectHeaderWidth(false);
                scheduleSyncSceneHeaderInputByViewport();
                scheduleSyncShotGroupFrames();
            }
        }).catch(() => {
            // ignore font readiness failures
        });
    }
    window.storyboardPrepareForExit = prepareToLeaveCurrentProject;

    window.addEventListener('beforeunload', (event) => {
        if (hasUnsavedChanges || pendingSavePromise || saveTimer) {
            event.preventDefault();
            event.returnValue = '';
            return;
        }
        releaseCurrentLock();
        releaseProjectPresence();
        teardownCollab();
    });
    window.addEventListener('pagehide', () => {
        if (collabClient) {
            try { collabClient.disconnect(); } catch { /* ignore */ }
        }
    });
    window.addEventListener('storyboard-before-logout', () => { releaseCurrentLock(); releaseProjectPresence(); teardownCollab(); });

    async function applyRoute(route, options = {}) {
        const { syncHistory = true, replaceHistory = false, flushSave = true } = options;
        const normalizedProjectId = normalizeProjectId(route?.projectId);

        if (['editor', 'rundown'].includes(route?.view) && normalizedProjectId) {
            const opened = await openProject(normalizedProjectId, {
                syncHistory: route.view === 'editor' ? syncHistory : false,
                replaceHistory,
                flushSave
            });
            if (opened && route.view === 'rundown') {
                await openRundownView({ syncHistory, replaceHistory, flushSave: false });
            }
            return;
        }

        await navigateToHome({ syncHistory, replaceHistory, flushSave });
    }

    function resolveInitialRoute() {
        return resolveRouteFromLocation();
    }

    async function restoreInitialView() {
        const initialRoute = resolveInitialRoute();
        try {
            await applyRoute(initialRoute, {
                syncHistory: true,
                replaceHistory: true,
                flushSave: false
            });
        } catch (error) {
            if (initialRoute?.view === 'editor') {
                console.warn('Restore editor view failed:', error);
                await applyRoute({ view: 'home' }, {
                    syncHistory: true,
                    replaceHistory: true,
                    flushSave: false
                });
                return;
            }
            throw error;
        }
    }

    window.addEventListener('popstate', (event) => {
        if (isShareMode) {
            const wantsRundown = new URLSearchParams(window.location.search).get('view') === 'rundown';
            if (wantsRundown) openRundownView({ syncHistory: false, flushSave: false });
            else switchToEditor({ syncHistory: false });
            return;
        }
        const route = resolveRouteFromHistoryState(event.state)
            || resolveRouteFromLocation()
            || { view: 'home' };

        applyRoute(route, {
            syncHistory: false,
            replaceHistory: false,
            flushSave: true
        }).catch((error) => {
            console.error('History navigation failed:', error);
            applyRoute({ view: 'home' }, {
                syncHistory: true,
                replaceHistory: true,
                flushSave: false
            }).catch((fallbackError) => {
                console.error('Fallback to home failed:', fallbackError);
            });
        });
    });

    syncProjectHeaderWidth();
    if (appUser?.isAdmin) {
        window.setInterval(() => {
            if (!homeView.classList.contains('hidden') && document.visibilityState === 'visible') {
                refreshAdminPresence();
            }
        }, 5000);
    }
    const initialViewPromise = isShareMode
        ? Promise.resolve().then(() => {
            editLeaseToken = '';
            saveConflictActive = false;
            applyProjectToEditor(accessContext.project);
            switchToEditor({ syncHistory: false });
            setLockBanner('匿名只读分享');
            applyEditorAccess();
            if (new URLSearchParams(window.location.search).get('view') === 'rundown') {
                return openRundownView({ syncHistory: false, flushSave: false });
            }
        })
        : restoreInitialView();
    initialViewPromise.catch((error) => {
        console.error('Initialize app failed:', error);
        if (isShareMode) return;
        applyRoute({ view: 'home' }, {
            syncHistory: true,
            replaceHistory: true,
            flushSave: false
        }).catch((fallbackError) => {
            console.error('Fallback to home failed:', fallbackError);
        });
    }).finally(() => {
        clearPreloadViewClasses();
    });
});
