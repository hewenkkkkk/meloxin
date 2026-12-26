import {numericId, parseBvid, parseFolderId, videoIdFor} from '../shared/identity.js';

const API_ORIGIN = 'https://api.bilibili.com';
const MAX_PAGES = 500;
const PAGE_SIZE = 20;
const MAX_MISSING_CHECKS = 10;

function failure(code, message, cause) {
    return Object.assign(new Error(message, {cause}), {code});
}

function checkCancelled(signal) {
    if (signal?.aborted) throw failure('CANCELLED', '已取消读取。');
}

function apiError(code) {
    if ([401, -101].includes(code)) return failure('LOGIN_REQUIRED', '请先登录 B 站再试。');
    if ([403, -403].includes(code)) return failure('FORBIDDEN', '无访问权限，请确认已登录并有权查看此内容。');
    if ([412, 429, 509, -352, -412, -509, -799].includes(code)) {
        return failure('RATE_LIMITED', 'B 站限制了本次请求，请稍后再试。');
    }
    if ([404, -404].includes(code)) return failure('NOT_FOUND', '内容不存在或已失效，请核对链接。');
    return failure('API_ERROR', `B 站接口返回错误（${code}），请稍后重试。`);
}

async function request(path, params, {signal, fetchImpl = fetch, timeoutMs = 10000}) {
    const url = new URL(path, API_ORIGIN);
    url.search = new URLSearchParams(params).toString();

    // 只为幂等 GET 的暂时性故障补一次请求。权限、风控、协议异常均立即停止。
    for (let attempt = 1; attempt <= 2; attempt++) {
        checkCancelled(signal);
        const timeout = AbortSignal.timeout(timeoutMs);
        const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
        let response, result;
        try {
            response = await fetchImpl(url.href, {
                credentials: 'include',
                redirect: 'error',
                cache: 'no-store',
                signal: deadline,
            });
            if (response.ok) result = await response.json();
        } catch (error) {
            checkCancelled(signal);
            if (error instanceof SyntaxError) {
                throw failure('INVALID_RESPONSE', 'B 站接口未返回有效数据，请稍后再试。', error);
            }
            if (attempt === 1) continue;
            if (timeout.aborted || error.name === 'TimeoutError') {
                throw failure('TIMEOUT', '读取超时，请稍后重试。', error);
            }
            throw failure('NETWORK', '网络连接失败，请检查网络后重试。', error);
        }
        checkCancelled(signal);
        if (!response.ok) {
            if (attempt === 1 && [500, 502, 503, 504].includes(response.status)) continue;
            throw apiError(response.status);
        }
        if (!Number.isInteger(result?.code)) throw failure('INVALID_RESPONSE', 'B 站接口缺少状态码。');
        if (result.code !== 0) throw Object.assign(apiError(result.code), {apiCode: result.code});
        return result.data;
    }
}

function normalizeVideo(media) {
    // 失效标志在 attr 的最低位，已删除的常见值为 1、9。
    if (media.type !== 2 || (media.attr & 1)) return null;
    const bvid = parseBvid(media.bvid) ?? parseBvid(media.bv_id);
    const aid = numericId(media.id);
    if (!bvid && !aid) return null;
    const title = typeof media.title === 'string' ? media.title.trim() : '';
    if (/^(已失效视频|视频已失效|该视频已失效)$/.test(title)) return null;
    const videoId = bvid ?? `av${aid}`;
    return {
        videoId, bvid, aid, title: title || videoId,
        durationSeconds: Number.isSafeInteger(media.duration) && media.duration > 0 ? media.duration : 0,
        partCount: Number.isSafeInteger(media.page) && media.page > 0 ? media.page : null,
    };
}

async function verifyMissingVideos(folderId, total, loaded, pageKeys, options) {
    const incomplete = failure('INCOMPLETE',
        `收藏夹共 ${total} 条，分页仅返回 ${loaded} 条，未能确认缺失项，已保留原列表。`);
    // 只核对已读完所有分页、少量条目没有占位的情况，避免对疑似漏页逐条请求。
    if (pageKeys.length !== Math.ceil(total / PAGE_SIZE) || total - loaded > MAX_MISSING_CHECKS) {
        throw incomplete;
    }
    const ids = await request('/x/v3/fav/resource/ids', {media_id: folderId, platform: 'web'}, options);
    if (!Array.isArray(ids) || ids.length !== total) throw incomplete;

    const missing = [];
    const seen = new Set();
    for (let page = 0; page < pageKeys.length; page++) {
        const keys = pageKeys[page];
        let cursor = 0;
        // 返回的条目必须按原顺序落在各自页内，防止刷新中等量增删、跨页错位被误判成失效。
        for (const entry of ids.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
            const id = numericId(entry?.id);
            if (!id || !Number.isInteger(entry.type)) throw incomplete;
            const key = `${entry.type}:${id}`;
            if (seen.has(key)) throw incomplete;
            seen.add(key);
            if (keys[cursor] === key) cursor++;
            else if (entry.type === 2) missing.push(id);
            else throw incomplete;
        }
        if (cursor !== keys.length) throw incomplete;
    }

    for (const aid of missing) {
        try {
            await request('/x/web-interface/view', {aid}, options);
        } catch (error) {
            // 业务 -404 表示此视频当前不可用。HTTP 404 也可能是接口变更，不能据此跳过。
            if (error.apiCode === -404) continue;
            throw error;
        }
        throw incomplete;
    }
    return missing.length;
}

export async function loadFolder(input, options = {}) {
    const folderId = parseFolderId(input);
    if (!folderId) throw failure('INVALID_FOLDER', '请选择具体收藏夹，或输入收藏夹链接、数字 ID。');
    const pages = new Set();
    const pageKeys = [];
    const seen = new Map();
    const items = [];
    let loaded = 0;
    let total;
    let title;

    for (let page = 1; page <= MAX_PAGES; page++) {
        const data = await request('/x/v3/fav/resource/list', {
            media_id: folderId, pn: page, ps: PAGE_SIZE, platform: 'web', type: 0, order: 'mtime',
        }, options);
        const info = data?.info;
        if (!info || (info.id != null && numericId(info.id) !== folderId) ||
            typeof data.has_more !== 'boolean' || !Number.isSafeInteger(info.media_count) || info.media_count < 0) {
            throw failure('INVALID_RESPONSE', '收藏夹信息或分页字段异常，未更新列表。');
        }
        if (page === 1) {
            total = info.media_count;
            title = (typeof info.title === 'string' && info.title.trim()) || `收藏夹 ${folderId}`;
        } else if (total !== info.media_count) {
            throw failure('FOLDER_CHANGED', '读取期间收藏夹数量发生变化，请刷新。');
        }

        const rows = total === 0 && data.medias === null ? [] : data.medias;
        if (!Array.isArray(rows) || rows.length > PAGE_SIZE || rows.some(row => !Number.isInteger(row?.type)) ||
            (!rows.length && (total || data.has_more))) {
            throw failure('INCOMPLETE', `收藏夹第 ${page} 页为空或异常，未更新列表。`);
        }
        const fingerprint = JSON.stringify(rows.map(row => [row?.type, row?.id, row?.bvid ?? row?.bv_id]));
        if (pages.has(fingerprint)) throw failure('REPEATED_PAGE', '接口返回了重复页面，已停止读取。');
        pages.add(fingerprint);
        pageKeys.push(rows.map(row => `${row.type}:${numericId(row.id)}`));

        for (const row of rows) {
            const item = normalizeVideo(row);
            if (!item) continue;
            // 同一条视频在不同页可能只带其中一种编号。
            const av = item.aid && `av${item.aid}`;
            const entry = seen.get(item.videoId) ?? seen.get(av) ?? item;
            if (entry === item) items.push(entry);
            else {
                entry.bvid ??= item.bvid;
                entry.aid ??= item.aid;
                entry.videoId = entry.bvid ?? entry.videoId;
            }
            seen.set(item.videoId, entry);
            if (av) seen.set(av, entry);
        }
        loaded += rows.length;
        await options.onProgress?.({page, total, loaded});
        checkCancelled(options.signal);
        if (!data.has_more) {
            if (items.length > total || (!total && loaded)) {
                throw failure('INCOMPLETE', '返回的条目数与收藏夹总数不符，未更新列表，请稍后重试。');
            }
            const missing = loaded < total
                ? await verifyMissingVideos(folderId, total, loaded, pageKeys, options)
                : 0;
            checkCancelled(options.signal);
            return {folderId, title, items, skippedCount: loaded + missing - items.length, fetchedAt: Date.now()};
        }
    }
    throw failure('PAGE_LIMIT', `收藏夹超过 ${MAX_PAGES} 页，已停止读取，未更新列表。`);
}

export async function loadPartCount(item, options = {}) {
    const id = videoIdFor(item);
    const params = id.startsWith('BV') ? {bvid: id} : {aid: id.slice(2)};
    const parts = await request('/x/player/pagelist', params, options);
    if (!Array.isArray(parts) || !parts.length || parts.some((part, i) => part?.page !== i + 1)) {
        throw failure('INVALID_PARTS', '无法确认视频分 P 数量，请重试或手动切换。');
    }
    return parts.length;
}
