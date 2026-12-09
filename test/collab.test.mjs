import assert from 'node:assert/strict';
import test from 'node:test';

import { computeProjectDiffOps } from '../public/js/collab.js';
import { createProjectHistory } from '../public/js/history.js';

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

function collectCardIds(ops) {
    const ids = new Set();
    (Array.isArray(ops) ? ops : []).forEach((op) => {
        if (op.type === 'upsert-item' && op.item?.cardId) {
            ids.add(op.item.cardId);
        } else if (op.type === 'delete-items') {
            (op.cardIds || []).forEach((id) => ids.add(id));
        }
    });
    return ids;
}

test('computeProjectDiffOps returns no ops for identical snapshots', () => {
    const snapshot = makeSnapshot('项目A', [
        makeCard('card1', { action: '开场' }),
        makeCard('card2', { action: '结尾' })
    ]);
    const ops = computeProjectDiffOps(snapshot, JSON.parse(JSON.stringify(snapshot)));
    assert.deepEqual(ops, []);
});

test('computeProjectDiffOps emits only update-meta when only meta changes', () => {
    const base = makeSnapshot('项目A', [makeCard('card1')]);
    const current = makeSnapshot('项目B', [makeCard('card1')]);
    const ops = computeProjectDiffOps(base, current);

    assert.equal(ops.length, 1);
    assert.equal(ops[0].type, 'update-meta');
    assert.equal(ops[0].name, '项目B');
    assert.equal(Object.prototype.hasOwnProperty.call(ops[0], 'scene'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(ops[0], 'aspectRatio'), false);
});

test('computeProjectDiffOps emits upsert-item with anchors for a new card and no fake reorder', () => {
    const base = makeSnapshot('项目A', [makeCard('card1'), makeCard('card2')]);
    const current = makeSnapshot('项目A', [makeCard('card1'), makeCard('card3'), makeCard('card2')]);
    const ops = computeProjectDiffOps(base, current);

    assert.equal(ops.length, 1);
    assert.equal(ops[0].type, 'upsert-item');
    assert.equal(ops[0].item.cardId, 'card3');
    assert.equal(ops[0].afterCardId, 'card1');
    assert.equal(ops[0].beforeCardId, 'card2');
    assert.equal(ops[0].insertIndex, 1);
    assert.equal(ops.some((op) => op.type === 'reorder-items'), false);
});

test('computeProjectDiffOps emits delete-items for removed cards and no fake reorder', () => {
    const base = makeSnapshot('项目A', [makeCard('card1'), makeCard('card2'), makeCard('card3')]);
    const current = makeSnapshot('项目A', [makeCard('card1'), makeCard('card3')]);
    const ops = computeProjectDiffOps(base, current);

    assert.equal(ops.length, 1);
    assert.equal(ops[0].type, 'delete-items');
    assert.deepEqual(ops[0].cardIds, ['card2']);
    assert.equal(ops.some((op) => op.type === 'reorder-items'), false);
});

test('computeProjectDiffOps emits only the edited card upsert and ignores same-image URL-only changes', () => {
    const baseCard1 = makeCard('card1', {
        action: '旧动作',
        imageId: 'img-1',
        imageSrc: 'http://server.example/a.png',
        hasImage: true
    });
    const baseCard2 = makeCard('card2', { action: '不动' });
    const base = makeSnapshot('项目A', [baseCard1, baseCard2]);

    // 仅 imageSrc 回填成不同 URL，但 imageId 相同且不是 data:，不应误报变化。
    const urlOnly = makeSnapshot('项目A', [
        makeCard('card1', {
            action: '旧动作',
            imageId: 'img-1',
            imageSrc: 'http://cdn.example/b.png',
            hasImage: true
        }),
        makeCard('card2', { action: '不动' })
    ]);
    assert.deepEqual(computeProjectDiffOps(base, urlOnly), []);

    const edited = makeSnapshot('项目A', [
        makeCard('card1', {
            action: '新动作',
            imageId: 'img-1',
            imageSrc: 'http://server.example/a.png',
            hasImage: true
        }),
        makeCard('card2', { action: '不动' })
    ]);
    const ops = computeProjectDiffOps(base, edited);

    assert.equal(ops.length, 1);
    assert.equal(ops[0].type, 'upsert-item');
    assert.equal(ops[0].item.cardId, 'card1');
    assert.equal(ops[0].item.action, '新动作');
});

test('computeProjectDiffOps emits reorder-items when retained cards change order', () => {
    const base = makeSnapshot('项目A', [makeCard('card1'), makeCard('card2'), makeCard('card3')]);
    const current = makeSnapshot('项目A', [makeCard('card2'), makeCard('card1'), makeCard('card3')]);
    const ops = computeProjectDiffOps(base, current);

    assert.equal(ops.length, 1);
    assert.equal(ops[0].type, 'reorder-items');
    assert.deepEqual(ops[0].orderedCardIds, ['card2', 'card1', 'card3']);
});

test('personal undo delta only touches my card while concurrent edits and inserts stay untouched', () => {
    // A 的编辑前状态：卡 1 旧内容、卡 2 B 的旧内容。
    const aBefore = makeSnapshot('项目A', [
        makeCard('card1', { action: 'A 的旧内容' }),
        makeCard('card2', { action: 'B 的旧内容' })
    ]);
    // A 这一步只改了卡 1。
    const aAfter = makeSnapshot('项目A', [
        makeCard('card1', { action: 'A 的新内容' }),
        makeCard('card2', { action: 'B 的旧内容' })
    ]);

    const delta = computeProjectDiffOps(aBefore, aAfter);
    assert.equal(delta.length, 1);
    assert.equal(delta[0].type, 'upsert-item');
    assert.equal(delta[0].item.cardId, 'card1');
    assert.deepEqual([...collectCardIds(delta)], ['card1']);

    // 对照组：如果拿 A 的旧状态去和“合并了 B 改动 + 新卡 3”的状态比较，
    // 会同时出现卡 2 与卡 3。个人撤销用的 minimal delta 不应包含它们。
    const combined = makeSnapshot('项目A', [
        makeCard('card1', { action: 'A 的新内容' }),
        makeCard('card2', { action: 'B 的新内容' }),
        makeCard('card3', { action: 'B 新增' })
    ]);
    const broadIds = collectCardIds(computeProjectDiffOps(aBefore, combined));
    assert.equal(broadIds.has('card2'), true);
    assert.equal(broadIds.has('card3'), true);

    const deltaIds = collectCardIds(delta);
    assert.equal(deltaIds.has('card2'), false);
    assert.equal(deltaIds.has('card3'), false);
});

test('history peekUndo/peekRedo preview transforms without mutating stacks', () => {
    const history = createProjectHistory();
    history.reset({ v: 0 });
    history.record({ v: 1 }, { label: '一步', view: 'editor', immediate: true });
    history.record({ v: 2 }, { label: '二步', view: 'editor', immediate: true });

    const stateBeforePeek = history.getState('editor');
    const undoPreview = history.peekUndo('editor');
    assert.equal(undoPreview.previousSnapshot.v, 2);
    assert.equal(undoPreview.snapshot.v, 1);
    assert.equal(undoPreview.label, '二步');
    assert.equal(undoPreview.view, 'editor');
    // 预览不改变栈状态
    assert.deepEqual(history.getState('editor'), stateBeforePeek);

    // 返回的是克隆，篡改预览不影响真正的撤销结果
    undoPreview.snapshot.v = 999;
    undoPreview.previousSnapshot.v = 999;

    const undoResult = history.undo('editor');
    assert.equal(undoResult.snapshot.v, 1);
    assert.equal(undoResult.previousSnapshot.v, 2);
    assert.equal(undoResult.label, '二步');
    assert.equal(undoResult.view, 'editor');

    const stateAfterUndo = history.getState('editor');
    const redoPreview = history.peekRedo('editor');
    assert.equal(redoPreview.previousSnapshot.v, 1);
    assert.equal(redoPreview.snapshot.v, 2);
    assert.equal(redoPreview.label, '二步');
    assert.deepEqual(history.getState('editor'), stateAfterUndo);

    redoPreview.snapshot.v = 777;
    const redoResult = history.redo('editor');
    assert.equal(redoResult.snapshot.v, 2);
    assert.equal(redoResult.previousSnapshot.v, 1);
    assert.equal(redoResult.label, '二步');
});

test('history peekUndo/peekRedo return null when unavailable and respect rundown boundary', () => {
    const empty = createProjectHistory();
    empty.reset({ v: 0 });
    assert.equal(empty.peekUndo('editor'), null);
    assert.equal(empty.peekRedo('editor'), null);

    const history = createProjectHistory();
    history.reset({ name: 'A', shots: [{ shotUnitId: 'u1' }], rundown: { version: 1, days: [] } });
    history.record(
        { name: 'A', shots: [], rundown: { version: 1, days: [] } },
        { label: '删除分镜', view: 'editor', immediate: true }
    );
    // 当前状态是编辑视图变更，rundown 视图不应越界撤销。
    assert.equal(history.peekUndo('rundown'), null);
    // editor 视图仍可预览这次撤销。
    const preview = history.peekUndo('editor');
    assert.equal(preview.snapshot.shots.length, 1);
    assert.equal(preview.previousSnapshot.shots.length, 0);
    assert.equal(preview.label, '删除分镜');
});
