const crypto = require('node:crypto');
const { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA_VERSION = 10;
const MIGRATIONS = Object.freeze({
  1: 'accounts-sharing-and-edit-locks', 2: 'project-scoped-reusable-share-links',
  3: 'writing-area-default-scene-header-colors', 4: 'project-presence-heartbeats',
  5: 'project-presence-per-browser-tab', 6: 'project-rundown-and-logical-shot-ids',
  7: 'logical-shot-unit-group-consistency', 8: 'shot-unit-id-only-groups',
  9: 'user-avatars', 10: 'collaborative-card-ids-and-locks'
});
const MIGRATION_NAME = MIGRATIONS[SCHEMA_VERSION];
const MIGRATION_CHECKSUM = crypto.createHash('sha256').update(MIGRATION_NAME).digest('hex');
const LEGACY_DEFAULT_SCENE_HEADER_COLOR = '#64748b';
const DEFAULT_SCENE_HEADER_COLOR = '#fffdf8';
const EMPTY_RUNDOWN_JSON = JSON.stringify({ version: 1, days: [] });
const STABLE_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

const isShotObject = (shot) => Boolean(shot && typeof shot === 'object' && !Array.isArray(shot));
const isShotCard = (shot) => isShotObject(shot) && shot.type !== 'scene-divider';
const migrationChecksum = (v) => crypto.createHash('sha256').update(MIGRATIONS[v]).digest('hex');
const getSchemaVersion = (db) => Number(db.prepare('PRAGMA user_version').get().user_version || 0);
const hasColumn = (db, table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === col);
const normalizeLogicalShotUnitId = (v) => (typeof v === 'string' && STABLE_ID_PATTERN.test(v.trim()) ? v.trim() : '');
const normalizeLogicalShotGroupId = (v) => (typeof v === 'string' ? v.trim() : '');
const parseShotsArray = (json) => { try { const p = JSON.parse(json || '[]'); return Array.isArray(p) ? p : null; } catch { return null; } };
const fail = (msg) => { throw new Error(msg); };

function openDatabase(databasePath) {
  mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
  return db;
}

function createLegacyTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL DEFAULT '未命名项目', scene TEXT NOT NULL DEFAULT '', aspect_ratio TEXT NOT NULL DEFAULT '16/9', shots_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime')));
    CREATE TABLE IF NOT EXISTS project_images (project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, image_id TEXT NOT NULL, mime_type TEXT NOT NULL, image_data BLOB NOT NULL, updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime')), PRIMARY KEY (project_id, image_id));
    CREATE INDEX IF NOT EXISTS project_images_project_id_idx ON project_images(project_id);
  `);
}

function collectProjectRows(db) {
  const rundownCol = hasColumn(db, 'projects', 'rundown_json') ? ', rundown_json' : '';
  return db.prepare(`SELECT id, name, scene, aspect_ratio, shots_json, updated_at${rundownCol} FROM projects ORDER BY id`).all();
}

function collectDataFingerprint(db) {
  const projectHash = crypto.createHash('sha256');
  const imageHash = crypto.createHash('sha256');
  const projects = collectProjectRows(db);
  const images = db.prepare('SELECT project_id, image_id, mime_type, image_data, updated_at FROM project_images ORDER BY project_id, image_id').all();
  for (const row of projects) projectHash.update(JSON.stringify(row));
  for (const row of images) {
    imageHash.update(`${row.project_id}\0${row.image_id}\0${row.mime_type}\0${row.updated_at}\0`);
    imageHash.update(Buffer.from(row.image_data));
  }
  return { projectCount: projects.length, imageCount: images.length, projectHash: projectHash.digest('hex'), imageHash: imageHash.digest('hex') };
}

function createBackup(databasePath, sourceVersion) {
  if (!existsSync(databasePath) || statSync(databasePath).size === 0) return null;
  const backupDir = path.join(path.dirname(databasePath), 'backups');
  mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `storyboard-v${sourceVersion}-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  const sourceDb = new DatabaseSync(databasePath);
  sourceDb.exec(`VACUUM INTO '${backupPath.replaceAll("'", "''")}'`);
  sourceDb.close();
  const digest = crypto.createHash('sha256').update(readFileSync(backupPath)).digest('hex');
  writeFileSync(`${backupPath}.sha256`, `${digest}  ${path.basename(backupPath)}\n`, { flag: 'wx' });
  return { path: backupPath, sha256: digest };
}

function createVersionOneSchema(db) {
  if (!hasColumn(db, 'projects', 'version')) db.exec('ALTER TABLE projects ADD COLUMN version INTEGER NOT NULL DEFAULT 1');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, password_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)), is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)), must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1)), session_version INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, password_changed_at INTEGER NOT NULL, last_login_at INTEGER);
    CREATE TABLE user_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, token_hash BLOB NOT NULL UNIQUE, csrf_token_hash BLOB NOT NULL, session_version INTEGER NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, idle_expires_at INTEGER NOT NULL, absolute_expires_at INTEGER NOT NULL, revoked_at INTEGER, user_agent_hash TEXT NOT NULL DEFAULT '');
    CREATE INDEX user_sessions_user_idx ON user_sessions(user_id);
    CREATE TABLE project_members (project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT, role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')), created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (project_id, user_id));
    CREATE UNIQUE INDEX project_one_owner_idx ON project_members(project_id) WHERE role = 'owner';
    CREATE INDEX project_members_user_idx ON project_members(user_id, project_id);
    CREATE TABLE project_share_links (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, token_hash BLOB NOT NULL UNIQUE, label TEXT NOT NULL DEFAULT '', created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at INTEGER NOT NULL, expires_at INTEGER, revoked_at INTEGER, last_used_at INTEGER);
    CREATE INDEX project_share_links_project_idx ON project_share_links(project_id);
    CREATE TABLE project_edit_locks (project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, session_id INTEGER NOT NULL REFERENCES user_sessions(id) ON DELETE CASCADE, lease_token_hash BLOB NOT NULL, acquired_at INTEGER NOT NULL, heartbeat_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE security_audit_events (id INTEGER PRIMARY KEY AUTOINCREMENT, event_type TEXT NOT NULL, actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, target_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL, share_link_id INTEGER REFERENCES project_share_links(id) ON DELETE SET NULL, metadata_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL);
    CREATE INDEX security_audit_created_idx ON security_audit_events(created_at);
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL);
  `);
}

function normalizeSceneHeaderColors(shots) {
  let changed = false;
  const next = shots.map((shot) => {
    if (!isShotObject(shot)) return shot;
    const color = typeof shot.headerColor === 'string' ? shot.headerColor.trim().toLowerCase() : '';
    if (color !== LEGACY_DEFAULT_SCENE_HEADER_COLOR) return shot;
    changed = true;
    return { ...shot, headerColor: DEFAULT_SCENE_HEADER_COLOR };
  });
  return changed ? next : null;
}

function migrateSceneHeaderColors(shotsJson) {
  const shots = parseShotsArray(shotsJson);
  const next = shots ? normalizeSceneHeaderColors(shots) : null;
  return next ? JSON.stringify(next) : null;
}

function collectRundownShotUnitIds(value) {
  let rundown = value;
  if (typeof value === 'string') { try { rundown = JSON.parse(value || '{}'); } catch { return new Set(); } }
  if (!isShotObject(rundown)) return new Set();
  const ids = new Set();
  for (const day of Array.isArray(rundown.days) ? rundown.days : []) {
    for (const item of Array.isArray(day?.items) ? day.items : []) {
      if (item?.type === 'shot') { const uid = normalizeLogicalShotUnitId(item.shotUnitId); if (uid) ids.add(uid); }
    }
  }
  return ids;
}

function normalizeSingleIdShotUnits(shots, { preferredUnitIds = new Set(), enforceStructure = true, preserveGroupId = false } = {}) {
  const source = Array.isArray(shots) ? shots : [];
  if (!preserveGroupId) {
    let clean = true, sIdx = 0, pos = 0;
    const seen = enforceStructure ? new Map() : null;
    for (let i = 0; i < source.length; i += 1) {
      const shot = source[i];
      if (!isShotObject(shot)) continue;
      if (Object.prototype.hasOwnProperty.call(shot, 'groupId')) { clean = false; break; }
      if (shot.type === 'scene-divider') { sIdx += 1; pos = 0; continue; }
      const uid = shot.shotUnitId;
      if (typeof uid !== 'string' || !STABLE_ID_PATTERN.test(uid)) { clean = false; break; }
      if (seen) {
        const prev = seen.get(uid);
        if (prev && (prev.sIdx !== sIdx || prev.pos !== pos - 1)) { clean = false; break; }
        seen.set(uid, { sIdx, pos });
      }
      pos += 1;
    }
    if (clean) return { shots: source.slice(), changed: false };
  }

  const preferred = new Set([...(preferredUnitIds instanceof Set ? preferredUnitIds : [])].map(normalizeLogicalShotUnitId).filter(Boolean));
  const owners = new Map();
  const classify = (shot, idx) => {
    const legacyGroup = normalizeLogicalShotGroupId(shot.groupId);
    if (preserveGroupId) return { key: legacyGroup ? `group:${legacyGroup}` : `card:${idx}`, isGroup: Boolean(legacyGroup) };
    const hasGroup = Object.prototype.hasOwnProperty.call(shot, 'groupId');
    const savedId = normalizeLogicalShotUnitId(shot.shotUnitId);
    return {
      key: hasGroup ? (legacyGroup ? `legacy-group:${legacyGroup}` : `legacy-card:${idx}`) : (savedId ? `unit:${savedId}` : `card:${idx}`),
      isGroup: Boolean(hasGroup && legacyGroup)
    };
  };
  source.forEach((shot, idx) => {
    if (!isShotCard(shot)) return;
    const { key, isGroup } = classify(shot, idx);
    if (!owners.has(key)) owners.set(key, { cards: [], isGroup });
    owners.get(key).cards.push(normalizeLogicalShotUnitId(shot.shotUnitId));
  });

  const usedUnitIds = new Set();
  const createUniqueUnitId = () => {
    let id = crypto.randomUUID();
    while (usedUnitIds.has(id)) id = crypto.randomUUID();
    usedUnitIds.add(id);
    return id;
  };
  const unitIdByOwner = new Map();
  for (const wantGroup of [true, false]) {
    for (const [key, owner] of owners) {
      if ((owner.isGroup || owner.cards.length > 1) !== wantGroup) continue;
      const cands = owner.cards.filter(Boolean);
      const chosen = cands.find((c) => preferred.has(c) && !usedUnitIds.has(c)) || cands.find((c) => !usedUnitIds.has(c)) || createUniqueUnitId();
      usedUnitIds.add(chosen); unitIdByOwner.set(key, chosen);
    }
  }

  let changed = false;
  const normalizedShots = source.map((shot, idx) => {
    if (!isShotObject(shot)) return shot;
    const hasGroup = Object.prototype.hasOwnProperty.call(shot, 'groupId');
    if (shot.type === 'scene-divider') {
      if (preserveGroupId || !hasGroup) return shot;
      const next = { ...shot }; delete next.groupId; changed = true; return next;
    }
    const shotUnitId = unitIdByOwner.get(classify(shot, idx).key);
    if ((preserveGroupId || !hasGroup) && shot.shotUnitId === shotUnitId) return shot;
    const next = { ...shot, shotUnitId };
    if (!preserveGroupId) delete next.groupId;
    changed = true; return next;
  });

  if (enforceStructure && !preserveGroupId) {
    const cardsByUnitId = new Map();
    let sIdx = 0, p = 0;
    normalizedShots.forEach((shot, shotIndex) => {
      if (!isShotObject(shot)) return;
      if (shot.type === 'scene-divider') { sIdx += 1; p = 0; return; }
      const uid = normalizeLogicalShotUnitId(shot.shotUnitId);
      if (!cardsByUnitId.has(uid)) cardsByUnitId.set(uid, []);
      cardsByUnitId.get(uid).push({ shotIndex, sceneIndex: sIdx, positionInScene: p });
      p += 1;
    });
    for (const cards of cardsByUnitId.values()) {
      if (cards.length < 2) continue;
      const runs = [];
      for (const card of cards) {
        const prev = runs[runs.length - 1]?.at(-1);
        if (prev && card.sceneIndex === prev.sceneIndex && card.positionInScene === prev.positionInScene + 1) runs[runs.length - 1].push(card);
        else runs.push([card]);
      }
      for (let r = 1; r < runs.length; r += 1) {
        const nextId = createUniqueUnitId();
        for (const { shotIndex } of runs[r]) normalizedShots[shotIndex] = { ...normalizedShots[shotIndex], shotUnitId: nextId };
        changed = true;
      }
    }
  }
  return { shots: normalizedShots, changed };
}

function ensureCardIds(shots) {
  const source = Array.isArray(shots) ? shots : [];
  const used = new Set();
  let allValid = true;
  for (let i = 0; i < source.length; i += 1) {
    const shot = source[i];
    if (!isShotObject(shot)) continue;
    const existing = typeof shot.cardId === 'string' ? shot.cardId : '';
    if (!STABLE_ID_PATTERN.test(existing) || used.has(existing)) { allValid = false; break; }
    used.add(existing);
  }
  if (allValid) return { shots: source.slice(), changed: false };
  used.clear();
  let changed = false;
  const normalizedShots = source.map((shot) => {
    if (!isShotObject(shot)) return shot;
    const existing = typeof shot.cardId === 'string' ? shot.cardId : '';
    if (STABLE_ID_PATTERN.test(existing) && !used.has(existing)) { used.add(existing); return shot; }
    const prefix = shot.type === 'scene-divider' ? 'div-' : 'card-';
    let cardId = `${prefix}${crypto.randomUUID()}`;
    while (used.has(cardId)) cardId = `${prefix}${crypto.randomUUID()}`;
    used.add(cardId); changed = true; return { ...shot, cardId };
  });
  return { shots: normalizedShots, changed };
}

function updateProjectShots(db, withRundown, transform) {
  const update = db.prepare('UPDATE projects SET shots_json = ? WHERE id = ?');
  for (const row of db.prepare(`SELECT ${withRundown ? 'id, shots_json, rundown_json' : 'id, shots_json'} FROM projects`).all()) {
    const shots = parseShotsArray(row.shots_json);
    const next = shots ? transform(shots, row) : null;
    if (next !== null) update.run(JSON.stringify(next), row.id);
  }
}

const MIGRATION_STEPS = Object.freeze({
  2: (db) => {
    for (const [col, type] of [['display_number', 'INTEGER'], ['reusable_token', 'TEXT']]) {
      if (!hasColumn(db, 'project_share_links', col)) db.exec(`ALTER TABLE project_share_links ADD COLUMN ${col} ${type}`);
    }
    db.exec(`
      DELETE FROM project_share_links WHERE id IN (SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY created_at DESC, id DESC) AS r FROM project_share_links) WHERE r > 5);
      WITH numbered AS (SELECT id, ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY created_at ASC, id ASC) AS n FROM project_share_links)
      UPDATE project_share_links SET display_number = (SELECT n FROM numbered WHERE numbered.id = project_share_links.id);
    `);
    const updateToken = db.prepare('UPDATE project_share_links SET reusable_token = ? WHERE id = ?');
    for (const row of db.prepare('SELECT id FROM project_share_links WHERE reusable_token IS NULL OR reusable_token = ?').all('')) {
      updateToken.run(crypto.randomBytes(32).toString('base64url'), row.id);
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS project_share_links_display_number_idx ON project_share_links(project_id, display_number); CREATE UNIQUE INDEX IF NOT EXISTS project_share_links_reusable_token_idx ON project_share_links(reusable_token);');
  },
  3: (db) => updateProjectShots(db, false, (shots) => normalizeSceneHeaderColors(shots)),
  4: (db) => db.exec(`
    CREATE TABLE project_presence (project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, session_id INTEGER NOT NULL REFERENCES user_sessions(id) ON DELETE CASCADE, heartbeat_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (project_id, session_id));
    CREATE INDEX project_presence_user_idx ON project_presence(user_id, project_id); CREATE INDEX project_presence_expiry_idx ON project_presence(expires_at);
  `),
  5: (db) => db.exec(`
    DROP INDEX project_presence_user_idx; DROP INDEX project_presence_expiry_idx; ALTER TABLE project_presence RENAME TO project_presence_v4;
    CREATE TABLE project_presence (project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, session_id INTEGER NOT NULL REFERENCES user_sessions(id) ON DELETE CASCADE, presence_id TEXT NOT NULL, heartbeat_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (project_id, session_id, presence_id));
    INSERT INTO project_presence (project_id, user_id, session_id, presence_id, heartbeat_at, expires_at) SELECT project_id, user_id, session_id, 'legacy-session', heartbeat_at, expires_at FROM project_presence_v4;
    DROP TABLE project_presence_v4; CREATE INDEX project_presence_user_idx ON project_presence(user_id, project_id); CREATE INDEX project_presence_expiry_idx ON project_presence(expires_at);
  `),
  6: (db) => {
    if (!hasColumn(db, 'projects', 'rundown_json')) db.exec(`ALTER TABLE projects ADD COLUMN rundown_json TEXT NOT NULL DEFAULT '${EMPTY_RUNDOWN_JSON.replaceAll("'", "''")}'`);
    updateProjectShots(db, false, (shots) => { const r = normalizeSingleIdShotUnits(shots, { enforceStructure: false, preserveGroupId: true }); return r.changed ? r.shots : null; });
  },
  7: (db) => updateProjectShots(db, true, (shots, row) => { const r = normalizeSingleIdShotUnits(shots, { preferredUnitIds: collectRundownShotUnitIds(row.rundown_json), enforceStructure: false, preserveGroupId: true }); return r.changed ? r.shots : null; }),
  8: (db) => updateProjectShots(db, true, (shots, row) => { const r = normalizeSingleIdShotUnits(shots, { preferredUnitIds: collectRundownShotUnitIds(row.rundown_json) }); return r.changed ? r.shots : null; }),
  9: (db) => { for (const [col, type] of [['avatar_mime', 'TEXT'], ['avatar_data', 'BLOB'], ['avatar_updated_at', 'INTEGER']]) if (!hasColumn(db, 'users', col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} ${type}`); },
  10: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_item_locks (project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, item_key TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, session_id INTEGER NOT NULL REFERENCES user_sessions(id) ON DELETE CASCADE, client_id TEXT NOT NULL, acquired_at INTEGER NOT NULL, heartbeat_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (project_id, item_key));
      CREATE INDEX IF NOT EXISTS project_item_locks_project_idx ON project_item_locks(project_id); CREATE INDEX IF NOT EXISTS project_item_locks_expires_idx ON project_item_locks(expires_at);
    `);
    updateProjectShots(db, false, (shots) => { const r = ensureCardIds(shots); return r.changed ? r.shots : null; });
  }
});

function assertExpectedProjectData(db, beforeProjects, { sourceVersion = 0 } = {}) {
  const actualProjects = collectProjectRows(db);
  if (actualProjects.length !== beforeProjects.length) fail('Existing project data changed unexpectedly during migration');
  const stripMeta = (shots) => shots.map((s) => { if (!isShotObject(s)) return s; const c = { ...s }; delete c.shotUnitId; delete c.groupId; delete c.cardId; return c; });

  for (let i = 0; i < beforeProjects.length; i += 1) {
    const before = beforeProjects[i], actual = actualProjects[i];
    if (['id', 'name', 'scene', 'aspect_ratio', 'updated_at'].some((f) => before[f] !== actual[f])) fail('Existing project data changed unexpectedly during migration');
    const expectedShots = JSON.parse(migrateSceneHeaderColors(before.shots_json) || before.shots_json || '[]');
    const actualShots = JSON.parse(actual.shots_json || '[]');
    if (JSON.stringify(stripMeta(expectedShots)) !== JSON.stringify(stripMeta(actualShots))) fail('Existing project data changed unexpectedly during migration');

    const expectedSavedIdCounts = new Map(), expectedCardIdCounts = new Map();
    for (const s of expectedShots) {
      if (isShotCard(s)) { const uid = normalizeLogicalShotUnitId(s.shotUnitId); if (uid) expectedSavedIdCounts.set(uid, (expectedSavedIdCounts.get(uid) || 0) + 1); }
      if (isShotObject(s) && typeof s.cardId === 'string' && STABLE_ID_PATTERN.test(s.cardId)) expectedCardIdCounts.set(s.cardId, (expectedCardIdCounts.get(s.cardId) || 0) + 1);
    }

    const expectedUnitIds = new Map(), actualUnitOwners = new Map(), seenCardIds = new Set();
    actualShots.forEach((actualShot, idx) => {
      if (isShotObject(actualShot) && Object.prototype.hasOwnProperty.call(actualShot, 'groupId')) fail('Legacy group id was not removed during migration');
      const expectedShot = expectedShots[idx];
      if (isShotCard(expectedShot)) {
        const gid = normalizeLogicalShotGroupId(expectedShot.groupId);
        const savedId = normalizeLogicalShotUnitId(expectedShot.shotUnitId);
        const owner = gid ? `group:${gid}` : (sourceVersion >= 7 && savedId && expectedSavedIdCounts.get(savedId) > 1 ? `unit:${savedId}` : `card:${idx}`);
        const actualUid = normalizeLogicalShotUnitId(actualShot?.shotUnitId);
        if (!actualUid) fail('Logical shot unit id was not initialized safely');
        if (expectedUnitIds.has(owner) && expectedUnitIds.get(owner) !== actualUid) fail('Existing visual shot group was split during migration');
        if (actualUnitOwners.has(actualUid) && actualUnitOwners.get(actualUid) !== owner) fail('Existing visual shot units were merged during migration');
        expectedUnitIds.set(owner, actualUid); actualUnitOwners.set(actualUid, owner);
      }
      if (isShotObject(actualShot)) {
        const cid = typeof actualShot.cardId === 'string' ? actualShot.cardId : '';
        if (!STABLE_ID_PATTERN.test(cid)) fail('Card id was not initialized safely');
        if (seenCardIds.has(cid)) fail('Card ids were not unique after migration');
        seenCardIds.add(cid);
        const expCid = isShotObject(expectedShot) && typeof expectedShot.cardId === 'string' ? expectedShot.cardId : '';
        if (expectedCardIdCounts.get(expCid) === 1 && expCid !== cid) fail('Existing card id was changed during migration');
      }
    });

    if ('rundown_json' in before) {
      if (actual.rundown_json !== before.rundown_json) fail('Existing project rundown changed unexpectedly during migration');
      const beforeIds = new Set(expectedShots.map((s) => normalizeLogicalShotUnitId(s?.shotUnitId)).filter(Boolean));
      const actualIds = new Set(actualShots.map((s) => normalizeLogicalShotUnitId(s?.shotUnitId)).filter(Boolean));
      for (const uid of collectRundownShotUnitIds(before.rundown_json)) if (beforeIds.has(uid) && !actualIds.has(uid)) fail('Existing project rundown reference was lost during migration');
    } else if ('rundown_json' in actual && actual.rundown_json !== EMPTY_RUNDOWN_JSON) {
      fail('Existing project rundown was not initialized safely');
    }
  }
}

function assertMigrationsUpTo(db, version) {
  const select = db.prepare('SELECT name, checksum FROM schema_migrations WHERE version = ?');
  for (let v = 1; v <= version; v += 1) {
    const m = select.get(v);
    if (!m || m.name !== MIGRATIONS[v] || m.checksum !== migrationChecksum(v)) fail('Database schema migration metadata is inconsistent');
  }
}

function assertCurrentSchema(db) {
  const version = getSchemaVersion(db);
  if (version !== SCHEMA_VERSION) fail(`Unsupported database schema version ${version}; ${version < SCHEMA_VERSION ? 'setup-admin or migration is required' : 'database is newer than this application'}`);
  assertMigrationsUpTo(db, version);
  if (!db.prepare('SELECT 1 FROM users WHERE is_admin = 1 AND is_active = 1 LIMIT 1').get()) fail('Database has no active administrator');
}

const recordMigration = (db, version, now = Date.now()) => db
  .prepare('INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)')
  .run(version, MIGRATIONS[version], migrationChecksum(version), now);

function applyMigrations(db, fromVersion, now = null) {
  for (let nextVersion = fromVersion + 1; nextVersion <= SCHEMA_VERSION; nextVersion += 1) {
    const applyStep = MIGRATION_STEPS[nextVersion];
    if (!applyStep) fail(`Missing migration step for schema version ${nextVersion}`);
    applyStep(db);
    recordMigration(db, nextVersion, now ?? Date.now());
    db.exec(`PRAGMA user_version = ${nextVersion}`);
  }
}

function verifyMigratedData(db, before, beforeProjects, sourceVersion) {
  const after = collectDataFingerprint(db);
  assertExpectedProjectData(db, beforeProjects, { sourceVersion });
  if (before.imageCount !== after.imageCount || before.imageHash !== after.imageHash) fail('Existing image data changed during migration');
  if (db.prepare('PRAGMA foreign_key_check').all().length) fail('Foreign key validation failed after migration');
  return after;
}

function snapshotBeforeMigration(db) {
  const before = collectDataFingerprint(db);
  const beforeProjects = collectProjectRows(db);
  const integrity = db.prepare('PRAGMA integrity_check').all();
  return { before, beforeProjects, ok: integrity.length === 1 && integrity[0].integrity_check === 'ok' };
}

function runInMigrationTx(databasePath, version, fn) {
  const backup = createBackup(databasePath, version);
  const db = openDatabase(databasePath);
  db.exec('BEGIN EXCLUSIVE');
  try { const result = fn(db, backup); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; } finally { db.close(); }
}

function migrateDatabase(databasePath) {
  const db = openDatabase(databasePath);
  const version = getSchemaVersion(db);
  if (version === SCHEMA_VERSION) {
    try { assertCurrentSchema(db); } finally { db.close(); }
    return { migrated: false, backup: null };
  }
  if (!Number.isInteger(version) || version < 1 || version > SCHEMA_VERSION) {
    db.close();
    fail(`Unsupported database schema version ${version}; ${version < 1 ? 'setup-admin or migration is required' : 'database is newer than this application'}`);
  }
  let snap;
  try { assertMigrationsUpTo(db, version); snap = snapshotBeforeMigration(db); } finally { db.close(); }
  if (!snap.ok) fail('Database integrity check failed before migration');

  return runInMigrationTx(databasePath, version, (txDb, backup) => {
    if (getSchemaVersion(txDb) !== version) fail('Database schema changed while migration was starting');
    assertMigrationsUpTo(txDb, version);
    applyMigrations(txDb, version);
    verifyMigratedData(txDb, snap.before, snap.beforeProjects, version);
    return { migrated: true, backup };
  });
}

function setupDatabase({ databasePath, username, displayName, passwordHash, mustChangePassword = false, onBeforeCommit = null }) {
  if (username !== 'admin') fail('The administrator username must be admin');
  mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = openDatabase(databasePath);
  createLegacyTables(db);
  const version = getSchemaVersion(db);
  if (version !== 0) { db.close(); fail(`Database is already initialized at schema version ${version}`); }
  const snap = snapshotBeforeMigration(db);
  db.close();
  if (!snap.ok) fail('Database integrity check failed before migration');

  const now = Date.now();
  return runInMigrationTx(databasePath, version, (txDb, backup) => {
    createVersionOneSchema(txDb);
    recordMigration(txDb, 1, now);
    const result = txDb.prepare(`
      INSERT INTO users (username, display_name, password_hash, is_admin, is_active, must_change_password, session_version, created_at, updated_at, password_changed_at)
      VALUES (?, ?, ?, 1, 1, ?, 1, ?, ?, ?)
    `).run(username, displayName || username, passwordHash, mustChangePassword ? 1 : 0, now, now, now);
    const adminId = Number(result.lastInsertRowid);
    txDb.prepare(`INSERT INTO project_members (project_id, user_id, role, created_by_user_id, created_at, updated_at) SELECT id, ?, 'owner', ?, ?, ? FROM projects`)
      .run(adminId, adminId, now, now);
    applyMigrations(txDb, 1, now);
    const after = verifyMigratedData(txDb, snap.before, snap.beforeProjects, version);
    if (typeof onBeforeCommit === 'function') onBeforeCommit(txDb);
    return { adminId, backup, fingerprint: after };
  });
}

function restoreDatabase({ databasePath, backupPath }) {
  const resolvedDatabase = path.resolve(databasePath);
  const resolvedBackup = path.resolve(backupPath);
  if (resolvedBackup === resolvedDatabase || !existsSync(resolvedBackup) || !statSync(resolvedBackup).isFile()) fail('Backup file is invalid');
  const checksumPath = `${resolvedBackup}.sha256`;
  const backupDigest = crypto.createHash('sha256').update(readFileSync(resolvedBackup)).digest('hex');
  if (existsSync(checksumPath)) {
    const expected = readFileSync(checksumPath, 'utf8').trim().split(/\s+/, 1)[0];
    if (expected && expected !== backupDigest) fail('Backup checksum verification failed');
  }
  const validationDb = new DatabaseSync(resolvedBackup, { readOnly: true });
  validationDb.exec('PRAGMA query_only = ON');
  const integrity = validationDb.prepare('PRAGMA integrity_check').all();
  validationDb.close();
  if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') fail('Backup database integrity check failed');

  let currentVersion = 0;
  if (existsSync(resolvedDatabase) && statSync(resolvedDatabase).size > 0) {
    const currentDb = new DatabaseSync(resolvedDatabase, { readOnly: true });
    currentVersion = getSchemaVersion(currentDb);
    currentDb.close();
  }
  const preserved = createBackup(resolvedDatabase, currentVersion);
  const temporaryPath = `${resolvedDatabase}.restore-${process.pid}-${Date.now()}`;
  const replacedPath = `${resolvedDatabase}.replaced-${Date.now()}`;
  copyFileSync(resolvedBackup, temporaryPath, 0);
  try {
    if (existsSync(resolvedDatabase)) renameSync(resolvedDatabase, replacedPath);
    // 库文件和它的 -wal / -shm 是成对的：恢复前必须清掉旧日志，
    // 否则 SQLite 打开新库时会把旧 WAL 回放上去，导致数据错乱。
    // WAL 里已提交的内容在 createBackup 的 VACUUM INTO 中一并保存过。
    for (const suffix of ['-wal', '-shm']) {
      try { unlinkSync(`${resolvedDatabase}${suffix}`); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    renameSync(temporaryPath, resolvedDatabase);
  } catch (error) {
    if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
    if (!existsSync(resolvedDatabase) && existsSync(replacedPath)) renameSync(replacedPath, resolvedDatabase);
    throw error;
  }
  return { restoredFrom: resolvedBackup, restoredSha256: backupDigest, preservedCurrent: preserved, replacedPath: existsSync(replacedPath) ? replacedPath : null };
}

module.exports = {
  MIGRATION_CHECKSUM, MIGRATION_NAME, SCHEMA_VERSION, assertCurrentSchema, collectRundownShotUnitIds,
  collectDataFingerprint, createBackup, createLegacyTables, ensureCardIds, getSchemaVersion,
  migrateDatabase, normalizeSingleIdShotUnits, openDatabase, restoreDatabase, setupDatabase
};
