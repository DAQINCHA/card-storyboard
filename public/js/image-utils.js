const UPLOAD_IMAGE_MAX_LONG_EDGE = 640;
const UPLOAD_IMAGE_OUTPUT_MIME = 'image/jpeg';
const UPLOAD_IMAGE_OUTPUT_QUALITY = 0.72;
const PRINT_IMAGE_OUTPUT_MIME = 'image/jpeg';
const PRINT_IMAGE_OUTPUT_QUALITY = 0.92;
const PRINT_FETCH_BATCH_SIZE = 6;
const PRINT_PASSTHROUGH_MIMES = new Set(['image/jpeg', 'image/webp']);

export function convertImageSrcToPngBlob(imageSrc) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => {
            const width = image.naturalWidth || image.width;
            const height = image.naturalHeight || image.height;
            if (!width || !height) return reject(new Error('Image dimensions unavailable'));
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            if (!ctx) return reject(new Error('Canvas context unavailable'));
            ctx.drawImage(image, 0, 0, width, height);
            canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG conversion failed'))), 'image/png');
        };
        image.onerror = () => reject(new Error('Image decode failed'));
        image.src = imageSrc;
    });
}

export async function copyImageSrcToClipboard(imageSrc) {
    if (!imageSrc || !window.isSecureContext || !navigator.clipboard?.write || typeof window.ClipboardItem !== 'function') {
        return false;
    }
    const pngBlobPromise = (async () => {
        const response = await fetch(imageSrc);
        if (!response.ok) throw new Error(`Fetch image failed: ${response.status}`);
        const blob = await response.blob();
        if (blob.type === 'image/png') return blob;
        const objectUrl = URL.createObjectURL(blob);
        try {
            return await convertImageSrcToPngBlob(objectUrl);
        } finally {
            URL.revokeObjectURL(objectUrl);
        }
    })();
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlobPromise })]);
    return true;
}

export function computeUploadImageSize(width, height) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return { width: 1, height: 1 };
    }
    const scale = Math.min(1, UPLOAD_IMAGE_MAX_LONG_EDGE / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function loadImageElementFromFile(file) {
    return new Promise((resolve, reject) => {
        const objectUrl = URL.createObjectURL(file);
        const image = new Image();
        image.onload = () => { URL.revokeObjectURL(objectUrl); resolve(image); };
        image.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error('Image decode failed')); };
        image.src = objectUrl;
    });
}

export async function compressUploadImageToDataUrl(file) {
    const image = await loadImageElementFromFile(file);
    const { width, height } = computeUploadImageSize(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas context unavailable');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, width, height);
    return canvas.toDataURL(UPLOAD_IMAGE_OUTPUT_MIME, UPLOAD_IMAGE_OUTPUT_QUALITY);
}

function isSameOriginImageSrc(src) {
    try { return new URL(src, window.location.href).origin === window.location.origin; } catch { return false; }
}

function encodeCanvasToPrintUrl(canvas) {
    return new Promise((resolve) => {
        canvas.toBlob((blob) => {
            if (blob) return resolve(URL.createObjectURL(blob));
            try { resolve(canvas.toDataURL(PRINT_IMAGE_OUTPUT_MIME, PRINT_IMAGE_OUTPUT_QUALITY)); } catch { resolve(''); }
        }, PRINT_IMAGE_OUTPUT_MIME, PRINT_IMAGE_OUTPUT_QUALITY);
    });
}

/**
 * 导出 PDF 前把已加载图片转为临时 blob: URL（同源 JPEG/WebP 直接复用原 blob，PNG 或回退路径铺白底编码 JPEG）。
 */
export async function buildPrintImageUrlMap(sourceImageElements) {
    const urlMap = new Map();
    const createdUrls = [];
    const seen = new Set();
    const pendingSameOrigin = [];

    for (const img of Array.from(sourceImageElements || [])) {
        if (!img?.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) continue;
        const src = img.currentSrc || img.src || '';
        if (!src || seen.has(src)) continue;
        seen.add(src);
        if (src.startsWith('data:') || src.startsWith('blob:')) urlMap.set(src, src);
        else if (isSameOriginImageSrc(src)) pendingSameOrigin.push({ img, src });
    }

    let canvas = null;
    let ctx = null;
    for (let i = 0; i < pendingSameOrigin.length; i += PRINT_FETCH_BATCH_SIZE) {
        const batch = pendingSameOrigin.slice(i, i + PRINT_FETCH_BATCH_SIZE);
        const fallbacks = await Promise.all(batch.map(async (item) => {
            if (typeof fetch !== 'function') return item;
            try {
                const res = await fetch(item.src, { credentials: 'same-origin' });
                if (!res.ok) return item;
                const blob = await res.blob();
                if (!PRINT_PASSTHROUGH_MIMES.has(blob?.type)) return item;
                const url = URL.createObjectURL(blob);
                urlMap.set(item.src, url);
                createdUrls.push(url);
                return null;
            } catch {
                return item;
            }
        }));

        for (const item of fallbacks) {
            if (!item) continue;
            if (!canvas) { canvas = document.createElement('canvas'); ctx = canvas.getContext('2d'); }
            if (!ctx) break;
            try {
                canvas.width = item.img.naturalWidth;
                canvas.height = item.img.naturalHeight;
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(item.img, 0, 0, canvas.width, canvas.height);
                const url = await encodeCanvasToPrintUrl(canvas);
                if (url) { urlMap.set(item.src, url); if (url.startsWith('blob:')) createdUrls.push(url); }
            } catch {
                try { urlMap.set(item.src, canvas.toDataURL(PRINT_IMAGE_OUTPUT_MIME, PRINT_IMAGE_OUTPUT_QUALITY)); } catch { /* ignore */ }
            }
        }
    }

    return {
        urlMap,
        revokeAll() {
            for (const url of createdUrls) { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }
            createdUrls.length = 0;
        }
    };
}

export async function waitForImagesDecoded(container, { timeoutMs = 4000 } = {}) {
    if (!container) return;
    const images = Array.from(container.querySelectorAll('img')).filter((img) => img.getAttribute('src'));
    if (images.length === 0) return;
    const waits = images.map((img) => new Promise((resolve) => {
        const settle = () => (typeof img.decode === 'function' ? img.decode().catch(() => {}).finally(resolve) : resolve());
        if (img.complete) return settle();
        img.addEventListener('load', settle, { once: true });
        img.addEventListener('error', () => resolve(), { once: true });
    }));
    await Promise.race([Promise.all(waits), new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
}
