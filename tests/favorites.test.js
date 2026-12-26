import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesVideo, parseFolderId, parseVideoId, videoUrl} from '../shared/identity.js';
import {loadFolder, loadPartCount} from '../background/favorites-api.js';

const bvid = 'BV1CZ4y1T7gC';
const folderLink = 'https://space.bilibili.com/123/favlist?fid=42&ftype=create';
const video = id => ({type: 2, id, title: `视频 ${id}`, attr: 0, page: 1, duration: 180});
const page = (medias, total, more = false) => ({
    code: 0,
    data: {info: {id: 42, title: '音乐', media_count: total}, medias, has_more: more},
});
const reply = result => async () => Response.json(result);

test('识别收藏夹链接和 ID，拒绝 UID、歧义参数、伪造来源与非法数字', () => {
    assert.equal(parseFolderId(folderLink), '42');
    assert.equal(parseFolderId('https://www.bilibili.com/medialist/play?media_id=045'), '45');
    assert.equal(parseFolderId('  00042  '), '42');
    assert.equal(parseFolderId(42), '42');
    assert.equal(parseFolderId('123456789012345678'), '123456789012345678');
    for (const invalid of [
        0, '0', -1, '1.2', '42x', '1e3', null, [], true, 1e18,
        'https://space.bilibili.com/123/favlist', 'https://evil.com/?fid=42',
        'https://space.bilibili.com.attacker.example/?fid=42', 'https://space.bilibili.com:88/?fid=42',
        'https://x@space.bilibili.com/?fid=42', 'https://space.bilibili.com/?fid=4%262',
        folderLink + '&fid=13', folderLink + '&media_id=7',
    ]) assert.equal(parseFolderId(invalid), null, String(invalid));
});

test('导航限于官方视频页，BV 和 AV 都能匹配同一项', () => {
    const item = {bvid, aid: '123', link: 'javascript:alert(1)'};
    const url = videoUrl(item);
    assert.equal(url, `https://www.bilibili.com/video/${bvid}/`);
    assert.equal(parseVideoId(url + '?p=3#header'), bvid);
    assert.equal(parseVideoId(videoUrl({aid: 123})), 'av123');
    assert.equal(parseVideoId('https://www.bilibili.com/video/av123'), 'av123');
    assert.equal(matchesVideo(item, 'av123'), true);
    assert.equal(matchesVideo(item, bvid), true);
    assert.equal(matchesVideo(item, 'av12'), false);
    assert.equal(matchesVideo({}, null), false);
    for (const invalid of [
        'https://www.bilibili.com.example.com/video/av123', 'http://www.bilibili.com/video/av123',
        'https://www.bilibili.com/video/av123/subpath', 'https://www.bilibili.com/video/BV123',
        'https://www.bilibili.com/video/av0', 'https://www.bilibili.com/video/av123%2F',
    ]) assert.equal(parseVideoId(invalid), null);
    assert.throws(() => videoUrl({videoId: '../redirect'}), {code: 'INVALID_VIDEO'});
});

test('活动页只从官方活动路径中读取唯一的合法 bvid，普通视频仍以路径为准', () => {
    const id = 'BV1A54y1x7Dj';
    const festival = 'https://www.bilibili.com/festival/2021bnj';
    assert.equal(parseVideoId(festival + '?bvid=' + id), id);
    assert.equal(parseVideoId(festival + '/?from=share&bvid=' + id + '&p=1#player'), id);
    assert.equal(parseVideoId(videoUrl({bvid}) + '?bvid=' + id), bvid);
    for (const invalid of [
        festival, festival + '#bvid=' + id, festival + '?bvid=av123', festival + '?bvid=BV12',
        festival + '?bvid=' + id + '&bvid=' + id, festival + '?bvid=' + id + '&bvid=' + bvid,
        festival + '/extra?bvid=' + id, 'https://www.bilibili.com/festival/?bvid=' + id,
        'https://www.bilibili.com/other?bvid=' + id, 'https://www.bilibili.com.example/festival/a?bvid=' + id,
        'http://www.bilibili.com/festival/a?bvid=' + id, 'https://x@www.bilibili.com/festival/a?bvid=' + id,
    ]) assert.equal(parseVideoId(invalid), null, invalid);
});

test('按收藏顺序读取全部页面，规范化字段、过滤失效内容并跨页去重', async () => {
    const first = Array.from({length: 20}, (_, i) => video(i + 1));
    first[0].bv_id = bvid;
    const second = [
        video(1), {type: 2, bvid}, {...video(21), page: 3},
        {...video(22), page: undefined, bvid: 'bad', link: 'https://bad.example'},
        {...video(23), attr: 1}, {...video(24), attr: 9}, {...video(25), type: 12},
        {...video(26), type: 21}, {...video(27), title: '已失效视频'}, {type: 2, id: 0},
    ];
    const progress = [];
    let requests = 0;
    const folder = await loadFolder(folderLink, {
        onProgress: info => progress.push(info),
        async fetchImpl(href, init) {
            const url = new URL(href);
            assert.equal(url.origin + url.pathname, 'https://api.bilibili.com/x/v3/fav/resource/list');
            assert.deepEqual(Object.fromEntries(url.searchParams), {
                media_id: '42', pn: String(++requests), ps: '20', type: '0', order: 'mtime', platform: 'web',
            });
            assert.equal(init.credentials, 'include');
            assert.equal(init.redirect, 'error');
            return Response.json(requests === 1 ? page(first, 30, true) : page(second, 30));
        },
    });
    assert.equal(requests, 2);
    assert.deepEqual(progress, [{page: 1, total: 30, loaded: 20}, {page: 2, total: 30, loaded: 30}]);
    assert.equal(folder.title, '音乐');
    assert.equal(folder.folderId, '42');
    assert.equal(folder.items.length, 22);
    assert.equal(folder.skippedCount, 8);
    assert.deepEqual(folder.items[0], {
        videoId: bvid, bvid, aid: '1', title: '视频 1', durationSeconds: 180, partCount: 1,
    });
    assert.equal(folder.items.at(-2).partCount, 3);
    assert.equal(folder.items.at(-1).partCount, null);
    assert.equal(videoUrl(folder.items.at(-1)), 'https://www.bilibili.com/video/av22/');
});

test('空收藏夹与全部失效的收藏夹保留不同跳过数量', async () => {
    for (const rows of [[], null, [{...video(1), attr: 9}]]) {
        const count = rows?.length ?? 0;
        const folder = await loadFolder('42', {fetchImpl: reply(page(rows, count))});
        assert.deepEqual(folder.items, []);
        assert.equal(folder.skippedCount, count);
    }
});

test('同一视频先返回 AV、后返回 BV 时补齐别名，仍保留第一次的顺序', async () => {
    const rows = [video(1), video(2), {...video(1), bvid}];
    const folder = await loadFolder(42, {fetchImpl: reply(page(rows, 3))});
    assert.deepEqual(folder.items.map(item => item.videoId), [bvid, 'av2']);
    assert.equal(matchesVideo(folder.items[0], 'av1'), true);
    assert.equal(folder.skippedCount, 1);
});

test('遇到权限、限频、业务错误、错误格式时不发起重试', async () => {
    for (const [payload, code] of [
        [403, 'FORBIDDEN'], [429, 'RATE_LIMITED'], [412, 'RATE_LIMITED'],
        [{code: -101}, 'LOGIN_REQUIRED'], [{code: -403}, 'FORBIDDEN'],
        [{code: -352}, 'RATE_LIMITED'], [{code: -400}, 'API_ERROR'],
        [{}, 'INVALID_RESPONSE'], [{code: 0, data: {}}, 'INVALID_RESPONSE'],
        ['<html>', 'INVALID_RESPONSE'],
    ]) {
        let calls = 0;
        await assert.rejects(loadFolder(42, {
            async fetchImpl() {
                calls++;
                if (typeof payload === 'number') return new Response(null, {status: payload});
                if (typeof payload === 'string') return new Response(payload);
                return Response.json(payload);
            },
        }), {code});
        assert.equal(calls, 1);
    }
});

test('拒绝交付重复页、异常空页、缺失页面、读取中变更的列表', async () => {
    const first = page([video(1)], 3, true);
    for (const [last, code] of [
        [first, 'REPEATED_PAGE'], [page([], 3), 'INCOMPLETE'], [page([null, null], 3), 'INCOMPLETE'],
        [page([video(2)], 3), 'INCOMPLETE'], [page([video(2)], 2), 'FOLDER_CHANGED'],
        [{code: -403}, 'FORBIDDEN'],
    ]) {
        const pages = [first, last];
        await assert.rejects(loadFolder('42', {fetchImpl: async () => Response.json(pages.shift())}), {code});
        assert.equal(pages.length, 0);
    }
});

test('异常的无限分页在设定上限处停止', async () => {
    let calls = 0;
    await assert.rejects(loadFolder('42', {
        fetchImpl: async () => Response.json(page([video(++calls)], 10000, true)),
    }), {code: 'PAGE_LIMIT'});
    assert.equal(calls, 500);
});

test('暂时性服务器错误只补一次请求，网络持续失败时明确报错', async () => {
    let calls = 0;
    const folder = await loadFolder(42, {
        fetchImpl: async () => ++calls === 1 ? new Response(null, {status: 503}) : Response.json(page([], 0)),
    });
    assert.equal(calls, 2);
    assert.equal(folder.items.length, 0);
    calls = 0;
    await assert.rejects(loadFolder(42, {
            fetchImpl: async () => {
                calls++;
                throw new TypeError('offline');
            }
        }),
        {code: 'NETWORK'});
    assert.equal(calls, 2);
});

test('请求达到期限后中止，第二次超时后停止', async () => {
    let calls = 0;
    await assert.rejects(loadFolder(42, {
        timeoutMs: 5,
        async fetchImpl(_, {signal}) {
            calls++;
            return new Promise((_, reject) => {
                const fail = setTimeout(() => reject(new Error('未触发超时')), 500);
                signal.addEventListener('abort', () => {
                    clearTimeout(fail);
                    reject(signal.reason);
                }, {once: true});
            });
        },
    }), {code: 'TIMEOUT'});
    assert.equal(calls, 2);
});

test('用户主动取消立即停止，分页过程中取消不会提交部分数据', async () => {
    let calls = 0;
    const controller = new AbortController();
    const options = {
        signal: controller.signal,
        fetchImpl: async () => Response.json(page([video(++calls)], 3, true)),
        onProgress: () => controller.abort(),
    };
    await assert.rejects(loadFolder(42, options), {code: 'CANCELLED'});
    await assert.rejects(loadFolder(42, options), {code: 'CANCELLED'});
    assert.equal(calls, 1);
});

test('网络请求进行中取消会同步触发传入 fetch 的信号，不重试', async () => {
    const controller = new AbortController();
    let calls = 0;
    const reading = loadFolder(42, {
        signal: controller.signal,
        fetchImpl: async (_, {signal}) => {
            calls++;
            return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
        },
    });
    controller.abort();
    await assert.rejects(reading, {code: 'CANCELLED'});
    assert.equal(calls, 1);
});

test('按 BV 或 AV 读取分 P 列表，不将空响应或错序分 P 当成单 P', async () => {
    for (const [item, expected] of [[{bvid}, `bvid=${bvid}`], [{videoId: 'av123'}, 'aid=123']]) {
        const count = await loadPartCount(item, {
            async fetchImpl(url) {
                assert.equal(url, `https://api.bilibili.com/x/player/pagelist?${expected}`);
                return Response.json({code: 0, data: [{page: 1}, {page: 2}]});
            },
        });
        assert.equal(count, 2);
    }
    for (const data of [null, [], [{page: 2}], [{page: 1}, {page: 3}]]) {
        await assert.rejects(loadPartCount({bvid}, {fetchImpl: reply({code: 0, data})}), {code: 'INVALID_PARTS'});
    }
});

const idsUrl = 'https://api.bilibili.com/x/v3/fav/resource/ids?media_id=42&platform=web';
const viewUrl = 'https://api.bilibili.com/x/web-interface/view?aid=';

// 先按收藏顺序分页，再从页内隐藏缺项，后续页不会前移补位。
function sampleFolder(missing = [38], detail = () => Response.json({code: -404})) {
    const rows = Array.from({length: 61}, (_, i) => video(i + 1));
    [rows[0], rows[1]] = [rows[1], rows[0]];
    rows[3].attr = rows[56].attr = 1;
    rows[13].type = rows[50].type = 24;
    const ids = rows.map(({id, type}) => ({id, type}));
    const pages = [0, 20, 40, 60].map(start =>
        rows.slice(start, start + 20).filter(row => !missing.includes(row.id)));
    const checks = [];

    async function fetchImpl(href, init) {
        const url = new URL(href);
        if (url.pathname === '/x/v3/fav/resource/list') {
            const pn = Number(url.searchParams.get('pn'));
            return Response.json(page(pages[pn - 1], 61, pn < pages.length));
        }
        checks.push((init.method ?? 'GET') + ' ' + href);
        if (href === idsUrl) return Response.json({code: 0, data: ids});
        if (href.startsWith(viewUrl)) return detail();
        return Response.json({code: -400});
    }

    return {pages, ids, checks, fetchImpl};
}

test('正常返回全部条目时，过滤失效视频和非视频不触发补查', async () => {
    const sample = sampleFolder([]);
    const folder = await loadFolder(42, sample);
    assert.equal(folder.items.length, 57);
    assert.equal(folder.skippedCount, 4);
    assert.deepEqual(sample.checks, []);
});

test('四页中间漏一项，经有序 ID 列表和详情业务码 -404 双重确认后计入跳过', async () => {
    const sample = sampleFolder();
    assert.deepEqual(sample.pages.map(rows => rows.length), [20, 19, 20, 1]);
    const folder = await loadFolder(42, sample);
    assert.equal(folder.items.length, 56);
    assert.equal(folder.skippedCount, 5);
    const expected = sample.ids.filter(({id}) => ![4, 14, 38, 51, 57].includes(id));
    assert.deepEqual(folder.items.map(item => item.aid), expected.map(row => String(row.id)));
    assert.deepEqual(sample.checks, ['GET ' + idsUrl, 'GET ' + viewUrl + '38']);
});

test('详情 HTTP 404、正常可访问、权限不足都不能作为视频失效的证据', async () => {
    for (const [response, code] of [
        [() => Response.json({code: -404}, {status: 404}), 'NOT_FOUND'],
        [() => Response.json({code: 0, data: {aid: 38}}), 'INCOMPLETE'],
        [() => Response.json({code: -403}), 'FORBIDDEN'],
    ]) {
        const sample = sampleFolder([38], response);
        await assert.rejects(loadFolder(42, sample), {code});
        assert.deepEqual(sample.checks, ['GET ' + idsUrl, 'GET ' + viewUrl + '38']);
    }
});

test('逐页校验 ID、类型和顺序，拒绝错页、错序、缺页以及非视频缺项', async () => {
    for (const change of [
        ({ids}) => ids.pop(),
        ({ids}) => {
            ids[8].id = 100;
        },
        ({ids}) => {
            ids[8].type = 24;
        },
        ({ids}) => {
            ids[37].type = 24;
        },
        ({ids}) => {
            ids[37].id = ids[36].id;
        },
        ({pages}) => {
            [pages[1][0], pages[1][1]] = [pages[1][1], pages[1][0]];
        },
        ({pages}) => pages[1].push(pages[2].shift()),
        ({pages}) => pages.pop(),
    ]) {
        const sample = sampleFolder();
        change(sample);
        await assert.rejects(loadFolder(42, sample), {code: 'INCOMPLETE'});
        assert.ok(sample.checks.every(check => check === 'GET ' + idsUrl), '异常列表不应请求视频详情');
    }
});

test('最多补查十个缺项，超出上限不逐条请求详情', async () => {
    const ten = Array.from({length: 10}, (_, i) => i + 21);
    const sample = sampleFolder(ten);
    const folder = await loadFolder(42, sample);
    assert.equal(folder.items.length, 47);
    assert.equal(folder.skippedCount, 14);
    assert.deepEqual(sample.checks, ['GET ' + idsUrl, ...ten.map(id => 'GET ' + viewUrl + id)]);
    const overflow = sampleFolder([...ten, 31]);
    await assert.rejects(loadFolder(42, overflow), {code: 'INCOMPLETE'});
    assert.deepEqual(overflow.checks, []);
});

test('补查详情遇到限频或取消时立即终止，不再请求下一项', async () => {
    for (const code of ['RATE_LIMITED', 'CANCELLED']) {
        const controller = new AbortController();
        const sample = sampleFolder([38, 39], () => {
            if (code === 'RATE_LIMITED') return Response.json({code: -352});
            controller.abort();
            return Response.json({code: -404});
        });
        await assert.rejects(loadFolder(42, {fetchImpl: sample.fetchImpl, signal: controller.signal}), {code});
        assert.deepEqual(sample.checks, ['GET ' + idsUrl, 'GET ' + viewUrl + '38']);
    }
});
