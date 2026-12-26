// 同时由弹窗模块和内容脚本的隔离世界加载，不需要向网页公开扩展资源。
globalThis.createMeloXinPlaylistSearch = function (items) {
    const normalize = value => value.normalize("NFKC").toLowerCase();
    const records = items.map(({title, bvid, aid, videoId}) => ({
        title: normalize(title),
        id: normalize(bvid || videoId || ""),
        av: aid ? "av" + aid : "",
    }));

    return query => {
        const terms = normalize(query).trim().split(/\s+/);
        const hits = new Set();
        records.forEach(({title, id, av}, index) => {
            if (terms.every(term => title.includes(term) ||
                (term.startsWith("bv") && id.startsWith(term)) ||
                (term.startsWith("av") && (av.startsWith(term) || id.startsWith(term))) ||
                (/^\d+$/.test(term) && av === "av" + term))) {
                hits.add(index);
            }
        });
        return hits;
    };
};
