import { createRequire } from 'node:module';
import http from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const { createStoryboardApplication, setupDatabase } = require('../server.js');
const { normalizeSingleIdShotUnits, openDatabase } = require('../lib/schema.js');
const { hashPassword } = require('../lib/security.js');

const { computeProjectDiffOps } = await import('../public/js/collab.js');
const { createProjectHistory } = await import('../public/js/history.js');
const { buildShotUnits } = await import('../public/js/rundown.js');
const { ensureWhiteTextReadableHex } = await import('../public/js/color-utils.js');

const TEST_ORIGIN = 'http://storyboard.bench.local';
const ADMIN_USERNAME = 'admin';
const ADMIN_PASSWORD = 'bench-password-2026';
const FAST_PASSWORD_PARAMS = { N: 1024, r: 8, p: 1, maxmem: 16 * 1024 * 1024 };

function createMulberry32(seed = 0x5eed1234) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function round(n, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

function makeFakePngBuffer(byteSize) {
  const buf = Buffer.alloc(byteSize, 0x61);
  // PNG signature header bytes
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  return buf;
}

function makeRealisticShot(index, {
  shotUnitId = `unit-${index}`,
  cardId = `card-${index}`,
  imageId = '',
  projectId = 0,
  richHtml = true
} = {}) {
  const actionText = `镜头 ${index + 1}：角色从走廊左侧缓慢走入中景，推门观察室内环境光线变化并停顿回望。`;
  const dialogueText = index % 3 === 0 ? `台词 ${index + 1}：这里比我们昨天离开时安静得多。` : '';
  return {
    cardId,
    shotUnitId,
    shotSize: index % 2 === 0 ? 'MS中景' : 'CU特写',
    cameraMovement: index % 3 === 0 ? '推Push' : '固定Static',
    move: index % 4 === 0 ? 'Dolly轨道' : 'Static固定',
    vfx: index % 7 === 0,
    headerColor: index % 5 === 0 ? '#dbeafe' : '#fffdf8',
    action: actionText,
    actionHtml: richHtml ? `<p>${actionText} <span data-color="#3b82f6">重点标注</span></p>` : '',
    dialogue: dialogueText,
    dialogueHtml: richHtml && dialogueText ? `<p><b>角色A</b>：${dialogueText}</p>` : '',
    hasImage: Boolean(imageId),
    imageId,
    imageSrc: imageId && projectId ? `/api/projects/${projectId}/images/${imageId}` : ''
  };
}

function makeRundown(unitIds, itemCount = 20) {
  const items = [];
  for (let i = 0; i < itemCount; i += 1) {
    const unitId = unitIds[i % unitIds.length];
    const hour = 9 + Math.floor(i / 2);
    const min = i % 2 === 0 ? '00' : '30';
    const endHour = min === '30' ? hour + 1 : hour;
    const endMin = min === '30' ? '00' : '30';
    items.push({
      id: `rd-item-${i + 1}`,
      type: 'shot',
      shotUnitId: unitId,
      startTime: `${String(hour).padStart(2, '0')}:${min}`,
      endTime: `${String(endHour).padStart(2, '0')}:${endMin}`,
      setupLabel: `机位 ${i + 1} 室内主场景`
    });
  }
  return {
    version: 1,
    days: [{ id: 'day-1', date: '2026-08-18', items }]
  };
}

function rawHttpRequest(baseUrl, pathname, { method = 'GET', headers = {}, body = null } = {}) {
  const target = new URL(pathname, baseUrl);
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const req = http.request({
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method,
      headers
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const elapsedMs = performance.now() - start;
        const bodyBuffer = Buffer.concat(chunks);
        resolve({
          status: res.statusCode,
          headers: res.headers,
          bodyBuffer,
          transferBytes: bodyBuffer.length,
          elapsedMs
        });
      });
    });
    req.on('error', reject);
    if (body !== null && body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

function openSseListener(baseUrl, pathname, headers = {}) {
  const target = new URL(pathname, baseUrl);
  return new Promise((resolve, reject) => {
    let buffer = '';
    let initialized = false;
    const eventWaiters = [];

    const req = http.request({
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: 'GET',
      headers
    }, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`SSE connect failed with HTTP ${res.statusCode}`));
        return;
      }
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk;
        while (true) {
          const splitIdx = buffer.indexOf('\n\n');
          if (splitIdx < 0) break;
          const rawFrame = buffer.slice(0, splitIdx);
          buffer = buffer.slice(splitIdx + 2);
          const frameBytes = Buffer.byteLength(`${rawFrame}\n\n`, 'utf8');
          const eventMatch = /^event:\s*(.+)$/m.exec(rawFrame);
          const eventName = eventMatch ? eventMatch[1].trim() : 'message';
          if (!initialized && eventName === 'init') {
            initialized = true;
            resolve({
              waitForEvent(targetEventName, timeoutMs = 5000) {
                return new Promise((resEvent, rejEvent) => {
                  const timer = setTimeout(() => {
                    rejEvent(new Error(`Timed out waiting for SSE event ${targetEventName}`));
                  }, timeoutMs);
                  eventWaiters.push({ targetEventName, resEvent, timer });
                });
              },
              close() {
                try { res.destroy(); } catch {}
                try { req.destroy(); } catch {}
              }
            });
            continue;
          }
          for (let i = 0; i < eventWaiters.length; i += 1) {
            if (eventWaiters[i].targetEventName === eventName) {
              const waiter = eventWaiters.splice(i, 1)[0];
              clearTimeout(waiter.timer);
              waiter.resEvent({ eventName, rawFrame, frameBytes });
              break;
            }
          }
        }
      });
      res.on('error', (err) => {
        if (!initialized) reject(err);
      });
    });
    req.on('error', (err) => {
      if (!initialized) reject(err);
    });
    req.end();
  });
}

function countNewlines(filePath) {
  const buf = readFileSync(filePath);
  let count = 0;
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] === 0x0a) count += 1;
  }
  return count;
}

function listJsFiles(dirPath) {
  return readdirSync(dirPath)
    .filter((name) => name.endsWith('.js'))
    .sort()
    .map((name) => path.join(dirPath, name));
}

async function runBenchmarks() {
  const tempDir = mkdtempSync(path.join(tmpdir(), 'card-storyboard-bench-'));
  const databasePath = path.join(tempDir, 'bench.db');
  let application = null;
  let sseClient = null;

  try {
    // Initialize isolated DB with fast scrypt params
    const passwordHash = await hashPassword(ADMIN_PASSWORD, FAST_PASSWORD_PARAMS);
    setupDatabase({
      databasePath,
      username: ADMIN_USERNAME,
      displayName: 'Bench Admin',
      passwordHash
    });

    const img20Kb = makeFakePngBuffer(20 * 1024);
    const img10Kb = makeFakePngBuffer(10 * 1024);

    // Seed B1 (50 projects x 100 shots, first shot has 20 KB PNG) + B2 (1 project x 200 shots, 100 shots have 10 KB PNG)
    const db = openDatabase(databasePath);
    const adminRow = db.prepare('SELECT id FROM users WHERE username = ?').get(ADMIN_USERNAME);
    const adminId = adminRow.id;
    const nowMs = Date.now();

    const insertProjectStmt = db.prepare(
      "INSERT INTO projects (name, scene, aspect_ratio, shots_json, rundown_json, updated_at, version) VALUES (?, ?, '16/9', ?, ?, strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime'), 1)"
    );
    const updateProjectShotsStmt = db.prepare('UPDATE projects SET shots_json = ?, rundown_json = ? WHERE id = ?');
    const insertMemberStmt = db.prepare(
      "INSERT INTO project_members (project_id, user_id, role, created_by_user_id, created_at, updated_at) VALUES (?, ?, 'owner', ?, ?, ?)"
    );
    const insertImageStmt = db.prepare(
      "INSERT INTO project_images (project_id, image_id, mime_type, image_data, updated_at) VALUES (?, ?, 'image/png', ?, strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime'))"
    );

    const b1ProjectIds = [];
    let b2ProjectId = 0;
    let b2TargetCard = null;

    db.exec('BEGIN IMMEDIATE');
    try {
      for (let p = 0; p < 50; p += 1) {
        const res = insertProjectStmt.run(`基准项目 ${p + 1}`, `场景 ${p + 1}`, '[]', '{"version":1,"days":[]}');
        const projectId = Number(res.lastInsertRowid);
        b1ProjectIds.push(projectId);
        insertMemberStmt.run(projectId, adminId, adminId, nowMs, nowMs);
        insertImageStmt.run(projectId, 'img-1', img20Kb);

        const shots = [];
        for (let s = 0; s < 100; s += 1) {
          shots.push(makeRealisticShot(s, {
            shotUnitId: `p${projectId}-u${s}`,
            cardId: `p${projectId}-c${s}`,
            imageId: s === 0 ? 'img-1' : '',
            projectId
          }));
        }
        updateProjectShotsStmt.run(
          JSON.stringify(shots),
          JSON.stringify(makeRundown(shots.slice(0, 10).map((s) => s.shotUnitId), 5)),
          projectId
        );
      }

      // B2 project: 200 shots, 100 with 10 KB images
      const b2Res = insertProjectStmt.run('B2 200卡基准项目', '主拍摄棚', '[]', '{"version":1,"days":[]}');
      b2ProjectId = Number(b2Res.lastInsertRowid);
      insertMemberStmt.run(b2ProjectId, adminId, adminId, nowMs, nowMs);
      const b2Shots = [];
      for (let s = 0; s < 200; s += 1) {
        const imageId = s < 100 ? `b2-img-${s + 1}` : '';
        if (imageId) {
          insertImageStmt.run(b2ProjectId, imageId, img10Kb);
        }
        const shot = makeRealisticShot(s, {
          shotUnitId: `b2-u${s}`,
          cardId: `b2-c${s}`,
          imageId,
          projectId: b2ProjectId
        });
        b2Shots.push(shot);
      }
      b2TargetCard = b2Shots[150];
      updateProjectShotsStmt.run(
        JSON.stringify(b2Shots),
        JSON.stringify(makeRundown(b2Shots.slice(0, 20).map((s) => s.shotUnitId), 20)),
        b2ProjectId
      );
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    } finally {
      db.close();
    }

    // Start isolated HTTP server
    application = createStoryboardApplication({
      databasePath,
      publicDir: path.join(PROJECT_ROOT, 'public'),
      publicOrigin: TEST_ORIGIN,
      allowedOrigins: [TEST_ORIGIN],
      allowedHosts: ['127.0.0.1'],
      passwordParams: FAST_PASSWORD_PARAMS
    });
    await new Promise((resolve) => application.server.listen(0, '127.0.0.1', resolve));
    const { port } = application.server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Login as admin
    const loginRes = await rawHttpRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN },
      body: JSON.stringify({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD })
    });
    if (loginRes.status !== 200) {
      throw new Error(`Admin login failed (${loginRes.status}): ${loginRes.bodyBuffer.toString('utf8')}`);
    }
    const loginPayload = JSON.parse(loginRes.bodyBuffer.toString('utf8'));
    const cookie = String(loginRes.headers['set-cookie']?.[0] || '').split(';', 1)[0];
    const csrf = loginPayload.csrfToken;

    // ---------------------------------------------------------
    // B1: listProjects (50 projects x 100 shots)
    // ---------------------------------------------------------
    for (let i = 0; i < 3; i += 1) {
      await rawHttpRequest(baseUrl, '/api/projects', { headers: { Cookie: cookie } });
    }
    const b1Times = [];
    let b1PayloadBytes = 0;
    for (let i = 0; i < 20; i += 1) {
      const res = await rawHttpRequest(baseUrl, '/api/projects', { headers: { Cookie: cookie } });
      if (res.status !== 200) throw new Error(`B1 GET /api/projects failed: ${res.status}`);
      b1Times.push(res.elapsedMs);
      b1PayloadBytes = res.transferBytes;
    }
    const B1_listProjects = {
      runs: 20,
      medianMs: round(median(b1Times)),
      p95Ms: round(percentile(b1Times, 95)),
      payloadKB: round(b1PayloadBytes / 1024, 2)
    };

    // ---------------------------------------------------------
    // B2: patchSingleCardOp (200-shot project, 100 images, SSE)
    // ---------------------------------------------------------
    sseClient = await openSseListener(
      baseUrl,
      `/api/projects/${b2ProjectId}/events?clientId=bench_sse_listener_01`,
      { Cookie: cookie }
    );

    const runPatchOp = async (iterLabel) => {
      const updatedCard = {
        ...b2TargetCard,
        action: `更新动作 ${iterLabel}：人物转身特写`,
        actionHtml: `<p>更新动作 ${iterLabel}：人物转身特写</p>`
      };
      const eventPromise = sseClient.waitForEvent('project-updated');
      const res = await rawHttpRequest(baseUrl, `/api/projects/${b2ProjectId}/ops`, {
        method: 'PATCH',
        headers: {
          Cookie: cookie,
          Origin: TEST_ORIGIN,
          'X-CSRF-Token': csrf,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          clientId: 'bench_editor_client_01',
          ops: [{ type: 'upsert-item', item: updatedCard }]
        })
      });
      if (res.status !== 200) {
        throw new Error(`B2 PATCH /ops failed (${res.status}): ${res.bodyBuffer.toString('utf8')}`);
      }
      const sseEvt = await eventPromise;
      return { elapsedMs: res.elapsedMs, frameBytes: sseEvt.frameBytes };
    };

    for (let i = 0; i < 2; i += 1) {
      await runPatchOp(`warmup-${i}`);
    }
    const b2Times = [];
    const b2FrameSizes = [];
    for (let i = 0; i < 20; i += 1) {
      const r = await runPatchOp(`run-${i}`);
      b2Times.push(r.elapsedMs);
      b2FrameSizes.push(r.frameBytes);
    }
    sseClient.close();
    sseClient = null;

    const B2_patchSingleCardOp = {
      runs: 20,
      medianMs: round(median(b2Times)),
      p95Ms: round(percentile(b2Times, 95)),
      sseFrameKB: round(median(b2FrameSizes) / 1024, 2)
    };

    // ---------------------------------------------------------
    // B3: computeProjectDiffOps (200 shots + 20-item rundown)
    // ---------------------------------------------------------
    const b3BaseShots = Array.from({ length: 200 }, (_, i) => makeRealisticShot(i, {
      shotUnitId: `diff-u${i}`,
      cardId: `diff-c${i}`,
      imageId: i < 100 ? `img-${i}` : '',
      projectId: 1
    }));
    const b3Base = {
      name: 'Diff Benchmark Project',
      scene: '内景夜戏',
      aspectRatio: '16/9',
      shots: b3BaseShots,
      rundown: makeRundown(b3BaseShots.slice(0, 20).map((s) => s.shotUnitId), 20)
    };
    const b3NextShots = b3BaseShots.map((shot, idx) => (
      idx === 42
        ? { ...shot, action: `${shot.action} [edited]`, actionHtml: `<p>${shot.action} [edited]</p>` }
        : { ...shot }
    ));
    const b3Next = { ...b3Base, shots: b3NextShots };

    for (let i = 0; i < 5; i += 1) computeProjectDiffOps(b3Base, b3Next);
    const b3Times = [];
    let b3OpsCount = 0;
    for (let i = 0; i < 50; i += 1) {
      const t0 = performance.now();
      const ops = computeProjectDiffOps(b3Base, b3Next);
      b3Times.push(performance.now() - t0);
      b3OpsCount = ops.length;
    }
    const B3_computeProjectDiffOps = {
      iterations: 50,
      opsCount: b3OpsCount,
      medianMs: round(median(b3Times), 4),
      p95Ms: round(percentile(b3Times, 95), 4)
    };

    // ---------------------------------------------------------
    // B4: historyRecord50 (200 shots, 50 record + 10 undo + 10 redo)
    // ---------------------------------------------------------
    const b4Base = structuredClone(b3Base);
    const history = createProjectHistory({ maxDepth: 50, mergeWindowMs: 0 });
    globalThis.gc?.();
    const heapBefore = process.memoryUsage().heapUsed;
    history.reset(b4Base);

    const recordTimes = [];
    const totalStart = performance.now();
    let workingSnapshot = structuredClone(b4Base);
    for (let i = 0; i < 50; i += 1) {
      const idx = i % 200;
      workingSnapshot = {
        ...workingSnapshot,
        shots: workingSnapshot.shots.map((shot, sIdx) => (
          sIdx === idx
            ? { ...shot, action: `Edit step ${i}: ${shot.action}`, actionHtml: `<p>Edit step ${i}</p>` }
            : shot
        ))
      };
      const t0 = performance.now();
      history.record(workingSnapshot, { label: `编辑 ${i}`, immediate: true });
      recordTimes.push(performance.now() - t0);
    }
    for (let i = 0; i < 10; i += 1) history.undo();
    for (let i = 0; i < 10; i += 1) history.redo();
    const b4TotalMs = performance.now() - totalStart;
    const heapAfter = process.memoryUsage().heapUsed;

    const B4_historyRecord50 = {
      records: 50,
      undos: 10,
      redos: 10,
      totalMs: round(b4TotalMs, 2),
      medianRecordMs: round(median(recordTimes), 4),
      heapDeltaMB: round((heapAfter - heapBefore) / (1024 * 1024), 2),
      gcAvailable: typeof globalThis.gc === 'function'
    };

    // ---------------------------------------------------------
    // B5: normalizeSingleIdShotUnits (200 shots, 40 groups, 10 dividers)
    // ---------------------------------------------------------
    const b5Shots = [];
    const b5PreferredIds = new Set();
    let b5ShotIdx = 0;
    for (let g = 0; g < 40; g += 1) {
      const unitId = `group-unit-${g}`;
      if (g < 15) b5PreferredIds.add(unitId);
      b5Shots.push(makeRealisticShot(b5ShotIdx++, { shotUnitId: unitId, cardId: `b5-c${b5ShotIdx}` }));
      b5Shots.push(makeRealisticShot(b5ShotIdx++, { shotUnitId: unitId, cardId: `b5-c${b5ShotIdx}` }));
      if (g % 4 === 0 && g > 0) {
        b5Shots.push({ type: 'scene-divider', cardId: `div-${g}`, label: `第${g / 4 + 1}场` });
      }
    }
    // Add remaining 120 single shots + 1 divider to reach 200 shots + 10 dividers
    b5Shots.push({ type: 'scene-divider', cardId: 'div-last', label: '第11场' });
    for (let i = 0; i < 120; i += 1) {
      const unitId = `single-unit-${i}`;
      if (i < 5) b5PreferredIds.add(unitId);
      b5Shots.push(makeRealisticShot(b5ShotIdx++, { shotUnitId: unitId, cardId: `b5-c${b5ShotIdx}` }));
    }

    for (let i = 0; i < 10; i += 1) {
      normalizeSingleIdShotUnits(b5Shots, { preferredUnitIds: b5PreferredIds, enforceStructure: true });
    }
    const b5Times = [];
    for (let i = 0; i < 100; i += 1) {
      const t0 = performance.now();
      normalizeSingleIdShotUnits(b5Shots, { preferredUnitIds: b5PreferredIds, enforceStructure: true });
      b5Times.push(performance.now() - t0);
    }
    const B5_normalizeSingleIdShotUnits = {
      iterations: 100,
      items: b5Shots.length,
      medianMs: round(median(b5Times), 4),
      p95Ms: round(percentile(b5Times, 95), 4)
    };

    // ---------------------------------------------------------
    // B6: rundownBuildShotUnits (200 shots, 50 grouped units, rich HTML)
    // ---------------------------------------------------------
    const b6Shots = [];
    for (let i = 0; i < 200; i += 1) {
      const unitIndex = Math.floor(i / 4);
      b6Shots.push(makeRealisticShot(i, {
        shotUnitId: `rd-unit-${unitIndex}`,
        cardId: `rd-card-${i}`,
        imageId: i % 2 === 0 ? `rd-img-${i}` : '',
        projectId: 1,
        richHtml: true
      }));
    }

    for (let i = 0; i < 10; i += 1) buildShotUnits(b6Shots);
    const b6Times = [];
    let b6UnitCount = 0;
    for (let i = 0; i < 100; i += 1) {
      const t0 = performance.now();
      const built = buildShotUnits(b6Shots);
      b6Times.push(performance.now() - t0);
      b6UnitCount = built.units.length;
    }
    const B6_rundownBuildShotUnits = {
      iterations: 100,
      unitCount: b6UnitCount,
      medianMs: round(median(b6Times), 4),
      p95Ms: round(percentile(b6Times, 95), 4)
    };

    // ---------------------------------------------------------
    // B7: colorContrast1000
    // ---------------------------------------------------------
    const rng = createMulberry32(0x13572468);
    const hexColors = Array.from({ length: 1000 }, (_, i) => {
      // Mix light and random hex colors so adjustment paths are exercised thoroughly
      const minChannel = i % 2 === 0 ? 150 : 0;
      const r = minChannel + Math.floor(rng() * (256 - minChannel));
      const g = minChannel + Math.floor(rng() * (256 - minChannel));
      const b = minChannel + Math.floor(rng() * (256 - minChannel));
      return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
    });
    for (let i = 0; i < 100; i += 1) ensureWhiteTextReadableHex(hexColors[i]);
    const b7Start = performance.now();
    for (let i = 0; i < hexColors.length; i += 1) {
      ensureWhiteTextReadableHex(hexColors[i]);
    }
    const b7TotalMs = performance.now() - b7Start;
    const B7_colorContrast1000 = {
      count: hexColors.length,
      totalMs: round(b7TotalMs, 3)
    };

    // ---------------------------------------------------------
    // B8: staticAssetsTransfer (/style.css & /script.js)
    // ---------------------------------------------------------
    async function measureStaticAsset(pathname) {
      const first = await rawHttpRequest(baseUrl, pathname, {
        headers: { 'Accept-Encoding': 'gzip' }
      });
      const etag = first.headers.etag || '';
      const secondHeaders = { 'Accept-Encoding': 'gzip' };
      if (etag) secondHeaders['If-None-Match'] = etag;
      const second = await rawHttpRequest(baseUrl, pathname, { headers: secondHeaders });

      const sampleTimes = [first.elapsedMs, second.elapsedMs];
      for (let i = 0; i < 8; i += 1) {
        const res = await rawHttpRequest(baseUrl, pathname, { headers: secondHeaders });
        sampleTimes.push(res.elapsedMs);
      }
      return {
        firstStatus: first.status,
        firstKB: round(first.transferBytes / 1024, 2),
        firstEncoding: first.headers['content-encoding'] || 'identity',
        etagPresent: Boolean(etag),
        secondStatus: second.status,
        secondKB: round(second.transferBytes / 1024, 2),
        cacheControl: first.headers['cache-control'] || '',
        medianMs: round(median(sampleTimes), 3)
      };
    }

    const B8_staticAssetsTransfer = {
      styleCss: await measureStaticAsset('/style.css'),
      scriptJs: await measureStaticAsset('/script.js')
    };

    // ---------------------------------------------------------
    // B9: imageRefetch (/api/projects/:id/images/:imageId)
    // ---------------------------------------------------------
    const b9Path = `/api/projects/${b1ProjectIds[0]}/images/img-1`;
    const b9First = await rawHttpRequest(baseUrl, b9Path, { headers: { Cookie: cookie } });
    const b9Etag = b9First.headers.etag || '';
    const b9SecondHeaders = { Cookie: cookie };
    if (b9Etag) b9SecondHeaders['If-None-Match'] = b9Etag;
    const b9Second = await rawHttpRequest(baseUrl, b9Path, { headers: b9SecondHeaders });
    const b9Times = [b9First.elapsedMs, b9Second.elapsedMs];
    for (let i = 0; i < 8; i += 1) {
      const r = await rawHttpRequest(baseUrl, b9Path, { headers: b9SecondHeaders });
      b9Times.push(r.elapsedMs);
    }
    const B9_imageRefetch = {
      firstStatus: b9First.status,
      firstKB: round(b9First.transferBytes / 1024, 2),
      etagPresent: Boolean(b9Etag),
      secondStatus: b9Second.status,
      secondKB: round(b9Second.transferBytes / 1024, 2),
      cacheControl: b9First.headers['cache-control'] || '',
      medianMs: round(median(b9Times), 3)
    };

    // ---------------------------------------------------------
    // B10: runtimeLOC (exact \n count matching wc -l)
    // ---------------------------------------------------------
    const backendFiles = [
      path.join(PROJECT_ROOT, 'server.js'),
      ...listJsFiles(path.join(PROJECT_ROOT, 'lib'))
    ];
    const frontendJsFiles = [
      path.join(PROJECT_ROOT, 'public/script.js'),
      ...listJsFiles(path.join(PROJECT_ROOT, 'public/js')),
      ...listJsFiles(path.join(PROJECT_ROOT, 'public/vendor'))
    ];
    const styleCssPath = path.join(PROJECT_ROOT, 'public/style.css');
    const indexHtmlPath = path.join(PROJECT_ROOT, 'public/index.html');

    const backendLOC = backendFiles.reduce((acc, f) => acc + countNewlines(f), 0);
    const frontendJsLOC = frontendJsFiles.reduce((acc, f) => acc + countNewlines(f), 0);
    const styleCssLOC = countNewlines(styleCssPath);
    const indexHtmlLOC = countNewlines(indexHtmlPath);
    const totalRuntimeLOC = backendLOC + frontendJsLOC + styleCssLOC + indexHtmlLOC;

    const B10_runtimeLOC = {
      backendLOC,
      frontendJsLOC,
      styleCssLOC,
      indexHtmlLOC,
      totalRuntimeLOC
    };

    const results = {
      B1_listProjects,
      B2_patchSingleCardOp,
      B3_computeProjectDiffOps,
      B4_historyRecord50,
      B5_normalizeSingleIdShotUnits,
      B6_rundownBuildShotUnits,
      B7_colorContrast1000,
      B8_staticAssetsTransfer,
      B9_imageRefetch,
      B10_runtimeLOC
    };

    // Print clean Markdown table
    console.log('## Performance Baseline Report\n');
    console.log('| Benchmark | Primary Metric | Secondary / Details |');
    console.log('| --- | --- | --- |');
    console.log(`| B1_listProjects | median ${B1_listProjects.medianMs} ms (p95 ${B1_listProjects.p95Ms} ms) | payload ${B1_listProjects.payloadKB} KB (50 projects × 100 shots) |`);
    console.log(`| B2_patchSingleCardOp | median ${B2_patchSingleCardOp.medianMs} ms (p95 ${B2_patchSingleCardOp.p95Ms} ms) | SSE frame ${B2_patchSingleCardOp.sseFrameKB} KB (200 shots, 100 images) |`);
    console.log(`| B3_computeProjectDiffOps | median ${B3_computeProjectDiffOps.medianMs} ms/call | p95 ${B3_computeProjectDiffOps.p95Ms} ms (${B3_computeProjectDiffOps.opsCount} ops, 50 iters) |`);
    console.log(`| B4_historyRecord50 | total ${B4_historyRecord50.totalMs} ms (median record ${B4_historyRecord50.medianRecordMs} ms) | heap delta ${B4_historyRecord50.heapDeltaMB} MB (gc=${B4_historyRecord50.gcAvailable}) |`);
    console.log(`| B5_normalizeSingleIdShotUnits | median ${B5_normalizeSingleIdShotUnits.medianMs} ms/call | p95 ${B5_normalizeSingleIdShotUnits.p95Ms} ms (${B5_normalizeSingleIdShotUnits.items} items, 100 iters) |`);
    console.log(`| B6_rundownBuildShotUnits | median ${B6_rundownBuildShotUnits.medianMs} ms/call | p95 ${B6_rundownBuildShotUnits.p95Ms} ms (${B6_rundownBuildShotUnits.unitCount} units, 100 iters) |`);
    console.log(`| B7_colorContrast1000 | total ${B7_colorContrast1000.totalMs} ms | 1,000 calls to ensureWhiteTextReadableHex |`);
    console.log(`| B8_staticAssetsTransfer (/style.css) | 1st ${B8_staticAssetsTransfer.styleCss.firstKB} KB (${B8_staticAssetsTransfer.styleCss.firstStatus}) | 2nd ${B8_staticAssetsTransfer.styleCss.secondStatus} / ${B8_staticAssetsTransfer.styleCss.secondKB} KB, median ${B8_staticAssetsTransfer.styleCss.medianMs} ms, enc=${B8_staticAssetsTransfer.styleCss.firstEncoding} |`);
    console.log(`| B8_staticAssetsTransfer (/script.js) | 1st ${B8_staticAssetsTransfer.scriptJs.firstKB} KB (${B8_staticAssetsTransfer.scriptJs.firstStatus}) | 2nd ${B8_staticAssetsTransfer.scriptJs.secondStatus} / ${B8_staticAssetsTransfer.scriptJs.secondKB} KB, median ${B8_staticAssetsTransfer.scriptJs.medianMs} ms, enc=${B8_staticAssetsTransfer.scriptJs.firstEncoding} |`);
    console.log(`| B9_imageRefetch | 1st ${B9_imageRefetch.firstStatus} / ${B9_imageRefetch.firstKB} KB | 2nd ${B9_imageRefetch.secondStatus} / ${B9_imageRefetch.secondKB} KB, Cache-Control: \`${B9_imageRefetch.cacheControl}\`, median ${B9_imageRefetch.medianMs} ms |`);
    console.log(`| B10_runtimeLOC | total ${B10_runtimeLOC.totalRuntimeLOC} LOC | backend=${B10_runtimeLOC.backendLOC}, frontendJS=${B10_runtimeLOC.frontendJsLOC}, style.css=${B10_runtimeLOC.styleCssLOC}, index.html=${B10_runtimeLOC.indexHtmlLOC} |`);
    console.log('\n```json');
    console.log(JSON.stringify(results, null, 2));
    console.log('```');
  } finally {
    if (sseClient) {
      sseClient.close();
    }
    if (application) {
      await application.close();
    }
    rmSync(tempDir, { recursive: true, force: true });
  }
}

await runBenchmarks();
