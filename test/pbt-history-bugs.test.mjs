/**
 * Property-Based & Contract Regression Tests for ALL 37 Real Historical Bug Clusters
 * across the 94-commit git history of card-storyboard.
 *
 * Historical commit #4 (`adcc933`) was verified empty via `git show --stat adcc933`
 * (no changed files); all remaining 37 bug clusters (#1..#38 excluding #4) are covered below:
 *   #1  (650c8ea), #16a (7e15956)  - CSS background grid single-owner
 *   #2  (88a7d5e), #3   (5cb0778)  - .shot-time-control / .shot-time-input radius parity
 *   #5  (2070a28, 47ba4dc)         - Single-admin survival, privilege protection, atomic ownership transfer
 *   #6  (99018fa), #10c (588b5fe)  - Edit-lock 423 details & sleep/throttled lease renewal
 *   #7  (99e374a)                  - Admin UI filters !user.isAdmin
 *   #8  (d9afecf)                  - Owner-scoped default project naming (mex >= 1)
 *   #9  (566e70d)                  - Color contrast >= 3.8 & legacy #64748b -> #fffdf8 migration
 *   #10a-b (588b5fe), #11 (5b6f30d), #12 (d6f6e72) - Hover isConnected, image paste bubble, readonly controls, header border
 *   #13 (ff7049f), #38c (884a93a)  - normalizeSingleIdShotUnits (no groupId, contiguous same-scene, no 3-card cap, idempotent)
 *   #14 (cbd4234)                  - Rundown rich-text color preservation & HTML escaping
 *   #15 (2ff99ea), #16b (7e15956), #17 (71fd7e3) - Save status visibility, rundown dark mode, template field order, full-bleed SVG icon
 *   #18 (bb5128a)                  - Origin & proxy-host validation + auth.js 403 vs 401
 *   #19 (7138b68), #27 (74357dd), #29 (865ce0b) - Ops/config contract (lsof -nP -sTCP:LISTEN, STORYBOARD_ALLOWED_ORIGINS)
 *   #20 (424e0c8), #21 (1c6a8a9)   - SQLite WAL pragma & WAL-restore integrity (-wal/-shm cleaned)
 *   #22 (f98b23f), #35f (2441a78), #23 (3d3e9f7) - Overlay node exclusion & paginatePrintCards
 *   #24 (b4faa1d), #25 (d923392), #26 (3263bac), #31 (701c643) - Shot group frame geometry & ResizeObserver tracking
 *   #28 (1b9a88b)                  - Image recovery cache LRU eviction & byte accounting
 *   #30 (018a015), #32 (6d74f04), #33 (354c8eb), #34 (40e95f0), #36 (0994c31), #37 (6bbeb39/884a93a) - Mobile/UI/collab ordering
 *   #35a-e (2441a78)               - Collab & personal undo isolation, diff ops, meta/card guards
 *   #38a-b (884a93a)               - Safari PDF freeze guards + full schema migration matrix (v0..v9 -> v10)
 */

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, copyFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { arb, forAll, forAllAsync, stripCssComments } from './helpers/pbt.mjs';
import { computeProjectDiffOps, createCollabClient } from '../public/js/collab.js';
import {
    DEFAULT_SCENE_HEADER_COLOR,
    LEGACY_DEFAULT_SCENE_HEADER_COLOR,
    WHITE_TEXT_MIN_CONTRAST,
    normalizeSceneHeaderColor
} from '../public/js/color-utils.js';
import { plainTextToEditableHtml } from '../public/js/editable-utils.js';
import { createProjectHistory } from '../public/js/history.js';
import { createImageRecoveryCache } from '../public/js/image-recovery-cache.js';
import { computeUploadImageSize } from '../public/js/image-utils.js';
import { normalizeProjectId } from '../public/js/router.js';
import { buildShotUnits, unitCardColumnHtml } from '../public/js/rundown.js';

const require = createRequire(import.meta.url);
const { HttpError, createStoryboardApplication, createStoryboardStore, setupDatabase } = require('../server.js');
const {
    SCHEMA_VERSION,
    assertCurrentSchema,
    collectDataFingerprint,
    createBackup,
    createLegacyTables,
    getSchemaVersion,
    migrateDatabase,
    normalizeSingleIdShotUnits,
    openDatabase,
    restoreDatabase
} = require('../lib/schema.js');
const { hashPassword, tokenHash } = require('../lib/security.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.dirname(__dirname);

const FAST_PASSWORD_PARAMS = { N: 1024, r: 8, p: 1, maxmem: 16 * 1024 * 1024 };
const ADMIN_PASS = 'admin-correct-password-1234';
const STABLE_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

function readProjectFile(relPath) {
    return readFileSync(path.join(projectRoot, relPath), 'utf8');
}

function makeTempDir(prefix = 'card-storyboard-pbt-hist-') {
    return mkdtempSync(path.join(tmpdir(), prefix));
}

function extractFunctionSource(source, functionName) {
    const signature = `function ${functionName}(`;
    const start = source.indexOf(signature);
    assert.notEqual(start, -1, `Expected to find ${signature} in source`);
    const paramOpen = start + signature.length - 1;
    let parenDepth = 0;
    let paramClose = -1;
    for (let i = paramOpen; i < source.length; i += 1) {
        if (source[i] === '(') parenDepth += 1;
        else if (source[i] === ')') {
            parenDepth -= 1;
            if (parenDepth === 0) {
                paramClose = i;
                break;
            }
        }
    }
    assert.notEqual(paramClose, -1, `Expected closing paren for ${functionName}`);
    const braceStart = source.indexOf('{', paramClose);
    assert.notEqual(braceStart, -1, `Expected opening brace for ${functionName}`);
    let depth = 0;
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;
    let inLineComment = false;
    let inBlockComment = false;
    for (let i = braceStart; i < source.length; i += 1) {
        const ch = source[i];
        const prev = i > 0 ? source[i - 1] : '';
        const next = i + 1 < source.length ? source[i + 1] : '';
        if (inLineComment) {
            if (ch === '\n') inLineComment = false;
            continue;
        }
        if (inBlockComment) {
            if (prev === '*' && ch === '/') inBlockComment = false;
            continue;
        }
        if (inSingle) {
            if (ch === '\'' && prev !== '\\') inSingle = false;
            continue;
        }
        if (inDouble) {
            if (ch === '"' && prev !== '\\') inDouble = false;
            continue;
        }
        if (inTemplate) {
            if (ch === '`' && prev !== '\\') inTemplate = false;
            continue;
        }
        if (ch === '/' && next === '/') {
            inLineComment = true;
            i += 1;
            continue;
        }
        if (ch === '/' && next === '*') {
            inBlockComment = true;
            i += 1;
            continue;
        }
        if (ch === '\'') { inSingle = true; continue; }
        if (ch === '"') { inDouble = true; continue; }
        if (ch === '`') { inTemplate = true; continue; }
        if (ch === '{') depth += 1;
        else if (ch === '}') {
            depth -= 1;
            if (depth === 0) {
                return source.slice(start, i + 1);
            }
        }
    }
    throw new Error(`Unclosed function ${functionName}`);
}

function wcagContrastAgainstWhite(hex) {
    const clean = hex.replace('#', '');
    const channels = [0, 2, 4].map((offset) => {
        const c = parseInt(clean.slice(offset, offset + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    const luminance = (0.2126 * channels[0]) + (0.7152 * channels[1]) + (0.0722 * channels[2]);
    return (1.0 + 0.05) / (luminance + 0.05);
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

function makeCard(cardId, shotUnitId = `unit-${cardId}`, overrides = {}) {
    return {
        cardId,
        shotUnitId,
        headerColor: '#fffdf8',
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

// ============================================================================
// 1. #1 (650c8ea) & #16a (7e15956): CSS background grid single-owner
// ============================================================================
test('#1 (650c8ea) & #16a (7e15956): CSS background grid is single-owned by body; .home-main and .rundown-view stay transparent', () => {
    const css = stripCssComments(readProjectFile('public/style.css'));

    const screenThemeStart = css.indexOf('@media screen {');
    const darkThemeStart = css.indexOf('@media screen and (prefers-color-scheme: dark)');
    const mobileStart = css.indexOf('@media screen and (max-width: 768px)', darkThemeStart);
    assert.notEqual(screenThemeStart, -1);
    assert.notEqual(darkThemeStart, -1);
    assert.notEqual(mobileStart, -1);

    const screenLightSection = css.slice(screenThemeStart, darkThemeStart);
    const screenDarkSection = css.slice(darkThemeStart, mobileStart);

    // body owns the 24px grid in both light & dark screen themes
    assert.match(screenLightSection, /body\s*\{[^}]*background-image:\s*linear-gradient\([\s\S]*?\),\s*linear-gradient\([\s\S]*?\)[^}]*background-size:\s*24px 24px/s);
    assert.match(screenDarkSection, /body\s*\{[^}]*background-image:\s*linear-gradient\([\s\S]*?\),\s*linear-gradient\([\s\S]*?\)[^}]*background-size:\s*24px 24px/s);

    // .home-main in screen light & dark sets background: transparent
    assert.match(screenLightSection, /\.home-main\s*\{\s*background:\s*transparent;\s*\}/);
    assert.match(screenDarkSection, /\.home-main\s*\{\s*background:\s*transparent;\s*\}/);

    // .rundown-view never sets background-image or opaque background covering body
    const rundownMatches = [...css.matchAll(/\.rundown-view\s*\{([^}]*)\}/g)];
    assert.ok(rundownMatches.length >= 1);
    for (const match of rundownMatches) {
        assert.doesNotMatch(match[1], /background-image\s*:/i);
        assert.doesNotMatch(match[1], /\bbackground(?:-color)?\s*:\s*(?!transparent\b)/i);
    }
});

// ============================================================================
// 2. #2 (88a7d5e) & #3 (5cb0778): .shot-time-control / .shot-time-input radius parity
// ============================================================================
test('#2 (88a7d5e) & #3 (5cb0778): shot time input/control radius parity across editorial screen theme and @media print', () => {
    const css = stripCssComments(readProjectFile('public/style.css'));

    const screenThemeStart = css.indexOf('@media screen {');
    const darkThemeStart = css.indexOf('@media screen and (prefers-color-scheme: dark)');
    const printStart = css.lastIndexOf('@media print {');
    assert.ok(screenThemeStart !== -1 && darkThemeStart !== -1 && printStart !== -1);

    const screenLightSection = css.slice(screenThemeStart, darkThemeStart);
    const printSection = css.slice(printStart);

    // Base .shot-time-input resets native rounding inside .shot-time-control
    assert.match(css, /\.shot-time-input\s*\{[^}]*border-radius:\s*0;/s);
    // Editorial screen theme overrides pill radius to --radius-sm (3px)
    assert.match(screenLightSection, /\.shot-time-control\s*\{\s*border-radius:\s*var\(--radius-sm\);\s*\}/);
    // Print mode uses --print-shot-radius: 4px and renders plain .shot-time-print-value without rounded input pill
    assert.match(printSection, /--print-shot-radius:\s*4px;/);
    assert.match(printSection, /\.print-pages\s+\.shot-time-print-value\s*\{/);
});

// ============================================================================
// 3. #5 (2070a28, 47ba4dc): Single-admin survival, privilege protection & atomic ownership transfer PBT
// ============================================================================
test('#5 (2070a28, 47ba4dc): single-admin survival, privilege-change protection, and atomic ownership transfer PBT', async () => {
    const adminHash = await hashPassword(ADMIN_PASS, FAST_PASSWORD_PARAMS);
    const userHash = await hashPassword('user-password-123456', FAST_PASSWORD_PARAMS);

    const actionArb = arb.oneOf(
        arb.constant({ type: 'createUser' }),
        arb.record({ type: arb.constant('createProject'), ownerSlot: arb.integer(0, 3), shareWithAdmin: arb.boolean() }),
        arb.record({ type: arb.constant('promoteAttempt'), slot: arb.integer(0, 3) }),
        arb.record({ type: arb.constant('disableAttempt'), slot: arb.integer(0, 3) }),
        arb.constant({ type: 'selfIdentityAttempt' }),
        arb.constant({ type: 'deleteAdminAttempt' }),
        arb.record({ type: arb.constant('deleteUser'), slot: arb.integer(0, 3) })
    );
    const sequenceArb = arb.array(actionArb, { minLength: 8, maxLength: 16 });

    await forAllAsync(sequenceArb, async (actions) => {
        const dir = makeTempDir();
        const dbPath = path.join(dir, 'storyboard.db');
        let store = null;
        try {
            setupDatabase({ databasePath: dbPath, username: 'admin', displayName: 'Administrator', passwordHash: adminHash });
            store = createStoryboardStore(dbPath);
            const adminRow = store.getUserByUsername('admin');
            const adminActor = { id: adminRow.id, username: 'admin', displayName: 'Administrator', isAdmin: true };

            const createdUsers = [];
            let userSeq = 0;
            let projectSeq = 0;

            const assertInvariants = () => {
                const users = store.listUsers();
                const activeAdmins = users.filter((u) => u.isAdmin && u.isActive);
                assert.equal(activeAdmins.length, 1);
                assert.equal(activeAdmins[0].username, 'admin');

                const orphanRow = store.db.prepare(`
                    SELECT COUNT(*) AS count
                    FROM projects p
                    WHERE NOT EXISTS (
                        SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.role = 'owner'
                    )
                `).get();
                assert.equal(orphanRow.count, 0, 'Must never leave orphaned projects without an owner');

                const fkErrors = store.db.prepare('PRAGMA foreign_key_check').all();
                assert.deepEqual(fkErrors, []);
            };

            assertInvariants();

            for (const act of actions) {
                if (act.type === 'createUser') {
                    userSeq += 1;
                    const uname = `editor_${userSeq}`;
                    const uid = store.createUser(adminActor, { username: uname, displayName: `Editor ${userSeq}`, passwordHash: userHash });
                    createdUsers.push({ id: uid, username: uname, displayName: `Editor ${userSeq}`, isAdmin: false });
                } else if (act.type === 'createProject') {
                    const owner = createdUsers.length > 0 && act.ownerSlot > 0
                        ? createdUsers[act.ownerSlot % createdUsers.length]
                        : adminActor;
                    projectSeq += 1;
                    const proj = store.createProject(owner, { name: `Proj ${projectSeq}` });
                    if (owner.id !== adminActor.id && act.shareWithAdmin) {
                        store.addOrUpdateMembers(proj.id, owner, ['admin'], 'viewer');
                    }
                } else if (act.type === 'promoteAttempt') {
                    const target = createdUsers.length > 0 ? createdUsers[act.slot % createdUsers.length] : adminActor;
                    assert.throws(
                        () => store.updateUser(adminActor, target.id, { isAdmin: true }),
                        (err) => err instanceof HttpError && err.statusCode === 409 && err.code === 'admin_status_fixed'
                    );
                } else if (act.type === 'disableAttempt') {
                    const target = createdUsers.length > 0 ? createdUsers[act.slot % createdUsers.length] : adminActor;
                    assert.throws(
                        () => store.updateUser(adminActor, target.id, { isActive: false }),
                        (err) => err instanceof HttpError && err.statusCode === 409 && err.code === 'account_status_fixed'
                    );
                } else if (act.type === 'selfIdentityAttempt') {
                    assert.throws(
                        () => store.updateUser(adminActor, adminActor.id, { displayName: 'Hijacked' }),
                        (err) => err instanceof HttpError && err.statusCode === 409 && err.code === 'cannot_edit_self_identity'
                    );
                } else if (act.type === 'deleteAdminAttempt') {
                    assert.throws(
                        () => store.deleteUser(adminActor, adminActor.id),
                        (err) => err instanceof HttpError && err.statusCode === 409 && err.code === 'admin_account_protected'
                    );
                } else if (act.type === 'deleteUser' && createdUsers.length > 0) {
                    const idx = act.slot % createdUsers.length;
                    const [victim] = createdUsers.splice(idx, 1);
                    const victimOwned = store.db.prepare("SELECT project_id FROM project_members WHERE user_id = ? AND role = 'owner'").all(victim.id).map((r) => r.project_id);
                    store.deleteUser(adminActor, victim.id);
                    for (const pid of victimOwned) {
                        const ownerRow = store.db.prepare("SELECT user_id FROM project_members WHERE project_id = ? AND role = 'owner'").get(pid);
                        assert.equal(ownerRow?.user_id, adminActor.id, 'Deleted user projects must transfer atomically to admin');
                    }
                }
                assertInvariants();
            }
        } finally {
            store?.close();
            rmSync(dir, { recursive: true, force: true });
        }
    }, { runs: 10, seed: 0x501 });
});

// ============================================================================
// 4. #6 (99018fa) & #10c (588b5fe): Edit-lock 423 details & sleep/throttled lease renewal PBT
// ============================================================================
test('#6 (99018fa) & #10c (588b5fe): untouched expired lease renews after sleep/throttle; stolen lock throws 423 with holder info', async () => {
    const adminHash = await hashPassword(ADMIN_PASS, FAST_PASSWORD_PARAMS);
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'storyboard.db');
    let store = null;
    try {
        setupDatabase({ databasePath: dbPath, username: 'admin', displayName: 'Boss Admin', passwordHash: adminHash });
        store = createStoryboardStore(dbPath);
        const adminRow = store.getUserByUsername('admin');
        const adminUser = { id: adminRow.id, username: 'admin', displayName: 'Boss Admin', isAdmin: true };
        const editorId = store.createUser(adminUser, { username: 'alice', displayName: 'Alice Editor', passwordHash: adminHash });
        const editorUser = { id: editorId, username: 'alice', displayName: 'Alice Editor', isAdmin: false };

        const project = store.createProject(adminUser, { name: 'Lock PBT Project' });
        store.addOrUpdateMembers(project.id, adminUser, ['alice'], 'editor');

        const sAdminId = store.createSession(adminRow, 'raw-admin-tok', 'csrf-admin', 'ua-1');
        const sAliceId = store.createSession(store.getUserByUsername('alice'), 'raw-alice-tok', 'csrf-alice', 'ua-2');
        const sessionAdmin = { id: sAdminId, userId: adminUser.id };
        const sessionAlice = { id: sAliceId, userId: editorUser.id };

        await forAllAsync(arb.integer(1, 100_000_000), async (elapsedMs) => {
            // Alice acquires lock cleanly (or force-acquires if previous run left admin lock)
            store.db.prepare('DELETE FROM project_edit_locks WHERE project_id = ?').run(project.id);
            const { leaseToken } = store.acquireLock(project.id, editorUser, sessionAlice, false);

            // Simulate sleep / browser timer throttling by backdating expires_at beyond TTL
            const staleExpiry = Date.now() - elapsedMs;
            store.db.prepare('UPDATE project_edit_locks SET expires_at = ? WHERE project_id = ?').run(staleExpiry, project.id);

            // Untouched expired lease for same (session, rawLease) MUST renew cleanly
            const renewed = store.heartbeatLock(project.id, editorUser, sessionAlice, leaseToken);
            assert.ok(renewed.expiresAt > Date.now());

            // Now admin force-takes the lock
            store.acquireLock(project.id, adminUser, sessionAdmin, true);

            // Alice's stale lease MUST throw 423 edit_lock_lost with holder's displayName, username, and isMine: false
            assert.throws(
                () => store.heartbeatLock(project.id, editorUser, sessionAlice, leaseToken),
                (err) => {
                    assert.ok(err instanceof HttpError);
                    assert.equal(err.statusCode, 423);
                    assert.equal(err.code, 'edit_lock_lost');
                    assert.equal(err.details?.held, true);
                    assert.equal(err.details?.isMine, false);
                    assert.equal(err.details?.username, 'admin');
                    assert.equal(err.details?.displayName, 'Boss Admin');
                    return true;
                }
            );
        }, { runs: 15, seed: 0x610c });
    } finally {
        store?.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

// ============================================================================
// 5. #7 (99e374a): Admin UI filters !user.isAdmin in public/js/auth.js
// ============================================================================
test('#7 (99e374a): admin UI filters out admin account with !user.isAdmin in public/js/auth.js', () => {
    const authJs = readProjectFile('public/js/auth.js');
    assert.match(authJs, /users\.filter\(\(user\)\s*=>\s*!user\.isAdmin\)\.forEach/);
});

// ============================================================================
// 6. #8 (d9afecf): Owner-scoped default project naming PBT (mex >= 1)
// ============================================================================
test('#8 (d9afecf): owner-scoped default project naming picks exact mex(>=1) independent of other owners', async () => {
    const pwHash = await hashPassword(ADMIN_PASS, FAST_PASSWORD_PARAMS);
    const seedSchemaArb = arb.record({
        aliceNums: arb.uniqueArray(arb.integer(1, 8), { minLength: 0, maxLength: 6 }),
        bobNums: arb.uniqueArray(arb.integer(1, 8), { minLength: 0, maxLength: 6 }),
        aliceHasPlainDefault: arb.boolean(),
        useRequestedDefaultKeyword: arb.boolean()
    });

    await forAllAsync(seedSchemaArb, async (spec) => {
        const dir = makeTempDir();
        const dbPath = path.join(dir, 'storyboard.db');
        let store = null;
        try {
            setupDatabase({ databasePath: dbPath, username: 'admin', displayName: 'Admin', passwordHash: pwHash });
            store = createStoryboardStore(dbPath);
            const adminRow = store.getUserByUsername('admin');
            const adminActor = { id: adminRow.id, username: 'admin', displayName: 'Admin', isAdmin: true };
            const aliceId = store.createUser(adminActor, { username: 'alice', displayName: 'Alice', passwordHash: pwHash });
            const bobId = store.createUser(adminActor, { username: 'bob', displayName: 'Bob', passwordHash: pwHash });
            const alice = { id: aliceId, username: 'alice', displayName: 'Alice', isAdmin: false };
            const bob = { id: bobId, username: 'bob', displayName: 'Bob', isAdmin: false };

            for (const n of spec.aliceNums) {
                store.createProject(alice, { name: `新项目 ${n}` });
            }
            if (spec.aliceHasPlainDefault) {
                // Force an explicit literal '新项目' directly in DB if needed, or via another name
                const res = store.db.prepare("INSERT INTO projects (name) VALUES ('新项目')").run();
                const now = Date.now();
                store.db.prepare("INSERT INTO project_members (project_id, user_id, role, created_by_user_id, created_at, updated_at) VALUES (?, ?, 'owner', ?, ?, ?)")
                    .run(Number(res.lastInsertRowid), alice.id, alice.id, now, now);
            }
            for (const n of spec.bobNums) {
                store.createProject(bob, { name: `新项目 ${n}` });
            }
            // Share one of Bob's projects with Alice as viewer/editor — must NOT affect Alice's owner mex
            const bobProjects = store.listProjects(bob);
            if (bobProjects.length > 0) {
                store.addOrUpdateMembers(bobProjects[0].id, bob, ['alice'], 'editor');
            }

            const computeMex = (nums) => {
                const set = new Set(nums);
                let k = 1;
                while (set.has(k)) k += 1;
                return k;
            };

            const expectedAliceMex = computeMex(spec.aliceNums);
            const expectedBobMex = computeMex(spec.bobNums);

            const createdAlice = store.createProject(alice, { name: spec.useRequestedDefaultKeyword ? '新项目' : '' });
            assert.equal(createdAlice.name, `新项目 ${expectedAliceMex}`);

            const createdBob = store.createProject(bob, { name: spec.useRequestedDefaultKeyword ? '新项目' : '' });
            assert.equal(createdBob.name, `新项目 ${expectedBobMex}`);
        } finally {
            store?.close();
            rmSync(dir, { recursive: true, force: true });
        }
    }, { runs: 12, seed: 0x8d9a });
});

// ============================================================================
// 7. #9 (566e70d): Color contrast & legacy gray migration PBT
// ============================================================================
test('#9 (566e70d): normalizeSceneHeaderColor is idempotent, migrates #64748b->#fffdf8, and ensures WCAG >= 3.8', () => {
    const colorArb = arb.oneOf(
        arb.constant(LEGACY_DEFAULT_SCENE_HEADER_COLOR),
        arb.constant(LEGACY_DEFAULT_SCENE_HEADER_COLOR.toUpperCase()),
        arb.constant(DEFAULT_SCENE_HEADER_COLOR),
        arb.constant(DEFAULT_SCENE_HEADER_COLOR.toUpperCase()),
        arb.hexColor()
    );

    assert.equal(normalizeSceneHeaderColor('#64748b'), '#fffdf8');
    assert.equal(normalizeSceneHeaderColor('#fffdf8'), '#fffdf8');

    forAll(colorArb, (inputHex) => {
        const once = normalizeSceneHeaderColor(inputHex);
        const twice = normalizeSceneHeaderColor(once);
        assert.equal(twice, once, `Not idempotent for ${inputHex} -> ${once} -> ${twice}`);

        const lower = inputHex.trim().toLowerCase();
        if (lower === LEGACY_DEFAULT_SCENE_HEADER_COLOR || lower === DEFAULT_SCENE_HEADER_COLOR) {
            assert.equal(once, DEFAULT_SCENE_HEADER_COLOR);
            return;
        }
        const contrast = wcagContrastAgainstWhite(once);
        assert.ok(
            contrast >= WHITE_TEXT_MIN_CONTRAST,
            `Expected contrast >= ${WHITE_TEXT_MIN_CONTRAST} for ${inputHex} -> ${once}, got ${contrast}`
        );
    }, { runs: 100, seed: 0x9566 });
});

// ============================================================================
// 8. #10a-b (588b5fe) & #11 (5b6f30d) & #12 (d6f6e72): Static contracts
// ============================================================================
test('#10a-b (588b5fe), #11 (5b6f30d), #12 (d6f6e72): hover isConnected, image paste bubble, readonly controls, header border', () => {
    const scriptJs = readProjectFile('public/script.js');
    const css = stripCssComments(readProjectFile('public/style.css'));

    // #10a: getActiveHoveredImageUploadContext checks card?.isConnected & container?.isConnected
    const hoverCtxSrc = extractFunctionSource(scriptJs, 'getActiveHoveredImageUploadContext');
    assert.match(hoverCtxSrc, /hoveredImageUploadContext\.card\?\.isConnected/);
    assert.match(hoverCtxSrc, /hoveredImageUploadContext\.container\?\.isConnected/);

    // #10b: rich-text paste handler lets image paste bubble when hovering an image upload context
    assert.match(
        scriptJs,
        /field\.addEventListener\('paste',\s*\(event\)\s*=>\s*\{[\s\S]*?getActiveHoveredImageUploadContext\(\)\s*&&\s*clipboardHasImage\(event\.clipboardData\)\)\s*\{\s*return;\s*\}/
    );

    // #11: applyEditorAccess disables input, button, select and sets contenteditable on .rich-text-input, .scene-divider-label-text
    const applyAccessSrc = extractFunctionSource(scriptJs, 'applyEditorAccess');
    assert.match(applyAccessSrc, /querySelectorAll\(['"]\.rich-text-input,\s*\.scene-divider-label-text['"]\)/);
    assert.match(applyAccessSrc, /querySelectorAll\(['"]input,\s*button,\s*select['"]\)/);
    assert.match(applyAccessSrc, /control\.disabled\s*=\s*editorReadOnly/);

    // #12: .shot-header has border-bottom
    assert.match(css, /\.shot-header\s*\{[^}]*border-bottom:\s*1px solid var\(--text-main\);/s);
});

// ============================================================================
// 9. #13 (ff7049f) & #38c (884a93a): normalizeSingleIdShotUnits PBT
// ============================================================================
test('#13 (ff7049f) & #38c (884a93a): normalizeSingleIdShotUnits eliminates groupId, enforces contiguous same-scene groups without 3-card cap, and is idempotent', () => {
    const unitPool = ['unit-alpha', 'unit-beta', 'unit-gamma', 'unit-delta', 'bad id!', '', undefined];
    const groupPool = ['legacy-g1', 'legacy-g2', 'legacy-g3', '', undefined];

    const shotItemArb = arb.oneOf(
        arb.record({
            kind: arb.constant('divider'),
            label: arb.constantFrom('第一场', '第二场', '外景'),
            hasGroupId: arb.boolean(),
            groupId: arb.constantFrom('stray-div-grp', '')
        }),
        arb.record({
            kind: arb.constant('card'),
            action: arb.string({ minLength: 1, maxLength: 12 }),
            shotUnitId: arb.constantFrom(...unitPool),
            hasGroupId: arb.boolean(),
            groupId: arb.constantFrom(...groupPool)
        }),
        // Contiguous group block of 4..12 cards sharing one id (no 3-card cap!)
        arb.record({
            kind: arb.constant('bigGroup'),
            size: arb.integer(4, 12),
            useLegacyGroupId: arb.boolean(),
            unitId: arb.constantFrom('big-unit-1', 'big-unit-2', 'big-unit-3')
        })
    );

    const caseArb = arb.record({
        items: arb.array(shotItemArb, { minLength: 1, maxLength: 10 }),
        preferred: arb.array(arb.constantFrom('unit-alpha', 'unit-beta', 'big-unit-1', 'big-unit-2'), { minLength: 0, maxLength: 3 })
    });

    forAll(caseArb, ({ items, preferred }) => {
        const shots = [];
        for (const item of items) {
            if (item.kind === 'divider') {
                const div = { type: 'scene-divider', label: item.label };
                if (item.hasGroupId) div.groupId = item.groupId;
                shots.push(div);
            } else if (item.kind === 'card') {
                const card = { action: item.action };
                if (item.shotUnitId !== undefined) card.shotUnitId = item.shotUnitId;
                if (item.hasGroupId && item.groupId !== undefined) card.groupId = item.groupId;
                shots.push(card);
            } else {
                const startIdx = shots.length;
                for (let k = 0; k < item.size; k += 1) {
                    const card = { action: `bulk-${startIdx}-${k}`, shotUnitId: `${item.unitId}-${startIdx}` };
                    if (item.useLegacyGroupId) card.groupId = `legacy-bulk-${startIdx}`;
                    shots.push(card);
                }
            }
        }

        const preferredUnitIds = new Set(preferred);
        const first = normalizeSingleIdShotUnits(shots, { preferredUnitIds });
        assert.equal(first.shots.length, shots.length);

        // 1. No shot or divider ever has own property 'groupId'
        for (const shot of first.shots) {
            assert.equal(Object.prototype.hasOwnProperty.call(shot, 'groupId'), false, 'groupId must be removed');
        }

        // 2. Every non-divider has valid STABLE_ID_PATTERN shotUnitId
        // 3. All cards sharing a shotUnitId are strictly contiguous within the same scene
        let sceneIndex = 0;
        const unitPositions = new Map();
        first.shots.forEach((shot, idx) => {
            if (shot.type === 'scene-divider') {
                sceneIndex += 1;
                return;
            }
            assert.match(shot.shotUnitId, STABLE_ID_RE);
            if (!unitPositions.has(shot.shotUnitId)) unitPositions.set(shot.shotUnitId, []);
            unitPositions.get(shot.shotUnitId).push({ idx, sceneIndex });
        });
        unitPositions.forEach((positions, uid) => {
            for (let i = 1; i < positions.length; i += 1) {
                assert.equal(positions[i].sceneIndex, positions[0].sceneIndex, `Unit ${uid} crossed scene divider`);
                assert.equal(positions[i].idx, positions[i - 1].idx + 1, `Unit ${uid} is non-contiguous`);
            }
        });

        // 4. Contiguous same-scene groups of size 4..12 stay intact (no 3-card cap)
        const expectedLargeGroup = Array.from({ length: 10 }, (_, k) => ({
            action: `g-${k}`,
            shotUnitId: 'group-of-ten'
        }));
        const largeOut = normalizeSingleIdShotUnits(expectedLargeGroup);
        assert.equal(new Set(largeOut.shots.map((s) => s.shotUnitId)).size, 1);
        assert.equal(largeOut.shots[0].shotUnitId, 'group-of-ten');

        // 5. Idempotency
        const second = normalizeSingleIdShotUnits(first.shots, { preferredUnitIds });
        assert.equal(second.changed, false);
        assert.deepEqual(
            second.shots.map((s) => s.shotUnitId),
            first.shots.map((s) => s.shotUnitId)
        );
    }, { runs: 100, seed: 0x1338c });
});

// ============================================================================
// 10. #14 (cbd4234): Rundown rich-text color preservation & HTML escaping PBT
// ============================================================================
test('#14 (cbd4234): rundown buildShotUnits + unitCardColumnHtml + plainTextToEditableHtml preserves colors & escapes plain text without slash joins', () => {
    const colorCardArb = arb.record({
        color: arb.constantFrom('#3b82f6', '#be123c', '#166534', '#4f46e5'),
        prefix: arb.string({ minLength: 1, maxLength: 10, chars: 'abc123中文镜头' }),
        suffix: arb.string({ minLength: 1, maxLength: 10, chars: 'xyz789道具灯光' }),
        plainDanger: arb.constantFrom('<script>alert(1)</script>', 'A & B < C > D', 'line1\n<img src=x>&\'"')
    });

    forAll(arb.array(colorCardArb, { minLength: 2, maxLength: 5 }), (specs) => {
        const shots = specs.map((spec, idx) => ({
            shotUnitId: 'shared-unit-1',
            action: `${spec.prefix} ${spec.plainDanger}`,
            actionHtml: '',
            dialogue: `${spec.prefix}\n${spec.suffix} #${idx}`,
            dialogueHtml: `${spec.prefix}<br><span style="color:${spec.color}">${spec.suffix} #${idx}</span>`
        }));

        const { units } = buildShotUnits(shots);
        assert.equal(units.length, 1);
        assert.equal(units[0].cards.length, specs.length);
        assert.equal(units[0].noteEntries.length, specs.length);

        const actionHtml = unitCardColumnHtml(units[0], 'action', (entry) => entry.html || plainTextToEditableHtml(entry.text));
        const noteHtml = unitCardColumnHtml(units[0], 'note', (entry) => entry.html || plainTextToEditableHtml(entry.text));

        assert.doesNotMatch(actionHtml, / \/ /);
        assert.doesNotMatch(noteHtml, / \/ /);
        assert.doesNotMatch(actionHtml, /<script>/i);
        assert.match(actionHtml, /&amp;|&lt;/);

        specs.forEach((spec, idx) => {
            assert.ok(actionHtml.includes(`>${idx + 1}.</span>`), `Missing action index ${idx + 1}`);
            assert.ok(noteHtml.includes(`>${idx + 1}.</span>`), `Missing note index ${idx + 1}`);
            assert.ok(noteHtml.includes(`<span style="color:${spec.color}">${spec.suffix} #${idx}</span>`));
        });
    }, { runs: 80, seed: 0x14cbd });
});

// ============================================================================
// 11. #15 (2ff99ea) & #16b (7e15956) & #17 (71fd7e3): Save status, rundown dark mode, field order, full-bleed SVG icon
// ============================================================================
test('#15 (2ff99ea), #16b (7e15956), #17 (71fd7e3): save status visibility, rundown dark mode, shot field order, full-bleed SVG icon', () => {
    const scriptJs = readProjectFile('public/script.js');
    const rundownJs = readProjectFile('public/js/rundown.js');
    const css = stripCssComments(readProjectFile('public/style.css'));
    const indexHtml = readProjectFile('public/index.html');
    const svg = readProjectFile('public/icons/app-icon.svg');

    // #15a: renderSaveStatus keeps saveStatusElement visible for all states (saved/saving/error)
    const renderSaveStatusSrc = extractFunctionSource(scriptJs, 'renderSaveStatus');
    assert.match(renderSaveStatusSrc, /saveStatusElement\.classList\.remove\(['"]hidden['"]\)/);
    assert.match(renderSaveStatusSrc, /saved:\s*['"]已保存['"]/);
    assert.match(renderSaveStatusSrc, /saving:\s*['"]保存中…['"]/);
    assert.match(renderSaveStatusSrc, /error:\s*['"]保存失败['"]/);
    assert.match(rundownJs, /displayState\s*=\s*value\s*===\s*['"]error['"]\s*\?\s*['"]error['"]\s*:\s*\(value\s*===\s*['"]saved['"]\s*\?\s*['"]saved['"]\s*:\s*['"]saving['"]\)/);

    // #15b: dark mode covers rundown validation & error/warning row styles
    const darkThemeStart = css.indexOf('@media screen and (prefers-color-scheme: dark)');
    const darkSection = css.slice(darkThemeStart, css.indexOf('@media screen and (max-width: 768px)', darkThemeStart));
    assert.match(darkSection, /\.rundown-validation-summary\s*\{/);
    assert.match(darkSection, /\.rundown-validation-summary\.has-error\s*\{/);
    assert.match(darkSection, /\.rundown-item-row\.has-error td\s*\{/);
    assert.match(darkSection, /\.rundown-item-row\.has-warning td\s*\{/);

    // #16b: both editor card template in index.html and createPrintCard in script.js put .shot-select-row before .text-action
    const templateStart = indexHtml.indexOf('<template id="shot-template">');
    assert.notEqual(templateStart, -1);
    const templateSlice = indexHtml.slice(templateStart);
    const idxSelectHtml = templateSlice.indexOf('shot-select-row');
    const idxActionHtml = templateSlice.indexOf('text-action');
    const idxDialogueHtml = templateSlice.indexOf('text-dialogue');
    assert.ok(idxSelectHtml > 0 && idxActionHtml > idxSelectHtml && idxDialogueHtml > idxActionHtml);

    const createPrintCardSrc = extractFunctionSource(scriptJs, 'createPrintCard');
    const pSelect = createPrintCardSrc.indexOf('createPrintShotSelectRow');
    const pAction = createPrintCardSrc.indexOf('.text-action');
    const pDialogue = createPrintCardSrc.indexOf('.text-dialogue');
    assert.ok(pSelect > 0 && pAction > pSelect && pDialogue > pAction);

    // #17: app-icon.svg has full-bleed background rect (1024x1024, no outer rx/ry rounded mask)
    assert.match(svg, /viewBox="0 0 1024 1024"/);
    assert.match(svg, /<rect\s+width="1024"\s+height="1024"\s+fill="url\(#bg\)"\s*\/>/);
});

// ============================================================================
// 12. #18 (bb5128a): Origin & proxy-host validation PBT (live HTTP) + auth.js 403 vs 401
// ============================================================================
test('#18 (bb5128a): live HTTP origin & proxy-host validation PBT and auth.js 403 vs 401 handling', async () => {
    const authJs = readProjectFile('public/js/auth.js');
    assert.match(authJs, /requestError\.status === 403[\s\S]*?请求被服务器拒绝（来源不被允许）/);

    const dir = makeTempDir();
    const dbPath = path.join(dir, 'storyboard.db');
    const adminHash = await hashPassword(ADMIN_PASS, FAST_PASSWORD_PARAMS);
    setupDatabase({ databasePath: dbPath, username: 'admin', displayName: 'Admin', passwordHash: adminHash });

    const application = createStoryboardApplication({
        databasePath: dbPath,
        publicDir: path.join(projectRoot, 'public'),
        publicOrigin: 'http://app.example:5199',
        allowedOrigins: ['http://app.example:5199'],
        passwordParams: FAST_PASSWORD_PARAMS
    });
    await new Promise((resolve) => application.server.listen(0, '127.0.0.1', resolve));
    const port = application.server.address().port;

    const sendRawLogin = (headers, bodyObj) => new Promise((resolve, reject) => {
        const payload = JSON.stringify(bodyObj);
        const req = http.request({
            hostname: '127.0.0.1',
            port,
            path: '/api/auth/login',
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
                ...headers
            }
        }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                resolve({
                    status: res.statusCode,
                    body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
                });
            });
        });
        req.on('error', reject);
        req.end(payload);
    });

    try {
        const originCaseArb = arb.record({
            hostSlug: arb.string({ minLength: 3, maxLength: 10, chars: 'abcdefghijklmnopqrstuvwxyz0123456789' }),
            evilSlug: arb.string({ minLength: 3, maxLength: 10, chars: 'abcdefghijklmnopqrstuvwxyz0123456789' }),
            port: arb.integer(3000, 9999),
            useForwardedHost: arb.boolean(),
            crossSiteHeader: arb.boolean()
        });

        await forAllAsync(originCaseArb, async (spec) => {
            // Untrusted cross-site Origin MUST be rejected with 403
            const evilOrigin = `https://evil-${spec.evilSlug}.invalid:${spec.port}`;
            const rejectedRes = await sendRawLogin({
                Origin: evilOrigin,
                ...(spec.crossSiteHeader ? { 'Sec-Fetch-Site': 'cross-site' } : {})
            }, { username: 'admin', password: 'wrong-password-here' });
            assert.equal(rejectedRes.status, 403);
            assert.ok(rejectedRes.body.code === 'origin_rejected' || rejectedRes.body.code === 'cross_site_rejected');

            // Sec-Fetch-Site: cross-site even with allowed Origin MUST be rejected with 403
            const crossSiteRes = await sendRawLogin({
                Origin: 'http://app.example:5199',
                'Sec-Fetch-Site': 'cross-site'
            }, { username: 'admin', password: 'wrong-password-here' });
            assert.equal(crossSiteRes.status, 403);
            assert.equal(crossSiteRes.body.code, 'cross_site_rejected');

            // Origin matching X-Forwarded-Host or Host MUST pass origin validation (200 on valid login, never 403)
            const proxyHost = `proxy-${spec.hostSlug}.lan:${spec.port}`;
            const proxyOrigin = `http://${proxyHost}`;
            const proxyRes = await sendRawLogin({
                Origin: proxyOrigin,
                'Sec-Fetch-Site': 'same-origin',
                ...(spec.useForwardedHost ? { 'X-Forwarded-Host': proxyHost } : { Host: proxyHost })
            }, { username: 'admin', password: ADMIN_PASS });
            assert.equal(proxyRes.status, 200);
        }, { runs: 10, seed: 0x18bb5 });
    } finally {
        await application.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

// ============================================================================
// 13. #19 (7138b68), #27 (74357dd), #29 (865ce0b): Ops/config contract
// ============================================================================
test('#19 (7138b68), #27 (74357dd), #29 (865ce0b): launch script checks LISTEN sockets (-nP -sTCP:LISTEN) & docker-compose configures STORYBOARD_ALLOWED_ORIGINS', () => {
    const launchCmd = readProjectFile('启动卡片分镜.command');
    assert.match(launchCmd, /lsof\s+[^\n]*-nP[^\n]*-sTCP:LISTEN/);

    const composeYml = readProjectFile('docker-compose.yml');
    assert.match(composeYml, /STORYBOARD_ALLOWED_ORIGINS:/);
    assert.match(composeYml, /STORYBOARD_PUBLIC_ORIGIN:/);
    assert.match(composeYml, /STORYBOARD_ALLOW_INSECURE_HTTP:/);
});

// ============================================================================
// 14. #20 (424e0c8) & #21 (1c6a8a9): SQLite WAL pragma & WAL-restore integrity PBT
// ============================================================================
test('#20 (424e0c8) & #21 (1c6a8a9): SQLite opens in WAL+FK mode and restoreDatabase purges -wal/-shm without stale replay PBT', async () => {
    const pwHash = await hashPassword(ADMIN_PASS, FAST_PASSWORD_PARAMS);
    const mutationArb = arb.record({
        projectName: arb.string({ minLength: 2, maxLength: 14, chars: 'abc123项目名称' }),
        mutatedName: arb.string({ minLength: 2, maxLength: 14, chars: 'xyz789篡改数据' }),
        imageBytes: arb.array(arb.integer(0, 255), { minLength: 16, maxLength: 64 }),
        extraBytes: arb.array(arb.integer(0, 255), { minLength: 16, maxLength: 64 })
    });

    await forAllAsync(mutationArb, async (spec) => {
        const dir = makeTempDir();
        const dbPath = path.join(dir, 'storyboard.db');
        try {
            setupDatabase({ databasePath: dbPath, username: 'admin', displayName: 'Admin', passwordHash: pwHash });

            let db = openDatabase(dbPath);
            assert.equal(String(db.prepare('PRAGMA journal_mode').get().journal_mode).toLowerCase(), 'wal');
            assert.equal(Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys), 1);

            const res = db.prepare("INSERT INTO projects (name, scene, aspect_ratio, shots_json) VALUES (?, 'S1', '16/9', '[]')").run(spec.projectName);
            const projectId = Number(res.lastInsertRowid);
            const adminId = Number(db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id);
            const now = Date.now();
            db.prepare("INSERT INTO project_members (project_id, user_id, role, created_by_user_id, created_at, updated_at) VALUES (?, ?, 'owner', ?, ?, ?)")
                .run(projectId, adminId, adminId, now, now);
            db.prepare("INSERT INTO project_images (project_id, image_id, mime_type, image_data) VALUES (?, 'img-base', 'image/png', ?)")
                .run(projectId, Buffer.from(spec.imageBytes));
            const backupFingerprint = collectDataFingerprint(db);
            db.close();

            const backup = createBackup(dbPath, SCHEMA_VERSION);
            assert.ok(backup && existsSync(backup.path));

            // Perform uncheckpointed WAL writes and capture active (-wal, -shm) state on disk
            const writer = openDatabase(dbPath);
            writer.exec('PRAGMA wal_autocheckpoint = 0');
            writer.prepare('UPDATE projects SET name = ? WHERE id = ?').run(spec.mutatedName, projectId);
            writer.prepare("INSERT INTO project_images (project_id, image_id, mime_type, image_data) VALUES (?, 'img-stale-wal', 'image/png', ?)")
                .run(projectId, Buffer.from(spec.extraBytes));
            assert.ok(existsSync(`${dbPath}-wal`) && statSync(`${dbPath}-wal`).size > 0);
            copyFileSync(dbPath, `${dbPath}.snap`);
            copyFileSync(`${dbPath}-wal`, `${dbPath}.snap-wal`);
            if (existsSync(`${dbPath}-shm`)) copyFileSync(`${dbPath}-shm`, `${dbPath}.snap-shm`);
            writer.close();

            // Put the active uncheckpointed files in place before restoreDatabase runs
            copyFileSync(`${dbPath}.snap`, dbPath);
            copyFileSync(`${dbPath}.snap-wal`, `${dbPath}-wal`);
            if (existsSync(`${dbPath}.snap-shm`)) copyFileSync(`${dbPath}.snap-shm`, `${dbPath}-shm`);

            restoreDatabase({ databasePath: dbPath, backupPath: backup.path });
            assert.equal(existsSync(`${dbPath}-wal`), false, '-wal must be removed during restore');
            assert.equal(existsSync(`${dbPath}-shm`), false, '-shm must be removed during restore');

            const reopened = openDatabase(dbPath);
            try {
                const restoredFingerprint = collectDataFingerprint(reopened);
                assert.deepEqual(restoredFingerprint, backupFingerprint);
            } finally {
                reopened.close();
            }
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }, { runs: 10, seed: 0x20424 });
});

// ============================================================================
// 15. #22 (f98b23f), #35f (2441a78), #23 (3d3e9f7): Overlay node exclusion + paginatePrintCards PBT
// ============================================================================
test('#22 (f98b23f), #35f (2441a78), #23 (3d3e9f7): overlay nodes excluded from grid queries & paginatePrintCards PBT', () => {
    const scriptJs = readProjectFile('public/script.js');

    // #22 & #35f: overlay nodes (.shot-group-frame-layer, .card-insert-layer, .scene-divider-trigger) excluded
    assert.match(scriptJs, /!child\.classList\.contains\(['"]shot-group-frame-layer['"]\)\s*&&\s*!child\.classList\.contains\(['"]card-insert-layer['"]\)/);
    assert.match(scriptJs, /!item\.classList\.contains\(['"]scene-divider-trigger['"]\)/);

    // #23: extract real paginatePrintCards from script.js and verify with PBT (including group sizes 1..25 > 10)
    const paginateSrc = extractFunctionSource(scriptJs, 'paginatePrintCards');
    const paginatePrintCards = new Function(`${paginateSrc}; return paginatePrintCards;`)();

    const cardsArb = arb.record({
        groups: arb.array(arb.integer(1, 25), { minLength: 0, maxLength: 6 }),
        cols: arb.integer(2, 6),
        rows: arb.integer(1, 4)
    });

    forAll(cardsArb, ({ groups, cols, rows }) => {
        const cards = [];
        groups.forEach((size, gIdx) => {
            for (let k = 0; k < size; k += 1) {
                cards.push({ id: `g${gIdx}-c${k}`, shotUnitId: `u-${gIdx}` });
            }
        });
        const capacity = cols * rows;
        const pages = paginatePrintCards(cards, cols, rows);

        if (cards.length === 0) {
            assert.deepEqual(pages, []);
            return;
        }
        assert.equal(pages.length, Math.ceil(cards.length / capacity));

        const flattened = [];
        pages.forEach((page, pageIdx) => {
            assert.ok(page.length >= 1 && page.length <= capacity, `Page ${pageIdx} out of bounds: ${page.length}`);
            page.forEach((entry, slotIdx) => {
                assert.equal(entry.slotIndex, slotIdx);
                flattened.push(entry.card);
            });
        });
        assert.deepEqual(flattened, cards);
    }, { runs: 100, seed: 0x233d3 });
});

// ============================================================================
// 16. #24 (b4faa1d), #25 (d923392), #26 (3263bac), #31 (701c643): Shot group frame geometry & ResizeObserver
// ============================================================================
test('#24 (b4faa1d), #25 (d923392), #26 (3263bac), #31 (701c643): fractional rect measurement, is-group-first order, 2*(R-1) wrap bands, ResizeObserver Set', () => {
    const scriptJs = readProjectFile('public/script.js');

    // #24: buildShotGroupRows uses getBoundingClientRect() (fractional coordinates, not offsetLeft/offsetWidth)
    const buildRowsSrc = extractFunctionSource(scriptJs, 'buildShotGroupRows');
    assert.match(buildRowsSrc, /card\.getBoundingClientRect\(\)/);
    assert.doesNotMatch(buildRowsSrc, /\boffsetLeft\b|\boffsetTop\b|\boffsetWidth\b|\boffsetHeight\b/);

    // #25: renderShotGroupFrames restores is-group-first BEFORE calling buildShotGroupRows
    const renderFramesSrc = extractFunctionSource(scriptJs, 'renderShotGroupFrames');
    const idxFirstClass = renderFramesSrc.indexOf("card.classList.toggle('is-group-first'");
    const idxBuildRows = renderFramesSrc.indexOf('buildShotGroupRows(');
    assert.ok(idxFirstClass !== -1 && idxBuildRows !== -1 && idxFirstClass < idxBuildRows);

    // #31: ResizeObserver tracks observed cards in shotGroupObservedCards Set and unobserves disconnected cards
    assert.match(scriptJs, /const shotGroupObservedCards = new Set\(\);/);
    assert.match(renderFramesSrc, /if\s*\(!card\.isConnected\)\s*\{\s*shotGroupResizeObserver\.unobserve\(card\);\s*shotGroupObservedCards\.delete\(card\);/);
    assert.match(renderFramesSrc, /if\s*\(!shotGroupObservedCards\.has\(card\)\)\s*\{\s*shotGroupObservedCards\.add\(card\);\s*shotGroupResizeObserver\.observe\(card\);/);

    // #26: extract real buildShotGroupWrapBands and verify PBT invariant: 2*(R-1) wrap bands for R >= 2 rows
    const wrapBandsSrc = extractFunctionSource(scriptJs, 'buildShotGroupWrapBands');
    const buildShotGroupWrapBands = new Function(`${wrapBandsSrc}; return buildShotGroupWrapBands;`)();

    const rowsArb = arb.record({
        rowCount: arb.integer(1, 6),
        gap: arb.float(8, 36),
        borderWidth: arb.constantFrom(1.5, 2)
    });

    forAll(rowsArb, ({ rowCount, gap, borderWidth }) => {
        const rows = Array.from({ length: rowCount }, (_, r) => ({
            top: r * 200.5,
            bottom: r * 200.5 + 180.25,
            entries: [
                { left: 10.5, right: 110.5 },
                { left: 110.5 + gap, right: 210.5 + gap }
            ]
        }));
        const bands = buildShotGroupWrapBands(rows, borderWidth);
        const expectedCount = rowCount >= 2 ? 2 * (rowCount - 1) : 0;
        assert.equal(bands.length, expectedCount);
        for (const band of bands) {
            assert.ok(band.right > band.left);
            assert.ok(band.bottom > band.top);
        }
    }, { runs: 80, seed: 0x26326 });
});

// ============================================================================
// 17. #28 (1b9a88b): Image recovery cache LRU PBT
// ============================================================================
test('#28 (1b9a88b): image recovery cache LRU enforces maxBytes, exact UTF-16 byte sum, get() recency refresh, rejects non-data:image/', () => {
    const MAX_BYTES = 1024 * 1024; // 1 MiB (minimum clamped capacity)
    const keys = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6'];

    const opArb = arb.oneOf(
        arb.record({ type: arb.constant('set'), key: arb.constantFrom(...keys), kb: arb.integer(120, 220), validImage: arb.boolean() }),
        arb.record({ type: arb.constant('get'), key: arb.constantFrom(...keys) }),
        arb.record({ type: arb.constant('delete'), key: arb.constantFrom(...keys) }),
        arb.constant({ type: 'clear' })
    );

    forAll(arb.array(opArb, { minLength: 10, maxLength: 35 }), (ops) => {
        const cache = createImageRecoveryCache({ maxBytes: MAX_BYTES });
        // Reference LRU model (Map preserves insertion order)
        const model = new Map();
        let seq = 0;

        for (const op of ops) {
            if (op.type === 'set') {
                seq += 1;
                if (!op.validImage) {
                    assert.equal(cache.set(op.key, `https://example.com/${op.key}.png`), false);
                    continue;
                }
                const payloadChars = Math.floor((op.kb * 1024) / 2);
                const prefix = 'data:image/jpeg;base64,';
                const dataUrl = `${prefix}${String(seq).padStart(4, '0')}${'A'.repeat(Math.max(1, payloadChars - prefix.length - 4))}`;
                const bytes = dataUrl.length * 2;
                assert.equal(cache.set(op.key, dataUrl), true);

                model.delete(op.key);
                model.set(op.key, { dataUrl, bytes });
                let total = [...model.values()].reduce((acc, item) => acc + item.bytes, 0);
                for (const [candidateKey, entry] of model) {
                    if (total <= MAX_BYTES) break;
                    if (candidateKey === op.key && model.size > 1) continue;
                    model.delete(candidateKey);
                    total -= entry.bytes;
                }
            } else if (op.type === 'get') {
                const got = cache.get(op.key);
                if (model.has(op.key)) {
                    const entry = model.get(op.key);
                    model.delete(op.key);
                    model.set(op.key, entry);
                    assert.equal(got, entry.dataUrl);
                } else {
                    assert.equal(got, '');
                }
            } else if (op.type === 'delete') {
                const deleted = cache.delete(op.key);
                assert.equal(deleted, model.delete(op.key));
            } else if (op.type === 'clear') {
                cache.clear();
                model.clear();
            }

            const stats = cache.stats();
            const expectedBytes = [...model.values()].reduce((acc, item) => acc + item.bytes, 0);
            assert.ok(stats.totalBytes <= stats.maxBytes);
            assert.equal(stats.totalBytes, expectedBytes);
            assert.equal(stats.count, model.size);
            for (const key of keys) {
                assert.equal(cache.has(key), model.has(key));
            }
        }
    }, { runs: 60, seed: 0x281b9 });
});

// ============================================================================
// 18. #30 (018a015), #32 (6d74f04), #33 (354c8eb), #34 (40e95f0), #36 (0994c31), #37 (6bbeb39/884a93a)
// ============================================================================
test('#30 (018a015), #32 (6d74f04), #33 (354c8eb), #34 (40e95f0), #36 (0994c31), #37 (6bbeb39): mobile/UI/collab ordering contracts', () => {
    const scriptJs = readProjectFile('public/script.js');
    const css = stripCssComments(readProjectFile('public/style.css'));

    // #30: mobile view hides access-role stripe, preserves disabled time opacity, renders .shot-mobile-params & 总时长 fallback
    const darkStart = css.indexOf('@media screen and (prefers-color-scheme: dark)');
    const mobileStart = css.indexOf('@media screen and (max-width: 768px)', darkStart);
    const printStart = css.lastIndexOf('@media print {');
    const mobileCss = css.slice(mobileStart, printStart);
    assert.match(mobileCss, /\.project-header\[data-access-role\]::before\s*\{\s*display:\s*none\s*!important;\s*\}/);
    assert.match(mobileCss, /\.shot-time-input:disabled\s*\{[^}]*opacity:\s*1;[^}]*-webkit-text-fill-color:\s*currentColor;/s);

    const syncMobileBarSrc = extractFunctionSource(scriptJs, 'syncMobileProjectBar');
    const idxJump = syncMobileBarSrc.indexOf('syncMobileSceneJump()');
    const idxHiddenCheck = syncMobileBarSrc.indexOf('mobileSceneJumpBtn.hidden');
    assert.ok(idxJump !== -1 && idxHiddenCheck !== -1 && idxJump < idxHiddenCheck, 'syncMobileSceneJump must run before reading hidden');
    assert.match(syncMobileBarSrc, /hasScenePill\s*\?\s*`· \$\{value\}`\s*:\s*`总时长 \$\{value\}`/);
    assert.match(scriptJs, /shot-mobile-params/);

    // #32: is-mobile-search-open cleared on desktop return
    assert.match(scriptJs, /if\s*\(!isMobileView\)\s*\{[^}]*homeHeader\?\.classList\.remove\(['"]is-mobile-search-open['"]\)/s);

    // #33: isModalElementVisible checks computed style (display/visibility), not bare existence, and covers lightbox & alertdialog
    const modalVisibleSrc = extractFunctionSource(scriptJs, 'isModalElementVisible');
    assert.match(modalVisibleSrc, /window\.getComputedStyle\(node\)/);
    assert.match(modalVisibleSrc, /style\.display === 'none' \|\| style\.visibility === 'hidden'/);
    const hasOpenModalSrc = extractFunctionSource(scriptJs, 'hasOpenModalDialog');
    assert.match(hasOpenModalSrc, /shotLightbox\.classList\.contains\(['"]is-open['"]\)/);
    assert.match(hasOpenModalSrc, /\[role="alertdialog"\]\[aria-modal="true"\]/);

    // #34 & #36: compact pill rules & avatar stack :first-child zeros margin-left
    assert.match(css, /\.edit-lock-banner\.is-compact-pill\b/);
    assert.match(css, /\.edit-lock-avatar-stack\s+\.user-avatar\.edit-lock-stack-avatar:first-child\s*\{\s*margin-left:\s*0;\s*\}/);
    assert.match(css, /\.edit-lock-banner\.is-compact-pill\s+\.edit-lock-avatar-stack\s+\.user-avatar\.edit-lock-stack-avatar:first-child\s*\{\s*margin-left:\s*0;\s*\}/);

    // #37: buildMultiCollabBanner uses orderedMembers (self-first stable ordering) + PBT on extracted orderCollaboratorsWithSelfFirst
    const multiCollabSrc = extractFunctionSource(scriptJs, 'buildMultiCollabBanner');
    assert.match(multiCollabSrc, /const orderedMembers = orderCollaboratorsWithSelfFirst\(members\);/);
    assert.match(multiCollabSrc, /orderedMembers\.slice\(0,\s*3\)/);
    assert.match(multiCollabSrc, /createCollabPopover\(orderedMembers\)/);

    const orderFnSrc = extractFunctionSource(scriptJs, 'orderCollaboratorsWithSelfFirst');
    const makeOrderFn = (selfId) => new Function('accessContext', `${orderFnSrc}; return orderCollaboratorsWithSelfFirst;`)({ user: { id: selfId } });
    forAll(
        arb.record({
            selfId: arb.integer(1, 5),
            memberIds: arb.uniqueArray(arb.integer(1, 10), { minLength: 2, maxLength: 8 })
        }),
        ({ selfId, memberIds }) => {
            const members = memberIds.map((id) => ({ userId: id, username: `u${id}` }));
            const ordered = makeOrderFn(selfId)(members);
            assert.equal(ordered.length, members.length);
            if (memberIds.includes(selfId)) {
                assert.equal(ordered[0].userId, selfId);
            }
            const othersOriginal = memberIds.filter((id) => id !== selfId);
            const othersOrdered = ordered.map((m) => m.userId).filter((id) => id !== selfId);
            assert.deepEqual(othersOrdered, othersOriginal);
        },
        { runs: 60, seed: 0x376bb }
    );
});

// ============================================================================
// 19. #35a-e (2441a78): Collab & personal undo isolation PBT + diff ops + script.js guards
// ============================================================================
test('#35a-e (2441a78): personal undo/redo isolates local card edits across remote syncs, diff ops avoid fake reorders/url swaps, script.js guards', () => {
    const scriptJs = readProjectFile('public/script.js');

    // #35c-e: script.js structural guards
    const serializeSrc = extractFunctionSource(scriptJs, 'serializeCard');
    assert.match(serializeSrc, /preview\?\.getAttribute\(['"]src['"]\)/);
    const buildSnapSrc = extractFunctionSource(scriptJs, 'buildStateSnapshot');
    assert.match(buildSnapSrc, /scene:\s*currentProject\?\.scene\s*\?\?\s*lastSyncedSnapshot\?\.scene\s*\?\?\s*''/);
    assert.doesNotMatch(buildSnapSrc, /sceneInput\.value/);
    assert.match(scriptJs, /const runnableOps = \[\];[\s\S]*?const blockedOps = \[\];/);

    // #35a: PBT over interleaved local edits on L and remote syncRemoteBase updates on disjoint R
    const scenarioArb = arb.record({
        localCount: arb.integer(1, 3),
        remoteCount: arb.integer(1, 3),
        steps: arb.array(arb.record({
            localIdx: arb.integer(0, 2),
            remoteIdx: arb.integer(0, 2),
            doRemoteSync: arb.boolean(),
            useMergeWindow: arb.boolean(),
            text: arb.string({ minLength: 1, maxLength: 8 })
        }), { minLength: 2, maxLength: 6 })
    });

    forAll(scenarioArb, ({ localCount, remoteCount, steps }) => {
        let clock = 1000;
        const history = createProjectHistory({ maxDepth: 40, mergeWindowMs: 650, now: () => clock });
        const localIds = Array.from({ length: localCount }, (_, i) => `L${i}`);
        const remoteIds = Array.from({ length: remoteCount }, (_, i) => `R${i}`);
        const localSet = new Set(localIds);
        const remoteSet = new Set(remoteIds);

        let current = makeSnapshot('Collab', [
            ...localIds.map((id) => makeCard(id, `u-${id}`, { action: 'init' })),
            ...remoteIds.map((id) => makeCard(id, `u-${id}`, { action: 'remote-init' }))
        ]);
        history.reset(current);

        for (let s = 0; s < steps.length; s += 1) {
            const step = steps[s];
            const li = step.localIdx % localCount;
            const nextLocal = JSON.parse(JSON.stringify(current));
            nextLocal.shots[li].action = `L-${s}-${step.text}`;
            clock += step.useMergeWindow ? 100 : 1000;
            const recorded = history.record(nextLocal, {
                label: '编辑本地卡',
                view: 'editor',
                mergeKey: step.useMergeWindow ? `card:${localIds[li]}:action` : undefined,
                immediate: !step.useMergeWindow
            });
            if (recorded) current = nextLocal;

            if (step.doRemoteSync) {
                const ri = localCount + (step.remoteIdx % remoteCount);
                const remoteSnap = JSON.parse(JSON.stringify(current));
                remoteSnap.shots[ri].action = `R-${s}-${step.text}`;
                history.syncRemoteBase(remoteSnap);
                current = remoteSnap;

                // After syncRemoteBase, next edit with same mergeKey must NOT merge across remote sync!
                const pastBefore = history.getState('editor').pastLength;
                const postRemote = JSON.parse(JSON.stringify(current));
                postRemote.shots[li].action = `L-post-${s}-${step.text}`;
                clock += 50;
                history.record(postRemote, {
                    label: '远端后编辑',
                    view: 'editor',
                    mergeKey: `card:${localIds[li]}:action`,
                    immediate: false
                });
                assert.equal(history.getState('editor').pastLength, pastBefore + 1);
                current = postRemote;
            }
        }

        // Unwind all undo steps & verify NO undo delta ever touches R
        let undoCount = 0;
        while (history.canUndo('editor')) {
            const preview = history.peekUndo('editor');
            const ops = computeProjectDiffOps(preview.previousSnapshot, preview.snapshot);
            for (const op of ops) {
                if (op.type === 'upsert-item') {
                    assert.ok(localSet.has(op.item.cardId));
                    assert.equal(remoteSet.has(op.item.cardId), false);
                }
                assert.notEqual(op.type, 'reorder-items');
            }
            const undone = history.undo('editor');
            assert.ok(undone);
            undoCount += 1;
        }
        assert.ok(undoCount >= 1);

        // Redo all steps & verify NO redo delta ever touches R
        while (history.canRedo('editor')) {
            const preview = history.peekRedo('editor');
            const ops = computeProjectDiffOps(preview.previousSnapshot, preview.snapshot);
            for (const op of ops) {
                if (op.type === 'upsert-item') {
                    assert.ok(localSet.has(op.item.cardId));
                    assert.equal(remoteSet.has(op.item.cardId), false);
                }
            }
            assert.ok(history.redo('editor'));
        }
    }, { runs: 60, seed: 0x35244 });

    // #35b: computeProjectDiffOps never emits reorder-items for pure insertions/deletions and ignores same-imageId non-data URL swaps
    forAll(
        arb.record({
            baseCount: arb.integer(2, 6),
            insertAt: arb.integer(0, 6),
            deleteIdx: arb.integer(0, 5),
            urlSuffix: arb.string({ minLength: 2, maxLength: 8, chars: 'abcdef012345' })
        }),
        ({ baseCount, insertAt, deleteIdx, urlSuffix }) => {
            const baseCards = Array.from({ length: baseCount }, (_, i) => makeCard(`c${i}`, `u${i}`, {
                imageId: `img-${i}`,
                imageSrc: `http://a.test/${i}.jpg`,
                hasImage: true
            }));
            const base = makeSnapshot('P', baseCards);

            // Same-imageId non-data: URL swap -> zero ops
            const urlSwapped = makeSnapshot('P', baseCards.map((c, i) => ({
                ...c,
                imageSrc: `http://cdn.test/${urlSuffix}/${i}.jpg`
            })));
            assert.deepEqual(computeProjectDiffOps(base, urlSwapped), []);

            // Pure insertion -> no reorder-items
            const pos = insertAt % (baseCount + 1);
            const inserted = [...baseCards.slice(0, pos), makeCard('cNew', 'uNew'), ...baseCards.slice(pos)];
            const insertOps = computeProjectDiffOps(base, makeSnapshot('P', inserted));
            assert.equal(insertOps.some((o) => o.type === 'reorder-items'), false);
            assert.equal(insertOps.filter((o) => o.type === 'upsert-item').length, 1);

            // Pure deletion -> no reorder-items
            const delPos = deleteIdx % baseCount;
            const deleted = baseCards.filter((_, i) => i !== delPos);
            const deleteOps = computeProjectDiffOps(base, makeSnapshot('P', deleted));
            assert.equal(deleteOps.some((o) => o.type === 'reorder-items'), false);
            assert.equal(deleteOps.filter((o) => o.type === 'delete-items').length, 1);
        },
        { runs: 80, seed: 0x35b24 }
    );
});

// ============================================================================
// 20. #38a-b (884a93a): Safari PDF freeze guards + FULL schema migration matrix (v0..v9 -> v10)
// ============================================================================
test('#38a-b (884a93a): Safari PDF freeze guards (beforeprint, pauseStream/resumeStream, computeUploadImageSize)', () => {
    const scriptJs = readProjectFile('public/script.js');

    // beforeprint ignores printing-rundown
    assert.match(
        scriptJs,
        /window\.addEventListener\('beforeprint',\s*\(\)\s*=>\s*\{[\s\S]*?if\s*\(document\.body\.classList\.contains\(['"]printing-rundown['"]\)\)\s*return;/
    );

    // collabClient.pauseStream / resumeStream closes EventSource without clearing projectId or releasing held locks
    const prevEventSource = globalThis.EventSource;
    const opened = [];
    let closedCount = 0;
    const deleteCalls = [];
    globalThis.EventSource = class MockEventSource {
        constructor(url) {
            this.url = url;
            this.listeners = new Map();
            opened.push(this);
        }
        addEventListener(name, fn) {
            this.listeners.set(name, fn);
        }
        close() {
            closedCount += 1;
        }
    };

    try {
        const client = createCollabClient({
            clientId: 'tab-1',
            apiRequest: async (url, opts) => {
                if (opts?.method === 'DELETE') deleteCalls.push(url);
                return { ok: true, lock: { itemKey: 'card:c1', isMine: true } };
            }
        });
        client.connect(42);
        assert.equal(opened.length, 1);
        // Simulate receiving init with a held lock
        opened[0].listeners.get('init')?.({
            data: JSON.stringify({
                version: 1,
                collaborators: [],
                itemLocks: [{ itemKey: 'card:c1', clientId: 'tab-1' }]
            })
        });
        assert.deepEqual(client.getHeldLocks(), ['card:c1']);

        client.pauseStream();
        assert.equal(closedCount, 1);
        assert.deepEqual(client.getHeldLocks(), ['card:c1'], 'pauseStream must NOT release held locks');
        assert.equal(deleteCalls.length, 0);

        client.resumeStream();
        assert.equal(opened.length, 2);
        assert.match(opened[1].url, /\/api\/projects\/42\/events/);

        client.disconnect();
    } finally {
        if (prevEventSource === undefined) delete globalThis.EventSource;
        else globalThis.EventSource = prevEventSource;
    }

    // computeUploadImageSize PBT: longest edge <= 640 and both dimensions >= 1
    forAll(
        arb.record({
            width: arb.oneOf(arb.integer(1, 5000), arb.constant(0), arb.constant(-10)),
            height: arb.oneOf(arb.integer(1, 5000), arb.constant(0), arb.constant(-5))
        }),
        ({ width, height }) => {
            const sized = computeUploadImageSize(width, height);
            assert.ok(sized.width >= 1 && sized.height >= 1);
            assert.ok(Math.max(sized.width, sized.height) <= 640);
        },
        { runs: 80, seed: 0x38640 }
    );
});

test('#38a-b & historical schema matrix: v0, v1, v2, v3, v4, v5, v6, v7, v8, v9 -> v10 clean migration with empty FK check and zero image drift', async () => {
    const pwHash = await hashPassword(ADMIN_PASS, FAST_PASSWORD_PARAMS);
    const sampleImage = Buffer.from('PNG-BYTES-EXACT-PRESERVATION-CHECK-0123456789');
    const sampleRundown = JSON.stringify({
        version: 1,
        days: [{ id: 'd1', date: '2026-12-01', items: [{ id: 'i1', type: 'shot', shotUnitId: 'u-keep', startTime: '09:00', endTime: '10:00' }] }]
    });

    const versions = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    assert.equal(normalizeProjectId('10'), 10);

    for (const sourceVersion of versions) {
        const dir = makeTempDir(`card-storyboard-mig-v${sourceVersion}-`);
        const dbPath = path.join(dir, 'storyboard.db');
        try {
            if (sourceVersion === 0) {
                const db = openDatabase(dbPath);
                createLegacyTables(db);
                db.prepare("INSERT INTO projects (id, name, scene, aspect_ratio, shots_json, updated_at) VALUES (1, 'v0 proj', 'S1', '16/9', ?, '2026-01-01 00:00:00')")
                    .run(JSON.stringify([{ headerColor: '#64748b', action: 'legacy' }]));
                db.prepare("INSERT INTO project_images (project_id, image_id, mime_type, image_data, updated_at) VALUES (1, 'img-0', 'image/png', ?, '2026-01-01 00:00:00')")
                    .run(sampleImage);
                db.exec('PRAGMA user_version = 0');
                const beforeFp = collectDataFingerprint(db);
                db.close();

                setupDatabase({ databasePath: dbPath, username: 'admin', displayName: 'Admin', passwordHash: pwHash });

                const afterDb = openDatabase(dbPath);
                assert.equal(getSchemaVersion(afterDb), SCHEMA_VERSION);
                assertCurrentSchema(afterDb);
                assert.deepEqual(afterDb.prepare('PRAGMA foreign_key_check').all(), []);
                const afterFp = collectDataFingerprint(afterDb);
                assert.equal(afterFp.imageCount, beforeFp.imageCount);
                assert.equal(afterFp.imageHash, beforeFp.imageHash);
                afterDb.close();
                continue;
            }

            // Initialize v10 then cleanly downgrade schema + data to target sourceVersion
            setupDatabase({ databasePath: dbPath, username: 'admin', displayName: 'Admin', passwordHash: pwHash });
            const db = openDatabase(dbPath);
            const adminId = Number(db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id);
            const now = Date.now();

            let shots;
            if (sourceVersion <= 2) {
                shots = [{ headerColor: '#64748b', vfx: false, move: 'Static固定', action: 'color-mig' }];
            } else if (sourceVersion <= 7) {
                shots = [
                    { shotUnitId: 'u-keep', groupId: 'g-1', action: 'one' },
                    { shotUnitId: 'u-keep', groupId: 'g-1', action: 'two' },
                    { type: 'scene-divider', label: 'Scene 2' },
                    { action: 'three' }
                ];
            } else {
                // v8 & v9: shotUnitId-only (no groupId, no cardId)
                shots = [
                    { shotUnitId: 'u-keep', action: 'v8-9 one' },
                    { shotUnitId: 'u-keep', action: 'v8-9 two' },
                    { type: 'scene-divider', label: 'Scene 2' },
                    { shotUnitId: 'u-solo', action: 'v8-9 three' }
                ];
            }

            const pRes = db.prepare("INSERT INTO projects (name, scene, aspect_ratio, shots_json, rundown_json, updated_at, version) VALUES (?, 'S1', '16/9', ?, ?, '2026-01-01 00:00:00', 1)")
                .run(`v${sourceVersion} proj`, JSON.stringify(shots), sourceVersion >= 6 ? sampleRundown : JSON.stringify({ version: 1, days: [] }));
            const projectId = Number(pRes.lastInsertRowid);
            db.prepare("INSERT INTO project_members (project_id, user_id, role, created_by_user_id, created_at, updated_at) VALUES (?, ?, 'owner', ?, ?, ?)")
                .run(projectId, adminId, adminId, now, now);
            db.prepare("INSERT INTO project_images (project_id, image_id, mime_type, image_data, updated_at) VALUES (?, 'img-1', 'image/png', ?, '2026-01-01 00:00:00')")
                .run(projectId, sampleImage);

            if (sourceVersion <= 1) {
                db.prepare('INSERT INTO project_share_links (project_id, token_hash, created_by_user_id, created_at, expires_at, display_number, reusable_token) VALUES (?, ?, ?, ?, ?, 1, ?)')
                    .run(projectId, tokenHash('legacy-share-v1'), adminId, now, now + 60_000, 'reusable-tok-1');
            }

            // Downgrade steps from v10 down to sourceVersion
            db.exec('DROP TABLE project_item_locks');
            if (sourceVersion <= 8) {
                db.exec(`
                    ALTER TABLE users DROP COLUMN avatar_mime;
                    ALTER TABLE users DROP COLUMN avatar_data;
                    ALTER TABLE users DROP COLUMN avatar_updated_at;
                `);
            }
            if (sourceVersion <= 5) {
                db.exec('ALTER TABLE projects DROP COLUMN rundown_json');
            }
            if (sourceVersion <= 4) {
                db.exec(`
                    DROP TABLE project_presence;
                    CREATE TABLE project_presence (
                        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        session_id INTEGER NOT NULL REFERENCES user_sessions(id) ON DELETE CASCADE,
                        heartbeat_at INTEGER NOT NULL,
                        expires_at INTEGER NOT NULL,
                        PRIMARY KEY (project_id, session_id)
                    );
                    CREATE INDEX project_presence_user_idx ON project_presence(user_id, project_id);
                    CREATE INDEX project_presence_expiry_idx ON project_presence(expires_at);
                `);
            }
            if (sourceVersion <= 3) {
                db.exec('DROP TABLE project_presence');
            }
            if (sourceVersion <= 1) {
                db.exec(`
                    DROP INDEX project_share_links_display_number_idx;
                    DROP INDEX project_share_links_reusable_token_idx;
                    ALTER TABLE project_share_links DROP COLUMN reusable_token;
                    ALTER TABLE project_share_links DROP COLUMN display_number;
                `);
            }

            db.prepare('DELETE FROM schema_migrations WHERE version > ?').run(sourceVersion);
            db.exec(`PRAGMA user_version = ${sourceVersion}`);
            const beforeFp = collectDataFingerprint(db);
            db.close();

            const result = migrateDatabase(dbPath);
            assert.equal(result.migrated, true);

            const afterDb = openDatabase(dbPath);
            assert.equal(getSchemaVersion(afterDb), SCHEMA_VERSION);
            assertCurrentSchema(afterDb);
            assert.deepEqual(afterDb.prepare('PRAGMA foreign_key_check').all(), []);

            const afterFp = collectDataFingerprint(afterDb);
            assert.equal(afterFp.imageCount, beforeFp.imageCount);
            assert.equal(afterFp.imageHash, beforeFp.imageHash);

            // Verify v10 structures exist and migrated shots have valid unique cardIds & no groupId
            const hasLocksTable = afterDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_item_locks'").get();
            assert.ok(hasLocksTable, `v${sourceVersion}->v10 must create project_item_locks`);
            const avatarCol = afterDb.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'avatar_mime');
            assert.ok(avatarCol, `v${sourceVersion}->v10 must include user avatar columns`);

            const migratedShots = JSON.parse(afterDb.prepare('SELECT shots_json FROM projects WHERE id = ?').get(projectId).shots_json);
            const cardIds = migratedShots.map((s) => s.cardId);
            assert.ok(cardIds.every((id) => typeof id === 'string' && STABLE_ID_RE.test(id)));
            assert.equal(new Set(cardIds).size, migratedShots.length);
            assert.ok(migratedShots.every((s) => !Object.prototype.hasOwnProperty.call(s, 'groupId')));
            if (sourceVersion <= 2) {
                assert.equal(migratedShots[0].headerColor, '#fffdf8');
            }
            afterDb.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
});
