const UPLOAD_IMAGE_MAX_LONG_EDGE = 640;
const UPLOAD_IMAGE_OUTPUT_MIME = 'image/jpeg';
const UPLOAD_IMAGE_OUTPUT_QUALITY = 0.72;

export function convertImageSrcToPngBlob(imageSrc) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => {
            const width = image.naturalWidth || image.width;
            const height = image.naturalHeight || image.height;
            if (!width || !height) {
                reject(new Error('Image dimensions unavailable'));
                return;
            }

            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            if (!ctx) {
                reject(new Error('Canvas context unavailable'));
                return;
            }

            ctx.drawImage(image, 0, 0, width, height);
            canvas.toBlob((blob) => {
                if (blob) {
                    resolve(blob);
                } else {
                    reject(new Error('PNG conversion failed'));
                }
            }, 'image/png');
        };
        image.onerror = () => reject(new Error('Image decode failed'));
        image.src = imageSrc;
    });
}

export async function copyImageSrcToClipboard(imageSrc) {
    if (!imageSrc) {
        return false;
    }
    if (!window.isSecureContext) {
        return false;
    }
    if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof window.ClipboardItem !== 'function') {
        return false;
    }

    const pngBlobPromise = (async () => {
        const response = await fetch(imageSrc);
        if (!response.ok) {
            throw new Error(`Fetch image failed: ${response.status}`);
        }
        const blob = await response.blob();
        if (blob.type === 'image/png') {
            return blob;
        }
        return convertImageSrcToPngBlob(imageSrc);
    })();

    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlobPromise })]);
    return true;
}

export function computeUploadImageSize(width, height) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return { width: 1, height: 1 };
    }

    const longestEdge = Math.max(width, height);
    if (longestEdge <= UPLOAD_IMAGE_MAX_LONG_EDGE) {
        return {
            width: Math.round(width),
            height: Math.round(height)
        };
    }

    const scale = UPLOAD_IMAGE_MAX_LONG_EDGE / longestEdge;
    return {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale))
    };
}

function loadImageElementFromFile(file) {
    return new Promise((resolve, reject) => {
        const objectUrl = URL.createObjectURL(file);
        const image = new Image();
        image.onload = () => {
            URL.revokeObjectURL(objectUrl);
            resolve(image);
        };
        image.onerror = () => {
            URL.revokeObjectURL(objectUrl);
            reject(new Error('Image decode failed'));
        };
        image.src = objectUrl;
    });
}

export async function compressUploadImageToDataUrl(file) {
    const image = await loadImageElementFromFile(file);
    const targetSize = computeUploadImageSize(image.naturalWidth, image.naturalHeight);

    const canvas = document.createElement('canvas');
    canvas.width = targetSize.width;
    canvas.height = targetSize.height;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
        throw new Error('Canvas context unavailable');
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    ctx.drawImage(image, 0, 0, targetSize.width, targetSize.height);

    return canvas.toDataURL(UPLOAD_IMAGE_OUTPUT_MIME, UPLOAD_IMAGE_OUTPUT_QUALITY);
}

const PRINT_IMAGE_OUTPUT_MIME = 'image/jpeg';
const PRINT_IMAGE_OUTPUT_QUALITY = 0.92;
const PRINT_IMAGE_YIELD_INTERVAL = 8;

function isSameOriginImageSrc(src) {
    try {
        return new URL(src, window.location.href).origin === window.location.origin;
    } catch {
        return false;
    }
}

function encodeCanvasToPrintUrl(canvas) {
    return new Promise((resolve) => {
        canvas.toBlob((blob) => {
            if (blob) {
                resolve(URL.createObjectURL(blob));
                return;
            }
            try {
                resolve(canvas.toDataURL(PRINT_IMAGE_OUTPUT_MIME, PRINT_IMAGE_OUTPUT_QUALITY));
            } catch {
                resolve('');
            }
        }, PRINT_IMAGE_OUTPUT_MIME, PRINT_IMAGE_OUTPUT_QUALITY);
    });
}

/**
 * 导出 PDF 前，把页面上已加载完成的图片统一走一遍 canvas 编码，生成临时的
 * blob: URL，让打印页直接引用内存里的图，避免打印排版时对每张原图重新解码。
 * 返回 { urlMap, revokeAll }，用完后调用 revokeAll() 释放本次创建的 blob。
 */
export async function buildPrintImageUrlMap(sourceImageElements) {
    const urlMap = new Map();
    const createdUrls = [];
    const elements = Array.from(sourceImageElements || []);
    const seen = new Set();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    let processed = 0;

    for (const img of elements) {
        if (!img || !img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) continue;
        const src = img.currentSrc || img.src || '';
        if (!src || seen.has(src)) continue;
        seen.add(src);
        processed += 1;

        if (src.startsWith('data:') || src.startsWith('blob:')) {
            // 已经是内联数据或临时 blob 的直接复用，不必再编码一次。
            urlMap.set(src, src);
        } else if (ctx && isSameOriginImageSrc(src)) {
            // 跨源图片会把画布污染，打印时保持原图引用更安全。
            try {
                canvas.width = img.naturalWidth;
                canvas.height = img.naturalHeight;
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                const url = await encodeCanvasToPrintUrl(canvas);
                if (url) {
                    urlMap.set(src, url);
                    if (url.startsWith('blob:')) createdUrls.push(url);
                }
            } catch {
                try {
                    const dataUrl = canvas.toDataURL(PRINT_IMAGE_OUTPUT_MIME, PRINT_IMAGE_OUTPUT_QUALITY);
                    urlMap.set(src, dataUrl);
                } catch {
                    // 编码失败就跳过，保留原图引用
                }
            }
        }

        // 每处理 8 张让出一次事件循环，避免长时间占住主线程把页面卡死。
        if (processed % PRINT_IMAGE_YIELD_INTERVAL === 0) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
    }

    return {
        urlMap,
        revokeAll() {
            createdUrls.forEach((url) => {
                try { URL.revokeObjectURL(url); } catch { /* ignore */ }
            });
            createdUrls.length = 0;
        }
    };
}

/**
 * 等待容器内所有带有效 src 的图片加载完成并完成 decode，整体用 timeoutMs 兜底，
 * 防止个别图片迟迟不触发 load/decode 时把打印流程永久挂起。
 */
export async function waitForImagesDecoded(container, { timeoutMs = 4000 } = {}) {
    if (!container) return;
    const images = Array.from(container.querySelectorAll('img'))
        .filter((img) => img.getAttribute('src'));
    if (images.length === 0) return;

    const waits = images.map((img) => new Promise((resolve) => {
        const settle = () => {
            if (typeof img.decode === 'function') {
                img.decode().catch(() => {}).finally(resolve);
            } else {
                resolve();
            }
        };
        if (img.complete) {
            settle();
            return;
        }
        img.addEventListener('load', settle, { once: true });
        img.addEventListener('error', () => resolve(), { once: true });
    }));

    await Promise.race([
        Promise.all(waits),
        new Promise((resolve) => setTimeout(resolve, timeoutMs))
    ]);
}
