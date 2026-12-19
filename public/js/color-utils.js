export const DEFAULT_TEXT_COLOR_TOKEN = '__default_text_color__';
export const DEFAULT_SCENE_HEADER_COLOR = '#fffdf8';
export const LEGACY_DEFAULT_SCENE_HEADER_COLOR = '#64748b';
export const WHITE_TEXT_MIN_CONTRAST = 3.8;

export const TEXT_COLOR_OPTIONS = [
    { value: DEFAULT_TEXT_COLOR_TOKEN, label: '默认色', swatch: 'var(--text-main)' },
    { value: '#334155', label: '深灰' },
    { value: '#3b82f6', label: '蓝色' },
    { value: '#4f46e5', label: '靛蓝' },
    { value: '#be123c', label: '玫红' },
    { value: '#b45309', label: '橙棕' },
    { value: '#166534', label: '绿色' },
    { value: '#0f766e', label: '青绿' }
];

// Precompute sRGB -> linear luminance table for all 256 8-bit channel values.
const SRGB_LIN = Float64Array.from({ length: 256 }, (_, i) => {
    const c = i / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const packedToHex = (rgb) => `#${((1 << 24) | rgb).toString(16).slice(1)}`;
const relativeLuminancePacked = (rgb) => (
    (0.2126 * SRGB_LIN[(rgb >> 16) & 255])
    + (0.7152 * SRGB_LIN[(rgb >> 8) & 255])
    + (0.0722 * SRGB_LIN[rgb & 255])
);
const whiteContrastPacked = (rgb) => 1.05 / (relativeLuminancePacked(rgb) + 0.05);

function parseHexPacked(hex) {
    if (typeof hex !== 'string') return -1;
    let s = hex.trim();
    if (s.charCodeAt(0) === 35) s = s.slice(1);
    if (s.length === 3) {
        if (!/^[0-9a-fA-F]{3}$/.test(s)) return -1;
        const n = parseInt(s, 16);
        return ((((n >> 8) & 15) * 17) << 16) | ((((n >> 4) & 15) * 17) << 8) | ((n & 15) * 17);
    }
    return /^[0-9a-fA-F]{6}$/.test(s) ? parseInt(s, 16) : -1;
}

function hslToRgbPacked(h, s, l) {
    const nh = ((h % 360) + 360) % 360;
    const ns = clamp(s, 0, 100) / 100;
    const nl = clamp(l, 0, 100) / 100;
    const chroma = (1 - Math.abs((2 * nl) - 1)) * ns;
    const x = chroma * (1 - Math.abs(((nh / 60) % 2) - 1));
    const match = nl - (chroma / 2);
    const sector = Math.floor(nh / 60) % 6;
    let r1 = 0, g1 = 0, b1 = 0;
    if (sector === 0) { r1 = chroma; g1 = x; }
    else if (sector === 1) { r1 = x; g1 = chroma; }
    else if (sector === 2) { g1 = chroma; b1 = x; }
    else if (sector === 3) { g1 = x; b1 = chroma; }
    else if (sector === 4) { r1 = x; b1 = chroma; }
    else { r1 = chroma; b1 = x; }
    return (Math.round((r1 + match) * 255) << 16) | (Math.round((g1 + match) * 255) << 8) | Math.round((b1 + match) * 255);
}

export function ensureWhiteTextReadableHex(inputHex, minContrast = WHITE_TEXT_MIN_CONTRAST) {
    const packed = parseHexPacked(inputHex);
    if (packed < 0) return inputHex;
    if (whiteContrastPacked(packed) >= minContrast) return packedToHex(packed);

    const red = ((packed >> 16) & 255) / 255;
    const green = ((packed >> 8) & 255) / 255;
    const blue = (packed & 255) / 255;
    const max = Math.max(red, green, blue);
    const min = Math.min(red, green, blue);
    const delta = max - min;
    const lightness = (max + min) / 2;
    const l = Math.round(lightness * 100);
    if (l <= 8) return packedToHex(packed);

    let h = 0, s = 0;
    if (delta !== 0) {
        s = Math.round((delta / (1 - Math.abs((2 * lightness) - 1))) * 100);
        let hue = max === red ? 60 * (((green - blue) / delta) % 6) : (max === green ? 60 * (((blue - red) / delta) + 2) : 60 * (((red - green) / delta) + 4));
        if (hue < 0) hue += 360;
        h = Math.round(hue);
    }

    let lo = 8, hi = l - 1, bestRgb = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const rgb = hslToRgbPacked(h, s, mid);
        if (whiteContrastPacked(rgb) >= minContrast) { bestRgb = rgb; lo = mid + 1; }
        else hi = mid - 1;
    }
    return packedToHex(bestRgb >= 0 ? bestRgb : hslToRgbPacked(h, s, 8));
}

export function normalizeSceneHeaderColor(inputHex) {
    const packed = parseHexPacked(inputHex);
    if (packed < 0) return inputHex;
    const normalizedHex = packedToHex(packed);
    if (normalizedHex === LEGACY_DEFAULT_SCENE_HEADER_COLOR || normalizedHex === DEFAULT_SCENE_HEADER_COLOR) return DEFAULT_SCENE_HEADER_COLOR;
    return ensureWhiteTextReadableHex(normalizedHex);
}

export function isLightSceneHeaderColor(inputHex) {
    const packed = parseHexPacked(inputHex);
    return packed >= 0 && relativeLuminancePacked(packed) >= 0.7;
}

const PRESET_SCENE_COLOR_ROWS = [
    ['#e81f1f', '#8f740d', '#29b52c', '#1b89ad', '#a334da'],
    ['#cf0d0d', '#b55f12', '#2d7e49', '#1848cf', '#7d18b3'],
    ['#d65800', '#6f3b12', '#085f17', DEFAULT_SCENE_HEADER_COLOR, '#000000']
].map((row) => row.map((hex) => normalizeSceneHeaderColor(hex)));

export const buildPresetSceneColorRows = () => PRESET_SCENE_COLOR_ROWS.map((row) => row.slice());
