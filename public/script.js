import { ApiError, apiRequest } from './js/api.js';
import { bootstrapAccess, createAvatarElement } from './js/auth.js';
import { openSharingDialog } from './js/sharing.js';
import {
    DEFAULT_SCENE_HEADER_COLOR, DEFAULT_TEXT_COLOR_TOKEN, TEXT_COLOR_OPTIONS,
    buildPresetSceneColorRows, isLightSceneHeaderColor, normalizeSceneHeaderColor
} from './js/color-utils.js';
import {
    cleanupEditableFieldMarkup, getEditableFieldHtml, getEditablePlainText,
    insertPlainTextIntoEditableField, isEditableShotField, setEditableFieldContent
} from './js/editable-utils.js';
import {
    buildPrintImageUrlMap, compressUploadImageToDataUrl, copyImageSrcToClipboard, waitForImagesDecoded
} from './js/image-utils.js';
import { perfMeasureAsync, perfMeasureSync, perfNow, perfRecord, perfState } from './js/perf.js';
import {
    PROJECT_STORAGE_KEY, VIEW_STORAGE_KEY, normalizeProjectId,
    resolveRouteFromHistoryState, resolveRouteFromLocation, syncBrowserHistory
} from './js/router.js';
import { createRundownController } from './js/rundown.js';
import { createProjectHistory } from './js/history.js';
import { cacheImageSourceToRecovery, createImageRecoveryCache } from './js/image-recovery-cache.js';
import {
    clearOfflineOpsDraft, computeProjectDiffOps, createCollabClient,
    loadOfflineOpsDraft, saveOfflineOpsDraft
} from './js/collab.js';

const ACCESS_ROLE_LABELS = Object.freeze({ anonymous: '只读', viewer: '只读', owner: '所有者', editor: '可编辑', admin: '管理员' });
const SHOT_SIZE_OPTIONS = Object.freeze(['大特写', '特写', '近景', '中景', '全景', '远景']);
const CAMERA_MOVEMENT_OPTIONS = Object.freeze(['固定', '推进', '拉远', '摇', '移', '前进跟', '后退跟', '环绕', '长镜头']);

document.addEventListener('DOMContentLoaded', async () => {
    const $ = (id) => document.getElementById(id);
    const el = (tag, cls = '', text = '', attrs = null) => {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text) node.textContent = text;
        if (attrs) Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
        return node;
    };

    const copyrightYear = $('copyright-year');
    if (copyrightYear) { const y = String(new Date().getFullYear()); copyrightYear.textContent = y; copyrightYear.dateTime = y; }
    const accessContext = await bootstrapAccess();
    if (!accessContext) { document.documentElement.classList.remove('preload-view-home', 'preload-view-editor'); return; }
    const isShareMode = accessContext.mode === 'share';
    const MOBILE_VIEW_QUERY = '(max-width: 768px)';
    const mobileViewMedia = typeof window.matchMedia === 'function' ? window.matchMedia(MOBILE_VIEW_QUERY) : null;
    let isMobileView = Boolean(mobileViewMedia && mobileViewMedia.matches);
    const appUser = accessContext.user || null;

    const [
        homeView, editorView, rundownView, rundownPrintRoot, projectsGrid, projectSortSelect,
        projectSearchInput, projectCardTemplate, storyboardGrid, addShotBtn, template,
        addDropdownToggle, addDropdownMenu, exportPdfBtn, exportDropdownToggle, exportDropdownMenu,
        openRundownBtn, multiSelectToggleBtn, backToHomeBtn, undoBtn, redoBtn, aspectRatioSelect,
        projectAccessBadge, projectTotalDuration, manageSharingBtn, editLockBanner,
        mobileBackToHomeBtn, mobileProjectTitle, mobileSceneJumpBtn, mobileTotalDuration,
        mobileOpenRundownBtn, mobileHomeSearchBtn, mobileHomeSearchCancelBtn
    ] = [
        'home-view', 'editor-view', 'rundown-view', 'rundown-print-root', 'projects-grid', 'project-sort',
        'project-search', 'project-card-template', 'storyboard-grid', 'add-shot-btn', 'shot-template',
        'add-dropdown-toggle', 'add-dropdown-menu', 'export-pdf-btn', 'export-dropdown-toggle', 'export-dropdown-menu',
        'open-rundown-btn', 'multi-select-toggle-btn', 'back-to-home-btn', 'undo-btn', 'redo-btn', 'aspect-ratio-select',
        'project-access-badge', 'project-total-duration', 'manage-sharing-btn', 'edit-lock-banner',
        'mobile-back-to-home-btn', 'mobile-project-title', 'mobile-scene-jump-btn', 'mobile-total-duration',
        'mobile-open-rundown-btn', 'mobile-home-search-btn', 'mobile-home-search-cancel-btn'
    ].map($);
    const qDom = (sel) => document.querySelector(sel);
    const mobileProjectBar = qDom('.mobile-project-bar'), homeHeader = qDom('.home-header'), appContainer = qDom('.app-container'), projectHeader = qDom('.project-header');
    const [projectInput = null, sceneInput = null] = projectHeader ? projectHeader.querySelectorAll('.flex-1 .header-input') : [];
    if (sceneInput) { sceneInput.readOnly = true; sceneInput.placeholder = '自动关联当前场标题'; sceneInput.setAttribute('aria-label', '当前场标题（自动）'); }
    const printPages = el('div', 'print-pages', '', { id: 'print-pages' });
    const multiSelectPanel = el('div', 'multi-select-float-panel', '', { 'aria-hidden': 'true' });
    const multiSelectGroupBtn = el('button', 'multi-select-action-btn group', '编组', { type: 'button' });
    const multiSelectUngroupBtn = el('button', 'multi-select-action-btn', '取消编组', { type: 'button' });
    const multiSelectDeleteBtn = el('button', 'multi-select-action-btn danger', '批量删除所选镜头', { type: 'button' });
    const multiSelectMoveList = el('div', 'multi-select-move-list');
    multiSelectPanel.append(multiSelectGroupBtn, multiSelectUngroupBtn, el('div', 'multi-select-divider'), multiSelectDeleteBtn, el('div', 'multi-select-divider'), el('div', 'multi-select-move-title', '批量移动到其他场'), multiSelectMoveList);
    const textColorPalette = el('div', 'text-color-floating-palette', '', { 'aria-hidden': 'true' });
    const shotComboboxDropdown = el('div', 'shot-combobox-dropdown', '', { role: 'listbox', hidden: '' });
    const clipboardToast = el('div', 'clipboard-toast', '', { 'aria-live': 'polite', 'aria-atomic': 'true' });
    const shotLightbox = el('div', 'shot-lightbox', '', { id: 'shot-lightbox', 'aria-hidden': 'true' });
    shotLightbox.innerHTML = `<div class="shot-lightbox-topbar"><span class="shot-lightbox-shot-label"></span><span class="shot-lightbox-counter"></span><button type="button" class="shot-lightbox-close" aria-label="关闭大图">&times;</button></div><div class="shot-lightbox-stage"><button type="button" class="shot-lightbox-nav prev" aria-label="上一张">&lsaquo;</button><img class="shot-lightbox-image" src="" alt="参考图大图"><button type="button" class="shot-lightbox-nav next" aria-label="下一张">&rsaquo;</button></div><div class="shot-lightbox-infobar"><div class="shot-lightbox-tags"></div><div class="shot-lightbox-text"></div><div class="shot-lightbox-text is-note"></div></div>`;
    const [lightboxLabel, lightboxCounter, lightboxImage, lightboxTags, lightboxText, lightboxNote, lightboxPrevBtn, lightboxNextBtn] = [
        '.shot-lightbox-shot-label', '.shot-lightbox-counter', '.shot-lightbox-image', '.shot-lightbox-tags',
        '.shot-lightbox-text', '.shot-lightbox-text.is-note', '.shot-lightbox-nav.prev', '.shot-lightbox-nav.next'
    ].map((sel) => shotLightbox.querySelector(sel));
    let lightboxItems = [], lightboxIndex = 0;
    const sceneSheetBackdrop = el('div', 'mobile-scene-sheet-backdrop', '', { id: 'mobile-scene-sheet' });
    sceneSheetBackdrop.hidden = true;
    sceneSheetBackdrop.innerHTML = `<div class="mobile-scene-sheet" role="dialog" aria-modal="true" aria-label="场次快速跳转"><div class="mobile-scene-sheet-header"><h2>跳转到场次</h2><button type="button" class="mobile-scene-sheet-close" aria-label="关闭">&times;</button></div><div class="mobile-scene-sheet-list"></div></div>`;
    const sceneSheetList = sceneSheetBackdrop.querySelector('.mobile-scene-sheet-list');
    document.body.append(printPages, multiSelectPanel, textColorPalette, shotComboboxDropdown, clipboardToast, shotLightbox, sceneSheetBackdrop);

    const PRELOAD_HOME_CLASS = 'preload-view-home', PRELOAD_EDITOR_CLASS = 'preload-view-editor';
    const DEFAULT_NEW_PROJECT_SHOT_COUNT = 5;
    const PROJECT_PRESENCE_ID = typeof globalThis.crypto?.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-presence`;
    const ADMIN_PROJECT_GROUPS_KEY = 'storyboard:admin-project-groups-collapsed';
    const PINNED_PROJECTS_KEY = `storyboard:pinned-project-ids:${appUser?.id || 'anonymous'}`;
    const PRESET_SCENE_COLOR_ROWS = buildPresetSceneColorRows();
    const IS_APPLE_PLATFORM = /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || '');
    const UNDO_SHORTCUT_LABEL = IS_APPLE_PLATFORM ? '⌘Z' : 'Ctrl+Z';
    const REDO_SHORTCUT_LABEL = IS_APPLE_PLATFORM ? '⇧⌘Z' : 'Ctrl+Shift+Z';
    const imageRecoveryCache = createImageRecoveryCache();
    const knownServerImageIds = new Set(), pendingImageCachePromises = new Set(), pendingDeletionTasks = new Set();

    let projectsCache = [], currentProjectId = null, currentProject = null, currentRundown = { version: 1, days: [] }, currentProjectVersion = null, currentCapabilities = {};
    let projectPresenceHeartbeatTimer = null, projectPresenceHeartbeatPromise = null, adminPresenceRefreshPromise = null;
    let editorReadOnly = true, saveConflictActive = false, shotCount = 0, isPrintLayoutReady = false, activePrintBlobRevoker = null, isPreparingPrint = false, collabPausedForPrint = false;
    let hoveredImageUploadContext = null, isRestoringState = false, saveTimer = null, hasUnsavedChanges = false, pendingSavePromise = null;
    let saveStatusState = 'saved', saveStatusElement = null, searchTimer = null;
    let pinnedProjectIds = loadPinnedProjectIds(), sceneDividerTriggerEl = null, draggingSceneContext = null;
    let pendingHeaderSyncRaf = null, pendingSceneHeaderSyncRaf = null, pendingShotGroupFrameRaf = null, pendingCardInsertRaf = null, cardInsertLayer = null, storyboardSortable = null;
    let isMultiSelectMode = false, hoveredShotUnitId = '', selectedShotCards = new Set(), lastMultiSelectPointer = null, previousDocumentTitleBeforePrint = null;
    let activeTextColorRange = null, activeTextColorField = null, lastTextColorPointer = null, clipboardToastHideTimer = null;
    let historyInputTimer = null, pendingHistoryInputMeta = null, editorCardKeySequence = 0;

    // —— 多人协同编辑状态（阶段二） ——
    let collabClient = null, collabConnectionState = 'idle', lastSyncedSnapshot = null, activeCollaborators = [];
    let currentProjectItemLocks = [], remoteItemLocks = new Map(), offlineDraftPending = false, activeLockItemKey = '';
    let metaReleaseTimer = null, orderLockHeld = false, rundownLockHeld = false, lockBlockedItemKeys = new Set();

    const projectHistory = createProjectHistory({ maxDepth: 50, mergeWindowMs: 650, onChange: () => updateHistoryButtons() });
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
        try { const v = JSON.parse(localStorage.getItem(ADMIN_PROJECT_GROUPS_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; }
        catch { return {}; }
    }
    const saveCollapsedAdminGroups = (groups) => { try { localStorage.setItem(ADMIN_PROJECT_GROUPS_KEY, JSON.stringify(groups)); } catch {} };

    function syncEditLockCompactMode() {
        if (!editLockBanner) return;
        if (editLockBanner.classList.contains('hidden') || editLockBanner.dataset.tone === 'conflict') return editLockBanner.classList.remove('is-compact-pill');
        const desktopW = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--desktop-content-width')) || 1505;
        const availableWidth = Math.floor((window.innerWidth - desktopW) / 2 - 28), main = editLockBanner.querySelector('.edit-lock-main');
        if (availableWidth <= 0) return editLockBanner.classList.add('is-compact-pill');
        if (!main) return editLockBanner.classList.remove('is-compact-pill');
        editLockBanner.classList.remove('is-compact-pill');
        editLockBanner.classList.add('is-measuring');
        const cs = getComputedStyle(editLockBanner);
        const chrome = Math.ceil(parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth));
        const requiredWidth = main.scrollWidth + chrome;
        editLockBanner.classList.remove('is-measuring');
        editLockBanner.classList.toggle('is-compact-pill', requiredWidth > Math.min(420, availableWidth));
    }

    let pendingEditLockCompactRaf = 0;
    window.addEventListener('resize', () => {
        if (pendingEditLockCompactRaf) return;
        pendingEditLockCompactRaf = requestAnimationFrame(() => { pendingEditLockCompactRaf = 0; syncEditLockCompactMode(); });
    });

    function renderSaveStatus() {
        if (!saveStatusElement) return;
        const displayState = saveStatusState === 'error' ? 'error' : (saveStatusState === 'saved' ? 'saved' : 'saving');
        const labels = { saved: '已保存', saving: '保存中…', error: '保存失败' };
        saveStatusElement.dataset.state = displayState;
        saveStatusElement.querySelector('.save-status-label').textContent = labels[displayState];
        saveStatusElement.classList.remove('hidden');
        if (editLockBanner?.dataset.tone === 'editing') editLockBanner.dataset.saveState = displayState;
        syncEditLockCompactMode();
    }
    const setSaveStatusState = (state) => { saveStatusState = state; renderSaveStatus(); rundownController.setSaveState(state); };

    function createBannerStatusBadge(state, labelText) {
        const status = el('span', 'save-status-indicator', '', { role: 'status', 'aria-live': 'polite' });
        if (state) status.dataset.state = state;
        status.append(el('span', 'save-status-dot', '', { 'aria-hidden': 'true' }), el('span', 'save-status-label', labelText));
        return status;
    }

    function setLockBanner(message = '', options = {}) {
        if (!editLockBanner) return;
        editLockBanner.innerHTML = '';
        editLockBanner.classList.remove('is-multi-collab');
        saveStatusElement = null;
        const hasContent = Boolean(message || options.stateText);
        [['hidden', !hasContent], ['has-save-status', hasContent && options.showSaveStatus], ['has-readonly-status', hasContent && options.showReadonlyStatus],
            ['has-actions', hasContent && options.reload], ['has-editor', hasContent && options.editor]]
            .forEach(([cls, flag]) => editLockBanner.classList.toggle(cls, Boolean(flag)));
        if (!hasContent) {
            delete editLockBanner.dataset.tone;
            delete editLockBanner.dataset.saveState;
            editLockBanner.removeAttribute('title');
            return syncEditLockCompactMode();
        }
        const tone = options.tone || (options.reload ? 'conflict' : (options.showSaveStatus ? 'editing' : 'readonly'));
        editLockBanner.dataset.tone = tone;
        const main = el('div', 'edit-lock-main');
        if (options.editor) main.appendChild(createAvatarElement({ name: options.editor.name || '', username: options.editor.username || '', avatarUrl: options.editor.avatarUrl || '', className: 'edit-lock-avatar' }));
        const text = el('span', 'edit-lock-message');
        if (options.stateText) {
            if (options.editor?.name) text.appendChild(el('span', 'edit-lock-name', options.editor.name));
            text.appendChild(el('span', 'edit-lock-state', options.stateText));
            if (options.detailText) text.appendChild(el('span', 'edit-lock-detail', options.detailText));
        } else text.textContent = message;
        main.appendChild(text);
        if (options.showSaveStatus) { main.appendChild(createSaveStatusIndicator()); renderSaveStatus(); }
        else if (options.showReadonlyStatus) main.appendChild(createBannerStatusBadge('readonly', '只读'));
        editLockBanner.appendChild(main);
        if (options.reload) {
            const reloadBtn = el('button', 'secondary-btn compact-btn', '重新载入服务器版本', { type: 'button' });
            reloadBtn.addEventListener('click', () => openProject(currentProjectId, { flushSave: false, replaceHistory: true }));
            const actions = el('div', 'edit-lock-actions');
            actions.appendChild(reloadBtn);
            editLockBanner.appendChild(actions);
        }
        let collabPopover = null;
        if (options.editor && tone !== 'conflict') {
            collabPopover = createCollabPopover([{
                userId: options.showSaveStatus ? accessContext?.user?.id : null,
                displayName: options.editor.name, username: options.editor.username, avatarUrl: options.editor.avatarUrl, canEdit: !options.showReadonlyStatus
            }]);
            editLockBanner.appendChild(collabPopover);
        }
        if (collabPopover) editLockBanner.removeAttribute('title');
        else {
            const parts = options.stateText ? [options.editor?.name, options.stateText, options.detailText, options.showReadonlyStatus ? '（只读）' : ''].filter(Boolean) : [];
            editLockBanner.title = parts.length ? parts.join('') : message;
        }
        if (tone === 'editing') editLockBanner.dataset.saveState = saveStatusState;
        syncEditLockCompactMode();
    }

    window.addEventListener('storyboard-avatar-updated', (event) => {
        const user = accessContext?.user;
        if (!user || Number(event.detail?.userId) !== Number(user.id)) return;
        user.avatarUrl = event.detail?.avatarUrl || '';
        if (editLockBanner && !editLockBanner.classList.contains('hidden') && editLockBanner.dataset.tone === 'editing') {
            setLockBanner('', {
                showSaveStatus: true,
                editor: { name: user.displayName || user.username || '', username: user.username || '', avatarUrl: user.avatarUrl },
                stateText: '正在编辑'
            });
        }
    });

    function applyEditorAccess() {
        // 手机查看模式强制只读；桌面端有编辑权限即可编辑，走单卡占位锁
        const canEdit = Boolean(!isMobileView && currentCapabilities.canEdit && !isShareMode && !saveConflictActive);
        editorReadOnly = !canEdit;
        if (editorReadOnly) closeShotCombobox();
        if (editorReadOnly && isMultiSelectMode) setMultiSelectMode(false);
        editorView.classList.toggle('is-readonly', editorReadOnly);
        rundownController.setReadOnly(editorReadOnly);
        if (projectInput) projectInput.readOnly = editorReadOnly;
        if (aspectRatioSelect) aspectRatioSelect.disabled = editorReadOnly;
        [addShotBtn, addDropdownToggle, multiSelectToggleBtn].forEach((b) => { if (b) b.disabled = editorReadOnly; });
        storyboardGrid.querySelectorAll('.rich-text-input, .scene-divider-label-text').forEach((field) => {
            field.setAttribute('contenteditable', canEdit ? 'true' : 'false');
            field.setAttribute('aria-readonly', editorReadOnly ? 'true' : 'false');
        });
        for (const control of storyboardGrid.querySelectorAll('input, button, select')) {
            if (control.classList.contains('scene-divider-toggle-btn')) { control.disabled = false; continue; }
            control.disabled = editorReadOnly;
        }
        if (storyboardSortable) storyboardSortable.option('disabled', editorReadOnly || isMultiSelectMode);
        if (projectAccessBadge) {
            const accessRole = String(currentProject?.accessRole || '').toLowerCase();
            projectAccessBadge.textContent = ACCESS_ROLE_LABELS[accessRole] || accessRole;
            projectAccessBadge.dataset.role = accessRole;
            projectAccessBadge.classList.toggle('hidden', !accessRole);
            if (projectHeader) accessRole ? (projectHeader.dataset.accessRole = accessRole) : delete projectHeader.dataset.accessRole;
        }
        if (manageSharingBtn) manageSharingBtn.classList.toggle('hidden', !currentCapabilities.canManageMembers);
        updateHistoryButtons();
        applyRemoteItemLocksToDom();
    }

    // =========================================================
    // 移动查看模式（<= 768px）辅助逻辑
    // =========================================================
    function applyMobileViewClass() { document.documentElement.classList.toggle('is-mobile-view', isMobileView); }

    function syncMobileSceneJump() {
        if (!mobileSceneJumpBtn) return;
        const segments = getSceneSegments();
        const singleNoName = segments.length === 1 && !(segments[0].divider && normalizeSceneDividerLabel(segments[0].divider.querySelector('.scene-divider-label-text')?.textContent || ''));
        if (segments.length === 0 || singleNoName) { mobileSceneJumpBtn.hidden = true; return; }
        const activeLabel = sceneInput?.value || getSceneSegmentDisplayLabel(segments[0]);
        mobileSceneJumpBtn.hidden = false;
        mobileSceneJumpBtn.dataset.jumpable = segments.length >= 2 ? 'true' : 'false';
        if (mobileSceneJumpBtn.textContent !== activeLabel) mobileSceneJumpBtn.textContent = activeLabel;
    }

    function syncMobileProjectBar() {
        if (!mobileProjectBar) return;
        if (mobileProjectTitle) mobileProjectTitle.textContent = (projectInput ? projectInput.value : '').trim() || '未命名项目';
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
            const isCurrent = Boolean(currentSegment && segment.index === currentSegment.index);
            const button = el('button', `mobile-scene-sheet-item${isCurrent ? ' is-current' : ''}`, '', { type: 'button' });
            button.append(
                el('span', 'mobile-scene-sheet-label', getSceneSegmentDisplayLabel(segment)),
                el('span', 'mobile-scene-sheet-count', `${segment.cards.length}镜 · ${formatShotDurationNumber(sumSceneCardsDuration(segment.cards))}s`)
            );
            button.addEventListener('click', () => {
                if (segment.divider?.dataset.collapsed === 'true') applySceneDividerCollapsedState(segment.divider, false, false);
                const target = getSceneSegmentStartElement(segment);
                closeMobileSceneSheet();
                requestAnimationFrame(() => target?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
            });
            sceneSheetList.appendChild(button);
        });
    }
    function openMobileSceneSheet() {
        const segments = isMobileView ? getSceneSegments() : [];
        if (segments.length === 0) return;
        buildSceneSheetItems(segments);
        sceneSheetBackdrop.hidden = false;
        document.body.style.overflow = 'hidden';
    }
    function closeMobileSceneSheet() {
        if (sceneSheetBackdrop.hidden) return;
        sceneSheetBackdrop.hidden = true;
        if (!shotLightbox.classList.contains('is-open')) document.body.style.overflow = '';
    }
    sceneSheetBackdrop.addEventListener('click', (e) => { if (e.target === sceneSheetBackdrop) closeMobileSceneSheet(); });
    sceneSheetBackdrop.querySelector('.mobile-scene-sheet-close')?.addEventListener('click', closeMobileSceneSheet);

    function buildLightboxItemFromCard(card, sceneLabel = '') {
        const duration = (card.querySelector('.shot-time-input')?.value || '').trim();
        const checkedRadio = card.querySelector('.shot-camera-move input[type="radio"]:checked');
        return {
            src: card.querySelector('.shot-image-preview')?.src || '',
            shotNumber: card.querySelector('.shot-index')?.textContent?.trim() || '',
            tags: [
                sceneLabel, checkedRadio?.value ? toChineseMoveLabel(checkedRadio.value) : '',
                card.querySelector('.shot-size-select')?.value?.trim(), card.querySelector('.camera-movement-select')?.value?.trim(),
                card.querySelector('.vfx-checkbox input[type="checkbox"]')?.checked ? 'VFX' : '', duration ? `${duration}s` : ''
            ].filter(Boolean),
            action: getEditablePlainText(card.querySelector('.text-action')).trim(),
            note: getEditablePlainText(card.querySelector('.text-dialogue')).trim()
        };
    }
    function collectEditorLightboxItems() {
        const segments = getSceneSegments(), items = [];
        storyboardGrid.querySelectorAll('.shot-card').forEach((card) => {
            const preview = card.querySelector('.shot-image-preview');
            if (!preview || preview.style.display === 'none' || !preview.src) return;
            const sceneIndex = getSceneIndexForCard(card, segments);
            items.push({ ...buildLightboxItemFromCard(card, sceneIndex >= 0 ? getSceneSegmentDisplayLabel(segments[sceneIndex]) : ''), src: preview.src, card });
        });
        return items;
    }
    function renderShotLightbox() {
        const item = lightboxItems[lightboxIndex];
        if (!item) return;
        if (lightboxImage.src !== item.src) lightboxImage.src = item.src;
        lightboxLabel.textContent = item.shotNumber ? `SHOT #${item.shotNumber}` : '参考图';
        lightboxCounter.textContent = lightboxItems.length > 1 ? `${lightboxIndex + 1} / ${lightboxItems.length}` : '';
        lightboxTags.replaceChildren(...(item.tags || []).map((tag) => el('span', 'shot-lightbox-tag', tag)));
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
        shotLightbox.classList.remove('is-open', 'is-clean');
        shotLightbox.setAttribute('aria-hidden', 'true');
        lightboxImage.src = '';
        lightboxItems = [];
        if (sceneSheetBackdrop.hidden) document.body.style.overflow = '';
    }
    function stepShotLightbox(delta) {
        const nextIndex = lightboxIndex + delta;
        if (nextIndex >= 0 && nextIndex < lightboxItems.length) { lightboxIndex = nextIndex; renderShotLightbox(); }
    }
    shotLightbox.querySelector('.shot-lightbox-close')?.addEventListener('click', closeShotLightbox);
    lightboxPrevBtn.addEventListener('click', () => stepShotLightbox(-1));
    lightboxNextBtn.addEventListener('click', () => stepShotLightbox(1));
    lightboxImage.addEventListener('click', () => shotLightbox.classList.toggle('is-clean'));
    let lightboxTouchStart = null;
    shotLightbox.addEventListener('touchstart', (e) => { if (e.touches.length === 1) lightboxTouchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }, { passive: true });
    shotLightbox.addEventListener('touchend', (e) => {
        if (!lightboxTouchStart || e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - lightboxTouchStart.x, dy = e.changedTouches[0].clientY - lightboxTouchStart.y;
        lightboxTouchStart = null;
        if (Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.4) stepShotLightbox(dx < 0 ? 1 : -1);
    }, { passive: true });

    // =========================================================
    // 移动端顶栏按钮 & 断点切换
    // =========================================================
    mobileBackToHomeBtn?.addEventListener('click', () => {
        if (!isShareMode) navigateToHome().catch((err) => { console.error('Navigate home failed:', err); alert('返回主页失败，请稍后重试。'); });
    });

    function setMobileHomeSearchOpen(open) {
        if (!homeHeader) return;
        homeHeader.classList.toggle('is-mobile-search-open', open);
        if (open) projectSearchInput?.focus();
        else if (projectSearchInput?.value) { projectSearchInput.value = ''; refreshProjects(); }
    }

    mobileHomeSearchBtn?.addEventListener('click', () => setMobileHomeSearchOpen(true));
    mobileHomeSearchCancelBtn?.addEventListener('click', () => setMobileHomeSearchOpen(false));
    mobileOpenRundownBtn?.addEventListener('click', () => openRundownView().catch((err) => { console.error('Open rundown failed:', err); window.alert(err.message || '打开 Rundown 失败。'); }));
    mobileSceneJumpBtn?.addEventListener('click', () => { if (mobileSceneJumpBtn.dataset.jumpable === 'true') openMobileSceneSheet(); });

    async function handleMobileViewChange() {
        const wasMobileView = isMobileView;
        isMobileView = Boolean(mobileViewMedia && mobileViewMedia.matches);
        if (wasMobileView === isMobileView) return;
        applyMobileViewClass(); setMultiSelectMode(false); closeAllColorPalettes(); hideTextColorPalette();
        addDropdownMenu.classList.remove('show'); exportDropdownMenu.classList.remove('show'); exportDropdownToggle.setAttribute('aria-expanded', 'false');
        if (isMobileView) {
            rundownLockHeld = false;
            orderLockHeld = false;
            if (currentProjectId && !isShareMode) {
                try { await flushPendingSave(); } catch (err) { console.warn('Flush save before mobile switch failed:', err); }
                activeLockItemKey = '';
                if (collabClient) try { await collabClient.releaseLock(''); } catch {}
            }
        }
        if (!isMobileView) {
            homeHeader?.classList.remove('is-mobile-search-open');
            renderCollabStatusBanner();
        }
        applyEditorAccess(); scheduleSyncProjectHeaderWidth(true); scheduleSyncSceneHeaderInputByViewport(); scheduleSyncShotGroupFrames(); syncMobileProjectBar();
    }
    if (mobileViewMedia) {
        const onMediaChange = () => { void handleMobileViewChange(); };
        if (typeof mobileViewMedia.addEventListener === 'function') mobileViewMedia.addEventListener('change', onMediaChange);
        else if (typeof mobileViewMedia.addListener === 'function') mobileViewMedia.addListener(onMediaChange);
    }
    applyMobileViewClass();

    const stopProjectPresenceHeartbeat = () => { if (projectPresenceHeartbeatTimer) clearInterval(projectPresenceHeartbeatTimer); projectPresenceHeartbeatTimer = projectPresenceHeartbeatPromise = null; };
    async function heartbeatProjectPresence() {
        if (projectPresenceHeartbeatPromise || !currentProjectId || isShareMode) return false;
        projectPresenceHeartbeatPromise = apiRequest(`/api/projects/${currentProjectId}/presence`, { method: 'PATCH', headers: { 'X-Project-Presence': PROJECT_PRESENCE_ID } })
            .then(() => true).catch(() => false).finally(() => { projectPresenceHeartbeatPromise = null; });
        return projectPresenceHeartbeatPromise;
    }
    async function releaseProjectPresence() {
        stopProjectPresenceHeartbeat();
        if (!currentProjectId || isShareMode) return;
        try { await apiRequest(`/api/projects/${currentProjectId}/presence`, { method: 'DELETE', headers: { 'X-Project-Presence': PROJECT_PRESENCE_ID }, keepalive: true }); } catch {}
    }
    async function startProjectPresence() {
        if (!currentProjectId || isShareMode) return;
        stopProjectPresenceHeartbeat();
        try {
            await apiRequest(`/api/projects/${currentProjectId}/presence`, { method: 'POST', headers: { 'X-Project-Presence': PROJECT_PRESENCE_ID } });
            projectPresenceHeartbeatTimer = setInterval(() => { heartbeatProjectPresence(); }, 10000);
        } catch (error) { console.warn('Project presence unavailable:', error); }
    }

    const clearPreloadViewClasses = () => document.documentElement.classList.remove(PRELOAD_HOME_CLASS, PRELOAD_EDITOR_CLASS);
    function activateAppView(activeView, storageView) {
        clearPreloadViewClasses();
        if (activeView !== editorView) setMultiSelectMode(false);
        homeView.classList.toggle('hidden', activeView !== homeView);
        editorView.classList.toggle('hidden', activeView !== editorView);
        rundownView.classList.toggle('hidden', activeView !== rundownView);
        sessionStorage.setItem(VIEW_STORAGE_KEY, storageView);
    }
    function switchToHome({ syncHistory = true, replaceHistory = false } = {}) {
        activateAppView(homeView, 'home');
        sessionStorage.removeItem(PROJECT_STORAGE_KEY);
        if (syncHistory) syncBrowserHistory({ view: 'home' }, replaceHistory);
    }
    function switchToEditor({ syncHistory = true, replaceHistory = false } = {}) {
        activateAppView(editorView, 'editor');
        if (currentProjectId) sessionStorage.setItem(PROJECT_STORAGE_KEY, String(currentProjectId));
        if (syncHistory && currentProjectId) syncBrowserHistory({ view: 'editor', projectId: currentProjectId }, replaceHistory);
        scheduleSyncProjectHeaderWidth(true); scheduleSyncSceneHeaderInputByViewport(); scheduleSyncShotGroupFrames(); syncMobileProjectBar(); updateHistoryButtons();
    }
    function syncShareViewHistory(viewName, replaceHistory = false) {
        if (!isShareMode) return;
        const params = new URLSearchParams(window.location.search);
        viewName === 'rundown' ? params.set('view', 'rundown') : params.delete('view');
        window.history[replaceHistory ? 'replaceState' : 'pushState']({ app: 'storyboard-share', view: viewName }, '', `${window.location.pathname}${params.toString() ? `?${params}` : ''}${window.location.hash}`);
    }
    function switchToRundown({ syncHistory = true, replaceHistory = false } = {}) {
        activateAppView(rundownView, 'rundown');
        if (syncHistory) {
            if (isShareMode) syncShareViewHistory('rundown', replaceHistory);
            else syncBrowserHistory({ view: 'rundown', projectId: currentProjectId }, replaceHistory);
        }
        updateHistoryButtons();
    }
    async function openRundownView(options = {}) {
        const { syncHistory = true, replaceHistory = false, flushSave = true } = options;
        if (!currentProject) return false;
        flushPendingDeletionTasks(); flushPendingHistoryInput();
        if (flushSave && !await flushPendingSave()) { window.alert('当前分镜尚未保存，暂时无法进入 Rundown。'); return false; }
        const liveSnapshot = buildStateSnapshot();
        rundownController.open({ ...currentProject, shots: liveSnapshot.shots, rundown: currentRundown }, { readOnly: editorReadOnly });
        claimRundownLock();
        switchToRundown({ syncHistory, replaceHistory });
        return true;
    }
    function returnToStoryboardFromRundown() {
        flushPendingHistoryInput(); releaseRundownLock();
        switchToEditor({ syncHistory: !isShareMode, replaceHistory: false });
        if (isShareMode) syncShareViewHistory('editor', false);
    }

    function scheduleSyncProjectHeaderWidth(runDouble = false) {
        if (pendingHeaderSyncRaf) cancelAnimationFrame(pendingHeaderSyncRaf);
        pendingHeaderSyncRaf = requestAnimationFrame(() => {
            pendingHeaderSyncRaf = null;
            syncProjectHeaderWidth();
            if (runDouble) requestAnimationFrame(syncProjectHeaderWidth);
        });
    }

    function syncProjectHeaderWidth() {
        const perfMeta = { inEditor: !editorView.classList.contains('hidden'), availableWidth: 0, itemCount: 0, cardCount: 0, targetColumns: 0 };
        perfMeasureSync('syncProjectHeaderWidth', () => {
            if (!projectHeader || !storyboardGrid || editorView.classList.contains('hidden')) return;
            const availableWidth = Math.max(0, storyboardGrid.clientWidth);
            perfMeta.availableWidth = Math.round(availableWidth);
            if (availableWidth > 0) storyboardGrid.style.setProperty('--storyboard-content-width', `${Math.round(availableWidth)}px`);
            else storyboardGrid.style.removeProperty('--storyboard-content-width');
            projectHeader.style.width = projectHeader.style.maxWidth = projectHeader.style.marginLeft = projectHeader.style.marginRight = '';
            const items = Array.from(storyboardGrid.children).filter((item) => !item.classList.contains('scene-divider-trigger'));
            const allCards = items.filter((item) => item.classList.contains('shot-card'));
            perfMeta.itemCount = items.length;
            perfMeta.cardCount = allCards.length;
            if (allCards.length === 0) return storyboardGrid.style.setProperty('--grid-columns', '1');
            let dividerCount = 0, currentSceneCount = 0, maxSceneCount = 0;
            items.forEach((item) => {
                if (item.classList.contains('scene-divider')) { dividerCount += 1; maxSceneCount = Math.max(maxSceneCount, currentSceneCount); currentSceneCount = 0; }
                else if (item.classList.contains('shot-card')) currentSceneCount += 1;
            });
            maxSceneCount = Math.max(maxSceneCount, currentSceneCount);
            const sceneCount = dividerCount > 0 ? dividerCount : 1, targetSceneCards = dividerCount > 0 ? maxSceneCount : allCards.length;
            const gridGap = Number.parseFloat(window.getComputedStyle(storyboardGrid).columnGap) || 20;
            const shotCardWidth = Number.parseFloat(window.getComputedStyle(document.documentElement).getPropertyValue('--shot-card-width')) || 285;
            const maxCols = Math.max(1, Math.floor((availableWidth + gridGap) / (shotCardWidth + gridGap)));
            const targetColumns = isMobileView ? 1 : Math.max(1, Math.min(targetSceneCards, maxCols));
            perfMeta.targetColumns = targetColumns;
            storyboardGrid.style.setProperty('--grid-columns', String(targetColumns));
            let visibleSceneCards = [];
            const flushVisibleScene = () => {
                if (visibleSceneCards.length === 0) return;
                visibleSceneCards[0].style.gridColumnStart = String(sceneCount === 1 && visibleSceneCards.length < targetColumns ? Math.floor((targetColumns - visibleSceneCards.length) / 2) + 1 : 1);
                visibleSceneCards = [];
            };
            items.forEach((item) => {
                if (item.classList.contains('scene-divider')) flushVisibleScene();
                else if (item.classList.contains('shot-card')) {
                    item.style.gridColumnStart = '';
                    if (!item.classList.contains('scene-collapsed-hidden')) visibleSceneCards.push(item);
                }
            });
            flushVisibleScene();
        }, () => perfMeta);
        scheduleSyncShotGroupFrames();
        scheduleSyncCardInsertTriggers();
    }

    function clearTextSelection() { const sel = window.getSelection?.(); if (sel && sel.rangeCount > 0) sel.removeAllRanges(); }
    const closeAllColorPalettes = () => document.querySelectorAll('.scene-color-palette.show').forEach((p) => p.classList.remove('show'));
    function hideTextColorPalette() { textColorPalette.classList.remove('show'); textColorPalette.setAttribute('aria-hidden', 'true'); activeTextColorRange = activeTextColorField = null; }
    function showTextColorPaletteAt(clientX, clientY) {
        closeShotCombobox();
        const nextX = Number.isFinite(clientX) ? clientX : (lastTextColorPointer?.x ?? window.innerWidth / 2);
        const nextY = Number.isFinite(clientY) ? clientY : (lastTextColorPointer?.y ?? window.innerHeight / 2);
        lastTextColorPointer = { x: nextX, y: nextY };
        textColorPalette.classList.add('show'); textColorPalette.setAttribute('aria-hidden', 'false');
        const rect = textColorPalette.getBoundingClientRect();
        textColorPalette.style.left = `${Math.round(Math.max(8, Math.min(nextX + 10, Math.max(8, window.innerWidth - rect.width - 8))))}px`;
        textColorPalette.style.top = `${Math.round(Math.max(8, Math.min(nextY + 10, Math.max(8, window.innerHeight - rect.height - 8))))}px`;
    }
    function restoreActiveTextColorSelection() {
        if (!activeTextColorRange || !activeTextColorField?.isConnected) return null;
        activeTextColorField.focus();
        const sel = window.getSelection?.();
        if (!sel) return null;
        sel.removeAllRanges(); sel.addRange(activeTextColorRange);
        return sel;
    }
    function cacheActiveTextColorSelection(field, clientX = null, clientY = null) {
        const sel = isEditableShotField(field) ? window.getSelection?.() : null;
        if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return hideTextColorPalette();
        const range = sel.getRangeAt(0);
        if (!field.contains(range.commonAncestorContainer)) return hideTextColorPalette();
        activeTextColorField = field; activeTextColorRange = range.cloneRange();
        const rect = range.getBoundingClientRect();
        showTextColorPaletteAt(Number.isFinite(clientX) ? clientX : (rect.left + rect.width / 2), Number.isFinite(clientY) ? clientY : rect.bottom);
    }
    const resolveDefaultTextColorValue = (field) => (field?.classList?.contains('text-dialogue') ? 'var(--primary-color)' : 'var(--text-main)');
    function applyColorToActiveSelection(colorValue) {
        if (!colorValue) return;
        const sel = restoreActiveTextColorSelection();
        if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return hideTextColorPalette();
        const isDefault = colorValue === DEFAULT_TEXT_COLOR_TOKEN, targetColor = isDefault ? resolveDefaultTextColorValue(activeTextColorField) : colorValue;
        let applied = false;
        if (!isDefault && typeof document.execCommand === 'function') {
            try { document.execCommand('styleWithCSS', false, true); applied = document.execCommand('foreColor', false, targetColor); } catch { applied = false; }
        }
        if (!applied) {
            const range = sel.getRangeAt(0), span = document.createElement('span');
            span.style.color = targetColor; span.appendChild(range.extractContents()); range.insertNode(span);
        }
        cleanupEditableFieldMarkup(activeTextColorField); autoResizeTextarea(activeTextColorField); commitEditorChange('更改文字颜色'); hideTextColorPalette();
    }
    TEXT_COLOR_OPTIONS.forEach((item) => {
        const label = `应用${item.label}`, swatch = el('button', 'text-color-swatch', '', { type: 'button', title: label, 'aria-label': label });
        swatch.style.background = item.swatch || item.value;
        swatch.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); applyColorToActiveSelection(item.value); });
        textColorPalette.appendChild(swatch);
    });
    textColorPalette.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });

    let activeShotCombobox = null;
    const getShotComboboxConfig = (input) => {
        if (input?.classList?.contains('shot-size-select')) return { kind: 'size', label: '更改景别', options: SHOT_SIZE_OPTIONS };
        if (input?.classList?.contains('camera-movement-select')) return { kind: 'movement', label: '更改运镜', options: CAMERA_MOVEMENT_OPTIONS };
        return null;
    };
    function closeShotCombobox() {
        activeShotCombobox?.input?.setAttribute('aria-expanded', 'false');
        activeShotCombobox = null;
        shotComboboxDropdown.hidden = true;
        shotComboboxDropdown.replaceChildren();
        shotComboboxDropdown.style.minWidth = '';
        shotComboboxDropdown.style.left = '';
        shotComboboxDropdown.style.top = '';
    }
    function renderShotComboboxOptions(query = '', showAll = false) {
        if (!activeShotCombobox) return;
        const { input, config } = activeShotCombobox;
        const currentValue = input.value.trim();
        const keyword = String(query || '').trim().toLowerCase();
        const matched = showAll || !keyword
            ? config.options
            : config.options.filter((option) => option.toLowerCase().includes(keyword));
        const items = matched.map((value) => {
            const item = el('div', 'shot-combobox-option', value, { role: 'option' });
            item.dataset.value = value;
            if (value === currentValue) { item.classList.add('is-selected'); item.setAttribute('aria-selected', 'true'); }
            return item;
        });
        if (currentValue && !config.options.includes(currentValue)) {
            const custom = el('div', 'shot-combobox-option is-custom', `使用自定义“${currentValue}”`, { role: 'option' });
            custom.dataset.value = currentValue;
            items.push(custom);
        }
        activeShotCombobox.activeIndex = -1;
        shotComboboxDropdown.replaceChildren(...items);
        shotComboboxDropdown.scrollTop = 0;
    }
    function positionShotCombobox(input) {
        const anchor = input.closest('.shot-select-field') || input;
        const rect = anchor.getBoundingClientRect();
        const minWidth = Math.max(rect.width, 108);
        shotComboboxDropdown.style.minWidth = `${Math.round(minWidth)}px`;
        const dropdownRect = shotComboboxDropdown.getBoundingClientRect();
        const width = Math.max(dropdownRect.width, minWidth);
        const height = dropdownRect.height;
        const gap = 4, margin = 8;
        let left = rect.left;
        left = Math.max(margin, Math.min(left, Math.max(margin, window.innerWidth - width - margin)));
        let top = rect.bottom + gap;
        const spaceBelow = window.innerHeight - rect.bottom - gap - margin;
        const spaceAbove = rect.top - gap - margin;
        if (height > spaceBelow && height <= spaceAbove) top = rect.top - gap - height;
        else top = Math.max(margin, Math.min(top, Math.max(margin, window.innerHeight - height - margin)));
        shotComboboxDropdown.style.left = `${Math.round(left)}px`;
        shotComboboxDropdown.style.top = `${Math.round(top)}px`;
    }
    function openShotCombobox(input, options = {}) {
        if (!(input instanceof Element)) return;
        const config = getShotComboboxConfig(input);
        const card = input.closest('.shot-card');
        if (!config || !card || editorReadOnly || input.disabled || isMultiSelectMode) { closeShotCombobox(); return; }
        if (activeShotCombobox && activeShotCombobox.input !== input) closeShotCombobox();
        activeShotCombobox = { input, card, config, activeIndex: -1 };
        renderShotComboboxOptions(options.filter ? input.value : '', !options.filter);
        shotComboboxDropdown.hidden = false;
        input.setAttribute('aria-expanded', 'true');
        positionShotCombobox(input);
    }
    function selectShotComboboxValue(value) {
        if (!activeShotCombobox) return;
        const { input, card, config } = activeShotCombobox;
        input.value = String(value ?? '').trim();
        syncShotCardDisplayState(card);
        commitEditorChange(config.label);
        closeShotCombobox();
    }
    function moveShotComboboxActive(delta) {
        if (!activeShotCombobox) return;
        const items = Array.from(shotComboboxDropdown.querySelectorAll('.shot-combobox-option'));
        if (!items.length) return;
        const current = activeShotCombobox.activeIndex;
        const next = current < 0 ? (delta > 0 ? 0 : items.length - 1) : (current + delta + items.length) % items.length;
        activeShotCombobox.activeIndex = next;
        items.forEach((item, index) => item.classList.toggle('is-active', index === next));
        const activeItem = items[next];
        const itemTop = activeItem.offsetTop, itemBottom = itemTop + activeItem.offsetHeight;
        const viewTop = shotComboboxDropdown.scrollTop, viewBottom = viewTop + shotComboboxDropdown.clientHeight;
        if (itemTop < viewTop) shotComboboxDropdown.scrollTop = itemTop;
        else if (itemBottom > viewBottom) shotComboboxDropdown.scrollTop = itemBottom - shotComboboxDropdown.clientHeight;
    }
    shotComboboxDropdown.addEventListener('mousedown', (event) => { event.preventDefault(); event.stopPropagation(); });
    shotComboboxDropdown.addEventListener('click', (event) => {
        const option = event.target instanceof Element ? event.target.closest('.shot-combobox-option') : null;
        if (!option || !activeShotCombobox) return;
        event.preventDefault();
        event.stopPropagation();
        selectShotComboboxValue(option.dataset.value || '');
    });

    const isSceneDividerShot = (item) => Boolean(item && typeof item === 'object' && item.type === 'scene-divider');
    const normalizeSceneDividerLabel = (value) => (value || '').replace(/\s+/g, ' ').trim();
    const countStoryboardCards = (items) => (Array.isArray(items) ? items.filter((item) => !isSceneDividerShot(item)).length : 0);
    const getAllSceneDividers = () => Array.from(storyboardGrid.querySelectorAll('.scene-divider'));
    const getAllShotCards = () => Array.from(storyboardGrid.querySelectorAll('.shot-card'));

    function getFollowingSceneCards(divider) {
        const cards = [];
        for (let cur = divider?.nextElementSibling || null; cur; cur = cur.nextElementSibling) {
            if (cur.classList.contains('scene-divider') || cur.classList.contains('scene-divider-trigger')) break;
            if (cur.classList.contains('shot-card')) cards.push(cur);
        }
        return cards;
    }

    const updateMultiSelectToggleButton = () => {
        if (!multiSelectToggleBtn) return;
        multiSelectToggleBtn.classList.toggle('is-active', isMultiSelectMode);
        multiSelectToggleBtn.setAttribute('aria-pressed', String(Boolean(isMultiSelectMode)));
    };
    const hideMultiSelectPanel = () => {
        multiSelectPanel.classList.remove('show');
        multiSelectPanel.setAttribute('aria-hidden', 'true');
    };

    function showMultiSelectPanelAt(clientX, clientY) {
        const nextX = Number.isFinite(clientX) ? clientX : (lastMultiSelectPointer?.x ?? window.innerWidth / 2);
        const nextY = Number.isFinite(clientY) ? clientY : (lastMultiSelectPointer?.y ?? window.innerHeight / 2);
        lastMultiSelectPointer = { x: nextX, y: nextY };
        multiSelectPanel.classList.add('show');
        multiSelectPanel.setAttribute('aria-hidden', 'false');
        const offset = 12, margin = 8, rect = multiSelectPanel.getBoundingClientRect();
        multiSelectPanel.style.left = `${Math.round(Math.max(margin, Math.min(nextX + offset, Math.max(margin, window.innerWidth - rect.width - margin))))}px`;
        multiSelectPanel.style.top = `${Math.round(Math.max(margin, Math.min(nextY + offset, Math.max(margin, window.innerHeight - rect.height - margin))))}px`;
    }

    function getSceneSegments() {
        const trigger = ensureSceneDividerTrigger(), items = Array.from(storyboardGrid.children).filter((item) => item !== trigger);
        if (!items.some((item) => item.classList.contains('scene-divider'))) {
            return [{ index: 0, divider: null, label: '第1场', cards: items.filter((item) => item.classList.contains('shot-card')) }];
        }
        const segments = [];
        let current = null;
        const pushSegment = (divider, rawLabel = '') => { current = { index: segments.length, divider, label: rawLabel || `第${segments.length + 1}场`, cards: [] }; segments.push(current); };
        items.forEach((item) => {
            if (item.classList.contains('scene-divider')) pushSegment(item, normalizeSceneDividerLabel(item.querySelector('.scene-divider-label-text')?.textContent || ''));
            else if (item.classList.contains('shot-card')) { if (!current) pushSegment(null); current.cards.push(item); }
        });
        return segments.length > 0 ? segments : [{ index: 0, divider: null, label: '第1场', cards: [] }];
    }
    const getSceneSegmentDisplayLabel = (segment) => normalizeSceneDividerLabel(segment?.label || '') || `第${Number.isInteger(segment?.index) ? segment.index + 1 : 1}场`;
    function getSceneSegmentStartElement(segment) {
        if (!segment || typeof segment !== 'object') return null;
        if (segment.divider?.isConnected) return segment.divider;
        const cards = Array.isArray(segment.cards) ? segment.cards : [], ok = (c) => c?.isConnected && c.classList.contains('shot-card');
        return cards.find((c) => ok(c) && !c.classList.contains('scene-collapsed-hidden')) || cards.find(ok) || null;
    }
    function resolveCurrentSceneSegment(segments) {
        const list = Array.isArray(segments) && segments.length > 0 ? segments : getSceneSegments();
        if (list.length === 0) return null;
        const anchorY = projectHeader ? projectHeader.getBoundingClientRect().bottom + 8 : 0;
        let active = list[0], firstWithStart = null, matched = false;
        list.forEach((segment) => {
            const startEl = getSceneSegmentStartElement(segment);
            if (!startEl) return;
            if (!firstWithStart) firstWithStart = segment;
            if (startEl.getBoundingClientRect().top <= anchorY) { active = segment; matched = true; }
        });
        return matched ? active : (firstWithStart || active);
    }
    function syncSceneHeaderInputByViewport() {
        if (!sceneInput || editorView.classList.contains('hidden')) return;
        const nextLabel = getSceneSegmentDisplayLabel(resolveCurrentSceneSegment(getSceneSegments()));
        if (sceneInput.value !== nextLabel) sceneInput.value = nextLabel;
        syncMobileSceneJump();
    }
    function scheduleSyncSceneHeaderInputByViewport() {
        if (pendingSceneHeaderSyncRaf) cancelAnimationFrame(pendingSceneHeaderSyncRaf);
        pendingSceneHeaderSyncRaf = requestAnimationFrame(() => { pendingSceneHeaderSyncRaf = null; syncSceneHeaderInputByViewport(); });
    }

    const getSceneIndexForCard = (card, segments) => segments.findIndex((seg) => seg.cards.includes(card));
    const getSelectedShotCardsInDomOrder = () => Array.from(storyboardGrid.querySelectorAll('.shot-card.multi-selected'));
    const normalizeShotUnitId = (value) => (typeof value === 'string' ? value.trim() : '');
    const getShotCardUnitId = (card) => normalizeShotUnitId(card?.dataset?.shotUnitId);
    const isShotCardGrouped = (card) => Boolean(card?.classList?.contains('shot-grouped'));
    const SHOT_GROUP_FRAME_BORDER_WIDTH = 1.5;

    function groupEntriesIntoRows(entries, rowTolerance = 3) {
        if (entries.length === 0) return [];
        const rows = [];
        entries.forEach((entry) => {
            let row = rows.find((c) => Math.abs(c.top - entry.top) <= rowTolerance);
            if (!row) rows.push((row = { top: entry.top, entries: [] }));
            row.entries.push(entry);
        });
        rows.sort((a, b) => a.top - b.top);
        return rows.map((row) => {
            row.entries.sort((a, b) => a.left - b.left);
            return {
                left: Math.min(...row.entries.map((e) => e.left)),
                top: Math.min(...row.entries.map((e) => e.top)),
                right: Math.max(...row.entries.map((e) => e.right)),
                bottom: Math.max(...row.entries.map((e) => e.bottom)),
                entries: row.entries,
                cards: row.entries.map((e) => e.card)
            };
        });
    }

    // 用 getBoundingClientRect 而不是 offsetLeft/offsetWidth：卡片在网格里常带小数坐标，取整会让外框偏出 0.5~1px
    function buildShotGroupRows(cards, originRect) {
        const visibleEntries = cards
            .filter((card) => card && card.offsetParent !== null)
            .map((card) => {
                const rect = card.getBoundingClientRect();
                return { card, left: rect.left - originRect.left, top: rect.top - originRect.top, right: rect.right - originRect.left, bottom: rect.bottom - originRect.top };
            })
            .sort((a, b) => a.top - b.top || a.left - b.left);
        return groupEntriesIntoRows(visibleEntries);
    }

    // 组里换行时，行尾卡片右侧、下一行首卡左侧各伸出一条斜线带，标记"这组还在继续"
    function buildShotGroupWrapBands(rows, borderWidth, fallbackGap = 20) {
        if (rows.length < 2) return [];
        const rowGaps = [];
        rows.forEach((row) => {
            for (let i = 1; i < row.entries.length; i += 1) {
                const gapWidth = row.entries[i].left - row.entries[i - 1].right;
                if (gapWidth > 0) rowGaps.push(gapWidth);
            }
        });
        const bandWidth = Math.max(4, Math.round((rowGaps.length > 0 ? Math.min(...rowGaps) : fallbackGap) / 2));
        const bands = [];
        for (let i = 1; i < rows.length; i += 1) {
            const prev = rows[i - 1], curr = rows[i];
            const lastEntry = prev.entries[prev.entries.length - 1], firstEntry = curr.entries[0];
            bands.push({ left: lastEntry.right, top: prev.top - borderWidth, right: lastEntry.right + bandWidth, bottom: prev.bottom + borderWidth });
            bands.push({ left: firstEntry.left - bandWidth, top: curr.top - borderWidth, right: firstEntry.left, bottom: curr.bottom + borderWidth });
        }
        return bands;
    }

    function applyBoxRect(node, left, top, width, height) {
        Object.assign(node.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    }

    function renderShotGroupFrames(grid) {
        if (!grid) return;
        grid.querySelectorAll(':scope > .shot-group-frame-layer').forEach((layer) => layer.remove());
        grid.querySelectorAll(':scope > .shot-card').forEach((card) => {
            card.classList.remove('is-group-first', 'is-group-edge-start', 'is-group-edge-end', 'is-group-hovered');
        });
        const cardsByUnitId = new Map();
        grid.querySelectorAll(':scope > .shot-card.shot-grouped').forEach((card) => {
            const shotUnitId = getShotCardUnitId(card);
            if (!shotUnitId) return;
            if (!cardsByUnitId.has(shotUnitId)) cardsByUnitId.set(shotUnitId, []);
            const unitCards = cardsByUnitId.get(shotUnitId);
            unitCards.push(card);
            // 必须在测量（buildShotGroupRows）之前恢复 is-group-first：手机端非首卡顶栏被 CSS 隐藏
            card.classList.toggle('is-group-first', unitCards.length === 1);
        });
        if (cardsByUnitId.size === 0) return;

        if (shotGroupResizeObserver) {
            shotGroupObservedCards.forEach((card) => {
                if (!card.isConnected) { shotGroupResizeObserver.unobserve(card); shotGroupObservedCards.delete(card); }
            });
            cardsByUnitId.forEach((cards) => cards.forEach((card) => {
                if (!shotGroupObservedCards.has(card)) { shotGroupObservedCards.add(card); shotGroupResizeObserver.observe(card); }
            }));
        }

        const layer = el('div', 'shot-group-frame-layer', '', { 'aria-hidden': 'true' });
        grid.insertBefore(layer, grid.firstChild);
        const originRect = layer.getBoundingClientRect();
        const rowsByUnitId = new Map();
        cardsByUnitId.forEach((cards, id) => rowsByUnitId.set(id, buildShotGroupRows(cards, originRect)));

        const bw = SHOT_GROUP_FRAME_BORDER_WIDTH;
        const appendFrameSeg = (body, shotUnitId, left, top, right, bottom) => {
            const frame = el('div', 'shot-group-frame-seg', '', { 'data-shot-unit-id': shotUnitId });
            applyBoxRect(frame, left - bw, top - bw, right - left + bw * 2, bottom - top + bw * 2);
            body.appendChild(frame);
        };
        cardsByUnitId.forEach((cards, shotUnitId) => {
            const isHovered = !grid.classList.contains('is-multi-select') && !grid.classList.contains('is-sorting')
                && (hoveredShotUnitId === shotUnitId || cards.some((card) => card.matches(':hover')));
            cards.forEach((card) => card.classList.toggle('is-group-hovered', isHovered));
            const rows = rowsByUnitId.get(shotUnitId) || [];
            if (rows.length === 0) return;
            const body = el('div', `shot-group-frame-body${isHovered ? ' is-hovered' : ''}`, '', { 'data-shot-unit-id': shotUnitId });
            if (isMobileView) {
                const firstRow = rows[0], lastRow = rows[rows.length - 1];
                firstRow.cards[0].classList.add('is-group-edge-start');
                lastRow.cards[lastRow.cards.length - 1].classList.add('is-group-edge-end');
                appendFrameSeg(body, shotUnitId, Math.min(...rows.map((r) => r.left)), firstRow.top, Math.max(...rows.map((r) => r.right)), lastRow.bottom);
                layer.appendChild(body);
                return;
            }
            rows.forEach((row) => {
                row.cards[0].classList.add('is-group-edge-start');
                row.cards[row.cards.length - 1].classList.add('is-group-edge-end');
                appendFrameSeg(body, shotUnitId, row.left, row.top, row.right, row.bottom);
            });
            buildShotGroupWrapBands(rows, bw).forEach((band) => {
                const bandEl = el('div', 'shot-group-wrap-band', '', { 'aria-hidden': 'true' });
                applyBoxRect(bandEl, band.left, band.top, band.right - band.left, band.bottom - band.top);
                body.appendChild(bandEl);
            });
            layer.appendChild(body);
        });
    }

    function scheduleSyncShotGroupFrames() {
        if (pendingShotGroupFrameRaf) cancelAnimationFrame(pendingShotGroupFrameRaf);
        pendingShotGroupFrameRaf = requestAnimationFrame(() => { pendingShotGroupFrameRaf = null; renderShotGroupFrames(storyboardGrid); });
        scheduleSyncCardInsertTriggers();
    }

    const shotGroupResizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => scheduleSyncShotGroupFrames()) : null;
    const shotGroupObservedCards = new Set();
    if (document.fonts?.ready) document.fonts.ready.then(() => scheduleSyncShotGroupFrames()).catch(() => {});

    const CARD_INSERT_TRIGGER_SIZE = 18;
    const CARD_INSERT_TRIGGER_PADDING = 2;
    const cardInsertSerials = new WeakMap();
    const cardInsertTriggerAnchors = new WeakMap();
    let cardInsertSerialSeed = 0;

    function getCardInsertSerial(node) {
        let serial = cardInsertSerials.get(node);
        if (!serial) cardInsertSerials.set(node, (serial = ++cardInsertSerialSeed));
        return serial;
    }
    function ensureCardInsertLayer() {
        if (cardInsertLayer?.isConnected && cardInsertLayer.parentElement === storyboardGrid) return cardInsertLayer;
        const layer = el('div', 'card-insert-layer');
        layer.addEventListener('click', handleCardInsertTriggerClick);
        storyboardGrid.insertBefore(layer, storyboardGrid.firstChild);
        return (cardInsertLayer = layer);
    }
    function buildCardInsertTriggers() {
        const segments = getSceneSegments(), columnGap = Number.parseFloat(window.getComputedStyle(storyboardGrid).columnGap) || 20;
        const zoneWidth = columnGap + CARD_INSERT_TRIGGER_PADDING, triggers = [];
        segments.forEach((segment, segmentIndex) => {
            // 按场独立排布触发点，避免场末 trailing + 错锚定到下一场（scene-divider 之后）的首卡
            const nextSceneDivider = segments[segmentIndex + 1]?.divider || null;
            const visibleEntries = segment.cards.filter((c) => c.offsetParent !== null).map((c) => ({
                card: c, left: c.offsetLeft, top: c.offsetTop, right: c.offsetLeft + c.offsetWidth, bottom: c.offsetTop + c.offsetHeight
            })).sort((a, b) => a.top - b.top || a.left - b.left);
            groupEntriesIntoRows(visibleEntries).forEach((row, rowIndex, rows) => {
                const height = Math.max(row.bottom - row.top, CARD_INSERT_TRIGGER_SIZE);
                row.entries.forEach((entry, i) => {
                    const centerX = i === 0 ? row.left - columnGap / 2 : (row.entries[i - 1].right + entry.left) / 2;
                    triggers.push({ anchorNode: entry.card, left: centerX - zoneWidth / 2, top: row.top, width: zoneWidth, height });
                });
                const nextRow = rows[rowIndex + 1] || null;
                triggers.push({ anchorNode: nextRow ? nextRow.entries[0].card : nextSceneDivider, left: row.right + columnGap / 2 - zoneWidth / 2, top: row.top, width: zoneWidth, height });
            });
        });
        const signature = triggers.map((t) => `${t.anchorNode ? getCardInsertSerial(t.anchorNode) : 'end'}:${Math.round(t.left)}:${Math.round(t.top)}:${Math.round(t.width)}:${Math.round(t.height)}`).join('|');
        return { triggers, signature };
    }
    function createCardInsertTriggerElement(trigger) {
        const button = el('button', 'card-insert-trigger', '', { type: 'button', tabindex: '-1', 'aria-label': '在此处新增分镜' });
        button.disabled = editorReadOnly;
        cardInsertTriggerAnchors.set(button, trigger.anchorNode || null);
        applyBoxRect(button, Math.round(trigger.left), Math.round(trigger.top), Math.round(trigger.width), Math.round(trigger.height));
        button.innerHTML = '<span class="card-insert-trigger-dot" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 4.5v15M4.5 12h15" /></svg></span>';
        return button;
    }
    function renderCardInsertTriggers() {
        if (!storyboardGrid) return;
        const layer = ensureCardInsertLayer(), { triggers, signature } = buildCardInsertTriggers();
        if (layer.dataset.signature === signature) return;
        layer.dataset.signature = signature;
        layer.replaceChildren(...triggers.map(createCardInsertTriggerElement));
    }
    function scheduleSyncCardInsertTriggers() {
        if (pendingCardInsertRaf) cancelAnimationFrame(pendingCardInsertRaf);
        pendingCardInsertRaf = requestAnimationFrame(() => { pendingCardInsertRaf = null; renderCardInsertTriggers(); });
    }
    function insertShotBeforeCard(anchorCard) {
        if (editorReadOnly || isMultiSelectMode) return;
        const beforeNode = anchorCard?.isConnected && anchorCard.parentElement === storyboardGrid ? anchorCard : null;
        if (anchorCard && !beforeNode) return scheduleSyncCardInsertTriggers();
        addShot(true, null, { beforeNode, historyLabel: '插入分镜' })?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    function handleCardInsertTriggerClick(event) {
        const trigger = event.target instanceof Element ? event.target.closest('.card-insert-trigger') : null;
        if (!trigger || trigger.parentElement !== cardInsertLayer) return;
        event.preventDefault();
        insertShotBeforeCard(cardInsertTriggerAnchors.get(trigger) || null);
    }

    function getShotGroupUnitIdFromPointerTarget(target) {
        if (!(target instanceof Element)) return '';
        const card = target.closest('.shot-card.shot-grouped');
        if (card?.parentElement === storyboardGrid) return getShotCardUnitId(card);
        return normalizeShotUnitId(target.closest('.shot-group-frame-layer [data-shot-unit-id]')?.dataset.shotUnitId);
    }

    function setShotGroupHoverState(shotUnitId, isHovered) {
        const normalizedUnitId = normalizeShotUnitId(shotUnitId);
        if (!normalizedUnitId) return;
        const shouldHover = Boolean(isHovered) && !storyboardGrid.classList.contains('is-multi-select') && !storyboardGrid.classList.contains('is-sorting');
        if (shouldHover) hoveredShotUnitId = normalizedUnitId;
        else if (hoveredShotUnitId === normalizedUnitId) hoveredShotUnitId = '';
        storyboardGrid.querySelectorAll(':scope > .shot-card.shot-grouped').forEach((card) => {
            if (getShotCardUnitId(card) === normalizedUnitId) card.classList.toggle('is-group-hovered', shouldHover);
        });
        storyboardGrid.querySelectorAll(':scope > .shot-group-frame-layer [data-shot-unit-id]').forEach((groupEl) => {
            if (normalizeShotUnitId(groupEl.dataset.shotUnitId) === normalizedUnitId) groupEl.classList.toggle('is-hovered', shouldHover);
        });
    }
    const bindGroupHoverEvent = (eventName, shouldHover) => {
        storyboardGrid.addEventListener(eventName, (event) => {
            const shotUnitId = getShotGroupUnitIdFromPointerTarget(event.target);
            if (shotUnitId && getShotGroupUnitIdFromPointerTarget(event.relatedTarget) !== shotUnitId) setShotGroupHoverState(shotUnitId, shouldHover);
        });
    };
    bindGroupHoverEvent('mouseover', true);
    bindGroupHoverEvent('mouseout', false);

    function getShotGroupCards(card) {
        const shotUnitId = getShotCardUnitId(card);
        if (!card || !shotUnitId || !isShotCardGrouped(card)) return [];
        return Array.from(storyboardGrid.querySelectorAll(':scope > .shot-card.shot-grouped')).filter((item) => getShotCardUnitId(item) === shotUnitId);
    }
    function syncShotGroupCameraMove(card) {
        const groupCards = getShotGroupCards(card), targetValue = card.querySelector('.shot-camera-move input[type="radio"]:checked')?.value;
        if (groupCards.length < 2 || !targetValue) return;
        groupCards.forEach((other) => {
            if (other === card) return;
            other.querySelectorAll('.shot-camera-move input[type="radio"]').forEach((radio) => { if (radio.value === targetValue) radio.checked = true; });
            syncShotCardDisplayState(other);
        });
    }
    storyboardGrid.addEventListener('change', (event) => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement) || input.type !== 'radio' || !input.checked || !input.closest('.shot-camera-move')) return;
        const card = input.closest('.shot-card');
        if (card) syncShotGroupCameraMove(card);
    });
    function applySceneHeaderColorToCard(card, newColor) {
        if (!card || !newColor) return;
        const header = card.querySelector('.shot-header'), colorWrapper = card.querySelector('.color-picker-wrapper'), colorTrigger = card.querySelector('.scene-color-trigger');
        if (!header || !colorWrapper || !colorTrigger) return;
        const readableColor = normalizeSceneHeaderColor(newColor), isDefault = readableColor === DEFAULT_SCENE_HEADER_COLOR;
        colorWrapper.dataset.color = readableColor;
        colorTrigger.style.backgroundColor = isDefault ? '' : readableColor;
        header.style.backgroundColor = isDefault ? '' : readableColor;
        header.classList.toggle('light-scene-header', isLightSceneHeaderColor(readableColor));
        card.querySelectorAll('.scene-color-option').forEach((opt) => opt.classList.toggle('active', opt.dataset.color === readableColor));
    }
    function syncShotGroupSceneColor(card, newColor) {
        const groupCards = getShotGroupCards(card);
        if (groupCards.length >= 2) groupCards.forEach((other) => { if (other !== card) applySceneHeaderColorToCard(other, newColor); });
    }
    function areShotCardsContiguousInSameScene(cards) {
        const unique = Array.from(new Set(cards || [])).filter((c) => c?.classList?.contains('shot-card'));
        if (unique.length < 2) return false;
        const allCards = getAllShotCards(), indexes = unique.map((c) => allCards.indexOf(c)).sort((a, b) => a - b);
        if (indexes.some((i) => i < 0) || !indexes.every((idx, pos) => pos === 0 || idx === indexes[pos - 1] + 1)) return false;
        const segments = getSceneSegments(), sceneIndexes = new Set(unique.map((c) => getSceneIndexForCard(c, segments)));
        return sceneIndexes.size === 1 && !sceneIndexes.has(-1);
    }
    const createUniqueRandomId = (prefix) => (globalThis.crypto?.randomUUID ? `${prefix}${globalThis.crypto.randomUUID()}` : `${prefix}${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
    const createShotUnitId = () => createUniqueRandomId('shot-unit-');
    const normalizeCardId = (value) => (/^[A-Za-z0-9_-]{1,100}$/.test(typeof value === 'string' ? value.trim() : '') ? value.trim() : '');
    const createStableCardId = (prefix = 'card-') => createUniqueRandomId(prefix);
    function createUniqueShotUnitId(usedUnitIds = null) {
        const used = usedUnitIds || new Set(getAllShotCards().map(getShotCardUnitId).filter(Boolean));
        let id = createShotUnitId();
        while (used.has(id)) id = createShotUnitId();
        used.add(id);
        return id;
    }

    function reconcileShotUnits() {
        const cards = getAllShotCards();
        const usedUnitIds = new Set(cards.map(getShotCardUnitId).filter(Boolean));
        const groupByUnit = (list) => {
            const map = new Map();
            list.forEach((card) => {
                const id = getShotCardUnitId(card);
                if (!map.has(id)) map.set(id, []);
                map.get(id).push(card);
            });
            return map;
        };
        cards.forEach((card) => {
            if (!getShotCardUnitId(card)) card.dataset.shotUnitId = createUniqueShotUnitId(usedUnitIds);
        });
        groupByUnit(cards).forEach((unitCards) => {
            if (unitCards.length > 1 && !areShotCardsContiguousInSameScene(unitCards)) {
                unitCards.slice(1).forEach((c) => { c.dataset.shotUnitId = createUniqueShotUnitId(usedUnitIds); });
            }
        });
        groupByUnit(cards).forEach((unitCards) => {
            const grouped = unitCards.length > 1;
            unitCards.forEach((card, index) => {
                card.classList.toggle('shot-grouped', grouped);
                card.classList.toggle('is-group-first', grouped && index === 0);
                if (!grouped) card.classList.remove('is-group-hovered', 'is-group-edge-start', 'is-group-edge-end');
            });
            const leadingValue = grouped ? unitCards[0].querySelector('.shot-camera-move input[type="radio"]:checked')?.value : '';
            if (!leadingValue) return;
            unitCards.slice(1).forEach((card) => card.querySelectorAll('.shot-camera-move input[type="radio"]').forEach((radio) => {
                if (radio.value === leadingValue && !radio.checked) radio.checked = true;
            }));
        });
    }

    function groupSelectedShots() {
        if (editorReadOnly) return;
        const selectedCards = getSelectedShotCardsInDomOrder();
        if (selectedCards.length < 2) return;
        if (!areShotCardsContiguousInSameScene(selectedCards)) return void window.alert('请选择同一场内连续的卡片进行打组。');

        const scheduledIds = new Set((currentRundown.days || []).flatMap((d) => d.items || []).filter((i) => i.type === 'shot').map((i) => i.shotUnitId));
        const selectedUnitIds = [...new Set(selectedCards.map((c) => c.dataset.shotUnitId).filter(Boolean))];
        const scheduledSelectedIds = selectedUnitIds.filter((id) => scheduledIds.has(id));
        const selectedCardSet = new Set(selectedCards), allCards = getAllShotCards();
        const hasPartial = selectedUnitIds.some((id) => scheduledIds.has(id) && allCards.filter((c) => getShotCardUnitId(c) === id).some((c, _, arr) => arr.length > 1 && !selectedCardSet.has(c)));
        const msgs = [];
        if (hasPartial) msgs.push('所选卡片包含已排入 Rundown 的镜头组的一部分。打组后，该排期会转移到新镜头组，原镜头组将不再保留该排期。');
        if (scheduledSelectedIds.length > 1) msgs.push('所选镜头中有多个已经排入 Rundown。打组后只保留拍摄顺序最早的一项。');
        if (msgs.length > 0 && !window.confirm(`${msgs.join('\n\n')}\n\n是否继续？`)) return;

        const orderedItems = [...(currentRundown.days || [])].sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))).flatMap((d) => d.items || []);
        const keptScheduledId = orderedItems.find((item) => scheduledSelectedIds.includes(item.shotUnitId))?.shotUnitId;
        const shotUnitId = keptScheduledId || selectedCards[0].dataset.shotUnitId || createShotUnitId();
        if (scheduledSelectedIds.length > 0) {
            (currentRundown.days || []).forEach((day) => {
                day.items = (day.items || []).filter((i) => i.type !== 'shot' || !selectedUnitIds.includes(i.shotUnitId) || i.shotUnitId === keptScheduledId);
            });
        }
        const usedUnitIds = new Set(allCards.map(getShotCardUnitId).filter(Boolean));
        selectedUnitIds.forEach((id) => {
            const remaining = allCards.filter((c) => !selectedCardSet.has(c) && getShotCardUnitId(c) === id);
            if (remaining.length === 0) return;
            const nextId = createUniqueShotUnitId(usedUnitIds);
            remaining.forEach((c) => { c.dataset.shotUnitId = nextId; });
        });
        selectedCards.forEach((c) => { c.dataset.shotUnitId = shotUnitId; });
        reconcileShotUnits();
        updateShotNumbers();
        commitEditorChange('镜头编组');
        setMultiSelectMode(false);
    }

    function ungroupSelectedShots() {
        if (editorReadOnly) return;
        const selectedCards = getSelectedShotCardsInDomOrder();
        if (!selectedCards.some(isShotCardGrouped)) return;
        const allCards = getAllShotCards(), selectedCardSet = new Set(selectedCards);
        const usedUnitIds = new Set(allCards.map(getShotCardUnitId).filter(Boolean));
        const selectedByUnitId = new Map();
        selectedCards.filter(isShotCardGrouped).forEach((card) => {
            const id = getShotCardUnitId(card);
            if (!selectedByUnitId.has(id)) selectedByUnitId.set(id, []);
            selectedByUnitId.get(id).push(card);
        });
        selectedByUnitId.forEach((unitSelected, shotUnitId) => {
            const hasUnselected = allCards.some((c) => !selectedCardSet.has(c) && getShotCardUnitId(c) === shotUnitId);
            unitSelected.forEach((card, index) => {
                if (hasUnselected || index > 0) card.dataset.shotUnitId = createUniqueShotUnitId(usedUnitIds);
            });
        });
        reconcileShotUnits();
        updateShotNumbers();
        commitEditorChange('取消编组');
        setMultiSelectMode(false);
    }

    const pruneSelectedShotCards = () => selectedShotCards.forEach((c) => { if (!c?.isConnected || !c.classList.contains('shot-card')) selectedShotCards.delete(c); });
    const clearSelectedShotCards = () => { selectedShotCards.forEach((c) => c.classList.remove('multi-selected')); selectedShotCards.clear(); hideMultiSelectPanel(); };

    function shotCardHasUserContent(card) {
        if (!card?.classList?.contains('shot-card')) return false;
        const preview = card.querySelector('.shot-image-preview');
        return Boolean(card.querySelector('.shot-time-input')?.value?.trim() || card.dataset.legacyTimeRange
            || (preview && preview.style.display !== 'none' && preview.src)
            || Array.from(card.querySelectorAll('.text-action, .text-dialogue')).some((f) => getEditablePlainText(f).trim())
            || Array.from(card.querySelectorAll('.shot-size-select, .camera-movement-select')).some((s) => s.value?.trim()));
    }

    function sanitizeShotDurationInput(value) {
        const digits = String(value || '').replace(/[^0-9.]/g, ''), dot = digits.indexOf('.');
        return dot === -1 ? digits : `${digits.slice(0, dot + 1)}${digits.slice(dot + 1).replace(/\./g, '')}`;
    }
    const normalizeSavedShotDuration = (v) => ((typeof v === 'string' ? v.trim() : '').match(/^((?:\d+(?:\.\d*)?)|(?:\.\d+))\s*s?$/i)?.[1] || '');
    const parseShotDuration = (v) => {
        const s = typeof v === 'string' ? v.trim() : '';
        const n = /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(s) ? Number(s) : NaN;
        return Number.isFinite(n) && n >= 0 ? n : null;
    };
    const formatShotDurationNumber = (v, digits = 10) => (!Number.isFinite(v) || v <= 0 ? '0' : Number(v.toFixed(digits)).toString());

    function sumSceneCardsDuration(cards) {
        if (!Array.isArray(cards)) return 0;
        return cards.reduce((total, card) => {
            if (!card || (card.classList.contains('shot-grouped') && !card.classList.contains('is-group-first'))) return total;
            return total + (parseShotDuration(card.querySelector('.shot-time-input')?.value || '') ?? 0);
        }, 0);
    }

    function stepShotDurationValue(value, step) {
        const normalized = sanitizeShotDurationInput(value);
        const fractionDigits = Math.min(10, Math.max(1, normalized.includes('.') ? normalized.split('.')[1].length : 0));
        return formatShotDurationNumber(Math.max(0, (parseShotDuration(normalized) ?? 0) + step), fractionDigits);
    }

    function updateTotalDuration() {
        if (!projectTotalDuration) return;
        const totalSeconds = getAllShotCards().reduce((total, card) => {
            if (card.classList.contains('shot-grouped') && !card.classList.contains('is-group-first')) return total;
            return total + (parseShotDuration(card.querySelector('.shot-time-input')?.value || '') ?? 0);
        }, 0);
        const formattedTotal = formatShotDurationNumber(totalSeconds);
        projectTotalDuration.textContent = `总时长 ${formattedTotal}s`;
        projectTotalDuration.setAttribute('aria-label', `全片总时长 ${formattedTotal} 秒`);
        refreshSceneDividerShotCounts();
        syncMobileProjectBar();
    }

    // 手机端卡片信息极简化：为每张卡同步「有无内容」状态与已选支撑方式标记
    function syncShotCardDisplayState(card) {
        if (!card?.classList?.contains('shot-card')) return;
        const q = (sel) => card.querySelector(sel);
        const shotSizeSelect = q('.shot-size-select'), cameraMovementSelect = q('.camera-movement-select');
        const shotSizeValue = (shotSizeSelect?.value || '').trim(), cameraMovementValue = (cameraMovementSelect?.value || '').trim();
        Object.assign(card.dataset, {
            hasTime: String(Boolean((q('.shot-time-input')?.value || '').trim())),
            hasVfx: String(Boolean(q('.vfx-checkbox input[type="checkbox"]')?.checked)),
            hasSize: String(Boolean(shotSizeValue)),
            hasMovement: String(Boolean(cameraMovementValue)),
            hasAction: String(Boolean(getEditablePlainText(q('.text-action')).trim())),
            hasDialogue: String(Boolean(getEditablePlainText(q('.text-dialogue')).trim()))
        });
        card.querySelectorAll('.shot-camera-move .radio-label').forEach((label) => {
            label.classList.toggle('is-selected', Boolean(label.querySelector('input[type="radio"]')?.checked));
        });
        let paramsBar = q('.shot-mobile-params');
        const details = q('.shot-details');
        if (!paramsBar && details) details.prepend((paramsBar = el('div', 'shot-mobile-params', '', { 'aria-hidden': 'true' })));
        if (paramsBar) {
            const checkedVal = q('.shot-camera-move input[type="radio"]:checked')?.value;
            const tags = [checkedVal ? toChineseMoveLabel(checkedVal) : '', shotSizeValue, cameraMovementValue].filter(Boolean);
            paramsBar.replaceChildren(...tags.map((tag) => el('span', 'shot-mobile-param-tag', tag)));
        }
    }

    const filterValidShotCards = (cards) => Array.from(new Set((Array.isArray(cards) ? cards : []).filter((c) => c?.classList?.contains('shot-card'))));
    const shouldConfirmShotDeletion = (cards) => filterValidShotCards(cards).some((card) => shotCardHasUserContent(card));

    function deleteShotCards(cards, options = {}) {
        const { exitMultiSelectAfterDone = false } = options;
        const uniqueCards = filterValidShotCards(cards);
        if (uniqueCards.length === 0) return;
        if (hoveredImageUploadContext && uniqueCards.some((c) => c.contains(hoveredImageUploadContext.container))) hoveredImageUploadContext = null;
        queueCardImagesForRecovery(uniqueCards);
        uniqueCards.forEach((card) => {
            selectedShotCards.delete(card);
            card.classList.remove('multi-selected');
            card.style.opacity = '0';
            card.style.transform = 'scale(0.95)';
        });
        refreshMultiSelectPanel();
        const historyLabel = uniqueCards.length > 1 ? `删除 ${uniqueCards.length} 个分镜` : '删除分镜';
        registerPendingDeletionTask(200, () => {
            uniqueCards.forEach((card) => { if (card.isConnected) card.remove(); });
            reconcileShotUnits(); updateShotNumbers(); commitEditorChange(historyLabel);
            if (exitMultiSelectAfterDone) setMultiSelectMode(false);
        });
    }
    function deleteSelectedShotsWithConfirm() {
        if (editorReadOnly) return;
        const selectedCards = getSelectedShotCardsInDomOrder();
        if (selectedCards.length > 0 && (!shouldConfirmShotDeletion(selectedCards) || window.confirm(`确认批量删除已选中的 ${selectedCards.length} 个镜头？`))) {
            deleteShotCards(selectedCards, { exitMultiSelectAfterDone: true });
        }
    }
    function moveSelectedShotsToScene(sceneIndex) {
        if (editorReadOnly) return;
        const segments = getSceneSegments(), targetScene = segments.length >= 2 ? segments.find((s) => s.index === sceneIndex) : null;
        const selectedCards = getSelectedShotCardsInDomOrder();
        if (!targetScene || selectedCards.length === 0) return;
        let insertBefore = targetScene.divider ? targetScene.divider.nextElementSibling : ensureSceneDividerTrigger();
        while (targetScene.divider && insertBefore && !insertBefore.classList.contains('scene-divider') && !insertBefore.classList.contains('scene-divider-trigger')) {
            insertBefore = insertBefore.nextElementSibling;
        }
        selectedCards.forEach((card) => storyboardGrid.insertBefore(card, insertBefore));
        updateShotNumbers(); commitEditorChange('移动镜头到其他场'); setMultiSelectMode(false);
    }
    function refreshMoveTargets() {
        multiSelectMoveList.innerHTML = '';
        const scenes = getSceneSegments();
        const selectedSceneIndexes = new Set(getSelectedShotCardsInDomOrder().map((c) => getSceneIndexForCard(c, scenes)).filter((i) => i >= 0));
        const singleSourceScene = selectedSceneIndexes.size === 1 ? Array.from(selectedSceneIndexes)[0] : -1;
        const addDisabled = (text) => {
            const btn = el('button', 'multi-select-action-btn is-disabled', text, { type: 'button' });
            btn.disabled = true; multiSelectMoveList.appendChild(btn);
        };
        if (scenes.length < 2) return addDisabled('批量移动到其他场（需至少 2 场）');
        let count = 0;
        scenes.forEach((scene) => {
            if (singleSourceScene >= 0 && scene.index === singleSourceScene) return;
            const moveBtn = el('button', 'multi-select-action-btn', `移动到 ${scene.label}`, { type: 'button' });
            moveBtn.addEventListener('click', (e) => { e.stopPropagation(); moveSelectedShotsToScene(scene.index); });
            multiSelectMoveList.appendChild(moveBtn);
            count += 1;
        });
        if (count === 0) addDisabled('没有可移动的其他场');
    }
    function refreshMultiSelectPanel(clientX = null, clientY = null) {
        pruneSelectedShotCards();
        if (!isMultiSelectMode || selectedShotCards.size === 0) return hideMultiSelectPanel();
        const selectedCards = getSelectedShotCardsInDomOrder();
        const canGroup = selectedCards.length >= 2 && areShotCardsContiguousInSameScene(selectedCards);
        multiSelectGroupBtn.disabled = !canGroup;
        multiSelectGroupBtn.classList.toggle('is-disabled', !canGroup);
        multiSelectGroupBtn.title = canGroup ? '让这些卡片共享同一个镜头序号' : '请选择同一场内连续的卡片';
        multiSelectUngroupBtn.classList.toggle('hidden', !selectedCards.some(isShotCardGrouped));
        refreshMoveTargets(); showMultiSelectPanelAt(clientX, clientY);
    }
    function toggleShotCardSelection(card, clientX, clientY) {
        if (!card?.classList.contains('shot-card')) return;
        const nextSelected = !selectedShotCards.has(card);
        if (nextSelected) selectedShotCards.add(card); else selectedShotCards.delete(card);
        card.classList.toggle('multi-selected', nextSelected);
        refreshMultiSelectPanel(clientX, clientY);
    }
    function setMultiSelectMode(enabled) {
        const nextEnabled = Boolean(enabled);
        if (isMultiSelectMode === nextEnabled) return refreshMultiSelectPanel();
        if (nextEnabled) { closeShotCombobox(); if (hoveredShotUnitId) setShotGroupHoverState(hoveredShotUnitId, false); }
        isMultiSelectMode = nextEnabled;
        storyboardGrid.classList.toggle('is-multi-select', isMultiSelectMode);
        if (storyboardSortable) storyboardSortable.option('disabled', isMultiSelectMode || editorReadOnly);
        if (!isMultiSelectMode) clearSelectedShotCards(); else refreshMultiSelectPanel();
        updateMultiSelectToggleButton();
    }

    function refreshSceneDividerShotCounts() {
        getAllSceneDividers().forEach((divider) => {
            const countNode = divider.querySelector('.scene-divider-shot-count');
            if (!countNode) return;
            const cards = getFollowingSceneCards(divider), totalSeconds = sumSceneCardsDuration(cards);
            const formatted = formatShotDurationNumber(totalSeconds);
            countNode.textContent = `${cards.length}镜`;
            const durationNode = divider.querySelector('.scene-divider-duration');
            if (durationNode) { durationNode.textContent = `${formatted}s`; durationNode.dataset.empty = String(totalSeconds <= 0); }
            divider.querySelector('.scene-divider-meta')?.setAttribute('aria-label', `本场 ${cards.length} 个镜头，共 ${formatted} 秒`);
        });
    }

    function applySceneDividerCollapsedState(divider, collapsed, shouldSave = false) {
        if (!divider) return;
        divider.dataset.collapsed = collapsed ? 'true' : 'false';
        divider.classList.toggle('is-collapsed', collapsed);
        const toggleBtn = divider.querySelector('.scene-divider-toggle-btn');
        if (toggleBtn) {
            toggleBtn.textContent = collapsed ? '▸' : '▾';
            toggleBtn.title = collapsed ? '展开该场' : '折叠该场';
            toggleBtn.setAttribute('aria-label', toggleBtn.title);
            toggleBtn.setAttribute('aria-expanded', String(!collapsed));
        }
        getFollowingSceneCards(divider).forEach((card) => card.classList.toggle('scene-collapsed-hidden', collapsed));
        if (shouldSave) { scheduleSyncProjectHeaderWidth(false); scheduleSyncSceneHeaderInputByViewport(); }
        scheduleSyncShotGroupFrames();
        if (shouldSave && !isRestoringState) commitEditorChange(collapsed ? '折叠场次' : '展开场次');
    }
    function applyAllSceneDividerStates() {
        storyboardGrid.querySelectorAll('.shot-card.scene-collapsed-hidden').forEach((c) => c.classList.remove('scene-collapsed-hidden'));
        getAllSceneDividers().forEach((divider) => applySceneDividerCollapsedState(divider, divider.dataset.collapsed === 'true', false));
    }
    function addSceneDividerFromTrigger() {
        runEditorTransaction('添加场分界线', () => {
            if (getAllSceneDividers().length === 0) addSceneDivider({ animate: false, shouldSave: false, insertAtTop: true, dividerData: { label: '第1场' } });
            addSceneDivider({ animate: true, shouldSave: true });
        });
    }
    function getFirstStoryboardContentChild() {
        const trigger = ensureSceneDividerTrigger();
        return Array.from(storyboardGrid.children).find((child) => (
            child !== trigger && !child.classList.contains('shot-group-frame-layer') && !child.classList.contains('card-insert-layer')
        )) || null;
    }
    function removeOnlyLeadingSceneDividerIfNeeded() {
        if (getAllSceneDividers().length !== 1) return false;
        const firstContentItem = getStoryboardContentNodes()[0];
        if (!firstContentItem?.classList.contains('scene-divider')) return false;
        firstContentItem.remove();
        return true;
    }
    function ensureFirstSceneDividerWhenSegmented() {
        if (getAllSceneDividers().length === 0 || getFirstStoryboardContentChild()?.classList.contains('scene-divider')) return false;
        const leadingDivider = createSceneDividerElement(false, { label: '第1场' });
        prependStoryboardItem(leadingDivider);
        applySceneDividerCollapsedState(leadingDivider, false, false);
        return true;
    }
    function ensureSceneDividerTrigger() {
        if (!storyboardGrid) return null;
        if (sceneDividerTriggerEl?.isConnected) return sceneDividerTriggerEl;
        const existing = storyboardGrid.querySelector('.scene-divider-trigger');
        if (existing) return (sceneDividerTriggerEl = existing);
        const trigger = el('button', 'scene-divider-trigger', '', { type: 'button' });
        trigger.innerHTML = '<span class="scene-divider-trigger-label">点击添加场划分线</span>';
        trigger.addEventListener('click', addSceneDividerFromTrigger);
        storyboardGrid.appendChild(trigger);
        return (sceneDividerTriggerEl = trigger);
    }
    function placeSceneDividerTriggerAtEnd() {
        const trigger = ensureSceneDividerTrigger();
        if (trigger?.parentElement === storyboardGrid && storyboardGrid.lastElementChild !== trigger) storyboardGrid.appendChild(trigger);
    }
    function appendStoryboardItem(node) {
        const trigger = ensureSceneDividerTrigger();
        if (trigger?.parentElement === storyboardGrid) storyboardGrid.insertBefore(node, trigger);
        else storyboardGrid.appendChild(node);
    }
    function prependStoryboardItem(node) {
        const firstContentChild = getFirstStoryboardContentChild();
        if (firstContentChild) return storyboardGrid.insertBefore(node, firstContentChild);
        appendStoryboardItem(node);
    }
    function serializeStoryboardItem(item) {
        if (!item?.classList) return null;
        if (item.classList.contains('shot-card')) return serializeCard(item);
        if (!item.classList.contains('scene-divider')) return null;
        return {
            type: 'scene-divider',
            label: normalizeSceneDividerLabel(item.querySelector('.scene-divider-label-text')?.textContent || ''),
            collapsed: item.dataset.collapsed === 'true',
            cardId: String(item.dataset.cardId || '').trim()
        };
    }
    function startSceneDragContext(divider) {
        if (!divider) return;
        const cards = getFollowingSceneCards(divider);
        draggingSceneContext = { divider, cards };
        divider.classList.add('is-scene-dragging');
        cards.forEach((c) => c.classList.add('scene-drag-follow'));
    }
    function moveSceneCardsAfterDraggedDivider() {
        if (!draggingSceneContext?.divider) return;
        const { divider, cards } = draggingSceneContext;
        for (let i = cards.length - 1; i >= 0; i -= 1) storyboardGrid.insertBefore(cards[i], divider.nextSibling);
    }
    function clearSceneDragContext() {
        if (!draggingSceneContext) return;
        draggingSceneContext.divider?.classList.remove('is-scene-dragging');
        draggingSceneContext.cards?.forEach((c) => c.classList.remove('scene-drag-follow'));
        draggingSceneContext = null;
    }
    function createSceneDividerElement(animate = true, dividerData = null) {
        const divider = el('div', 'scene-divider', '', { 'data-collapsed': 'false', 'data-card-id': normalizeCardId(dividerData?.cardId) || createStableCardId('div-') });
        const toggleBtn = el('button', 'scene-divider-toggle-btn', '▾', { type: 'button', title: '折叠该场', 'aria-label': '折叠该场', 'aria-expanded': 'true' });
        const lineLeft = el('div', 'scene-divider-line scene-divider-drag-zone', '', { title: '拖动调整场顺序' });
        const lineRight = el('div', 'scene-divider-line scene-divider-drag-zone', '', { title: '拖动调整场顺序' });
        const label = el('div', 'scene-divider-label');
        const labelText = el('span', 'scene-divider-label-text', normalizeSceneDividerLabel(dividerData?.label || ''), {
            contenteditable: editorReadOnly ? 'false' : 'true', 'aria-readonly': editorReadOnly ? 'true' : 'false',
            'data-placeholder': '点击添加场次描述', role: 'textbox', 'aria-label': '场次描述'
        });
        const meta = el('span', 'scene-divider-meta');
        meta.append(el('span', 'scene-divider-shot-count', '0镜'), el('span', 'scene-divider-meta-sep', '·', { 'aria-hidden': 'true' }), el('span', 'scene-divider-duration', '0s', { 'data-empty': 'true' }));
        label.append(labelText, meta);
        const deleteBtn = el('button', 'scene-divider-delete-btn', '', { type: 'button', title: '删除场划分线', 'aria-label': '删除场划分线' });
        deleteBtn.innerHTML = '&times;';
        const toggleCollapsed = () => applySceneDividerCollapsedState(divider, divider.dataset.collapsed !== 'true', true);
        toggleBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleCollapsed(); });
        divider.addEventListener('click', (e) => { if (isMobileView && !e.target.closest('.scene-divider-toggle-btn, .scene-divider-delete-btn')) toggleCollapsed(); });
        const dividerHistoryKey = `scene-divider-label:${++editorCardKeySequence}`;
        labelText.addEventListener('keydown', (e) => { if (!editorReadOnly && e.key === 'Enter') { e.preventDefault(); labelText.blur(); } });
        const syncLabelChange = (seal) => {
            if (editorReadOnly) return;
            if (seal) labelText.textContent = normalizeSceneDividerLabel(labelText.textContent || '');
            scheduleSyncSceneHeaderInputByViewport();
            if (!isRestoringState) {
                commitEditorChange('修改场次标题', { mergeKey: dividerHistoryKey, immediate: false });
                if (seal) sealHistoryInput();
            }
        };
        labelText.addEventListener('blur', () => syncLabelChange(true));
        labelText.addEventListener('input', () => syncLabelChange(false));
        label.addEventListener('click', () => { if (!editorReadOnly) labelText.focus(); });
        deleteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (getFollowingSceneCards(divider).length > 0 && !window.confirm('确认删除这个场分界线？')) return;
            divider.style.opacity = '0'; divider.style.transform = 'translateY(-5px)';
            registerPendingDeletionTask(180, () => {
                if (divider.isConnected) divider.remove();
                removeOnlyLeadingSceneDividerIfNeeded(); updateShotNumbers(); commitEditorChange('删除场分界线');
            });
        });
        divider.append(toggleBtn, lineLeft, label, lineRight, deleteBtn);
        if (animate) {
            Object.assign(divider.style, { opacity: '0', transform: 'translateY(8px)', transition: 'opacity 0.24s ease, transform 0.24s ease' });
            requestAnimationFrame(() => { divider.style.opacity = '1'; divider.style.transform = 'translateY(0)'; });
        }
        return divider;
    }
    function addSceneDivider(options = {}) {
        const { animate = true, shouldSave = true, insertAtTop = false, dividerData = null } = options;
        const divider = createSceneDividerElement(animate, dividerData);
        if (insertAtTop) prependStoryboardItem(divider); else appendStoryboardItem(divider);
        applySceneDividerCollapsedState(divider, Boolean(dividerData && typeof dividerData === 'object' && dividerData.collapsed), false);
        if (!isRestoringState) updateShotNumbers();
        if (shouldSave && !isRestoringState) commitEditorChange('添加场分界线');
        return divider;
    }

    function serializeCard(card) {
        const q = (sel) => card.querySelector(sel);
        const actionText = q('.text-action'), dialogueText = q('.text-dialogue'), preview = q('.shot-image-preview');
        const shotTimeInput = q('.shot-time-input');
        const hasImage = preview?.style.display !== 'none' && Boolean(preview?.getAttribute('src'));
        return {
            shotUnitId: String(card.dataset.shotUnitId || '').trim() || createShotUnitId(),
            cardId: String(card.dataset.cardId || '').trim(),
            headerColor: q('.color-picker-wrapper')?.dataset.color || '',
            vfx: Boolean(q('.vfx-checkbox input[type="checkbox"]')?.checked),
            timeRange: (typeof shotTimeInput?.value === 'string' ? shotTimeInput.value.trim() : '') || card.dataset.legacyTimeRange || '',
            move: q('.shot-camera-move input[type="radio"]:checked')?.value || 'Static固定',
            action: getEditablePlainText(actionText),
            shotSize: (q('.shot-size-select')?.value || '').trim(),
            cameraMovement: (q('.camera-movement-select')?.value || '').trim(),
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

    const cloneHistoryValue = (value) => (typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value)));
    const getActiveHistoryView = () => (rundownView && !rundownView.classList.contains('hidden') ? 'rundown' : (editorView && !editorView.classList.contains('hidden') ? 'editor' : 'home'));
    const trackImageCachePromise = (p) => { if (p) { pendingImageCachePromises.add(p); p.finally(() => pendingImageCachePromises.delete(p)); } };

    function syncKnownServerImageIds(shots) {
        knownServerImageIds.clear();
        (Array.isArray(shots) ? shots : []).forEach((s) => {
            const id = !s || isSceneDividerShot(s) ? '' : String(s.imageId || '').trim();
            if (s?.hasImage && id) knownServerImageIds.add(id);
        });
    }

    function queueCardImagesForRecovery(cardsOrEntries) {
        (Array.isArray(cardsOrEntries) ? cardsOrEntries : [cardsOrEntries]).forEach((item) => {
            if (!item) return;
            const isEl = item instanceof Element;
            const imageElement = isEl ? item.querySelector('.shot-image-preview') : (item.imageElement || null);
            const imageId = String((isEl ? item.dataset.imageId : item.imageId) || '').trim();
            const imageSrc = isEl ? (imageElement?.style.display !== 'none' ? (imageElement?.src || '') : '') : (typeof item.imageSrc === 'string' ? item.imageSrc : '');
            if (!imageId) return;
            knownServerImageIds.delete(imageId);
            if (imageSrc && !imageRecoveryCache.has(imageId)) {
                trackImageCachePromise(cacheImageSourceToRecovery(imageRecoveryCache, { imageId, imageSrc, imageElement }).catch(() => false));
            }
        });
    }

    function buildHistorySnapshot() {
        const raw = buildStateSnapshot();
        const shots = (Array.isArray(raw.shots) ? raw.shots : []).map((shot) => {
            if (!shot || isSceneDividerShot(shot)) return { ...shot };
            const imageId = typeof shot.imageId === 'string' ? shot.imageId.trim() : '';
            if (!shot.hasImage || !imageId) return { ...shot, imageId: '', imageSrc: '', hasImage: false };
            if (typeof shot.imageSrc === 'string' && shot.imageSrc.startsWith('data:image/')) imageRecoveryCache.set(imageId, shot.imageSrc);
            return { ...shot, imageId, imageSrc: '', hasImage: true };
        });
        return { name: raw.name, scene: raw.scene, aspectRatio: raw.aspectRatio, shots, rundown: cloneHistoryValue(raw.rundown || { version: 1, days: [] }) };
    }

    function materializeSnapshotForRender(snapshot) {
        const projectId = currentProjectId;
        const shots = (Array.isArray(snapshot?.shots) ? snapshot.shots : []).map((shot) => {
            if (!shot || isSceneDividerShot(shot)) return { ...shot };
            const imageId = typeof shot.imageId === 'string' ? shot.imageId.trim() : '';
            if (!shot.hasImage || !imageId) return { ...shot, hasImage: false, imageId: '', imageSrc: '' };
            const imageSrc = (knownServerImageIds.has(imageId) && projectId)
                ? `/api/projects/${projectId}/images/${encodeURIComponent(imageId)}`
                : (imageRecoveryCache.get(imageId) || (projectId ? `/api/projects/${projectId}/images/${encodeURIComponent(imageId)}` : ''));
            return imageSrc ? { ...shot, imageId, imageSrc, hasImage: true } : { ...shot, hasImage: false, imageId: '', imageSrc: '' };
        });
        return { name: snapshot?.name || '', scene: snapshot?.scene || '', aspectRatio: snapshot?.aspectRatio || '16/9', shots, rundown: cloneHistoryValue(snapshot?.rundown || { version: 1, days: [] }) };
    }

    function updateHistoryButtons() {
        const editable = Boolean(currentProjectId && !editorReadOnly && !saveConflictActive);
        const editorState = projectHistory.getState('editor'), rundownState = projectHistory.getState('rundown');
        const fmt = (verb, shortcut, ok, label) => (ok && label ? `${verb}：${label} (${shortcut})` : `${verb} (${shortcut})`);
        const sync = (btn, ok, title) => { if (btn) { btn.disabled = !editable || !ok; btn.title = title; btn.setAttribute('aria-label', title); } };
        sync(undoBtn, editorState.canUndo, fmt('撤销', UNDO_SHORTCUT_LABEL, editorState.canUndo, editorState.undoLabel));
        sync(redoBtn, editorState.canRedo, fmt('重做', REDO_SHORTCUT_LABEL, editorState.canRedo, editorState.redoLabel));
        rundownController.setHistoryState({
            canUndo: editable && rundownState.canUndo, canRedo: editable && rundownState.canRedo,
            undoTitle: fmt('撤销', UNDO_SHORTCUT_LABEL, rundownState.canUndo, rundownState.undoLabel),
            redoTitle: fmt('重做', REDO_SHORTCUT_LABEL, rundownState.canRedo, rundownState.redoLabel)
        });
    }
    const cancelPendingDeletionTasks = () => { pendingDeletionTasks.forEach((t) => clearTimeout(t.timerId)); pendingDeletionTasks.clear(); };
    function flushPendingDeletionTasks() {
        if (pendingDeletionTasks.size === 0) return;
        const tasks = Array.from(pendingDeletionTasks);
        pendingDeletionTasks.clear();
        tasks.forEach((t) => { clearTimeout(t.timerId); t.flush(); });
    }
    function registerPendingDeletionTask(delayMs, flush) {
        const task = { timerId: null, flush: () => { if (pendingDeletionTasks.delete(task)) flush(); } };
        task.timerId = setTimeout(() => task.flush(), delayMs);
        pendingDeletionTasks.add(task);
        return task;
    }
    const clearPendingHistoryInputTimer = () => { if (historyInputTimer) { clearTimeout(historyInputTimer); historyInputTimer = null; } pendingHistoryInputMeta = null; };
    function flushPendingHistoryInput({ seal = true } = {}) {
        const meta = pendingHistoryInputMeta;
        clearPendingHistoryInputTimer();
        if (meta && !isRestoringState && currentProjectId && !editorReadOnly && !saveConflictActive) {
            projectHistory.record(buildHistorySnapshot(), { label: meta.label, view: meta.view, mergeKey: meta.mergeKey, immediate: false });
        }
        if (seal) projectHistory.seal();
    }
    const sealHistoryInput = () => flushPendingHistoryInput({ seal: true });
    function recordHistoryCheckpoint(label, options = {}) {
        if (isRestoringState || !currentProjectId || editorReadOnly || saveConflictActive || projectHistory.isInTransaction()) return;
        const view = options.view === 'rundown' ? 'rundown' : 'editor';
        const mergeKey = typeof options.mergeKey === 'string' && options.mergeKey ? options.mergeKey : null;
        if (options.immediate === true || !mergeKey) {
            flushPendingHistoryInput({ seal: true });
            return projectHistory.record(buildHistorySnapshot(), { label, view, mergeKey: null, immediate: true });
        }
        if (pendingHistoryInputMeta && (pendingHistoryInputMeta.mergeKey !== mergeKey || pendingHistoryInputMeta.view !== view)) flushPendingHistoryInput({ seal: true });
        pendingHistoryInputMeta = { label, view, mergeKey };
        if (historyInputTimer) clearTimeout(historyInputTimer);
        historyInputTimer = setTimeout(() => {
            const meta = pendingHistoryInputMeta;
            historyInputTimer = pendingHistoryInputMeta = null;
            if (meta && !isRestoringState && currentProjectId && !editorReadOnly && !saveConflictActive) {
                projectHistory.record(buildHistorySnapshot(), { label: meta.label, view: meta.view, mergeKey: meta.mergeKey, immediate: false });
            }
        }, 240);
    }
    const commitEditorChange = (label, options = {}) => { recordHistoryCheckpoint(label, { view: 'editor', ...options }); scheduleSaveState(); };
    function runEditorTransaction(label, action) {
        if (isRestoringState || !currentProjectId || editorReadOnly || saveConflictActive) return action();
        flushPendingDeletionTasks(); flushPendingHistoryInput({ seal: true });
        projectHistory.beginTransaction({ label, view: 'editor' });
        try { return action(); } finally { if (projectHistory.endTransaction(() => buildHistorySnapshot(), { label, view: 'editor' })) scheduleSaveState(); }
    }
    function resetProjectHistoryState() {
        cancelPendingDeletionTasks(); clearPendingHistoryInputTimer();
        pendingImageCachePromises.clear(); imageRecoveryCache.clear(); knownServerImageIds.clear();
        projectHistory.clear(); updateHistoryButtons();
    }

    // 个人增量撤销 / 重做
    function indexItemsByCardId(shots, skipDividers = false) {
        const map = new Map();
        (Array.isArray(shots) ? shots : []).forEach((item) => {
            if (!item || (skipDividers && isSceneDividerShot(item))) return;
            const id = normalizeCardId(item.cardId);
            if (id && !map.has(id)) map.set(id, item);
        });
        return map;
    }

    function setCardImageDisplay(card, { imageId = '', imageSrc = '', hasImage = false } = {}) {
        const preview = card.querySelector('.shot-image-preview'), placeholder = card.querySelector('.image-placeholder'), container = card.querySelector('.shot-image-container');
        if (hasImage && imageSrc) {
            if (imageId) card.dataset.imageId = imageId;
            else delete card.dataset.imageId;
            if (preview) {
                if (preview.getAttribute('src') !== imageSrc) preview.src = imageSrc;
                preview.style.display = 'block';
            }
            if (placeholder) placeholder.style.display = 'none';
            container?.classList.add('has-image');
            return;
        }
        delete card.dataset.imageId;
        if (preview) { if (preview.getAttribute('src')) preview.src = ''; preview.style.display = 'none'; }
        if (placeholder) placeholder.style.display = 'flex';
        container?.classList.remove('has-image');
    }

    function extractDeltaLockKeys(deltaOps) {
        const keys = new Set();
        (Array.isArray(deltaOps) ? deltaOps : []).forEach((op) => {
            if (!op || typeof op.type !== 'string') return;
            if (op.type === 'update-meta') keys.add('meta');
            else if (op.type === 'upsert-item') { const id = normalizeCardId(op.item?.cardId); if (id) keys.add(`card:${id}`); }
            else if (op.type === 'delete-items') (op.cardIds || []).forEach((id) => { const nid = normalizeCardId(id); if (nid) keys.add(`card:${nid}`); });
            else if (op.type === 'reorder-items') keys.add('order');
            else if (op.type === 'update-rundown') keys.add('rundown');
        });
        return keys;
    }

    function findBlockingRemoteLockKey(deltaOps) {
        for (const key of extractDeltaLockKeys(deltaOps)) if (remoteItemLocks.has(key)) return key;
        return '';
    }

    function findRemoteModifiedCardConflict(deltaOps, baseSnapshot, syncedSnapshot) {
        if (!syncedSnapshot) return '';
        const touchedIds = new Set();
        (Array.isArray(deltaOps) ? deltaOps : []).forEach((op) => {
            if (op?.type === 'upsert-item') { const id = normalizeCardId(op.item?.cardId); if (id) touchedIds.add(id); }
            else if (op?.type === 'delete-items') (op.cardIds || []).forEach((id) => { const nid = normalizeCardId(id); if (nid) touchedIds.add(nid); });
        });
        if (touchedIds.size === 0) return '';
        const baseById = indexItemsByCardId(baseSnapshot?.shots), syncedById = indexItemsByCardId(syncedSnapshot?.shots);
        for (const cardId of touchedIds) {
            const baseItem = baseById.get(cardId), syncedItem = syncedById.get(cardId);
            if (baseItem && syncedItem) { if (!itemsContentEqualLocal(baseItem, syncedItem)) return cardId; }
            else if ((!baseItem && syncedItem) || (baseItem && !syncedItem && !hasUnsavedChanges)) return cardId;
        }
        return '';
    }

    function getStoryboardContentNodes() {
        return storyboardGrid ? Array.from(storyboardGrid.children).filter((n) => n.classList.contains('shot-card') || n.classList.contains('scene-divider')) : [];
    }
    const createStoryboardItemForData = (item) => (isSceneDividerShot(item) ? addSceneDivider({ animate: false, shouldSave: false, dividerData: item }) : addShot(false, item));

    function hydrateShotCard(card, shotData = null) {
        const q = (sel) => card.querySelector(sel);
        const hasData = Boolean(shotData && typeof shotData === 'object');
        applySceneHeaderColorToCard(card, hasData && typeof shotData.headerColor === 'string' && shotData.headerColor ? shotData.headerColor : DEFAULT_SCENE_HEADER_COLOR);
        const vfx = q('.vfx-checkbox input[type="checkbox"]');
        if (vfx) vfx.checked = Boolean(hasData && shotData.vfx);

        const timeInput = q('.shot-time-input');
        if (timeInput) {
            const savedTime = hasData && typeof shotData.timeRange === 'string' ? shotData.timeRange.trim() : '';
            const normalized = normalizeSavedShotDuration(savedTime);
            timeInput.value = normalized;
            if (savedTime && !normalized) {
                card.dataset.legacyTimeRange = savedTime;
                timeInput.placeholder = '需重填';
                timeInput.title = `旧格式时长“${savedTime}”未计入总时长，请按秒数重填。`;
            } else {
                delete card.dataset.legacyTimeRange;
                timeInput.placeholder = '时长';
                timeInput.removeAttribute('title');
            }
        }
        if (hasData && typeof shotData.move === 'string') {
            const radio = Array.from(card.querySelectorAll('.shot-camera-move input[type="radio"]')).find((r) => r.value === shotData.move);
            if (radio) radio.checked = true;
        }
        const legacyCamera = hasData && typeof shotData.camera === 'string' ? shotData.camera : '';
        if (hasData) {
            card.dataset.legacyCamera = legacyCamera;
            card.dataset.legacyCameraHtml = typeof shotData.cameraHtml === 'string' ? shotData.cameraHtml : '';
        } else {
            delete card.dataset.legacyCamera;
            delete card.dataset.legacyCameraHtml;
        }
        const sizeSel = q('.shot-size-select'), camSel = q('.camera-movement-select');
        if (sizeSel) sizeSel.value = hasData ? resolveShotSelectValue(shotData.shotSize, legacyCamera, SHOT_SIZE_OPTIONS) : '';
        if (camSel) camSel.value = hasData ? resolveShotSelectValue(shotData.cameraMovement, legacyCamera, CAMERA_MOVEMENT_OPTIONS) : '';
        [q('.text-action'), q('.text-dialogue')].forEach((field, idx) => {
            if (!field) return;
            const html = hasData ? (idx === 0 ? shotData.actionHtml : shotData.dialogueHtml) : '';
            const text = hasData ? (idx === 0 ? shotData.action : shotData.dialogue) : '';
            setEditableFieldContent(field, typeof html === 'string' ? html : '', typeof text === 'string' ? text : '');
        });
        if (hasData) {
            setCardImageDisplay(card, {
                imageId: typeof shotData.imageId === 'string' ? shotData.imageId : '',
                imageSrc: typeof shotData.imageSrc === 'string' ? shotData.imageSrc : '',
                hasImage: Boolean(shotData.hasImage)
            });
        }
        syncShotTimeInputSizerForCard(card);
        syncShotCardDisplayState(card);
    }

    function updateStoryboardItemInPlace(existingEl, item) {
        if (!existingEl || !existingEl.isConnected) return null;
        if (isSceneDividerShot(item) && existingEl.classList.contains('scene-divider')) {
            const labelEl = existingEl.querySelector('.scene-divider-label-text');
            if (labelEl) labelEl.textContent = normalizeSceneDividerLabel(item.label || '');
            applySceneDividerCollapsedState(existingEl, Boolean(item.collapsed), false);
            return existingEl;
        }
        if (!isSceneDividerShot(item) && existingEl.classList.contains('shot-card')) {
            existingEl.dataset.shotUnitId = typeof item.shotUnitId === 'string' && item.shotUnitId.trim() ? item.shotUnitId.trim() : createShotUnitId();
            hydrateShotCard(existingEl, item);
            ['.text-action', '.text-dialogue'].forEach((sel) => autoResizeTextarea(existingEl.querySelector(sel)));
            return existingEl;
        }
        const replacement = createStoryboardItemForData(item);
        if (replacement && existingEl.isConnected) existingEl.replaceWith(replacement);
        return replacement;
    }

    function repositionStoryboardItem(node, op) {
        if (!node || node.parentElement !== storyboardGrid) return;
        const others = getStoryboardContentNodes().filter((item) => item !== node);
        const afterId = normalizeCardId(op?.afterCardId), beforeId = normalizeCardId(op?.beforeCardId);
        if (afterId) {
            const idx = others.findIndex((item) => normalizeCardId(item.dataset.cardId) === afterId);
            if (idx >= 0) return others[idx + 1] ? storyboardGrid.insertBefore(node, others[idx + 1]) : appendStoryboardItem(node);
        }
        if (beforeId) {
            const target = others.find((item) => normalizeCardId(item.dataset.cardId) === beforeId);
            if (target) return storyboardGrid.insertBefore(node, target);
        }
        const target = Number.isInteger(op?.insertIndex) && op.insertIndex >= 0 ? (others[op.insertIndex] || null) : null;
        if (target) storyboardGrid.insertBefore(node, target);
        else appendStoryboardItem(node);
    }

    function applyHistoryReorder(orderedCardIds) {
        const ordered = (Array.isArray(orderedCardIds) ? orderedCardIds : []).map(normalizeCardId).filter(Boolean);
        if (ordered.length === 0) return;
        const byId = new Map();
        getStoryboardContentNodes().forEach((n) => { const id = normalizeCardId(n.dataset.cardId); if (id && !byId.has(id)) byId.set(id, n); });
        const desired = ordered.map((id) => byId.get(id)).filter((n) => n && n.isConnected);
        desired.forEach((node, index) => {
            if (index === 0) {
                const first = getStoryboardContentNodes()[0];
                if (first !== node) first ? storyboardGrid.insertBefore(node, first) : appendStoryboardItem(node);
                return;
            }
            const prev = desired[index - 1];
            if (prev && node.previousElementSibling !== prev) storyboardGrid.insertBefore(node, prev.nextSibling);
        });
    }

    function applyHistoryDeltaOps(deltaOps, result, direction) {
        if (!currentProjectId || !result) return;
        const { scrollX, scrollY } = window;
        let rundownTouched = false;
        isRestoringState = true;
        try {
            (Array.isArray(deltaOps) ? deltaOps : []).forEach((op) => {
                if (!op || typeof op.type !== 'string') return;
                if (op.type === 'update-meta') {
                    if ('name' in op && projectInput) projectInput.value = op.name || '';
                    if ('scene' in op && sceneInput) sceneInput.value = op.scene || '';
                    if ('aspectRatio' in op && aspectRatioSelect) {
                        const target = op.aspectRatio || '16/9';
                        aspectRatioSelect.value = Array.from(aspectRatioSelect.options).some((o) => o.value === target) ? target : '16/9';
                        document.documentElement.style.setProperty('--shot-aspect', aspectRatioSelect.value);
                    }
                } else if (op.type === 'delete-items') {
                    const ids = new Set((op.cardIds || []).map(normalizeCardId).filter(Boolean));
                    if (ids.size > 0) getStoryboardContentNodes().forEach((n) => { if (ids.has(normalizeCardId(n.dataset.cardId)) && n.isConnected) n.remove(); });
                } else if (op.type === 'upsert-item') {
                    const cardId = normalizeCardId(op.item?.cardId);
                    if (!cardId) return;
                    const existing = getStoryboardContentNodes().find((n) => normalizeCardId(n.dataset.cardId) === cardId);
                    if (existing) updateStoryboardItemInPlace(existing, op.item);
                    else repositionStoryboardItem(createStoryboardItemForData(op.item), op);
                } else if (op.type === 'reorder-items') applyHistoryReorder(op.orderedCardIds);
                else if (op.type === 'update-rundown') { currentRundown = cloneHistoryValue(op.rundown || { version: 1, days: [] }); rundownTouched = true; }
            });
        } finally { isRestoringState = false; }

        if (currentProject) currentProject = { ...currentProject, ...buildStateSnapshot(), rundown: currentRundown };
        if (rundownTouched) {
            if (getActiveHistoryView() === 'rundown') rundownController.applyRundownState(currentRundown, currentProject);
            else rundownController.acceptSavedRundown(currentRundown);
        }
        updateShotNumbers();
        applyEditorAccess();
        projectHistory.syncRemoteBase(buildHistorySnapshot());
        scheduleSaveState();
        requestAnimationFrame(() => window.scrollTo(scrollX, scrollY));
        const verb = direction === 'redo' ? '已重做' : '已撤销';
        const scope = getActiveHistoryView() === 'editor' && result.view === 'rundown' ? '（拍摄计划）' : '';
        showClipboardToast(`${verb}${scope}：${result.label}`);
    }

    function executeHistoryStep(direction, validateDelta = null) {
        if (!currentProjectId || editorReadOnly || saveConflictActive) return false;
        const activeView = getActiveHistoryView();
        if (activeView !== 'editor' && activeView !== 'rundown') return false;
        flushPendingDeletionTasks();
        flushPendingHistoryInput({ seal: true });
        const preview = direction === 'redo' ? projectHistory.peekRedo(activeView) : projectHistory.peekUndo(activeView);
        if (!preview) return false;
        const deltaOps = computeProjectDiffOps(materializeSnapshotForRender(preview.previousSnapshot), materializeSnapshotForRender(preview.snapshot));
        const blockedKey = findBlockingRemoteLockKey(deltaOps);
        if (blockedKey) {
            const lock = remoteItemLocks.get(blockedKey);
            showClipboardToast(`${lock?.displayName || lock?.username || '协作者'} 正在编辑该卡片，暂时无法${direction === 'redo' ? '重做' : '撤销'}`);
            return false;
        }
        if (validateDelta && !validateDelta(deltaOps, preview)) return false;
        const result = direction === 'redo' ? projectHistory.redo(activeView) : projectHistory.undo(activeView);
        if (!result) return false;
        applyHistoryDeltaOps(deltaOps, result, direction);
        return true;
    }

    function performUndo() {
        return executeHistoryStep('undo', (deltaOps, preview) => {
            if (!lastSyncedSnapshot) return true;
            const conflictCardId = findRemoteModifiedCardConflict(deltaOps, materializeSnapshotForRender(preview.previousSnapshot), lastSyncedSnapshot);
            if (!conflictCardId) return true;
            showClipboardToast('协作者已修改该卡片，请确认后再撤销');
            return typeof window.confirm !== 'function' || window.confirm('协作者已更新该卡片，继续撤销可能会覆盖远端修改，确定继续吗？');
        });
    }
    const performRedo = () => executeHistoryStep('redo');

    function buildStateSnapshot() {
        const perfMeta = { shotItems: 0, outputShots: 0 };
        return perfMeasureSync('buildStateSnapshot', () => {
            const shotItems = Array.from(storyboardGrid.children)
                .filter((item) => !item.classList.contains('scene-divider-trigger'));
            perfMeta.shotItems = shotItems.length;
            const shots = shotItems.map(serializeStoryboardItem).filter(Boolean);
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
        if (currentProjectId !== saveProjectId) return;
        const savedById = indexItemsByCardId(savedShots, true), payloadById = indexItemsByCardId(payloadShots, true);
        storyboardGrid.querySelectorAll('.shot-card').forEach((card) => {
            const cardId = normalizeCardId(card.dataset.cardId), savedShot = cardId ? savedById.get(cardId) : null, payloadShot = cardId ? payloadById.get(cardId) : null;
            if (payloadShot && savedShot && (card.dataset.imageId || '') === (payloadShot.imageId || '')) {
                setCardImageDisplay(card, {
                    imageId: typeof savedShot.imageId === 'string' ? savedShot.imageId : '',
                    imageSrc: typeof savedShot.imageSrc === 'string' ? savedShot.imageSrc : '',
                    hasImage: Boolean(savedShot.hasImage)
                });
            }
        });
    }
    function collectSaveMergeProtection() {
        const protectedCardIds = new Set(), addId = (raw) => { const id = normalizeCardId(raw); if (id) protectedCardIds.add(id); };
        const focusInfo = getCardLockInfo(document.activeElement);
        if (focusInfo) protectedCardIds.add(focusInfo.cardId);
        collabClient?.getHeldLocks?.().forEach((k) => { if (typeof k === 'string' && k.startsWith('card:')) addId(k.slice(5)); });
        if (activeLockItemKey.startsWith('card:')) addId(activeLockItemKey.slice(5));
        let protectMeta = isMetaFocused(), protectRundown = getActiveHistoryView() === 'rundown';
        if (hasUnsavedChanges && lastSyncedSnapshot) {
            computeProjectDiffOps(lastSyncedSnapshot, buildStateSnapshot()).forEach((op) => {
                if (op.type === 'upsert-item') addId(op.item?.cardId);
                else if (op.type === 'delete-items') (op.cardIds || []).forEach(addId);
                else if (op.type === 'update-meta') protectMeta = true;
                else if (op.type === 'update-rundown') protectRundown = true;
            });
        }
        return { protectedCardIds, protectMeta, protectRundown };
    }
    async function saveState() {
        if (isRestoringState || !currentProjectId || editorReadOnly || saveConflictActive) return;
        if (pendingSavePromise) return pendingSavePromise;
        if (!hasUnsavedChanges) return;
        if (!lastSyncedSnapshot) lastSyncedSnapshot = cloneSnapshot(currentProject || {});
        const saveProjectId = currentProjectId, snapshot = buildStateSnapshot(), ops = computeProjectDiffOps(lastSyncedSnapshot, snapshot);
        if (ops.length === 0) { hasUnsavedChanges = false; return setSaveStatusState('saved'); }
        const runnableOps = [];
        const blockedOps = [];
        ops.forEach((op) => (Array.from(extractDeltaLockKeys([op])).some((k) => remoteItemLocks.has(k)) ? blockedOps : runnableOps).push(op));
        if (runnableOps.length === 0) {
            hasUnsavedChanges = true;
            const blockedKeys = Array.from(extractDeltaLockKeys(blockedOps));
            blockedKeys.forEach((k) => { if (remoteItemLocks.has(k)) lockBlockedItemKeys.add(k); });
            const lock = blockedKeys.map((k) => remoteItemLocks.get(k)).find(Boolean);
            showClipboardToast(`${lock?.displayName || lock?.username || '协作者'} 正在编辑该卡片，稍后会自动重试保存`);
            setSaveStatusState('unsaved');
            return renderCollabStatusBanner();
        }
        const perfMeta = { projectId: saveProjectId, payloadShots: Array.isArray(snapshot.shots) ? snapshot.shots.length : 0, opCount: runnableOps.length };
        hasUnsavedChanges = blockedOps.length > 0;
        if (saveStatusState !== 'error') setSaveStatusState('saving');
        const client = ensureCollabClient();
        pendingSavePromise = perfMeasureAsync('saveState', async () => {
            if (pendingImageCachePromises.size > 0) {
                await Promise.allSettled(Array.from(pendingImageCachePromises));
                if (isRestoringState || currentProjectId !== saveProjectId || editorReadOnly || saveConflictActive) return;
            }
            const result = await client.sendOps(saveProjectId, runnableOps);
            if (currentProjectId !== saveProjectId) return;
            if (result && Number.isInteger(result.version)) currentProjectVersion = result.version;
            const savedProject = result?.project || null;
            if (savedProject) {
                currentProject = savedProject;
                syncKnownServerImageIds(savedProject.shots);
                const { protectedCardIds, protectMeta, protectRundown } = collectSaveMergeProtection();
                isRestoringState = true;
                try {
                    reconcileRemoteStoryboard(savedProject, protectedCardIds);
                    if (!protectMeta) {
                        if (projectInput && projectInput.value !== (savedProject.name || '')) projectInput.value = savedProject.name || '';
                        const aspect = savedProject.aspectRatio || '16/9';
                        if (aspectRatioSelect && aspectRatioSelect.value !== aspect && Array.from(aspectRatioSelect.options).some((o) => o.value === aspect)) {
                            aspectRatioSelect.value = aspect;
                            document.documentElement.style.setProperty('--shot-aspect', aspect);
                        }
                    }
                    if (!protectRundown) {
                        currentRundown = savedProject.rundown || { version: 1, days: [] };
                        try { rundownController.acceptSavedRundown(currentRundown); } catch {}
                    }
                } finally { isRestoringState = false; }
                lastSyncedSnapshot = cloneSnapshot(savedProject);
                scheduleSyncSceneHeaderInputByViewport(); updateShotNumbers(); applyEditorAccess();
            } else {
                lastSyncedSnapshot = snapshot;
                scheduleSyncSceneHeaderInputByViewport();
            }
            if (!hasUnsavedChanges && !isRestoringState) projectHistory.syncRemoteBase(buildHistorySnapshot());
            syncSavedImageReferences(snapshot.shots, savedProject?.shots, saveProjectId);
            clearOfflineOpsDraft(saveProjectId); offlineDraftPending = false;
            if (!hasUnsavedChanges) setSaveStatusState('saved');
            updateProjectCacheAfterSave(saveProjectId, savedProject, snapshot); renderCollabStatusBanner();
        }, () => perfMeta).catch((error) => {
            console.error('Save failed:', error);
            handleSaveFailure(error, saveProjectId, ops);
        }).finally(() => {
            pendingSavePromise = null;
            if (!hasUnsavedChanges || isRestoringState || !currentProjectId || editorReadOnly || isShareMode || saveConflictActive || offlineDraftPending) return;
            const remainingOps = lastSyncedSnapshot ? computeProjectDiffOps(lastSyncedSnapshot, buildStateSnapshot()) : [];
            if (!lastSyncedSnapshot || remainingOps.some((op) => !Array.from(extractDeltaLockKeys([op])).some((k) => remoteItemLocks.has(k)))) scheduleSaveState();
        });
        return pendingSavePromise;
    }

    function restoreLockedCardFromBaseline(itemKey) {
        if (!lastSyncedSnapshot || !itemKey?.startsWith('card:')) return;
        const cardId = normalizeCardId(itemKey.slice(5));
        const serverShot = cardId && (Array.isArray(lastSyncedSnapshot.shots) ? lastSyncedSnapshot.shots : []).find((s) => normalizeCardId(s?.cardId) === cardId);
        if (!serverShot) return;
        const existing = getStoryboardContentNodes().find((n) => normalizeCardId(n.dataset.cardId) === cardId);
        isRestoringState = true;
        try {
            if (existing) updateStoryboardItemInPlace(existing, serverShot);
            else if (!isSceneDividerShot(serverShot)) addShot(false, serverShot);
        } finally { isRestoringState = false; }
        updateShotNumbers();
    }

    function handleSaveFailure(error, saveProjectId, ops) {
        if (error instanceof ApiError && error.status === 423 && error.code === 'item_locked') {
            const lock = error.details;
            hasUnsavedChanges = true;
            setSaveStatusState('error');
            if (lock?.itemKey) {
                remoteItemLocks.set(lock.itemKey, lock);
                lockBlockedItemKeys.add(lock.itemKey);
                applyRemoteItemLocksToDom();
                restoreLockedCardFromBaseline(lock.itemKey);
            }
            showClipboardToast(`${lock?.displayName || lock?.username || '协作者'} 正在编辑该卡片，本次对该卡的改动未覆盖`);
            renderCollabStatusBanner();
            const lockedKey = lock?.itemKey || '';
            if ((Array.isArray(ops) ? ops : []).some((op) => !lockedKey || !extractDeltaLockKeys([op]).has(lockedKey))) scheduleSaveState();
            return;
        }
        if (error instanceof ApiError && (error.status === 409 || error.status === 423)) {
            hasUnsavedChanges = true;
            saveConflictActive = true;
            setLockBanner('服务器上已有更新；已停止自动保存以避免覆盖。', { reload: true, showSaveStatus: true });
            return applyEditorAccess();
        }
        hasUnsavedChanges = true;
        offlineDraftPending = true;
        saveOfflineOpsDraft(saveProjectId, ops);
        setSaveStatusState('error');
        renderCollabStatusBanner();
    }

    function updateProjectCacheAfterSave(saveProjectId, savedProject, snapshot) {
        const source = savedProject || { ...snapshot, updatedAt: new Date().toISOString(), version: currentProjectVersion };
        projectsCache = projectsCache.map((p) => (p.id !== saveProjectId ? p : {
            ...p, name: source.name, scene: source.scene, aspectRatio: source.aspectRatio,
            updatedAt: source.updatedAt || p.updatedAt, version: source.version || p.version,
            shotCount: countStoryboardCards(source.shots),
            previewImage: (source.shots || []).find((s) => s?.hasImage && s.imageSrc)?.imageSrc || ''
        }));
    }

    function scheduleSaveState() {
        if (isRestoringState || !currentProjectId || editorReadOnly || saveConflictActive) return;
        hasUnsavedChanges = true;
        if (offlineDraftPending) return renderCollabStatusBanner();
        if (saveStatusState !== 'error') setSaveStatusState('unsaved');
        if (saveTimer) clearTimeout(saveTimer);
        const scheduledAt = perfNow();
        saveTimer = setTimeout(() => {
            saveTimer = null;
            perfRecord('saveStateDebounceDelay', perfNow() - scheduledAt, { projectId: currentProjectId });
            saveState();
        }, 180);
    }

    async function flushPendingSave() {
        flushPendingDeletionTasks();
        flushPendingHistoryInput({ seal: true });
        if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
        if (pendingSavePromise) await pendingSavePromise;
        if (!hasUnsavedChanges) return !saveConflictActive;
        await saveState();
        return !hasUnsavedChanges && !saveConflictActive;
    }

    function discardPendingLocalChanges() {
        cancelPendingDeletionTasks();
        clearPendingHistoryInputTimer();
        if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
        hasUnsavedChanges = false;
        saveConflictActive = false;
        lockBlockedItemKeys.clear();
        setSaveStatusState('saved');
    }

    async function prepareToLeaveCurrentProject() {
        if (!currentProjectId || isShareMode || await flushPendingSave()) return true;
        if (!window.confirm('当前修改尚未保存。退出项目后，这些修改将会丢失。\n\n确定仍要退出吗？')) return false;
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
                const unitId = getShotCardUnitId(card);
                if (!unitNumbers.has(unitId)) unitNumbers.set(unitId, nextShotNumber++);
                card.querySelector('.shot-index').textContent = unitNumbers.get(unitId);
            });
            updateTotalDuration();
            refreshSceneDividerShotCounts();
            placeSceneDividerTriggerAtEnd();
            applyAllSceneDividerStates();
            syncProjectHeaderWidth();
            syncSceneHeaderInputByViewport();
            scheduleSyncShotGroupFrames();
            refreshMultiSelectPanel();
            if (insertedLeadingDivider && !isRestoringState) scheduleSaveState();
        }, () => perfMeta);
    }

    function autoResizeTextarea(textarea) {
        if (!textarea) return;
        textarea.style.height = 'auto';
        textarea.style.height = `${textarea.scrollHeight}px`;
        scheduleSyncShotGroupFrames();
    }

    const isCopyShortcut = (e) => Boolean((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key?.toLowerCase() === 'c');
    const isEditableElement = (elNode) => elNode instanceof Element && (elNode.isContentEditable || Boolean(elNode.closest('input, textarea, [contenteditable="true"]')));
    function hasActiveEditableSelection() {
        const active = document.activeElement;
        if (!isEditableElement(active)) return false;
        if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
            return typeof active.selectionStart === 'number' && typeof active.selectionEnd === 'number' && active.selectionStart !== active.selectionEnd;
        }
        const selection = window.getSelection?.();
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
    const clipboardHasImage = (data) => Array.from(data?.items || []).some((item) => typeof item.type === 'string' && item.type.startsWith('image/'));
    const getHoveredImageSrc = () => {
        const ctx = getActiveHoveredImageUploadContext();
        return ctx?.preview && ctx.preview.style.display !== 'none' ? (ctx.preview.src || '') : '';
    };
    function showClipboardToast(message = '') {
        clipboardToast.textContent = message;
        clipboardToast.classList.add('show');
        if (clipboardToastHideTimer) clearTimeout(clipboardToastHideTimer);
        clipboardToastHideTimer = window.setTimeout(() => { clipboardToast.classList.remove('show'); clipboardToastHideTimer = null; }, 1500);
    }
    const createClientImageId = () => (window.crypto?.randomUUID ? window.crypto.randomUUID() : `image-${Date.now()}-${Math.random().toString(36).slice(2)}`);

    async function applyImageToCard(file, imageContext) {
        if (!file?.type?.startsWith('image/')) return;
        try {
            const hadPrev = Boolean(imageContext.card.dataset.imageId && imageContext.preview.style.display !== 'none' && imageContext.preview.src);
            if (hadPrev) queueCardImagesForRecovery(imageContext.card);
            const compressed = await compressUploadImageToDataUrl(file);
            const imageId = createClientImageId();
            imageRecoveryCache.set(imageId, compressed);
            setCardImageDisplay(imageContext.card, { imageId, imageSrc: compressed, hasImage: true });
            commitEditorChange(hadPrev ? '更换参考图' : '添加参考图');
        } catch (error) {
            console.error('Apply image failed:', error);
            alert('图片处理失败，请重试。');
        }
    }

    function clearImageFromCard(imageContext) {
        queueCardImagesForRecovery(imageContext.card);
        setCardImageDisplay(imageContext.card, { hasImage: false });
        imageContext.fileInput.value = '';
        commitEditorChange('删除参考图');
    }

    const toChineseMoveLabel = (raw = '') => ({ 'Static固定': '三角架', 'Dolly轨道': '轨道', 'Gimbal稳定器': '稳定器', 'HH手持': '手持' }[raw] || raw.replace(/[A-Za-z\s]/g, '').trim() || raw);
    const formatDateYYYYMMDD = (d = new Date()) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const sanitizeFileNameSegment = (v = '') => v.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '').replace(/\s+/g, ' ').trim();
    const buildExportPdfDefaultName = () => `${sanitizeFileNameSegment(projectInput?.value || '') || '未命名项目'}_${formatDateYYYYMMDD()}`;
    function applyExportPdfDocumentTitle() {
        if (previousDocumentTitleBeforePrint === null) previousDocumentTitleBeforePrint = document.title;
        document.title = buildExportPdfDefaultName();
    }
    function restoreDocumentTitleAfterPrint() {
        if (previousDocumentTitleBeforePrint === null) return;
        document.title = previousDocumentTitleBeforePrint;
        previousDocumentTitleBeforePrint = null;
    }

    function createPrintTextBlockFromField(sourceField) {
        const cls = ((sourceField?.className || 'auto-resize-textarea').replace(/\brich-text-input\b/g, '').replace(/\s+/g, ' ').trim()) || 'auto-resize-textarea';
        const printText = el('div', `${cls} print-text-block`);
        if (getEditablePlainText(sourceField).trim()) printText.innerHTML = sourceField?.innerHTML || '';
        return printText;
    }

    function createPrintShotSelectRow(card) {
        const row = el('div', 'shot-select-row shot-select-row-print');
        [['景别', '.shot-size-select'], ['运镜', '.camera-movement-select']].forEach(([labelText, sel], idx) => {
            const field = el('div', 'shot-select-print-field');
            const value = (card.querySelector(sel)?.value || '').trim();
            field.append(el('span', 'shot-select-print-label', `${labelText}：`), el('span', 'shot-select-print-value', value || '—'));
            row.appendChild(field);
            if (idx === 0) row.appendChild(el('span', 'shot-select-divider', '', { 'aria-hidden': 'true' }));
        });
        return row;
    }

    function pauseCollabForPrint() { if (collabClient && !collabPausedForPrint) { collabPausedForPrint = true; try { collabClient.pauseStream(); } catch {} } }
    function resumeCollabAfterPrint() { if (collabClient && collabPausedForPrint) { collabPausedForPrint = false; try { collabClient.resumeStream(); } catch {} } }

    const placeGridNode = (node, col, row) => { node.style.gridColumn = String(col); node.style.gridRow = String(row); return node; };

    function appendPrintShotGroupConnectors(grid, entries, columnCount = 5) {
        for (let i = 1; i < entries.length; i += 1) {
            const prev = entries[i - 1], curr = entries[i], shotUnitId = isShotCardGrouped(curr.card) ? getShotCardUnitId(curr.card) : '';
            if (!shotUnitId || shotUnitId !== getShotCardUnitId(prev.card) || curr.slotIndex !== prev.slotIndex + 1 || Math.floor(curr.slotIndex / columnCount) !== Math.floor(prev.slotIndex / columnCount)) continue;
            grid.appendChild(placeGridNode(el('div', 'print-shot-group-connector', '', { 'data-shot-unit-id': shotUnitId, 'aria-hidden': 'true' }), (prev.slotIndex % columnCount) * 2 + 3, Math.floor(prev.slotIndex / columnCount) + 1));
        }
    }
    const appendPrintWrapBand = (grid, shotUnitId, gridColumn, gridRow) => grid.appendChild(placeGridNode(el('div', 'print-shot-group-connector print-shot-group-wrap-band', '', { 'data-shot-unit-id': shotUnitId, 'aria-hidden': 'true' }), gridColumn, gridRow));
    function appendPrintShotGroupWrapBands(grid, entries, columnCount = 5, continuation = null) {
        for (let i = 1; i < entries.length; i += 1) {
            const prev = entries[i - 1], curr = entries[i], shotUnitId = isShotCardGrouped(curr.card) ? getShotCardUnitId(curr.card) : '';
            if (!shotUnitId || shotUnitId !== getShotCardUnitId(prev.card) || curr.slotIndex !== prev.slotIndex + 1) continue;
            const prevRow = Math.floor(prev.slotIndex / columnCount), currRow = Math.floor(curr.slotIndex / columnCount);
            if (currRow !== prevRow + 1) continue;
            appendPrintWrapBand(grid, shotUnitId, (prev.slotIndex % columnCount) * 2 + 3, prevRow + 1);
            appendPrintWrapBand(grid, shotUnitId, 1, currRow + 1);
        }
        if (!continuation || entries.length === 0) return;
        const last = entries[entries.length - 1], first = entries[0];
        if (continuation.continuesOnNext && isShotCardGrouped(last.card)) appendPrintWrapBand(grid, getShotCardUnitId(last.card), (last.slotIndex % columnCount) * 2 + 3, Math.floor(last.slotIndex / columnCount) + 1);
        if (continuation.continuesFromPrevious && isShotCardGrouped(first.card)) appendPrintWrapBand(grid, getShotCardUnitId(first.card), 1, Math.floor(first.slotIndex / columnCount) + 1);
    }
    function appendPrintShotGroupFrames(grid, entries, printCards, columnCount = 5) {
        const segments = [];
        let cur = null;
        entries.forEach(({ card, slotIndex }, entryIndex) => {
            const shotUnitId = isShotCardGrouped(card) ? getShotCardUnitId(card) : '', row = Math.floor(slotIndex / columnCount);
            if (shotUnitId && cur && cur.shotUnitId === shotUnitId && cur.row === row && slotIndex === cur.lastSlotIndex + 1) {
                cur.lastSlotIndex = slotIndex; cur.lastEntryIndex = entryIndex; return;
            }
            cur = shotUnitId ? { shotUnitId, row, firstSlotIndex: slotIndex, lastSlotIndex: slotIndex, firstEntryIndex: entryIndex, lastEntryIndex: entryIndex } : null;
            if (cur) segments.push(cur);
        });
        segments.forEach((seg) => {
            printCards[seg.firstEntryIndex]?.classList.add('is-print-run-start');
            printCards[seg.lastEntryIndex]?.classList.add('is-print-run-end');
            grid.appendChild(placeGridNode(el('div', 'print-shot-group-frame', '', { 'data-shot-unit-id': seg.shotUnitId, 'aria-hidden': 'true' }), `${(seg.firstSlotIndex % columnCount) * 2 + 2} / ${(seg.lastSlotIndex % columnCount) * 2 + 3}`, seg.row + 1));
        });
    }
    function paginatePrintCards(cards, columnCount = 5, rowCount = 2) {
        const pageCapacity = columnCount * rowCount, pages = [];
        let pageEntries = [], nextSlot = 0;
        const flushPage = () => { if (pageEntries.length > 0) { pages.push(pageEntries); pageEntries = []; } nextSlot = 0; };
        cards.forEach((card) => { if (nextSlot >= pageCapacity) flushPage(); pageEntries.push({ card, slotIndex: nextSlot++ }); });
        flushPage();
        return pages;
    }

    function createPrintCard(card, printIndex, options = {}) {
        const { isUnitFirst = true, imageUrlMap = null } = options;
        const cardClone = el('article', isShotCardGrouped(card) ? 'shot-card shot-grouped' : 'shot-card', '', { 'data-shot-unit-id': getShotCardUnitId(card) });
        const sourceHeader = card.querySelector('.shot-header');
        const header = el('header', sourceHeader?.classList.contains('light-scene-header') ? 'shot-header light-scene-header' : 'shot-header');
        if (sourceHeader?.style.backgroundColor) header.style.backgroundColor = sourceHeader.style.backgroundColor;
        const headerLeft = el('div', 'header-left-actions');
        if (isUnitFirst) {
            const shotNumber = el('div', 'shot-number');
            shotNumber.innerHTML = `SHOT #<span class="shot-index">${card.querySelector('.shot-index')?.textContent?.trim() || String(printIndex)}</span>`;
            headerLeft.appendChild(shotNumber);
        }
        header.appendChild(headerLeft);
        const timeRange = (card.querySelector('.shot-time-input')?.value || '').trim();
        if (isUnitFirst && /\d/.test(timeRange)) {
            const hc = el('div', 'header-center-actions');
            hc.appendChild(el('span', 'shot-time-print-value', `${timeRange}s`, { 'aria-label': `镜头时长 ${timeRange} 秒` }));
            header.appendChild(hc);
        }
        const headerRight = el('div', 'header-right-actions');
        if (isUnitFirst) {
            const vfxInput = el('input', '', '', { type: 'checkbox' });
            vfxInput.checked = Boolean(card.querySelector('.vfx-checkbox input[type="checkbox"]')?.checked);
            const vfxLabel = el('label', 'vfx-checkbox'), shotVfx = el('div', 'shot-vfx');
            vfxLabel.append(vfxInput, el('span', 'vfx-circle'), document.createTextNode('VFX'));
            shotVfx.appendChild(vfxLabel);
            headerRight.appendChild(shotVfx);
        }
        header.appendChild(headerRight);
        const imageContainer = el('div', 'shot-image-container'), sourcePreview = card.querySelector('.shot-image-preview');
        if (sourcePreview && sourcePreview.style.display !== 'none' && sourcePreview.src) {
            imageContainer.classList.add('has-image');
            const preview = el('img', 'shot-image-preview', '', { alt: sourcePreview.alt || 'Shot Preview' });
            preview.src = (imageUrlMap?.get?.(sourcePreview.currentSrc || sourcePreview.src || '')) || sourcePreview.src;
            preview.decoding = 'sync'; preview.loading = 'eager'; preview.style.display = 'block';
            imageContainer.appendChild(preview);
        }
        const moveRow = el('div', 'shot-camera-move'), groupName = `print-camera-move-${printIndex}`;
        card.querySelectorAll('.shot-camera-move .radio-label').forEach((srcLabel) => {
            const srcRadio = srcLabel.querySelector('input[type="radio"]'), radio = el('input', '', '', { type: 'radio', name: groupName, value: srcRadio?.value || '' });
            radio.checked = Boolean(srcRadio?.checked);
            const label = el('label', 'radio-label');
            label.append(radio, el('span', 'radio-custom'), el('span', 'radio-label-text', toChineseMoveLabel(radio.value)));
            moveRow.appendChild(label);
        });
        const details = el('div', 'shot-details');
        details.append(createPrintShotSelectRow(card), el('div', 'divider'), createPrintTextBlockFromField(card.querySelector('.text-action')), el('div', 'divider'), createPrintTextBlockFromField(card.querySelector('.text-dialogue')));
        cardClone.append(header, imageContainer, moveRow, details);
        return cardClone;
    }

    function createPrintHeader(sceneLabel = '') {
        const header = el('header', 'project-header print-project-header');
        header.appendChild(el('div', 'project-total-duration', projectTotalDuration ? projectTotalDuration.textContent : ''));
        const makeGroup = (labelText, valueText) => {
            const g = el('div', 'header-group flex-1');
            g.append(el('span', 'header-label', labelText), el('div', 'header-input print-header-value', valueText));
            return g;
        };
        header.append(makeGroup('PROJECT 项目', projectInput ? projectInput.value : ''), makeGroup('SCENE 场景', sceneLabel || (sceneInput ? sceneInput.value : '')));
        return header;
    }
    function createPrintPage(entries, startIndex, sceneLabel = '', continuation = null, options = {}) {
        const { imageUrlMap = null, firstCardByUnitId = null } = options, page = el('section', 'print-page'), pageContent = el('div', 'print-page-content');
        pageContent.appendChild(createPrintHeader(sceneLabel));
        const grid = el('div', 'storyboard-grid print-grid'), cols = 5, unitFirstMap = firstCardByUnitId instanceof Map ? firstCardByUnitId : new Map();
        const printCards = entries.map(({ card, slotIndex }, offset) => {
            const isUnitFirst = !isShotCardGrouped(card) || unitFirstMap.get(getShotCardUnitId(card)) === card;
            const printCard = placeGridNode(createPrintCard(card, startIndex + offset + 1, { isUnitFirst, imageUrlMap }), (slotIndex % cols) * 2 + 2, Math.floor(slotIndex / cols) + 1);
            grid.appendChild(printCard);
            return printCard;
        });
        appendPrintShotGroupConnectors(grid, entries, cols); appendPrintShotGroupWrapBands(grid, entries, cols, continuation); appendPrintShotGroupFrames(grid, entries, printCards, cols);
        pageContent.appendChild(grid); page.appendChild(pageContent);
        return page;
    }
    function buildPrintLayout(imageUrlMap = null) {
        printPages.innerHTML = '';
        if (aspectRatioSelect?.value) printPages.dataset.printAspect = aspectRatioSelect.value;
        else delete printPages.dataset.printAspect;
        if (!appContainer.querySelector('.project-header')) return;
        const firstCardByUnitId = new Map();
        storyboardGrid.querySelectorAll('.shot-card').forEach((card) => {
            const unitId = getShotCardUnitId(card);
            if (unitId && !firstCardByUnitId.has(unitId)) firstCardByUnitId.set(unitId, card);
        });
        const pageOptions = { imageUrlMap, firstCardByUnitId }, sceneSegments = getSceneSegments(), pagesFragment = document.createDocumentFragment();
        const groupsToPrint = sceneSegments.map((seg) => ({ sceneLabel: getSceneSegmentDisplayLabel(seg), cards: seg.cards.filter((item) => item?.classList?.contains('shot-card')) })).filter((seg) => seg.cards.length > 0);
        if (groupsToPrint.length === 0) pagesFragment.appendChild(createPrintPage([], 0, getSceneSegmentDisplayLabel(sceneSegments[0]), null, pageOptions));
        else {
            let printedCount = 0;
            const isSameUnit = (l, r) => Boolean(l && r) && isShotCardGrouped(r) && getShotCardUnitId(l) === getShotCardUnitId(r);
            groupsToPrint.forEach((group) => {
                const pages = paginatePrintCards(group.cards, 5, 2);
                pages.forEach((entries, idx) => {
                    const prev = pages[idx - 1] || [], next = pages[idx + 1] || [];
                    pagesFragment.appendChild(createPrintPage(entries, printedCount, group.sceneLabel, {
                        continuesFromPrevious: isSameUnit(prev[prev.length - 1]?.card, entries[0]?.card),
                        continuesOnNext: isSameUnit(entries[entries.length - 1]?.card, next[0]?.card)
                    }, pageOptions));
                    printedCount += entries.length;
                });
            });
        }
        printPages.appendChild(pagesFragment);
        isPrintLayoutReady = true;
    }
    function clearPrintLayout() {
        printPages.innerHTML = ''; delete printPages.dataset.printAspect; isPrintLayoutReady = false;
        if (typeof activePrintBlobRevoker === 'function') { try { activePrintBlobRevoker(); } catch {} }
        activePrintBlobRevoker = null;
    }

    const collabClientId = PROJECT_PRESENCE_ID, cardReleaseTimers = new Map();
    const formatUpdatedTime = (value) => (value ? `最近修改 ${value}` : '');
    const formatProjectDate = (value) => {
        const match = String(value ?? '').match(/^\d{4}-\d{2}-\d{2}/);
        return match ? match[0] : '';
    };
    const formatProjectShotCount = (count) => {
        const n = Math.max(0, Math.trunc(Number(count) || 0));
        return `${n} ${n === 1 ? 'SHOT' : 'SHOTS'}`;
    };
    function loadPinnedProjectIds() {
        try {
            const parsed = JSON.parse(localStorage.getItem(PINNED_PROJECTS_KEY) || '[]');
            return Array.isArray(parsed) ? [...new Set(parsed.map(Number).filter((id) => Number.isInteger(id) && id > 0))] : [];
        } catch { return []; }
    }
    const persistPinnedProjectIds = () => { try { localStorage.setItem(PINNED_PROJECTS_KEY, JSON.stringify(pinnedProjectIds)); } catch (err) { console.warn('Persist pinned projects failed:', err); } };
    const isProjectPinned = (projectId) => Number.isInteger(Number(projectId)) && pinnedProjectIds.includes(Number(projectId));
    function sortProjectsByPinned(projects) {
        const pinnedMap = new Map(), unpinned = [];
        projects.forEach((p) => (isProjectPinned(p.id) ? pinnedMap.set(Number(p.id), p) : unpinned.push(p)));
        return [...pinnedProjectIds.map((id) => pinnedMap.get(id)).filter(Boolean), ...unpinned];
    }
    function updatePinButtonState(pinBtn, pinned) {
        if (!pinBtn) return;
        const label = pinned ? '取消置顶' : '置顶项目';
        pinBtn.title = label; pinBtn.setAttribute('aria-label', label); pinBtn.setAttribute('aria-pressed', String(Boolean(pinned)));
    }
    function removeProjectPin(projectId) {
        const id = Number(projectId), next = Number.isInteger(id) && id > 0 ? pinnedProjectIds.filter((item) => item !== id) : pinnedProjectIds;
        if (next.length !== pinnedProjectIds.length) { pinnedProjectIds = next; persistPinnedProjectIds(); }
    }
    function toggleProjectPin(projectId) {
        const id = Number(projectId);
        if (!Number.isInteger(id) || id <= 0) return;
        const idx = pinnedProjectIds.indexOf(id);
        if (idx >= 0) pinnedProjectIds.splice(idx, 1); else pinnedProjectIds.unshift(id);
        persistPinnedProjectIds(); projectsCache = sortProjectsByPinned(projectsCache); renderProjects();
    }
    async function deleteProject(projectId, projectName) {
        if (!window.confirm(`确认删除“${(projectName || '该项目').trim()}”？此操作不可恢复。`)) return;
        try {
            await apiRequest(`/api/projects/${projectId}`, { method: 'DELETE' });
            removeProjectPin(projectId);
            if (currentProjectId === projectId) currentProjectId = null;
            await refreshProjects();
        } catch (err) { console.error('Delete project failed:', err); alert('删除项目失败，请稍后重试。'); }
    }
    async function duplicateProject(projectId) {
        try {
            const source = await apiRequest(`/api/projects/${projectId}`);
            const name = `${(source?.name || '未命名项目').toString().trim() || '未命名项目'} 副本`;
            await apiRequest('/api/projects', { method: 'POST', body: JSON.stringify({ name, sourceProjectId: projectId }) });
            await refreshProjects();
        } catch (err) { console.error('Duplicate project failed:', err); alert('复制项目失败，请稍后重试。'); }
    }
    async function renameProject(projectId, nextName) {
        try {
            const res = await apiRequest(`/api/projects/${projectId}/ops`, { method: 'PATCH', body: JSON.stringify({ clientId: collabClientId, ops: [{ type: 'update-meta', name: nextName }] }) });
            const cached = projectsCache.find((item) => Number(item.id) === Number(projectId));
            if (cached) {
                cached.name = res?.project?.name || nextName;
                if (res?.updatedAt) cached.updatedAt = res.updatedAt;
                if (res?.version !== undefined) cached.version = res.version;
            }
            return true;
        } catch (err) {
            console.error('Rename project failed:', err);
            alert(err.status === 423 ? '项目正在由其他用户编辑，暂时不能重命名。' : (err.message || '修改项目名称失败。'));
            return false;
        }
    }

    function startInlineProjectRename(project, titleElement) {
        if (!titleElement || titleElement.dataset.editing === 'true') return;
        const originalName = (project?.name || titleElement.textContent || '未命名项目').toString().trim() || '未命名项目';
        let finalized = false;
        const finish = async (commit) => {
            if (finalized) return;
            finalized = true;
            const nextName = commit ? (titleElement.textContent || '').replace(/\s+/g, ' ').trim() : '';
            titleElement.dataset.editing = 'false';
            ['contenteditable', 'role', 'aria-label'].forEach((a) => titleElement.removeAttribute(a));
            titleElement.removeEventListener('blur', onBlur);
            titleElement.removeEventListener('keydown', onKeyDown);
            if (!commit || !nextName || nextName === originalName || !(await renameProject(project.id, nextName))) {
                titleElement.textContent = originalName;
                return;
            }
            project.name = nextName;
            titleElement.textContent = nextName;
            await refreshProjects();
        };
        const onBlur = () => { void finish(true); };
        const onKeyDown = (e) => { if (e.key === 'Enter') { e.preventDefault(); titleElement.blur(); } else if (e.key === 'Escape') { e.preventDefault(); void finish(false); } };
        titleElement.dataset.editing = 'true';
        Object.entries({ contenteditable: 'true', role: 'textbox', 'aria-label': '项目名称' }).forEach(([k, v]) => titleElement.setAttribute(k, v));
        titleElement.focus();
        titleElement.addEventListener('blur', onBlur);
        titleElement.addEventListener('keydown', onKeyDown);
        const sel = window.getSelection?.();
        if (sel) { const r = document.createRange(); r.selectNodeContents(titleElement); sel.removeAllRanges(); sel.addRange(r); }
    }

    function applyAdminGroupCollapsed(section, btn, groupKey, nextCollapsed, persist = true) {
        section.classList.toggle('is-collapsed', nextCollapsed);
        btn.setAttribute('aria-expanded', String(!nextCollapsed));
        btn.setAttribute('aria-label', nextCollapsed ? '展开项目' : '折叠项目');
        btn.textContent = nextCollapsed ? '▸' : '▾';
        if (!persist) return;
        const groups = loadCollapsedAdminGroups();
        if (nextCollapsed) groups[groupKey] = true; else delete groups[groupKey];
        saveCollapsedAdminGroups(groups);
    }

    const openProjectSafely = (id) => openProject(id).catch((err) => { console.error('Open project failed:', err); alert('打开项目失败。'); });

    projectsGrid?.addEventListener('click', async (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (target.closest('#create-project-btn')) {
            try { const created = await apiRequest('/api/projects', { method: 'POST' }); await refreshProjects(); await openProject(created.id); }
            catch (err) { console.error('Create project failed:', err); alert('创建项目失败，请检查服务是否已启动。'); }
            return;
        }
        const collapseBtn = target.closest('.account-project-collapse-btn');
        if (collapseBtn) {
            const section = collapseBtn.closest('.account-project-group');
            if (section) applyAdminGroupCollapsed(section, collapseBtn, section.dataset.groupKey || '', !section.classList.contains('is-collapsed'));
            return;
        }
        const card = target.closest('.project-card'), project = card ? projectsCache.find((item) => String(item.id) === card.dataset.projectId) : null;
        if (!project) return;
        if (target.closest('.project-delete-btn')) { event.preventDefault(); event.stopPropagation(); deleteProject(project.id, project.name); }
        else if (target.closest('.project-duplicate-btn')) { event.preventDefault(); event.stopPropagation(); duplicateProject(project.id); }
        else if (target.closest('.project-pin-btn')) { event.preventDefault(); event.stopPropagation(); toggleProjectPin(project.id); }
        else if (target.closest('.project-card-title')) {
            const titleEl = target.closest('.project-card-title');
            if (titleEl.dataset.editing === 'true') return;
            event.preventDefault(); event.stopPropagation();
            if (isMobileView) openProjectSafely(project.id);
            else if (project.capabilities?.canEdit) startInlineProjectRename(project, titleEl);
        } else if (target.closest('.project-card-cover, .project-card-clap, .project-card-footer')) openProjectSafely(project.id);
        else if (target.closest('.project-card-body')) openProjectSafely(project.id);
    });

    function renderProjects() {
        projectsGrid.innerHTML = '';
        const isAdminHome = Boolean(appUser?.isAdmin);
        projectsGrid.classList.toggle('is-admin-grouped', isAdminHome);
        const buildNewCard = () => {
            const card = el('article', 'new-project-card');
            const btn = el('button', 'new-project-btn', '', { type: 'button', id: 'create-project-btn', 'aria-label': '创建新项目' });
            const clap = el('span', 'new-project-clap', '', { 'aria-hidden': 'true' });
            const hinge = el('span', 'new-project-clap-hinge');
            hinge.innerHTML = '<svg viewBox="0 0 22 22" width="22" height="22" fill="none" aria-hidden="true"><path d="M10 0L22 22" stroke="currentColor" stroke-width="1.4" stroke-dasharray="3 2.5" /><line x1="16" y1="11" x2="22" y2="11" stroke="currentColor" stroke-width="1.4" stroke-dasharray="3 2.5" /><circle cx="5.5" cy="6.5" r="1.6" stroke="currentColor" stroke-width="1.3" /><circle cx="5.5" cy="16" r="1.6" stroke="currentColor" stroke-width="1.3" /><circle cx="13" cy="16" r="1.6" stroke="currentColor" stroke-width="1.3" /></svg>';
            const stripes = el('span', 'new-project-clap-stripes');
            stripes.innerHTML = '<svg viewBox="0 0 198 22" preserveAspectRatio="none" fill="none" aria-hidden="true"><line x1="0" y1="11" x2="198" y2="11" stroke="currentColor" stroke-width="1.3" stroke-dasharray="3.5 3" vector-effect="non-scaling-stroke" /><path d="M10 0L16 11L10 22M34 0L40 11L34 22M58 0L64 11L58 22M82 0L88 11L82 22M106 0L112 11L106 22M130 0L136 11L130 22M154 0L160 11L154 22M178 0L184 11L178 22" stroke="currentColor" stroke-width="1.3" stroke-dasharray="3 2.5" vector-effect="non-scaling-stroke" /></svg>';
            clap.append(hinge, stripes);
            const stage = el('span', 'new-project-stage', '', { 'aria-hidden': 'true' });
            stage.append(el('span', 'new-project-plus', '+'));
            btn.append(clap, stage, el('span', 'new-project-title', '创建新项目'));
            card.append(btn);
            return card;
        };
        const buildCard = (project) => {
            const frag = projectCardTemplate.content.cloneNode(true), card = frag.querySelector('.project-card');
            const coverInner = frag.querySelector('.project-card-cover-inner'), title = frag.querySelector('.project-card-title');
            const cover = frag.querySelector('.project-card-cover');
            const updatedEl = frag.querySelector('.project-card-updated');
            const pinned = isProjectPinned(project.id), accessRole = String(project.accessRole || '').toLowerCase();
            card.dataset.projectId = String(project.id);
            if (accessRole) card.dataset.accessRole = accessRole;
            card.classList.toggle('pinned', pinned);
            card.classList.toggle('no-preview', !project.previewImage);
            if (project.previewImage && coverInner) coverInner.style.backgroundImage = `url(${project.previewImage})`;
            if (cover) cover.setAttribute('aria-label', `打开项目 ${project.name || '未命名项目'}`);
            title.textContent = project.name || '未命名项目';
            if (!project.capabilities?.canEdit) title.classList.add('is-readonly');
            const dateValueEl = frag.querySelector('.project-card-date-value');
            if (dateValueEl) dateValueEl.textContent = formatProjectDate(project.updatedAt) || '—';
            if (updatedEl) updatedEl.title = formatUpdatedTime(project.updatedAt);
            const shotsEl = frag.querySelector('.project-card-shots');
            if (shotsEl) shotsEl.textContent = formatProjectShotCount(project.shotCount);
            updatePinButtonState(frag.querySelector('.project-pin-btn'), pinned);
            frag.querySelector('.project-delete-btn')?.classList.toggle('hidden', !project.capabilities?.canDelete);
            frag.querySelector('.project-duplicate-btn')?.classList.toggle('hidden', !project.capabilities?.canDuplicate);
            return frag;
        };
        if (!isAdminHome) { projectsCache.forEach((p) => projectsGrid.appendChild(buildCard(p))); projectsGrid.appendChild(buildNewCard()); return; }

        const currentOwner = { id: appUser.id, username: appUser.username, displayName: appUser.displayName || appUser.username };
        const groupsByOwner = new Map([[String(currentOwner.id), { owner: currentOwner, projects: [] }]]);
        projectsCache.forEach((p) => {
            const owner = p.owner || currentOwner, key = String(owner.id ?? owner.username);
            if (!groupsByOwner.has(key)) groupsByOwner.set(key, { owner, projects: [] });
            groupsByOwner.get(key).projects.push(p);
        });
        const collapsedGroups = loadCollapsedAdminGroups();
        const groups = Array.from(groupsByOwner.values()).sort((a, b) => {
            const aSelf = Number(a.owner.id) === Number(appUser.id);
            if (aSelf !== (Number(b.owner.id) === Number(appUser.id))) return aSelf ? -1 : 1;
            return String(a.owner.displayName || a.owner.username).localeCompare(String(b.owner.displayName || b.owner.username), 'zh-Hans-CN');
        });
        groups.forEach(({ owner, projects }) => {
            const groupKey = String(owner.id ?? owner.username), section = el('section', 'account-project-group', '', { 'data-group-key': groupKey });
            const divider = el('header', 'account-project-divider');
            const collapseBtn = el('button', 'scene-divider-toggle-btn account-project-collapse-btn', '▾', { type: 'button', 'aria-label': '折叠项目', 'aria-expanded': 'true' });
            const labelBox = el('div', 'account-project-divider-label');
            labelBox.append(
                el('span', 'account-project-online-dot', '', { 'aria-hidden': 'true', 'data-user-id': String(owner.id), title: '当前未打开项目' }),
                el('strong', 'account-project-owner', owner.displayName || owner.username),
                el('span', 'account-project-meta', `@${owner.username} · ${projects.length} 个项目`)
            );
            divider.append(collapseBtn, el('span', 'account-project-divider-line', '', { 'aria-hidden': 'true' }), labelBox, el('span', 'account-project-divider-line', '', { 'aria-hidden': 'true' }));
            const grid = el('div', 'account-project-grid');
            projects.forEach((p) => grid.appendChild(buildCard(p)));
            if (Number(owner.id) === Number(appUser.id)) grid.appendChild(buildNewCard());
            applyAdminGroupCollapsed(section, collapseBtn, groupKey, Boolean(collapsedGroups[groupKey]), false);
            section.append(divider, grid);
            projectsGrid.appendChild(section);
        });
    }

    async function refreshAdminPresence() {
        if (!appUser?.isAdmin || adminPresenceRefreshPromise) return adminPresenceRefreshPromise;
        adminPresenceRefreshPromise = (async () => {
            try {
                const payload = await apiRequest('/api/admin/project-presence');
                const activeIds = new Set((payload?.userIds || []).map(String));
                projectsGrid.querySelectorAll('.account-project-online-dot[data-user-id]').forEach((dot) => {
                    const on = activeIds.has(dot.dataset.userId);
                    dot.classList.toggle('is-online', on);
                    dot.title = on ? '已打开项目' : '当前未打开项目';
                });
            } catch (err) { console.warn('Refresh project presence failed:', err); }
        })();
        try { return await adminPresenceRefreshPromise; } finally { adminPresenceRefreshPromise = null; }
    }

    async function refreshProjects() {
        const perfMeta = { sort: projectSortSelect.value, searchLength: projectSearchInput.value.trim().length, projectCount: 0 };
        const params = new URLSearchParams({ sort: projectSortSelect.value });
        const keyword = projectSearchInput.value.trim();
        if (keyword) params.set('search', keyword);
        await perfMeasureAsync('refreshProjects', async () => {
            try {
                const projects = await apiRequest(`/api/projects?${params.toString()}`);
                perfMeta.projectCount = Array.isArray(projects) ? projects.length : 0;
                projectsCache = sortProjectsByPinned(projects);
                renderProjects();
                await refreshAdminPresence();
            } catch (err) {
                console.error('Load project list failed:', err);
                projectsGrid.innerHTML = '<p style="color:#ef4444;font-size:1rem;">项目列表加载失败，请检查服务端是否已正常启动。</p>';
            }
        }, () => perfMeta);
    }

    function renderEditorSnapshot(snapshot, options = {}) {
        const { seedEmptyProject = false } = options;
        setMultiSelectMode(false);
        isRestoringState = true;
        try {
            if (projectInput) projectInput.value = snapshot?.name || '';
            if (sceneInput) sceneInput.value = snapshot?.scene || '';
            const targetAspect = snapshot?.aspectRatio || '16/9';
            aspectRatioSelect.value = Array.from(aspectRatioSelect.options).some((o) => o.value === targetAspect) ? targetAspect : '16/9';
            document.documentElement.style.setProperty('--shot-aspect', aspectRatioSelect.value);
            hoveredImageUploadContext = null; storyboardGrid.innerHTML = ''; sceneDividerTriggerEl = null; cardInsertLayer = null; shotCount = 0;
            const shots = Array.isArray(snapshot?.shots) ? snapshot.shots : [];
            if (shots.length === 0 && seedEmptyProject) { for (let i = 0; i < DEFAULT_NEW_PROJECT_SHOT_COUNT; i += 1) addShot(false); }
            else shots.forEach((s) => (isSceneDividerShot(s) ? addSceneDivider({ animate: false, shouldSave: false, dividerData: s }) : addShot(false, s)));
            updateShotNumbers();
        } finally { isRestoringState = false; applyEditorAccess(); }
    }

    function applyProjectToEditor(project) {
        const perfStartedAt = perfNow(), perfMeta = { projectId: project?.id || null, incomingShots: Array.isArray(project?.shots) ? project.shots.length : 0, renderedCards: 0, renderedDividers: 0 };
        resetProjectHistoryState();
        currentProject = project; currentProjectId = project.id; currentProjectVersion = project.version;
        currentRundown = project.rundown || { version: 1, days: [] }; currentCapabilities = project.capabilities || {};
        sessionStorage.setItem(PROJECT_STORAGE_KEY, String(project.id));
        syncKnownServerImageIds(project.shots);
        renderEditorSnapshot(project, { seedEmptyProject: true });
        hasUnsavedChanges = false; setSaveStatusState('saved');
        projectHistory.reset(buildHistorySnapshot()); updateHistoryButtons();
        if (perfState.enabled) { perfMeta.renderedCards = storyboardGrid.querySelectorAll('.shot-card').length; perfMeta.renderedDividers = storyboardGrid.querySelectorAll('.scene-divider').length; }
        perfRecord('applyProjectToEditor', perfNow() - perfStartedAt, perfMeta);
    }

    // =========================================================
    // 多人协同：SSE / 单卡占位锁 / 增量刷新
    // =========================================================

    function normalizeSnapshotShot(shot) {
        if (!shot || typeof shot !== 'object') return shot;
        const str = (v) => (typeof v === 'string' ? v : '');
        if (isSceneDividerShot(shot)) return { type: 'scene-divider', label: str(shot.label), collapsed: Boolean(shot.collapsed), cardId: normalizeCardId(shot.cardId) };
        return {
            shotUnitId: str(shot.shotUnitId), cardId: normalizeCardId(shot.cardId), headerColor: str(shot.headerColor) || DEFAULT_SCENE_HEADER_COLOR,
            vfx: Boolean(shot.vfx), timeRange: str(shot.timeRange), move: str(shot.move) || 'Static固定', action: str(shot.action),
            shotSize: str(shot.shotSize), cameraMovement: str(shot.cameraMovement), camera: str(shot.camera), dialogue: str(shot.dialogue),
            actionHtml: str(shot.actionHtml), cameraHtml: str(shot.cameraHtml), dialogueHtml: str(shot.dialogueHtml),
            imageId: str(shot.imageId), imageSrc: str(shot.imageSrc), hasImage: Boolean(shot.hasImage)
        };
    }

    function cloneSnapshot(project) {
        let rundown;
        try { rundown = project?.rundown ? JSON.parse(JSON.stringify(project.rundown)) : { version: 1, days: [] }; } catch { rundown = { version: 1, days: [] }; }
        return { name: project?.name || '', scene: project?.scene || '', aspectRatio: project?.aspectRatio || '16/9', shots: Array.isArray(project?.shots) ? project.shots.map(normalizeSnapshotShot) : [], rundown };
    }

    function ensureCollabClient() {
        if (collabClient) return collabClient;
        return (collabClient = createCollabClient({
            apiRequest, clientId: collabClientId, mode: 'delta', onInit: handleCollabInit,
            onCollaborators: handleCollaborators, onLocks: handleLocks, onProjectUpdated: applyRemoteProjectUpdate, onConnectionStateChange: handleCollabConnectionState
        }));
    }

    function teardownCollab() {
        for (const t of cardReleaseTimers.values()) clearTimeout(t);
        cardReleaseTimers.clear();
        if (metaReleaseTimer) { clearTimeout(metaReleaseTimer); metaReleaseTimer = null; }
        activeLockItemKey = ''; orderLockHeld = false; rundownLockHeld = false;
        if (collabClient) { try { collabClient.disconnect(); } catch {} }
        remoteItemLocks = new Map(); activeCollaborators = []; currentProjectItemLocks = [];
        collabConnectionState = 'idle'; lastSyncedSnapshot = null; offlineDraftPending = false; collabPausedForPrint = false;
        lockBlockedItemKeys.clear();
    }

    function rebuildRemoteItemLocks() {
        remoteItemLocks = new Map();
        (currentProjectItemLocks || []).forEach((lock) => { if (lock?.itemKey && (!lock.clientId || lock.clientId !== collabClientId)) remoteItemLocks.set(lock.itemKey, lock); });
    }

    async function resyncProjectFromServer(projectId) {
        if (!projectId || isShareMode) return;
        try {
            const fresh = await apiRequest(`/api/projects/${projectId}?clientId=${encodeURIComponent(collabClientId)}`);
            if (fresh && Number(currentProjectId) === Number(projectId)) applyRemoteProjectUpdate({ project: fresh, version: fresh.version, actorClientId: '' });
        } catch (err) { console.warn('Resync project failed:', err); }
    }

    function handleCollabInit(data) {
        if (Array.isArray(data?.collaborators)) activeCollaborators = data.collaborators;
        if (Array.isArray(data?.itemLocks)) { currentProjectItemLocks = data.itemLocks; rebuildRemoteItemLocks(); }
        applyRemoteItemLocksToDom();
        renderCollabStatusBanner();
        const localVersion = Number.isInteger(currentProjectVersion) ? currentProjectVersion : (currentProject?.version ?? 0);
        if (Number.isInteger(data?.version) && currentProjectId && data.version > localVersion) resyncProjectFromServer(currentProjectId);
    }

    function handleCollaborators(list) { activeCollaborators = Array.isArray(list) ? list : []; renderCollabStatusBanner(); }

    function handleLocks(list) {
        currentProjectItemLocks = Array.isArray(list) ? list : [];
        rebuildRemoteItemLocks(); applyRemoteItemLocksToDom();
        Array.from(lockBlockedItemKeys).forEach((k) => { if (!remoteItemLocks.has(k)) lockBlockedItemKeys.delete(k); });
        renderCollabStatusBanner();
        if (lockBlockedItemKeys.size === 0 && hasUnsavedChanges && !saveConflictActive && !editorReadOnly) scheduleSaveState();
    }

    function handleCollabConnectionState(state, info = {}) {
        collabConnectionState = state;
        if (state === 'connected') {
            offlineDraftPending = Boolean(currentCapabilities.canEdit && loadOfflineOpsDraft(currentProjectId));
            if (info?.canResubmitDraft) resubmitOfflineDraft();
        }
        renderCollabStatusBanner();
    }

    async function resubmitOfflineDraft() {
        if (!currentProjectId || isShareMode || !currentCapabilities.canEdit) return;
        const projectId = currentProjectId, draft = loadOfflineOpsDraft(projectId);
        if (!draft?.length) { offlineDraftPending = false; return; }
        if (hasUnsavedChanges && lastSyncedSnapshot) { offlineDraftPending = false; scheduleSaveState(); return; }
        try {
            const result = await ensureCollabClient().sendOps(projectId, draft);
            if (currentProjectId !== projectId) return;
            clearOfflineOpsDraft(projectId); offlineDraftPending = false;
            if (Number.isInteger(result?.version)) currentProjectVersion = result.version;
            if (result?.project) {
                currentProject = result.project; syncKnownServerImageIds(result.project.shots); lastSyncedSnapshot = cloneSnapshot(result.project);
                if (!hasUnsavedChanges) { applyProjectToEditor(result.project); switchToEditor({ syncHistory: false }); }
            }
            setSaveStatusState('saved'); renderCollabStatusBanner();
        } catch { offlineDraftPending = true; saveOfflineOpsDraft(projectId, draft); renderCollabStatusBanner(); }
    }

    const createSaveStatusIndicator = () => (saveStatusElement = createBannerStatusBadge('', '已保存'));

    function createCollabPopover(members) {
        const list = Array.isArray(members) ? members : [], popover = el('div', 'edit-lock-collab-popover', '', { role: 'tooltip' });
        popover.appendChild(el('div', 'edit-lock-collab-popover-title', list.length === 1 ? '当前编辑者' : `在线协作者（${list.length}）`));
        const ul = el('ul', 'edit-lock-collab-popover-list'), currentUserId = Number(accessContext?.user?.id);
        list.forEach((m) => {
            const li = el('li', 'edit-lock-collab-popover-item'), name = m.displayName || m.username || '';
            li.append(createAvatarElement({ name, username: m.username || '', avatarUrl: m.avatarUrl || '', className: 'edit-lock-popover-avatar' }), el('span', 'edit-lock-popover-name', name));
            if (m.userId != null && Number(m.userId) === currentUserId) li.appendChild(el('span', 'edit-lock-popover-tag', '我'));
            if (m.canEdit === false) li.appendChild(el('span', 'edit-lock-popover-tag is-readonly', '只读'));
            ul.appendChild(li);
        });
        popover.appendChild(ul);
        return popover;
    }

    function orderCollaboratorsWithSelfFirst(members) {
        const list = Array.isArray(members) ? members : [], currentUserId = Number(accessContext?.user?.id);
        if (!Number.isFinite(currentUserId)) return list;
        return [...list].sort((a, b) => (a?.userId != null && Number(a.userId) === currentUserId ? 0 : 1) - (b?.userId != null && Number(b.userId) === currentUserId ? 0 : 1));
    }

    function buildMultiCollabBanner(members) {
        if (!editLockBanner) return;
        const orderedMembers = orderCollaboratorsWithSelfFirst(members);
        editLockBanner.innerHTML = ''; saveStatusElement = null;
        editLockBanner.classList.remove('hidden', 'has-actions', 'has-readonly-status');
        editLockBanner.classList.add('has-editor', 'has-save-status', 'is-multi-collab');
        editLockBanner.dataset.tone = 'editing';
        const main = el('div', 'edit-lock-main'), stack = el('div', 'edit-lock-avatar-stack'), visible = orderedMembers.slice(0, 3);
        visible.forEach((m) => stack.appendChild(createAvatarElement({ name: m.displayName || m.username || '', username: m.username || '', avatarUrl: m.avatarUrl || '', className: 'edit-lock-stack-avatar' })));
        if (orderedMembers.length > visible.length) stack.appendChild(el('span', 'edit-lock-avatar-more', `+${orderedMembers.length - visible.length}`));
        const text = el('span', 'edit-lock-message');
        text.appendChild(el('span', 'edit-lock-name', `${orderedMembers.length} 人协同中`));
        main.append(stack, text, createSaveStatusIndicator());
        editLockBanner.append(main, createCollabPopover(orderedMembers));
        editLockBanner.removeAttribute('title');
        renderSaveStatus(); syncEditLockCompactMode();
    }

    function renderCollabStatusBanner() {
        if (!editLockBanner || isShareMode || isMobileView || !currentProjectId || saveConflictActive) return;
        const self = accessContext?.user || {};
        if (!currentCapabilities.canEdit) {
            const holder = activeCollaborators.find((m) => m?.canEdit) || null;
            if (holder) setLockBanner('', { editor: { name: holder.displayName || holder.username || '', username: holder.username || '', avatarUrl: holder.avatarUrl || '' }, stateText: '正在编辑', showReadonlyStatus: true });
            else setLockBanner('你对该项目拥有只读权限。');
            return;
        }
        if (collabConnectionState === 'reconnecting' || offlineDraftPending) return setLockBanner('网络已断开，改动已暂存本地，正在重连…', { tone: 'offline' });
        if (activeCollaborators.length > 1) return buildMultiCollabBanner(activeCollaborators);
        setLockBanner('', { showSaveStatus: true, editor: { name: self.displayName || self.username || '我', username: self.username || '', avatarUrl: self.avatarUrl || '' }, stateText: '正在编辑' });
    }

    function setCardControlsDisabled(card, disabled) {
        const ro = disabled || editorReadOnly;
        if (ro && activeShotCombobox?.card === card) closeShotCombobox();
        card.querySelectorAll('[contenteditable]').forEach((n) => { n.setAttribute('contenteditable', ro ? 'false' : 'true'); n.setAttribute('aria-readonly', String(Boolean(ro))); });
        card.querySelectorAll('input, select, button').forEach((ctrl) => { if (!ctrl.closest('.card-remote-lock-badge')) ctrl.disabled = Boolean(ro); });
    }

    function renderCardLockBadge(card, lock, itemKey) {
        const mount = card.classList.contains('shot-card') ? card.querySelector('.header-right-actions') : card;
        if (!mount) return;
        let badge = card.querySelector('.card-remote-lock-badge');
        const name = lock.displayName || lock.username || '协作者', canTakeover = Boolean(currentCapabilities.canForceLock);
        const signature = `${lock.userId || ''}|${lock.avatarUrl || ''}|${name}|${canTakeover ? '1' : '0'}`;
        if (badge && badge.dataset.lockSignature === signature) { if (badge.parentElement !== mount) mount.appendChild(badge); return; }
        if (!badge) badge = el('div', 'card-remote-lock-badge');
        badge.innerHTML = ''; badge.dataset.lockSignature = signature;
        badge.appendChild(createAvatarElement({ name, username: lock.username || '', avatarUrl: lock.avatarUrl || '', className: 'card-remote-lock-avatar' }));
        badge.classList.toggle('is-takeoverable', canTakeover);
        badge.title = canTakeover ? `${name}正在编辑（点击接管）` : `${name}正在编辑`;
        badge.onclick = canTakeover ? (e) => { e.stopPropagation(); e.preventDefault(); if (window.confirm(`确认强制接管 ${name} 对这张卡片的编辑？`)) forceTakeoverCardLock(itemKey); } : null;
        if (badge.parentElement !== mount) mount.appendChild(badge);
    }

    async function forceTakeoverCardLock(itemKey) {
        if (!collabClient) return;
        const res = await collabClient.claimLock(itemKey, { force: true });
        if (res?.ok) { remoteItemLocks.delete(itemKey); applyRemoteItemLocksToDom(); activeLockItemKey = itemKey; }
        else if (res?.lock) showClipboardToast(`${res.lock.displayName || res.lock.username || '协作者'} 正在编辑该卡片`);
    }

    function applyMetaLockToDom() {
        const metaLock = remoteItemLocks.get('meta'), locked = Boolean(metaLock) && !editorReadOnly;
        const title = locked ? `${metaLock.displayName || metaLock.username || '协作者'}正在编辑项目信息` : '';
        if (projectInput) { projectInput.readOnly = editorReadOnly || locked; if (title) projectInput.title = title; else projectInput.removeAttribute('title'); }
        if (aspectRatioSelect) { aspectRatioSelect.disabled = editorReadOnly || locked; if (title) aspectRatioSelect.title = title; else aspectRatioSelect.removeAttribute('title'); }
        projectHeader?.classList.toggle('is-meta-remote-locked', locked);
    }

    function applyRemoteItemLocksToDom() {
        if (!storyboardGrid) return;
        storyboardGrid.querySelectorAll('.shot-card, .scene-divider').forEach((card) => {
            const cardId = normalizeCardId(card.dataset.cardId), itemKey = cardId ? `card:${cardId}` : '', lock = itemKey ? remoteItemLocks.get(itemKey) : null;
            card.classList.toggle('is-remote-locked', Boolean(lock));
            if (lock) { setCardControlsDisabled(card, true); renderCardLockBadge(card, lock, itemKey); }
            else { card.querySelector('.card-remote-lock-badge')?.remove(); setCardControlsDisabled(card, false); }
        });
        applyMetaLockToDom();
        if (activeShotCombobox && (!activeShotCombobox.input.isConnected || activeShotCombobox.input.disabled || activeShotCombobox.card.classList.contains('is-remote-locked'))) closeShotCombobox();
    }

    function getCardLockInfo(target) {
        if (!(target instanceof Element)) return null;
        const card = target.closest('.shot-card, .scene-divider');
        const cardId = card && storyboardGrid.contains(card) ? normalizeCardId(card.dataset.cardId) : '';
        return cardId ? { card, cardId, itemKey: `card:${cardId}` } : null;
    }

    const clearCardReleaseTimer = (itemKey) => { const t = cardReleaseTimers.get(itemKey); if (t) { clearTimeout(t); cardReleaseTimers.delete(itemKey); } };

    function claimCardLock(itemKey) {
        if (!collabClient || editorReadOnly || isShareMode || !itemKey || remoteItemLocks.has(itemKey)) return;
        clearCardReleaseTimer(itemKey);
        if (activeLockItemKey && activeLockItemKey !== itemKey) {
            const prev = activeLockItemKey;
            clearCardReleaseTimer(prev);
            cardReleaseTimers.set(prev, setTimeout(() => { cardReleaseTimers.delete(prev); if (activeLockItemKey !== prev) releaseCardLock(prev); }, 250));
        }
        activeLockItemKey = itemKey;
        collabClient.claimLock(itemKey).then((res) => {
            if (res?.ok === false && res.lock) { remoteItemLocks.set(itemKey, res.lock); applyRemoteItemLocksToDom(); showClipboardToast(`${res.lock.displayName || res.lock.username || '协作者'} 正在编辑该卡片`); }
        }).catch(() => {});
    }

    function releaseCardLock(itemKey) {
        if (!collabClient || !itemKey) return;
        if (activeLockItemKey === itemKey) activeLockItemKey = '';
        collabClient.releaseLock(itemKey).catch(() => {});
    }

    function scheduleReleaseCard(itemKey) {
        if (!itemKey) return;
        clearCardReleaseTimer(itemKey);
        cardReleaseTimers.set(itemKey, setTimeout(() => {
            cardReleaseTimers.delete(itemKey);
            if (activeLockItemKey !== itemKey) return;
            if (itemKey.startsWith('card:')) {
                const cardId = normalizeCardId(itemKey.slice(5));
                const cardEl = cardId ? getStoryboardContentNodes().find((n) => normalizeCardId(n.dataset.cardId) === cardId) : null;
                if (cardEl && document.activeElement && cardEl.contains(document.activeElement)) return;
            }
            activeLockItemKey = '';
            releaseCardLock(itemKey);
        }, 250));
    }

    const notifyRemoteCardLocked = (itemKey) => { const lock = remoteItemLocks.get(itemKey); showClipboardToast(`${lock?.displayName || lock?.username || '协作者'} 正在编辑该卡片`); };

    function handleStoryboardPointerDown(event) {
        if (editorReadOnly || isShareMode || !(event.target instanceof Element) || event.target.closest('.card-remote-lock-badge')) return;
        const info = getCardLockInfo(event.target);
        if (!info) return;
        if (remoteItemLocks.has(info.itemKey)) { event.preventDefault(); event.stopPropagation(); return notifyRemoteCardLocked(info.itemKey); }
        claimCardLock(info.itemKey);
    }

    function handleStoryboardFocusIn(event) {
        if (editorReadOnly || isShareMode) return;
        const info = getCardLockInfo(event.target);
        if (!info) return;
        if (remoteItemLocks.has(info.itemKey)) { event.target.blur?.(); return notifyRemoteCardLocked(info.itemKey); }
        claimCardLock(info.itemKey);
    }

    function handleStoryboardFocusOut(event) {
        if (editorReadOnly || isShareMode) return;
        const info = getCardLockInfo(event.target), next = event.relatedTarget;
        if (!info || (next instanceof Element && info.card.contains(next))) return;
        scheduleReleaseCard(info.itemKey);
    }

    function claimMetaLock() {
        if (!collabClient || editorReadOnly || isShareMode || remoteItemLocks.has('meta')) return;
        collabClient.claimLock('meta').then((r) => {
            if (r?.ok === false && r.lock) { remoteItemLocks.set('meta', r.lock); applyMetaLockToDom(); showClipboardToast(`${r.lock.displayName || r.lock.username || '协作者'} 正在编辑项目信息`); }
        }).catch(() => {});
    }

    function scheduleReleaseMeta() {
        if (metaReleaseTimer) clearTimeout(metaReleaseTimer);
        metaReleaseTimer = setTimeout(() => { metaReleaseTimer = null; if (!isMetaFocused()) collabClient?.releaseLock('meta').catch(() => {}); }, 300);
    }

    function claimOrderLock() {
        if (!collabClient || editorReadOnly || isShareMode || orderLockHeld) return;
        orderLockHeld = true;
        collabClient.claimLock('order').then((r) => { if (r?.ok === false && r.lock) { orderLockHeld = false; showClipboardToast(`${r.lock.displayName || r.lock.username || '协作者'} 正在调整排序`); } }).catch(() => { orderLockHeld = false; });
    }
    const releaseOrderLock = () => { if (collabClient && orderLockHeld) { orderLockHeld = false; collabClient.releaseLock('order').catch(() => {}); } };

    function claimRundownLock() {
        if (!collabClient || editorReadOnly || isShareMode || rundownLockHeld) return;
        rundownLockHeld = true;
        collabClient.claimLock('rundown').then((r) => { if (r?.ok === false && r.lock) { rundownLockHeld = false; showClipboardToast(`${r.lock.displayName || r.lock.username || '协作者'} 正在编辑 Rundown`); } }).catch(() => { rundownLockHeld = false; });
    }
    const releaseRundownLock = () => { if (collabClient && rundownLockHeld) { rundownLockHeld = false; collabClient.releaseLock('rundown').catch(() => {}); } };

    const isMetaFocused = () => Boolean(document.activeElement && (document.activeElement === projectInput || document.activeElement === aspectRatioSelect));

    function valuesEqualLocal(a, b, ignoreKey = '') {
        if (a === b) return true;
        if (a == null || b == null) return a == null && b == null;
        if (typeof a === 'number' && typeof b === 'number') return Number.isNaN(a) && Number.isNaN(b);
        if (typeof a !== 'object' || typeof b !== 'object') return false;
        if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => valuesEqualLocal(v, b[i]));
        if (Array.isArray(b)) return false;
        let ac = 0, bc = 0;
        for (const k in a) if (Object.prototype.hasOwnProperty.call(a, k) && k !== ignoreKey) { ac += 1; if (!Object.prototype.hasOwnProperty.call(b, k) || !valuesEqualLocal(a[k], b[k])) return false; }
        for (const k in b) if (Object.prototype.hasOwnProperty.call(b, k) && k !== ignoreKey) bc += 1;
        return ac === bc;
    }

    function itemsContentEqualLocal(left, right) {
        if (left === right) return true;
        if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
        const leftSrc = typeof left.imageSrc === 'string' ? left.imageSrc : '';
        const rightSrc = typeof right.imageSrc === 'string' ? right.imageSrc : '';
        const ignoreSrc = String(left.imageId || '') === String(right.imageId || '') && !leftSrc.startsWith('data:') && !rightSrc.startsWith('data:');
        return valuesEqualLocal(left, right, ignoreSrc ? 'imageSrc' : '');
    }

    const isRemoteItemUnchanged = (node, item) => { const local = serializeStoryboardItem(node); return local ? itemsContentEqualLocal(local, item) : false; };

    function reconcileRemoteStoryboard(project, protectedCardIds) {
        const remoteShots = (Array.isArray(project?.shots) ? project.shots : []).map(normalizeSnapshotShot);
        const remoteIds = new Set(remoteShots.map((item) => normalizeCardId(item?.cardId)).filter(Boolean));
        const existing = new Map();
        storyboardGrid.querySelectorAll(':scope > .shot-card, :scope > .scene-divider').forEach((n) => {
            const id = normalizeCardId(n.dataset.cardId); if (id && !existing.has(id)) existing.set(id, n);
        });
        remoteShots.forEach((item) => {
            const id = normalizeCardId(item?.cardId);
            if (!id || protectedCardIds.has(id)) return;
            const current = existing.get(id);
            if (current && isRemoteItemUnchanged(current, item)) return;
            if (current && current.classList.contains('scene-divider') === isSceneDividerShot(item)) {
                const updated = updateStoryboardItemInPlace(current, item);
                if (updated) existing.set(id, updated);
                return;
            }
            const created = createStoryboardItemForData(item);
            if (created) { if (current?.isConnected) current.replaceWith(created); existing.set(id, created); }
        });
        existing.forEach((n, id) => { if (!remoteIds.has(id) && !protectedCardIds.has(id) && n.isConnected) n.remove(); });
        const desired = remoteShots.map((item) => existing.get(normalizeCardId(item?.cardId))).filter((n) => n?.isConnected);
        desired.forEach((node, idx) => {
            const prev = idx > 0 ? desired[idx - 1] : null;
            if (prev) { if (node.previousElementSibling !== prev) storyboardGrid.insertBefore(node, prev.nextElementSibling); }
            else { const first = getStoryboardContentNodes()[0]; if (first !== node) { if (first) storyboardGrid.insertBefore(node, first); else appendStoryboardItem(node); } }
        });
    }

    const updateBaselineFromRemote = (project) => { lastSyncedSnapshot = cloneSnapshot(project); };

    function applyDeltaOpsToProject(baseProject, ops, metaProject) {
        if (!baseProject || !Array.isArray(ops)) return null;
        const next = { ...baseProject, ...(metaProject && typeof metaProject === 'object' ? metaProject : {}), shots: Array.isArray(baseProject.shots) ? baseProject.shots.map((s) => (s && typeof s === 'object' ? { ...s } : s)) : [], rundown: baseProject.rundown };
        const findIdx = (id) => { const nid = normalizeCardId(id); return nid ? next.shots.findIndex((s) => normalizeCardId(s?.cardId) === nid) : -1; };
        for (const op of ops) {
            if (!op || typeof op !== 'object') return null;
            if (op.type === 'update-meta') {
                if (op.name != null) next.name = String(op.name).trim() || '未命名项目';
                if (op.scene != null) next.scene = String(op.scene);
                if (op.aspectRatio != null) next.aspectRatio = String(op.aspectRatio) || '16/9';
            } else if (op.type === 'upsert-item') {
                if (!op.item || typeof op.item !== 'object') return null;
                const item = { ...op.item }, existingIdx = findIdx(item.cardId);
                if (existingIdx >= 0) { next.shots[existingIdx] = item; continue; }
                let idx = op.afterCardId ? findIdx(op.afterCardId) : -1;
                if (idx >= 0) idx += 1; else if (op.beforeCardId) idx = findIdx(op.beforeCardId);
                if (idx < 0 && op.insertIndex !== undefined && op.insertIndex !== null && op.insertIndex !== '' && typeof op.insertIndex !== 'boolean' && Number.isInteger(Number(op.insertIndex))) {
                    idx = Math.max(0, Math.min(next.shots.length, Number(op.insertIndex)));
                }
                next.shots.splice(idx < 0 ? next.shots.length : idx, 0, item);
            } else if (op.type === 'delete-items') {
                const ids = new Set((op.cardIds || []).map(normalizeCardId).filter(Boolean));
                if (ids.size) next.shots = next.shots.filter((s) => !ids.has(normalizeCardId(s?.cardId)));
            } else if (op.type === 'reorder-items') {
                const byId = new Map(), inBase = new Set(), orderedBase = [], leading = [], trailing = new Map();
                next.shots.forEach((s) => { const id = normalizeCardId(s?.cardId); if (id && !byId.has(id)) byId.set(id, s); });
                (op.orderedCardIds || []).map(normalizeCardId).filter(Boolean).forEach((id) => { if (!inBase.has(id) && byId.has(id)) { orderedBase.push(byId.get(id)); inBase.add(id); } });
                let anchor = null;
                next.shots.forEach((s) => {
                    const id = normalizeCardId(s?.cardId);
                    if (id && inBase.has(id)) { anchor = id; return; }
                    if (anchor === null) leading.push(s); else { if (!trailing.has(anchor)) trailing.set(anchor, []); trailing.get(anchor).push(s); }
                });
                const reordered = [...leading];
                orderedBase.forEach((s) => { reordered.push(s); const t = trailing.get(normalizeCardId(s?.cardId)); if (t) reordered.push(...t); });
                next.shots = reordered;
            } else if (op.type === 'update-group' || op.type === 'ungroup-cards') {
                const ids = new Set((op.cardIds || []).map(normalizeCardId).filter(Boolean));
                const uid = op.type === 'update-group' ? (typeof op.shotUnitId === 'string' ? op.shotUnitId.trim() : '') : '';
                next.shots = next.shots.map((s) => (!s || typeof s !== 'object' || isSceneDividerShot(s) || !ids.has(normalizeCardId(s.cardId)) ? s : { ...s, shotUnitId: op.type === 'update-group' ? uid : createShotUnitId() }));
            } else if (op.type === 'update-rundown') next.rundown = op.rundown ?? { version: 1, days: [] };
            else return null;
        }
        return next;
    }

    function applyRemoteProjectUpdate(payload) {
        if (!payload || !currentProjectId || isShareMode) return;
        if (payload.actorClientId && payload.actorClientId === collabClientId) return;
        if (payload.project?.id !== undefined && Number(payload.project.id) !== Number(currentProjectId)) return;
        if (Number.isInteger(payload.version) && Number.isInteger(currentProjectVersion) && payload.version <= currentProjectVersion) return;

        let remoteProject = Array.isArray(payload?.project?.shots) ? payload.project : null;
        if (!remoteProject && currentProject && Array.isArray(payload?.ops) && payload.version === currentProjectVersion + 1) {
            remoteProject = applyDeltaOpsToProject(currentProject, payload.ops, payload.project);
        }
        if (!remoteProject) return resyncProjectFromServer(currentProjectId);

        syncKnownServerImageIds(remoteProject.shots);
        const localDiff = lastSyncedSnapshot ? computeProjectDiffOps(lastSyncedSnapshot, buildStateSnapshot()) : [];
        const protectedCardIds = new Set();
        const focusInfo = getCardLockInfo(document.activeElement);
        if (focusInfo) protectedCardIds.add(focusInfo.cardId);
        collabClient?.getHeldLocks?.().forEach((k) => { if (typeof k === 'string' && k.startsWith('card:')) protectedCardIds.add(k.slice(5)); });
        if (activeLockItemKey.startsWith('card:')) protectedCardIds.add(activeLockItemKey.slice(5));
        localDiff.forEach((op) => {
            if (op.type === 'upsert-item' && op.item?.cardId) protectedCardIds.add(op.item.cardId);
            if (op.type === 'delete-items') (op.cardIds || []).forEach((id) => protectedCardIds.add(id));
        });
        const localMetaChanged = localDiff.some((op) => op.type === 'update-meta'), localRundownChanged = localDiff.some((op) => op.type === 'update-rundown');

        isRestoringState = true;
        try {
            if (!localMetaChanged && !isMetaFocused()) {
                if (projectInput && projectInput.value !== (remoteProject.name || '')) projectInput.value = remoteProject.name || '';
                const aspect = remoteProject.aspectRatio || '16/9';
                if (aspectRatioSelect && aspectRatioSelect.value !== aspect) { aspectRatioSelect.value = aspect; document.documentElement.style.setProperty('--shot-aspect', aspect); }
            }
            reconcileRemoteStoryboard(remoteProject, protectedCardIds);
            if (Number.isInteger(payload.version)) currentProjectVersion = payload.version;
            else if (Number.isInteger(remoteProject.version)) currentProjectVersion = remoteProject.version;
            currentProject = { ...(currentProject || {}), ...remoteProject };

            const isRundownOpen = Boolean(rundownView && !rundownView.classList.contains('hidden'));
            const rundownChanged = Array.isArray(payload.ops) ? payload.ops.some((op) => op?.type === 'update-rundown') : Boolean(remoteProject.rundown);
            if (!localRundownChanged && !rundownLockHeld && rundownChanged) {
                currentRundown = remoteProject.rundown || { version: 1, days: [] };
                if (isRundownOpen) rundownController.applyRundownState(currentRundown, currentProject);
                else { try { rundownController.acceptSavedRundown(currentRundown); } catch {} }
            } else if (isRundownOpen) rundownController.refreshProject(currentProject);
            updateBaselineFromRemote(remoteProject);
        } finally { isRestoringState = false; }

        updateShotNumbers();
        scheduleSyncSceneHeaderInputByViewport();
        if (localDiff.length === 0 && !pendingHistoryInputMeta) projectHistory.syncRemoteBase(buildHistorySnapshot());
        applyEditorAccess();
        renderCollabStatusBanner();
    }

    async function openProject(projectId, options = {}) {
        const { syncHistory = true, replaceHistory = false, flushSave = true } = options;
        const normalizedProjectId = normalizeProjectId(projectId);
        if (!normalizedProjectId) throw new Error('Invalid project id');
        if (flushSave && !await prepareToLeaveCurrentProject()) { switchToEditor({ syncHistory: true, replaceHistory: true }); return false; }
        teardownCollab();
        await releaseProjectPresence();
        const project = await apiRequest(`/api/projects/${normalizedProjectId}`);
        saveConflictActive = false;
        applyProjectToEditor(project);
        lastSyncedSnapshot = cloneSnapshot(project);
        currentProjectItemLocks = Array.isArray(project.itemLocks) ? project.itemLocks : [];
        rebuildRemoteItemLocks();
        switchToEditor({ syncHistory, replaceHistory });
        await startProjectPresence();
        ensureCollabClient().connect(project.id);
        applyEditorAccess();
        if (!isMobileView) {
            if (currentCapabilities.canEdit) setSaveStatusState(hasUnsavedChanges ? 'unsaved' : 'saved');
            renderCollabStatusBanner();
        }
        return true;
    }

    if (typeof Sortable !== 'undefined') {
        storyboardSortable = new Sortable(storyboardGrid, {
            animation: 250, draggable: '.shot-card, .scene-divider', handle: '.drag-handle, .scene-divider-drag-zone',
            chosenClass: 'sortable-chosen', ghostClass: 'sortable-ghost', dragClass: 'sortable-drag',
            onStart(evt) {
                clearTextSelection(); claimOrderLock();
                if (hoveredShotUnitId) setShotGroupHoverState(hoveredShotUnitId, false);
                storyboardGrid.classList.add('is-sorting'); document.body.classList.add('is-sorting');
                if (evt.item?.classList.contains('scene-divider')) startSceneDragContext(evt.item);
            },
            onEnd(evt) {
                storyboardGrid.classList.remove('is-sorting'); document.body.classList.remove('is-sorting');
                clearTextSelection();
                if (draggingSceneContext && evt.item === draggingSceneContext.divider) moveSceneCardsAfterDraggedDivider();
                updateShotNumbers(); commitEditorChange('调整排序'); releaseOrderLock();
                if (evt.item) { evt.item.classList.add('drag-settled'); setTimeout(() => evt.item.classList.remove('drag-settled'), 320); }
                clearSceneDragContext();
            }
        });
    }

    function resolveShotSelectValue(savedValue, legacyCameraText, allowedValues) {
        const saved = typeof savedValue === 'string' ? savedValue.trim() : '';
        if (saved) return saved;
        const legacy = typeof legacyCameraText === 'string' ? legacyCameraText.trim() : '';
        return legacy ? ([...allowedValues].sort((a, b) => b.length - a.length).find((v) => legacy.includes(v)) || '') : '';
    }

    const cardEditorKeyMap = new WeakMap();
    const getCardEditorKey = (card) => cardEditorKeyMap.get(card) || 0;
    const getCardImageContext = (card) => ({
        card,
        container: card.querySelector('.shot-image-container'),
        fileInput: card.querySelector('.image-upload'),
        preview: card.querySelector('.shot-image-preview'),
        placeholder: card.querySelector('.image-placeholder')
    });
    const syncShotTimeInputSizerForCard = (card) => {
        const input = card?.querySelector('.shot-time-input'), sizer = card?.querySelector('.shot-time-input-sizer');
        if (input && sizer) sizer.dataset.value = input.value || input.placeholder || ' ';
    };

    let sharedSceneColorOptions = null;
    function getSharedSceneColorOptions() {
        if (sharedSceneColorOptions) return sharedSceneColorOptions;
        sharedSceneColorOptions = PRESET_SCENE_COLOR_ROWS.flatMap((row, r) => row.map((hex, c) => {
            const btn = el('button', 'scene-color-option', '', { type: 'button', 'aria-label': `选择第${r + 1}行第${c + 1}列颜色` });
            btn.dataset.color = hex;
            btn.style.backgroundColor = hex;
            return btn;
        }));
        return sharedSceneColorOptions;
    }

    function toggleCardColorPalette(card) {
        const palette = card?.querySelector('.scene-color-palette'), wrapper = card?.querySelector('.color-picker-wrapper');
        if (!palette || !wrapper) return;
        const willOpen = !palette.classList.contains('show');
        closeAllColorPalettes();
        if (!willOpen) return;
        closeShotCombobox();
        const activeColor = normalizeSceneHeaderColor(wrapper.dataset.color || DEFAULT_SCENE_HEADER_COLOR);
        const options = getSharedSceneColorOptions();
        options.forEach((opt) => { opt.disabled = editorReadOnly; opt.classList.toggle('active', opt.dataset.color === activeColor); });
        palette.append(...options);
        palette.classList.add('show');
    }

    const GRID_CHANGE_COMMIT_LABELS = [['.vfx-checkbox input[type="checkbox"]', '切换 VFX']];
    const SHOT_COMBOBOX_INPUT_SELECTOR = '.shot-size-select, .camera-movement-select';
    storyboardGrid.addEventListener('focusin', (event) => {
        const input = event.target instanceof Element ? event.target.closest(SHOT_COMBOBOX_INPUT_SELECTOR) : null;
        if (input) openShotCombobox(input);
    });
    storyboardGrid.addEventListener('click', (event) => {
        const input = event.target instanceof Element ? event.target.closest(SHOT_COMBOBOX_INPUT_SELECTOR) : null;
        if (input) openShotCombobox(input);
    });
    storyboardGrid.addEventListener('keydown', (event) => {
        const input = event.target instanceof Element ? event.target.closest(SHOT_COMBOBOX_INPUT_SELECTOR) : null;
        if (!input) return;
        if (event.key === 'Escape') {
            if (!activeShotCombobox || activeShotCombobox.input !== input) return;
            event.preventDefault(); event.stopPropagation();
            closeShotCombobox();
            return;
        }
        if (event.key === 'Tab') { closeShotCombobox(); return; }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (!activeShotCombobox || activeShotCombobox.input !== input) openShotCombobox(input);
            if (!activeShotCombobox || activeShotCombobox.input !== input) return;
            event.preventDefault();
            moveShotComboboxActive(event.key === 'ArrowDown' ? 1 : -1);
            return;
        }
        if (event.key === 'Enter') {
            if (!activeShotCombobox || activeShotCombobox.input !== input) return;
            if (event.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            const items = shotComboboxDropdown.querySelectorAll('.shot-combobox-option');
            const activeItem = activeShotCombobox.activeIndex >= 0 ? items[activeShotCombobox.activeIndex] : null;
            if (activeItem) { selectShotComboboxValue(activeItem.dataset.value || ''); return; }
            closeShotCombobox();
            sealHistoryInput();
        }
    });
    storyboardGrid.addEventListener('dragstart', (e) => { if (e.target.closest?.('.shot-image-container')) e.preventDefault(); });
    storyboardGrid.addEventListener('mouseover', (e) => {
        const container = e.target.closest?.('.shot-image-container'), card = container?.closest('.shot-card');
        if (container && card && !container.contains(e.relatedTarget)) hoveredImageUploadContext = getCardImageContext(card);
    });
    storyboardGrid.addEventListener('mouseout', (e) => {
        const container = e.target.closest?.('.shot-image-container');
        if (container && !container.contains(e.relatedTarget) && hoveredImageUploadContext?.container === container) hoveredImageUploadContext = null;
    });
    storyboardGrid.addEventListener('click', (event) => {
        const target = event.target;
        if (!(target instanceof Element) || target.closest('button:disabled')) return;
        const card = target.closest('.shot-card');
        if (!card) return;
        if (target.closest('.delete-shot-btn')) {
            if (!shouldConfirmShotDeletion([card]) || window.confirm('确认删除这个镜头？')) deleteShotCards([card]);
            return;
        }
        if (target.closest('.replace-image-btn')) { event.stopPropagation(); getCardImageContext(card).fileInput?.click(); return; }
        if (target.closest('.delete-image-btn')) { event.stopPropagation(); clearImageFromCard(getCardImageContext(card)); return; }
        if (target.closest('.image-upload')) return;
        if (target.closest('.shot-image-container')) {
            if (editorReadOnly) {
                const { preview } = getCardImageContext(card);
                if (preview && preview.style.display !== 'none' && preview.src) {
                    const items = collectEditorLightboxItems();
                    openShotLightbox(items, Math.max(items.findIndex((item) => item.card === card), 0));
                }
            } else getCardImageContext(card).fileInput?.click();
            return;
        }
        const colorOption = target.closest('.scene-color-option');
        if (colorOption) {
            event.stopPropagation();
            applySceneHeaderColorToCard(card, colorOption.dataset.color);
            syncShotGroupSceneColor(card, colorOption.dataset.color);
            commitEditorChange('更改场景颜色');
            return closeAllColorPalettes();
        }
        if (target.closest('.scene-color-palette')) return event.stopPropagation();
        if (target.closest('.scene-color-trigger') || target.classList.contains('color-picker-wrapper')) {
            event.stopPropagation();
            addDropdownMenu.classList.remove('show');
            return toggleCardColorPalette(card);
        }
        const stepBtn = target.closest('.shot-time-decrement, .shot-time-increment'), shotTimeInput = stepBtn && card.querySelector('.shot-time-input');
        if (shotTimeInput) {
            shotTimeInput.value = stepShotDurationValue(shotTimeInput.value, stepBtn.classList.contains('shot-time-decrement') ? -0.1 : 0.1);
            shotTimeInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
    });
    storyboardGrid.addEventListener('change', (event) => {
        const target = event.target, card = target instanceof Element ? target.closest('.shot-card') : null;
        if (!card) return;
        if (target.matches('.image-upload')) { const file = target.files?.[0]; if (file) applyImageToCard(file, getCardImageContext(card)); return; }
        if (target.matches('.shot-camera-move input[type="radio"]')) {
            syncShotCardDisplayState(card);
            syncShotGroupCameraMove(card);
            return commitEditorChange('更改拍摄设备');
        }
        const matched = GRID_CHANGE_COMMIT_LABELS.find(([sel]) => target.matches(sel));
        if (matched) { syncShotCardDisplayState(card); commitEditorChange(matched[1]); }
    });
    storyboardGrid.addEventListener('input', (event) => {
        const target = event.target, card = target instanceof Element ? target.closest('.shot-card') : null;
        if (!card) return;
        if (target.matches(SHOT_COMBOBOX_INPUT_SELECTOR)) {
            const kind = target.classList.contains('shot-size-select') ? 'size' : 'movement';
            openShotCombobox(target, { filter: true });
            syncShotCardDisplayState(card);
            return commitEditorChange(kind === 'size' ? '更改景别' : '更改运镜', { mergeKey: `shot-select:${getCardEditorKey(card)}:${kind}`, immediate: false });
        }
        if (target.matches('.shot-time-input')) {
            delete card.dataset.legacyTimeRange;
            target.placeholder = '时长';
            target.removeAttribute('title');
            const sanitized = sanitizeShotDurationInput(target.value);
            if (target.value !== sanitized) target.value = sanitized;
            syncShotTimeInputSizerForCard(card);
            updateTotalDuration();
            syncShotCardDisplayState(card);
            return commitEditorChange('修改镜头时长', { mergeKey: `shot-time:${getCardEditorKey(card)}`, immediate: false });
        }
        const field = target.closest('.auto-resize-textarea');
        if (!field) return;
        const isAction = field.classList.contains('text-action');
        cleanupEditableFieldMarkup(field);
        autoResizeTextarea(field);
        hideTextColorPalette();
        syncShotCardDisplayState(card);
        commitEditorChange(isAction ? '编辑镜头内容' : '编辑备注', { mergeKey: `shot-text:${getCardEditorKey(card)}:${isAction ? 'action' : 'dialogue'}`, immediate: false });
    });
    storyboardGrid.addEventListener('focusout', (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (target.matches(SHOT_COMBOBOX_INPUT_SELECTOR)) {
            const trimmed = target.value.trim();
            if (trimmed !== target.value) {
                target.value = trimmed;
                syncShotCardDisplayState(target.closest('.shot-card'));
            }
            sealHistoryInput();
            return closeShotCombobox();
        }
        if (target.matches('.shot-time-input')) return sealHistoryInput();
        const field = target.closest('.auto-resize-textarea');
        if (!field) return;
        cleanupEditableFieldMarkup(field);
        autoResizeTextarea(field);
        syncShotCardDisplayState(field.closest('.shot-card'));
        sealHistoryInput();
    });
    storyboardGrid.addEventListener('mousedown', (e) => { if (e.target.closest?.('.auto-resize-textarea')) hideTextColorPalette(); });
    storyboardGrid.addEventListener('mouseup', (e) => {
        const field = e.target.closest?.('.auto-resize-textarea');
        if (field) window.setTimeout(() => cacheActiveTextColorSelection(field, e.clientX, e.clientY), 0);
    });
    storyboardGrid.addEventListener('keyup', (e) => {
        const field = e.target.closest?.('.auto-resize-textarea');
        if (field) window.setTimeout(() => cacheActiveTextColorSelection(field), 0);
    });

    function addShot(animate = true, shotData = null, options = {}) {
        const perfStartedAt = perfNow();
        const { beforeNode = null, historyLabel = '添加分镜' } = options;
        const perfMeta = { animate: Boolean(animate), hasShotData: Boolean(shotData), restoring: isRestoringState, totalCards: 0 };
        shotCount++;
        const clone = template.content.cloneNode(true), card = clone.querySelector('.shot-card');
        cardEditorKeyMap.set(card, ++editorCardKeySequence);
        card.dataset.shotUnitId = typeof shotData?.shotUnitId === 'string' && shotData.shotUnitId.trim() ? shotData.shotUnitId.trim() : createShotUnitId();
        card.dataset.cardId = normalizeCardId(shotData?.cardId) || createStableCardId('card-');

        const uniqueId = `camera-move-${Date.now()}-${shotCount}`;
        clone.querySelectorAll('input[type="radio"]').forEach((radio) => { radio.name = uniqueId; });
        const preview = clone.querySelector('.shot-image-preview');
        if (preview) preview.draggable = false;

        clone.querySelectorAll('.auto-resize-textarea').forEach((field) => {
            const textLabel = field.classList.contains('text-action') ? '编辑镜头内容' : '编辑备注';
            field.addEventListener('paste', (event) => {
                // Chrome keeps a contenteditable field focused after pointer leaves; let image paste bubble to hovered card.
                if (!isMultiSelectMode && !editorReadOnly && getActiveHoveredImageUploadContext() && clipboardHasImage(event.clipboardData)) { return; }
                const plainText = event.clipboardData?.getData('text/plain') || '';
                event.preventDefault();
                event.stopPropagation();
                hideTextColorPalette();
                insertPlainTextIntoEditableField(field, plainText);
                cleanupEditableFieldMarkup(field);
                autoResizeTextarea(field);
                commitEditorChange(textLabel);
            });
        });

        hydrateShotCard(card, shotData);
        if (beforeNode && beforeNode.parentElement === storyboardGrid) storyboardGrid.insertBefore(clone, beforeNode);
        else appendStoryboardItem(clone);

        if (animate) {
            Object.assign(card.style, { opacity: '0', transform: 'translateY(20px)', transition: 'all 0.4s cubic-bezier(0.16, 1, 0.3, 1)' });
            void card.offsetWidth;
            card.style.opacity = '1';
            card.style.transform = 'translateY(0)';
            let cleaned = false;
            const cleanupTransition = () => {
                if (cleaned) return;
                cleaned = true;
                card.removeEventListener('transitionend', onTransitionEnd);
                card.style.opacity = '';
                card.style.transform = '';
                card.style.transition = '';
            };
            const onTransitionEnd = (event) => { if (event.target === card) cleanupTransition(); };
            card.addEventListener('transitionend', onTransitionEnd);
            window.setTimeout(cleanupTransition, 420);
        }

        if (!isRestoringState) { updateShotNumbers(); commitEditorChange(historyLabel); }
        if (perfState.enabled) perfMeta.totalCards = storyboardGrid.querySelectorAll('.shot-card').length;
        perfRecord('addShot', perfNow() - perfStartedAt, perfMeta);
        return card;
    }

    document.addEventListener('paste', (e) => {
        if (isMultiSelectMode || editorReadOnly) return;
        const imageContext = getActiveHoveredImageUploadContext();
        const items = imageContext ? e.clipboardData?.items : null;
        const file = items ? Array.from(items).find((item) => item.type.startsWith('image/'))?.getAsFile() : null;
        if (!file) return;
        e.preventDefault();
        applyImageToCard(file, imageContext);
    });

    updateMultiSelectToggleButton();
    multiSelectPanel.addEventListener('click', (e) => e.stopPropagation());
    multiSelectGroupBtn.addEventListener('click', (e) => { e.stopPropagation(); groupSelectedShots(); });
    multiSelectUngroupBtn.addEventListener('click', (e) => { e.stopPropagation(); ungroupSelectedShots(); });
    multiSelectDeleteBtn.addEventListener('click', (e) => { e.stopPropagation(); deleteSelectedShotsWithConfirm(); });
    multiSelectToggleBtn?.addEventListener('click', () => setMultiSelectMode(!isMultiSelectMode));
    storyboardGrid.addEventListener('click', (event) => {
        if (!isMultiSelectMode) return;
        const card = event.target.closest('.shot-card');
        if (!card || !storyboardGrid.contains(card)) return;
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
        if (!(target instanceof Element) || target.closest('.card-remote-lock-badge')) return;
        const inMeta = target === projectInput || target === aspectRatioSelect || Boolean(target.closest('#aspect-ratio-select'));
        if (getActiveHistoryView() === 'editor' && activeLockItemKey.startsWith('card:') && !target.closest('.text-color-floating-palette') && !target.closest('.shot-combobox-dropdown')) {
            const lockedCardId = normalizeCardId(activeLockItemKey.slice(5));
            const lockedCard = lockedCardId ? getStoryboardContentNodes().find((el) => normalizeCardId(el.dataset.cardId) === lockedCardId) : null;
            if (!lockedCard || !lockedCard.contains(target)) scheduleReleaseCard(activeLockItemKey);
        }
        if (!inMeta) scheduleReleaseMeta();
    }, true);

    function resolveHistoryShortcut(event) {
        if (event.isComposing || event.keyCode === 229 || event.altKey) return null;
        const primary = IS_APPLE_PLATFORM ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
        if (!primary) return null;
        const key = String(event.key || '').toLowerCase();
        if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
        return (!IS_APPLE_PLATFORM && !event.shiftKey && key === 'y') ? 'redo' : null;
    }
    function isModalElementVisible(element) {
        if (!(element instanceof Element) || !element.isConnected || element.closest('[hidden], .hidden, [aria-hidden="true"]')) return false;
        for (let node = element; node && node !== document.documentElement; node = node.parentElement) {
            const style = window.getComputedStyle(node);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
        }
        return true;
    }
    function hasOpenModalDialog() {
        return shotLightbox.classList.contains('is-open') || Array.from(document.querySelectorAll('.app-dialog-backdrop, .takeover-alert-backdrop, [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]')).some(isModalElementVisible);
    }
    function shouldIgnoreHistoryShortcut(event) {
        const activeView = getActiveHistoryView();
        if ((activeView !== 'editor' && activeView !== 'rundown') || editorReadOnly || saveConflictActive || !currentProjectId || hasOpenModalDialog()) return true;
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return false;
        if (target.closest('#rundown-search, #project-search, .app-dialog')) return true;
        return isEditableElement(target) && !target.closest('#editor-view, #rundown-view');
    }
    undoBtn?.addEventListener('click', () => performUndo());
    redoBtn?.addEventListener('click', () => performRedo());
    document.addEventListener('keydown', (event) => {
        const historyAction = resolveHistoryShortcut(event);
        if (historyAction && !shouldIgnoreHistoryShortcut(event)) { event.preventDefault(); return historyAction === 'undo' ? performUndo() : performRedo(); }
        if (shotLightbox.classList.contains('is-open')) {
            if (event.key === 'Escape') { event.preventDefault(); return closeShotLightbox(); }
            if (event.key === 'ArrowLeft') { event.preventDefault(); return stepShotLightbox(-1); }
            if (event.key === 'ArrowRight') { event.preventDefault(); return stepShotLightbox(1); }
        }
        if (event.key === 'Escape' && !sceneSheetBackdrop.hidden) { event.preventDefault(); return closeMobileSceneSheet(); }
        if (event.key === 'Escape' && homeHeader?.classList.contains('is-mobile-search-open')) { event.preventDefault(); return setMobileHomeSearchOpen(false); }
        if (isCopyShortcut(event) && getActiveHoveredImageUploadContext()) {
            if (hasActiveEditableSelection()) return;
            const hoveredImageSrc = getHoveredImageSrc();
            if (hoveredImageSrc) {
                event.preventDefault();
                return copyImageSrcToClipboard(hoveredImageSrc)
                    .then((copied) => (copied ? showClipboardToast('已复制到剪切板') : alert('复制图片失败，请检查浏览器剪贴板权限。')))
                    .catch((error) => { console.error('Copy image failed:', error); alert('复制图片失败，请检查浏览器剪贴板权限。'); });
            }
        }
        if (event.key === 'Escape' && isMultiSelectMode) return clearSelectedShotCards();
        if (event.key === 'Escape') hideTextColorPalette();
    });
    addShotBtn.addEventListener('click', () => addShot(true));
    addDropdownToggle.addEventListener('click', (e) => {
        e.stopPropagation(); closeAllColorPalettes(); closeShotCombobox();
        exportDropdownMenu.classList.remove('show'); exportDropdownToggle.setAttribute('aria-expanded', 'false');
        addDropdownMenu.classList.toggle('show');
    });
    exportDropdownToggle.addEventListener('click', (e) => {
        e.stopPropagation(); closeAllColorPalettes(); closeShotCombobox(); addDropdownMenu.classList.remove('show');
        exportDropdownToggle.setAttribute('aria-expanded', String(exportDropdownMenu.classList.toggle('show')));
    });
    document.addEventListener('click', (event) => {
        const target = event.target;
        if (!(target instanceof Element) || (!target.closest('.shot-combobox-dropdown') && !target.closest(SHOT_COMBOBOX_INPUT_SELECTOR))) closeShotCombobox();
        if (event.target.closest('.color-picker-wrapper')) return;
        addDropdownMenu.classList.remove('show'); exportDropdownMenu.classList.remove('show');
        exportDropdownToggle.setAttribute('aria-expanded', 'false'); closeAllColorPalettes();
        if (!event.target.closest('.text-color-floating-palette') && !event.target.closest('.rich-text-input')) hideTextColorPalette();
    });
    addDropdownMenu.querySelectorAll('.dropdown-item').forEach((item) => {
        item.addEventListener('click', (e) => {
            const count = parseInt(e.target.dataset.addCount, 10);
            if (Number.isInteger(count) && count > 0) runEditorTransaction(`添加 ${count} 个分镜`, () => { for (let i = 0; i < count; i++) addShot(false); });
            addDropdownMenu.classList.remove('show');
        });
    });
    async function navigateToHome(options = {}) {
        const { syncHistory = true, replaceHistory = false, flushSave = true } = options;
        if (isShareMode) return;
        closeShotCombobox();
        if (flushSave && !await prepareToLeaveCurrentProject()) { switchToEditor({ syncHistory: true, replaceHistory: true }); return false; }
        resetProjectHistoryState(); await releaseProjectPresence(); teardownCollab();
        switchToHome({ syncHistory, replaceHistory }); await refreshProjects();
        return true;
    }
    backToHomeBtn.addEventListener('click', () => navigateToHome().catch((err) => { console.error('Navigate home failed:', err); alert('返回主页失败，请稍后重试。'); }));
    if (isShareMode) { backToHomeBtn.classList.add('hidden'); mobileBackToHomeBtn?.classList.add('hidden'); }
    manageSharingBtn?.addEventListener('click', () => { if (currentProject && currentCapabilities.canManageMembers) openSharingDialog(currentProject); });
    exportPdfBtn.addEventListener('click', async () => {
        if (isPreparingPrint) return;
        isPreparingPrint = true;
        const previousDisabled = exportPdfBtn.disabled;
        exportPdfBtn.disabled = true; exportPdfBtn.setAttribute('aria-busy', 'true');
        try {
            clearSelectedShotCards();
            const { urlMap, revokeAll } = await buildPrintImageUrlMap(storyboardGrid.querySelectorAll('.shot-image-preview'));
            if (typeof activePrintBlobRevoker === 'function') { try { activePrintBlobRevoker(); } catch {} }
            activePrintBlobRevoker = revokeAll; buildPrintLayout(urlMap);
            await waitForImagesDecoded(printPages); applyExportPdfDocumentTitle(); pauseCollabForPrint();
            await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 30)));
            window.print();
        } catch (error) {
            console.error('Export PDF failed:', error);
            clearPrintLayout(); restoreDocumentTitleAfterPrint(); resumeCollabAfterPrint();
            window.alert('导出 PDF 失败，请稍后重试。');
        } finally { exportPdfBtn.disabled = previousDisabled; exportPdfBtn.removeAttribute('aria-busy'); isPreparingPrint = false; }
    });
    openRundownBtn?.addEventListener('click', () => {
        exportDropdownMenu.classList.remove('show'); exportDropdownToggle.setAttribute('aria-expanded', 'false');
        openRundownView().catch((err) => { console.error('Open rundown failed:', err); window.alert(err.message || '打开 Rundown 失败。'); });
    });
    aspectRatioSelect.addEventListener('change', (e) => { document.documentElement.style.setProperty('--shot-aspect', e.target.value); scheduleSyncShotGroupFrames(); commitEditorChange('切换画幅'); });
    if (projectInput) {
        projectInput.addEventListener('input', () => commitEditorChange('修改项目名', { mergeKey: 'project-name', immediate: false }));
        projectInput.addEventListener('blur', () => sealHistoryInput());
    }
    projectSortSelect.addEventListener('change', () => refreshProjects());
    projectSearchInput.addEventListener('input', () => {
        if (searchTimer) clearTimeout(searchTimer);
        searchTimer = setTimeout(() => { searchTimer = null; refreshProjects(); }, 180);
    });
    window.addEventListener('beforeprint', () => {
        closeShotCombobox();
        hideMultiSelectPanel();
        if (document.body.classList.contains('printing-rundown')) return;
        if (!isPrintLayoutReady) { buildPrintLayout(); pauseCollabForPrint(); }
    });
    window.addEventListener('afterprint', () => { clearPrintLayout(); restoreDocumentTitleAfterPrint(); resumeCollabAfterPrint(); });
    window.addEventListener('resize', () => { scheduleSyncProjectHeaderWidth(false); scheduleSyncSceneHeaderInputByViewport(); scheduleSyncShotGroupFrames(); refreshMultiSelectPanel(); hideTextColorPalette(); closeShotCombobox(); });
    const heartbeatAfterPageResume = () => { if (!document.hidden) heartbeatProjectPresence(); };
    document.addEventListener('visibilitychange', heartbeatAfterPageResume);
    window.addEventListener('pageshow', heartbeatAfterPageResume);
    window.addEventListener('focus', heartbeatAfterPageResume);
    window.addEventListener('scroll', () => scheduleSyncSceneHeaderInputByViewport(), { passive: true });
    document.addEventListener('scroll', (event) => {
        if (event.target === shotComboboxDropdown) return;
        closeShotCombobox();
    }, true);
    document.fonts?.ready?.then(() => {
        if (!editorView.classList.contains('hidden')) { scheduleSyncProjectHeaderWidth(false); scheduleSyncSceneHeaderInputByViewport(); scheduleSyncShotGroupFrames(); }
    }).catch(() => {});
    window.storyboardPrepareForExit = prepareToLeaveCurrentProject;
    window.addEventListener('beforeunload', (event) => {
        if (hasUnsavedChanges || pendingSavePromise || saveTimer) { event.preventDefault(); event.returnValue = ''; return; }
        releaseProjectPresence(); teardownCollab();
    });
    window.addEventListener('pagehide', () => { if (collabClient) { try { collabClient.disconnect(); } catch {} } });
    window.addEventListener('storyboard-before-logout', () => { releaseProjectPresence(); teardownCollab(); });
    async function applyRoute(route, options = {}) {
        const { syncHistory = true, replaceHistory = false, flushSave = true } = options, normalizedProjectId = normalizeProjectId(route?.projectId);
        if (['editor', 'rundown'].includes(route?.view) && normalizedProjectId) {
            const opened = await openProject(normalizedProjectId, { syncHistory: route.view === 'editor' ? syncHistory : false, replaceHistory, flushSave });
            if (opened && route.view === 'rundown') await openRundownView({ syncHistory, replaceHistory, flushSave: false });
            return;
        }
        await navigateToHome({ syncHistory, replaceHistory, flushSave });
    }
    const resolveInitialRoute = () => resolveRouteFromLocation();
    async function restoreInitialView() {
        const initialRoute = resolveInitialRoute();
        try { await applyRoute(initialRoute, { syncHistory: true, replaceHistory: true, flushSave: false }); }
        catch (error) {
            if (initialRoute?.view === 'editor') {
                console.warn('Restore editor view failed:', error);
                return applyRoute({ view: 'home' }, { syncHistory: true, replaceHistory: true, flushSave: false });
            }
            throw error;
        }
    }
    window.addEventListener('popstate', (event) => {
        if (isShareMode) {
            return new URLSearchParams(window.location.search).get('view') === 'rundown' ? openRundownView({ syncHistory: false, flushSave: false }) : switchToEditor({ syncHistory: false });
        }
        const route = resolveRouteFromHistoryState(event.state) || resolveRouteFromLocation() || { view: 'home' };
        applyRoute(route, { syncHistory: false, replaceHistory: false, flushSave: true }).catch((error) => {
            console.error('History navigation failed:', error);
            applyRoute({ view: 'home' }, { syncHistory: true, replaceHistory: true, flushSave: false }).catch((err) => console.error('Fallback to home failed:', err));
        });
    });
    syncProjectHeaderWidth();
    if (appUser?.isAdmin) window.setInterval(() => { if (!homeView.classList.contains('hidden') && document.visibilityState === 'visible') refreshAdminPresence(); }, 5000);
    const initialViewPromise = isShareMode
        ? Promise.resolve().then(() => {
            saveConflictActive = false; applyProjectToEditor(accessContext.project); switchToEditor({ syncHistory: false });
            setLockBanner('匿名只读分享'); applyEditorAccess();
            if (new URLSearchParams(window.location.search).get('view') === 'rundown') return openRundownView({ syncHistory: false, flushSave: false });
        })
        : restoreInitialView();
    initialViewPromise
        .catch((error) => {
            console.error('Initialize app failed:', error);
            if (!isShareMode) applyRoute({ view: 'home' }, { syncHistory: true, replaceHistory: true, flushSave: false }).catch((err) => console.error('Fallback to home failed:', err));
        })
        .finally(() => clearPreloadViewClasses());
});
