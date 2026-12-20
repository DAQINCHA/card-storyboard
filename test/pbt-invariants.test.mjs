import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  arb,
  forAll,
  registerInvariant,
  stripCssComments
} from './helpers/pbt.mjs';
import { computeProjectDiffOps, createCollabClient, sendOps } from '../public/js/collab.js';
import { ensureWhiteTextReadableHex, WHITE_TEXT_MIN_CONTRAST } from '../public/js/color-utils.js';
import { createProjectHistory } from '../public/js/history.js';
import { createImageRecoveryCache } from '../public/js/image-recovery-cache.js';
import { normalizeProjectId } from '../public/js/router.js';
import { createRundownController } from '../public/js/rundown.js';

const require = createRequire(import.meta.url);
const { createStoryboardApplication, setupDatabase } = require('../server.js');
const { normalizeSingleIdShotUnits } = require('../lib/schema.js');
const {
  LoginRateLimiter,
  hashPassword,
  normalizeUsername,
  parseCookies,
  serializeCookie,
  validatePassword
} = require('../lib/security.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.dirname(__dirname);

const TEST_ORIGIN = 'http://storyboard.test';
const TEST_PASSWORD = 'correct horse battery staple';
const TEST_TEMPORARY_PASSWORD = '123456';
const TEST_PASSWORD_PARAMS = { N: 1024, r: 8, p: 1, maxmem: 16 * 1024 * 1024 };
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function readRepoFile(relPath) {
  return readFileSync(path.join(projectRoot, relPath), 'utf8');
}

function makeCard(cardId, overrides = {}) {
  return {
    cardId,
    shotUnitId: `unit-${cardId}`,
    headerColor: '#cccccc',
    vfx: false,
    timeRange: '',
    move: 'Static固定',
    action: '',
    shotSize: '',
    cameraMovement: '',
    camera: '',
    dialogue: '',
    actionHtml: '',
    cameraHtml: '',
    dialogueHtml: '',
    imageId: '',
    imageSrc: '',
    hasImage: false,
    ...overrides
  };
}

function makeSnapshot(name, shots, overrides = {}) {
  return {
    name,
    scene: '',
    aspectRatio: '16/9',
    shots,
    rundown: { version: 1, days: [] },
    ...overrides
  };
}

async function withServer(run) {
  const directory = mkdtempSync(path.join(tmpdir(), 'card-storyboard-pbt-'));
  const databasePath = path.join(directory, 'storyboard.db');
  const passwordHash = await hashPassword(TEST_PASSWORD, TEST_PASSWORD_PARAMS);
  setupDatabase({
    databasePath,
    username: 'admin',
    displayName: 'Administrator',
    passwordHash
  });
  const application = createStoryboardApplication({
    databasePath,
    publicDir: path.join(projectRoot, 'public'),
    publicOrigin: TEST_ORIGIN,
    allowedOrigins: [TEST_ORIGIN],
    allowedHosts: ['127.0.0.1'],
    passwordParams: TEST_PASSWORD_PARAMS
  });
  await new Promise((resolve) => application.server.listen(0, '127.0.0.1', resolve));
  const address = application.server.address();
  try {
    await run(`http://127.0.0.1:${address.port}`, databasePath, application);
  } finally {
    await application.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

async function login(baseUrl, username = 'admin', password = TEST_PASSWORD) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN },
    body: JSON.stringify({ username, password })
  });
  const payload = await response.json();
  assert.equal(response.status, 200, JSON.stringify(payload));
  const setCookie = response.headers.get('set-cookie');
  const cookie = setCookie.split(';', 1)[0];
  return { cookie, csrf: payload.csrfToken, user: payload.user };
}

function api(baseUrl, session, pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (session) headers.Cookie = session.cookie;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (session && !['GET', 'HEAD'].includes(String(options.method || 'GET').toUpperCase())) {
    headers.Origin = TEST_ORIGIN;
    headers['X-CSRF-Token'] = session.csrf;
  }
  return fetch(`${baseUrl}${pathname}`, {
    ...options,
    headers,
    ...(options.body !== undefined
      ? { body: typeof options.body === 'string' ? options.body : JSON.stringify(options.body) }
      : {})
  });
}

async function apiJsonOrThrow(baseUrl, session, pathname, options = {}) {
  const response = await api(baseUrl, session, pathname, options);
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (!response.ok) {
    const err = new Error(parsed?.error || `HTTP ${response.status}`);
    err.status = response.status;
    err.code = parsed?.code || '';
    err.details = parsed?.details || null;
    throw err;
  }
  return parsed;
}

async function createAndActivateUser(baseUrl, adminSession, username, displayName = username.toUpperCase()) {
  const created = await apiJsonOrThrow(baseUrl, adminSession, '/api/admin/users', {
    method: 'POST',
    body: { username, displayName }
  });
  const temp = await login(baseUrl, username, TEST_TEMPORARY_PASSWORD);
  const permanentPassword = `${username} permanent password 2026`;
  const changed = await api(baseUrl, temp, '/api/auth/change-password', {
    method: 'POST',
    body: { currentPassword: TEST_TEMPORARY_PASSWORD, newPassword: permanentPassword }
  });
  assert.equal(changed.status, 204);
  const session = await login(baseUrl, username, permanentPassword);
  return { id: created.id, session };
}

async function openSseStream(url, session) {
  const controller = new AbortController();
  const response = await fetch(url, {
    headers: { Cookie: session.cookie, Accept: 'text/event-stream' },
    signal: controller.signal
  });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const frames = [];
  const waiters = [];

  function dispatch(frame) {
    for (let i = 0; i < waiters.length; i += 1) {
      const waiter = waiters[i];
      if (!waiter.eventName || waiter.eventName === frame.event) {
        waiters.splice(i, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(frame);
        return;
      }
    }
    frames.push(frame);
  }

  const readerDone = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let sep;
        while ((sep = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          if (!block.trim() || block.startsWith(':')) continue;
          let event = 'message';
          const dataLines = [];
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length > 0) {
            dispatch({ event, data: JSON.parse(dataLines.join('\n')) });
          }
        }
      }
    } catch {
      // Closed via AbortController
    }
  })();

  function nextEvent(eventName = '', timeoutMs = 4000) {
    const idx = frames.findIndex((f) => !eventName || f.event === eventName);
    if (idx >= 0) {
      return Promise.resolve(frames.splice(idx, 1)[0]);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const pos = waiters.indexOf(entry);
        if (pos >= 0) waiters.splice(pos, 1);
        reject(new Error(`Timed out waiting for SSE event ${eventName || '*'}`));
      }, timeoutMs);
      const entry = { eventName, resolve, reject, timer };
      waiters.push(entry);
    });
  }

  async function close() {
    for (const w of waiters.splice(0)) clearTimeout(w.timer);
    controller.abort();
    await reader.cancel().catch(() => {});
    await readerDone;
  }

  return { nextEvent, close };
}

function createMockElement(tagName = 'div', id = '') {
  const classes = new Set();
  const attrs = new Map();
  let htmlValue = '';
  let renderSets = 0;
  const el = {
    tagName: tagName.toUpperCase(),
    id,
    value: '',
    textContent: '',
    disabled: false,
    hidden: false,
    dataset: {},
    style: { setProperty() {}, removeProperty() {} },
    children: [],
    childNodes: [],
    classList: {
      add(...names) { names.forEach((n) => classes.add(n)); },
      remove(...names) { names.forEach((n) => classes.delete(n)); },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) { classes.delete(name); return false; }
          classes.add(name); return true;
        }
        if (force) classes.add(name); else classes.delete(name);
        return Boolean(force);
      },
      contains(name) { return classes.has(name); }
    },
    setAttribute(name, val) { attrs.set(name, String(val)); },
    getAttribute(name) { return attrs.get(name) ?? null; },
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    prepend() {},
    appendChild(child) { el.children.push(child); return child; },
    focus() {},
    closest() { return null; },
    get innerHTML() { return htmlValue; },
    set innerHTML(val) { htmlValue = String(val); renderSets += 1; },
    get _renderSetCount() { return renderSets; },
    resetRenderCount() { renderSets = 0; }
  };
  return el;
}

async function withMockRundownEnv(run) {
  const ids = [
    '#rundown-project-title', '#rundown-save-state', '#rundown-undo-btn',
    '#rundown-redo-btn', '#rundown-back-btn', '#rundown-add-day-btn',
    '#rundown-export-btn', '#rundown-readonly-banner', '#rundown-search',
    '#rundown-scene-filter', '#rundown-color-filter', '#rundown-color-filter-value',
    '#rundown-color-filter-menu', '#rundown-target-day', '#rundown-add-filtered-btn',
    '#rundown-shot-pool', '#rundown-unscheduled-count', '#rundown-summary',
    '#rundown-validation-summary', '#rundown-days', '#rundown-empty'
  ];
  const bySelector = new Map();
  for (const sel of ids) {
    bySelector.set(sel, createMockElement('div', sel.slice(1)));
  }
  const view = createMockElement('div', 'rundown-view');
  view.querySelector = (sel) => bySelector.get(sel) || null;
  const printRoot = createMockElement('div', 'rundown-print-root');

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevCss = globalThis.CSS;
  const prevNode = globalThis.Node;

  globalThis.document = {
    createElement: (tag) => {
      const node = createMockElement(tag);
      node.content = { childNodes: [] };
      return node;
    },
    addEventListener() {}
  };
  globalThis.window = {
    addEventListener() {},
    location: { href: 'http://storyboard.test/' }
  };
  globalThis.CSS = { escape: (s) => String(s) };
  globalThis.Node = { TEXT_NODE: 3, ELEMENT_NODE: 1 };

  try {
    const controller = createRundownController({ view, printRoot });
    return await run({ controller, elements: bySelector, view, printRoot });
  } finally {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window; else globalThis.window = prevWin;
    if (prevCss === undefined) delete globalThis.CSS; else globalThis.CSS = prevCss;
    if (prevNode === undefined) delete globalThis.Node; else globalThis.Node = prevNode;
  }
}

function extractBraceBlock(source, startSearch) {
  const idx = source.indexOf(startSearch);
  assert.ok(idx >= 0, `Could not find ${startSearch}`);
  let scanFrom = idx + startSearch.length;
  // If startSearch didn't already consume the closing ')' of a signature, skip balanced parens if '(' appears before '{'.
  const openParen = source.indexOf('(', idx);
  const firstBrace = source.indexOf('{', idx);
  if (openParen >= 0 && openParen < firstBrace) {
    let pDepth = 0;
    for (let i = openParen; i < source.length; i += 1) {
      if (source[i] === '(') pDepth += 1;
      else if (source[i] === ')') {
        pDepth -= 1;
        if (pDepth === 0) { scanFrom = i + 1; break; }
      }
    }
  }
  const braceStart = source.indexOf('{', scanFrom);
  assert.ok(braceStart >= 0, `Could not find opening brace for ${startSearch}`);
  let depth = 0;
  let quote = '';
  let lineComment = false;
  let blockComment = false;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (ch === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') { blockComment = false; i += 1; }
      continue;
    }
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '/') { lineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { blockComment = true; i += 1; continue; }
    if (ch === '\'' || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(idx, i + 1);
    }
  }
  throw new Error(`Unclosed brace block for ${startSearch}`);
}

function extractTopLevelAtBlocks(css, headerPrefix) {
  const clean = stripCssComments(css);
  const blocks = [];
  let cursor = 0;
  while (cursor < clean.length) {
    const idx = clean.indexOf(headerPrefix, cursor);
    if (idx < 0) break;
    const braceStart = clean.indexOf('{', idx);
    if (braceStart < 0) break;
    const header = clean.slice(idx, braceStart).trim();
    let depth = 0;
    let end = braceStart;
    for (let i = braceStart; i < clean.length; i += 1) {
      if (clean[i] === '{') depth += 1;
      else if (clean[i] === '}') {
        depth -= 1;
        if (depth === 0) { end = i; break; }
      }
    }
    blocks.push({ header, body: clean.slice(braceStart + 1, end), start: idx });
    cursor = end + 1;
  }
  return blocks;
}

function parseCssRules(cssBody) {
  const rules = [];
  let i = 0;
  while (i < cssBody.length) {
    while (i < cssBody.length && /\s/.test(cssBody[i])) i += 1;
    if (i >= cssBody.length) break;
    const brace = cssBody.indexOf('{', i);
    if (brace < 0) break;
    const selectorText = cssBody.slice(i, brace).trim();
    let depth = 0;
    let end = brace;
    for (let j = brace; j < cssBody.length; j += 1) {
      if (cssBody[j] === '{') depth += 1;
      else if (cssBody[j] === '}') {
        depth -= 1;
        if (depth === 0) { end = j; break; }
      }
    }
    const body = cssBody.slice(brace + 1, end);
    if (selectorText.startsWith('@')) {
      rules.push({ atRule: selectorText, body, nested: parseCssRules(body) });
    } else {
      rules.push({
        selectors: selectorText.split(',').map((s) => s.trim()).filter(Boolean),
        body
      });
    }
    i = end + 1;
  }
  return rules;
}

function cssSpecificity(selector) {
  let ids = 0;
  let classes = 0;
  let elements = 0;
  const noPseudos = selector.replace(/::[a-zA-Z-]+/g, () => {
    elements += 1;
    return '';
  });
  const tokens = noPseudos.replace(/:not\(([^)]+)\)/g, ' $1 ');
  ids += (tokens.match(/#[A-Za-z_-][A-Za-z0-9_-]*/g) || []).length;
  classes += (tokens.match(/\.[A-Za-z_-][A-Za-z0-9_-]*/g) || []).length;
  classes += (tokens.match(/\[[^\]]+\]/g) || []).length;
  classes += (tokens.match(/:[A-Za-z-]+(?:\([^)]*\))?/g) || []).length;
  const stripped = tokens
    .replace(/#[A-Za-z_-][A-Za-z0-9_-]*/g, ' ')
    .replace(/\.[A-Za-z_-][A-Za-z0-9_-]*/g, ' ')
    .replace(/\[[^\]]+\]/g, ' ')
    .replace(/:[A-Za-z-]+(?:\([^)]*\))?/g, ' ')
    .replace(/[>+~*]/g, ' ');
  elements += (stripped.match(/\b[a-zA-Z][a-zA-Z0-9-]*\b/g) || []).length;
  return [ids, classes, elements];
}

function compareSpecificity(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

// =====================================================================
// Group A: Live Runtime Counterexamples (Real Execution)
// =====================================================================

registerInvariant(
  test,
  'I-C1',
  'history.js post-undo remote base preservation',
  { knownBrokenInBaseline: false, reason: 'history.js undo() resets currentBaseSnapshot to present.snapshot instead of preserving remote base' },
  () => {
    const history = createProjectHistory({ maxDepth: 20 });
    const base = makeSnapshot('P', [
      makeCard('card1', { action: 'A' }),
      makeCard('card2', { action: 'B' })
    ]);
    history.reset(base);

    history.record(makeSnapshot('P', [
      makeCard('card1', { action: 'A1' }),
      makeCard('card2', { action: 'B' })
    ]), { label: 'A->A1', view: 'editor', immediate: true });

    history.syncRemoteBase(makeSnapshot('P', [
      makeCard('card1', { action: 'A1' }),
      makeCard('card2', { action: 'B2' })
    ]));

    history.record(makeSnapshot('P', [
      makeCard('card1', { action: 'A2' }),
      makeCard('card2', { action: 'B2' })
    ]), { label: 'A1->A2', view: 'editor', immediate: true });

    history.syncRemoteBase(makeSnapshot('P', [
      makeCard('card1', { action: 'A2' }),
      makeCard('card2', { action: 'B3' })
    ]));

    const undone = history.undo('editor');
    assert.ok(undone);

    history.record(makeSnapshot('P', [
      makeCard('card1', { action: 'A3' }),
      makeCard('card2', { action: 'B3' })
    ]), { label: 'A1->A3', view: 'editor', immediate: true });

    const preview = history.peekUndo('editor');
    assert.ok(preview);
    const ops = computeProjectDiffOps(preview.previousSnapshot, preview.snapshot);
    const touchedIds = new Set(
      ops.filter((op) => op.type === 'upsert-item').map((op) => op.item?.cardId)
    );
    assert.equal(touchedIds.has('card1'), true, 'peekUndo must touch card1');
    assert.equal(
      touchedIds.has('card2'),
      false,
      `peekUndo must NOT revert remote card2 (B3 -> B); got ops=${JSON.stringify(ops)}`
    );
  }
);

registerInvariant(
  test,
  'I-C3',
  'server.js dual-lock mutual exclusion between legacy PUT /lock and collab PATCH /ops',
  { knownBrokenInBaseline: false, reason: 'PUT /api/projects/:id ignores project_item_locks held by other collaborators' },
  async () => {
    await withServer(async (baseUrl) => {
      const admin = await login(baseUrl, 'admin');
      const bob = await createAndActivateUser(baseUrl, admin, 'bob');

      const created = await apiJsonOrThrow(baseUrl, admin, '/api/projects', {
        method: 'POST',
        body: { name: 'DualLock' }
      });
      await apiJsonOrThrow(baseUrl, admin, `/api/projects/${created.id}/ops`, {
        method: 'PATCH',
        body: {
          clientId: 'admin-collab-client-01',
          ops: [{ type: 'upsert-item', item: makeCard('card-a', { action: 'initial' }) }]
        }
      });
      await apiJsonOrThrow(baseUrl, admin, `/api/projects/${created.id}/members`, {
        method: 'POST',
        body: { username: 'bob', role: 'editor' }
      });

      await apiJsonOrThrow(baseUrl, admin, `/api/projects/${created.id}/item-locks`, {
        method: 'POST',
        body: { itemKey: 'card:card-a', clientId: 'admin-collab-client-01' }
      });
      const afterPatch = await apiJsonOrThrow(baseUrl, admin, `/api/projects/${created.id}/ops`, {
        method: 'PATCH',
        body: {
          clientId: 'admin-collab-client-01',
          ops: [{ type: 'upsert-item', item: makeCard('card-a', { action: 'from-user-a' }) }]
        }
      });

      const bobLock = await apiJsonOrThrow(baseUrl, bob.session, `/api/projects/${created.id}/lock`, {
        method: 'POST',
        body: {}
      });

      const putResponse = await api(baseUrl, bob.session, `/api/projects/${created.id}`, {
        method: 'PUT',
        headers: { 'X-Edit-Lease': bobLock.leaseToken },
        body: {
          baseVersion: afterPatch.version,
          name: 'DualLock',
          scene: '',
          aspectRatio: '16/9',
          shots: [makeCard('card-a', { action: 'clobbered-by-bob' })],
          rundown: { version: 1, days: [] }
        }
      });
      assert.equal(
        putResponse.status,
        423,
        `PUT overwriting foreign item-locked card must be rejected with 423, got ${putResponse.status}`
      );
    });
  }
);

registerInvariant(
  test,
  'I-C4',
  'collab.js + server.js >200 card batch persistence',
  { knownBrokenInBaseline: false, reason: 'server.js rejects ops.length > 200 and sendOps does not chunk batches' },
  async () => {
    await withServer(async (baseUrl) => {
      const admin = await login(baseUrl, 'admin');
      const created = await apiJsonOrThrow(baseUrl, admin, '/api/projects', {
        method: 'POST',
        body: { name: 'BigBatch', shots: [] }
      });

      const targetShots = Array.from({ length: 205 }, (_, i) =>
        makeCard(`card-${i + 1}`, { action: `Shot ${i + 1}` })
      );
      const ops = computeProjectDiffOps(makeSnapshot('BigBatch', []), makeSnapshot('BigBatch', targetShots));
      assert.equal(ops.length, 205);

      const apiRequest = (pathname, options) => apiJsonOrThrow(baseUrl, admin, pathname, options);
      const result = await sendOps(created.id, ops, { apiRequest, clientId: 'admin-collab-client-01' });
      assert.ok(result);

      const detail = await apiJsonOrThrow(baseUrl, admin, `/api/projects/${created.id}`);
      assert.equal(detail.shots.length, 205);
    });
  }
);

registerInvariant(
  test,
  'I-C5',
  'server.js reorder-items must not split/mutate a foreign-locked card shotUnitId',
  { knownBrokenInBaseline: false, reason: 'reorder-items + normalizeSingleIdShotUnits silently mutates foreign-locked card-b.shotUnitId' },
  async () => {
    await withServer(async (baseUrl) => {
      const admin = await login(baseUrl, 'admin');
      const bob = await createAndActivateUser(baseUrl, admin, 'bob');

      const created = await apiJsonOrThrow(baseUrl, admin, '/api/projects', {
        method: 'POST',
        body: { name: 'GroupLock' }
      });
      await apiJsonOrThrow(baseUrl, admin, `/api/projects/${created.id}/ops`, {
        method: 'PATCH',
        body: {
          clientId: 'admin-collab-client-01',
          ops: [
            { type: 'upsert-item', item: makeCard('card-a', { shotUnitId: 'unit-1' }) },
            { type: 'upsert-item', item: makeCard('card-b', { shotUnitId: 'unit-1' }) },
            { type: 'upsert-item', item: makeCard('card-x', { shotUnitId: 'unit-x' }) }
          ]
        }
      });
      await apiJsonOrThrow(baseUrl, admin, `/api/projects/${created.id}/members`, {
        method: 'POST',
        body: { username: 'bob', role: 'editor' }
      });

      await apiJsonOrThrow(baseUrl, admin, `/api/projects/${created.id}/item-locks`, {
        method: 'POST',
        body: { itemKey: 'card:card-b', clientId: 'admin-collab-client-01' }
      });

      const reorderResp = await api(baseUrl, bob.session, `/api/projects/${created.id}/ops`, {
        method: 'PATCH',
        body: {
          clientId: 'bob-collab-client-0002',
          ops: [{ type: 'reorder-items', orderedCardIds: ['card-a', 'card-x', 'card-b'] }]
        }
      });
      if (reorderResp.status === 200) {
        const body = await reorderResp.json();
        const cardB = body.project.shots.find((s) => s.cardId === 'card-b');
        assert.equal(
          cardB.shotUnitId,
          'unit-1',
          `foreign-locked card-b.shotUnitId was silently mutated from unit-1 to ${cardB.shotUnitId}`
        );
      } else {
        assert.equal(reorderResp.status, 423);
      }
    });
  }
);

registerInvariant(
  test,
  'I-C6',
  'lib/schema.js normalizeSingleIdShotUnits preserves maximal contiguous sub-groups',
  { knownBrokenInBaseline: false, reason: 'normalizeSingleIdShotUnits shatters split tail [B, C] into separate singletons' },
  () => {
    const input = [
      makeCard('card-a', { shotUnitId: 'u1' }),
      makeCard('card-x', { shotUnitId: 'ux' }),
      makeCard('card-b', { shotUnitId: 'u1' }),
      makeCard('card-c', { shotUnitId: 'u1' })
    ];
    const { shots } = normalizeSingleIdShotUnits(input);
    const byId = new Map(shots.map((s) => [s.cardId, s.shotUnitId]));
    assert.notEqual(byId.get('card-b'), byId.get('card-a'), 'split group must not share A unit');
    assert.equal(
      byId.get('card-b'),
      byId.get('card-c'),
      `contiguous [B, C] must stay grouped together, got B=${byId.get('card-b')} C=${byId.get('card-c')}`
    );
  }
);

registerInvariant(
  test,
  'I-C8',
  'collab.js claimLock across project switch must not leak old lock into new project',
  { knownBrokenInBaseline: false, reason: 'claimLock adds itemKey to heldLocks after await without verifying projectId matches' },
  async () => {
    const prevEventSource = globalThis.EventSource;
    globalThis.EventSource = class FakeEventSource {
      addEventListener() {}
      close() {}
    };
    try {
      let resolveClaim;
      const apiRequest = (pathname, opts = {}) => {
        if (pathname === '/api/projects/1/item-locks' && opts.method === 'POST') {
          return new Promise((resolve) => { resolveClaim = resolve; });
        }
        return Promise.resolve({});
      };
      const client = createCollabClient({ apiRequest, clientId: 'c1' });
      client.connect(1);
      const pending = client.claimLock('card:A');
      client.connect(2);
      resolveClaim({ lock: { itemKey: 'card:A', clientId: 'c1' }, itemLocks: [] });
      await pending;
      assert.deepEqual(
        client.getHeldLocks(),
        [],
        `Project 2 must not inherit stale claimLock from Project 1: got ${JSON.stringify(client.getHeldLocks())}`
      );
      client.disconnect();
    } finally {
      if (prevEventSource === undefined) delete globalThis.EventSource;
      else globalThis.EventSource = prevEventSource;
    }
  }
);

registerInvariant(
  test,
  'I-C10',
  'server.js SSE locks broadcast must not broadcast caller isMine: true to other clients',
  { knownBrokenInBaseline: false, reason: 'server.js broadcasts result.itemLocks containing caller-relative isMine: true' },
  async () => {
    await withServer(async (baseUrl) => {
      const admin = await login(baseUrl, 'admin');
      const bob = await createAndActivateUser(baseUrl, admin, 'bob');
      const created = await apiJsonOrThrow(baseUrl, admin, '/api/projects', {
        method: 'POST',
        body: { name: 'SseLocks' }
      });
      await apiJsonOrThrow(baseUrl, admin, `/api/projects/${created.id}/ops`, {
        method: 'PATCH',
        body: {
          clientId: 'admin-sse-client-001',
          ops: [{ type: 'upsert-item', item: makeCard('card-a') }]
        }
      });
      await apiJsonOrThrow(baseUrl, admin, `/api/projects/${created.id}/members`, {
        method: 'POST',
        body: { username: 'bob', role: 'editor' }
      });

      const sseAdmin = await openSseStream(
        `${baseUrl}/api/projects/${created.id}/events?clientId=admin-sse-client-001`,
        admin
      );
      const sseBob = await openSseStream(
        `${baseUrl}/api/projects/${created.id}/events?clientId=bob-sse-client-00002`,
        bob.session
      );
      try {
        await sseAdmin.nextEvent('init');
        await sseBob.nextEvent('init');

        await apiJsonOrThrow(baseUrl, admin, `/api/projects/${created.id}/item-locks`, {
          method: 'POST',
          body: { itemKey: 'card:card-a', clientId: 'admin-sse-client-001' }
        });

        const locksFrame = await sseBob.nextEvent('locks');
        const foreignLock = (locksFrame.data?.itemLocks || []).find((l) => l.itemKey === 'card:card-a');
        assert.ok(foreignLock, 'bob should see card:card-a lock');
        assert.notEqual(
          foreignLock.isMine,
          true,
          `SSE locks broadcast to clientTwo must not assert isMine: true for clientOne's lock`
        );
      } finally {
        await sseAdmin.close();
        await sseBob.close();
      }
    });
  }
);

registerInvariant(
  test,
  'I-C14',
  'lib/security.js LoginRateLimiter Retry-After guarantees unblocked after waiting',
  { knownBrokenInBaseline: false, reason: 'LoginRateLimiter.check uses Math.min(accountEntry.startedAt, ipEntry.startedAt)' },
  () => {
    const windowMs = 15 * 60 * 1000;
    const arbCase = arb.record({
      deltaMs: arb.integer(5000, 120000),
      extraOffsetMs: arb.integer(100, 5000)
    });
    forAll(arbCase, ({ deltaMs, extraOffsetMs }) => {
      const limiter = new LoginRateLimiter({ windowMs, accountLimit: 5, ipLimit: 30 });
      const ip = '10.0.0.1';
      const t0 = 1_000_000;
      limiter.recordFailure(ip, 'user-a', t0);
      for (let i = 0; i < 5; i += 1) {
        limiter.recordFailure(ip, 'user-b', t0 + deltaMs);
      }
      const checkTime = t0 + deltaMs + extraOffsetMs;
      const blocked = limiter.check(ip, 'user-b', checkTime);
      assert.equal(blocked.allowed, false);
      const afterWait = limiter.check(ip, 'user-b', checkTime + blocked.retryAfterSeconds * 1000);
      assert.equal(
        afterWait.allowed,
        true,
        `Still blocked after waiting retryAfterSeconds=${blocked.retryAfterSeconds}s`
      );
    }, { runs: 40 });
  }
);

registerInvariant(
  test,
  'I-C15a',
  'collab.js computeProjectDiffOps image comparison symmetry',
  { knownBrokenInBaseline: false, reason: 'itemsEqual only checks right.imageSrc.startsWith("data:") asymmetrically' },
  () => {
    const imageIdArb = arb.string({ minLength: 3, maxLength: 16, chars: 'abcdefghijklmnopqrstuvwxyz0123456789' });
    forAll(imageIdArb, (imageId) => {
      const snapDataUrl = makeSnapshot('P', [
        makeCard('c1', { imageId, imageSrc: TINY_PNG_DATA_URL, hasImage: true })
      ]);
      const snapServerUrl = makeSnapshot('P', [
        makeCard('c1', { imageId, imageSrc: `/api/projects/1/images/${imageId}`, hasImage: true })
      ]);
      const forward = computeProjectDiffOps(snapDataUrl, snapServerUrl);
      const reverse = computeProjectDiffOps(snapServerUrl, snapDataUrl);
      assert.equal(
        forward.length === 0,
        reverse.length === 0,
        `Asymmetric diff for imageId=${imageId}: forward=${forward.length}, reverse=${reverse.length}`
      );
    }, { runs: 40 });
  }
);

registerInvariant(
  test,
  'I-C15b',
  'collab.js computeProjectDiffOps beforeCardId anchor must reference a server-existing card',
  { knownBrokenInBaseline: false, reason: 'beforeCardId picks currentShots[index + 1] which may not exist on server yet' },
  () => {
    const base = makeSnapshot('P', [makeCard('card1')]);
    const current = makeSnapshot('P', [makeCard('new1'), makeCard('new2'), makeCard('card1')]);
    const ops = computeProjectDiffOps(base, current);

    const serverSet = new Set(['card1']);
    for (const op of ops) {
      if (op.type === 'delete-items') {
        op.cardIds.forEach((id) => serverSet.delete(id));
      } else if (op.type === 'upsert-item') {
        if (op.afterCardId) {
          assert.ok(serverSet.has(op.afterCardId), `afterCardId=${op.afterCardId} not on server yet`);
        }
        if (op.beforeCardId) {
          assert.ok(
            serverSet.has(op.beforeCardId),
            `beforeCardId=${op.beforeCardId} for ${op.item.cardId} does not exist on server yet`
          );
        }
        serverSet.add(op.item.cardId);
      }
    }
  }
);

registerInvariant(
  test,
  'I-C20',
  'rundown.js unscheduled count must never be negative and scheduled <= total shots',
  { knownBrokenInBaseline: false, reason: 'renderPool computes shotUnits.length - scheduledShotIds().size without filtering dangling IDs' },
  async () => {
    await withMockRundownEnv(({ controller, elements }) => {
      controller.open({
        name: 'DanglingTest',
        shots: [makeCard('c1', { shotUnitId: 'u1', action: 'Alive' })],
        rundown: {
          version: 1,
          days: [{
            id: 'd1',
            date: '2026-05-01',
            items: [
              { id: 'i1', type: 'shot', shotUnitId: 'u1', startTime: '09:00', endTime: '09:30' },
              { id: 'i2', type: 'shot', shotUnitId: 'dangling-1', startTime: '09:30', endTime: '10:00' },
              { id: 'i3', type: 'shot', shotUnitId: 'dangling-2', startTime: '10:00', endTime: '10:30' }
            ]
          }]
        }
      }, { readOnly: false });

      const unscheduled = Number(elements.get('#rundown-unscheduled-count').textContent);
      assert.ok(unscheduled >= 0, `unscheduled count must be >= 0, got ${unscheduled}`);
      const summary = elements.get('#rundown-summary').textContent;
      const match = /(\d+)\/(\d+)/.exec(summary);
      assert.ok(match, `expected N/M in summary, got ${summary}`);
      assert.ok(
        Number(match[1]) <= Number(match[2]),
        `scheduled shots (${match[1]}) must be <= total shots (${match[2]})`
      );
    });
  }
);

registerInvariant(
  test,
  'I-C21',
  'rundown.js time overlap detector must catch non-adjacent nested overlaps',
  { knownBrokenInBaseline: false, reason: 'overlapItemIds only checks against immediate previous item, missing item3 overlapping item1' },
  async () => {
    await withMockRundownEnv(({ controller, elements }) => {
      controller.open({
        name: 'OverlapTest',
        shots: [],
        rundown: {
          version: 1,
          days: [{
            id: 'd1',
            date: '2026-05-01',
            items: [
              { id: 'i1', type: 'event', title: 'Outer', startTime: '09:00', endTime: '12:00' },
              { id: 'i2', type: 'event', title: 'Inner1', startTime: '10:00', endTime: '10:30' },
              { id: 'i3', type: 'event', title: 'Inner2', startTime: '11:00', endTime: '11:30' }
            ]
          }]
        }
      }, { readOnly: false });

      const daysHtml = elements.get('#rundown-days').innerHTML;
      const row3Match = /<tr class="([^"]+)"[^>]*data-item-id="i3"/.exec(daysHtml);
      assert.ok(row3Match, 'row i3 must be rendered');
      assert.ok(
        row3Match[1].includes('has-warning'),
        `item3 (11:00-11:30) overlaps item1 (09:00-12:00) and must have has-warning, got class="${row3Match[1]}"`
      );
    });
  }
);

registerInvariant(
  test,
  'I-C27a',
  'server.js backupDatabase rapid back-to-back calls within same second must not collide',
  { knownBrokenInBaseline: false, reason: 'backupDatabase uses 1-second timestamp without ms or uniquifier, failing VACUUM INTO on same-second calls' },
  () => {
    const serverSrc = readRepoFile('server.js');
    const fnCode = extractBraceBlock(serverSrc, 'function backupDatabase(dbPath, kind)');
    const directory = mkdtempSync(path.join(tmpdir(), 'card-storyboard-backup-'));
    try {
      const dbPath = path.join(directory, 'test.db');
      const db = new DatabaseSync(dbPath);
      db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY); INSERT INTO t VALUES (1);');
      db.close();

      const runner = new Function(
        'fs', 'path', 'BackupDatabase', 'BACKUP_KEEP',
        `${fnCode}\nreturn backupDatabase;`
      );
      const fsMod = require('node:fs');
      const backupDatabase = runner(fsMod, path, DatabaseSync, 10);

      const first = backupDatabase(dbPath, 'auto');
      const second = backupDatabase(dbPath, 'auto');
      assert.ok(existsSync(first));
      assert.ok(existsSync(second));
      assert.notEqual(first, second);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
);

registerInvariant(
  test,
  'I-C27b',
  'server.js updating user displayName / avatar propagates to active SSE collaborators',
  { knownBrokenInBaseline: false, reason: 'buildCollaboratorsList reads stale subscriber.user cached at SSE connect time' },
  async () => {
    await withServer(async (baseUrl) => {
      const admin = await login(baseUrl, 'admin');
      const bob = await createAndActivateUser(baseUrl, admin, 'bob', 'Bob Initial');
      const created = await apiJsonOrThrow(baseUrl, admin, '/api/projects', {
        method: 'POST',
        body: { name: 'CollabProfile' }
      });
      await apiJsonOrThrow(baseUrl, admin, `/api/projects/${created.id}/ops`, {
        method: 'PATCH',
        body: {
          clientId: 'admin-sse-client-0002',
          ops: [{ type: 'upsert-item', item: makeCard('c1') }]
        }
      });
      await apiJsonOrThrow(baseUrl, admin, `/api/projects/${created.id}/members`, {
        method: 'POST',
        body: { username: 'bob', role: 'editor' }
      });

      const sseBob = await openSseStream(
        `${baseUrl}/api/projects/${created.id}/events?clientId=bob-sse-client-0001`,
        bob.session
      );
      try {
        await sseBob.nextEvent('init');

        const avatarRes = await apiJsonOrThrow(baseUrl, bob.session, '/api/auth/avatar', {
          method: 'PUT',
          body: { imageDataUrl: TINY_PNG_DATA_URL }
        });
        const patchUserResp = await api(baseUrl, admin, `/api/admin/users/${bob.id}`, {
          method: 'PATCH',
          body: { displayName: 'Bob Updated' }
        });
        assert.equal(patchUserResp.status, 204);

        const sseAdmin = await openSseStream(
          `${baseUrl}/api/projects/${created.id}/events?clientId=admin-sse-client-0002`,
          admin
        );
        try {
          const initFrame = await sseAdmin.nextEvent('init');
          const bobEntry = (initFrame.data?.collaborators || []).find((c) => c.username === 'bob');
          assert.ok(bobEntry, 'bob should be listed in collaborators');
          assert.equal(bobEntry.displayName, 'Bob Updated');
          assert.equal(bobEntry.avatarUrl, avatarRes.avatarUrl);
        } finally {
          await sseAdmin.close();
        }
      } finally {
        await sseBob.close();
      }
    });
  }
);

// =====================================================================
// Group B: Browser-Side Logic / DOM / CSS / HTML Counterexamples
// =====================================================================

registerInvariant(
  test,
  'I-C2',
  'script.js personal undo must check for remote card mutation (not just active remoteItemLocks)',
  { knownBrokenInBaseline: false, reason: 'performUndo only checks findBlockingRemoteLockKey(deltaOps) against active remoteItemLocks' },
  () => {
    const scriptSrc = readRepoFile('public/script.js');
    const performUndoBody = extractBraceBlock(scriptSrc, 'function performUndo()');
    const checksRemoteMutation = /\blastSyncedSnapshot\b|\bfindRemoteModified|\bremoteModified|\bremoteEdited|\bcurrentProject\b(?!Id)/.test(performUndoBody);
    assert.ok(
      checksRemoteMutation,
      'performUndo must compare against lastSyncedSnapshot / remote mutations before undoing'
    );
  }
);

registerInvariant(
  test,
  'I-C7',
  'script.js claimCardLock must track per-key release timers (not a single focusReleaseTimer)',
  { knownBrokenInBaseline: false, reason: 'claimCardLock & scheduleReleaseCard share a single scalar focusReleaseTimer' },
  () => {
    const scriptSrc = readRepoFile('public/script.js');
    const claimBody = extractBraceBlock(scriptSrc, 'function claimCardLock(itemKey)');
    const scheduleBody = extractBraceBlock(scriptSrc, 'function scheduleReleaseCard(itemKey)');
    assert.equal(
      /\bfocusReleaseTimer\b/.test(claimBody) || /\bfocusReleaseTimer\b/.test(scheduleBody),
      false,
      'claimCardLock and scheduleReleaseCard must use per-key release timers rather than a single shared focusReleaseTimer'
    );
  }
);

registerInvariant(
  test,
  'I-C9',
  'script.js saveState .finally must not require lockBlockedItemKeys.size === 0 to save unlocked dirty cards',
  { knownBrokenInBaseline: false, reason: 'saveState .finally() gates retry with lockBlockedItemKeys.size === 0' },
  () => {
    const scriptSrc = readRepoFile('public/script.js');
    const saveStateBody = extractBraceBlock(scriptSrc, 'async function saveState()');
    const finallyIdx = saveStateBody.lastIndexOf('.finally(');
    assert.ok(finallyIdx >= 0);
    const finallyTail = saveStateBody.slice(finallyIdx);
    assert.equal(
      /lockBlockedItemKeys\.size\s*===\s*0/.test(finallyTail),
      false,
      'saveState .finally() must not block unlocked dirty card saves on lockBlockedItemKeys.size === 0'
    );
  }
);

registerInvariant(
  test,
  'I-C11',
  'script.js handleCollabInit must detect data.version > currentProject.version and resync missed updates',
  { knownBrokenInBaseline: false, reason: 'handleCollabInit ignores data.version completely' },
  () => {
    const scriptSrc = readRepoFile('public/script.js');
    const initBody = extractBraceBlock(scriptSrc, 'function handleCollabInit(data)');
    assert.ok(
      /data\??\.version/.test(initBody) && /currentProjectVersion|currentProject\??\.version/.test(initBody),
      'handleCollabInit must compare data.version against currentProjectVersion / currentProject.version to resync'
    );
  }
);

registerInvariant(
  test,
  'I-C12',
  'script.js applyRemoteProjectUpdate must refresh open Rundown view',
  { knownBrokenInBaseline: false, reason: 'applyRemoteProjectUpdate skips rundown update when active view is rundown and never calls refreshProject/applyRundownState' },
  () => {
    const scriptSrc = readRepoFile('public/script.js');
    const body = extractBraceBlock(scriptSrc, 'function applyRemoteProjectUpdate(payload)');
    assert.ok(
      /rundownController\.(refreshProject|applyRundownState)/.test(body),
      'applyRemoteProjectUpdate must call rundownController.refreshProject or applyRundownState when rundown is open'
    );
  }
);

registerInvariant(
  test,
  'I-C16',
  'script.js buildCardInsertTriggers trailing + trigger at end of scene must not anchor to next scene first card',
  { knownBrokenInBaseline: false, reason: 'buildCardInsertTriggers computes nextRow across all rows without checking scene-divider boundaries' },
  () => {
    const scriptSrc = readRepoFile('public/script.js');
    const body = extractBraceBlock(scriptSrc, 'function buildCardInsertTriggers()');
    assert.ok(
      /scene-divider|sceneIndex|sameScene|getSceneSegments/.test(body),
      'buildCardInsertTriggers must respect scene-divider boundaries before anchoring trailing + trigger to nextRow'
    );
  }
);

registerInvariant(
  test,
  'I-C17',
  'script.js updateTotalDuration / sumSceneCardsDuration must not sum hidden non-first cards in a shot group',
  { knownBrokenInBaseline: false, reason: 'sumSceneCardsDuration and updateTotalDuration sum all .shot-time-input including hidden non-first grouped cards' },
  () => {
    const scriptSrc = readRepoFile('public/script.js');
    const sumBody = extractBraceBlock(scriptSrc, 'function sumSceneCardsDuration(cards)');
    const totalBody = extractBraceBlock(scriptSrc, 'function updateTotalDuration()');
    const groupGuard = /shot-grouped|is-group-first/;
    assert.ok(
      groupGuard.test(sumBody) && groupGuard.test(totalBody),
      'Both sumSceneCardsDuration and updateTotalDuration must exclude hidden non-first grouped cards'
    );
  }
);

registerInvariant(
  test,
  'I-C18',
  'script.js removeOnlyLeadingSceneDividerIfNeeded must exclude .card-insert-layer',
  { knownBrokenInBaseline: false, reason: 'removeOnlyLeadingSceneDividerIfNeeded inspects storyboardGrid.children without excluding .card-insert-layer' },
  () => {
    const scriptSrc = readRepoFile('public/script.js');
    const body = extractBraceBlock(scriptSrc, 'function removeOnlyLeadingSceneDividerIfNeeded()');
    assert.ok(
      /card-insert-layer|getStoryboardContentNodes/.test(body),
      'removeOnlyLeadingSceneDividerIfNeeded must ignore .card-insert-layer (or use getStoryboardContentNodes)'
    );
  }
);

registerInvariant(
  test,
  'I-C19',
  'script.js applyEditorAccess must not disable .scene-divider-toggle-btn in read-only mode',
  { knownBrokenInBaseline: false, reason: 'applyEditorAccess disables all buttons inside storyboardGrid including .scene-divider-toggle-btn' },
  () => {
    const scriptSrc = readRepoFile('public/script.js');
    const body = extractBraceBlock(scriptSrc, 'function applyEditorAccess()');
    assert.ok(
      /scene-divider-toggle-btn/.test(body),
      'applyEditorAccess must explicitly exempt .scene-divider-toggle-btn from disabled = editorReadOnly'
    );
  }
);

registerInvariant(
  test,
  'I-C22',
  'rundown.js addEvent avoids .rundown-event-title:last-of-type and duplicate date check ignores empty string',
  { knownBrokenInBaseline: false, reason: 'rundown.js uses .rundown-event-title:last-of-type and flags empty dates as duplicate' },
  async () => {
    const rundownSrc = readRepoFile('public/js/rundown.js');
    assert.equal(
      rundownSrc.includes('.rundown-event-title:last-of-type'),
      false,
      'addEvent must not use .rundown-event-title:last-of-type'
    );

    await withMockRundownEnv(({ controller, elements }) => {
      controller.open({
        name: 'EmptyDateTest',
        shots: [],
        rundown: {
          version: 1,
          days: [
            { id: 'd1', date: '', items: [] },
            { id: 'd2', date: '', items: [] }
          ]
        }
      }, { readOnly: false });
      const msg = elements.get('#rundown-validation-summary').textContent;
      assert.equal(
        msg.includes('重复'),
        false,
        `Two days with empty date must not report duplicate date error, got "${msg}"`
      );
    });
  }
);

registerInvariant(
  test,
  'I-C23',
  'script.js opening Rundown on newly seeded unsaved project must reflect the 5 seeded cards',
  { knownBrokenInBaseline: false, reason: 'openRundownView passes currentProject (with empty shots) instead of DOM snapshot when seeded cards have hasUnsavedChanges=false' },
  () => {
    const scriptSrc = readRepoFile('public/script.js');
    const openRundownBody = extractBraceBlock(scriptSrc, 'async function openRundownView(options = {})');
    const applyProjectBody = extractBraceBlock(scriptSrc, 'function applyProjectToEditor(project)');
    const passesSnapshot = /buildStateSnapshot\(\)/.test(openRundownBody)
      || /shots\s*:/.test(openRundownBody)
      || (/seedEmptyProject/.test(applyProjectBody) && /hasUnsavedChanges\s*=\s*true/.test(applyProjectBody));
    assert.ok(
      passesSnapshot,
      'openRundownView must include DOM-seeded shots (via buildStateSnapshot or persisting seeded shots)'
    );
  }
);

registerInvariant(
  test,
  'I-C24',
  'script.js handleMobileViewChange must reset rundownLockHeld/orderLockHeld and restore collab banner on desktop',
  { knownBrokenInBaseline: false, reason: 'handleMobileViewChange does not reset rundownLockHeld/orderLockHeld and does not call renderCollabStatusBanner on return to desktop' },
  () => {
    const scriptSrc = readRepoFile('public/script.js');
    const body = extractBraceBlock(scriptSrc, 'async function handleMobileViewChange()');
    assert.ok(/rundownLockHeld\s*=\s*false/.test(body), 'must reset rundownLockHeld = false');
    assert.ok(/orderLockHeld\s*=\s*false/.test(body), 'must reset orderLockHeld = false');
    assert.ok(/renderCollabStatusBanner\(\)/.test(body), 'must call renderCollabStatusBanner() when switching back to desktop');
  }
);

registerInvariant(
  test,
  'I-C25',
  'image-utils.js must fill white background on canvas before JPEG encoding transparent PNGs',
  { knownBrokenInBaseline: false, reason: 'compressUploadImageToDataUrl and buildPrintImageUrlMap draw directly onto transparent canvas before image/jpeg encoding' },
  () => {
    const src = readRepoFile('public/js/image-utils.js');
    const uploadFn = extractBraceBlock(src, 'export async function compressUploadImageToDataUrl(file)');
    const printFn = extractBraceBlock(src, 'export async function buildPrintImageUrlMap(sourceImageElements)');
    const hasWhiteFill = (fnBody) => /#fff|#ffffff|white/i.test(fnBody) && /fillRect/.test(fnBody);
    assert.ok(hasWhiteFill(uploadFn), 'compressUploadImageToDataUrl must fill white background before JPEG encode');
    assert.ok(hasWhiteFill(printFn), 'buildPrintImageUrlMap must fill white background before JPEG encode');
  }
);

registerInvariant(
  test,
  'I-C26',
  'sortable-lite.js onDragOver must guard redundant insertBefore and avoid || across X/Y axes',
  { knownBrokenInBaseline: false, reason: 'sortable-lite.js uses || across clientY/clientX and unconditionally calls insertBefore' },
  () => {
    const src = readRepoFile('public/vendor/sortable-lite.js');
    const onDragOver = extractBraceBlock(src, 'onDragOver(event)');
    assert.equal(
      /event\.clientY\s*<[\s\S]*?\|\|\s*event\.clientX\s*</.test(onDragOver),
      false,
      'onDragOver must not combine Y and X axis checks with ||'
    );
    assert.ok(
      /nextElementSibling|nextSibling/.test(onDragOver) && /if\s*\(/.test(onDragOver.slice(onDragOver.indexOf('const rect'))),
      'onDragOver must guard against redundant insertBefore when target position is unchanged'
    );
  }
);

registerInvariant(
  test,
  'I-C28',
  'style.css dark mode .home-search:focus overrides cream background and .pinned.no-preview beats light-mode (0,4,0)',
  { knownBrokenInBaseline: false, reason: 'dark mode .home-search:focus lacks background override and .no-preview lacks .pinned selector' },
  () => {
    const css = readRepoFile('public/style.css');
    const darkBlocks = extractTopLevelAtBlocks(css, '@media screen and (prefers-color-scheme: dark)');
    assert.ok(darkBlocks.length >= 1);
    const darkRules = darkBlocks.flatMap((b) => parseCssRules(b.body));

    const darkFocusRule = darkRules.find((r) =>
      r.selectors?.some((s) => s === '.home-search:focus' || s.includes('.home-search:focus'))
    );
    assert.ok(darkFocusRule, 'dark mode .home-search:focus rule must exist');
    assert.ok(
      /background(?:-color)?\s*:/.test(darkFocusRule.body),
      'dark mode .home-search:focus must explicitly override background/background-color'
    );

    const lightScreens = extractTopLevelAtBlocks(css, '@media screen {');
    const lightRules = lightScreens.flatMap((b) => parseCssRules(b.body));
    const lightPinned = lightRules.find((r) =>
      r.selectors?.some((s) => s.includes('.project-card.pinned.no-preview .project-card-cover-inner'))
    );
    assert.ok(lightPinned);
    const lightSpec = cssSpecificity('.project-card.pinned.no-preview .project-card-cover-inner');

    const darkNoPreviewRules = darkRules.filter((r) =>
      r.selectors?.some((s) => s.includes('.project-card') && s.includes('no-preview') && s.includes('.project-card-cover-inner'))
    );
    const maxDarkSpec = darkNoPreviewRules
      .flatMap((r) => r.selectors.filter((s) => s.includes('no-preview')))
      .map(cssSpecificity)
      .sort(compareSpecificity)
      .pop();
    assert.ok(
      maxDarkSpec && compareSpecificity(maxDarkSpec, lightSpec) >= 0,
      `Dark mode no-preview selector max specificity ${JSON.stringify(maxDarkSpec)} must be >= light mode ${JSON.stringify(lightSpec)}`
    );
  }
);

registerInvariant(
  test,
  'I-C29',
  'style.css .rundown-mobile-day-chip border-radius: 999px specificity >= .rundown-view button',
  { knownBrokenInBaseline: false, reason: '.rundown-view button (0,1,1) beats .rundown-mobile-day-chip (0,1,0)' },
  () => {
    const css = stripCssComments(readRepoFile('public/style.css'));
    const topRules = parseCssRules(css);
    const allRules = topRules.flatMap((r) => (r.nested ? r.nested : [r]));

    const baseButtonSpec = allRules
      .filter((r) => r.selectors?.some((s) => s.includes('.rundown-view') && s.includes('button')) && /border-radius\s*:/.test(r.body))
      .flatMap((r) => r.selectors.filter((s) => s.includes('.rundown-view') && s.includes('button')))
      .map(cssSpecificity)
      .sort(compareSpecificity)
      .pop();
    assert.ok(baseButtonSpec);

    const chipRules = allRules
      .filter((r) => r.selectors?.some((s) => s.includes('.rundown-mobile-day-chip')) && /border-radius\s*:\s*999px/.test(r.body))
      .flatMap((r) => r.selectors.filter((s) => s.includes('.rundown-mobile-day-chip')));
    const chipMaxSpec = chipRules.map(cssSpecificity).sort(compareSpecificity).pop();
    assert.ok(
      chipMaxSpec && compareSpecificity(chipMaxSpec, baseButtonSpec) >= 0,
      `.rundown-mobile-day-chip specificity ${JSON.stringify(chipMaxSpec)} must be >= .rundown-view button ${JSON.stringify(baseButtonSpec)}`
    );
  }
);

registerInvariant(
  test,
  'I-C30',
  'style.css .shot-card.is-remote-locked must not collide with multi-selected::after and sits above .shot-header (z-index > 40)',
  { knownBrokenInBaseline: false, reason: '.shot-card.is-remote-locked::after collides with ::after and has z-index: 2 <= 40' },
  () => {
    const css = stripCssComments(readRepoFile('public/style.css'));
    const rules = parseCssRules(css);

    const shotHeaderRule = rules.find((r) => r.selectors?.includes('.shot-header'));
    const headerZMatch = /z-index\s*:\s*(\d+)/.exec(shotHeaderRule?.body || '');
    const headerZ = headerZMatch ? Number(headerZMatch[1]) : 40;

    const lockedPseudo = rules.find((r) =>
      r.selectors?.some((s) => s === '.shot-card.is-remote-locked::after')
    );
    const multiSelectedAfter = rules.find((r) =>
      r.selectors?.some((s) => s === '.shot-card.multi-selected::after')
    );
    assert.ok(multiSelectedAfter);
    assert.equal(
      Boolean(lockedPseudo),
      false,
      '.shot-card.is-remote-locked::after collides with .shot-card.multi-selected::after (use ::before or separate overlay)'
    );

    const overlayRule = rules.find((r) =>
      r.selectors?.some((s) => /^\.shot-card\.is-remote-locked(?:::?(?:before|after))?$/.test(s))
      && /z-index\s*:\s*(\d+)/.test(r.body)
    );
    const overlayZ = overlayRule ? Number(/z-index\s*:\s*(\d+)/.exec(overlayRule.body)[1]) : 0;
    assert.ok(
      overlayZ > headerZ,
      `remote lock overlay z-index (${overlayZ}) must be > .shot-header z-index (${headerZ})`
    );
  }
);

registerInvariant(
  test,
  'I-C31',
  'style.css responsive @media (max-width) rules include screen and, and @media print hides .rundown-view & .takeover-alert-backdrop',
  { knownBrokenInBaseline: false, reason: 'bare @media (max-width: ...) pollutes print and @media print omits .rundown-view/.takeover-alert-backdrop' },
  () => {
    const css = stripCssComments(readRepoFile('public/style.css'));
    const maxWidthMedia = extractTopLevelAtBlocks(css, '@media').filter((b) => /max-width\s*:/.test(b.header));
    assert.ok(maxWidthMedia.length > 0);
    const bareMedia = maxWidthMedia.filter((b) => !/\bscreen\b/.test(b.header)).map((b) => b.header);
    assert.deepEqual(bareMedia, [], `Found @media (max-width) without screen: ${JSON.stringify(bareMedia)}`);

    const printBlocks = extractTopLevelAtBlocks(css, '@media print');
    const printRules = printBlocks.flatMap((b) => parseCssRules(b.body));
    const hidesSelector = (target) => printRules.some((r) =>
      r.selectors?.some((s) => s.trim() === target) && /display\s*:\s*none\s*!important/.test(r.body)
    );
    assert.ok(hidesSelector('.rundown-view'), '@media print must hide .rundown-view');
    assert.ok(hidesSelector('.takeover-alert-backdrop'), '@media print must hide .takeover-alert-backdrop');
  }
);

registerInvariant(
  test,
  'I-C32',
  'style.css mobile .home-main and .clipboard-toast must account for env(safe-area-inset-bottom)',
  { knownBrokenInBaseline: false, reason: 'mobile .home-main lacks padding-bottom safe-area and .clipboard-toast uses bottom: 12px' },
  () => {
    const css = readRepoFile('public/style.css');
    const mobile768Blocks = extractTopLevelAtBlocks(css, '@media')
      .filter((b) => /max-width\s*:\s*768px/.test(b.header));
    const mobileRules = mobile768Blocks.flatMap((b) => parseCssRules(b.body));

    const homeMainRule = mobileRules.find((r) => r.selectors?.includes('.home-main'));
    assert.ok(homeMainRule);
    assert.ok(
      /padding-bottom\s*:[^;]*env\(safe-area-inset-bottom\)/.test(homeMainRule.body),
      'mobile .home-main must set padding-bottom with env(safe-area-inset-bottom)'
    );

    const toastRule = mobileRules.find((r) => r.selectors?.includes('.clipboard-toast'));
    assert.ok(toastRule);
    assert.ok(
      /bottom\s*:[^;]*env\(safe-area-inset-bottom\)/.test(toastRule.body),
      'mobile .clipboard-toast must account for env(safe-area-inset-bottom)'
    );
  }
);

registerInvariant(
  test,
  'I-C33',
  'script.js addShot(true) must clear inline opacity/transform/transition after entry animation',
  { knownBrokenInBaseline: false, reason: 'addShot sets card.style.opacity/transform/transition without clearing them after transition' },
  () => {
    const scriptSrc = readRepoFile('public/script.js');
    const addShotBody = extractBraceBlock(scriptSrc, 'function addShot(animate = true, shotData = null, options = {})');
    const animIdx = addShotBody.indexOf('if (animate)');
    assert.ok(animIdx >= 0);
    const animBlock = extractBraceBlock(addShotBody.slice(animIdx), 'if (animate)');
    const clearsInline = /style\.opacity\s*=\s*['"]['"]/.test(animBlock)
      && /style\.transform\s*=\s*['"]['"]/.test(animBlock)
      && /style\.transition\s*=\s*['"]['"]/.test(animBlock);
    assert.ok(
      clearsInline,
      'addShot(animate) must clear inline opacity, transform, and transition after animation finishes'
    );
  }
);

registerInvariant(
  test,
  'I-C34',
  'index.html must not have <img src=""> or <div> nested inside <button>',
  { knownBrokenInBaseline: false, reason: 'index.html has <img class="shot-image-preview" src=""> and <div class="project-card-cover-inner"> inside <button>' },
  () => {
    const html = readRepoFile('public/index.html');
    assert.equal(
      /<img\b[^>]*\bsrc\s*=\s*(['"])\1/i.test(html),
      false,
      'index.html must not contain <img src="">'
    );
    const buttonBodies = [...html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/gi)].map((m) => m[1]);
    assert.equal(
      buttonBodies.some((body) => /<div\b/i.test(body)),
      false,
      'index.html must not nest <div> inside <button>'
    );
  }
);

registerInvariant(
  test,
  'I-C35',
  'Performance: rundown.js setReadOnly(same) is a no-op and addShot avoids per-field rAF autoResizeTextarea cascades',
  { knownBrokenInBaseline: false, reason: 'setReadOnly unconditionally re-renders DOM and addShot queues per-field requestAnimationFrame(autoResizeTextarea)' },
  async () => {
    await withMockRundownEnv(({ controller, elements }) => {
      controller.open({ name: 'Perf', shots: [makeCard('c1')], rundown: { version: 1, days: [] } }, { readOnly: true });
      const daysEl = elements.get('#rundown-days');
      const poolEl = elements.get('#rundown-shot-pool');
      daysEl.resetRenderCount();
      poolEl.resetRenderCount();

      controller.setReadOnly(true);
      assert.equal(
        daysEl._renderSetCount + poolEl._renderSetCount,
        0,
        'setReadOnly(sameValue) must not re-render hidden/unchanged DOM'
      );
    });

    const scriptSrc = readRepoFile('public/script.js');
    const addShotBody = extractBraceBlock(scriptSrc, 'function addShot(animate = true, shotData = null, options = {})');
    assert.equal(
      /requestAnimationFrame\s*\(\s*\(\)\s*=>\s*autoResizeTextarea\(field\)/.test(addShotBody),
      false,
      'addShot must not schedule per-field requestAnimationFrame(autoResizeTextarea(field)) cascades'
    );
  }
);

// =====================================================================
// Group C: Already-Holding Core Mathematical Invariants
// =====================================================================

function hexContrastAgainstWhite(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0;
  const r = parseInt(m[1].slice(0, 2), 16);
  const g = parseInt(m[1].slice(2, 4), 16);
  const b = parseInt(m[1].slice(4, 6), 16);
  const lin = (c) => {
    const n = c / 255;
    return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return 1.05 / (lum + 0.05);
}

registerInvariant(
  test,
  'I-M1',
  'ensureWhiteTextReadableHex WCAG contrast >= 3.8 & termination across 200 random hex colors',
  { knownBrokenInBaseline: false },
  () => {
    for (const edge of ['#ffffff', '#ffff00', '#fefefe', '#000000', '#f0f8ff']) {
      const out = ensureWhiteTextReadableHex(edge);
      assert.match(out, /^#[0-9a-f]{6}$/);
      assert.ok(hexContrastAgainstWhite(out) >= WHITE_TEXT_MIN_CONTRAST, `edge ${edge} -> ${out}`);
    }
    forAll(arb.hexColor(), (hex) => {
      const out = ensureWhiteTextReadableHex(hex);
      assert.match(out, /^#[0-9a-f]{6}$/);
      const contrast = hexContrastAgainstWhite(out);
      assert.ok(
        contrast >= WHITE_TEXT_MIN_CONTRAST,
        `Contrast too low for ${hex} -> ${out}: ${contrast}`
      );
    }, { runs: 200 });
  }
);

registerInvariant(
  test,
  'I-M2',
  'normalizeUsername & validatePassword boundary invariants via PBT',
  { knownBrokenInBaseline: false },
  () => {
    const usernameInputArb = arb.oneOf(
      arb.string({ minLength: 0, maxLength: 36, chars: 'aAbBcC0123._-!@ ' }),
      arb.constantFrom('Admin', '  alice_01  ', 'ab', 'a'.repeat(33), '_bad', 'bad!user')
    );
    forAll(usernameInputArb, (raw) => {
      const norm = normalizeUsername(raw);
      if (norm === null) {
        const trimmed = String(raw || '').trim().toLowerCase();
        assert.equal(/^[a-z0-9][a-z0-9._-]{2,31}$/.test(trimmed), false);
      } else {
        assert.match(norm, /^[a-z0-9][a-z0-9._-]{2,31}$/);
        assert.equal(norm, norm.toLowerCase());
        assert.equal(normalizeUsername(norm), norm);
      }
    }, { runs: 120 });

    const pwArb = arb.oneOf(
      arb.string({ minLength: 0, maxLength: 140, chars: 'abc123!@# ' }),
      arb.string({ minLength: 0, maxLength: 135, chars: 'a你😀é' }),
      arb.constantFrom(null, undefined, 123456789012, 'a'.repeat(11), 'a'.repeat(12), 'a'.repeat(128), 'a'.repeat(129), '😀'.repeat(128), '😀'.repeat(129))
    );
    forAll(pwArb, (pw) => {
      const actual = validatePassword(pw);
      const expected = typeof pw === 'string'
        && Array.from(pw).length >= 12
        && Array.from(pw).length <= 128
        && Buffer.byteLength(pw, 'utf8') <= 512;
      assert.equal(actual, expected);
    }, { runs: 150 });
  }
);

registerInvariant(
  test,
  'I-M3',
  'parseCookies / serializeCookie round-trip invariant via PBT',
  { knownBrokenInBaseline: false },
  () => {
    const cookieArb = arb.record({
      name: arb.string({ minLength: 1, maxLength: 20, chars: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-' }),
      value: arb.string({ minLength: 0, maxLength: 40, chars: 'abcXYZ019 ;=%&/+_-\u4e2d\u6587' }),
      secure: arb.boolean(),
      httpOnly: arb.boolean()
    });
    forAll(cookieArb, ({ name, value, secure, httpOnly }) => {
      const serialized = serializeCookie(name, value, { secure, httpOnly, maxAge: 3600 });
      const parsed = parseCookies(serialized);
      assert.equal(parsed[name], value);
    }, { runs: 120 });
  }
);

registerInvariant(
  test,
  'I-M4',
  'createImageRecoveryCache memory upper-bound invariant across 100 random op traces',
  { knownBrokenInBaseline: false },
  () => {
    const maxBytes = 1024 * 1024;
    const opArb = arb.record({
      op: arb.constantFrom('set', 'set', 'get', 'delete', 'clear'),
      key: arb.constantFrom('img-1', 'img-2', 'img-3', 'img-4', 'img-5'),
      kb: arb.integer(50, 600)
    });
    const traceArb = arb.array(opArb, { minLength: 1, maxLength: 30 });

    forAll(traceArb, (trace) => {
      const cache = createImageRecoveryCache({ maxBytes });
      for (const step of trace) {
        if (step.op === 'set') {
          const payload = `data:image/png;base64,${'A'.repeat(step.kb * 512)}`;
          cache.set(step.key, payload);
        } else if (step.op === 'get') {
          cache.get(step.key);
        } else if (step.op === 'delete') {
          cache.delete(step.key);
        } else {
          cache.clear();
        }
        const stats = cache.stats();
        assert.ok(stats.totalBytes >= 0 && stats.totalBytes <= stats.maxBytes);
        assert.ok(stats.count >= 0);
      }
    }, { runs: 100 });
  }
);

registerInvariant(
  test,
  'I-M5',
  'normalizeSingleIdShotUnits idempotence, no-groupId, and same-scene contiguity via PBT',
  { knownBrokenInBaseline: false },
  () => {
    const itemArb = arb.record({
      isDivider: arb.boolean(),
      cardNum: arb.integer(1, 20),
      unitPick: arb.constantFrom('', 'u1', 'u2', 'u3', 'u4'),
      groupPick: arb.constantFrom(undefined, '', 'g1', 'g2')
    });
    const listArb = arb.array(itemArb, { minLength: 0, maxLength: 18 });

    forAll(listArb, (rawItems) => {
      const shots = rawItems.map((it, idx) => {
        if (it.isDivider) {
          const div = { type: 'scene-divider', cardId: `div-${idx}`, label: `Scene ${idx}` };
          if (it.groupPick !== undefined) div.groupId = it.groupPick;
          return div;
        }
        const card = makeCard(`c-${idx}-${it.cardNum}`, { shotUnitId: it.unitPick });
        if (it.groupPick !== undefined) card.groupId = it.groupPick;
        return card;
      });

      const first = normalizeSingleIdShotUnits(shots);
      const second = normalizeSingleIdShotUnits(first.shots);
      assert.equal(second.changed, false, 'normalizeSingleIdShotUnits must be idempotent');
      assert.deepEqual(second.shots, first.shots);

      let sceneIndex = 0;
      let posInScene = 0;
      const seenUnits = new Map();

      first.shots.forEach((shot) => {
        assert.equal(Object.prototype.hasOwnProperty.call(shot, 'groupId'), false);
        if (shot.type === 'scene-divider') {
          sceneIndex += 1;
          posInScene = 0;
          return;
        }
        assert.ok(typeof shot.shotUnitId === 'string' && shot.shotUnitId.length > 0);
        if (!seenUnits.has(shot.shotUnitId)) seenUnits.set(shot.shotUnitId, []);
        seenUnits.get(shot.shotUnitId).push({ sceneIndex, posInScene });
        posInScene += 1;
      });

      for (const [unitId, positions] of seenUnits.entries()) {
        const anchor = positions[0];
        for (let i = 1; i < positions.length; i += 1) {
          assert.equal(positions[i].sceneIndex, anchor.sceneIndex, `unit ${unitId} spans scenes`);
          assert.equal(positions[i].posInScene, anchor.posInScene + i, `unit ${unitId} is non-contiguous`);
        }
      }
    }, { runs: 100 });
  }
);

registerInvariant(
  test,
  'I-M6',
  'normalizeProjectId in router.js strict positive-integer invariant via PBT',
  { knownBrokenInBaseline: false },
  () => {
    const inputArb = arb.oneOf(
      arb.integer(-500, 500),
      arb.float(-100, 100),
      arb.string({ minLength: 0, maxLength: 16 }),
      arb.constantFrom('', '0', '-1', '1.5', '1e2', ' 42 ', 'Infinity', 'NaN', null, undefined, NaN, Infinity, -Infinity, true, false, {}, [])
    );
    forAll(inputArb, (input) => {
      const result = normalizeProjectId(input);
      const num = Number(input);
      const valid = Number.isInteger(num) && num > 0;
      if (valid) {
        assert.equal(result, num);
        assert.ok(Number.isSafeInteger(result) && result > 0);
      } else {
        assert.equal(result, null);
      }
    }, { runs: 200 });
  }
);
