const crypto = require('node:crypto');
const fs = require('node:fs');
const { createReadStream, statSync } = fs;
const { createServer } = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync: BackupDatabase } = require('node:sqlite');
const zlib = require('node:zlib');

const {
  LoginRateLimiter, RegistrationRateLimiter, deriveCsrfToken, hashPassword, hashTemporaryPassword,
  normalizeUsername, parseCookies, performDummyPasswordCheck, randomToken, serializeCookie,
  stableHash, tokenHash, validatePassword, verifyPassword
} = require('./lib/security');
const {
  SCHEMA_VERSION, assertCurrentSchema, collectRundownShotUnitIds, collectDataFingerprint,
  ensureCardIds, migrateDatabase, normalizeSingleIdShotUnits, openDatabase, restoreDatabase, setupDatabase
} = require('./lib/schema');

const DEFAULT_PORT = 5199;
const DEFAULT_HOST = '0.0.0.0';
const DEFAULT_DB_PATH = path.join(__dirname, 'data', 'storyboard.db');
const DEFAULT_PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_COOKIE = 'storyboard_session';
const SHARE_COOKIE = 'storyboard_share';
const MAX_REQUEST_BYTES = 20 * 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const STATIC_CACHE_MAX_BYTES = 2 * 1024 * 1024;
const PROJECT_PRESENCE_MS = 30000;
const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
const SESSION_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000;
const EDIT_LOCK_MS = 60 * 1000;
const ITEM_LOCK_MS = 30 * 1000;
const IMAGE_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const STABLE_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const RUNDOWN_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const RUNDOWN_TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const IMAGE_DATA_URL_PATTERN = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)$/i;
const COMPRESSIBLE_EXTS = new Set(['.css', '.js', '.html', '.svg', '.json', '.webmanifest']);
const MIME_TYPES = new Map([
  ['.css', 'text/css; charset=utf-8'], ['.gif', 'image/gif'], ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'], ['.jpeg', 'image/jpeg'], ['.jpg', 'image/jpeg'], ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'], ['.map', 'application/json; charset=utf-8'], ['.png', 'image/png'],
  ['.svg', 'image/svg+xml; charset=utf-8'], ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.webp', 'image/webp'], ['.woff2', 'font/woff2']
]);

function lanAddresses() {
  const found = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if ((item.family === 'IPv4' || item.family === 4) && !item.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(item.address) && !found.includes(item.address)) found.push(item.address);
    }
  }
  return found;
}

class HttpError extends Error {
  constructor(statusCode, message, code = 'request_error', details = null, headers = {}) {
    super(message); this.statusCode = statusCode; this.code = code; this.details = details; this.headers = headers;
  }
}

const safeParseShots = (json) => { try { const p = JSON.parse(json || '[]'); return Array.isArray(p) ? p : []; } catch { return []; } };
const isSceneDividerShot = (shot) => Boolean(shot && typeof shot === 'object' && shot.type === 'scene-divider');
const normalizeStableId = (v) => { const id = String(v || '').trim(); return STABLE_ID_PATTERN.test(id) ? id : ''; };
const normalizeProjectId = (v) => { const id = Number(v); return Number.isInteger(id) && id > 0 ? id : null; };
const normalizeImageId = (v) => { const id = String(v || '').trim(); return IMAGE_ID_PATTERN.test(id) ? id : null; };
const normalizePresenceId = (v) => { const id = String(v || '').trim(); return /^[a-zA-Z0-9_-]{16,80}$/.test(id) ? id : null; };
const normalizeItemKey = (v) => { const k = typeof v === 'string' ? v.trim() : ''; return k === 'meta' || k === 'rundown' || k === 'order' || /^card:([A-Za-z0-9_-]{1,100})$/.test(k) ? k : null; };
const buildImageUrl = (projectId, imageId) => `/api/projects/${projectId}/images/${encodeURIComponent(imageId)}`;
const buildAvatarUrl = (userId, avatarUpdatedAt) => (avatarUpdatedAt ? `/api/users/${userId}/avatar?v=${avatarUpdatedAt}` : '');
const buildShareImageUrl = (imageId) => `/api/share/images/${encodeURIComponent(imageId)}`;
const findCardIdx = (shots, cardId) => shots.findIndex((s) => s && typeof s === 'object' && s.cardId === cardId);

function parseRundown(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  try { const p = JSON.parse(value || '{}'); return p && typeof p === 'object' && !Array.isArray(p) ? p : {}; } catch { return {}; }
}

function normalizeRundown(value, validShotUnitIds = new Set()) {
  const source = parseRundown(value);
  const seenUnits = new Set(); const seenDays = new Set(); const days = [];
  for (const srcDay of (Array.isArray(source.days) ? source.days.slice(0, 500) : [])) {
    if (!srcDay || typeof srcDay !== 'object' || Array.isArray(srcDay)) continue;
    let dayId = normalizeStableId(srcDay.id);
    if (!dayId || seenDays.has(dayId)) dayId = crypto.randomUUID();
    seenDays.add(dayId);
    const items = []; const seenItems = new Set();
    for (const s of (Array.isArray(srcDay.items) ? srcDay.items.slice(0, 5000) : [])) {
      if (!s || typeof s !== 'object' || Array.isArray(s)) continue;
      const type = s.type === 'event' ? 'event' : 'shot';
      let id = normalizeStableId(s.id);
      if (!id || seenItems.has(id)) id = crypto.randomUUID();
      seenItems.add(id);
      const base = {
        id, type,
        startTime: RUNDOWN_TIME_PATTERN.test(String(s.startTime || '')) ? String(s.startTime) : '',
        endTime: RUNDOWN_TIME_PATTERN.test(String(s.endTime || '')) ? String(s.endTime) : '',
        setupLabel: String(s.setupLabel || '').trim().slice(0, 160)
      };
      if (type === 'event') { items.push({ ...base, title: String(s.title || '').trim().slice(0, 240) }); continue; }
      const shotUnitId = normalizeStableId(s.shotUnitId);
      if (!shotUnitId || !validShotUnitIds.has(shotUnitId) || seenUnits.has(shotUnitId)) continue;
      seenUnits.add(shotUnitId); items.push({ ...base, shotUnitId });
    }
    days.push({ id: dayId, date: RUNDOWN_DATE_PATTERN.test(String(srcDay.date || '')) ? String(srcDay.date) : '', items });
  }
  return { version: 1, days };
}

function sanitizeOpsForBroadcast(value) {
  if (typeof value === 'string') return value.startsWith('data:') ? '[omitted]' : value;
  if (Array.isArray(value)) return value.map(sanitizeOpsForBroadcast);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) out[k] = sanitizeOpsForBroadcast(value[k]);
    return out;
  }
  return value;
}

function parseDataUrl(src, { maxBytes, emptyErr, limitErr }) {
  if (typeof src !== 'string') return null;
  const match = IMAGE_DATA_URL_PATTERN.exec(src);
  if (!match) return null;
  const imageData = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
  if (!imageData.length) throw emptyErr();
  if (imageData.length > maxBytes) throw limitErr();
  return { mimeType: match[1].toLowerCase(), imageData };
}

function extractImageIdFromUrl(projectId, imageSrc) {
  if (typeof imageSrc !== 'string') return null;
  let pathname;
  try { pathname = new URL(imageSrc, 'http://storyboard.local').pathname; } catch { return null; }
  const prefix = [`/api/projects/${projectId}/images/`, '/api/share/images/'].find((p) => pathname.startsWith(p));
  if (!prefix) return null;
  try { return normalizeImageId(decodeURIComponent(pathname.slice(prefix.length))); } catch { return null; }
}

function roleCapabilities(role, isAdmin = false) {
  const admin = Boolean(isAdmin), canEdit = admin || role === 'owner' || role === 'editor', canManage = admin || role === 'owner';
  return { canView: admin || role === 'owner' || role === 'editor' || role === 'viewer', canEdit, canDuplicate: canEdit, canDelete: canManage, canManageMembers: canManage, canManageShareLinks: canManage, canTransferOwnership: canManage, canForceLock: canManage, canExportPdf: true };
}

function decorateShotsWithImageUrls(projectId, shots, share = false) {
  return shots.map((shot) => {
    if (!shot || typeof shot !== 'object' || isSceneDividerShot(shot)) return shot;
    const imageId = normalizeImageId(shot.imageId);
    return imageId ? { ...shot, imageId, hasImage: true, imageSrc: share ? buildShareImageUrl(imageId) : buildImageUrl(projectId, imageId) } : shot;
  });
}

function summarizeShots(shots) {
  let shotCount = 0, previewImageId = '';
  for (let i = 0; i < shots.length; i += 1) {
    const s = shots[i];
    if (!isSceneDividerShot(s)) shotCount += 1;
    if (!previewImageId && s && s.hasImage) { const id = normalizeImageId(s.imageId); if (id) previewImageId = id; }
  }
  return { shotCount, previewImageId };
}

function collectValidShotUnitIds(shots) {
  const valid = new Set();
  for (let i = 0; i < shots.length; i += 1) {
    const s = shots[i];
    if (!isSceneDividerShot(s)) { const id = normalizeStableId(s?.shotUnitId); if (id) valid.add(id); }
  }
  return valid;
}

const toProjectSummary = (row, user, summary) => ({
  id: row.id, name: row.name, scene: row.scene, aspectRatio: row.aspect_ratio,
  shotCount: summary.shotCount, previewImage: summary.previewImageId ? buildImageUrl(row.id, summary.previewImageId) : '',
  updatedAt: row.updated_at, version: row.version, accessRole: user?.isAdmin ? 'admin' : row.access_role,
  owner: { id: row.owner_id, username: row.owner_username, displayName: row.owner_display_name },
  capabilities: roleCapabilities(row.access_role, user?.isAdmin)
});

function toProjectDetail(row, user, { share = false, lock = null, parsedShots = null, parsedRundown = null } = {}) {
  const shots = Array.isArray(parsedShots) ? parsedShots : safeParseShots(row.shots_json);
  return {
    id: row.id, name: row.name, scene: row.scene, aspectRatio: row.aspect_ratio,
    shots: decorateShotsWithImageUrls(row.id, shots, share), rundown: parsedRundown || normalizeRundown(row.rundown_json, collectValidShotUnitIds(shots)),
    updatedAt: row.updated_at, version: row.version, accessRole: share ? 'anonymous' : (user?.isAdmin ? 'admin' : row.access_role),
    capabilities: share ? { canView: true, canEdit: false, canDuplicate: false, canDelete: false, canManageMembers: false, canManageShareLinks: false, canTransferOwnership: false, canForceLock: false, canExportPdf: true } : roleCapabilities(row.access_role, user?.isAdmin),
    editLock: lock
  };
}

function reorderShotsLinear(shots, orderedCardIds) {
  const orderedIds = orderedCardIds.filter((id) => typeof id === 'string' && STABLE_ID_PATTERN.test(id.trim())).map((id) => id.trim());
  const byId = new Map();
  for (const s of shots) { if (s && typeof s === 'object' && typeof s.cardId === 'string' && !byId.has(s.cardId)) byId.set(s.cardId, s); }
  const orderedBase = [], inBase = new Set();
  for (const id of orderedIds) { if (!inBase.has(id) && byId.has(id)) { orderedBase.push(byId.get(id)); inBase.add(id); } }
  const leading = [], trailing = new Map(), seen = new Set();
  let anchor = null;
  for (const s of shots) {
    const id = s && typeof s === 'object' ? s.cardId : '';
    if (id && inBase.has(id)) { if (!seen.has(id)) { seen.add(id); anchor = id; } continue; }
    if (anchor === null) leading.push(s);
    else { let b = trailing.get(anchor); if (!b) { b = []; trailing.set(anchor, b); } b.push(s); }
  }
  const out = [...leading];
  for (const s of orderedBase) { out.push(s); const b = trailing.get(s.cardId); if (b) out.push(...b); }
  return out;
}

function createStoryboardStore(databasePath) {
  migrateDatabase(databasePath);
  const db = openDatabase(databasePath);
  try { assertCurrentSchema(db); } catch (error) { db.close(); throw error; }

  const p = (sql) => db.prepare(sql);
  const stmts = {
    insertAudit: p('INSERT INTO security_audit_events (event_type, actor_user_id, target_user_id, project_id, share_link_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    getActiveAdmin: p("SELECT * FROM users WHERE username = 'admin' AND is_admin = 1 AND is_active = 1"),
    getExtraAdmins: p("SELECT id, username FROM users WHERE username <> 'admin' AND is_admin = 1"),
    demoteExtraAdmin: p('UPDATE users SET is_admin = 0, session_version = session_version + 1, updated_at = ? WHERE id = ?'),
    cleanupExpiredSessions: p('DELETE FROM user_sessions WHERE revoked_at IS NOT NULL OR idle_expires_at <= ? OR absolute_expires_at <= ?'),
    getUserByUsername: p('SELECT * FROM users WHERE username = ?'),
    getUserById: p('SELECT * FROM users WHERE id = ?'),
    getUserProfile: p('SELECT id, username, display_name, avatar_updated_at FROM users WHERE id = ?'),
    listUsers: p("SELECT u.id, u.username, u.display_name, u.is_admin, u.is_active, u.must_change_password, u.created_at, u.last_login_at, (SELECT COUNT(*) FROM project_members pm WHERE pm.user_id = u.id AND pm.role = 'owner') AS owned_projects FROM users u ORDER BY u.username"),
    insertUser: p('INSERT INTO users (username, display_name, password_hash, is_admin, is_active, must_change_password, session_version, created_at, updated_at, password_changed_at) VALUES (?, ?, ?, 0, 1, ?, 1, ?, ?, ?)'),
    updateUserIdentity: p('UPDATE users SET username = ?, display_name = ?, session_version = session_version + ?, updated_at = ? WHERE id = ?'),
    updateUserPassword: p('UPDATE users SET password_hash = ?, must_change_password = ?, session_version = session_version + 1, password_changed_at = ?, updated_at = ? WHERE id = ?'),
    deleteUser: p('DELETE FROM users WHERE id = ?'), deleteProject: p('DELETE FROM projects WHERE id = ?'),
    getUserAvatar: p('SELECT avatar_mime, avatar_data, avatar_updated_at FROM users WHERE id = ?'),
    getUserAvatarMeta: p('SELECT avatar_mime, avatar_updated_at, length(avatar_data) AS byte_len FROM users WHERE id = ?'),
    updateUserAvatar: p('UPDATE users SET avatar_mime = ?, avatar_data = ?, avatar_updated_at = ?, updated_at = ? WHERE id = ?'),
    removeUserAvatar: p('UPDATE users SET avatar_mime = NULL, avatar_data = NULL, avatar_updated_at = NULL, updated_at = ? WHERE id = ?'),
    updateUserLastLogin: p('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?'),
    insertSession: p('INSERT INTO user_sessions (user_id, token_hash, csrf_token_hash, session_version, created_at, last_seen_at, idle_expires_at, absolute_expires_at, user_agent_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    getSession: p('SELECT s.*, u.username, u.display_name, u.is_admin, u.is_active, u.must_change_password, u.avatar_updated_at, u.session_version AS current_session_version FROM user_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.revoked_at IS NULL'),
    touchSession: p('UPDATE user_sessions SET last_seen_at = ?, idle_expires_at = ? WHERE id = ?'),
    revokeSessionById: p('UPDATE user_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?'),
    revokeSessionsByUser: p('UPDATE user_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ?'),
    getProjectRow: p('SELECT id, name, scene, aspect_ratio, shots_json, rundown_json, updated_at, version FROM projects WHERE id = ?'),
    getProjectShotsJson: p('SELECT shots_json FROM projects WHERE id = ?'),
    getProjectBody: p('SELECT shots_json, rundown_json FROM projects WHERE id = ?'),
    getProjectAccess: p('SELECT p.id, p.name, p.scene, p.aspect_ratio, p.shots_json, p.rundown_json, p.updated_at, p.version, pm.role AS access_role FROM projects p LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ? WHERE p.id = ? AND (? = 1 OR pm.user_id IS NOT NULL)'),
    getProjectMetaAccess: p('SELECT p.id, p.name, p.scene, p.aspect_ratio, p.updated_at, p.version, pm.role AS access_role FROM projects p LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ? WHERE p.id = ? AND (? = 1 OR pm.user_id IS NOT NULL)'),
    listProjectsMeta: p("SELECT p.id, p.name, p.scene, p.aspect_ratio, p.updated_at, p.version, pm.role AS access_role, owner.id AS owner_id, owner.username AS owner_username, owner.display_name AS owner_display_name FROM projects p LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ? JOIN project_members ownership ON ownership.project_id = p.id AND ownership.role = 'owner' JOIN users owner ON owner.id = ownership.user_id WHERE ? = 1 OR pm.user_id IS NOT NULL"),
    listOwnedProjectNames: p("SELECT p.name FROM projects p JOIN project_members pm ON pm.project_id = p.id WHERE pm.user_id = ? AND pm.role = 'owner'"),
    createProject: p("INSERT INTO projects (name, scene, aspect_ratio, shots_json, rundown_json, updated_at, version) VALUES (?, '', '16/9', '[]', '{\"version\":1,\"days\":[]}', strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime'), 1)"),
    copyProjectBody: p("UPDATE projects SET scene = ?, aspect_ratio = ?, shots_json = ?, rundown_json = ?, updated_at = strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime') WHERE id = ?"),
    updateProject: p("UPDATE projects SET name = ?, scene = ?, aspect_ratio = ?, shots_json = ?, rundown_json = ?, updated_at = strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime'), version = version + 1 WHERE id = ? AND version = ?"),
    getImage: p('SELECT mime_type, image_data, updated_at FROM project_images WHERE project_id = ? AND image_id = ?'),
    getImageMeta: p('SELECT mime_type, updated_at, length(image_data) AS byte_len FROM project_images WHERE project_id = ? AND image_id = ?'),
    listImageIds: p('SELECT image_id FROM project_images WHERE project_id = ?'),
    deleteImage: p('DELETE FROM project_images WHERE project_id = ? AND image_id = ?'),
    upsertImage: p("INSERT INTO project_images (project_id, image_id, mime_type, image_data, updated_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime')) ON CONFLICT (project_id, image_id) DO UPDATE SET mime_type = excluded.mime_type, image_data = excluded.image_data, updated_at = excluded.updated_at"),
    copyImages: p("INSERT INTO project_images (project_id, image_id, mime_type, image_data, updated_at) SELECT ?, image_id, mime_type, image_data, strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime') FROM project_images WHERE project_id = ?"),
    getLockRow: p('SELECT l.*, u.username, u.display_name, u.avatar_updated_at FROM project_edit_locks l JOIN users u ON u.id = l.user_id WHERE l.project_id = ?'),
    upsertLock: p('INSERT INTO project_edit_locks (project_id, user_id, session_id, lease_token_hash, acquired_at, heartbeat_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project_id) DO UPDATE SET user_id = excluded.user_id, session_id = excluded.session_id, lease_token_hash = excluded.lease_token_hash, acquired_at = excluded.acquired_at, heartbeat_at = excluded.heartbeat_at, expires_at = excluded.expires_at'),
    heartbeatLock: p('UPDATE project_edit_locks SET heartbeat_at = ?, expires_at = ? WHERE project_id = ?'),
    deleteLock: p('DELETE FROM project_edit_locks WHERE project_id = ?'), deleteLocksBySession: p('DELETE FROM project_edit_locks WHERE session_id = ?'),
    deleteLocksByUser: p('DELETE FROM project_edit_locks WHERE user_id = ?'), deleteProjectUserEditLock: p('DELETE FROM project_edit_locks WHERE project_id = ? AND user_id = ?'),
    listActiveItemLocks: p('SELECT l.*, u.username, u.display_name, u.avatar_updated_at FROM project_item_locks l JOIN users u ON u.id = l.user_id WHERE l.project_id = ? AND l.expires_at > ? ORDER BY l.acquired_at ASC, l.item_key ASC'),
    listProjectItemLocks: p('SELECT l.*, u.username, u.display_name, u.avatar_updated_at FROM project_item_locks l JOIN users u ON u.id = l.user_id WHERE l.project_id = ?'),
    getItemLock: p('SELECT l.*, u.username, u.display_name, u.avatar_updated_at FROM project_item_locks l JOIN users u ON u.id = l.user_id WHERE l.project_id = ? AND l.item_key = ?'),
    findForeignSessionItemLock: p('SELECT l.*, u.username, u.display_name, u.avatar_updated_at FROM project_item_locks l JOIN users u ON u.id = l.user_id WHERE l.project_id = ? AND l.session_id != ? ORDER BY l.acquired_at ASC, l.item_key ASC LIMIT 1'),
    deleteExpiredItemLocks: p('DELETE FROM project_item_locks WHERE project_id = ? AND expires_at <= ?'),
    upsertItemLock: p('INSERT INTO project_item_locks (project_id, item_key, user_id, session_id, client_id, acquired_at, heartbeat_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, item_key) DO UPDATE SET user_id = excluded.user_id, session_id = excluded.session_id, client_id = excluded.client_id, acquired_at = excluded.acquired_at, heartbeat_at = excluded.heartbeat_at, expires_at = excluded.expires_at'),
    heartbeatItemLockKey: p('UPDATE project_item_locks SET heartbeat_at = ?, expires_at = ? WHERE project_id = ? AND session_id = ? AND client_id = ? AND item_key = ?'),
    heartbeatAllItemLocks: p('UPDATE project_item_locks SET heartbeat_at = ?, expires_at = ? WHERE project_id = ? AND session_id = ? AND client_id = ?'),
    deleteItemLockKey: p('DELETE FROM project_item_locks WHERE project_id = ? AND session_id = ? AND client_id = ? AND item_key = ?'),
    deleteClientItemLocks: p('DELETE FROM project_item_locks WHERE project_id = ? AND session_id = ? AND client_id = ?'),
    deleteItemLocksBySession: p('DELETE FROM project_item_locks WHERE session_id = ?'), deleteItemLocksByUser: p('DELETE FROM project_item_locks WHERE user_id = ?'),
    deleteProjectUserItemLocks: p('DELETE FROM project_item_locks WHERE project_id = ? AND user_id = ?'),
    deleteExpiredPresence: p('DELETE FROM project_presence WHERE expires_at <= ?'),
    upsertPresence: p('INSERT INTO project_presence (project_id, user_id, session_id, presence_id, heartbeat_at, expires_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, session_id, presence_id) DO UPDATE SET user_id = excluded.user_id, heartbeat_at = excluded.heartbeat_at, expires_at = excluded.expires_at'),
    deletePresence: p('DELETE FROM project_presence WHERE project_id = ? AND session_id = ? AND presence_id = ?'),
    listActivePresence: p('SELECT DISTINCT user_id FROM project_presence WHERE expires_at > ? ORDER BY user_id'),
    listMembers: p("SELECT u.id, u.username, u.display_name, pm.role, pm.created_at, pm.updated_at FROM project_members pm JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ? ORDER BY CASE pm.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, u.username"),
    listMemberCandidates: p("SELECT u.id, u.username, u.display_name, COALESCE(pm.role, '') AS role FROM users u LEFT JOIN project_members pm ON pm.project_id = ? AND pm.user_id = u.id WHERE u.is_active = 1 AND u.id != ? AND COALESCE(pm.role, '') != 'owner' ORDER BY LOWER(u.username), u.username"),
    getMemberRole: p('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?'),
    upsertMember: p('INSERT INTO project_members (project_id, user_id, role, created_by_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, user_id) DO UPDATE SET role = excluded.role, updated_at = excluded.updated_at'),
    deleteMember: p('DELETE FROM project_members WHERE project_id = ? AND user_id = ?'), deleteUserMemberships: p('DELETE FROM project_members WHERE user_id = ?'),
    getOwnerMember: p("SELECT user_id FROM project_members WHERE project_id = ? AND role = 'owner'"),
    demoteOwner: p("UPDATE project_members SET role = 'editor', updated_at = ? WHERE project_id = ? AND role = 'owner'"),
    transferOwnerRow: p("UPDATE project_members SET user_id = ?, created_by_user_id = ?, updated_at = ? WHERE project_id = ? AND user_id = ? AND role = 'owner'"),
    listOwnedProjectIds: p("SELECT project_id FROM project_members WHERE user_id = ? AND role = 'owner' ORDER BY project_id"),
    listShareLinks: p('SELECT id, display_number, reusable_token, label, created_at, expires_at, revoked_at, last_used_at FROM project_share_links WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT 5'),
    nextShareDisplayNum: p('SELECT COALESCE(MAX(display_number), 0) + 1 AS next_number FROM project_share_links WHERE project_id = ?'),
    insertShareLink: p('INSERT INTO project_share_links (project_id, token_hash, reusable_token, display_number, label, created_by_user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    pruneShareLinks: p('DELETE FROM project_share_links WHERE project_id = ? AND id NOT IN (SELECT id FROM project_share_links WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT 5)'),
    revokeShareLink: p('UPDATE project_share_links SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND project_id = ?'),
    getShare: p('SELECT l.*, p.id AS project_exists FROM project_share_links l JOIN projects p ON p.id = l.project_id WHERE (l.token_hash = ? OR l.reusable_token = ?) AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > ?)'),
    touchShare: p('UPDATE project_share_links SET last_used_at = ? WHERE id = ?')
  };

  const canonicalAdmin = stmts.getActiveAdmin.get();
  if (!canonicalAdmin) { db.close(); throw new Error('Database has no active admin account'); }
  const extraAdmins = stmts.getExtraAdmins.all();
  if (extraAdmins.length) {
    const now = Date.now(); db.exec('BEGIN IMMEDIATE');
    try {
      for (const u of extraAdmins) { stmts.demoteExtraAdmin.run(now, u.id); stmts.insertAudit.run('admin_status_reconciled', canonicalAdmin.id, u.id, null, null, JSON.stringify({ username: u.username, isAdmin: false }), now); }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); db.close(); throw error; }
  }
  stmts.cleanupExpiredSessions.run(Date.now(), Date.now());

  const projectSummaryCache = new Map(), parsedProjectCache = new Map();
  const setParsedProjectCache = (pid, version, shots, rundown) => { parsedProjectCache.delete(pid); if (parsedProjectCache.size >= 16) parsedProjectCache.delete(parsedProjectCache.keys().next().value); parsedProjectCache.set(pid, { version, shots, rundown }); };
  const cacheProjectState = (pid, version, shots, rundown) => { setParsedProjectCache(pid, version, shots, rundown); projectSummaryCache.set(pid, { version, ...summarizeShots(shots) }); };
  const transaction = (action, mode = 'IMMEDIATE') => {
    db.exec(`BEGIN ${mode}`);
    try { const res = action(); db.exec('COMMIT'); return res; } catch (err) { db.exec('ROLLBACK'); throw err; }
  };
  const audit = (eventType, { actorUserId = null, targetUserId = null, projectId = null, shareLinkId = null, metadata = {} } = {}) =>
    stmts.insertAudit.run(eventType, actorUserId, targetUserId, projectId, shareLinkId, JSON.stringify(metadata), Date.now());
  const requireClientId = (v) => { const id = normalizePresenceId(v); if (!id) throw new HttpError(400, 'Project presence id is invalid', 'invalid_presence_id'); return id; };
  const withUniqueConflict = (fn) => { try { return fn(); } catch (err) { if (String(err.message).includes('UNIQUE')) throw new HttpError(409, 'Account is unavailable', 'account_unavailable'); throw err; } };
  const getUserByUsername = (username) => stmts.getUserByUsername.get(username) || null;
  const getUserProfile = (userId) => stmts.getUserProfile.get(userId) || null;
  const publicUser = (r) => (r ? { id: r.id, username: r.username, displayName: r.display_name, isAdmin: r.username === 'admin' && Boolean(r.is_admin), isActive: Boolean(r.is_active), mustChangePassword: Boolean(r.must_change_password), avatarUrl: buildAvatarUrl(r.id, r.avatar_updated_at) } : null);

  function createSession(user, rawToken, csrfToken, userAgent) {
    const now = Date.now();
    const res = stmts.insertSession.run(user.id, tokenHash(rawToken), tokenHash(csrfToken), user.session_version, now, now, now + SESSION_IDLE_MS, now + SESSION_ABSOLUTE_MS, stableHash(userAgent));
    stmts.updateUserLastLogin.run(now, now, user.id);
    return Number(res.lastInsertRowid);
  }

  function getSession(rawToken) {
    if (!rawToken) return null;
    const now = Date.now();
    const row = stmts.getSession.get(tokenHash(rawToken));
    if (!row || !row.is_active || row.session_version !== row.current_session_version || row.idle_expires_at <= now || row.absolute_expires_at <= now) {
      if (row) stmts.revokeSessionById.run(now, row.id);
      return null;
    }
    if (now - row.last_seen_at >= 5 * 60 * 1000) stmts.touchSession.run(now, Math.min(now + SESSION_IDLE_MS, row.absolute_expires_at), row.id);
    return {
      id: row.id, userId: row.user_id, username: row.username, displayName: row.display_name,
      isAdmin: row.username === 'admin' && Boolean(row.is_admin), mustChangePassword: Boolean(row.must_change_password),
      avatarUpdatedAt: row.avatar_updated_at || null, avatarUrl: buildAvatarUrl(row.user_id, row.avatar_updated_at), csrfTokenHash: Buffer.from(row.csrf_token_hash)
    };
  }
  function revokeSession(sid) { stmts.revokeSessionById.run(Date.now(), sid); stmts.deleteLocksBySession.run(sid); stmts.deleteItemLocksBySession.run(sid); }
  function revokeUserSessions(uid) { stmts.revokeSessionsByUser.run(Date.now(), uid); stmts.deleteLocksByUser.run(uid); stmts.deleteItemLocksByUser.run(uid); }

  const getProjectAccess = (projectId, user, includeBody = true) => (includeBody ? stmts.getProjectAccess : stmts.getProjectMetaAccess).get(user.id, projectId, user.isAdmin ? 1 : 0) || null;
  function requireProjectAccess(projectId, user, permission = 'view', includeBody = true) {
    const row = getProjectAccess(projectId, user, includeBody);
    if (!row) throw new HttpError(404, 'Project not found', 'project_not_found');
    const permKey = { view: 'canView', edit: 'canEdit', manage: 'canManageMembers', delete: 'canDelete', duplicate: 'canDuplicate' }[permission];
    if (!roleCapabilities(row.access_role, user.isAdmin)[permKey]) throw new HttpError(404, 'Project not found', 'project_not_found');
    if (user.isAdmin && !row.access_role) audit('admin_project_access', { actorUserId: user.id, projectId, metadata: { permission } });
    return row;
  }

  function listProjects(user, search, sort) {
    const rows = stmts.listProjectsMeta.all(user.id, user.isAdmin ? 1 : 0);
    const query = String(search || '').toLowerCase();
    let result = rows.map((row) => {
      let cached = projectSummaryCache.get(row.id);
      if (!cached || cached.version !== row.version) {
        cached = { version: row.version, ...summarizeShots(safeParseShots(stmts.getProjectShotsJson.get(row.id)?.shots_json)) };
        projectSummaryCache.set(row.id, cached);
      }
      return toProjectSummary(row, user, cached);
    });
    if (query) result = result.filter((i) => `${i.name} ${i.scene} ${i.owner.displayName} ${i.owner.username}`.toLowerCase().includes(query));
    if (sort === 'name_asc') result.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
    else if (sort === 'updated_asc') result.sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0));
    else result.sort((a, b) => (b.updatedAt < a.updatedAt ? -1 : b.updatedAt > a.updatedAt ? 1 : 0));
    return result;
  }

  function createProject(user, payload = {}) {
    const reqName = String(payload.name || '').trim();
    const sourceId = normalizeProjectId(payload.sourceProjectId);
    const row = transaction(() => {
      const source = sourceId ? requireProjectAccess(sourceId, user, 'duplicate') : null;
      let name = reqName && reqName !== '新项目' ? reqName : '';
      if (!name) {
        const names = new Set(stmts.listOwnedProjectNames.all(user.id).map((r) => String(r.name || '').trim()));
        let n = 1;
        while (names.has(`新项目 ${n}`)) n += 1;
        name = `新项目 ${n}`;
      }
      const projectId = Number(stmts.createProject.run(name).lastInsertRowid);
      const now = Date.now();
      stmts.upsertMember.run(projectId, user.id, 'owner', user.id, now, now);
      if (source) {
        stmts.copyProjectBody.run(source.scene, source.aspect_ratio, source.shots_json, source.rundown_json, projectId);
        stmts.copyImages.run(projectId, sourceId);
      }
      return getProjectAccess(projectId, user);
    });
    const createdShots = safeParseShots(row.shots_json);
    projectSummaryCache.set(row.id, { version: row.version, ...summarizeShots(createdShots) });
    return toProjectDetail(row, user, { parsedShots: createdShots });
  }

  function normalizeShotsForStorage(projectId, shots, preferredUnitIds = new Set()) {
    const existingIds = new Set(stmts.listImageIds.all(projectId).map((r) => r.image_id));
    const referenced = new Set();
    const normalized = shots.map((shot) => {
      if (!shot || typeof shot !== 'object') return shot;
      const copy = { ...shot };
      if (isSceneDividerShot(shot)) { delete copy.imageId; delete copy.imageSrc; delete copy.hasImage; return copy; }
      const src = typeof shot.imageSrc === 'string' ? shot.imageSrc : '';
      const dataUrl = src.startsWith('data:') ? parseDataUrl(src, { maxBytes: MAX_IMAGE_BYTES, emptyErr: () => new Error('Image data is empty'), limitErr: () => new Error('Image exceeds the 8 MB limit') }) : null;
      if (src.startsWith('data:') && !dataUrl) throw new Error('Unsupported image format');
      const imgId = normalizeImageId(shot.imageId) || extractImageIdFromUrl(projectId, src);
      if (dataUrl) {
        const storedId = imgId || crypto.randomUUID();
        stmts.upsertImage.run(projectId, storedId, dataUrl.mimeType, dataUrl.imageData);
        existingIds.add(storedId); referenced.add(storedId); copy.imageId = storedId; copy.hasImage = true; delete copy.imageSrc;
      } else if (shot.hasImage !== false && imgId && existingIds.has(imgId)) {
        referenced.add(imgId); copy.imageId = imgId; copy.hasImage = true; delete copy.imageSrc;
      } else { delete copy.imageId; delete copy.imageSrc; copy.hasImage = false; }
      return copy;
    });
    for (const id of existingIds) { if (!referenced.has(id)) stmts.deleteImage.run(projectId, id); }
    return ensureCardIds(normalizeSingleIdShotUnits(normalized, { preferredUnitIds }).shots).shots;
  }

  const getLockRow = (pid) => stmts.getLockRow.get(pid) || null;
  function currentLock(pid) { const r = getLockRow(pid); if (!r) return null; if (r.expires_at <= Date.now()) { stmts.deleteLock.run(pid); return null; } return r; }
  function touchProjectPresence(pid, user, session, presenceId) {
    requireProjectAccess(pid, user, 'view', false);
    const id = requireClientId(presenceId), now = Date.now();
    stmts.deleteExpiredPresence.run(now); stmts.upsertPresence.run(pid, user.id, session.id, id, now, now + PROJECT_PRESENCE_MS);
    return { expiresAt: now + PROJECT_PRESENCE_MS };
  }
  const releaseProjectPresence = (pid, session, presenceId) => stmts.deletePresence.run(pid, session.id, requireClientId(presenceId));
  function listActivePresenceUserIds() { const now = Date.now(); stmts.deleteExpiredPresence.run(now); return stmts.listActivePresence.all(now).map((r) => Number(r.user_id)); }

  const publicLock = (r, sid = null) => (r ? { held: true, isMine: r.session_id === sid, userId: r.user_id, username: r.username, displayName: r.display_name, avatarUrl: buildAvatarUrl(r.user_id, r.avatar_updated_at), acquiredAt: r.acquired_at, heartbeatAt: r.heartbeat_at, expiresAt: r.expires_at } : { held: false, isMine: false });

  function acquireLock(projectId, user, session, force = false) {
    const project = requireProjectAccess(projectId, user, 'edit', false);
    const existing = currentLock(projectId);
    if (existing && existing.session_id !== session.id && !(force && roleCapabilities(project.access_role, user.isAdmin).canForceLock)) {
      throw new HttpError(423, 'Project is being edited by another user', 'project_locked', publicLock(existing, session.id));
    }
    const rawLease = randomToken();
    const now = Date.now();
    transaction(() => {
      stmts.upsertLock.run(projectId, user.id, session.id, tokenHash(rawLease), now, now, now + EDIT_LOCK_MS);
      if (existing && existing.session_id !== session.id) audit('edit_lock_forced', { actorUserId: user.id, projectId, metadata: { previousUserId: existing.user_id } });
    });
    return { leaseToken: rawLease, expiresAt: now + EDIT_LOCK_MS, version: project.version };
  }

  function leaseMatches(lock, session, rawLease) {
    if (!lock || lock.session_id !== session.id || !rawLease) return null;
    const supplied = tokenHash(rawLease);
    const expected = Buffer.from(lock.lease_token_hash);
    return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected) ? lock : null;
  }
  const validateLease = (projectId, session, rawLease) => leaseMatches(currentLock(projectId), session, rawLease);
  const editLockLostError = (projectId, session) => {
    const holder = currentLock(projectId);
    return new HttpError(423, 'Edit lock is no longer valid', 'edit_lock_lost', holder ? publicLock(holder, session.id) : null);
  };
  function heartbeatLock(projectId, user, session, rawLease) {
    requireProjectAccess(projectId, user, 'edit', false);
    // Renew untouched expired leases for the same holder so hidden tabs / sleeping laptops recover.
    if (!leaseMatches(getLockRow(projectId), session, rawLease)) throw editLockLostError(projectId, session);
    const now = Date.now();
    stmts.heartbeatLock.run(now, now + EDIT_LOCK_MS, projectId);
    return { expiresAt: now + EDIT_LOCK_MS };
  }
  const releaseLock = (projectId, session, rawLease) => { if (validateLease(projectId, session, rawLease)) stmts.deleteLock.run(projectId); };

  const publicItemLock = (r, cid = '') => ({
    itemKey: r.item_key, userId: r.user_id, username: r.username, displayName: r.display_name,
    avatarUrl: buildAvatarUrl(r.user_id, r.avatar_updated_at), clientId: r.client_id,
    isMine: Boolean(cid && r.client_id === cid), acquiredAt: r.acquired_at, heartbeatAt: r.heartbeat_at, expiresAt: r.expires_at
  });

  function listItemLocks(projectId, user, clientId = '') {
    requireProjectAccess(projectId, user, 'view', false);
    const now = Date.now();
    stmts.deleteExpiredItemLocks.run(projectId, now);
    return stmts.listActiveItemLocks.all(projectId, now).map((r) => publicItemLock(r, clientId));
  }

  function acquireItemLock(projectId, user, session, { itemKey, clientId, force = false } = {}) {
    const project = requireProjectAccess(projectId, user, 'edit', false);
    const key = normalizeItemKey(itemKey);
    if (!key) throw new HttpError(400, 'Item key is invalid', 'invalid_item_key');
    const cid = requireClientId(clientId);
    const caps = roleCapabilities(project.access_role, user.isAdmin);
    let lockRow = null;
    transaction(() => {
      const now = Date.now();
      stmts.deleteExpiredItemLocks.run(projectId, now);
      const existing = stmts.getItemLock.get(projectId, key) || null;
      if (existing && existing.client_id !== cid) {
        if (!force || !caps.canForceLock) throw new HttpError(423, 'Item is being edited by another user', 'item_locked', publicItemLock(existing, cid));
        audit('item_lock_forced', { actorUserId: user.id, projectId, metadata: { itemKey: key, previousUserId: existing.user_id, previousClientId: existing.client_id } });
      }
      stmts.upsertItemLock.run(projectId, key, user.id, session.id, cid, now, now, now + ITEM_LOCK_MS);
      lockRow = stmts.getItemLock.get(projectId, key) || null;
    });
    return { lock: publicItemLock(lockRow, cid), itemLocks: listItemLocks(projectId, user, cid) };
  }

  function heartbeatItemLocks(projectId, user, session, { clientId, itemKeys = null } = {}) {
    requireProjectAccess(projectId, user, 'edit', false);
    const cid = requireClientId(clientId);
    const now = Date.now();
    const expiresAt = now + ITEM_LOCK_MS;
    transaction(() => {
      stmts.deleteExpiredItemLocks.run(projectId, now);
      if (Array.isArray(itemKeys)) {
        for (const k of new Set(itemKeys.map((x) => normalizeItemKey(x)).filter(Boolean))) stmts.heartbeatItemLockKey.run(now, expiresAt, projectId, session.id, cid, k);
      } else stmts.heartbeatAllItemLocks.run(now, expiresAt, projectId, session.id, cid);
    });
    return { expiresAt, itemLocks: listItemLocks(projectId, user, cid) };
  }

  function releaseItemLock(projectId, user, session, { itemKey = '', clientId } = {}) {
    const cid = requireClientId(clientId);
    const key = itemKey ? normalizeItemKey(itemKey) : '';
    if (itemKey && !key) throw new HttpError(400, 'Item key is invalid', 'invalid_item_key');
    if (key) stmts.deleteItemLockKey.run(projectId, session.id, cid, key);
    else stmts.deleteClientItemLocks.run(projectId, session.id, cid);
    try { return listItemLocks(projectId, user, cid); } catch { return []; }
  }

  function commitProjectVersion(projectId, user, session, expectedVersion, { name, scene, aspectRatio, normalizedShots, rundownSource }, currentRow = null) {
    const normalizedRundown = normalizeRundown(rundownSource, collectValidShotUnitIds(normalizedShots));
    const res = stmts.updateProject.run(name, scene, aspectRatio, JSON.stringify(normalizedShots), JSON.stringify(normalizedRundown), projectId, expectedVersion);
    if (Number(res.changes) !== 1) throw new HttpError(409, 'Project was changed by another editor', 'version_conflict');
    const updatedRow = getProjectAccess(projectId, user, false) || currentRow;
    return { updatedRow, detail: toProjectDetail(updatedRow, user, { lock: publicLock(currentLock(projectId), session.id), parsedShots: normalizedShots, parsedRundown: normalizedRundown }), normalizedRundown };
  }

  function applyProjectOps(projectId, user, session, { clientId, ops } = {}) {
    requireProjectAccess(projectId, user, 'edit', false);
    const cid = requireClientId(clientId);
    if (!Array.isArray(ops) || ops.length < 1 || ops.length > 2000) throw new HttpError(400, 'Operation batch is invalid', 'invalid_op');

    const { updatedRow, detail, normalizedRundown, normalizedShots, appliedOps } = transaction(() => {
      const current = getProjectAccess(projectId, user, false);
      if (!current) throw new HttpError(404, 'Project not found', 'project_not_found');
      const existingEditLock = currentLock(projectId);
      if (existingEditLock && existingEditLock.session_id !== session.id) {
        throw new HttpError(423, 'Project is being edited by another user', 'project_locked', publicLock(existingEditLock, session.id));
      }
      stmts.deleteExpiredItemLocks.run(projectId, Date.now());
      const foreignLocks = new Map();
      for (const row of stmts.listProjectItemLocks.all(projectId)) { if (row.client_id !== cid) foreignLocks.set(row.item_key, row); }
      const assertUnlocked = (key) => { if (foreignLocks.has(key)) throw new HttpError(423, 'Item is being edited by another user', 'item_locked', publicItemLock(foreignLocks.get(key), cid)); };

      const cached = parsedProjectCache.get(projectId);
      const bodyRow = cached && cached.version === current.version ? null : stmts.getProjectBody.get(projectId);
      let shots = bodyRow ? ensureCardIds(safeParseShots(bodyRow.shots_json)).shots : cached.shots.slice();
      let rundownSource = bodyRow ? bodyRow.rundown_json : cached.rundown;
      let { name, scene } = current, aspectRatio = current.aspect_ratio;
      const lockedCardUnitBefore = new Map();
      for (const s of shots) { if (s && typeof s === 'object' && !isSceneDividerShot(s) && s.cardId && foreignLocks.has(`card:${s.cardId}`)) lockedCardUnitBefore.set(s.cardId, s.shotUnitId); }

      const txAppliedOps = [];
      for (const op of ops) {
        const type = op && typeof op === 'object' ? op.type : '';
        if (type === 'update-meta') {
          assertUnlocked('meta');
          if (op.name !== undefined && op.name !== null) name = String(op.name).trim() || '未命名项目';
          if (op.scene !== undefined && op.scene !== null) scene = String(op.scene);
          if (op.aspectRatio !== undefined && op.aspectRatio !== null) aspectRatio = String(op.aspectRatio) || '16/9';
          txAppliedOps.push(op);
        } else if (type === 'upsert-item') {
          if (!op.item || typeof op.item !== 'object' || Array.isArray(op.item)) throw new HttpError(400, 'Operation item is invalid', 'invalid_op');
          const item = { ...op.item };
          let cardId = typeof item.cardId === 'string' ? item.cardId.trim() : '';
          if (!STABLE_ID_PATTERN.test(cardId)) {
            const pfx = item.type === 'scene-divider' ? 'div-' : 'card-';
            do { cardId = `${pfx}${crypto.randomUUID()}`; } while (findCardIdx(shots, cardId) >= 0);
          }
          item.cardId = cardId;
          assertUnlocked(`card:${cardId}`);
          txAppliedOps.push({ ...op, item });
          const existingIdx = findCardIdx(shots, cardId);
          if (existingIdx >= 0) { shots[existingIdx] = item; continue; }
          let insertIdx = op.afterCardId ? findCardIdx(shots, op.afterCardId) : -1;
          if (insertIdx >= 0) insertIdx += 1;
          else if (op.beforeCardId) insertIdx = findCardIdx(shots, op.beforeCardId);
          const hasReqIdx = op.insertIndex !== undefined && op.insertIndex !== null && op.insertIndex !== '' && typeof op.insertIndex !== 'boolean';
          if (insertIdx < 0 && hasReqIdx && Number.isInteger(Number(op.insertIndex))) insertIdx = Math.max(0, Math.min(shots.length, Number(op.insertIndex)));
          shots.splice(insertIdx < 0 ? shots.length : insertIdx, 0, item);
        } else if (type === 'delete-items') {
          if (!Array.isArray(op.cardIds) || !op.cardIds.length || op.cardIds.some((id) => typeof id !== 'string' || !STABLE_ID_PATTERN.test(id.trim()))) throw new HttpError(400, 'Operation card ids are invalid', 'invalid_op');
          const targetIds = new Set(op.cardIds.map((id) => id.trim()));
          targetIds.forEach((id) => assertUnlocked(`card:${id}`));
          shots = shots.filter((s) => !(s && typeof s === 'object' && targetIds.has(s.cardId)));
          txAppliedOps.push(op);
        } else if (type === 'reorder-items') {
          assertUnlocked('order');
          if (!Array.isArray(op.orderedCardIds)) throw new HttpError(400, 'Operation order is invalid', 'invalid_op');
          shots = reorderShotsLinear(shots, op.orderedCardIds);
          txAppliedOps.push(op);
        } else if (type === 'update-group' || type === 'ungroup-cards') {
          if (!Array.isArray(op.cardIds) || !op.cardIds.length) throw new HttpError(400, 'Operation card ids are invalid', 'invalid_op');
          const shotUnitId = type === 'update-group' ? (typeof op.shotUnitId === 'string' ? op.shotUnitId.trim() : '') : '';
          if (type === 'update-group' && !STABLE_ID_PATTERN.test(shotUnitId)) throw new HttpError(400, 'Operation shot unit id is invalid', 'invalid_op');
          const targetIds = new Set(op.cardIds.filter((id) => typeof id === 'string').map((id) => id.trim()));
          targetIds.forEach((id) => assertUnlocked(`card:${id}`));
          const affectedUnits = new Set(shotUnitId ? [shotUnitId] : []);
          for (const s of shots) { if (s && typeof s === 'object' && !isSceneDividerShot(s) && targetIds.has(s.cardId) && s.shotUnitId) affectedUnits.add(s.shotUnitId); }
          if (affectedUnits.size) { for (const s of shots) { if (s && typeof s === 'object' && !isSceneDividerShot(s) && s.shotUnitId && affectedUnits.has(s.shotUnitId)) assertUnlocked(`card:${s.cardId}`); } }
          shots = shots.map((s) => (!s || typeof s !== 'object' || s.type === 'scene-divider' || !targetIds.has(s.cardId) ? s : { ...s, shotUnitId: type === 'update-group' ? shotUnitId : crypto.randomUUID() }));
          txAppliedOps.push(op);
        } else if (type === 'update-rundown') { assertUnlocked('rundown'); rundownSource = op.rundown; txAppliedOps.push(op); }
        else throw new HttpError(400, 'Unsupported operation type', 'invalid_op');
      }

      const normalizedShots = normalizeShotsForStorage(projectId, shots, collectRundownShotUnitIds(rundownSource));
      if (lockedCardUnitBefore.size) {
        const afterUnits = new Map();
        for (const s of normalizedShots) { if (s && typeof s === 'object' && !isSceneDividerShot(s) && s.cardId) afterUnits.set(s.cardId, s.shotUnitId); }
        for (const [cardId, beforeUnitId] of lockedCardUnitBefore) {
          if (!afterUnits.has(cardId) || afterUnits.get(cardId) !== beforeUnitId) throw new HttpError(423, 'Item is being edited by another user', 'item_locked', publicItemLock(foreignLocks.get(`card:${cardId}`), cid));
        }
      }
      return { ...commitProjectVersion(projectId, user, session, current.version, { name, scene, aspectRatio, normalizedShots, rundownSource }, current), normalizedShots, appliedOps: txAppliedOps };
    });

    cacheProjectState(projectId, updatedRow.version, normalizedShots, normalizedRundown);
    return { project: detail, itemLocks: listItemLocks(projectId, user, cid), appliedOps };
  }

  function saveProject(projectId, user, session, rawLease, payload) {
    const { updatedRow, detail, normalizedShots, normalizedRundown } = transaction(() => {
      const hasBody = Array.isArray(payload.shots) && Object.prototype.hasOwnProperty.call(payload, 'rundown');
      const current = requireProjectAccess(projectId, user, 'edit', !hasBody);
      if (!validateLease(projectId, session, rawLease)) throw editLockLostError(projectId, session);
      stmts.deleteExpiredItemLocks.run(projectId, Date.now());
      const foreignItemLock = stmts.findForeignSessionItemLock.get(projectId, session.id);
      if (foreignItemLock) throw new HttpError(423, 'Project has items locked by another collaborator', 'item_locked', publicItemLock(foreignItemLock, ''));
      const baseVersion = Number(payload.baseVersion);
      if (!Number.isInteger(baseVersion) || baseVersion !== current.version) throw new HttpError(409, 'Project was changed by another editor', 'version_conflict', { currentVersion: current.version });
      const name = String(payload.name ?? current.name).trim() || '未命名项目';
      const scene = String(payload.scene ?? current.scene);
      const aspectRatio = String(payload.aspectRatio ?? current.aspect_ratio) || '16/9';
      const shots = Array.isArray(payload.shots) ? payload.shots : safeParseShots(current.shots_json);
      const rundownSource = Object.prototype.hasOwnProperty.call(payload, 'rundown') ? payload.rundown : current.rundown_json;
      const normalizedShots = normalizeShotsForStorage(projectId, shots, collectRundownShotUnitIds(rundownSource));
      return { ...commitProjectVersion(projectId, user, session, baseVersion, { name, scene, aspectRatio, normalizedShots, rundownSource }, current), normalizedShots };
    });
    cacheProjectState(projectId, updatedRow.version, normalizedShots, normalizedRundown);
    return detail;
  }

  function deleteProject(projectId, user) {
    requireProjectAccess(projectId, user, 'delete', false);
    transaction(() => { audit('project_deleted', { actorUserId: user.id, projectId, metadata: { deletedProjectId: projectId } }); stmts.deleteProject.run(projectId); });
    projectSummaryCache.delete(projectId); parsedProjectCache.delete(projectId);
  }

  const listMembers = (projectId, user) => { requireProjectAccess(projectId, user, 'manage'); return stmts.listMembers.all(projectId).map((r) => ({ id: r.id, username: r.username, displayName: r.display_name, role: r.role, createdAt: r.created_at, updatedAt: r.updated_at })); };
  const listMemberCandidates = (projectId, user) => { requireProjectAccess(projectId, user, 'manage'); return stmts.listMemberCandidates.all(projectId, user.id).map((r) => ({ id: r.id, username: r.username, displayName: r.display_name, role: r.role || null })); };

  const clearProjectUserLocks = (pid, uid) => { stmts.deleteProjectUserEditLock.run(pid, uid); stmts.deleteProjectUserItemLocks.run(pid, uid); };

  function addOrUpdateMembers(projectId, user, usernames, role) {
    requireProjectAccess(projectId, user, 'manage');
    if (!['editor', 'viewer'].includes(role)) throw new HttpError(400, 'Invalid member role', 'invalid_role');
    const now = Date.now();
    transaction(() => {
      for (const username of new Set(usernames)) {
        const target = getUserByUsername(username);
        if (!target || !target.is_active || target.id === user.id) throw new HttpError(404, 'Account is unavailable', 'account_unavailable');
        const existing = stmts.getMemberRole.get(projectId, target.id);
        if (existing?.role === 'owner') throw new HttpError(409, 'Project owner role cannot be changed here', 'owner_role_protected');
        stmts.upsertMember.run(projectId, target.id, role, user.id, now, now);
        if (role === 'viewer') clearProjectUserLocks(projectId, target.id);
        audit(existing ? 'project_member_updated' : 'project_member_added', { actorUserId: user.id, targetUserId: target.id, projectId, metadata: { role } });
      }
    });
    return listMembers(projectId, user);
  }
  const addOrUpdateMember = (projectId, user, username, role) => addOrUpdateMembers(projectId, user, [username], role);

  function removeMember(projectId, user, targetUserId) {
    requireProjectAccess(projectId, user, 'manage');
    const existing = stmts.getMemberRole.get(projectId, targetUserId);
    if (!existing) throw new HttpError(404, 'Member not found', 'member_not_found');
    if (existing.role === 'owner') throw new HttpError(409, 'Project owner cannot be removed', 'owner_role_protected');
    transaction(() => {
      stmts.deleteMember.run(projectId, targetUserId); clearProjectUserLocks(projectId, targetUserId);
      audit('project_member_removed', { actorUserId: user.id, targetUserId, projectId });
    });
  }

  function transferOwnership(projectId, user, targetUsername) {
    const project = requireProjectAccess(projectId, user, 'manage');
    const target = getUserByUsername(targetUsername);
    if (!target || !target.is_active) throw new HttpError(404, 'Account is unavailable', 'account_unavailable');
    const oldOwner = stmts.getOwnerMember.get(projectId);
    if (!oldOwner || oldOwner.user_id === target.id) throw new HttpError(409, 'Ownership transfer target is invalid', 'invalid_transfer_target');
    const now = Date.now();
    transaction(() => {
      stmts.demoteOwner.run(now, projectId);
      stmts.upsertMember.run(projectId, target.id, 'owner', user.id, now, now);
      audit('project_ownership_transferred', { actorUserId: user.id, targetUserId: target.id, projectId, metadata: { previousOwnerUserId: oldOwner.user_id, adminOverride: Boolean(user.isAdmin && project.access_role !== 'owner') } });
    });
  }

  const listShareLinks = (projectId, user) => { requireProjectAccess(projectId, user, 'manage'); return stmts.listShareLinks.all(projectId).map((r) => ({ id: r.id, displayNumber: r.display_number, token: r.reusable_token, label: r.label, createdAt: r.created_at, expiresAt: r.expires_at, revokedAt: r.revoked_at, lastUsedAt: r.last_used_at })); };

  function createShareLink(projectId, user, payload) {
    requireProjectAccess(projectId, user, 'manage');
    const label = String(payload.label || '').trim().slice(0, 80), now = Date.now();
    const expiresAt = payload.expiresAt === undefined ? now + 7 * 24 * 60 * 60 * 1000 : (payload.expiresAt === null ? null : Number(payload.expiresAt));
    if (expiresAt !== null && (!Number.isInteger(expiresAt) || expiresAt <= now)) throw new HttpError(400, 'Share link expiry must be in the future', 'invalid_expiry');
    if (expiresAt !== null && expiresAt > now + 90 * 24 * 60 * 60 * 1000 + 60_000) throw new HttpError(400, 'Share link expiry cannot exceed 90 days', 'invalid_expiry');
    const rawToken = randomToken(); let id, displayNumber;
    transaction(() => {
      displayNumber = Number(stmts.nextShareDisplayNum.get(projectId).next_number);
      id = Number(stmts.insertShareLink.run(projectId, tokenHash(rawToken), rawToken, displayNumber, label, user.id, now, expiresAt).lastInsertRowid);
      audit('share_link_created', { actorUserId: user.id, projectId, shareLinkId: id, metadata: { expiresAt } });
      stmts.pruneShareLinks.run(projectId, projectId);
    });
    return { id, displayNumber, label, token: rawToken, createdAt: now, expiresAt };
  }

  function revokeShareLink(projectId, user, linkId) {
    requireProjectAccess(projectId, user, 'manage');
    transaction(() => {
      if (Number(stmts.revokeShareLink.run(Date.now(), linkId, projectId).changes) !== 1) throw new HttpError(404, 'Share link not found', 'share_link_not_found');
      audit('share_link_revoked', { actorUserId: user.id, projectId, shareLinkId: linkId });
    });
  }

  function getShare(rawToken) {
    if (!rawToken) return null;
    const now = Date.now(), row = stmts.getShare.get(tokenHash(rawToken), rawToken, now);
    if (!row) return null;
    if (!row.last_used_at || now - row.last_used_at >= 5 * 60 * 1000) stmts.touchShare.run(now, row.id);
    return row;
  }
  const getSharedProject = (share) => { const r = stmts.getProjectRow.get(share.project_id); return r ? toProjectDetail(r, null, { share: true }) : null; };
  const listUsers = () => stmts.listUsers.all().map((r) => ({ id: r.id, username: r.username, displayName: r.display_name, isAdmin: r.username === 'admin' && Boolean(r.is_admin), isActive: Boolean(r.is_active), mustChangePassword: Boolean(r.must_change_password), createdAt: r.created_at, lastLoginAt: r.last_login_at, ownedProjects: r.owned_projects }));

  function createUser(actor, { username, displayName, passwordHash }) {
    const now = Date.now();
    return withUniqueConflict(() => { const id = Number(stmts.insertUser.run(username, displayName || username, passwordHash, 1, now, now, now).lastInsertRowid); audit('user_created', { actorUserId: actor.id, targetUserId: id, metadata: { isAdmin: false } }); return id; });
  }
  function registerUser({ username, displayName, passwordHash, source }) {
    const now = Date.now();
    return withUniqueConflict(() => transaction(() => { const id = Number(stmts.insertUser.run(username, displayName, passwordHash, 0, now, now, now).lastInsertRowid); audit('user_self_registered', { actorUserId: id, targetUserId: id, metadata: { source } }); return getUserByUsername(username); }));
  }

  function updateUser(actor, targetUserId, payload) {
    const target = stmts.getUserById.get(targetUserId);
    if (!target) throw new HttpError(404, 'Account not found', 'account_not_found');
    if (targetUserId === actor.id && (payload.username !== undefined || payload.displayName !== undefined)) throw new HttpError(409, 'You cannot edit your own account identity', 'cannot_edit_self_identity');
    if (payload.isAdmin !== undefined) throw new HttpError(409, 'Administrator status is fixed', 'admin_status_fixed');
    if (payload.isActive !== undefined) throw new HttpError(409, 'Accounts must be deleted instead of disabled', 'account_status_fixed');
    const username = payload.username !== undefined ? normalizeUsername(payload.username) : target.username;
    if (!username) throw new HttpError(400, 'Username format is invalid', 'invalid_username');
    const displayName = String(payload.displayName ?? target.display_name).trim().slice(0, 80) || username, usernameChanged = username !== target.username;
    withUniqueConflict(() => transaction(() => {
      stmts.updateUserIdentity.run(username, displayName, usernameChanged ? 1 : 0, Date.now(), targetUserId);
      if (usernameChanged) revokeUserSessions(targetUserId);
      audit('user_updated', { actorUserId: actor.id, targetUserId, metadata: { active: Boolean(target.is_active), isAdmin: target.username === 'admin' && Boolean(target.is_admin), before: { username: target.username, displayName: target.display_name }, after: { username, displayName } } });
    }));
  }

  function deleteUser(actor, targetUserId) {
    const target = stmts.getUserById.get(targetUserId), admin = stmts.getActiveAdmin.get();
    if (!target) throw new HttpError(404, 'Account not found', 'account_not_found');
    if (!admin) throw new HttpError(409, 'The admin account is unavailable', 'admin_account_unavailable');
    if (target.id === admin.id || target.id === actor.id || target.username === 'admin') throw new HttpError(409, 'The admin account cannot be deleted', 'admin_account_protected');
    const ownedProjects = stmts.listOwnedProjectIds.all(targetUserId), now = Date.now();
    transaction(() => {
      for (const { project_id: projectId } of ownedProjects) {
        stmts.deleteMember.run(projectId, admin.id); stmts.transferOwnerRow.run(admin.id, actor.id, now, projectId, targetUserId);
        audit('project_ownership_transferred', { actorUserId: actor.id, targetUserId: admin.id, projectId, metadata: { previousOwnerUserId: targetUserId, accountDeletion: true } });
      }
      stmts.deleteUserMemberships.run(targetUserId); stmts.deleteItemLocksByUser.run(targetUserId);
      audit('user_deleted', { actorUserId: actor.id, targetUserId, metadata: { username: target.username, displayName: target.display_name, transferredProjects: ownedProjects.length, transferredToUserId: admin.id } });
      stmts.deleteUser.run(targetUserId);
    });
  }

  function resetUserPassword(actor, targetUserId, passwordHash) {
    const now = Date.now();
    if (Number(stmts.updateUserPassword.run(passwordHash, 1, now, now, targetUserId).changes) !== 1) throw new HttpError(404, 'Account not found', 'account_not_found');
    revokeUserSessions(targetUserId); audit('user_password_reset', { actorUserId: actor.id, targetUserId });
  }
  function changePassword(userId, passwordHash) { const now = Date.now(); stmts.updateUserPassword.run(passwordHash, 0, now, now, userId); revokeUserSessions(userId); audit('password_changed', { actorUserId: userId, targetUserId: userId }); }
  const getUserAvatar = (uid) => { const r = stmts.getUserAvatar.get(uid); return r && r.avatar_data ? r : null; };
  const getUserAvatarMeta = (uid) => { const r = stmts.getUserAvatarMeta.get(uid); return r && r.byte_len ? r : null; };
  function updateUserAvatar(uid, { mimeType, imageData }) { const now = Date.now(); stmts.updateUserAvatar.run(mimeType, imageData, now, now, uid); audit('user_avatar_updated', { actorUserId: uid, targetUserId: uid }); return { avatarUrl: buildAvatarUrl(uid, now) }; }
  function removeUserAvatar(uid) { stmts.removeUserAvatar.run(Date.now(), uid); audit('user_avatar_removed', { actorUserId: uid, targetUserId: uid }); return { avatarUrl: '' }; }

  return {
    db, audit, publicUser, getUserByUsername, getUserProfile, createSession, getSession, revokeSession, revokeUserSessions,
    listProjects, getProjectAccess, requireProjectAccess, createProject,
    getImage: (pid, iid) => stmts.getImage.get(pid, iid) || null, getImageMeta: (pid, iid) => stmts.getImageMeta.get(pid, iid) || null,
    getProjectDetail: (pid, user, sid) => {
      const meta = requireProjectAccess(pid, user, 'view', false);
      const cached = parsedProjectCache.get(pid);
      if (cached && cached.version === meta.version) return toProjectDetail(meta, user, { lock: publicLock(currentLock(pid), sid), parsedShots: cached.shots, parsedRundown: cached.rundown });
      return toProjectDetail(getProjectAccess(pid, user, true), user, { lock: publicLock(currentLock(pid), sid) });
    },
    acquireLock, heartbeatLock, releaseLock, saveProject, deleteProject, listItemLocks, acquireItemLock, heartbeatItemLocks, releaseItemLock, applyProjectOps,
    touchProjectPresence, releaseProjectPresence, listActivePresenceUserIds, listMembers, addOrUpdateMember, addOrUpdateMembers, listMemberCandidates,
    removeMember, transferOwnership, listShareLinks, createShareLink, revokeShareLink, getShare, getSharedProject, listUsers, createUser, registerUser,
    updateUser, deleteUser, resetUserPassword, changePassword, getUserAvatar, getUserAvatarMeta, updateUserAvatar, removeUserAvatar, close() { db.close(); }
  };
}

function applySecurityHeaders(response, secure) {
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  if (secure) response.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

const sendJson = (res, status, payload, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(payload)); };
const sendEmpty = (res, status, headers = {}) => { res.writeHead(status, headers); res.end(); };

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0; let exceeded = false;
    request.on('data', (chunk) => { size += chunk.length; if (size > MAX_REQUEST_BYTES) { exceeded = true; chunks.length = 0; return; } chunks.push(chunk); });
    request.on('end', () => {
      if (exceeded) return reject(new HttpError(413, 'Request body exceeds the 20 MB limit', 'request_too_large'));
      if (!size) return resolve({});
      if (String(request.headers['content-type'] || '').split(';', 1)[0].trim() !== 'application/json') return reject(new HttpError(415, 'Request must use application/json', 'invalid_content_type'));
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(400, 'Request body is not valid JSON', 'invalid_json')); }
    });
    request.on('error', reject);
  });
}
const etagMatches = (req, etag) => { const h = req.headers['if-none-match']; return Boolean(h && (h === etag || String(h).split(',').some((p) => p.trim() === etag))); };
function sendConditionalBinary(req, res, { etag, cacheControl, extraHeaders = {}, loadBody }) {
  if (etagMatches(req, etag)) return sendEmpty(res, 304, { ETag: etag, 'Cache-Control': cacheControl, ...extraHeaders });
  const body = loadBody(); if (!body) throw new HttpError(404, 'Resource not found', 'not_found');
  res.writeHead(200, { 'Content-Type': body.mimeType, 'Cache-Control': cacheControl, ETag: etag, ...extraHeaders }); res.end(Buffer.from(body.data));
}
function safeStaticFile(publicDir, pathname) {
  let decoded; try { decoded = decodeURIComponent(pathname); } catch { return null; }
  const filePath = path.resolve(publicDir, decoded.replace(/^\/+/, '')), root = path.resolve(publicDir);
  return filePath === root || filePath.startsWith(`${root}${path.sep}`) ? filePath : null;
}
const statFile = (filePath) => { try { const st = statSync(filePath); return st.isFile() ? st : null; } catch { return null; } };
const staticCache = new Map();
function sendStaticFile(request, response, filePath, st = statSync(filePath)) {
  const ext = path.extname(filePath).toLowerCase(), contentType = MIME_TYPES.get(ext) || 'application/octet-stream';
  const etag = `"f-${Math.trunc(st.mtimeMs).toString(36)}-${st.size.toString(36)}"`, baseHeaders = { 'Cache-Control': 'no-cache', ETag: etag, Vary: 'Accept-Encoding' };
  if (etagMatches(request, etag)) return sendEmpty(response, 304, baseHeaders);
  if (st.size <= STATIC_CACHE_MAX_BYTES) {
    let entry = staticCache.get(filePath);
    if (!entry || entry.mtimeMs !== st.mtimeMs || entry.size !== st.size) {
      const raw = fs.readFileSync(filePath);
      entry = { mtimeMs: st.mtimeMs, size: st.size, etag, contentType, raw, gzip: COMPRESSIBLE_EXTS.has(ext) ? zlib.gzipSync(raw) : null };
      if (staticCache.size > 128) staticCache.clear();
      staticCache.set(filePath, entry);
    }
    const useGzip = Boolean(entry.gzip) && /\bgzip\b/i.test(String(request.headers['accept-encoding'] || '')), body = useGzip ? entry.gzip : entry.raw;
    const headers = { ...baseHeaders, 'Content-Type': entry.contentType, 'Content-Length': body.length, ...(useGzip ? { 'Content-Encoding': 'gzip' } : {}) };
    response.writeHead(200, headers); return response.end(request.method === 'HEAD' ? undefined : body);
  }
  response.writeHead(200, { ...baseHeaders, 'Content-Type': contentType, 'Content-Length': st.size });
  if (request.method === 'HEAD') return response.end();
  const stream = createReadStream(filePath); stream.on('error', () => response.destroy()); stream.pipe(response);
}

function createStoryboardApplication({
  databasePath = DEFAULT_DB_PATH, publicDir = DEFAULT_PUBLIC_DIR, publicOrigin = 'http://localhost:5199',
  allowedOrigins = [publicOrigin], secureCookies = publicOrigin.startsWith('https://'), passwordParams = {},
  loginRateLimiter = new LoginRateLimiter(), registrationRateLimiter = new RegistrationRateLimiter(),
  registrationEnabled = process.env.STORYBOARD_ALLOW_REGISTRATION !== '0'
} = {}) {
  const store = createStoryboardStore(databasePath);
  const projectSubscribers = new Map();

  function broadcastProjectEvent(projectId, eventName, payloadOrBuilder) {
    const subscribers = projectSubscribers.get(projectId);
    if (!subscribers || !subscribers.size) return;
    const isBuilder = typeof payloadOrBuilder === 'function';
    const staticFrame = isBuilder ? '' : `event: ${eventName}\ndata: ${JSON.stringify(payloadOrBuilder)}\n\n`;
    const serializedCache = isBuilder ? new Map() : null;
    for (const sub of [...subscribers]) {
      let frame = staticFrame;
      if (isBuilder) {
        const payload = payloadOrBuilder(sub);
        frame = serializedCache.get(payload);
        if (frame === undefined) { frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`; serializedCache.set(payload, frame); }
      }
      try { sub.response.write(frame); } catch { if (sub.timer) clearInterval(sub.timer); subscribers.delete(sub); try { sub.response.destroy(); } catch {} }
    }
    if (!subscribers.size) projectSubscribers.delete(projectId);
  }

  function buildCollaboratorsList(projectId) {
    const byUser = new Map();
    for (const s of (projectSubscribers.get(projectId) || [])) {
      const ex = byUser.get(s.user.id);
      if (ex) { ex.clientCount += 1; continue; }
      byUser.set(s.user.id, { userId: s.user.id, username: s.user.username, displayName: s.user.displayName, avatarUrl: buildAvatarUrl(s.user.id, s.user.avatarUpdatedAt), canEdit: Boolean(s.canEdit), clientCount: 1 });
    }
    return [...byUser.values()];
  }

  function refreshCollaboratorProfile(userId) {
    const fresh = store.getUserProfile(userId);
    if (!fresh) return;
    for (const [projectId, subs] of projectSubscribers.entries()) {
      let touched = false;
      for (const s of subs) { if (s.user.id === userId) { s.user.username = fresh.username; s.user.displayName = fresh.display_name; s.user.avatarUpdatedAt = fresh.avatar_updated_at || null; touched = true; } }
      if (touched) broadcastProjectEvent(projectId, 'collaborators', { collaborators: buildCollaboratorsList(projectId) });
    }
  }

  function closeProjectEventStreams() {
    for (const subs of [...projectSubscribers.values()]) { for (const s of [...subs]) { if (s.timer) clearInterval(s.timer); try { s.response.end(); } catch {} } }
    projectSubscribers.clear();
  }

  function authenticate(request, { allowPasswordChange = false } = {}) {
    const rawToken = parseCookies(request.headers.cookie)[SESSION_COOKIE];
    const session = store.getSession(rawToken);
    if (!session) throw new HttpError(401, 'Authentication required', 'authentication_required');
    if (session.mustChangePassword && !allowPasswordChange) throw new HttpError(403, 'Password change is required', 'password_change_required');
    return { session, rawToken, user: { id: session.userId, username: session.username, displayName: session.displayName, isAdmin: session.isAdmin, mustChangePassword: session.mustChangePassword, avatarUpdatedAt: session.avatarUpdatedAt } };
  }

  function validateRequestOrigin(request) {
    if (String(request.headers['sec-fetch-site'] || '') === 'cross-site') throw new HttpError(403, 'Cross-site request rejected', 'cross_site_rejected');
    const origin = request.headers.origin;
    if (!origin || allowedOrigins.includes(origin)) return;
    const hostName = (v) => String(v || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
    let originName = '';
    try { originName = new URL(origin).hostname.toLowerCase(); } catch {}
    if (originName && [request.headers.host, request.headers['x-forwarded-host']].map(hostName).filter(Boolean).includes(originName)) return;
    console.warn(`  拒绝来源 ${origin}（Host: ${request.headers.host || '-'}，X-Forwarded-Host: ${request.headers['x-forwarded-host'] || '-'}）`);
    throw new HttpError(403, 'Request origin is not allowed', 'origin_rejected', { origin, host: request.headers.host || null });
  }

  function requireCsrf(request, auth) {
    validateRequestOrigin(request);
    const supplied = String(request.headers['x-csrf-token'] || '');
    const actual = tokenHash(supplied);
    const expected = auth.session.csrfTokenHash;
    if (!supplied || actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) throw new HttpError(403, 'CSRF validation failed', 'csrf_failed');
  }

  const requestIp = (req) => String(req.socket.remoteAddress || 'unknown');
  const sessionPayload = (auth) => ({
    user: store.publicUser({ id: auth.user.id, username: auth.user.username, display_name: auth.user.displayName, is_admin: auth.user.isAdmin, is_active: true, must_change_password: auth.user.mustChangePassword, avatar_updated_at: auth.user.avatarUpdatedAt }),
    csrfToken: deriveCsrfToken(auth.rawToken), insecureHttp: !secureCookies
  });

  const broadcastItemLocks = (projectId, itemLocks) => broadcastProjectEvent(projectId, 'locks', (sub) => ({
    itemLocks: itemLocks.map((lock) => ({ ...lock, isMine: Boolean(sub.clientId && lock.clientId === sub.clientId) }))
  }));

  function broadcastProjectUpdated(projectId, auth, clientId, ops, project, allowDelta = false) {
    const base = { version: project.version, updatedAt: project.updatedAt, actorUserId: auth.user.id, actorClientId: clientId, actorName: auth.user.displayName, actorAvatarUrl: buildAvatarUrl(auth.user.id, auth.user.avatarUpdatedAt), ops };
    if (!allowDelta) return broadcastProjectEvent(projectId, 'project-updated', { ...base, project });
    const deltaMeta = { id: project.id, name: project.name, scene: project.scene, aspectRatio: project.aspectRatio, version: project.version, updatedAt: project.updatedAt };
    let fullPayload = null;
    let deltaPayload = null;
    broadcastProjectEvent(projectId, 'project-updated', (sub) => (sub.mode === 'delta' ? (deltaPayload || (deltaPayload = { ...base, project: deltaMeta })) : (fullPayload || (fullPayload = { ...base, project }))));
  }

  function serveProjectImage(req, res, projectId, rawImageId) {
    let imageId = null;
    try { imageId = normalizeImageId(decodeURIComponent(rawImageId)); } catch {}
    if (!projectId || !imageId) throw new HttpError(404, 'Image not found', 'image_not_found');
    const meta = store.getImageMeta(projectId, imageId);
    if (!meta) throw new HttpError(404, 'Image not found', 'image_not_found');
    return sendConditionalBinary(req, res, {
      etag: `"img-${projectId}-${imageId}-${meta.updated_at}-${meta.byte_len}"`,
      cacheControl: 'private, no-store',
      loadBody: () => { const img = store.getImage(projectId, imageId); return img ? { mimeType: img.mime_type, data: img.image_data } : null; }
    });
  }

  function handleSseSubscribe({ req, res, url, auth, projectId }) {
    const currentProject = store.requireProjectAccess(projectId, auth.user, 'view', false);
    const clientId = url.searchParams.get('clientId') || '';
    const mode = url.searchParams.get('mode') === 'full' ? 'full' : 'delta';
    const canEdit = roleCapabilities(currentProject.access_role, auth.user.isAdmin).canEdit;
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders?.();
    const subscriber = { response: res, user: auth.user, clientId, mode, canEdit, timer: null };
    if (!projectSubscribers.has(projectId)) projectSubscribers.set(projectId, new Set());
    projectSubscribers.get(projectId).add(subscriber);
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (subscriber.timer) clearInterval(subscriber.timer);
      const subs = projectSubscribers.get(projectId);
      if (subs) { subs.delete(subscriber); if (subs.size === 0) projectSubscribers.delete(projectId); }
      broadcastProjectEvent(projectId, 'collaborators', { collaborators: buildCollaboratorsList(projectId) });
    };
    try {
      const itemLocks = store.listItemLocks(projectId, auth.user, clientId);
      res.write(`event: init\ndata: ${JSON.stringify({ version: currentProject.version, collaborators: buildCollaboratorsList(projectId), itemLocks })}\n\n`);
      broadcastProjectEvent(projectId, 'collaborators', { collaborators: buildCollaboratorsList(projectId) });
    } catch (error) { cleanup(); throw error; }
    subscriber.timer = setInterval(() => { try { res.write(': ping\n\n'); } catch { cleanup(); } }, 25000);
    subscriber.timer.unref?.();
    res.on('error', cleanup); req.on('close', cleanup); req.on('error', cleanup);
  }

  function issueSession(req, res, user, status, ip, via = '') {
    const rawToken = randomToken(), csrfToken = deriveCsrfToken(rawToken);
    store.createSession(user, rawToken, csrfToken, req.headers['user-agent'] || '');
    store.audit('login_succeeded', { actorUserId: user.id, metadata: via ? { source: stableHash(ip), via } : { source: stableHash(ip) } });
    return sendJson(res, status, { user: store.publicUser(user), csrfToken, insecureHttp: !secureCookies }, { 'Set-Cookie': serializeCookie(SESSION_COOKIE, rawToken, { secure: secureCookies, maxAge: SESSION_ABSOLUTE_MS / 1000 }) });
  }
  const clearSessionHeaders = () => ({ 'Set-Cookie': serializeCookie(SESSION_COOKIE, '', { secure: secureCookies, maxAge: 0 }) });

  const PUB = { auth: false }, CSRF = { csrf: true }, CJ = { csrf: true, json: true }, ADM = { admin: true }, AC = { admin: true, csrf: true }, ACJ = { admin: true, csrf: true, json: true }, AP = { allowPwd: true }, APC = { allowPwd: true, csrf: true }, APCJ = { allowPwd: true, csrf: true, json: true };
  const routes = [
    ['GET', '/api/health', PUB, ({ res }) => sendJson(res, 200, { ok: true, service: 'card-storyboard', schemaVersion: SCHEMA_VERSION })],
    ['GET', '/api/auth/config', PUB, ({ res }) => sendJson(res, 200, { registrationEnabled })],
    ['POST', '/api/auth/register', PUB, async ({ req, res }) => {
      if (!registrationEnabled) throw new HttpError(403, 'Registration is disabled', 'registration_disabled');
      validateRequestOrigin(req);
      const ip = requestIp(req), rate = registrationRateLimiter.consume(ip);
      if (!rate.allowed) throw new HttpError(429, 'Too many registration attempts', 'registration_rate_limited', null, { 'Retry-After': String(rate.retryAfterSeconds) });
      const payload = await readJson(req), username = normalizeUsername(payload.username);
      if (!username) throw new HttpError(400, 'Username format is invalid', 'invalid_username');
      if (typeof payload.displayName !== 'string') throw new HttpError(400, 'Display name is required', 'invalid_display_name');
      const displayName = payload.displayName.trim();
      if (!displayName || Array.from(displayName).length > 80) throw new HttpError(400, 'Display name must contain 1 to 80 characters', 'invalid_display_name');
      if (!validatePassword(payload.password)) throw new HttpError(400, 'Password must contain 12 to 128 characters', 'invalid_password');
      if (store.getUserByUsername(username)) throw new HttpError(409, 'Account is unavailable', 'account_unavailable');
      return issueSession(req, res, store.registerUser({ username, displayName, passwordHash: await hashPassword(payload.password, passwordParams), source: stableHash(ip) }), 201, ip, 'registration');
    }],
    ['POST', '/api/auth/login', PUB, async ({ req, res }) => {
      validateRequestOrigin(req);
      const payload = await readJson(req), username = normalizeUsername(payload.username) || String(payload.username || '').trim().toLowerCase().slice(0, 64), pwd = String(payload.password || ''), ip = requestIp(req);
      const rate = loginRateLimiter.check(ip, username);
      if (!rate.allowed) throw new HttpError(429, 'Too many login attempts', 'login_rate_limited', null, { 'Retry-After': String(rate.retryAfterSeconds) });
      const user = normalizeUsername(username) ? store.getUserByUsername(username) : null;
      const valid = user && user.is_active && Buffer.byteLength(pwd, 'utf8') <= 512 ? await verifyPassword(pwd, user.password_hash) : await performDummyPasswordCheck(pwd, passwordParams);
      if (!valid) { loginRateLimiter.recordFailure(ip, username); store.audit('login_failed', { targetUserId: user?.id || null, metadata: { source: stableHash(ip) } }); throw new HttpError(401, '用户名或密码错误', 'invalid_credentials'); }
      loginRateLimiter.clear(ip, username);
      return issueSession(req, res, user, 200, ip);
    }],
    ['GET', '/api/auth/session', AP, ({ res, auth }) => sendJson(res, 200, sessionPayload(auth))],
    ['POST', '/api/auth/logout', APC, ({ res, auth }) => { store.revokeSession(auth.session.id); return sendEmpty(res, 204, clearSessionHeaders()); }],
    ['POST', '/api/auth/change-password', APCJ, async ({ res, auth, body }) => {
      const user = store.getUserByUsername(auth.user.username);
      if (!await verifyPassword(String(body.currentPassword || ''), user.password_hash)) throw new HttpError(400, 'Current password is incorrect', 'current_password_incorrect');
      if (!validatePassword(body.newPassword)) throw new HttpError(400, 'New password must contain 12 to 128 characters', 'invalid_password');
      store.changePassword(user.id, await hashPassword(body.newPassword, passwordParams));
      return sendEmpty(res, 204, clearSessionHeaders());
    }],
    ['PUT', '/api/auth/avatar', APCJ, ({ res, auth, body }) => {
      const avatar = parseDataUrl(body.imageDataUrl, { maxBytes: MAX_AVATAR_BYTES, emptyErr: () => new HttpError(400, 'Avatar image data is empty', 'invalid_avatar'), limitErr: () => new HttpError(400, 'Avatar image exceeds the 2 MB limit', 'invalid_avatar') });
      if (!avatar) throw new HttpError(400, 'Avatar image format is invalid', 'invalid_avatar');
      const result = store.updateUserAvatar(auth.user.id, avatar);
      refreshCollaboratorProfile(auth.user.id);
      return sendJson(res, 200, result);
    }],
    ['DELETE', '/api/auth/avatar', APC, ({ res, auth }) => { const r = store.removeUserAvatar(auth.user.id); refreshCollaboratorProfile(auth.user.id); return sendJson(res, 200, r); }],
    ['GET', /^\/api\/users\/(\d+)\/avatar$/, AP, ({ req, res, match }) => {
      const userId = Number(match[1]), meta = store.getUserAvatarMeta(userId);
      if (!meta) throw new HttpError(404, 'Avatar not found', 'avatar_not_found');
      return sendConditionalBinary(req, res, { etag: `"av-${userId}-${meta.avatar_updated_at || 0}-${meta.byte_len}"`, cacheControl: 'private, max-age=3600', extraHeaders: { 'X-Content-Type-Options': 'nosniff' }, loadBody: () => { const av = store.getUserAvatar(userId); return av ? { mimeType: av.avatar_mime, data: av.avatar_data } : null; } });
    }],
    ['GET', '/api/admin/project-presence', ADM, ({ res }) => sendJson(res, 200, { userIds: store.listActivePresenceUserIds() })],
    ['GET', '/api/admin/users', ADM, ({ res }) => sendJson(res, 200, store.listUsers())],
    ['POST', '/api/admin/users', ACJ, async ({ res, auth, body }) => {
      const username = normalizeUsername(body.username);
      if (!username) throw new HttpError(400, 'Username format is invalid', 'invalid_username');
      if (body.isAdmin !== undefined) throw new HttpError(409, 'Administrator status is fixed', 'admin_status_fixed');
      return sendJson(res, 201, { id: store.createUser(auth.user, { username, displayName: String(body.displayName || '').trim().slice(0, 80), passwordHash: await hashTemporaryPassword(passwordParams) }) });
    }],
    ['PATCH', /^\/api\/admin\/users\/(\d+)$/, ACJ, ({ res, auth, match, body }) => { const uid = Number(match[1]); store.updateUser(auth.user, uid, body); refreshCollaboratorProfile(uid); return sendEmpty(res, 204); }],
    ['DELETE', /^\/api\/admin\/users\/(\d+)$/, AC, ({ res, auth, match }) => { store.deleteUser(auth.user, Number(match[1])); return sendEmpty(res, 204); }],
    ['POST', /^\/api\/admin\/users\/(\d+)\/reset-password$/, AC, async ({ res, auth, match }) => { store.resetUserPassword(auth.user, Number(match[1]), await hashTemporaryPassword(passwordParams)); return sendEmpty(res, 204); }],
    ['GET', '/api/projects', ({ res, url, auth }) => sendJson(res, 200, store.listProjects(auth.user, url.searchParams.get('search') || '', url.searchParams.get('sort') || 'updated_desc'))],
    ['POST', '/api/projects', CJ, ({ res, auth, body }) => sendJson(res, 201, store.createProject(auth.user, body))],
    ['GET', /^\/api\/projects\/([^/]+)\/images\/([^/]+)$/, ({ req, res, auth, match }) => {
      const pid = normalizeProjectId(match[1]);
      if (!pid) throw new HttpError(404, 'Image not found', 'image_not_found');
      store.requireProjectAccess(pid, auth.user, 'view', false);
      return serveProjectImage(req, res, pid, match[2]);
    }],
    ['POST', /^\/api\/projects\/(\d+)\/lock$/, CJ, ({ res, auth, body, projectId }) => sendJson(res, 200, store.acquireLock(projectId, auth.user, auth.session, Boolean(body.force)))],
    ['PATCH', /^\/api\/projects\/(\d+)\/lock$/, CSRF, ({ req, res, auth, projectId }) => sendJson(res, 200, store.heartbeatLock(projectId, auth.user, auth.session, String(req.headers['x-edit-lease'] || '')))],
    ['DELETE', /^\/api\/projects\/(\d+)\/lock$/, CSRF, ({ req, res, auth, projectId }) => { store.releaseLock(projectId, auth.session, String(req.headers['x-edit-lease'] || '')); return sendEmpty(res, 204); }],
    [['POST', 'PATCH'], /^\/api\/projects\/(\d+)\/presence$/, CSRF, ({ req, res, auth, projectId }) => sendJson(res, 200, store.touchProjectPresence(projectId, auth.user, auth.session, String(req.headers['x-project-presence'] || '')))],
    ['DELETE', /^\/api\/projects\/(\d+)\/presence$/, CSRF, ({ req, res, auth, projectId }) => { store.releaseProjectPresence(projectId, auth.session, String(req.headers['x-project-presence'] || '')); return sendEmpty(res, 204); }],
    ['GET', /^\/api\/projects\/(\d+)\/events$/, handleSseSubscribe],
    ['GET', /^\/api\/projects\/(\d+)\/item-locks$/, ({ res, url, auth, projectId }) => sendJson(res, 200, store.listItemLocks(projectId, auth.user, url.searchParams.get('clientId') || ''))],
    ['POST', /^\/api\/projects\/(\d+)\/item-locks$/, CJ, ({ res, auth, body, projectId }) => { const r = store.acquireItemLock(projectId, auth.user, auth.session, { itemKey: body.itemKey, clientId: body.clientId, force: Boolean(body.force) }); broadcastItemLocks(projectId, r.itemLocks); return sendJson(res, 200, r); }],
    ['PATCH', /^\/api\/projects\/(\d+)\/item-locks$/, CJ, ({ res, auth, body, projectId }) => sendJson(res, 200, store.heartbeatItemLocks(projectId, auth.user, auth.session, { clientId: body.clientId, itemKeys: body.itemKeys ?? null }))],
    ['DELETE', /^\/api\/projects\/(\d+)\/item-locks$/, CJ, ({ res, auth, body, projectId }) => { const itemLocks = store.releaseItemLock(projectId, auth.user, auth.session, { itemKey: body.itemKey || '', clientId: body.clientId }); broadcastItemLocks(projectId, itemLocks); return sendJson(res, 200, { itemLocks }); }],
    ['PATCH', /^\/api\/projects\/(\d+)\/ops$/, CJ, ({ res, auth, body, projectId }) => {
      const r = store.applyProjectOps(projectId, auth.user, auth.session, { clientId: body.clientId, ops: body.ops });
      const shotsById = new Map((r.project?.shots || []).filter((s) => s && typeof s === 'object' && s.cardId).map((s) => [s.cardId, s]));
      const broadcastOps = (r.appliedOps || []).map((op) => {
        if (op && op.type === 'upsert-item') {
          const normalizedItem = shotsById.get(op.item?.cardId);
          if (normalizedItem) {
            const { item: _ignored, ...rest } = op;
            return { ...sanitizeOpsForBroadcast(rest), item: normalizedItem };
          }
        }
        return sanitizeOpsForBroadcast(op);
      });
      broadcastProjectUpdated(projectId, auth, body.clientId || '', broadcastOps, r.project, true);
      return sendJson(res, 200, { version: r.project.version, updatedAt: r.project.updatedAt, project: r.project, itemLocks: r.itemLocks });
    }],
    ['GET', /^\/api\/projects\/(\d+)\/member-candidates$/, ({ res, auth, projectId }) => sendJson(res, 200, store.listMemberCandidates(projectId, auth.user))],
    ['GET', /^\/api\/projects\/(\d+)\/members$/, ({ res, auth, projectId }) => sendJson(res, 200, store.listMembers(projectId, auth.user))],
    ['POST', /^\/api\/projects\/(\d+)\/members$/, CJ, ({ res, auth, body, projectId }) => {
      if (Array.isArray(body.usernames)) {
        const norm = body.usernames.map((u) => normalizeUsername(u));
        if (!norm.length || norm.some((u) => !u)) throw new HttpError(400, 'Username format is invalid', 'invalid_username');
        return sendJson(res, 200, store.addOrUpdateMembers(projectId, auth.user, Array.from(new Set(norm)), String(body.role || '')));
      }
      return sendJson(res, 200, store.addOrUpdateMember(projectId, auth.user, normalizeUsername(body.username) || '', String(body.role || '')));
    }],
    ['DELETE', /^\/api\/projects\/(\d+)\/members\/(\d+)$/, CSRF, ({ res, auth, match, projectId }) => { store.removeMember(projectId, auth.user, Number(match[2])); return sendEmpty(res, 204); }],
    ['POST', /^\/api\/projects\/(\d+)\/transfer$/, CJ, async ({ res, auth, body, projectId }) => {
      if (!await verifyPassword(String(body.password || ''), store.getUserByUsername(auth.user.username).password_hash)) throw new HttpError(400, 'Current password is incorrect', 'current_password_incorrect');
      store.transferOwnership(projectId, auth.user, normalizeUsername(body.username) || ''); return sendEmpty(res, 204);
    }],
    ['GET', /^\/api\/projects\/(\d+)\/share-links$/, ({ res, auth, projectId }) => sendJson(res, 200, store.listShareLinks(projectId, auth.user))],
    ['POST', /^\/api\/projects\/(\d+)\/share-links$/, CJ, ({ res, auth, body, projectId }) => sendJson(res, 201, store.createShareLink(projectId, auth.user, body))],
    ['DELETE', /^\/api\/projects\/(\d+)\/share-links\/(\d+)$/, CSRF, ({ res, auth, match, projectId }) => { store.revokeShareLink(projectId, auth.user, Number(match[2])); return sendEmpty(res, 204); }],
    ['GET', /^\/api\/projects\/(\d+)$/, ({ res, url, auth, projectId }) => { const p = store.getProjectDetail(projectId, auth.user, auth.session.id); p.itemLocks = store.listItemLocks(projectId, auth.user, url.searchParams.get('clientId') || ''); return sendJson(res, 200, p); }],
    ['PUT', /^\/api\/projects\/(\d+)$/, CJ, ({ req, res, auth, body, projectId }) => { const saved = store.saveProject(projectId, auth.user, auth.session, String(req.headers['x-edit-lease'] || ''), body); broadcastProjectUpdated(projectId, auth, '', [{ type: 'full-sync' }], saved, false); return sendJson(res, 200, saved); }],
    ['DELETE', /^\/api\/projects\/(\d+)$/, CSRF, ({ res, auth, projectId }) => { store.deleteProject(projectId, auth.user); return sendEmpty(res, 204); }],
    ['GET', '/api/share/project', PUB, ({ req, res }) => { const share = store.getShare(parseCookies(req.headers.cookie)[SHARE_COOKIE]); if (!share) throw new HttpError(404, 'Share link is unavailable', 'share_unavailable'); return sendJson(res, 200, store.getSharedProject(share)); }],
    ['GET', /^\/api\/share\/images\/([^/]+)$/, PUB, ({ req, res, match }) => { const share = store.getShare(parseCookies(req.headers.cookie)[SHARE_COOKIE]); if (!share) throw new HttpError(404, 'Image not found', 'image_not_found'); return serveProjectImage(req, res, share.project_id, match[1]); }]
  ];

  async function dispatchRoute(request, response, url) {
    for (const entry of routes) {
      const [methods, pattern] = entry, opts = typeof entry[2] === 'function' ? {} : entry[2], handler = typeof entry[2] === 'function' ? entry[2] : entry[3];
      if (typeof methods === 'string' ? request.method !== methods : !methods.includes(request.method)) continue;
      const match = typeof pattern === 'string' ? (url.pathname === pattern ? [url.pathname] : null) : pattern.exec(url.pathname);
      if (!match) continue;
      const auth = opts.auth === false ? null : authenticate(request, { allowPasswordChange: Boolean(opts.allowPwd) });
      if (opts.admin && !auth.user.isAdmin) throw new HttpError(404, 'Endpoint not found', 'not_found');
      if (opts.csrf) requireCsrf(request, auth);
      await handler({ req: request, res: response, url, match, auth, body: opts.json ? await readJson(request) : null, projectId: match[1] ? Number(match[1]) : 0 });
      return true;
    }
    return false;
  }

  const server = createServer(async (request, response) => {
    applySecurityHeaders(response, secureCookies);
    let url;
    try { url = new URL(request.url, `http://${request.headers.host || 'localhost'}`); } catch { return sendJson(response, 400, { error: 'Invalid request URL', code: 'invalid_url' }); }
    try {
      if (await dispatchRoute(request, response, url)) return;
      if (url.pathname.startsWith('/api/')) throw new HttpError(404, 'API endpoint not found', 'not_found');
      if (!['GET', 'HEAD'].includes(request.method)) throw new HttpError(405, 'Method not allowed', 'method_not_allowed');
      const shareRoute = /^\/share\/([A-Za-z0-9_-]{20,})\/?$/.exec(url.pathname);
      if (shareRoute) {
        const share = store.getShare(shareRoute[1]);
        if (!share) throw new HttpError(404, 'Share link is unavailable', 'share_unavailable');
        response.setHeader('Set-Cookie', serializeCookie(SHARE_COOKIE, shareRoute[1], { path: '/api/share', secure: secureCookies, maxAge: Math.max(1, Math.floor(((share.expires_at || Date.now() + 24 * 60 * 60 * 1000) - Date.now()) / 1000)) }));
      }
      const requested = safeStaticFile(publicDir, url.pathname), reqStat = requested ? statFile(requested) : null;
      if (reqStat) return sendStaticFile(request, response, requested, reqStat);
      const indexFile = path.join(publicDir, 'index.html'), idxStat = statFile(indexFile);
      if (!idxStat) throw new HttpError(404, 'Frontend entry file not found', 'not_found');
      return sendStaticFile(request, response, indexFile, idxStat);
    } catch (error) {
      if (response.headersSent) return response.destroy();
      const status = error.statusCode || 500;
      if (status >= 500) console.error('Request failed:', error);
      return sendJson(response, status, { error: status >= 500 ? 'Internal server error' : (error.message || 'Request failed'), code: error.code || 'internal_error', ...(error.details ? { details: error.details } : {}) }, error.headers || {});
    }
  });

  let closed = false;
  return {
    server, store,
    close() {
      if (closed) return Promise.resolve();
      closed = true; closeProjectEventStreams();
      return new Promise((resolve, reject) => {
        if (!server.listening) { store.close(); resolve(); return; }
        server.close((err) => { store.close(); err ? reject(err) : resolve(); });
        server.closeIdleConnections?.(); server.closeAllConnections?.();
      });
    }
  };
}

async function promptHidden(label) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('A TTY is required for hidden password input');
  process.stdout.write(label); process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '';
    const finish = (err) => { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.removeListener('data', onData); process.stdout.write('\n'); err ? reject(err) : resolve(value); };
    const onData = (ch) => { if (ch === '\u0003') return finish(new Error('Cancelled')); if (ch === '\r' || ch === '\n') return finish(); value = ch === '\u007f' ? value.slice(0, -1) : value + ch; };
    process.stdin.on('data', onData);
  });
}

async function runSetupAdmin(databasePath, argv) {
  const idx = argv.indexOf('--username'), username = normalizeUsername(idx >= 0 ? argv[idx + 1] : '');
  if (username !== 'admin') throw new Error('Usage: node server.js setup-admin --username admin');
  const password = await promptHidden('管理员密码（12–128 个字符）: ');
  if (password !== await promptHidden('再次输入管理员密码: ')) throw new Error('Passwords do not match');
  const result = setupDatabase({ databasePath, username, displayName: username, passwordHash: await hashPassword(password) });
  console.log(`数据库已升级到 schema v${SCHEMA_VERSION}。\n初始管理员: ${username}\n迁移项目: ${result.fingerprint.projectCount}，图片: ${result.fingerprint.imageCount}`);
  if (result.backup) console.log(`备份: ${result.backup.path}`);
}

function loadEnvFile(file) {
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim(); if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('='); if (i <= 0) continue;
    const key = line.slice(0, i).trim(); let val = line.slice(i + 1).trim();
    if (/^(['"]).*\1$/.test(val)) val = val.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

/* 数据库备份：启动时一次，之后每 2 小时检查，文件有写入才备份；data/backups/ 下只保留最近 10 份 */
const BACKUP_KEEP = 10, BACKUP_INTERVAL_MS = Number(process.env.BACKUP_INTERVAL_MS) || 2 * 60 * 60 * 1000;
const databaseSignature = (dbPath) => [dbPath, `${dbPath}-wal`].map((f) => { try { const st = fs.statSync(f); return `${st.size}:${st.mtimeMs}`; } catch { return '-'; } }).join('|');
function backupDatabase(dbPath, kind) {
  if (!fs.existsSync(dbPath)) return null;
  const dir = path.join(path.dirname(dbPath), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const d = new Date(), pad = (n, len = 2) => String(n).padStart(len, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${pad(d.getMilliseconds(), 3)}`;
  const base = path.basename(dbPath).replace(/\.[^.]+$/, '');
  let target = path.join(dir, `${base}-${kind}-${stamp}.db`);
  for (let seq = 2; fs.existsSync(target); seq += 1) target = path.join(dir, `${base}-${kind}-${stamp}-${seq}.db`);
  const db = new BackupDatabase(dbPath);
  try { db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`); } finally { db.close(); }
  const prefixRe = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(?:startup|auto)-`);
  const mine = fs.readdirSync(dir)
    .filter((n) => (n.startsWith(`${base}-startup-`) || n.startsWith(`${base}-auto-`)) && n.endsWith('.db'))
    .map((n) => {
      const rest = n.replace(prefixRe, '').replace(/\.db$/, ''), m = /^(\d{8}-\d{6}(?:-\d{3})?)(?:-(\d+))?$/.exec(rest);
      let mtimeMs = 0; try { mtimeMs = fs.statSync(path.join(dir, n)).mtimeMs; } catch {}
      return { n, baseTs: m ? m[1] : rest, seq: m && m[2] ? Number(m[2]) : 0, mtimeMs };
    })
    .sort((a, b) => (a.baseTs < b.baseTs ? -1 : a.baseTs > b.baseTs ? 1 : a.seq - b.seq || a.mtimeMs - b.mtimeMs || (a.n < b.n ? -1 : a.n > b.n ? 1 : 0)));
  for (const { n } of mine.slice(0, Math.max(0, mine.length - BACKUP_KEEP))) fs.rmSync(path.join(dir, n), { force: true });
  return target;
}
let lastBackupSignature = null;
const backupOnStartup = (dbPath) => { const target = backupDatabase(dbPath, 'startup'); lastBackupSignature = databaseSignature(dbPath); return target; };
function scheduleBackups(dbPath) {
  const timer = setInterval(() => {
    try {
      if (databaseSignature(dbPath) === lastBackupSignature) return;
      const target = backupDatabase(dbPath, 'auto'); lastBackupSignature = databaseSignature(dbPath);
      if (target) console.log(`  ${new Date().toLocaleString('zh-CN', { hour12: false })}  已备份数据库 ${path.basename(target)}`);
    } catch (error) { console.warn(`  数据库定时备份失败：${error.message}`); }
  }, BACKUP_INTERVAL_MS);
  timer.unref();
}

if (require.main === module) {
  loadEnvFile(path.join(__dirname, '.env'));
  const databasePath = path.resolve(process.env.STORYBOARD_DATA_FILE || DEFAULT_DB_PATH), cmd = process.argv[2];
  if (cmd === 'setup-admin') runSetupAdmin(databasePath, process.argv.slice(3)).catch((e) => { console.error(e.message); process.exitCode = 1; });
  else if (cmd === 'verify-db') {
    try { const db = openDatabase(databasePath); assertCurrentSchema(db); const fp = collectDataFingerprint(db); db.close(); console.log(JSON.stringify({ ok: true, schemaVersion: SCHEMA_VERSION, ...fp }, null, 2)); }
    catch (e) { console.error(e.message); process.exitCode = 1; }
  } else if (cmd === 'restore-db') {
    const args = process.argv.slice(3), bIdx = args.indexOf('--backup');
    if (bIdx < 0 || !args[bIdx + 1] || !args.includes('--confirm=RESTORE')) { console.error('Usage: node server.js restore-db --backup <path> --confirm=RESTORE'); process.exitCode = 1; }
    else { try { console.log(JSON.stringify(restoreDatabase({ databasePath, backupPath: args[bIdx + 1] }), null, 2)); } catch (e) { console.error(e.message); process.exitCode = 1; } }
  } else {
    const port = Number(process.env.PORT || DEFAULT_PORT), host = process.env.HOST || DEFAULT_HOST, publicOrigin = process.env.STORYBOARD_PUBLIC_ORIGIN || `http://localhost:${port}`;
    if (publicOrigin.startsWith('http://') && process.env.STORYBOARD_ALLOW_INSECURE_HTTP !== '1') {
      console.error('Refusing insecure HTTP startup. Set STORYBOARD_ALLOW_INSECURE_HTTP=1 only on a trusted LAN, or configure HTTPS.'); process.exitCode = 1;
    } else {
      let backupPath = null; try { backupPath = backupOnStartup(databasePath); } catch (e) { console.warn(`  数据库备份失败：${e.message}`); }
      scheduleBackups(databasePath);
      try {
        const allowedOrigins = (process.env.STORYBOARD_ALLOWED_ORIGINS || publicOrigin).split(',').map((s) => s.trim()).filter(Boolean);
        const app = createStoryboardApplication({ databasePath, publicDir: DEFAULT_PUBLIC_DIR, publicOrigin, allowedOrigins });
        app.server.listen(port, host, () => {
          const bar = '='.repeat(60), dataPath = path.relative(__dirname, databasePath);
          const lines = [bar, '   卡片分镜  CARD STORYBOARD', bar, '', `  Node:    ${process.execPath}`, '', `  本机    http://127.0.0.1:${port}`];
          if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') { for (const ip of lanAddresses().slice(0, 2)) lines.push(`  局域网  http://${ip}:${port}`); }
          lines.push(`  数据    ${dataPath.startsWith('..') ? databasePath : dataPath}`);
          if (backupPath) { const b = path.relative(__dirname, backupPath); lines.push(`  备份    ${b.startsWith('..') ? backupPath : b}（保留最近 10 份）`); }
          lines.push('', '  关闭这个窗口即停止服务。', ''); console.log(lines.join('\n'));
        });
        let closing = false;
        const shutdown = async () => { if (closing) return; closing = true; try { await app.close(); process.exit(0); } catch (e) { console.error('Server shutdown failed:', e); process.exit(1); } };
        process.once('SIGINT', shutdown); process.once('SIGTERM', shutdown);
      } catch (e) {
        console.error(`Startup failed: ${e.message}`); if (String(e.message).includes('setup-admin')) console.error('Run: node server.js setup-admin --username admin'); process.exitCode = 1;
      }
    }
  }
}

module.exports = { HttpError, createStoryboardApplication, createStoryboardStore, setupDatabase };
