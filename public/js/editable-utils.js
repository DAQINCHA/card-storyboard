const HTML_ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const BLOCKED_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'form', 'input', 'button']);
const ALLOWED_TAGS = new Set(['br', 'span', 'div']);

let sanitizeDoc = null;
let sanitizeTemplate = null;
let sanitizeOutput = null;

export function escapeHtml(value = '') {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

export function plainTextToEditableHtml(value = '') {
    return escapeHtml(value).replace(/\n/g, '<br>');
}

function sanitizeEditableNode(node, targetDocument) {
    if (node.nodeType === Node.TEXT_NODE) return targetDocument.createTextNode(node.textContent || '');
    if (node.nodeType !== Node.ELEMENT_NODE) return targetDocument.createDocumentFragment();
    const tag = node.tagName.toLowerCase();
    if (BLOCKED_TAGS.has(tag)) return targetDocument.createDocumentFragment();

    const container = ALLOWED_TAGS.has(tag) ? targetDocument.createElement(tag) : targetDocument.createDocumentFragment();
    if (tag === 'span' && node.style?.color) container.style.color = node.style.color;
    if (tag !== 'br') {
        for (const child of node.childNodes) {
            container.appendChild(sanitizeEditableNode(child, targetDocument));
        }
    }
    return container;
}

export function sanitizeEditableHtml(value = '') {
    if (!sanitizeTemplate || sanitizeDoc !== document) {
        sanitizeDoc = document;
        sanitizeTemplate = document.createElement('template');
        sanitizeOutput = document.createElement('div');
    }
    sanitizeTemplate.innerHTML = typeof value === 'string' ? value : '';
    sanitizeOutput.textContent = '';
    for (const node of sanitizeTemplate.content.childNodes) {
        sanitizeOutput.appendChild(sanitizeEditableNode(node, document));
    }
    const html = sanitizeOutput.innerHTML;
    sanitizeTemplate.innerHTML = '';
    sanitizeOutput.textContent = '';
    return html;
}

export function getEditablePlainText(field) {
    return (field?.textContent || '').replace(/\u00A0/g, ' ');
}

export function getEditableFieldHtml(field) {
    return field ? sanitizeEditableHtml(field.innerHTML || '') : '';
}

export function cleanupEditableFieldMarkup(field) {
    if (field && !getEditablePlainText(field).trim()) field.innerHTML = '';
}

export function setEditableFieldContent(field, htmlValue = '', plainValue = '') {
    if (!field) return;
    if (typeof htmlValue === 'string' && htmlValue.trim()) {
        field.innerHTML = sanitizeEditableHtml(htmlValue);
    } else if (typeof plainValue === 'string' && plainValue) {
        field.innerHTML = plainTextToEditableHtml(plainValue);
    } else {
        field.innerHTML = '';
    }
    cleanupEditableFieldMarkup(field);
}

export function insertPlainTextIntoEditableField(field, text = '') {
    if (!field) return;
    const normalizedText = String(text ?? '').replace(/\r\n?/g, '\n');
    if (normalizedText.length === 0) return;

    field.focus();
    const selection = window.getSelection?.();
    if (!selection) return;

    let range = selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    if (range && !field.contains(range.commonAncestorContainer)) range = null;
    if (!range) {
        range = document.createRange();
        range.selectNodeContents(field);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
    }

    if (typeof document.execCommand === 'function') {
        try {
            if (document.execCommand('insertText', false, normalizedText)) return;
        } catch { /* fallback to manual range insertion */ }
    }

    range.deleteContents();
    const fragment = document.createDocumentFragment();
    let lastNode = null;
    normalizedText.split('\n').forEach((line, index) => {
        if (index > 0) lastNode = fragment.appendChild(document.createElement('br'));
        if (line) lastNode = fragment.appendChild(document.createTextNode(line));
    });
    if (!lastNode) lastNode = fragment.appendChild(document.createTextNode(''));
    range.insertNode(fragment);
    range.setStartAfter(lastNode);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
}

export function isEditableShotField(field) {
    return Boolean(field?.classList?.contains('auto-resize-textarea') && field.classList.contains('rich-text-input'));
}
