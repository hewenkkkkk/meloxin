import {loadFolder, loadPartCount} from './favorites-api.js';
import {matchesVideo, parseFolderId, parseVideoId, videoUrl} from '../shared/identity.js';
import {createPlayback, MODES, move, validIndex} from '../shared/playback-policy.js';

const fromPopup = new Set(['GET_ACTIVE_SESSION', 'LOAD_FOLDER', 'CANCEL_LOAD', 'START_QUEUE',
    'SET_MODE', 'NEXT', 'PREVIOUS', 'JUMP', 'STOP_QUEUE', 'CONTINUE', 'RESUME_QUEUE']);
const fromSpace = new Set(['GET_ACTIVE_SESSION', 'LOAD_FOLDER', 'START_QUEUE', 'CANCEL_LOAD']);
const fromPlayer = new Set(['GET_ACTIVE_SESSION', 'GET_PLAYLIST', 'SET_MODE', 'NEXT', 'PREVIOUS', 'JUMP',
    'STOP_QUEUE', 'VIDEO_ENDED', 'UPDATE_PROGRESS', 'LEAVE_QUEUE']);

function fail(code, message) {
    throw Object.assign(new Error(message), {code});
}

function check(condition) {
    if (!condition) fail('INVALID_REQUEST', '请求无效，请重新打开 MeloXin。');
}

function sameStep(session, token) {
    return session && session.sessionId === token.sessionId &&
        session.transitionId === token.transitionId && session.videoId === token.videoId;
}

function onVideo(session, url) {
    return matchesVideo(session.item, parseVideoId(url));
}

// 同一 BV 重定向到活动页时保留队列，但不能由旧页面继续上报结束或控制新播放器。
function fromCurrentPage(session, url, senderUrl) {
    return url === senderUrl || (onVideo(session, senderUrl) &&
        new URL(url).pathname === new URL(senderUrl).pathname);
}

function checkTarget(folder, payload, required = false) {
    if (required) check(typeof payload.targetVideoId === 'string' && payload.targetVideoId.length);
    if (payload.targetVideoId && folder?.items[payload.index]?.videoId !== payload.targetVideoId) {
        fail('STALE', '列表已刷新，请重新选择视频。');
    }
}

function position(item, seconds) {
    check(Number.isFinite(seconds));
    return Math.max(0, Math.min(seconds, item.durationSeconds - 1));
}

function publicSession(session) {
    if (!session) return null;
    const {shuffle, ...view} = session;
    if (!view.notice && view.item.partCount !== 1) {
        view.notice = view.item.partCount > 1 ? '多 P 视频请手动切换下一首。' : '正在确认分 P 数量…';
    }
    return view;
}

function newSession(folder, index, mode, seconds = 0) {
    if (!folder?.items.length) fail('EMPTY_FOLDER', '收藏夹中没有可播放的视频。');
    check(validIndex(index, folder.items.length) && MODES.includes(mode));
    const item = folder.items[index];
    return {
        ...createPlayback(folder.items.length, index, mode),
        sessionId: crypto.randomUUID(), transitionId: 1, status: 'active',
        folderId: folder.folderId, folderFetchedAt: folder.fetchedAt, videoId: item.videoId, item,
        positionSeconds: position(item, seconds), notice: ''
    };
}

// 刷新按视频身份找回当前项；仅当列表变动时才重建随机待播集合。
function refreshed(session, previous, folder) {
    if (!session || session.folderId !== folder.folderId) return null;
    const index = folder.items.findIndex(item => matchesVideo(item, session.videoId));
    if (index < 0) return null;
    const item = folder.items[index];
    const unchanged = session.total === folder.items.length &&
        folder.items.every((entry, i) => entry.videoId === previous.items[i].videoId);
    return {
        ...session,
        ...(unchanged ? {} : createPlayback(folder.items.length, index, session.mode)),
        folderFetchedAt: folder.fetchedAt,
        // 仍在播放同一视频，保留切换标记，避免吞掉刷新期间到达的 ended。
        item, videoId: item.videoId, notice: '', positionSeconds: position(item, session.positionSeconds)
    };
}

export function createQueueService(api, {fetchFolder = loadFolder, fetchParts = loadPartCount} = {}) {
    const {tabs, runtime, storage} = api;
    // 只保存在途操作。每次事件都从 session 读取已提交状态，后台重启不会丢失队列。
    const pending = new Map();
    const loads = new Map();
    const lookups = new Map();
    const folderKey = id => 'folder:' + id;
    const sessionKey = id => 'session:' + id;

    async function serial(id, task) {
        const previous = pending.get(id);
        const current = (async () => {
            try {
                await previous;
            } catch { /* 上一次请求的错误由其调用方处理。 */
            }
            return task();
        })();
        pending.set(id, current);
        try {
            return await current;
        } finally {
            if (pending.get(id) === current) pending.delete(id);
        }
    }

    async function read(id, includeFolder = false) {
        const keys = [sessionKey(id)];
        if (includeFolder) keys.push(folderKey(id));
        const state = await storage.session.get(keys);
        return {session: state[sessionKey(id)] ?? null, folder: state[folderKey(id)] ?? null};
    }

    async function storeState(id, session, folder) {
        const changes = {[sessionKey(id)]: session};
        if (folder) changes[folderKey(id)] = folder;
        try {
            await storage.session.set(changes);
        } catch {
            fail('STORAGE', '无法保存队列。请关闭不再使用的队列标签页后重试。');
        }
    }

    async function remember(session) {
        const {folderId, videoId, currentIndex: index, mode, item, positionSeconds} = session;
        await storage.local.set({
            resume: {folderId, videoId, index, mode, title: item.title, positionSeconds, updatedAt: Date.now()}
        });
    }

    async function notify(action, payload, id) {
        const message = {action, payload, requestId: crypto.randomUUID()};
        try {
            if (id !== undefined) return await tabs.sendMessage(id, message, {frameId: 0});
            await runtime.sendMessage(message);
        } catch { /* 弹窗已关闭或页面正在切换；下次 GET 会取到最新状态。 */
        }
    }

    function changed(id, session, sendToPlayer = true) {
        void notify('STATE_CHANGED', {tabId: id});
        if (sendToPlayer) void notify('STATE_CHANGED', {session: publicSession(session)}, id);
    }

    async function snapshot(id, popup, url, senderUrl) {
        const {session, folder} = await read(id, popup);
        const sourceFolderId = parseFolderId(url);
        if (!popup) {
            const active = session?.status === 'active' && onVideo(session, url) && fromCurrentPage(session, url, senderUrl);
            if (active) inspectParts(id, session);
            return {sourceFolderId, session: active ? publicSession(session) : null};
        }
        const {resume = null} = await storage.local.get('resume');
        return {
            folder, session: publicSession(session), sourceFolderId, resume,
            loading: loads.get(id)?.progress ?? null
        };
    }

    function inspectParts(id, session) {
        if (session.item.partCount || session.notice || lookups.has(id)) return;
        const request = new AbortController();
        lookups.set(id, request);
        void (async () => {
            try {
                let count;
                let notice;
                try {
                    count = await fetchParts(session.item, {signal: request.signal});
                } catch (error) {
                    notice = (error.code ? error.message : '无法确认分 P 数量。') + '请手动切歌，或刷新收藏夹重试。';
                }
                await serial(id, async () => {
                    const {session: latest} = await read(id);
                    if (request.signal.aborted || !sameStep(latest, session) || latest.status !== 'active') return;
                    if (count) latest.item.partCount = count;
                    else latest.notice = notice;
                    await storeState(id, latest);
                    changed(id, latest);
                });
            } catch (error) {
                console.warn('MeloXin 分 P 信息更新失败', error);
            } finally {
                if (lookups.get(id) === request) lookups.delete(id);
            }
        })();
    }

    function cancelLookup(id) {
        lookups.get(id)?.abort();
        lookups.delete(id);
    }

    async function navigate(id, session, folder) {
        const url = videoUrl(session.item);
        cancelLookup(id);
        // 导航后的 document_start 可能立即查询队列，先持久化新的切换标记。
        await storeState(id, session, folder);
        try {
            await tabs.update(id, {url});
        } catch {
            session.status = 'paused';
            await storeState(id, session);
            changed(id, session);
            fail('NAVIGATION', '无法打开视频，请在弹窗中点击继续播放重试。');
        }
        await remember(session);
        changed(id, session, false);
        return {effect: 'navigate', session: publicSession(session)};
    }

    async function load(id, popup, url, input, resume) {
        if (loads.has(id)) fail('BUSY', '正在读取收藏夹，请稍候。');
        const folderId = parseFolderId(input);
        if (!folderId) fail('INVALID_FOLDER', '请选择具体收藏夹，或输入收藏夹链接、数字 ID。');
        if (!popup) check(folderId === parseFolderId(url));
        const job = {
            controller: new AbortController(), restoring: Boolean(resume),
            progress: {page: 0, total: 0, loaded: 0}
        };
        const {signal} = job.controller;
        loads.set(id, job);
        let failure;
        try {
            // 网络读取不占用队列锁。允许取消、正常切歌和退出，整夹成功后再替换旧列表。
            const folder = await fetchFolder(folderId, {
                signal,
                onProgress: async progress => {
                    job.progress = progress;
                    await notify('LOAD_PROGRESS', {tabId: id, ...progress});
                }
            });
            return await serial(id, async () => {
                const tab = await tabs.get(id);
                const current = await read(id, true);
                if (signal.aborted || (!popup && parseFolderId(tab.url) !== folderId)) fail('CANCELLED', '已取消读取。');
                if (resume) {
                    if (tab.url !== url || !tab.active) fail('TAB_CHANGED', '标签页已改变，请重新选择继续上次播放。');
                    const index = folder.items.findIndex(item => matchesVideo(item, resume.videoId));
                    if (index < 0) fail('MISSING_VIDEO', '上次的视频已不在收藏夹中或已失效，请重新选择视频。');
                    const session = newSession(folder, index, resume.mode, resume.positionSeconds);
                    job.restoring = false;
                    return navigate(id, session, folder);
                }
                const next = refreshed(current.session, current.folder, folder);
                await storeState(id, next, folder);
                cancelLookup(id);
                if (next?.status === 'active') inspectParts(id, next);
                if (current.session) changed(id, next);
                loads.delete(id);
                return snapshot(id, popup, tab.url, url);
            });
        } catch (error) {
            failure = error;
            throw error;
        } finally {
            if (loads.get(id) === job) loads.delete(id);
            void notify('LOAD_PROGRESS', {
                tabId: id, done: true,
                errorCode: failure?.code, message: failure?.message
            });
        }
    }

    async function pause(id, session) {
        cancelLookup(id);
        session.status = 'paused';
        session.transitionId++;
        await storeState(id, session);
        changed(id, session);
    }

    async function control(id, popup, action, payload, senderUrl) {
        const {session, folder} = await read(id,
            ['START_QUEUE', 'GET_PLAYLIST', 'JUMP', 'PREVIOUS', 'NEXT', 'VIDEO_ENDED'].includes(action));
        const tab = await tabs.get(id);
        if (action === 'START_QUEUE') {
            checkTarget(folder, payload);
            if (loads.has(id)) fail('BUSY', '请等待读取完成。');
            check(folder && payload.folderId === folder.folderId);
            if (!popup) check(folder.folderId === parseFolderId(tab.url));
            return navigate(id, newSession(folder, payload.index, payload.mode ?? 'loop'));
        }
        if (!sameStep(session, payload)) fail('STALE', '队列已变化，请使用最新的播放控件。');
        const matches = onVideo(session, tab.url) && (!tab.pendingUrl || onVideo(session, tab.pendingUrl));
        if (action === 'LEAVE_QUEUE') {
            if (!matches && session.status === 'active') await pause(id, session);
            return {};
        }
        if (!popup && (!matches || session.status !== 'active' ||
            !fromCurrentPage(session, tab.pendingUrl || tab.url, senderUrl))) {
            fail('STALE', '当前视频不在活动队列中。');
        }
        if (!popup && (action === 'GET_PLAYLIST' || action === 'JUMP')) {
            // 播放页仅在用户展开列表时按需读取。刷新期间始终核对同一份队列快照。
            if (folder?.folderId !== session.folderId || folder.fetchedAt !== session.folderFetchedAt ||
                folder.items[session.currentIndex]?.videoId !== session.videoId) {
                fail('STALE', '播放列表已变化，请重新打开列表。');
            }
            if (action === 'GET_PLAYLIST') {
                return {
                    items: folder.items.map(({videoId, bvid, aid, title, durationSeconds}) =>
                        ({videoId, bvid, aid, title, durationSeconds}))
                };
            }
        }
        if (action === 'STOP_QUEUE') {
            cancelLookup(id);
            await storage.session.remove(sessionKey(id));
            changed(id, null);
            return {session: null};
        }
        if (action === 'UPDATE_PROGRESS') {
            session.positionSeconds = position(session.item, payload.positionSeconds);
            await storeState(id, session);
            await remember(session);
        } else if (action === 'SET_MODE') {
            check(MODES.includes(payload.mode));
            if (session.mode !== payload.mode) {
                Object.assign(session, createPlayback(session.total, session.currentIndex, payload.mode));
                await storeState(id, session);
                await remember(session);
                changed(id, session);
            }
        } else if (action === 'CONTINUE') {
            if (session.status !== 'active' || !matches) {
                if (session.status === 'completed') session.positionSeconds = 0;
                session.status = 'active';
                session.transitionId++;
                return navigate(id, session);
            }
            const reply = await notify('CONTINUE', {session: publicSession(session)}, id);
            if (!reply?.success) fail('PLAYER', reply?.message || '播放器未就绪，请刷新视频页或点击原生播放按钮。');
        } else {
            if (action === 'VIDEO_ENDED' && session.item.partCount !== 1) {
                fail('MULTI_PART', '仅支持已确认的单 P 视频自动切换。');
            }
            if (action === 'JUMP') {
                check(validIndex(payload.index, session.total));
                checkTarget(folder, payload, !popup);
            }
            const next = move(session, action, payload.index);
            if (next.effect === 'boundary') fail('BOUNDARY', action === 'PREVIOUS' ? '没有更早的播放记录。' : '已到最后一首。');
            session.transitionId++;
            session.positionSeconds = 0;
            if (next.effect === 'navigate') {
                const item = folder.items[next.currentIndex];
                Object.assign(session, {
                    currentIndex: next.currentIndex, shuffle: next.shuffle, status: 'active',
                    item, videoId: item.videoId, notice: ''
                });
                return navigate(id, session);
            }
            if (next.effect === 'complete') session.status = 'completed';
            await storeState(id, session);
            await remember(session);
            changed(id, session, next.effect !== 'replay');
            return {effect: next.effect, session: publicSession(session)};
        }
        return {session: publicSession(session)};
    }

    async function dispatch(message, sender) {
        const {action, requestId, payload} = message ?? {};
        check(sender.id === runtime.id && typeof requestId === 'string' && requestId.length &&
            payload && typeof payload === 'object' && !Array.isArray(payload));
        const popup = sender.url === runtime.getURL('popup/popup.html');
        const id = popup ? payload.tabId : sender.tab?.id;
        check(Number.isInteger(id) && id >= 0);
        if (popup) {
            check(fromPopup.has(action));
        } else {
            check(sender.frameId === 0 && (payload.tabId === undefined || payload.tabId === id));
            check(sender.documentLifecycle === undefined || sender.documentLifecycle === 'active');
            const space = sender.url?.startsWith('https://space.bilibili.com/');
            check(space ? fromSpace.has(action) : sender.url?.startsWith('https://www.bilibili.com/') && fromPlayer.has(action));
        }
        const tab = await tabs.get(id);
        if (popup) check(tab.active);
        else if (!['GET_ACTIVE_SESSION', 'LEAVE_QUEUE'].includes(action)) {
            check(tab.url && new URL(sender.url).origin === new URL(tab.url).origin);
        }
        if (action === 'GET_ACTIVE_SESSION') return serial(id, () => snapshot(id, popup, tab.url, sender.url));
        if (action === 'CANCEL_LOAD') {
            loads.get(id)?.controller.abort();
            return {};
        }
        if (action === 'LOAD_FOLDER') return load(id, popup, tab.url, payload.input);
        if (action === 'RESUME_QUEUE') {
            const {resume} = await storage.local.get('resume');
            if (!resume) fail('NO_RESUME', '暂无上次播放记录。');
            return load(id, true, tab.url, resume.folderId, resume);
        }
        return serial(id, () => control(id, popup, action, payload, sender.url));
    }

    async function handle(message, sender) {
        try {
            return {success: true, data: await dispatch(message, sender), errorCode: null, message: ''};
        } catch (error) {
            const known = typeof error.code === 'string';
            if (!known) console.warn('MeloXin 请求失败', error);
            return {
                success: false, data: null, errorCode: known ? error.code : 'UNEXPECTED',
                message: known ? error.message : '操作失败，请确认标签页仍然打开并重试。'
            };
        }
    }

    async function urlChanged(id, change) {
        // 非授权站点的 URL 不可见，恢复期间即使只能观察到导航开始，也应尊重用户跳转。
        const job = loads.get(id);
        if (job?.restoring && (change.url || change.status === 'loading')) job.controller.abort();
        if (!change.url && change.status !== 'complete') return;
        await serial(id, async () => {
            const {session} = await read(id);
            if (session?.status !== 'active') return;
            const tab = await tabs.get(id);
            if (!onVideo(session, tab.pendingUrl || tab.url)) await pause(id, session);
            else void notify('CHECK_URL', {}, id);
        });
    }

    async function removeTab(id) {
        loads.get(id)?.controller.abort();
        cancelLookup(id);
        await serial(id, () => storage.session.remove([sessionKey(id), folderKey(id)]));
    }

    return {handle, urlChanged, removeTab};
}
