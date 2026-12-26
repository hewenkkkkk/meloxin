import './video-page.js';

const VIDEO_ORIGIN = 'https://www.bilibili.com';
const BV = /^BV[A-Za-z0-9]{10}$/;
const AV = /^av[1-9]\d{0,19}$/;

// 保持字符串形式，避免把较长的标识转成浮点数后丢失精度。
export function numericId(value) {
    if (Number.isSafeInteger(value) && value > 0) return String(value);
    if (typeof value !== 'string' || !/^\d{1,20}$/.test(value)) return null;
    return value.replace(/^0+/, '') || null;
}

function parsePage(input) {
    try {
        const url = new URL(input);
        if (url.protocol === 'https:' && !url.username && !url.password) return url;
    } catch {
        // 用户正在输入不完整的地址。
    }
    return null;
}

export function parseFolderId(input) {
    if (typeof input !== 'string') return numericId(input);
    const text = input.trim();
    const id = numericId(text);
    if (id) return id;

    const url = parsePage(text);
    if (!url || (url.origin !== 'https://space.bilibili.com' && url.origin !== VIDEO_ORIGIN)) return null;
    // 路径里的数字是空间 UID；重复或互相冲突的参数也不能用来选定收藏夹。
    const params = url.searchParams;
    const values = [...params.getAll('fid'), ...params.getAll('media_id')];
    return values.length === 1 ? numericId(values[0]) : null;
}

export function parseBvid(value) {
    return typeof value === 'string' && BV.test(value) ? value : null;
}

function isVideoId(value) {
    return typeof value === 'string' && (BV.test(value) || AV.test(value));
}

export function parseVideoId(input) {
    const id = meloXinPageVideoId(parsePage(input));
    return isVideoId(id) ? id : null;
}

export function matchesVideo(item, videoId) {
    if (!item || !isVideoId(videoId)) return false;
    return videoId === item.videoId || videoId === item.bvid || videoId === `av${numericId(item.aid)}`;
}

export function videoIdFor(item) {
    const id = item?.videoId ?? item?.bvid ?? `av${numericId(item?.aid)}`;
    if (!isVideoId(id)) {
        throw Object.assign(new Error('无法识别视频编号，请刷新收藏夹。'), {code: 'INVALID_VIDEO'});
    }
    return id;
}

export function videoUrl(item) {
    return `${VIDEO_ORIGIN}/video/${videoIdFor(item)}/`;
}
