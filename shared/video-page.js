// 后台模块与隔离世界共用同一套路由规则。调用方还要用合法编号或当前队列项核对结果。
globalThis.meloXinPageVideoId = function (url) {
    if (url?.origin !== 'https://www.bilibili.com' || url.username || url.password) return null;
    const id = /^\/video\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    if (id) return id;

    // 部分稿件会从普通视频页重定向到活动页。只接受明确指向一个 BV 的活动链接。
    if (!/^\/festival\/[\w-]+\/?$/.test(url.pathname)) return null;
    const values = url.searchParams.getAll('bvid');
    return values.length === 1 && values[0].startsWith('BV') ? values[0] : null;
};
