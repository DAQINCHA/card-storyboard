const DEFAULT_MAX_CACHE_BYTES = 64 * 1024 * 1024;
const normalizeKey = (v) => (typeof v === 'string' ? v.trim() : '');

export function createImageRecoveryCache(options = {}) {
    const maxBytes = Math.max(1024 * 1024, Number(options.maxBytes) || DEFAULT_MAX_CACHE_BYTES);
    const entries = new Map();
    let totalBytes = 0;

    function deleteKey(imageId) {
        const key = normalizeKey(imageId);
        const existing = key ? entries.get(key) : undefined;
        if (!existing) return false;
        entries.delete(key);
        totalBytes = Math.max(0, totalBytes - existing.bytes);
        return true;
    }

    function set(imageId, dataUrl) {
        const key = normalizeKey(imageId);
        if (!key || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return false;
        const bytes = dataUrl.length * 2;
        if (bytes > maxBytes) return false;
        deleteKey(key);
        entries.set(key, { dataUrl, bytes });
        totalBytes += bytes;
        for (const [candidateId] of entries) {
            if (totalBytes <= maxBytes) break;
            if (candidateId === key && entries.size > 1) continue;
            deleteKey(candidateId);
        }
        return true;
    }

    function get(imageId) {
        const key = normalizeKey(imageId);
        const entry = key ? entries.get(key) : undefined;
        if (!entry) return '';
        entries.delete(key);
        entries.set(key, entry);
        return entry.dataUrl;
    }

    const has = (imageId) => { const key = normalizeKey(imageId); return Boolean(key && entries.has(key)); };
    const clear = () => { entries.clear(); totalBytes = 0; };

    return { set, get, has, delete: deleteKey, clear, stats: () => ({ count: entries.size, totalBytes, maxBytes }) };
}

export function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        if (!blob) return reject(new Error('Blob is required'));
        const reader = new FileReader();
        reader.onload = () => (
            typeof reader.result === 'string' && reader.result.startsWith('data:image/')
                ? resolve(reader.result)
                : reject(new Error('Invalid image data URL'))
        );
        reader.onerror = () => reject(reader.error || new Error('Failed to read image blob'));
        reader.readAsDataURL(blob);
    });
}

export function captureImageElementToDataUrl(imageElement) {
    if (!imageElement?.complete || !imageElement.naturalWidth || !imageElement.naturalHeight) return '';
    try {
        const canvas = document.createElement('canvas');
        canvas.width = imageElement.naturalWidth;
        canvas.height = imageElement.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) return '';
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(imageElement, 0, 0);
        return canvas.toDataURL('image/jpeg', 0.85);
    } catch { return ''; }
}

export async function cacheImageSourceToRecovery(cache, { imageId, imageSrc, imageElement = null } = {}) {
    const key = normalizeKey(imageId);
    if (!cache || !key) return false;
    if (cache.has(key)) return true;

    const src = typeof imageSrc === 'string' ? imageSrc.trim() : '';
    if (src.startsWith('data:image/')) return cache.set(key, src);

    if (src && typeof fetch === 'function') {
        try {
            const response = await fetch(src, { credentials: 'same-origin' });
            if (response.ok) {
                const blob = await response.blob();
                if (blob?.type?.startsWith('image/')) return cache.set(key, await blobToDataUrl(blob));
            }
        } catch { /* Fall through to canvas fallback. */ }
    }
    const fallbackDataUrl = captureImageElementToDataUrl(imageElement);
    return fallbackDataUrl ? cache.set(key, fallbackDataUrl) : false;
}
