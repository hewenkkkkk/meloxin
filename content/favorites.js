(() => {
    const {send, surface, element, button} = MeloXinUI;
    let activeUrl;
    let entry;

    async function refresh() {
        const url = location.href;
        if (url === activeUrl || !document.body) return;
        activeUrl = url;
        entry?.remove();
        if (!/^\/\d+\/favlist\/?$/.test(location.pathname)) return;

        const {host, aside} = surface("MeloXin 收藏夹", `
      aside { border-radius: 7px; }
      button { inline-size: 100%; padding: 9px 14px; gap: 10px; font-weight: 600; }
      button::before {
        content: "";
        border: solid transparent;
        border-width: 6px 0 6px 10px;
        border-inline-start-color: var(--key);
      }
      button:disabled { cursor: progress; }
      [role=status]:not(:empty) { padding: 0 14px 10px; }
    `);
        const status = element("div");
        status.setAttribute("role", "status");
        const label = "按此收藏夹连续播放";
        let folderId;
        const start = button(label, async () => {
            if (url !== location.href || start.disabled) return;
            start.disabled = true;
            start.textContent = "正在读取收藏夹…";
            status.textContent = "";
            try {
                await send("LOAD_FOLDER", {input: url});
                // 读取期间用户可能已在空间内切换收藏夹。
                if (url !== location.href || !host.isConnected) return;
                await send("START_QUEUE", {folderId, index: 0, mode: "loop"});
            } catch (error) {
                status.textContent = error.message;
            } finally {
                start.textContent = label;
                start.disabled = false;
            }
        });
        aside.append(start, status);
        entry = host;
        try {
            ({sourceFolderId: folderId} = await send("GET_ACTIVE_SESSION"));
            if (folderId && entry === host && url === location.href) document.body.append(host);
        } catch {
            // 无法确认当前收藏夹时，仍可从工具栏手动输入。
            activeUrl = null;
        }
    }

    chrome.runtime.onMessage.addListener(({action}) => {
        if (action === "CHECK_URL") void refresh();
    });
    document.addEventListener("DOMContentLoaded", refresh, {once: true});
    window.addEventListener("pageshow", refresh);
    window.addEventListener("popstate", refresh);
    window.navigation?.addEventListener("currententrychange", refresh);
    void refresh();
})();
