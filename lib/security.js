const crypto = require('node:crypto');
const { promisify } = require('node:util');

const scryptAsync = promisify(crypto.scrypt);
const DEFAULT_SCRYPT_PARAMS = Object.freeze({
  N: 131072, r: 8, p: 1, keyLength: 32, saltLength: 16, maxmem: 256 * 1024 * 1024
});
const DEFAULT_TEMPORARY_PASSWORD = '123456';

class AsyncSemaphore {
  constructor(limit) { this.limit = limit; this.active = 0; this.waiters = []; }
  async run(action) {
    if (this.active >= this.limit) await new Promise((resolve) => this.waiters.push(resolve));
    this.active += 1;
    try { return await action(); } finally { this.active -= 1; this.waiters.shift()?.(); }
  }
}

const passwordWork = new AsyncSemaphore(2);

const normalizeUsername = (value) => {
  const u = String(value || '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{2,31}$/.test(u) ? u : null;
};

const validatePassword = (password) => typeof password === 'string'
  && Array.from(password).length >= 12 && Array.from(password).length <= 128 && Buffer.byteLength(password, 'utf8') <= 512;

const normalizeScryptParams = (params = {}) => ({ ...DEFAULT_SCRYPT_PARAMS, ...params });

async function deriveScrypt(password, salt, params) {
  const { keyLength, N, r, p, maxmem } = normalizeScryptParams(params);
  return passwordWork.run(() => scryptAsync(password, salt, keyLength, { N, r, p, maxmem }));
}

async function encodePasswordHash(password, params = {}) {
  const n = normalizeScryptParams(params);
  const salt = crypto.randomBytes(n.saltLength);
  const derived = await deriveScrypt(password, salt, n);
  return ['scrypt', n.N, n.r, n.p, salt.toString('base64url'), Buffer.from(derived).toString('base64url')].join('$');
}

async function hashPassword(password, params = {}) {
  if (!validatePassword(password)) throw new Error('Password must contain 12 to 128 characters');
  return encodePasswordHash(password, params);
}

const hashTemporaryPassword = (params = {}) => encodePasswordHash(DEFAULT_TEMPORARY_PASSWORD, params);

function parsePasswordHash(encoded) {
  const parts = String(encoded || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [N, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  let salt, expected;
  try {
    salt = Buffer.from(parts[4], 'base64url');
    expected = Buffer.from(parts[5], 'base64url');
  } catch { return null; }
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) || !salt.length || !expected.length) return null;
  return { N, r, p, salt, expected, keyLength: expected.length, maxmem: Math.max(256 * 1024 * 1024, 128 * N * r + 1024 * 1024) };
}

async function verifyPassword(password, encoded) {
  const parsed = parsePasswordHash(encoded);
  if (!parsed || typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 512) return false;
  const actual = Buffer.from(await deriveScrypt(password, parsed.salt, parsed));
  return actual.length === parsed.expected.length && crypto.timingSafeEqual(actual, parsed.expected);
}

async function performDummyPasswordCheck(password, params = {}) {
  const n = normalizeScryptParams(params);
  await deriveScrypt(Buffer.from(String(password || ''), 'utf8').subarray(0, 512), Buffer.alloc(n.saltLength, 0x5a), n);
  return false;
}

const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const tokenHash = (token) => crypto.createHash('sha256').update(String(token || ''), 'utf8').digest();
const deriveCsrfToken = (sessionToken) => crypto.createHmac('sha256', String(sessionToken || '')).update('card-storyboard-csrf-v1').digest('base64url');
const stableHash = (value) => crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');

function parseCookies(header) {
  const cookies = {};
  for (const part of String(header || '').split(';')) {
    const sep = part.indexOf('=');
    if (sep <= 0) continue;
    try { cookies[part.slice(0, sep).trim()] = decodeURIComponent(part.slice(sep + 1).trim()); } catch { /* ignore */ }
  }
  return cookies;
}

function serializeCookie(name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path || '/'}`];
  if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
  if (options.httpOnly !== false) parts.push('HttpOnly');
  parts.push(`SameSite=${options.sameSite || 'Lax'}`);
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

function pruneExpired(entries, windowMs, now) {
  if (entries.size <= 5000) return;
  for (const [key, entry] of entries) if (now - entry.startedAt >= windowMs) entries.delete(key);
}

class LoginRateLimiter {
  constructor({ windowMs = 15 * 60 * 1000, accountLimit = 5, ipLimit = 30 } = {}) {
    this.windowMs = windowMs; this.accountLimit = accountLimit; this.ipLimit = ipLimit; this.entries = new Map();
  }

  peekActive(key, now) {
    const entry = this.entries.get(key);
    return entry && now - entry.startedAt < this.windowMs ? entry : null;
  }

  getEntry(key, now) {
    let entry = this.peekActive(key, now);
    if (!entry) { entry = { startedAt: now, failures: 0 }; this.entries.set(key, entry); }
    return entry;
  }

  check(ip, username, now = Date.now()) {
    const acc = this.peekActive(`account:${ip}:${username}`, now);
    const ipE = this.peekActive(`ip:${ip}`, now);
    const accBlocked = Boolean(acc && acc.failures >= this.accountLimit);
    const ipBlocked = Boolean(ipE && ipE.failures >= this.ipLimit);
    if (!accBlocked && !ipBlocked) return { allowed: true, retryAfterSeconds: 0 };
    const retryAt = Math.max(accBlocked ? acc.startedAt + this.windowMs : 0, ipBlocked ? ipE.startedAt + this.windowMs : 0);
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((retryAt - now) / 1000)) };
  }

  recordFailure(ip, username, now = Date.now()) {
    this.getEntry(`account:${ip}:${username}`, now).failures += 1;
    this.getEntry(`ip:${ip}`, now).failures += 1;
    pruneExpired(this.entries, this.windowMs, now);
  }

  clear(ip, username) { this.entries.delete(`account:${ip}:${username}`); }
}

class RegistrationRateLimiter {
  constructor({ windowMs = 15 * 60 * 1000, limit = 5 } = {}) {
    this.windowMs = windowMs; this.limit = limit; this.entries = new Map();
  }

  consume(ip, now = Date.now()) {
    const key = String(ip || 'unknown');
    let entry = this.entries.get(key);
    if (!entry || now - entry.startedAt >= this.windowMs) { entry = { startedAt: now, attempts: 0 }; this.entries.set(key, entry); }
    if (entry.attempts >= this.limit) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((entry.startedAt + this.windowMs - now) / 1000)) };
    }
    entry.attempts += 1;
    pruneExpired(this.entries, this.windowMs, now);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

module.exports = {
  DEFAULT_SCRYPT_PARAMS, DEFAULT_TEMPORARY_PASSWORD, LoginRateLimiter, RegistrationRateLimiter,
  deriveCsrfToken, hashPassword, hashTemporaryPassword, normalizeScryptParams, normalizeUsername,
  parseCookies, performDummyPasswordCheck, randomToken, serializeCookie, stableHash,
  tokenHash, validatePassword, verifyPassword
};
