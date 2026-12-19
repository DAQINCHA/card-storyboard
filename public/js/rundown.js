import { escapeHtml, plainTextToEditableHtml, sanitizeEditableHtml } from './editable-utils.js';
import { buildPrintImageUrlMap, waitForImagesDecoded } from './image-utils.js';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SUPPORT_LABELS = { 'Static固定': '三角架', 'HH手持': '手持', 'Dolly轨道': '轨道', 'Gimbal稳定器': '稳定器' };
const TABLE_COLS = '<th>顺序</th><th>时间</th><th>画面</th><th>镜头参数</th><th>场次</th><th>画面内容</th><th>备注</th>';
const INLINE_HTML_CACHE = new Map();
let inlineTemplateDoc = null, inlineTemplate = null;

const clone = (v) => JSON.parse(JSON.stringify(v));
const trimStr = (v) => (typeof v === 'string' ? v.trim() : (v ? String(v).trim() : ''));
const randomId = (p) => (globalThis.crypto?.randomUUID ? `${p}-${globalThis.crypto.randomUUID()}` : `${p}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
const pushUnique = (arr, raw) => { const v = trimStr(raw); if (v && !arr.includes(v)) arr.push(v); };
const localIsoDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (val, n) => { const d = ISO_DATE_RE.test(val) ? new Date(`${val}T12:00:00`) : new Date(); d.setDate(d.getDate() + n); return localIsoDate(d); };
const timeMinutes = (v) => (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(v || '')) ? (+v.slice(0, 2)) * 60 + (+v.slice(3)) : null);
const toChineseSupportLabel = (raw = '') => { const v = trimStr(raw); if (!v) return ''; return SUPPORT_LABELS[v] || v.replace(/[A-Za-z\s]/g, '').trim() || v; };
const normalizeRundown = (v) => ({ version: 1, days: Array.isArray(v?.days) ? clone(v.days) : [] });

function durationLabel(startTime, endTime) {
    const s = timeMinutes(startTime), e = timeMinutes(endTime);
    if (s === null || e === null || e <= s) return '';
    const h = Math.floor((e - s) / 60), m = (e - s) % 60;
    return !h ? `${m} 分钟` : (m ? `${h} 小时 ${m} 分钟` : `${h} 小时`);
}

function appendRichTextEntry(entries, text, htmlValue) {
    const html = typeof htmlValue === 'string' ? htmlValue.trim() : '';
    if (!text) return;
    for (let i = 0; i < entries.length; i += 1) if (entries[i].text === text && entries[i].html === html) return;
    entries.push({ text, html });
}

export function buildShotUnits(shots) {
    const units = [], unitsById = new Map(), list = Array.isArray(shots) ? shots : [];
    let sceneIndex = -1, sceneLabel = '第1场', nextShotNumber = 1;
    for (let i = 0; i < list.length; i += 1) {
        const shot = list[i];
        if (!shot || typeof shot !== 'object') continue;
        if (shot.type === 'scene-divider') { sceneIndex += 1; sceneLabel = trimStr(shot.label) || `第${sceneIndex + 1}场`; continue; }
        const id = trimStr(shot.shotUnitId) || `legacy-${nextShotNumber}-${units.length}`;
        let unit = unitsById.get(id);
        if (!unit) {
            unit = { id, number: nextShotNumber++, scene: sceneLabel, cards: [], colors: [], images: [], actions: [], notes: [], actionEntries: [], noteEntries: [], shotSizes: [], cameraMovements: [], supports: [], vfx: false };
            unitsById.set(id, unit); units.push(unit);
        }
        const action = trimStr(shot.action), dialogue = trimStr(shot.dialogue);
        unit.cards.push(shot);
        pushUnique(unit.colors, shot.headerColor);
        pushUnique(unit.images, shot.hasImage ? shot.imageSrc : '');
        pushUnique(unit.actions, action);
        pushUnique(unit.notes, dialogue);
        appendRichTextEntry(unit.actionEntries, action, shot.actionHtml);
        appendRichTextEntry(unit.noteEntries, dialogue, shot.dialogueHtml);
        pushUnique(unit.shotSizes, shot.shotSize);
        pushUnique(unit.cameraMovements, shot.cameraMovement);
        pushUnique(unit.supports, toChineseSupportLabel(shot.move));
        if (shot.vfx) unit.vfx = true;
    }
    return { units, unitsById };
}

const colorSwatches = (colors, cls = '') => `<span class="rundown-color-swatches ${cls}">${(colors.length ? colors : ['#fffdf8']).map((c) => `<i style="--swatch:${escapeHtml(c)}"></i>`).join('')}</span>`;
const unitContent = (u) => [u.actions.map((v, i) => (u.actions.length > 1 ? `${i + 1}. ${v}` : v)).join(' / '), u.notes.join(' / ')].filter(Boolean).join(' · ');

function editableHtmlToInlineHtml(value) {
    const key = typeof value === 'string' ? value : String(value ?? '');
    if (INLINE_HTML_CACHE.has(key)) return INLINE_HTML_CACHE.get(key);
    if (!inlineTemplate || inlineTemplateDoc !== document) {
        inlineTemplateDoc = document; inlineTemplate = document.createElement('template'); INLINE_HTML_CACHE.clear();
    }
    inlineTemplate.innerHTML = sanitizeEditableHtml(key);
    const parts = [];
    let hasVisual = false, lastBreak = false;
    const addBreak = () => { if (hasVisual && !lastBreak) parts.push('<br>'); hasVisual = true; lastBreak = true; };
    const walk = (nodes) => {
        for (const node of nodes) {
            if (node.nodeType === Node.TEXT_NODE) {
                if (node.textContent) { parts.push(escapeHtml(node.textContent)); hasVisual = true; lastBreak = false; }
            } else if (node.nodeType === Node.ELEMENT_NODE) {
                const tag = node.tagName.toLowerCase();
                if (tag === 'br') { addBreak(); continue; }
                if (tag === 'div') addBreak();
                if (tag === 'span' && node.style?.color) { parts.push(`<span style="color:${escapeHtml(node.style.color)}">`); walk(node.childNodes); parts.push('</span>'); }
                else walk(node.childNodes);
            }
        }
    };
    walk(inlineTemplate.content.childNodes); inlineTemplate.innerHTML = '';
    const result = parts.join('');
    if (INLINE_HTML_CACHE.size >= 500) INLINE_HTML_CACHE.clear();
    INLINE_HTML_CACHE.set(key, result);
    return result;
}

function renderRichTextEntry(entry) {
    const rich = entry.html ? editableHtmlToInlineHtml(entry.html) : '';
    return rich.replace(/<[^>]*>/g, '').trim() ? rich : plainTextToEditableHtml(entry.text);
}

export function unitCardColumnHtml(unit, type, renderEntry = renderRichTextEntry) {
    const textKey = type === 'note' ? 'dialogue' : 'action', htmlKey = type === 'note' ? 'dialogueHtml' : 'actionHtml';
    const cards = Array.isArray(unit?.cards) ? unit.cards : [];
    if (!cards.length) return '—';
    const multiple = cards.length > 1;
    const entries = cards.map((card, i) => {
        const entry = { text: trimStr(card?.[textKey]), html: typeof card?.[htmlKey] === 'string' ? card[htmlKey].trim() : '' };
        const content = entry.text || entry.html ? renderEntry(entry) : '—';
        const num = multiple ? `<span class="rundown-card-index" aria-hidden="true">${i + 1}.</span>` : '';
        return `<div class="rundown-card-entry"${multiple ? ` aria-label="卡片 ${i + 1}"` : ''}>${num}<div class="rundown-card-entry-content">${content}</div></div>`;
    }).join('');
    return `<div class="rundown-card-entries is-${type}${multiple ? ' has-multiple' : ''}">${entries}</div>`;
}

function unitParametersHtml(unit, cls = '') {
    const rows = [['设备', unit.supports.join(' / ')], ['景别', unit.shotSizes.join(' / ')], ['运镜', unit.cameraMovements.join(' / ')], ['VFX', unit.vfx ? '是' : '否']].filter(([, v]) => v);
    return rows.length ? `<div class="rundown-parameter-list ${cls}">${rows.map(([l, v]) => `<div><span>${escapeHtml(l)}</span><strong>${escapeHtml(v)}</strong></div>`).join('')}</div>` : '—';
}

function shotColumnsHtml(unit, thumbClass, resolveSrc = (s) => s, withTdClass = false) {
    const imgs = unit.images.map((s) => `<img src="${escapeHtml(resolveSrc(s))}" alt="">`).join('') || '<span>无图</span>';
    const thumbs = `<div class="${thumbClass}${unit.images.length > 1 ? ' has-multiple' : ''}${unit.images.length > 3 ? ' has-many' : ''}">${imgs}</div>`;
    const c = (name) => (withTdClass ? ` class="${name}"` : '');
    return `<td${c('rundown-shot-cell')}>${thumbs}</td><td${c('rundown-parameters-cell')}>${unitParametersHtml(unit, withTdClass ? '' : 'print')}</td>`
        + `<td>${escapeHtml(unit.scene)}</td><td${c('rundown-content-cell')}>${unitCardColumnHtml(unit, 'action')}</td><td${c('rundown-note-cell')}>${unitCardColumnHtml(unit, 'note')}</td>`;
}

const isItemInvalid = (it) => { const s = timeMinutes(it.startTime), e = timeMinutes(it.endTime); return s === null || e === null || e <= s; };

function overlapItemIds(day) {
    const valid = [], ids = new Set();
    for (const item of day.items || []) {
        const s = timeMinutes(item.startTime), e = timeMinutes(item.endTime);
        if (s !== null && e !== null && e > s) valid.push({ id: item.id, s, e });
    }
    let maxEnd = -Infinity, minStart = Infinity;
    for (let i = 0; i < valid.length; i += 1) { if (valid[i].s < maxEnd) ids.add(valid[i].id); if (valid[i].e > maxEnd) maxEnd = valid[i].e; }
    for (let i = valid.length - 1; i >= 0; i -= 1) { if (minStart < valid[i].e) ids.add(valid[i].id); if (valid[i].s < minStart) minStart = valid[i].s; }
    return ids;
}

function mobileTimeHtml(item) {
    const s = String(item.startTime || ''), e = String(item.endTime || ''), dur = durationLabel(s, e);
    return (s || e) ? `<span class="rundown-mobile-time">${escapeHtml(`${s || '--:--'} – ${e || '--:--'}`)}${dur ? `<small>${escapeHtml(dur)}</small>` : ''}</span>` : '';
}

function mobileUnitParamsHtml(u) {
    const parts = [u.scene && `场次 <strong>${escapeHtml(u.scene)}</strong>`, u.supports.length && `支撑 <strong>${escapeHtml(u.supports.join(' / '))}</strong>`,
        u.shotSizes.length && `景别 <strong>${escapeHtml(u.shotSizes.join(' / '))}</strong>`, u.cameraMovements.length && `运镜 <strong>${escapeHtml(u.cameraMovements.join(' / '))}</strong>`, u.vfx && '<strong>VFX</strong>'].filter(Boolean);
    return parts.length ? `<div class="rundown-mobile-params">${parts.map((p) => `<span>${p}</span>`).join('')}</div>` : '';
}

const colorDot = (c = '') => `<span class="rundown-color-filter-dot${c ? '' : ' is-all'}"${c ? ` style="--filter-color:${escapeHtml(c)}"` : ''} aria-hidden="true"></span>`;

const SELECTORS = {
    title: '#rundown-project-title', saveState: '#rundown-save-state', undo: '#rundown-undo-btn', redo: '#rundown-redo-btn',
    back: '#rundown-back-btn', addDay: '#rundown-add-day-btn', export: '#rundown-export-btn', readonlyBanner: '#rundown-readonly-banner',
    search: '#rundown-search', sceneFilter: '#rundown-scene-filter', colorFilter: '#rundown-color-filter',
    colorFilterValue: '#rundown-color-filter-value', colorFilterMenu: '#rundown-color-filter-menu', targetDay: '#rundown-target-day',
    addFiltered: '#rundown-add-filtered-btn', pool: '#rundown-shot-pool', unscheduledCount: '#rundown-unscheduled-count',
    summary: '#rundown-summary', validation: '#rundown-validation-summary', days: '#rundown-days', empty: '#rundown-empty'
};

export function createRundownController({
    view, printRoot, onBack, onChange, onUndo, onRedo, onCommitInput, onPreviewImages, onBeforePrint, onAfterPrint
}) {
    const el = Object.fromEntries(Object.entries(SELECTORS).map(([k, s]) => [k, view.querySelector(s)]));
    const mobileQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 768px)') : null;
    const isMobile = () => Boolean(mobileQuery?.matches);
    const isHidden = () => view.classList.contains('hidden');

    let project = null, rundown = normalizeRundown(), shotUnits = [], shotUnitsById = new Map();
    let readOnly = true, activeDrag = null, previousDocumentTitle = '', activePrintBlobRevoker = null, isPreparingPrint = false;
    let colorFilterOptions = [], historyUiState = { canUndo: false, canRedo: false, undoTitle: '撤销', redoTitle: '重做' };

    const sortedDays = () => [...rundown.days].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    const findDay = (id) => rundown.days.find((d) => d.id === id) || null;
    const findItem = (dayId, itemId) => findDay(dayId)?.items?.find((i) => i.id === itemId) || null;

    function setProject(nextProject) {
        project = nextProject;
        const aspect = ['16/9', '4/3', '2.35/1'].includes(project?.aspectRatio) ? project.aspectRatio : '16/9';
        const cssAspect = aspect.replace('/', ' / ');
        view.style.setProperty('--rundown-shot-aspect', cssAspect);
        printRoot.style.setProperty('--rundown-shot-aspect', cssAspect);
        el.title.textContent = nextProject?.name || 'Rundown';
        ({ units: shotUnits, unitsById: shotUnitsById } = buildShotUnits(nextProject?.shots));
    }

    function analyzeRundown() {
        const allShotIds = new Set(), validIds = new Set(), dates = new Set(), fatal = [];
        let totalItems = 0, eventCount = 0, overlapCount = 0;
        rundown.days.forEach((day, dayIdx) => {
            const date = day.date || '';
            if (!ISO_DATE_RE.test(date)) fatal.push(`DAY ${dayIdx + 1} 缺少日期`);
            else { if (dates.has(date)) fatal.push(`拍摄日期 ${date} 重复`); dates.add(date); }
            overlapCount += overlapItemIds(day).size;
            (day.items || []).forEach((item, itemIdx) => {
                totalItems += 1;
                if (item.type === 'event') {
                    eventCount += 1;
                    if (!trimStr(item.title)) fatal.push(`${date || `DAY ${dayIdx + 1}`} 第 ${itemIdx + 1} 项缺少事项名称`);
                } else if (item.type === 'shot') {
                    allShotIds.add(item.shotUnitId);
                    if (shotUnitsById.has(item.shotUnitId)) validIds.add(item.shotUnitId);
                }
                if (isItemInvalid(item)) fatal.push(`${date || `DAY ${dayIdx + 1}`} 第 ${itemIdx + 1} 项时间无效`);
            });
        });
        return { allShotIds, validIds, totalItems, eventCount, fatal, overlapCount, unscheduledCount: Math.max(0, shotUnits.length - validIds.size) };
    }

    function filteredUnscheduledUnits(validIds) {
        const q = el.search.value.trim().toLowerCase(), scene = el.sceneFilter.value, color = el.colorFilter.value;
        return shotUnits.filter((u) => !validIds.has(u.id)
            && (!q || [u.number, u.scene, ...u.actions, ...u.notes, ...u.shotSizes, ...u.cameraMovements, ...u.supports].join(' ').toLowerCase().includes(q))
            && (!scene || u.scene === scene) && (!color || u.colors.includes(color)));
    }

    function updateStatusBars(stats = analyzeRundown()) {
        el.summary.textContent = stats.totalItems ? `${rundown.days.length} 个拍摄日 · ${stats.validIds.size}/${shotUnits.length} 个镜头已安排 · ${stats.eventCount} 个现场事项` : '尚未安排拍摄';
        const msgs = [stats.fatal.length && `${stats.fatal.length} 项信息需要补全`, stats.overlapCount && '存在时间重叠或倒序', stats.unscheduledCount && `还有 ${stats.unscheduledCount} 个镜头未安排`].filter(Boolean);
        el.validation.textContent = msgs.join(' · ');
        el.validation.classList.toggle('hidden', msgs.length === 0);
        el.validation.classList.toggle('has-error', stats.fatal.length > 0);
    }

    const emitChange = (meta = {}) => { onChange?.(clone(rundown), meta); updateStatusBars(); };
    const commit = (label) => { emitChange({ label, immediate: true }); render(); };

    function setColorFilterExpanded(expanded, focusOption = false) {
        el.colorFilter.setAttribute('aria-expanded', String(expanded));
        el.colorFilterMenu.hidden = !expanded;
        if (expanded && focusOption) (el.colorFilterMenu.querySelector('[aria-selected="true"]') || el.colorFilterMenu.querySelector('[role="option"]'))?.focus();
    }

    function syncColorFilterSelection(value) {
        const norm = colorFilterOptions.includes(value) ? value : '', idx = colorFilterOptions.indexOf(norm);
        el.colorFilter.value = norm;
        el.colorFilterValue.innerHTML = `${colorDot(norm)}<span>${idx >= 0 ? `色组 ${idx + 1}` : '全部颜色'}</span>`;
        el.colorFilterMenu.querySelectorAll('[role="option"]').forEach((opt) => opt.setAttribute('aria-selected', String(opt.dataset.color === norm)));
    }

    function buildFilterOptions() {
        const curScene = el.sceneFilter.value, curColor = el.colorFilter.value, sceneSet = new Set(), colorSet = new Set();
        for (const u of shotUnits) { if (u.scene) sceneSet.add(u.scene); for (const c of u.colors) colorSet.add(c); }
        const scenes = [...sceneSet], colors = [...colorSet];
        colorFilterOptions = colors;
        el.sceneFilter.innerHTML = '<option value="">全部场次</option>' + scenes.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');
        const opt = (c, label) => `<button class="rundown-color-filter-option" type="button" role="option" tabindex="-1" data-color="${escapeHtml(c)}"><span class="rundown-color-filter-option-label">${colorDot(c)}<span>${label}</span></span><span class="rundown-color-filter-check" aria-hidden="true">✓</span></button>`;
        el.colorFilterMenu.innerHTML = opt('', '全部颜色') + colors.map((c, i) => opt(c, `色组 ${i + 1}`)).join('');
        if (scenes.includes(curScene)) el.sceneFilter.value = curScene;
        syncColorFilterSelection(curColor);
    }

    function renderPool(stats = analyzeRundown()) {
        const units = filteredUnscheduledUnits(stats.validIds);
        el.unscheduledCount.textContent = String(stats.unscheduledCount);
        el.pool.innerHTML = units.length ? units.map((u) => `<article class="rundown-pool-card" data-shot-unit-id="${escapeHtml(u.id)}">`
            + `<span class="rundown-pool-drag" draggable="${readOnly ? 'false' : 'true'}" title="拖入拍摄日">⋮⋮</span>`
            + `<div class="rundown-pool-thumbs">${u.images.slice(0, 3).map((s) => `<img src="${escapeHtml(s)}" alt="">`).join('') || '<span>无图</span>'}</div>`
            + `<div class="rundown-pool-copy"><strong>${colorSwatches(u.colors)} SHOT #${u.number}</strong><span>${escapeHtml(u.scene)}</span><p>${escapeHtml(unitContent(u) || '暂无动作描述')}</p></div>`
            + `<button class="rundown-pool-add" type="button" ${readOnly ? 'disabled' : ''}>加入</button></article>`).join('')
            : '<p class="rundown-pool-empty">当前筛选下没有未安排镜头。</p>';
    }

    function renderItem(day, item, overlaps) {
        const unit = item.type === 'shot' ? shotUnitsById.get(item.shotUnitId) : null;
        const invalid = isItemInvalid(item) || (item.type === 'event' && !trimStr(item.title));
        const warnCls = invalid ? ' has-error' : (overlaps.has(item.id) ? ' has-warning' : ''), dis = readOnly ? 'disabled' : '';
        const cells = item.type === 'shot'
            ? (unit ? shotColumnsHtml(unit, 'rundown-row-thumbs', (s) => s, true) : '<td colspan="5" class="rundown-missing-shot">关联镜头已不存在</td>')
            : `<td class="rundown-event-cell" colspan="5"><input class="rundown-event-title" data-field="title" type="text" maxlength="240" value="${escapeHtml(item.title || '')}" placeholder="集合、布光、转场、午餐…" ${dis}></td>`;
        const label = unit ? `${colorSwatches(unit.colors)}<strong>SHOT #${unit.number}</strong>` : `<strong>${item.type === 'event' ? '事项' : '镜头缺失'}</strong>`;
        return `<tr class="rundown-item-row${warnCls}" data-day-id="${escapeHtml(day.id)}" data-item-id="${escapeHtml(item.id)}">`
            + `<td class="rundown-order-cell"><div class="rundown-order-controls"><span class="rundown-item-drag" draggable="${readOnly ? 'false' : 'true'}" title="拖动整行排序">⋮⋮</span></div><div class="rundown-order-label">${label}</div></td>`
            + `<td class="rundown-time-cell"><div class="rundown-time-fields"><input data-field="startTime" type="time" value="${escapeHtml(item.startTime || '')}" ${dis}><span>—</span><input data-field="endTime" type="time" value="${escapeHtml(item.endTime || '')}" ${dis}></div>`
            + `<small>${escapeHtml(durationLabel(item.startTime, item.endTime) || '请填写有效时段')}</small></td>${cells}`
            + `<td class="rundown-row-actions"><button data-action="remove-item" type="button" title="移出日程" ${dis}>×</button></td></tr>`;
    }

    function mobileCardHtml(item) {
        if (item.type === 'event') {
            const title = trimStr(item.title);
            return `<article class="rundown-mobile-event-card">${mobileTimeHtml(item)}${title ? `<span class="rundown-mobile-event-title">${escapeHtml(title)}</span>` : ''}</article>`;
        }
        const unit = shotUnitsById.get(item.shotUnitId);
        if (!unit) return `<article class="rundown-mobile-missing">${mobileTimeHtml(item)}关联镜头已不存在</article>`;
        const thumbs = unit.images.length ? `<div class="rundown-mobile-thumbs${unit.images.length > 1 ? ' has-multiple' : ''}">${unit.images.map((s, i) => `<img class="rundown-mobile-thumb" src="${escapeHtml(s)}" alt="SHOT #${unit.number} 参考图" data-image-index="${i}" loading="lazy">`).join('')}</div>` : '';
        return `<article class="rundown-mobile-shot-card" data-shot-number="${escapeHtml(unit.number)}"><div class="rundown-mobile-top">${mobileTimeHtml(item) || '<span class="rundown-mobile-time"></span>'}`
            + `<span class="rundown-mobile-shot-label">${colorSwatches(unit.colors)}SHOT #${unit.number}</span></div>${thumbs}${mobileUnitParamsHtml(unit)}`
            + `${unit.actionEntries.length ? `<div class="rundown-mobile-text">${unitCardColumnHtml(unit, 'action')}</div>` : ''}${unit.noteEntries.length ? `<div class="rundown-mobile-text is-note">${unitCardColumnHtml(unit, 'note')}</div>` : ''}</article>`;
    }

    function renderDays() {
        const days = sortedDays(), mobile = isMobile(), dis = readOnly ? 'disabled' : '';
        el.empty.classList.toggle('hidden', days.length > 0);
        const nav = mobile && days.length >= 2 ? `<div class="rundown-mobile-day-nav">${days.map((d, i) => `<button type="button" class="rundown-mobile-day-chip" data-scroll-day="${escapeHtml(d.id)}">DAY ${i + 1} · ${escapeHtml(d.date || '--')}</button>`).join('')}</div>` : '';
        el.days.innerHTML = nav + days.map((day, idx) => {
            const items = Array.isArray(day.items) ? day.items : [];
            if (mobile) {
                return `<section class="rundown-day-card" data-day-id="${escapeHtml(day.id)}"><div class="rundown-day-header-mobile"><span class="rundown-mobile-day-label">DAY ${idx + 1}</span>`
                    + `<span class="rundown-mobile-day-meta">${escapeHtml(day.date || '未设置日期')} · ${items.length} 项</span></div><div class="rundown-mobile-list">${items.map(mobileCardHtml).join('') || '<p class="rundown-mobile-empty">本日暂无安排</p>'}</div></section>`;
            }
            const overlaps = overlapItemIds(day);
            return `<section class="rundown-day-card" data-day-id="${escapeHtml(day.id)}"><header class="rundown-day-header"><div><span>DAY ${idx + 1}</span><input class="rundown-day-date" type="date" value="${escapeHtml(day.date || '')}" ${dis}></div>`
                + `<div><span>${items.length} 项</span><button data-action="add-event" class="secondary-btn compact-btn" type="button" ${dis}>添加事项</button><button data-action="delete-day" class="rundown-text-button danger" type="button" ${dis}>删除拍摄日</button></div></header>`
                + `<div class="rundown-table-wrap" data-day-dropzone="${escapeHtml(day.id)}"><table class="rundown-table"><thead><tr>${TABLE_COLS}<th></th></tr></thead>`
                + `<tbody>${items.map((it) => renderItem(day, it, overlaps)).join('')}${items.length ? '' : '<tr class="rundown-drop-placeholder"><td colspan="8">把镜头拖到这里，或添加一个现场事项</td></tr>'}</tbody></table></div></section>`;
        }).join('');
    }

    function syncHistoryButtons() {
        for (const [btn, canDo, title] of [[el.undo, historyUiState.canUndo, historyUiState.undoTitle || '撤销'], [el.redo, historyUiState.canRedo, historyUiState.redoTitle || '重做']]) {
            if (btn) { btn.disabled = readOnly || !canDo; btn.title = title; btn.setAttribute('aria-label', title); }
        }
    }

    function applyReadOnlyState() {
        view.classList.toggle('is-readonly', readOnly); el.readonlyBanner.classList.toggle('hidden', !readOnly);
        el.addDay.disabled = readOnly; el.addFiltered.disabled = readOnly; syncHistoryButtons();
    }

    function render() {
        buildFilterOptions();
        const days = sortedDays(), cur = el.targetDay.value;
        el.targetDay.innerHTML = days.length ? days.map((d) => `<option value="${escapeHtml(d.id)}">${escapeHtml(d.date || '未设置日期')}</option>`).join('') : '<option value="">请先添加拍摄日</option>';
        if (days.some((d) => d.id === cur)) el.targetDay.value = cur;
        const stats = analyzeRundown();
        renderPool(stats); renderDays(); updateStatusBars(stats); applyReadOnlyState();
    }

    function addShotToDay(shotUnitId, dayId, targetIndex = null) {
        if (readOnly || analyzeRundown().allShotIds.has(shotUnitId)) return;
        const day = findDay(dayId);
        if (!day || !shotUnitsById.has(shotUnitId)) return;
        const items = day.items || (day.items = []), item = { id: randomId('rundown-item'), type: 'shot', shotUnitId, startTime: '', endTime: '', setupLabel: '' };
        if (Number.isInteger(targetIndex)) items.splice(targetIndex, 0, item); else items.push(item);
        commit('安排镜头到日程');
    }

    function moveItem(srcDayId, itemId, dstDayId, targetIndex) {
        const src = findDay(srcDayId), dst = findDay(dstDayId), srcIdx = src?.items?.findIndex((i) => i.id === itemId) ?? -1;
        if (!dst || srcIdx < 0) return;
        const [item] = src.items.splice(srcIdx, 1);
        let idx = Number.isInteger(targetIndex) ? targetIndex : dst.items.length;
        if (src === dst && srcIdx < idx) idx -= 1;
        dst.items.splice(Math.max(0, idx), 0, item);
        commit('调整日程顺序');
    }

    const clearDropTargets = () => el.days.querySelectorAll('.is-drop-before, .is-drop-after, .is-drop-active').forEach((n) => n.classList.remove('is-drop-before', 'is-drop-after', 'is-drop-active'));
    const endDrag = () => { el.pool.querySelectorAll('.is-dragging').forEach((n) => n.classList.remove('is-dragging')); el.days.querySelectorAll('.is-dragging').forEach((n) => n.classList.remove('is-dragging')); clearDropTargets(); activeDrag = null; };

    function startDrag(event, handleSel, itemSel, buildData, offset) {
        const handle = event.target.closest(handleSel);
        if (!handle || readOnly) return event.preventDefault();
        const node = handle.closest(itemSel);
        activeDrag = buildData(node);
        node?.classList.add('is-dragging');
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', activeDrag.shotUnitId || activeDrag.itemId || 'rundown');
        if (node) event.dataTransfer.setDragImage(node, offset, Math.min(offset, node.offsetHeight / 2));
    }

    function refreshDayValidation(dayId) {
        const day = findDay(dayId);
        if (!day) return;
        const overlapIds = overlapItemIds(day), itemMap = new Map((day.items || []).map((it) => [it.id, it]));
        el.days.querySelectorAll(`.rundown-item-row[data-day-id="${CSS.escape(dayId)}"]`).forEach((row) => {
            const item = itemMap.get(row.dataset.itemId);
            if (!item) return;
            const invalid = isItemInvalid(item) || (item.type === 'event' && !trimStr(item.title));
            row.classList.toggle('has-error', invalid); row.classList.toggle('has-warning', !invalid && overlapIds.has(item.id));
        });
    }

    function buildPrintHtml(urlMap = null) {
        // unit.images 里可能是相对路径，而图片映射是按 img 解析后的绝对地址建的，两种都试一下
        const resolveSrc = (src) => {
            if (!urlMap || typeof urlMap.get !== 'function') return src;
            const direct = urlMap.get(src);
            if (direct) return direct;
            try { return urlMap.get(new URL(src, window.location.href).href) || src; } catch { return src; }
        };
        return sortedDays().map((day, i) => {
            const items = Array.isArray(day.items) ? day.items : [];
            return `<section class="rundown-print-day"><header><div><span>拍摄计划 · DAY ${i + 1}</span><h1>${escapeHtml(project?.name || '未命名项目')}</h1></div>`
                + `<div><strong>${escapeHtml(day.date)}</strong><small>${items.length} 项</small></div></header><table><thead><tr>${TABLE_COLS}</tr></thead><tbody>` + items.map((item) => {
                    const timeTd = `<td><b>${escapeHtml(item.startTime)}–${escapeHtml(item.endTime)}</b><small>${escapeHtml(durationLabel(item.startTime, item.endTime))}</small></td>`;
                    if (item.type === 'event') return `<tr class="rundown-print-event"><td><b>事项</b></td>${timeTd}<td colspan="5">${escapeHtml(item.title)}</td></tr>`;
                    const unit = shotUnitsById.get(item.shotUnitId);
                    return unit ? `<tr><td>${colorSwatches(unit.colors, 'print')}<b>SHOT #${unit.number}</b></td>${timeTd}${shotColumnsHtml(unit, 'rundown-print-thumbs', resolveSrc, false)}</tr>` : '';
                }).join('') + '</tbody></table></section>';
        }).join('');
    }

    function releaseActivePrintBlobs() { if (typeof activePrintBlobRevoker === 'function') { try { activePrintBlobRevoker(); } catch { /* ignore */ } } activePrintBlobRevoker = null; }

    function cleanupPrintState() {
        document.body.classList.remove('printing-rundown'); printRoot.setAttribute('aria-hidden', 'true'); printRoot.innerHTML = '';
        document.getElementById('rundown-print-page-style')?.remove();
        if (previousDocumentTitle) document.title = previousDocumentTitle;
        previousDocumentTitle = ''; releaseActivePrintBlobs(); el.export.disabled = false; onAfterPrint?.();
    }

    async function exportPdf() {
        const stats = analyzeRundown();
        if (!stats.totalItems) return window.alert('请先安排至少一个镜头或现场事项。');
        if (stats.fatal.length) return window.alert(`请先修正以下信息：\n${stats.fatal.slice(0, 8).join('\n')}`);
        const warns = [stats.unscheduledCount && `还有 ${stats.unscheduledCount} 个镜头未安排`, stats.overlapCount && '日程中存在时间重叠或倒序'].filter(Boolean);
        if ((warns.length && !window.confirm(`${warns.join('；')}。\n\n仍然导出当前 Rundown 吗？`)) || isPreparingPrint) return;
        isPreparingPrint = true; el.export.disabled = true;
        try {
            const { urlMap, revokeAll } = await buildPrintImageUrlMap([...view.querySelectorAll('img'), ...document.querySelectorAll('#storyboard-grid img.shot-image-preview')]);
            releaseActivePrintBlobs(); activePrintBlobRevoker = revokeAll;
            printRoot.innerHTML = buildPrintHtml(urlMap); printRoot.setAttribute('aria-hidden', 'false');
            if (!document.getElementById('rundown-print-page-style')) {
                const s = document.createElement('style'); s.id = 'rundown-print-page-style';
                s.textContent = '@media print { @page { size: A4 landscape; margin: 8mm; } }'; document.head.appendChild(s);
            }
            previousDocumentTitle = document.title;
            const dates = sortedDays().map((d) => d.date).filter(Boolean);
            document.title = `${project?.name || '项目'}-Rundown-${dates[0] || ''}${dates.length > 1 ? `-${dates.at(-1)}` : ''}`;
            document.body.classList.add('printing-rundown'); await waitForImagesDecoded(printRoot); onBeforePrint?.();
            await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30))); window.print();
        } catch (error) { console.error('Export rundown PDF failed:', error); cleanupPrintState(); window.alert('导出 Rundown PDF 失败，请稍后重试。'); }
        finally { isPreparingPrint = false; el.export.disabled = false; }
    }

    const onClick = (k, fn) => el[k]?.addEventListener('click', fn);
    onClick('back', () => onBack?.()); onClick('undo', () => onUndo?.()); onClick('redo', () => onRedo?.()); onClick('export', exportPdf);
    onClick('addDay', () => {
        if (readOnly) return;
        const dates = rundown.days.map((d) => d.date).filter((v) => ISO_DATE_RE.test(v)).sort();
        const day = { id: randomId('rundown-day'), date: dates.length ? addDays(dates.at(-1), 1) : localIsoDate(), items: [] };
        rundown.days.push(day); commit('添加拍摄日'); el.targetDay.value = day.id;
    });
    [el.search, el.sceneFilter].forEach((c) => c.addEventListener('input', () => renderPool()));
    onClick('colorFilter', () => { const exp = el.colorFilter.getAttribute('aria-expanded') === 'true'; setColorFilterExpanded(!exp, !exp); });
    el.colorFilter.addEventListener('keydown', (e) => {
        if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
        e.preventDefault(); setColorFilterExpanded(true, true);
        if (e.key === 'ArrowUp') el.colorFilterMenu.querySelector('[role="option"]:last-child')?.focus();
    });
    el.colorFilterMenu.addEventListener('click', (e) => {
        const opt = e.target.closest('[role="option"]');
        if (opt) { syncColorFilterSelection(opt.dataset.color || ''); setColorFilterExpanded(false); el.colorFilter.focus(); renderPool(); }
    });
    el.colorFilterMenu.addEventListener('keydown', (e) => {
        const opts = [...el.colorFilterMenu.querySelectorAll('[role="option"]')], idx = opts.indexOf(document.activeElement);
        const moves = { ArrowDown: (idx + 1) % opts.length, ArrowUp: (idx - 1 + opts.length) % opts.length, Home: 0, End: opts.length - 1 };
        if (e.key in moves) { e.preventDefault(); opts[moves[e.key]]?.focus(); }
        if (e.key === 'Escape') { e.preventDefault(); setColorFilterExpanded(false); el.colorFilter.focus(); }
        if (e.key === 'Tab') setColorFilterExpanded(false);
    });
    document.addEventListener('click', (e) => { if (!e.target.closest('.rundown-color-filter')) setColorFilterExpanded(false); });
    onClick('addFiltered', () => {
        const day = findDay(el.targetDay.value);
        if (!day) return window.alert('请先添加并选择一个拍摄日。');
        const units = filteredUnscheduledUnits(analyzeRundown().validIds), items = day.items || (day.items = []);
        units.forEach((u) => items.push({ id: randomId('rundown-item'), type: 'shot', shotUnitId: u.id, startTime: '', endTime: '', setupLabel: '' }));
        if (units.length) commit(`批量安排 ${units.length} 个镜头`);
    });
    el.pool.addEventListener('click', (e) => { const btn = e.target.closest('.rundown-pool-add'); if (btn) addShotToDay(btn.closest('[data-shot-unit-id]')?.dataset.shotUnitId, el.targetDay.value); });
    el.pool.addEventListener('dragstart', (e) => startDrag(e, '.rundown-pool-drag', '[data-shot-unit-id]', (c) => ({ source: 'pool', shotUnitId: c?.dataset.shotUnitId }), 24));
    el.pool.addEventListener('dragend', endDrag);
    el.days.addEventListener('dragstart', (e) => startDrag(e, '.rundown-item-drag', '.rundown-item-row', (r) => ({ source: 'schedule', dayId: r?.dataset.dayId, itemId: r?.dataset.itemId }), 32));
    el.days.addEventListener('dragend', endDrag);
    el.days.addEventListener('dragover', (e) => {
        const dz = e.target.closest('[data-day-dropzone]');
        if (!activeDrag || !dz) return;
        e.preventDefault(); e.dataTransfer.dropEffect = 'move'; clearDropTargets();
        dz.closest('.rundown-day-card')?.classList.add('is-drop-active');
        const row = e.target.closest('.rundown-item-row');
        if (row && !row.classList.contains('is-dragging')) { const rect = row.getBoundingClientRect(); row.classList.add(e.clientY > rect.top + rect.height / 2 ? 'is-drop-after' : 'is-drop-before'); }
    });
    el.days.addEventListener('drop', (e) => {
        const dz = e.target.closest('[data-day-dropzone]');
        if (!dz || !activeDrag || readOnly) return;
        e.preventDefault();
        const dayId = dz.dataset.dayDropzone, day = findDay(dayId), row = e.target.closest('.rundown-item-row');
        let idx = day ? day.items.length : 0;
        if (day && row) { const found = day.items.findIndex((i) => i.id === row.dataset.itemId); if (found >= 0) { const rect = row.getBoundingClientRect(); idx = e.clientY > rect.top + rect.height / 2 ? found + 1 : found; } }
        if (activeDrag.source === 'pool') addShotToDay(activeDrag.shotUnitId, dayId, idx); else moveItem(activeDrag.dayId, activeDrag.itemId, dayId, idx);
        endDrag();
    });
    el.days.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-scroll-day]');
        if (chip) { el.days.querySelector(`.rundown-day-card[data-day-id="${CSS.escape(chip.dataset.scrollDay)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
        const thumb = e.target.closest('.rundown-mobile-thumb');
        if (thumb && typeof onPreviewImages === 'function') {
            const all = Array.from(el.days.querySelectorAll('.rundown-mobile-thumb'));
            onPreviewImages(all.map((img) => {
                const c = img.closest('.rundown-mobile-shot-card');
                return { src: img.getAttribute('src') || '', shotNumber: c?.dataset.shotNumber || '', tags: c ? Array.from(c.querySelectorAll('.rundown-mobile-params span'), (n) => n.textContent.trim()).filter(Boolean) : [], action: c?.querySelector('.rundown-mobile-text:not(.is-note)')?.textContent.trim() || '', note: c?.querySelector('.rundown-mobile-text.is-note')?.textContent.trim() || '' };
            }), Math.max(all.indexOf(thumb), 0));
            return;
        }
        const action = e.target.closest('[data-action]')?.dataset.action;
        if (!action || readOnly) return;
        const row = e.target.closest('.rundown-item-row'), dayId = row?.dataset.dayId || e.target.closest('[data-day-id]')?.dataset.dayId;
        if (action === 'add-event') {
            const day = findDay(dayId);
            if (!day) return;
            const item = { id: randomId('rundown-item'), type: 'event', title: '', startTime: '', endTime: '', setupLabel: '' };
            (day.items || (day.items = [])).push(item); commit('添加现场事项');
            view.querySelector(`[data-item-id="${CSS.escape(item.id)}"] .rundown-event-title`)?.focus();
        } else if (action === 'remove-item') {
            const day = findDay(dayId);
            if (day) { day.items = (day.items || []).filter((i) => i.id !== row?.dataset.itemId); commit('移出日程项'); }
        } else if (action === 'delete-day') {
            const day = findDay(dayId);
            if (day?.items?.length && !window.confirm('删除这个拍摄日？镜头会回到未安排池，现场事项会被删除。')) return;
            rundown.days = rundown.days.filter((d) => d.id !== dayId); commit('删除拍摄日');
        }
    });
    el.days.addEventListener('change', (e) => {
        if (readOnly || !e.target.classList.contains('rundown-day-date')) return;
        const dayId = e.target.closest('[data-day-id]')?.dataset.dayId, val = e.target.value;
        if (val && rundown.days.some((d) => d.id !== dayId && d.date === val)) { window.alert('每个拍摄日期只能建立一个拍摄日。'); render(); return; }
        const day = findDay(dayId); if (!day) return; day.date = val; commit('修改拍摄日期');
    });
    el.days.addEventListener('input', (e) => {
        if (readOnly) return;
        const row = e.target.closest('.rundown-item-row'), field = e.target.dataset.field;
        const item = row && field ? findItem(row.dataset.dayId, row.dataset.itemId) : null;
        if (!item) return;
        item[field] = e.target.value;
        const dur = row.querySelector('.rundown-time-cell small');
        if (dur) dur.textContent = durationLabel(item.startTime, item.endTime) || '请填写有效时段';
        emitChange({ label: field === 'title' ? '编辑事项名称' : '修改日程时间', mergeKey: `rundown-${field === 'title' ? 'title' : 'time'}:${item.id}`, immediate: false });
        refreshDayValidation(row.dataset.dayId);
    });
    el.days.addEventListener('focusout', (e) => { if (!readOnly && e.target?.dataset?.field) onCommitInput?.(); });
    window.addEventListener('afterprint', () => { if (document.body.classList.contains('printing-rundown')) cleanupPrintState(); });
    mobileQuery?.addEventListener?.('change', () => { if (!isHidden()) renderDays(); });

    return {
        open(nextProject, options = {}) {
            setProject(nextProject); rundown = normalizeRundown(nextProject?.rundown); readOnly = Boolean(options.readOnly);
            el.search.value = ''; el.sceneFilter.value = ''; el.colorFilter.value = ''; setColorFilterExpanded(false); render();
        },
        setReadOnly(value) {
            const next = Boolean(value);
            if (next === readOnly) return;
            readOnly = next;
            if (isHidden()) { applyReadOnlyState(); return; }
            render();
        },
        setSaveState(value) {
            const displayState = value === 'error' ? 'error' : (value === 'saved' ? 'saved' : 'saving');
            el.saveState.textContent = displayState === 'error' ? '保存失败' : (displayState === 'saving' ? '保存中…' : '已保存');
            el.saveState.dataset.state = displayState;
        },
        acceptSavedRundown(value) { rundown = normalizeRundown(value); },
        setHistoryState(s = {}) { historyUiState = { canUndo: Boolean(s.canUndo), canRedo: Boolean(s.canRedo), undoTitle: s.undoTitle || '撤销', redoTitle: s.redoTitle || '重做' }; syncHistoryButtons(); },
        applyRundownState(nextRundown, nextProject = null) { if (nextProject) setProject(nextProject); rundown = normalizeRundown(nextRundown); if (!isHidden()) render(); },
        refreshProject(nextProject) { setProject(nextProject); if (!isHidden()) render(); },
        getRundown() { return clone(rundown); }
    };
}
