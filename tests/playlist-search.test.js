import test from 'node:test';
import assert from 'node:assert/strict';
import '../shared/playlist-search.js';

const createPlaylistSearch = globalThis.createMeloXinPlaylistSearch;

const items = [
    {title: '海边的风', videoId: 'BV1CZ4y1T7gC', bvid: 'BV1CZ4y1T7gC', aid: '12345'},
    {title: 'Midnight Lights · Live', videoId: 'av321', aid: '321'},
    {title: '海边的晚霞 · ＬＩＶＥ', videoId: 'BV1oA411a72k', bvid: 'BV1oA411a72k', aid: '67890'},
    {title: '海边的风', videoId: 'BV1fK4y1e7Y6', bvid: 'BV1fK4y1e7Y6', aid: null},
];

test('中文和多关键词使用原播放顺序，保留同名歌曲的独立下标', () => {
    const original = structuredClone(items);
    const search = createPlaylistSearch(items);
    assert.deepEqual([...search('海边')], [0, 2, 3]);
    assert.deepEqual([...search('海边的风')], [0, 3]);
    assert.deepEqual([...search('  liVe　 海边 ')], [2]);
    assert.deepEqual([...search('LIVE')], [1, 2]);
    assert.deepEqual([...search('light MID')], [1]);
    assert.deepEqual(items, original);
});

test('BV 和 AV 编号不区分大小写或全半角，兼容缺少另一种编号的条目', () => {
    const search = createPlaylistSearch(items);
    assert.deepEqual([...search('bv1cz4Y1t7Gc')], [0]);
    assert.deepEqual([...search('AV12345 海边')], [0]);
    assert.deepEqual([...search('ａｖ３２１')], [1]);
    assert.deepEqual([...search('67890')], [2]);
    assert.deepEqual([...search('BV1fK4')], [3]);
    assert.deepEqual([...search('avnull')], []);
    assert.deepEqual([...search('a')], []);
});

test('查询按普通文本匹配，清空后还原全部序号，重新索引跟随列表更新', () => {
    const search = createPlaylistSearch(items);
    assert.deepEqual([...search('.*')], []);
    assert.deepEqual([...search('不存在')], []);
    assert.deepEqual([...search('   ')], [0, 1, 2, 3]);
    assert.deepEqual([...createPlaylistSearch(items.toReversed())('晚霞')], [1]);
    assert.deepEqual([...createPlaylistSearch([])('')], []);
});
