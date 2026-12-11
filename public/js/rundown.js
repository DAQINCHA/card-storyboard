import {
    plainTextToEditableHtml,
    sanitizeEditableHtml
} from './editable-utils.js';
import {
    buildPrintImageUrlMap,
    waitForImagesDecoded
} from './image-utils.js';

const EMPTY_RUNDOWN = Object.freeze({ version: 1, days: [] });

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function randomId(prefix) {
    if (globalThis.crypto?.randomUUID) return `${prefix}-${globalThis.crypto.randomUUID()}`;
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

function unique(values) {
    return [...new Set(values.map((value) => String(value || '').trim()).filter(Boolean))];
}

function localIsoDate(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function addDays(value, amount) {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date();
    date.setDate(date.getDate() + amount);
    return localIsoDate(date);
}

function timeMinutes(value) {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(value || ''))) return null;
    const [hours, minutes] = value.split(':').map(Number);
    return hours * 60 + minutes;
}

function durationLabel(startTime, endTime) {
    const start = timeMinutes(startTime);
    const end = timeMinutes(endTime);
    if (start === null || end === null || end <= start) return '';
    const total = end - start;
    const hours = Math.floor(total / 60);
    const minutes = total % 60;
    if (!hours) return `${minutes} 分钟`;
    return minutes ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
}

function toChineseSupportLabel(rawValue = '') {
    const value = String(rawValue || '').trim();
    const labels = {
        'Static固定': '三角架',
        'HH手持': '手持',
        'Dolly轨道': '轨道',
        'Gimbal稳定器': '稳定器'
    };
    if (labels[value]) return labels[value];
    const chineseOnly = value.replace(/[A-Za-z\s]/g, '').trim();
    return chineseOnly || value;
}

function normalizeRundown(value) {
    const source = value && typeof value === 'object' ? value : EMPTY_RUNDOWN;
    return {
        version: 1,
        days: Array.isArray(source.days) ? clone(source.days) : []
    };
}

function appendRichTextEntry(entries, plainValue, htmlValue) {
    const text = String(plainValue || '').trim();
    if (!text) return;
    const html = typeof htmlValue === 'string' ? htmlValue.trim() : '';
    if (entries.some((entry) => entry.text === text && entry.html === html)) return;
    entries.push({ text, html });
}

export function buildShotUnits(shots) {
    const units = [];
    const unitsById = new Map();
    let sceneIndex = -1;
    let sceneLabel = '第1场';
    let nextShotNumber = 1;

    (Array.isArray(shots) ? shots : []).forEach((shot) => {
        if (!shot || typeof shot !== 'object') return;
        if (shot.type === 'scene-divider') {
            sceneIndex += 1;
            sceneLabel = String(shot.label || '').trim() || `第${sceneIndex + 1}场`;
            return;
        }
        const shotUnitId = String(shot.shotUnitId || '').trim() || `legacy-${nextShotNumber}-${units.length}`;
        let unit = unitsById.get(shotUnitId);
        if (!unit) {
            unit = {
                id: shotUnitId,
                number: nextShotNumber,
                scene: sceneLabel,
                cards: [],
                colors: [],
                images: [],
                actions: [],
                notes: [],
                actionEntries: [],
                noteEntries: [],
                shotSizes: [],
                cameraMovements: [],
                supports: [],
                vfx: false
            };
            unitsById.set(shotUnitId, unit);
            units.push(unit);
            nextShotNumber += 1;
        }
        unit.cards.push(shot);
        unit.colors = unique([...unit.colors, shot.headerColor]);
        unit.images = unique([...unit.images, shot.hasImage ? shot.imageSrc : '']);
        unit.actions = unique([...unit.actions, shot.action]);
        unit.notes = unique([...unit.notes, shot.dialogue]);
        appendRichTextEntry(unit.actionEntries, shot.action, shot.actionHtml);
        appendRichTextEntry(unit.noteEntries, shot.dialogue, shot.dialogueHtml);
        unit.shotSizes = unique([...unit.shotSizes, shot.shotSize]);
        unit.cameraMovements = unique([...unit.cameraMovements, shot.cameraMovement]);
        unit.supports = unique([...unit.supports, toChineseSupportLabel(shot.move)]);
        unit.vfx = unit.vfx || Boolean(shot.vfx);
    });
    return { units, unitsById };
}

function unitSearchText(unit) {
    return [unit.number, unit.scene, ...unit.actions, ...unit.notes, ...unit.shotSizes, ...unit.cameraMovements, ...unit.supports]
        .join(' ')
        .toLowerCase();
}

function colorSwatches(colors, className = '') {
    return `<span class="rundown-color-swatches ${className}">${(colors.length ? colors : ['#fffdf8'])
        .map((color) => `<i style="--swatch:${escapeHtml(color)}"></i>`).join('')}</span>`;
}

function unitContentSections(unit) {
    const actions = unit.actions.map((value, index) => unit.actions.length > 1 ? `${index + 1}. ${value}` : value).join(' / ');
    const notes = unit.notes.join(' / ');
    return [
        actions ? { type: 'action', text: actions, entries: unit.actionEntries } : null,
        notes ? { type: 'note', text: notes, entries: unit.noteEntries } : null
    ].filter(Boolean);
}

function unitContent(unit) {
    return unitContentSections(unit).map((section) => section.text).join(' · ');
}

function editableHtmlToInlineHtml(value) {
    const sanitized = sanitizeEditableHtml(value);
    const template = document.createElement('template');
    template.innerHTML = sanitized;
    const parts = [];
    let hasVisualOutput = false;
    let lastWasBreak = false;

    function appendBreak() {
        if (hasVisualOutput && !lastWasBreak) parts.push('<br>');
        hasVisualOutput = true;
        lastWasBreak = true;
    }

    function appendNodes(nodes) {
        Array.from(nodes).forEach((node) => {
            if (node.nodeType === Node.TEXT_NODE) {
                const text = node.textContent || '';
                if (!text) return;
                parts.push(escapeHtml(text));
                hasVisualOutput = true;
                lastWasBreak = false;
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return;
            const tag = node.tagName.toLowerCase();
            if (tag === 'br') {
                appendBreak();
                return;
            }
            if (tag === 'div') appendBreak();
            if (tag === 'span' && node.style?.color) {
                parts.push(`<span style="color:${escapeHtml(node.style.color)}">`);
                appendNodes(node.childNodes);
                parts.push('</span>');
                return;
            }
            appendNodes(node.childNodes);
        });
    }

    appendNodes(template.content.childNodes);
    return parts.join('');
}

function renderRichTextEntry(entry) {
    const richHtml = entry.html ? editableHtmlToInlineHtml(entry.html) : '';
    const visibleRichText = richHtml.replace(/<[^>]*>/g, '').trim();
    return visibleRichText ? richHtml : plainTextToEditableHtml(entry.text);
}

export function unitCardColumnHtml(unit, type, renderEntry = renderRichTextEntry) {
    const config = type === 'note'
        ? { textKey: 'dialogue', htmlKey: 'dialogueHtml' }
        : { textKey: 'action', htmlKey: 'actionHtml' };
    const cards = Array.isArray(unit?.cards) ? unit.cards : [];
    if (!cards.length) return '—';
    const multiple = cards.length > 1;
    const entries = cards.map((card, index) => {
        const entry = {
            text: String(card?.[config.textKey] || '').trim(),
            html: typeof card?.[config.htmlKey] === 'string' ? card[config.htmlKey].trim() : ''
        };
        const content = entry.text || entry.html ? renderEntry(entry) : '—';
        const number = multiple
            ? `<span class="rundown-card-index" aria-hidden="true">${index + 1}.</span>`
            : '';
        const label = multiple ? ` aria-label="卡片 ${index + 1}"` : '';
        return `<div class="rundown-card-entry"${label}>${number}<div class="rundown-card-entry-content">${content}</div></div>`;
    }).join('');
    return `<div class="rundown-card-entries is-${type}${multiple ? ' has-multiple' : ''}">${entries}</div>`;
}

function unitParameterRows(unit) {
    return [
        { label: '设备', value: unique(unit.supports).join(' / ') },
        { label: '景别', value: unique(unit.shotSizes).join(' / ') },
        { label: '运镜', value: unique(unit.cameraMovements).join(' / ') },
        { label: 'VFX', value: unit.vfx ? '是' : '否' }
    ].filter((row) => row.value);
}

function unitParametersHtml(unit, className = '') {
    const rows = unitParameterRows(unit);
    if (!rows.length) return '—';
    return `<div class="rundown-parameter-list ${className}">${rows.map((row) => `
        <div><span>${escapeHtml(row.label)}</span><strong>${escapeHtml(row.value)}</strong></div>`).join('')}</div>`;
}

export function createRundownController({
    view,
    printRoot,
    onBack,
    onChange,
    onUndo,
    onRedo,
    onCommitInput,
    onPreviewImages,
    onBeforePrint,
    onAfterPrint
}) {
    const elements = {
        title: view.querySelector('#rundown-project-title'),
        saveState: view.querySelector('#rundown-save-state'),
        undo: view.querySelector('#rundown-undo-btn'),
        redo: view.querySelector('#rundown-redo-btn'),
        back: view.querySelector('#rundown-back-btn'),
        addDay: view.querySelector('#rundown-add-day-btn'),
        export: view.querySelector('#rundown-export-btn'),
        readonlyBanner: view.querySelector('#rundown-readonly-banner'),
        search: view.querySelector('#rundown-search'),
        sceneFilter: view.querySelector('#rundown-scene-filter'),
        colorFilter: view.querySelector('#rundown-color-filter'),
        colorFilterValue: view.querySelector('#rundown-color-filter-value'),
        colorFilterMenu: view.querySelector('#rundown-color-filter-menu'),
        targetDay: view.querySelector('#rundown-target-day'),
        addFiltered: view.querySelector('#rundown-add-filtered-btn'),
        pool: view.querySelector('#rundown-shot-pool'),
        unscheduledCount: view.querySelector('#rundown-unscheduled-count'),
        summary: view.querySelector('#rundown-summary'),
        validation: view.querySelector('#rundown-validation-summary'),
        days: view.querySelector('#rundown-days'),
        empty: view.querySelector('#rundown-empty')
    };
    let project = null;
    let rundown = normalizeRundown();
    let shotUnits = [];
    let shotUnitsById = new Map();
    let readOnly = true;
    let activeDrag = null;
    let previousDocumentTitle = '';
    let activePrintBlobRevoker = null;
    let isPreparingPrint = false;
    let colorFilterOptions = [];
    let historyUiState = {
        canUndo: false,
        canRedo: false,
        undoTitle: '撤销',
        redoTitle: '重做'
    };

    function applyProjectAspectRatio() {
        const aspect = ['16/9', '4/3', '2.35/1'].includes(project?.aspectRatio)
            ? project.aspectRatio
            : '16/9';
        const cssAspect = aspect.replace('/', ' / ');
        view.style.setProperty('--rundown-shot-aspect', cssAspect);
        printRoot.style.setProperty('--rundown-shot-aspect', cssAspect);
    }

    function sortedDays() {
        return [...rundown.days].sort((left, right) => String(left.date || '').localeCompare(String(right.date || '')));
    }

    function scheduledShotIds() {
        return new Set(rundown.days.flatMap((day) => day.items || [])
            .filter((item) => item.type === 'shot')
            .map((item) => item.shotUnitId));
    }

    function filteredUnscheduledUnits() {
        const scheduled = scheduledShotIds();
        const query = elements.search.value.trim().toLowerCase();
        const scene = elements.sceneFilter.value;
        const color = elements.colorFilter.value;
        return shotUnits.filter((unit) => {
            if (scheduled.has(unit.id)) return false;
            if (query && !unitSearchText(unit).includes(query)) return false;
            if (scene && unit.scene !== scene) return false;
            if (color && !unit.colors.includes(color)) return false;
            return true;
        });
    }

    function emitChange(meta = {}) {
        onChange?.(clone(rundown), meta);
        updateSummary();
        updateValidationSummary();
    }

    function findDay(dayId) {
        return rundown.days.find((day) => day.id === dayId) || null;
    }

    function findItem(dayId, itemId) {
        return findDay(dayId)?.items?.find((item) => item.id === itemId) || null;
    }

    function colorFilterDotHtml(color = '') {
        const colorStyle = color ? ` style="--filter-color:${escapeHtml(color)}"` : '';
        return `<span class="rundown-color-filter-dot${color ? '' : ' is-all'}"${colorStyle} aria-hidden="true"></span>`;
    }

    function setColorFilterExpanded(expanded, focusOption = false) {
        elements.colorFilter.setAttribute('aria-expanded', String(expanded));
        elements.colorFilterMenu.hidden = !expanded;
        if (!expanded || !focusOption) return;
        const selectedOption = elements.colorFilterMenu.querySelector('[aria-selected="true"]');
        (selectedOption || elements.colorFilterMenu.querySelector('[role="option"]'))?.focus();
    }

    function syncColorFilterSelection(value) {
        const normalizedValue = colorFilterOptions.includes(value) ? value : '';
        const colorIndex = colorFilterOptions.indexOf(normalizedValue);
        const label = colorIndex >= 0 ? `色组 ${colorIndex + 1}` : '全部颜色';
        elements.colorFilter.value = normalizedValue;
        elements.colorFilterValue.innerHTML = `${colorFilterDotHtml(normalizedValue)}<span>${label}</span>`;
        elements.colorFilterMenu.querySelectorAll('[role="option"]').forEach((option) => {
            option.setAttribute('aria-selected', String(option.dataset.color === normalizedValue));
        });
    }

    function buildFilterOptions() {
        const currentScene = elements.sceneFilter.value;
        const currentColor = elements.colorFilter.value;
        const scenes = unique(shotUnits.map((unit) => unit.scene));
        const colors = unique(shotUnits.flatMap((unit) => unit.colors));
        colorFilterOptions = colors;
        elements.sceneFilter.innerHTML = '<option value="">全部场次</option>' + scenes
            .map((scene) => `<option value="${escapeHtml(scene)}">${escapeHtml(scene)}</option>`).join('');
        elements.colorFilterMenu.innerHTML = `
            <button class="rundown-color-filter-option" type="button" role="option" tabindex="-1" data-color="">
                <span class="rundown-color-filter-option-label">${colorFilterDotHtml()}<span>全部颜色</span></span>
                <span class="rundown-color-filter-check" aria-hidden="true">✓</span>
            </button>` + colors.map((color, index) => `
            <button class="rundown-color-filter-option" type="button" role="option" tabindex="-1" data-color="${escapeHtml(color)}">
                <span class="rundown-color-filter-option-label">${colorFilterDotHtml(color)}<span>色组 ${index + 1}</span></span>
                <span class="rundown-color-filter-check" aria-hidden="true">✓</span>
            </button>`).join('');
        if (scenes.includes(currentScene)) elements.sceneFilter.value = currentScene;
        syncColorFilterSelection(currentColor);
    }

    function renderPool() {
        const allUnscheduledCount = shotUnits.length - scheduledShotIds().size;
        const units = filteredUnscheduledUnits();
        elements.unscheduledCount.textContent = String(allUnscheduledCount);
        elements.pool.innerHTML = units.length ? units.map((unit) => `
            <article class="rundown-pool-card" data-shot-unit-id="${escapeHtml(unit.id)}">
                <span class="rundown-pool-drag" draggable="${readOnly ? 'false' : 'true'}" title="拖入拍摄日">⋮⋮</span>
                <div class="rundown-pool-thumbs">${unit.images.slice(0, 3).map((src) => `<img src="${escapeHtml(src)}" alt="">`).join('') || '<span>无图</span>'}</div>
                <div class="rundown-pool-copy">
                    <strong>${colorSwatches(unit.colors)} SHOT #${unit.number}</strong>
                    <span>${escapeHtml(unit.scene)}</span>
                    <p>${escapeHtml(unitContent(unit) || '暂无动作描述')}</p>
                </div>
                <button class="rundown-pool-add" type="button" ${readOnly ? 'disabled' : ''}>加入</button>
            </article>`).join('') : '<p class="rundown-pool-empty">当前筛选下没有未安排镜头。</p>';
    }

    function renderDayOptions() {
        const days = sortedDays();
        const current = elements.targetDay.value;
        elements.targetDay.innerHTML = days.length
            ? days.map((day) => `<option value="${escapeHtml(day.id)}">${escapeHtml(day.date || '未设置日期')}</option>`).join('')
            : '<option value="">请先添加拍摄日</option>';
        if (days.some((day) => day.id === current)) elements.targetDay.value = current;
    }

    function itemValidation(item) {
        const start = timeMinutes(item.startTime);
        const end = timeMinutes(item.endTime);
        return start === null || end === null || end <= start;
    }

    function overlapItemIds(day) {
        const ids = new Set();
        let previous = null;
        (day.items || []).forEach((item) => {
            const start = timeMinutes(item.startTime);
            const end = timeMinutes(item.endTime);
            if (start === null || end === null || end <= start) return;
            if (previous && (start < previous.end || start < previous.start)) {
                ids.add(item.id);
                ids.add(previous.id);
            }
            previous = { id: item.id, start, end };
        });
        return ids;
    }

    function renderShotCells(unit) {
        if (!unit) return '<td colspan="5" class="rundown-missing-shot">关联镜头已不存在</td>';
        const thumbnails = unit.images.map((src) => `<img src="${escapeHtml(src)}" alt="">`).join('') || '<span>无图</span>';
        const multipleImageClass = unit.images.length > 1 ? ' has-multiple' : '';
        const manyImageClass = unit.images.length > 3 ? ' has-many' : '';
        return `
            <td class="rundown-shot-cell"><div class="rundown-row-thumbs${multipleImageClass}${manyImageClass}">${thumbnails}</div></td>
            <td class="rundown-parameters-cell">${unitParametersHtml(unit)}</td>
            <td>${escapeHtml(unit.scene)}</td>
            <td class="rundown-content-cell">${unitCardColumnHtml(unit, 'action')}</td>
            <td class="rundown-note-cell">${unitCardColumnHtml(unit, 'note')}</td>`;
    }

    function renderItem(day, item, overlapIds) {
        const unit = item.type === 'shot' ? shotUnitsById.get(item.shotUnitId) : null;
        const invalid = itemValidation(item) || (item.type === 'event' && !String(item.title || '').trim());
        const warningClass = invalid ? ' has-error' : (overlapIds.has(item.id) ? ' has-warning' : '');
        const sourceCells = item.type === 'shot' ? renderShotCells(unit) : `
            <td class="rundown-event-cell" colspan="5">
                <input class="rundown-event-title" data-field="title" type="text" maxlength="240" value="${escapeHtml(item.title || '')}" placeholder="集合、布光、转场、午餐…" ${readOnly ? 'disabled' : ''}>
            </td>`;
        const itemLabel = unit
            ? `${colorSwatches(unit.colors)}<strong>SHOT #${unit.number}</strong>`
            : `<strong>${item.type === 'event' ? '事项' : '镜头缺失'}</strong>`;
        return `<tr class="rundown-item-row${warningClass}" data-day-id="${escapeHtml(day.id)}" data-item-id="${escapeHtml(item.id)}">
            <td class="rundown-order-cell">
                <div class="rundown-order-controls">
                    <span class="rundown-item-drag" draggable="${readOnly ? 'false' : 'true'}" title="拖动整行排序">⋮⋮</span>
                </div>
                <div class="rundown-order-label">${itemLabel}</div>
            </td>
            <td class="rundown-time-cell">
                <div class="rundown-time-fields">
                    <input data-field="startTime" type="time" value="${escapeHtml(item.startTime || '')}" ${readOnly ? 'disabled' : ''}>
                    <span>—</span>
                    <input data-field="endTime" type="time" value="${escapeHtml(item.endTime || '')}" ${readOnly ? 'disabled' : ''}>
                </div>
                <small>${escapeHtml(durationLabel(item.startTime, item.endTime) || '请填写有效时段')}</small>
            </td>
            ${sourceCells}
            <td class="rundown-row-actions"><button data-action="remove-item" type="button" title="移出日程" ${readOnly ? 'disabled' : ''}>×</button></td>
        </tr>`;
    }

    function mobileTimeHtml(item) {
        const start = String(item.startTime || '');
        const end = String(item.endTime || '');
        if (!start && !end) return '';
        const duration = durationLabel(start, end);
        return `<span class="rundown-mobile-time">${escapeHtml(`${start || '--:--'} – ${end || '--:--'}`)}${duration ? `<small>${escapeHtml(duration)}</small>` : ''}</span>`;
    }

    function mobileUnitParamsHtml(unit) {
        const parts = [];
        if (unit.scene) parts.push(`场次 <strong>${escapeHtml(unit.scene)}</strong>`);
        const supports = unique(unit.supports).join(' / ');
        if (supports) parts.push(`支撑 <strong>${escapeHtml(supports)}</strong>`);
        const sizes = unique(unit.shotSizes).join(' / ');
        if (sizes) parts.push(`景别 <strong>${escapeHtml(sizes)}</strong>`);
        const movements = unique(unit.cameraMovements).join(' / ');
        if (movements) parts.push(`运镜 <strong>${escapeHtml(movements)}</strong>`);
        if (unit.vfx) parts.push('<strong>VFX</strong>');
        return parts.length ? `<div class="rundown-mobile-params">${parts.map((part) => `<span>${part}</span>`).join('')}</div>` : '';
    }

    function mobileEventCardHtml(item) {
        const title = String(item.title || '').trim();
        return `<article class="rundown-mobile-event-card">
            ${mobileTimeHtml(item)}
            ${title ? `<span class="rundown-mobile-event-title">${escapeHtml(title)}</span>` : ''}
        </article>`;
    }

    function mobileShotCardHtml(item, unit) {
        if (!unit) {
            return `<article class="rundown-mobile-missing">${mobileTimeHtml(item)}关联镜头已不存在</article>`;
        }
        const images = unit.images;
        const thumbs = images.length
            ? `<div class="rundown-mobile-thumbs${images.length > 1 ? ' has-multiple' : ''}">${images.map((src, index) => `<img class="rundown-mobile-thumb" src="${escapeHtml(src)}" alt="SHOT #${unit.number} 参考图" data-image-index="${index}" loading="lazy">`).join('')}</div>`
            : '';
        const actionHtml = unit.actionEntries.length > 0 ? `<div class="rundown-mobile-text">${unitCardColumnHtml(unit, 'action')}</div>` : '';
        const noteHtml = unit.noteEntries.length > 0 ? `<div class="rundown-mobile-text is-note">${unitCardColumnHtml(unit, 'note')}</div>` : '';
        return `<article class="rundown-mobile-shot-card" data-shot-number="${escapeHtml(unit.number)}">
            <div class="rundown-mobile-top">
                ${mobileTimeHtml(item) || '<span class="rundown-mobile-time"></span>'}
                <span class="rundown-mobile-shot-label">${colorSwatches(unit.colors)}SHOT #${unit.number}</span>
            </div>
            ${thumbs}
            ${mobileUnitParamsHtml(unit)}
            ${actionHtml}
            ${noteHtml}
        </article>`;
    }

    function renderMobileDayNav(days) {
        elements.days.querySelectorAll(':scope > .rundown-mobile-day-nav').forEach((nav) => nav.remove());
        if (days.length < 2) return;
        const nav = document.createElement('div');
        nav.className = 'rundown-mobile-day-nav';
        days.forEach((day, dayIndex) => {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'rundown-mobile-day-chip';
            chip.textContent = `DAY ${dayIndex + 1} · ${day.date || '--'}`;
            chip.addEventListener('click', () => {
                elements.days.querySelector(`.rundown-day-card[data-day-id="${CSS.escape(day.id)}"]`)
                    ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            });
            nav.appendChild(chip);
        });
        elements.days.prepend(nav);
    }

    function renderDays() {
        const days = sortedDays();
        elements.empty.classList.toggle('hidden', days.length > 0);
        elements.days.innerHTML = days.map((day, dayIndex) => {
            const overlaps = overlapItemIds(day);
            const items = Array.isArray(day.items) ? day.items : [];
            const mobileListItems = items.map((item) => (
                item.type === 'event'
                    ? mobileEventCardHtml(item)
                    : mobileShotCardHtml(item, shotUnitsById.get(item.shotUnitId))
            )).join('');
            return `<section class="rundown-day-card" data-day-id="${escapeHtml(day.id)}">
                <header class="rundown-day-header">
                    <div><span>DAY ${dayIndex + 1}</span><input class="rundown-day-date" type="date" value="${escapeHtml(day.date || '')}" ${readOnly ? 'disabled' : ''}></div>
                    <div>
                        <span>${items.length} 项</span>
                        <button data-action="add-event" class="secondary-btn compact-btn" type="button" ${readOnly ? 'disabled' : ''}>添加事项</button>
                        <button data-action="delete-day" class="rundown-text-button danger" type="button" ${readOnly ? 'disabled' : ''}>删除拍摄日</button>
                    </div>
                </header>
                <div class="rundown-day-header-mobile">
                    <span class="rundown-mobile-day-label">DAY ${dayIndex + 1}</span>
                    <span class="rundown-mobile-day-meta">${escapeHtml(day.date || '未设置日期')} · ${items.length} 项</span>
                </div>
                <div class="rundown-mobile-list">${mobileListItems || '<p class="rundown-mobile-empty">本日暂无安排</p>'}</div>
                <div class="rundown-table-wrap" data-day-dropzone="${escapeHtml(day.id)}">
                    <table class="rundown-table">
                        <thead><tr><th>顺序</th><th>时间</th><th>画面</th><th>镜头参数</th><th>场次</th><th>画面内容</th><th>备注</th><th></th></tr></thead>
                        <tbody>${items.map((item) => renderItem(day, item, overlaps)).join('')}
                            ${items.length ? '' : '<tr class="rundown-drop-placeholder"><td colspan="8">把镜头拖到这里，或添加一个现场事项</td></tr>'}
                        </tbody>
                    </table>
                </div>
            </section>`;
        }).join('');
        renderMobileDayNav(days);
    }

    function render() {
        buildFilterOptions();
        renderDayOptions();
        renderPool();
        renderDays();
        updateSummary();
        updateValidationSummary();
        applyReadOnlyState();
    }

    function syncHistoryButtons() {
        if (elements.undo) {
            elements.undo.disabled = readOnly || !historyUiState.canUndo;
            elements.undo.title = historyUiState.undoTitle || '撤销';
            elements.undo.setAttribute('aria-label', historyUiState.undoTitle || '撤销');
        }
        if (elements.redo) {
            elements.redo.disabled = readOnly || !historyUiState.canRedo;
            elements.redo.title = historyUiState.redoTitle || '重做';
            elements.redo.setAttribute('aria-label', historyUiState.redoTitle || '重做');
        }
    }

    function applyReadOnlyState() {
        view.classList.toggle('is-readonly', readOnly);
        elements.readonlyBanner.classList.toggle('hidden', !readOnly);
        elements.addDay.disabled = readOnly;
        elements.addFiltered.disabled = readOnly;
        syncHistoryButtons();
    }

    function updateSummary() {
        const scheduledItems = rundown.days.reduce((sum, day) => sum + (day.items?.length || 0), 0);
        const scheduledShots = scheduledShotIds().size;
        elements.summary.textContent = scheduledItems
            ? `${rundown.days.length} 个拍摄日 · ${scheduledShots}/${shotUnits.length} 个镜头已安排 · ${scheduledItems - scheduledShots} 个现场事项`
            : '尚未安排拍摄';
    }

    function validationState() {
        const fatal = [];
        let overlapCount = 0;
        const dates = new Set();
        rundown.days.forEach((day, dayIndex) => {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(day.date || '')) fatal.push(`DAY ${dayIndex + 1} 缺少日期`);
            if (dates.has(day.date)) fatal.push(`拍摄日期 ${day.date} 重复`);
            dates.add(day.date);
            overlapCount += overlapItemIds(day).size;
            (day.items || []).forEach((item, itemIndex) => {
                if (itemValidation(item)) fatal.push(`${day.date || `DAY ${dayIndex + 1}`} 第 ${itemIndex + 1} 项时间无效`);
                if (item.type === 'event' && !String(item.title || '').trim()) fatal.push(`${day.date || `DAY ${dayIndex + 1}`} 第 ${itemIndex + 1} 项缺少事项名称`);
            });
        });
        return { fatal, overlapCount, unscheduledCount: Math.max(0, shotUnits.length - scheduledShotIds().size) };
    }

    function updateValidationSummary() {
        const state = validationState();
        const messages = [];
        if (state.fatal.length) messages.push(`${state.fatal.length} 项信息需要补全`);
        if (state.overlapCount) messages.push('存在时间重叠或倒序');
        if (state.unscheduledCount) messages.push(`还有 ${state.unscheduledCount} 个镜头未安排`);
        elements.validation.textContent = messages.join(' · ');
        elements.validation.classList.toggle('hidden', messages.length === 0);
        elements.validation.classList.toggle('has-error', state.fatal.length > 0);
    }

    function nextDate() {
        const dates = rundown.days.map((day) => day.date).filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value)).sort();
        return dates.length ? addDays(dates.at(-1), 1) : localIsoDate();
    }

    function addDay() {
        if (readOnly) return;
        const day = { id: randomId('rundown-day'), date: nextDate(), items: [] };
        rundown.days.push(day);
        emitChange({ label: '添加拍摄日', immediate: true });
        render();
        elements.targetDay.value = day.id;
    }

    function addShotToDay(shotUnitId, dayId, targetIndex = null) {
        if (readOnly || scheduledShotIds().has(shotUnitId)) return;
        const day = findDay(dayId);
        if (!day || !shotUnitsById.has(shotUnitId)) return;
        const item = { id: randomId('rundown-item'), type: 'shot', shotUnitId, startTime: '', endTime: '', setupLabel: '' };
        if (Number.isInteger(targetIndex)) day.items.splice(targetIndex, 0, item);
        else day.items.push(item);
        emitChange({ label: '安排镜头到日程', immediate: true });
        render();
    }

    function addEvent(dayId) {
        const day = findDay(dayId);
        if (readOnly || !day) return;
        day.items.push({ id: randomId('rundown-item'), type: 'event', title: '', startTime: '', endTime: '', setupLabel: '' });
        emitChange({ label: '添加现场事项', immediate: true });
        render();
        view.querySelector(`[data-day-id="${CSS.escape(dayId)}"] .rundown-event-title:last-of-type`)?.focus();
    }

    function removeItem(dayId, itemId) {
        const day = findDay(dayId);
        if (!day) return;
        day.items = day.items.filter((item) => item.id !== itemId);
        emitChange({ label: '移出日程项', immediate: true });
        render();
    }

    function moveItem(sourceDayId, itemId, targetDayId, targetIndex) {
        const sourceDay = findDay(sourceDayId);
        const targetDay = findDay(targetDayId);
        if (!sourceDay || !targetDay) return;
        const sourceIndex = sourceDay.items.findIndex((item) => item.id === itemId);
        if (sourceIndex < 0) return;
        const [item] = sourceDay.items.splice(sourceIndex, 1);
        let index = Number.isInteger(targetIndex) ? targetIndex : targetDay.items.length;
        if (sourceDay === targetDay && sourceIndex < index) index -= 1;
        targetDay.items.splice(Math.max(0, index), 0, item);
        emitChange({ label: '调整日程顺序', immediate: true });
        render();
    }

    function dropIndex(event, dayId) {
        const day = findDay(dayId);
        if (!day) return 0;
        const targetRow = event.target.closest('.rundown-item-row');
        if (!targetRow) return day.items.length;
        const index = day.items.findIndex((item) => item.id === targetRow.dataset.itemId);
        if (index < 0) return day.items.length;
        const rect = targetRow.getBoundingClientRect();
        return event.clientY > rect.top + rect.height / 2 ? index + 1 : index;
    }

    function clearDragFeedback() {
        elements.pool.querySelectorAll('.is-dragging').forEach((element) => element.classList.remove('is-dragging'));
        elements.days.querySelectorAll('.is-dragging, .is-drop-before, .is-drop-after, .is-drop-active')
            .forEach((element) => element.classList.remove('is-dragging', 'is-drop-before', 'is-drop-after', 'is-drop-active'));
    }

    function updateDropFeedback(event, dropzone) {
        elements.days.querySelectorAll('.is-drop-before, .is-drop-after, .is-drop-active')
            .forEach((element) => element.classList.remove('is-drop-before', 'is-drop-after', 'is-drop-active'));
        dropzone.closest('.rundown-day-card')?.classList.add('is-drop-active');
        const targetRow = event.target.closest('.rundown-item-row');
        if (!targetRow || targetRow.classList.contains('is-dragging')) return;
        const rect = targetRow.getBoundingClientRect();
        targetRow.classList.add(event.clientY > rect.top + rect.height / 2 ? 'is-drop-after' : 'is-drop-before');
    }

    function refreshDayValidation(dayId) {
        const day = findDay(dayId);
        if (!day) return;
        const overlapIds = overlapItemIds(day);
        elements.days.querySelectorAll(`.rundown-item-row[data-day-id="${CSS.escape(dayId)}"]`).forEach((row) => {
            const item = findItem(dayId, row.dataset.itemId);
            if (!item) return;
            const invalid = itemValidation(item) || (item.type === 'event' && !String(item.title || '').trim());
            row.classList.toggle('has-error', invalid);
            row.classList.toggle('has-warning', !invalid && overlapIds.has(item.id));
        });
    }

    function buildPrintHtml(urlMap = null) {
        // unit.images 里可能是相对路径，而图片映射是按 img 解析后的绝对地址建的，两种都试一下
        const resolveSrc = (src) => {
            if (!urlMap || typeof urlMap.get !== 'function') return src;
            const direct = urlMap.get(src);
            if (direct) return direct;
            try {
                return urlMap.get(new URL(src, window.location.href).href) || src;
            } catch {
                return src;
            }
        };
        return sortedDays().map((day, dayIndex) => `
            <section class="rundown-print-day">
                <header><div><span>拍摄计划 · DAY ${dayIndex + 1}</span><h1>${escapeHtml(project?.name || '未命名项目')}</h1></div><div><strong>${escapeHtml(day.date)}</strong><small>${day.items.length} 项</small></div></header>
                <table><thead><tr><th>顺序</th><th>时间</th><th>画面</th><th>镜头参数</th><th>场次</th><th>画面内容</th><th>备注</th></tr></thead>
                <tbody>${day.items.map((item) => {
                    if (item.type === 'event') return `<tr class="rundown-print-event"><td><b>事项</b></td><td><b>${escapeHtml(item.startTime)}–${escapeHtml(item.endTime)}</b><small>${escapeHtml(durationLabel(item.startTime, item.endTime))}</small></td><td colspan="5">${escapeHtml(item.title)}</td></tr>`;
                    const unit = shotUnitsById.get(item.shotUnitId);
                    if (!unit) return '';
                    const multipleImageClass = unit.images.length > 1 ? ' has-multiple' : '';
                    const manyImageClass = unit.images.length > 3 ? ' has-many' : '';
                    return `<tr><td>${colorSwatches(unit.colors, 'print')}<b>SHOT #${unit.number}</b></td><td><b>${escapeHtml(item.startTime)}–${escapeHtml(item.endTime)}</b><small>${escapeHtml(durationLabel(item.startTime, item.endTime))}</small></td><td><div class="rundown-print-thumbs${multipleImageClass}${manyImageClass}">${unit.images.map((src) => `<img src="${escapeHtml(resolveSrc(src))}" alt="">`).join('') || '<span>无图</span>'}</div></td><td>${unitParametersHtml(unit, 'print')}</td><td>${escapeHtml(unit.scene)}</td><td>${unitCardColumnHtml(unit, 'action')}</td><td>${unitCardColumnHtml(unit, 'note')}</td></tr>`;
                }).join('')}</tbody></table>
            </section>`).join('');
    }

    function releaseActivePrintBlobs() {
        if (typeof activePrintBlobRevoker === 'function') {
            try { activePrintBlobRevoker(); } catch { /* ignore */ }
        }
        activePrintBlobRevoker = null;
    }

    async function exportPdf() {
        const itemCount = rundown.days.reduce((sum, day) => sum + (day.items?.length || 0), 0);
        if (!itemCount) return window.alert('请先安排至少一个镜头或现场事项。');
        const validation = validationState();
        if (validation.fatal.length) return window.alert(`请先修正以下信息：\n${validation.fatal.slice(0, 8).join('\n')}`);
        const warnings = [];
        if (validation.unscheduledCount) warnings.push(`还有 ${validation.unscheduledCount} 个镜头未安排`);
        if (validation.overlapCount) warnings.push('日程中存在时间重叠或倒序');
        if (warnings.length && !window.confirm(`${warnings.join('；')}。\n\n仍然导出当前 Rundown 吗？`)) return;

        if (isPreparingPrint) return;
        isPreparingPrint = true;
        elements.export.disabled = true;

        try {
            // 统一把当前 Rundown 和分镜里已加载的图片编码成内存 blob，避免打印时重复解码
            const sourceImages = [
                ...view.querySelectorAll('img'),
                ...document.querySelectorAll('#storyboard-grid img.shot-image-preview')
            ];
            const { urlMap, revokeAll } = await buildPrintImageUrlMap(sourceImages);
            releaseActivePrintBlobs();
            activePrintBlobRevoker = revokeAll;

            printRoot.innerHTML = buildPrintHtml(urlMap);
            printRoot.setAttribute('aria-hidden', 'false');
            let pageStyle = document.getElementById('rundown-print-page-style');
            if (!pageStyle) {
                pageStyle = document.createElement('style');
                pageStyle.id = 'rundown-print-page-style';
                pageStyle.textContent = '@media print { @page { size: A4 landscape; margin: 8mm; } }';
                document.head.appendChild(pageStyle);
            }
            previousDocumentTitle = document.title;
            const dates = sortedDays().map((day) => day.date).filter(Boolean);
            document.title = `${project?.name || '项目'}-Rundown-${dates[0] || ''}${dates.length > 1 ? `-${dates.at(-1)}` : ''}`;
            document.body.classList.add('printing-rundown');
            await waitForImagesDecoded(printRoot);
            onBeforePrint?.();
            // 让出一帧再唤出打印，给浏览器一点时间完成排版
            await new Promise((resolve) => {
                requestAnimationFrame(() => setTimeout(resolve, 30));
            });
            window.print();
        } catch (error) {
            console.error('Export rundown PDF failed:', error);
            releaseActivePrintBlobs();
            document.body.classList.remove('printing-rundown');
            printRoot.setAttribute('aria-hidden', 'true');
            printRoot.innerHTML = '';
            document.getElementById('rundown-print-page-style')?.remove();
            if (previousDocumentTitle) document.title = previousDocumentTitle;
            previousDocumentTitle = '';
            elements.export.disabled = false;
            onAfterPrint?.();
            window.alert('导出 Rundown PDF 失败，请稍后重试。');
        } finally {
            isPreparingPrint = false;
            elements.export.disabled = false;
        }
    }

    function finishPrint() {
        if (!document.body.classList.contains('printing-rundown')) return;
        document.body.classList.remove('printing-rundown');
        printRoot.setAttribute('aria-hidden', 'true');
        printRoot.innerHTML = '';
        document.getElementById('rundown-print-page-style')?.remove();
        if (previousDocumentTitle) document.title = previousDocumentTitle;
        previousDocumentTitle = '';
        releaseActivePrintBlobs();
        elements.export.disabled = false;
        onAfterPrint?.();
    }

    elements.back.addEventListener('click', () => onBack?.());
    elements.undo?.addEventListener('click', () => onUndo?.());
    elements.redo?.addEventListener('click', () => onRedo?.());
    elements.addDay.addEventListener('click', addDay);
    elements.export.addEventListener('click', exportPdf);
    [elements.search, elements.sceneFilter].forEach((control) => control.addEventListener('input', renderPool));
    elements.colorFilter.addEventListener('click', () => {
        const expanded = elements.colorFilter.getAttribute('aria-expanded') === 'true';
        setColorFilterExpanded(!expanded, !expanded);
    });
    elements.colorFilter.addEventListener('keydown', (event) => {
        if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
        event.preventDefault();
        setColorFilterExpanded(true, true);
        if (event.key === 'ArrowUp') elements.colorFilterMenu.querySelector('[role="option"]:last-child')?.focus();
    });
    elements.colorFilterMenu.addEventListener('click', (event) => {
        const option = event.target.closest('[role="option"]');
        if (!option) return;
        syncColorFilterSelection(option.dataset.color || '');
        setColorFilterExpanded(false);
        elements.colorFilter.focus();
        renderPool();
    });
    elements.colorFilterMenu.addEventListener('keydown', (event) => {
        const options = [...elements.colorFilterMenu.querySelectorAll('[role="option"]')];
        const currentIndex = options.indexOf(document.activeElement);
        let nextIndex = null;
        if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % options.length;
        if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + options.length) % options.length;
        if (event.key === 'Home') nextIndex = 0;
        if (event.key === 'End') nextIndex = options.length - 1;
        if (nextIndex !== null) {
            event.preventDefault();
            options[nextIndex]?.focus();
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            setColorFilterExpanded(false);
            elements.colorFilter.focus();
        }
        if (event.key === 'Tab') setColorFilterExpanded(false);
    });
    document.addEventListener('click', (event) => {
        if (!event.target.closest('.rundown-color-filter')) setColorFilterExpanded(false);
    });
    elements.addFiltered.addEventListener('click', () => {
        const day = findDay(elements.targetDay.value);
        if (!day) return window.alert('请先添加并选择一个拍摄日。');
        const units = filteredUnscheduledUnits();
        units.forEach((unit) => day.items.push({ id: randomId('rundown-item'), type: 'shot', shotUnitId: unit.id, startTime: '', endTime: '', setupLabel: '' }));
        if (units.length) {
            emitChange({ label: `批量安排 ${units.length} 个镜头`, immediate: true });
            render();
        }
    });
    elements.pool.addEventListener('click', (event) => {
        const button = event.target.closest('.rundown-pool-add');
        if (!button) return;
        const card = button.closest('[data-shot-unit-id]');
        addShotToDay(card?.dataset.shotUnitId, elements.targetDay.value);
    });
    elements.pool.addEventListener('dragstart', (event) => {
        const handle = event.target.closest('.rundown-pool-drag');
        if (!handle || readOnly) return event.preventDefault();
        const card = handle.closest('[data-shot-unit-id]');
        activeDrag = { source: 'pool', shotUnitId: card?.dataset.shotUnitId };
        card?.classList.add('is-dragging');
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', activeDrag.shotUnitId || 'rundown');
        if (card) event.dataTransfer.setDragImage(card, 24, Math.min(24, card.offsetHeight / 2));
    });
    elements.pool.addEventListener('dragend', () => {
        clearDragFeedback();
        activeDrag = null;
    });
    elements.days.addEventListener('dragstart', (event) => {
        const handle = event.target.closest('.rundown-item-drag');
        if (!handle || readOnly) return event.preventDefault();
        const row = handle.closest('.rundown-item-row');
        activeDrag = { source: 'schedule', dayId: row?.dataset.dayId, itemId: row?.dataset.itemId };
        row?.classList.add('is-dragging');
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', activeDrag.itemId || 'rundown');
        if (row) event.dataTransfer.setDragImage(row, 32, Math.min(32, row.offsetHeight / 2));
    });
    elements.days.addEventListener('dragover', (event) => {
        const dropzone = event.target.closest('[data-day-dropzone]');
        if (!activeDrag || !dropzone) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        updateDropFeedback(event, dropzone);
    });
    elements.days.addEventListener('drop', (event) => {
        const dropzone = event.target.closest('[data-day-dropzone]');
        if (!dropzone || !activeDrag || readOnly) return;
        event.preventDefault();
        const targetDayId = dropzone.dataset.dayDropzone;
        const targetIndex = dropIndex(event, targetDayId);
        if (activeDrag.source === 'pool') addShotToDay(activeDrag.shotUnitId, targetDayId, targetIndex);
        else moveItem(activeDrag.dayId, activeDrag.itemId, targetDayId, targetIndex);
        clearDragFeedback();
        activeDrag = null;
    });
    elements.days.addEventListener('dragend', () => {
        clearDragFeedback();
        activeDrag = null;
    });
    elements.days.addEventListener('click', (event) => {
        const thumb = event.target.closest('.rundown-mobile-thumb');
        if (thumb && typeof onPreviewImages === 'function') {
            // 收集整个日程的全部缩略图，灯箱内可连续滑看；每张缩略图按其所属卡片生成信息
            const allThumbs = Array.from(elements.days.querySelectorAll('.rundown-mobile-thumb'));
            const items = allThumbs.map((image) => {
                const card = image.closest('.rundown-mobile-shot-card');
                const tags = card
                    ? Array.from(card.querySelectorAll('.rundown-mobile-params span'))
                        .map((element) => element.textContent.trim())
                        .filter(Boolean)
                    : [];
                return {
                    src: image.getAttribute('src') || '',
                    shotNumber: card?.dataset.shotNumber || '',
                    tags,
                    action: card?.querySelector('.rundown-mobile-text:not(.is-note)')?.textContent.trim() || '',
                    note: card?.querySelector('.rundown-mobile-text.is-note')?.textContent.trim() || ''
                };
            });
            onPreviewImages(items, Math.max(allThumbs.indexOf(thumb), 0));
            return;
        }
        const action = event.target.closest('[data-action]')?.dataset.action;
        if (!action || readOnly) return;
        const dayElement = event.target.closest('[data-day-id]');
        const row = event.target.closest('.rundown-item-row');
        const dayId = row?.dataset.dayId || dayElement?.dataset.dayId;
        if (action === 'add-event') addEvent(dayId);
        if (action === 'remove-item') removeItem(dayId, row?.dataset.itemId);
        if (action === 'delete-day') {
            const day = findDay(dayId);
            if (day?.items?.length && !window.confirm('删除这个拍摄日？镜头会回到未安排池，现场事项会被删除。')) return;
            rundown.days = rundown.days.filter((item) => item.id !== dayId);
            emitChange({ label: '删除拍摄日', immediate: true });
            render();
        }
    });
    elements.days.addEventListener('change', (event) => {
        if (readOnly) return;
        const dayElement = event.target.closest('[data-day-id]');
        const row = event.target.closest('.rundown-item-row');
        const dayId = row?.dataset.dayId || dayElement?.dataset.dayId;
        if (event.target.classList.contains('rundown-day-date')) {
            const duplicate = rundown.days.some((day) => day.id !== dayId && day.date === event.target.value);
            if (duplicate) {
                window.alert('每个拍摄日期只能建立一个拍摄日。');
                render();
                return;
            }
            findDay(dayId).date = event.target.value;
            emitChange({ label: '修改拍摄日期', immediate: true });
            render();
        }
    });
    elements.days.addEventListener('input', (event) => {
        if (readOnly) return;
        const row = event.target.closest('.rundown-item-row');
        const field = event.target.dataset.field;
        if (!row || !field) return;
        const item = findItem(row.dataset.dayId, row.dataset.itemId);
        if (!item) return;
        item[field] = event.target.value;
        const duration = row.querySelector('.rundown-time-cell small');
        if (duration) duration.textContent = durationLabel(item.startTime, item.endTime) || '请填写有效时段';
        emitChange({
            label: field === 'title' ? '编辑事项名称' : '修改日程时间',
            mergeKey: `rundown-${field === 'title' ? 'title' : 'time'}:${item.id}`,
            immediate: false
        });
        refreshDayValidation(row.dataset.dayId);
    });
    elements.days.addEventListener('focusout', (event) => {
        if (readOnly) return;
        if (event.target?.dataset?.field) {
            onCommitInput?.();
        }
    });
    window.addEventListener('afterprint', finishPrint);

    return {
        open(nextProject, options = {}) {
            project = nextProject;
            applyProjectAspectRatio();
            rundown = normalizeRundown(nextProject?.rundown);
            ({ units: shotUnits, unitsById: shotUnitsById } = buildShotUnits(nextProject?.shots));
            readOnly = Boolean(options.readOnly);
            elements.title.textContent = nextProject?.name || 'Rundown';
            elements.search.value = '';
            elements.sceneFilter.value = '';
            elements.colorFilter.value = '';
            setColorFilterExpanded(false);
            render();
        },
        setReadOnly(value) {
            readOnly = Boolean(value);
            render();
        },
        setSaveState(value) {
            const displayState = value === 'error' ? 'error' : (value === 'saved' ? 'saved' : 'saving');
            elements.saveState.textContent = displayState === 'error'
                ? '保存失败'
                : (displayState === 'saving' ? '保存中…' : '已保存');
            elements.saveState.dataset.state = displayState;
        },
        acceptSavedRundown(value) {
            rundown = normalizeRundown(value);
        },
        setHistoryState(nextState = {}) {
            historyUiState = {
                canUndo: Boolean(nextState.canUndo),
                canRedo: Boolean(nextState.canRedo),
                undoTitle: nextState.undoTitle || '撤销',
                redoTitle: nextState.redoTitle || '重做'
            };
            syncHistoryButtons();
        },
        applyRundownState(nextRundown, nextProject = null) {
            if (nextProject) {
                project = nextProject;
                applyProjectAspectRatio();
                elements.title.textContent = nextProject?.name || 'Rundown';
                ({ units: shotUnits, unitsById: shotUnitsById } = buildShotUnits(nextProject?.shots));
            }
            rundown = normalizeRundown(nextRundown);
            render();
        },
        refreshProject(nextProject) {
            project = nextProject;
            applyProjectAspectRatio();
            ({ units: shotUnits, unitsById: shotUnitsById } = buildShotUnits(nextProject?.shots));
            render();
        },
        getRundown() {
            return clone(rundown);
        }
    };
}
