import assert from 'node:assert/strict';

/**
 * Create a deterministic Mulberry32 PRNG instance.
 * @param {number} [seed=0x5eed1234]
 */
export function createRng(seed = 0x5eed1234) {
  let state = seed >>> 0;

  function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function int(min, max) {
    const lo = Math.ceil(Math.min(min, max));
    const hi = Math.floor(Math.max(min, max));
    return lo + Math.floor(next() * (hi - lo + 1));
  }

  function float(min, max) {
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    if (lo === hi) return lo;
    return lo + next() * (hi - lo);
  }

  function bool(prob = 0.5) {
    return next() < prob;
  }

  function pick(arr) {
    if (!Array.isArray(arr) || arr.length === 0) {
      throw new Error('rng.pick requires a non-empty array');
    }
    return arr[Math.floor(next() * arr.length)];
  }

  function shuffle(arr) {
    const copy = Array.from(arr);
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = int(0, i);
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  return { next, int, float, bool, pick, shuffle };
}

function dedupeValues(values) {
  const seen = new Set();
  const out = [];
  for (const v of values) {
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

function shrinkTowardNumber(value, target, min, max, isInteger) {
  if (typeof value !== 'number' || Number.isNaN(value) || value < min || value > max) {
    return [];
  }
  if (Object.is(value, target)) return [];

  const candidates = [];
  const push = (n) => {
    if (n >= min && n <= max && !Object.is(n, value)) {
      candidates.push(n);
    }
  };

  push(target);
  let cur = value;
  for (let i = 0; i < 8; i += 1) {
    const mid = isInteger
      ? target + Math.trunc((cur - target) / 2)
      : target + (cur - target) / 2;
    if (Object.is(mid, cur) || Object.is(mid, target)) break;
    push(mid);
    cur = mid;
  }
  if (isInteger) {
    push(value > target ? value - 1 : value + 1);
  } else {
    push(Math.round(value));
    push(Math.round(value * 10) / 10);
    push(Math.round(value * 100) / 100);
  }
  return dedupeValues(candidates);
}

function shrinkArrayElements(arr, minLength, elemArb, filterFn = null) {
  if (!Array.isArray(arr)) return [];
  const candidates = [];
  const push = (candidate) => {
    if (candidate.length < minLength) return;
    if (filterFn && !filterFn(candidate)) return;
    candidates.push(candidate);
  };

  if (arr.length > minLength) {
    if (minLength === 0) {
      push([]);
    } else {
      push(arr.slice(0, minLength));
    }

    const half = Math.floor(arr.length / 2);
    if (half >= minLength && half < arr.length) {
      push(arr.slice(0, half));
      push(arr.slice(arr.length - half));
    }

    for (let i = 0; i < arr.length; i += 1) {
      if (arr.length - 1 >= minLength) {
        push([...arr.slice(0, i), ...arr.slice(i + 1)]);
      }
    }
  }

  for (let i = 0; i < arr.length; i += 1) {
    for (const shrunkElem of elemArb.shrink(arr[i])) {
      const copy = arr.slice();
      copy[i] = shrunkElem;
      push(copy);
    }
  }

  return candidates;
}

export const arb = {
  integer(min = -100, max = 100) {
    const lo = Math.ceil(Math.min(min, max));
    const hi = Math.floor(Math.max(min, max));
    const target = lo <= 0 && hi >= 0 ? 0 : lo;
    return {
      generate(rng) {
        return rng.int(lo, hi);
      },
      shrink(value) {
        if (!Number.isInteger(value)) return [];
        return shrinkTowardNumber(value, target, lo, hi, true);
      }
    };
  },

  float(min = 0, max = 100) {
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    const target = lo <= 0 && hi >= 0 ? 0 : lo;
    return {
      generate(rng) {
        return rng.float(lo, hi);
      },
      shrink(value) {
        return shrinkTowardNumber(value, target, lo, hi, false);
      }
    };
  },

  boolean() {
    return {
      generate(rng) {
        return rng.bool(0.5);
      },
      shrink(value) {
        return value === true ? [false] : [];
      }
    };
  },

  constant(value) {
    return {
      generate() {
        return value;
      },
      shrink() {
        return [];
      }
    };
  },

  constantFrom(...values) {
    if (values.length === 0) {
      throw new Error('arb.constantFrom requires at least one value');
    }
    return {
      generate(rng) {
        return rng.pick(values);
      },
      shrink(value) {
        const idx = values.findIndex((item) => Object.is(item, value));
        if (idx <= 0) return [];
        return values.slice(0, idx);
      }
    };
  },

  oneOf(...arbs) {
    if (arbs.length === 0) {
      throw new Error('arb.oneOf requires at least one arbitrary');
    }
    return {
      generate(rng) {
        return rng.pick(arbs).generate(rng);
      },
      shrink(value) {
        const results = [];
        for (const candidateArb of arbs) {
          try {
            const shrunk = candidateArb.shrink(value);
            if (shrunk && typeof shrunk[Symbol.iterator] === 'function') {
              for (const item of shrunk) {
                results.push(item);
              }
            }
          } catch {
            // Ignore arbitraries for mismatched variant types.
          }
        }
        return results;
      }
    };
  },

  string({ minLength = 0, maxLength = 20, chars = 'abcdefghijklmnopqrstuvwxyz0123456789_- ' } = {}) {
    const lo = Math.max(0, minLength);
    const hi = Math.max(lo, maxLength);
    const charList = Array.from(String(chars || 'a'));
    return {
      generate(rng) {
        const len = rng.int(lo, hi);
        let out = '';
        for (let i = 0; i < len; i += 1) {
          out += rng.pick(charList);
        }
        return out;
      },
      shrink(value) {
        if (typeof value !== 'string' || value.length <= lo) return [];
        const candidates = [];
        if (lo === 0) {
          candidates.push('');
        } else {
          candidates.push(value.slice(0, lo));
        }
        const half = Math.floor(value.length / 2);
        if (half >= lo && half < value.length) {
          candidates.push(value.slice(0, half));
          candidates.push(value.slice(value.length - half));
        }
        for (let i = 0; i < value.length; i += 1) {
          if (value.length - 1 >= lo) {
            candidates.push(value.slice(0, i) + value.slice(i + 1));
          }
        }
        return dedupeValues(candidates).filter((item) => item !== value);
      }
    };
  },

  hexColor() {
    const toHex = (n) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0');
    const format = (r, g, b) => `#${toHex(r)}${toHex(g)}${toHex(b)}`;
    return {
      generate(rng) {
        return format(rng.int(0, 255), rng.int(0, 255), rng.int(0, 255));
      },
      shrink(value) {
        if (typeof value !== 'string') return [];
        const match = /^#([0-9a-fA-F]{6})$/.exec(value.trim());
        if (!match) return [];
        const r = parseInt(match[1].slice(0, 2), 16);
        const g = parseInt(match[1].slice(2, 4), 16);
        const b = parseInt(match[1].slice(4, 6), 16);
        const lower = value.trim().toLowerCase();
        const candidates = [
          '#ffffff',
          '#000000',
          '#808080',
          format(Math.ceil((r + 255) / 2), Math.ceil((g + 255) / 2), Math.ceil((b + 255) / 2)),
          format(Math.floor(r / 2), Math.floor(g / 2), Math.floor(b / 2)),
          format(r, 0, 0),
          format(0, g, 0),
          format(0, 0, b),
          format(Math.round(r / 17) * 17, Math.round(g / 17) * 17, Math.round(b / 17) * 17)
        ];
        return dedupeValues(candidates).filter((item) => item !== lower);
      }
    };
  },

  array(elemArb, { minLength = 0, maxLength = 12 } = {}) {
    const lo = Math.max(0, minLength);
    const hi = Math.max(lo, maxLength);
    return {
      generate(rng) {
        const len = rng.int(lo, hi);
        const out = [];
        for (let i = 0; i < len; i += 1) {
          out.push(elemArb.generate(rng));
        }
        return out;
      },
      shrink(value) {
        return shrinkArrayElements(value, lo, elemArb);
      }
    };
  },

  uniqueArray(elemArb, { minLength = 0, maxLength = 12, keyFn = (x) => x } = {}) {
    const lo = Math.max(0, minLength);
    const hi = Math.max(lo, maxLength);
    const allUnique = (arr) => {
      const seen = new Set();
      for (const item of arr) {
        const key = keyFn(item);
        if (seen.has(key)) return false;
        seen.add(key);
      }
      return true;
    };
    return {
      generate(rng) {
        const target = rng.int(lo, hi);
        const out = [];
        const seen = new Set();
        const maxAttempts = Math.max(60, target * 15);
        for (let i = 0; i < maxAttempts && out.length < target; i += 1) {
          const item = elemArb.generate(rng);
          const key = keyFn(item);
          if (!seen.has(key)) {
            seen.add(key);
            out.push(item);
          }
        }
        if (out.length < lo) {
          throw new Error(`arb.uniqueArray could not generate minLength=${lo} unique items`);
        }
        return out;
      },
      shrink(value) {
        return shrinkArrayElements(value, lo, elemArb, allUnique);
      }
    };
  },

  tuple(...arbs) {
    return {
      generate(rng) {
        return arbs.map((itemArb) => itemArb.generate(rng));
      },
      shrink(value) {
        if (!Array.isArray(value) || value.length !== arbs.length) return [];
        const candidates = [];
        for (let i = 0; i < arbs.length; i += 1) {
          for (const shrunk of arbs[i].shrink(value[i])) {
            const copy = value.slice();
            copy[i] = shrunk;
            candidates.push(copy);
          }
        }
        return candidates;
      }
    };
  },

  record(shape) {
    const entries = Object.entries(shape);
    return {
      generate(rng) {
        const out = {};
        for (const [key, fieldArb] of entries) {
          out[key] = fieldArb.generate(rng);
        }
        return out;
      },
      shrink(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
        const candidates = [];
        for (const [key, fieldArb] of entries) {
          for (const shrunk of fieldArb.shrink(value[key])) {
            candidates.push({ ...value, [key]: shrunk });
          }
        }
        return candidates;
      }
    };
  },

  map(baseArb, fn) {
    const rawCache = new Map();
    const remember = (mapped, raw) => {
      if (rawCache.size > 4096) rawCache.clear();
      rawCache.set(mapped, raw);
    };
    return {
      generate(rng) {
        const raw = baseArb.generate(rng);
        const mapped = fn(raw);
        remember(mapped, raw);
        return mapped;
      },
      shrink(value) {
        if (!rawCache.has(value)) return [];
        const raw = rawCache.get(value);
        const candidates = [];
        for (const shrunkRaw of baseArb.shrink(raw)) {
          const mapped = fn(shrunkRaw);
          if (!Object.is(mapped, value)) {
            remember(mapped, shrunkRaw);
            candidates.push(mapped);
          }
        }
        return candidates;
      }
    };
  },

  filter(baseArb, pred, maxTries = 60) {
    return {
      generate(rng) {
        for (let i = 0; i < maxTries; i += 1) {
          const candidate = baseArb.generate(rng);
          if (pred(candidate)) return candidate;
        }
        throw new Error(`arb.filter failed to match predicate within ${maxTries} attempts`);
      },
      shrink(value) {
        const candidates = [];
        for (const item of baseArb.shrink(value)) {
          try {
            if (pred(item)) candidates.push(item);
          } catch {
            // Skip invalid shrunk values.
          }
        }
        return candidates;
      }
    };
  }
};

function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function buildFailureError({ seed, run, runs, shrinkSteps, counterexample, error }) {
  const hexSeed = `0x${(seed >>> 0).toString(16)}`;
  const origMsg = error?.message || String(error || 'Assertion failed');
  const origStack = error?.stack ? `\nOriginal stack:\n${error.stack}` : '';
  return new assert.AssertionError({
    message: [
      `Property failed after ${run}/${runs} runs (seed=${hexSeed} / ${seed}, shrinkSteps=${shrinkSteps})`,
      `Counterexample: ${safeJson(counterexample)}`,
      `Error: ${origMsg}${origStack}`
    ].join('\n'),
    actual: counterexample,
    operator: 'forAll'
  });
}

function runSyncPredicate(predicate, value) {
  try {
    const result = predicate(value);
    if (result === false) {
      return { ok: false, error: new Error('Predicate returned false') };
    }
    return { ok: true, error: null };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error : new Error(String(error)) };
  }
}

async function runAsyncPredicate(asyncPredicate, value) {
  try {
    const result = await asyncPredicate(value);
    if (result === false) {
      return { ok: false, error: new Error('Predicate returned false') };
    }
    return { ok: true, error: null };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error : new Error(String(error)) };
  }
}

export function forAll(
  arbitrary,
  predicate,
  { runs = Number(process.env.PBT_RUNS) || 80, seed = Number(process.env.PBT_SEED) || 0x5eed1234, maxShrinks = 200 } = {}
) {
  const envRuns = Number(process.env.PBT_RUNS);
  const totalRuns = Number.isInteger(envRuns) && envRuns > 0 ? Math.max(runs, envRuns) : runs;
  const rng = createRng(seed);
  for (let i = 0; i < totalRuns; i += 1) {
    const val = arbitrary.generate(rng);
    const initial = runSyncPredicate(predicate, val);
    if (initial.ok) continue;

    let current = val;
    let lastError = initial.error;
    let shrinkSteps = 0;
    const seen = new Set([safeJson(current)]);

    while (shrinkSteps < maxShrinks) {
      let improved = false;
      for (const candidate of arbitrary.shrink(current)) {
        const key = safeJson(candidate);
        if (seen.has(key)) continue;
        seen.add(key);

        const check = runSyncPredicate(predicate, candidate);
        if (!check.ok) {
          current = candidate;
          lastError = check.error;
          shrinkSteps += 1;
          improved = true;
          break;
        }
      }
      if (!improved) break;
    }

    throw buildFailureError({
      seed,
      run: i + 1,
      runs: totalRuns,
      shrinkSteps,
      counterexample: current,
      error: lastError
    });
  }
}

export async function forAllAsync(
  arbitrary,
  asyncPredicate,
  { runs = Number(process.env.PBT_RUNS) || 20, seed = Number(process.env.PBT_SEED) || 0x5eed1234, maxShrinks = 60 } = {}
) {
  const envAsync = Number(process.env.PBT_ASYNC_RUNS);
  const envSync = Number(process.env.PBT_RUNS);
  const totalRuns = Number.isInteger(envAsync) && envAsync > 0
    ? envAsync
    : (Number.isInteger(envSync) && envSync > 0 ? Math.max(runs, Math.min(50, Math.ceil(envSync / 10))) : runs);
  const rng = createRng(seed);
  for (let i = 0; i < totalRuns; i += 1) {
    const val = arbitrary.generate(rng);
    const initial = await runAsyncPredicate(asyncPredicate, val);
    if (initial.ok) continue;

    let current = val;
    let lastError = initial.error;
    let shrinkSteps = 0;
    const seen = new Set([safeJson(current)]);

    while (shrinkSteps < maxShrinks) {
      let improved = false;
      for (const candidate of arbitrary.shrink(current)) {
        const key = safeJson(candidate);
        if (seen.has(key)) continue;
        seen.add(key);

        const check = await runAsyncPredicate(asyncPredicate, candidate);
        if (!check.ok) {
          current = candidate;
          lastError = check.error;
          shrinkSteps += 1;
          improved = true;
          break;
        }
      }
      if (!improved) break;
    }

    throw buildFailureError({
      seed,
      run: i + 1,
      runs: totalRuns,
      shrinkSteps,
      counterexample: current,
      error: lastError
    });
  }
}

export function registerInvariant(testFn, id, title, options = {}, fn = undefined) {
  let opts = options;
  let body = fn;
  if (typeof opts === 'function' && body === undefined) {
    body = opts;
    opts = {};
  }
  const { knownBrokenInBaseline = false, reason = '' } = opts || {};
  const label = knownBrokenInBaseline
    ? `[${id}][BASELINE-COUNTEREXAMPLE] ${title}`
    : `[${id}] ${title}`;

  testFn(label, async () => {
    if (process.env.CHECK_ALL_INVARIANTS === '1') {
      await body();
      return;
    }
    if (knownBrokenInBaseline) {
      let threw = false;
      try {
        await body();
      } catch {
        threw = true;
      }
      if (!threw) {
        assert.fail(
          `Invariant [${id}] (${title}) is marked knownBrokenInBaseline${reason ? ` (${reason})` : ''}, ` +
          'but passed unexpectedly. Please flip knownBrokenInBaseline to false.'
        );
      }
      return;
    }
    await body();
  });
}

/**
 * Strip CSS /* ... *\/ comments while ignoring quoted strings and preserving line count.
 * @param {string} css
 */
export function stripCssComments(css) {
  return String(css ?? '').replace(
    /(["'])(?:\\[\s\S]|(?!\1)[^\\\n])*\1|\/\*[\s\S]*?\*\//g,
    (match, quote) => {
      if (quote) return match;
      return match.replace(/[^\n]/g, '');
    }
  );
}
