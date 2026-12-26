import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPlayback, move} from '../shared/playback-policy.js';

test('拒绝空列表、越界和非法操作', () => {
    for (const args of [[0], [3, -1], [1, 1], [1, 0, 'invalid']]) {
        assert.throws(() => createPlayback(...args), RangeError);
    }
    assert.throws(() => move(createPlayback(1), 'JUMP', 1));
    assert.throws(() => move(createPlayback(1), 'SKIP'));
});

test('顺序从指定项播放，结尾停止；默认列表双向循环', () => {
    assert.equal(move(createPlayback(3, 1, 'order'), 'VIDEO_ENDED').currentIndex, 2);
    assert.equal(move(createPlayback(3, 2, 'order'), 'VIDEO_ENDED').effect, 'complete');
    assert.equal(move(createPlayback(3, 0, 'order'), 'PREVIOUS').effect, 'boundary');
    assert.equal(move(createPlayback(3, 2), 'VIDEO_ENDED').currentIndex, 0);
    assert.equal(move(createPlayback(3), 'PREVIOUS').currentIndex, 2);
});

test('单曲只在自然结束时重播；单项顺序停止，其余模式原地重播', () => {
    const single = createPlayback(3, 1, 'single');
    assert.equal(move(single, 'VIDEO_ENDED').effect, 'replay');
    assert.equal(move(single, 'NEXT').currentIndex, 2);
    assert.equal(move(single, 'PREVIOUS').currentIndex, 0);
    assert.equal(move(single, 'JUMP', 0).currentIndex, 0);
    for (const mode of ['loop', 'shuffle', 'single', 'order']) {
        assert.equal(move(createPlayback(1, 0, mode), 'VIDEO_ENDED').effect,
            mode === 'order' ? 'complete' : 'replay');
    }
});

test('随机每轮无重复、轮间不连播同一项，回退和前进均保留历史', () => {
    for (const total of [2, 3, 11, 40]) {
        let state = createPlayback(total, 1, 'shuffle');
        const path = [1];
        for (let i = 1; i < total * 5; i++) {
            const before = structuredClone(state);
            const result = move(state, 'VIDEO_ENDED');
            assert.deepEqual(state, before);
            state = {...state, ...result};
            assert.notEqual(state.currentIndex, path.at(-1));
            path.push(state.currentIndex);
            if (path.length % total === 0) assert.equal(new Set(path.slice(-total)).size, total);
        }
        for (const index of path.slice(0, -1).reverse()) {
            state = {...state, ...move(state, 'PREVIOUS')};
            assert.equal(state.currentIndex, index);
        }
        assert.equal(move(state, 'PREVIOUS').effect, 'boundary');
        for (const index of path.slice(1)) {
            state = {...state, ...move(state, 'NEXT')};
            assert.equal(state.currentIndex, index);
        }
    }
});

test('随机点播移出待播项，后退返回点播前的真实位置', () => {
    let state = createPlayback(3, 0, 'shuffle');
    state = {...state, ...move(state, 'JUMP', 2)};
    assert.equal(move(state, 'PREVIOUS').currentIndex, 0);
    assert.equal(move(state, 'NEXT').currentIndex, 1);
});
