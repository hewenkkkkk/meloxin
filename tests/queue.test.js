import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import {createQueueService} from '../background/queue-service.js';

const space = 'https://space.bilibili.com/123/favlist?fid=456';
const popup = {id: 'ext', url: 'chrome-extension://ext/popup/popup.html'};
const items = [1, 2, 3].map(n => ({
    videoId: 'BV123456789' + n, bvid: 'BV123456789' + n, aid: String(n),
    durationSeconds: 100, title: '歌曲 ' + n, partCount: 1
}));
const token = ({sessionId, transitionId, videoId}) => ({sessionId, transitionId, videoId});

function area() {
    const data = {};
    return {
        data,
        async get(keys) {
            const result = {};
            for (const key of [keys].flat()) if (key in data) result[key] = structuredClone(data[key]);
            return result;
        },
        async set(changes) {
            Object.assign(data, structuredClone(changes));
        },
        async remove(keys) {
            for (const key of [keys].flat()) delete data[key];
        }
    };
}

function harness() {
    const urls = {1: space, 2: space};
    const navigations = [];
    const events = [];
    const storage = {local: area(), session: area()};
    const api = {
        storage,
        tabs: {
            async get(id) {
                return {id, url: urls[id], active: true};
            },
            async update(id, {url}) {
                const saved = storage.session.data['session:' + id];
                assert.equal(url, 'https://www.bilibili.com/video/' + saved.videoId + '/');
                urls[id] = url;
                navigations.push({id, url});
            },
            async sendMessage(id, message) {
                events.push({id, ...message});
                return {success: true};
            }
        },
        runtime: {
            id: 'ext',
            getURL: path => 'chrome-extension://ext/' + path,
            async sendMessage(message) {
                events.push(message);
            }
        }
    };
    const options = {
        async fetchFolder(folderId) {
            return {folderId, title: '测试收藏夹', items: structuredClone(items), fetchedAt: 123, skippedCount: 0};
        },
        async fetchParts() {
            return 1;
        }
    };
    const service = () => createQueueService(api, {
        fetchFolder: (...args) => options.fetchFolder(...args),
        fetchParts: (...args) => options.fetchParts(...args)
    });

    const env = {
        api, storage, options, urls, events, navigations, queue: service(),
        restart() {
            env.queue = service();
        },
        send(action, payload = {}, sender = popup) {
            return env.queue.handle({action, requestId: crypto.randomUUID(), payload}, sender);
        },
        popup(action, payload, tabId = 1) {
            return env.send(action, {tabId, ...payload});
        },
        page(action, payload, id = 1, overrides = {}) {
            return env.send(action, payload, {id: 'ext', tab: {id}, frameId: 0, url: urls[id], ...overrides});
        },
        async state(id = 1) {
            return (await env.popup('GET_ACTIVE_SESSION', {}, id)).data;
        },
        async start(mode = 'loop', index = 0, id = 1) {
            const loaded = await env.popup('LOAD_FOLDER', {input: '456'}, id);
            assert.ok(loaded.success, loaded.message);
            const result = await env.popup('START_QUEUE', {folderId: '456', mode, index}, id);
            assert.ok(result.success, result.message);
            return result.data.session;
        }
    };
    return env;
}

test('T07/T11/T13/T20 弹窗关闭、后台重启和并发结束事件都不多切一首', async () => {
    const e = harness();
    const a = await e.start('order');
    e.api.runtime.sendMessage = async () => {
        throw new Error('Popup closed');
    };
    e.restart();
    const ended = () => e.page('VIDEO_ENDED', token(a));
    const results = await Promise.all([ended(), ended(), ended()]);
    assert.equal(results.filter(r => r.success).length, 1);
    const b = (await e.state()).session;
    assert.equal(b.currentIndex, 1);
    assert.equal(e.navigations.length, 2);
    assert.equal((await e.page('UPDATE_PROGRESS', {...token(a), positionSeconds: 10})).errorCode, 'STALE');
    const c = (await e.page('VIDEO_ENDED', token(b))).data.session;
    assert.equal(c.currentIndex, 2);
    const end = await e.page('VIDEO_ENDED', token(c));
    assert.equal(end.data.effect, 'complete');
    assert.equal(end.data.session.status, 'completed');
    assert.equal((await e.page('GET_ACTIVE_SESSION')).data.session, null);
    assert.equal(e.navigations.length, 3);
});

test('T08/T10 从列表末尾循环，单曲重播更新标记且仍可手动换歌', async () => {
    const e = harness();
    const last = await e.start('loop', 2);
    const first = (await e.page('VIDEO_ENDED', token(last))).data.session;
    assert.equal(first.currentIndex, 0);
    await e.page('SET_MODE', {...token(first), mode: 'single'});
    const replay = await e.page('VIDEO_ENDED', token(first));
    assert.equal(replay.data.effect, 'replay');
    assert.equal(e.navigations.length, 2);
    assert.equal((await e.page('VIDEO_ENDED', token(first))).errorCode, 'STALE');
    assert.equal((await e.page('NEXT', token(replay.data.session))).data.session.currentIndex, 1);
});

test('T09 后台回收后，随机顺序、模式和回退历史仍可用', async () => {
    const e = harness();
    const a = await e.start('shuffle');
    const b = (await e.page('NEXT', token(a))).data.session;
    e.restart();
    await e.popup('LOAD_FOLDER', {input: '456'});
    const c = (await e.page('VIDEO_ENDED', token(b))).data.session;
    assert.equal(new Set([a.videoId, b.videoId, c.videoId]).size, 3);
    assert.equal((await e.page('PREVIOUS', token(c))).data.session.videoId, b.videoId);
});

test('T15 会话隔离、关闭清理、跨标签页和非顶层消息拒绝', async () => {
    const e = harness();
    const a = await e.start();
    const b = await e.start('single', 1, 2);
    for (const result of [
        await e.page('NEXT', {...token(b), tabId: 2}, 1),
        await e.page('NEXT', token(a), 2),
        await e.page('STOP_QUEUE', token(a), 1, {frameId: 1}),
        await e.page('VIDEO_ENDED', token(a), 1, {id: 'foreign'}),
        await e.page('VIDEO_ENDED', token(a), 1, {url: e.urls[2]}),
        await e.page('VIDEO_ENDED', token(a), 1, {url: 'https://www.bilibili.com.invalid/video/'}),
        await e.popup('VIDEO_ENDED', token(a)),
        await e.popup('SET_MODE', {...token(a), mode: 'unknown'}),
        await e.popup('JUMP', {...token(a), index: -1}),
        await e.queue.handle(null, popup)
    ]) assert.equal(result.success, false);
    assert.deepEqual((await e.state()).session, a);
    assert.deepEqual((await e.state(2)).session, b);
    await e.queue.removeTab(1);
    assert.equal((await e.state()).folder, null);
    assert.equal((await e.state()).session, null);
    assert.deepEqual((await e.state(2)).session, b);
    assert.equal(e.storage.local.data.resume.videoId, b.videoId);
});

test('播放页按需读取列表，仅返回本标签页展示字段，普通会话查询不带列表或续播记录', async () => {
    const e = harness();
    const a = await e.start('shuffle');
    const folder = await e.options.fetchFolder('789');
    folder.items = [items[1]];
    e.options.fetchFolder = async () => folder;
    await e.popup('LOAD_FOLDER', {input: '789'}, 2);
    const b = (await e.popup('START_QUEUE', {folderId: '789', index: 0}, 2)).data.session;
    e.restart();
    const snapshot = (await e.page('GET_ACTIVE_SESSION')).data;
    assert.deepEqual(Object.keys(snapshot).sort(), ['session', 'sourceFolderId']);
    assert.equal(snapshot.session.folderFetchedAt, 123);
    assert.equal(snapshot.session.items, undefined);
    assert.equal(snapshot.session.shuffle, undefined);
    const visible = items.map(({partCount, ...item}) => item);
    assert.deepEqual((await e.page('GET_PLAYLIST', token(a))).data, {items: visible});
    assert.deepEqual((await e.page('GET_PLAYLIST', token(b), 2)).data, {items: [visible[1]]});
    assert.equal((await e.popup('GET_PLAYLIST', token(a))).success, false);
    assert.equal(e.storage.local.data.resume.videoId, b.videoId);
});

test('播放页列表与点播均拒绝跨标签、子框架、旧页面、过期标记和暂停会话', async () => {
    const e = harness();
    const a = await e.start();
    const b = await e.start('loop', 1, 2);
    const original = e.urls[1];
    const target = {index: 2, targetVideoId: items[2].videoId};
    const actions = ['GET_PLAYLIST', 'JUMP'];
    for (const action of actions) {
        const payload = {...token(a), ...target};
        for (const reply of [
            await e.page(action, target),
            await e.page(action, {...payload, tabId: 2}),
            await e.page(action, {...payload, sessionId: b.sessionId}),
            await e.page(action, {...payload, transitionId: 0}),
            await e.page(action, {...payload, videoId: b.videoId}),
            await e.page(action, payload, 2),
            await e.page(action, payload, 1, {frameId: 1}),
            await e.page(action, payload, 1, {url: space}),
            await e.page(action, payload, 1, {url: e.urls[2]}),
            await e.page(action, payload, 1, {documentLifecycle: 'cached'}),
            await e.page(action, payload, 1, {id: 'other'}),
        ]) {
            assert.equal(reply.success, false);
            assert.equal(reply.data, null);
        }
    }
    assert.equal((await e.page('GET_ACTIVE_SESSION', {}, 1, {url: e.urls[2]})).data.session, null);
    const getTab = e.api.tabs.get;
    e.api.tabs.get = async id => ({...await getTab(id), pendingUrl: e.urls[2]});
    for (const action of actions) {
        assert.equal((await e.page(action, {...token(a), ...target})).success, false);
    }
    e.api.tabs.get = getTab;
    e.urls[1] = e.urls[2];
    for (const action of actions) {
        const result = await e.page(action, {...token(a), ...target}, 1, {url: original});
        assert.equal(result.success, false);
    }
    await e.queue.urlChanged(1, {url: e.urls[1]});
    const paused = (await e.state()).session;
    assert.equal(paused.status, 'paused');
    e.urls[1] = original;
    for (const action of actions) {
        assert.equal((await e.page(action, {...token(paused), ...target})).success, false);
    }
    assert.equal(e.navigations.length, 2);
    assert.deepEqual((await e.state(2)).session, b);
});

test('播放页点播必须同时提供原列表序号和对应视频 ID，弹窗仍可仅按序号点播', async () => {
    const e = harness();
    const a = await e.start();
    const targetVideoId = items[2].videoId;
    for (const target of [
        {index: 2}, {index: 2, targetVideoId: ''}, {index: 1, targetVideoId},
        {targetVideoId}, {index: '2', targetVideoId}, {index: 3, targetVideoId},
        {index: 2, targetVideoId: 'av3'},
    ]) assert.equal((await e.page('JUMP', {...token(a), ...target})).success, false);
    assert.equal(e.navigations.length, 1);
    const jump = await e.page('JUMP', {...token(a), index: 2, targetVideoId});
    assert.equal(jump.data.session.videoId, targetVideoId);
    assert.equal(jump.data.session.currentIndex, 2);
    assert.equal((await e.page('GET_PLAYLIST', token(a))).errorCode, 'STALE');
    assert.equal((await e.popup('JUMP', {...token(jump.data.session), index: 1})).data.session.currentIndex, 1);
    assert.equal(e.navigations.length, 3);
});

test('普通视频跳转同 BV 活动页保留队列，旧页不能误切歌，活动页可继续播放和自动切歌', async () => {
    const e = harness();
    const a = await e.start('order');
    const original = e.urls[1];
    const festival = 'https://www.bilibili.com/festival/2021bnj?bvid=' + a.videoId;
    await e.page('UPDATE_PROGRESS', {...token(a), positionSeconds: 42});
    const before = (await e.state()).session;
    const getTab = e.api.tabs.get;
    e.api.tabs.get = async id => ({...await getTab(id), pendingUrl: festival});
    await e.queue.urlChanged(1, {url: festival, status: 'loading'});
    assert.equal((await e.page('VIDEO_ENDED', token(a))).success, false);
    await e.page('LEAVE_QUEUE', token(a));
    e.api.tabs.get = getTab;
    e.urls[1] = festival;
    await e.queue.urlChanged(1, {status: 'complete'});
    assert.deepEqual((await e.page('GET_ACTIVE_SESSION')).data.session, before);
    assert.equal((await e.page('GET_ACTIVE_SESSION', {}, 1, {url: original})).data.session, null);
    for (const stale of [{url: original}, {documentLifecycle: 'cached'}]) {
        assert.equal((await e.page('VIDEO_ENDED', token(a), 1, stale)).success, false);
    }
    assert.equal((await e.page('GET_PLAYLIST', token(a))).data.items.length, items.length);
    assert.equal((await e.popup('CONTINUE', token(a))).success, true);
    assert.equal(e.events.at(-1).action, 'CONTINUE');
    assert.equal(e.navigations.length, 1);
    const next = await e.page('VIDEO_ENDED', token(a));
    assert.equal(next.data.session.videoId, items[1].videoId);
    assert.equal(e.navigations.length, 2);
});

test('活动页切到其他视频或失去明确的 bvid 后暂停接管', async () => {
    for (const search of ['', '?bvid=' + items[1].bvid, '?bvid=' + items[0].bvid + '&bvid=' + items[1].bvid]) {
        const e = harness();
        const a = await e.start();
        e.urls[1] = 'https://www.bilibili.com/festival/2021bnj' + search;
        await e.queue.urlChanged(1, {url: e.urls[1]});
        assert.equal((await e.state()).session.status, 'paused');
        assert.equal((await e.page('GET_ACTIVE_SESSION')).data.session, null);
        assert.equal((await e.page('VIDEO_ENDED', token(a))).success, false);
        assert.equal(e.navigations.length, 1);
    }
});

test('T16 进入其他视频即暂停，返回原地址也需要显式恢复；退出后不再响应', async () => {
    const e = harness();
    const a = await e.start();
    const original = e.urls[1];
    e.urls[1] = e.urls[1].replace(a.videoId, items[1].videoId);
    await e.queue.urlChanged(1, {url: e.urls[1]});
    const paused = (await e.state()).session;
    assert.equal(paused.status, 'paused');
    e.urls[1] = original;
    await e.queue.urlChanged(1, {url: original});
    assert.equal((await e.page('GET_ACTIVE_SESSION')).data.session, null);
    assert.equal(e.navigations.length, 1);
    const resumed = (await e.popup('CONTINUE', token(paused))).data.session;
    assert.equal(resumed.status, 'active');
    assert.equal(e.navigations.length, 2);
    await e.popup('CONTINUE', token(resumed));
    assert.equal(e.events.at(-1).action, 'CONTINUE');
    assert.ok((await e.page('STOP_QUEUE', token(resumed))).success);
    assert.equal((await e.state()).session, null);
    assert.equal((await e.page('VIDEO_ENDED', token(resumed))).success, false);
    assert.equal(e.navigations.length, 2);
});

test('T17 重启不自动导航，主动恢复时按视频标识重定位并限制进度', async () => {
    const e = harness();
    const a = await e.start('single');
    await e.page('UPDATE_PROGRESS', {...token(a), positionSeconds: 307});
    assert.equal(e.storage.local.data.resume.positionSeconds, 99);
    assert.ok(!('items' in e.storage.local.data.resume));
    await e.queue.removeTab(1);
    e.restart();
    assert.equal((await e.state()).session, null);
    assert.equal(e.navigations.length, 1);
    const folder = await e.options.fetchFolder('456');
    folder.items.reverse();
    folder.items[2].durationSeconds = 50;
    e.options.fetchFolder = async () => folder;
    const resumed = (await e.popup('RESUME_QUEUE')).data.session;
    assert.equal(resumed.videoId, a.videoId);
    assert.equal(resumed.currentIndex, 2);
    assert.equal(resumed.positionSeconds, 49);
    assert.equal(resumed.mode, 'single');
    folder.items.pop();
    assert.equal((await e.popup('RESUME_QUEUE')).errorCode, 'MISSING_VIDEO');
    assert.equal(e.navigations.length, 2);
});

test('长时间恢复中切换未授权页面，旧任务不得强制拉回', async () => {
    const e = harness();
    await e.start();
    await e.queue.removeTab(1);
    e.urls[1] = undefined;
    const folder = await e.options.fetchFolder('456');
    const deferred = Promise.withResolvers();
    e.options.fetchFolder = () => deferred.promise;
    const restoring = e.popup('RESUME_QUEUE');
    await flush();
    await e.queue.urlChanged(1, {status: 'loading'});
    deferred.resolve(folder);
    assert.equal((await restoring).errorCode, 'CANCELLED');
    assert.equal(e.navigations.length, 1);
});

test('T18 加载中可查看进度、拒绝重复、取消或失败时保留旧列表和活动状态', async () => {
    const e = harness();
    const session = await e.start();
    const deferred = Promise.withResolvers();
    const saved = await e.state();
    e.options.fetchFolder = async (folderId, {onProgress, signal}) => {
        await onProgress({page: 1, loaded: 20, total: 50});
        signal.addEventListener('abort', () => deferred.reject(Object.assign(new Error('已取消'), {code: 'CANCELLED'})));
        return deferred.promise;
    };
    const job = e.popup('LOAD_FOLDER', {input: '789'});
    await flush();
    assert.equal((await e.state()).loading.loaded, 20);
    assert.equal((await e.popup('LOAD_FOLDER', {input: '456'})).errorCode, 'BUSY');
    assert.equal((await e.popup('CANCEL_LOAD')).success, true);
    assert.equal((await job).errorCode, 'CANCELLED');
    e.options.fetchFolder = async () => {
        throw Object.assign(new Error('限频'), {code: 'RATE_LIMITED'});
    };
    assert.equal((await e.popup('LOAD_FOLDER', {input: '456'})).errorCode, 'RATE_LIMITED');
    assert.deepEqual(await e.state(), saved);
    assert.equal((await e.page('NEXT', token(session))).data.session.currentIndex, 1);
});

test('同夹刷新保留正在播放的视频、拒绝旧列表点播、接纳正在到达的结束消息', async () => {
    const e = harness();
    const a = await e.start();
    const folder = await e.options.fetchFolder('456');
    folder.items = [items[2], items[0], items[1]];
    folder.fetchedAt = 456;
    e.options.fetchFolder = async () => folder;
    const loaded = await e.popup('LOAD_FOLDER', {input: '456'});
    assert.equal(loaded.data.session.currentIndex, 1);
    assert.equal(loaded.data.session.folderFetchedAt, 456);
    const changed = e.events.findLast(event => event.id === 1 && event.action === 'STATE_CHANGED');
    assert.equal(changed.payload.session.folderFetchedAt, 456);
    assert.deepEqual(token(changed.payload.session), token(a));
    const playlist = (await e.page('GET_PLAYLIST', token(a))).data;
    assert.deepEqual(playlist.items.map(item => item.videoId), folder.items.map(item => item.videoId));
    assert.equal((await e.page('JUMP', {...token(a), index: 1, targetVideoId: items[1].videoId})).errorCode, 'STALE');
    assert.equal((await e.popup('JUMP', {...token(a), index: 1, targetVideoId: items[1].videoId})).errorCode, 'STALE');
    const b = (await e.page('VIDEO_ENDED', token(a))).data.session;
    assert.equal(b.videoId, items[1].videoId);
    folder.items.pop();
    await e.popup('LOAD_FOLDER', {input: '456'});
    assert.equal((await e.state()).session, null);
});

test('收藏夹页面快捷启动校验来源；读取期间 SPA 切换收藏夹时不覆盖旧列表', async () => {
    const e = harness();
    assert.equal((await e.page('GET_ACTIVE_SESSION')).data.sourceFolderId, '456');
    assert.equal((await e.page('LOAD_FOLDER', {input: '789'})).success, false);
    const folder = await e.options.fetchFolder('456');
    const deferred = Promise.withResolvers();
    e.options.fetchFolder = () => deferred.promise;
    const pending = e.page('LOAD_FOLDER', {input: space});
    await flush();
    e.urls[1] = space.replace('456', '789');
    deferred.resolve(folder);
    assert.equal((await pending).errorCode, 'CANCELLED');
    assert.equal((await e.state()).folder, null);
    e.urls[1] = space;
    await e.page('LOAD_FOLDER', {input: space});
    const start = await e.page('START_QUEUE', {folderId: '456', index: 2, mode: 'loop'});
    assert.equal(start.data.session.currentIndex, 2);
    assert.equal((await e.page('GET_ACTIVE_SESSION')).data.folder, undefined);
});

test('T19 未知分 P 异步确认，过时结果不能修改新视频，多 P 不自动切换', async () => {
    const e = harness();
    const folder = await e.options.fetchFolder('456');
    folder.items[0].partCount = null;
    folder.items[1].partCount = 3;
    e.options.fetchFolder = async () => folder;
    const pending = Promise.withResolvers();
    e.options.fetchParts = () => pending.promise;
    const a = await e.start();
    await e.page('GET_ACTIVE_SESSION');
    assert.equal((await e.page('VIDEO_ENDED', token(a))).errorCode, 'MULTI_PART');
    const b = (await e.page('NEXT', token(a))).data.session;
    pending.resolve(1);
    await flush();
    assert.equal((await e.state()).session.item.partCount, 3);
    assert.equal((await e.page('VIDEO_ENDED', token(b))).errorCode, 'MULTI_PART');
    const previous = (await e.page('PREVIOUS', token(b))).data.session;
    await e.page('GET_ACTIVE_SESSION');
    await flush();
    assert.equal((await e.state()).session.item.partCount, 1);
    assert.ok((await e.page('VIDEO_ENDED', token(previous))).success);
});

test('导航失败时暂停，保留重试入口；存储写入失败不发起导航', async () => {
    const e = harness();
    const a = await e.start();
    const update = e.api.tabs.update;
    e.api.tabs.update = async () => {
        throw new Error('busy');
    };
    assert.equal((await e.popup('NEXT', token(a))).errorCode, 'NAVIGATION');
    const paused = (await e.state()).session;
    assert.equal(paused.status, 'paused');
    e.api.tabs.update = update;
    const b = (await e.popup('CONTINUE', token(paused))).data.session;
    assert.equal(b.currentIndex, 1);
    e.storage.session.set = async () => {
        throw new Error('quota');
    };
    assert.equal((await e.page('NEXT', token(b))).errorCode, 'STORAGE');
    assert.equal(e.navigations.length, 2);
    assert.deepEqual((await e.state()).session, b);
});
