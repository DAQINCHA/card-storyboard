const PERF_QUERY_PARAM = 'perfProfile';
const PERF_STORAGE_KEY = 'storyboard:perf-profile';
const hasWindow = typeof window !== 'undefined';
const hasStorage = typeof localStorage !== 'undefined';
const perfQueryValue = hasWindow ? new URLSearchParams(window.location.search).get(PERF_QUERY_PARAM) : null;
const perfEnabledFromStorage = hasStorage ? localStorage.getItem(PERF_STORAGE_KEY) === '1' : false;

export const perfState = {
    enabled: perfQueryValue === '0' ? false : (perfQueryValue === '1' || perfEnabledFromStorage),
    stats: new Map()
};

export const perfNow = () => (hasWindow && typeof window.performance?.now === 'function' ? window.performance.now() : Date.now());

function resolvePerfMeta(metaOrFactory) {
    if (typeof metaOrFactory !== 'function') return metaOrFactory || null;
    try { return metaOrFactory(); } catch { return { metaError: true }; }
}

export function perfRecord(name, durationMs, metaOrFactory = null) {
    if (!perfState.enabled || !Number.isFinite(durationMs)) return;
    const stat = perfState.stats.get(name) || { count: 0, total: 0, min: Infinity, max: 0, last: 0, lastMeta: null };
    stat.count += 1;
    stat.total += durationMs;
    stat.min = Math.min(stat.min, durationMs);
    stat.max = Math.max(stat.max, durationMs);
    stat.last = durationMs;
    stat.lastMeta = resolvePerfMeta(metaOrFactory);
    perfState.stats.set(name, stat);
    if (durationMs >= 16) {
        const msg = `[perf] ${name}: ${durationMs.toFixed(2)}ms`;
        stat.lastMeta ? console.log(msg, stat.lastMeta) : console.log(msg);
    }
}

export function perfMeasureSync(name, fn, metaOrFactory = null) {
    const startedAt = perfNow();
    try { return fn(); } finally { perfRecord(name, perfNow() - startedAt, metaOrFactory); }
}

export async function perfMeasureAsync(name, fn, metaOrFactory = null) {
    const startedAt = perfNow();
    try { return await fn(); } finally { perfRecord(name, perfNow() - startedAt, metaOrFactory); }
}

export function printPerfReport() {
    const rows = Array.from(perfState.stats.entries(), ([name, stat]) => ({
        name,
        count: stat.count,
        avgMs: Number((stat.count > 0 ? stat.total / stat.count : 0).toFixed(2)),
        maxMs: Number(stat.max.toFixed(2)),
        minMs: Number((Number.isFinite(stat.min) ? stat.min : 0).toFixed(2)),
        lastMs: Number(stat.last.toFixed(2)),
        lastMeta: stat.lastMeta ? JSON.stringify(stat.lastMeta) : ''
    })).sort((a, b) => b.avgMs - a.avgMs);
    console.table(rows);
    return rows;
}

if (hasWindow) {
    window.storyboardPerf = {
        enable() { perfState.enabled = true; if (hasStorage) localStorage.setItem(PERF_STORAGE_KEY, '1'); console.info('[perf] enabled'); },
        disable() { perfState.enabled = false; if (hasStorage) localStorage.removeItem(PERF_STORAGE_KEY); console.info('[perf] disabled'); },
        reset() { perfState.stats.clear(); console.info('[perf] stats reset'); },
        report: () => printPerfReport(),
        status: () => ({ enabled: perfState.enabled, queryValue: perfQueryValue, samples: perfState.stats.size })
    };
}
if (perfState.enabled) console.info('[perf] profiling enabled (query ?perfProfile=1, disable with ?perfProfile=0)');
