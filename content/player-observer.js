(() => {
    const {send, panel} = MeloXinUI;
    const containers = "#bilibili-player, #playerWrap, .bpx-player-video-wrap, .bilibili-player-video-wrap, .bpx-player-container";
    const ignored = [
        '[hidden]', '[aria-hidden="true"]', '[data-ad]', '[class*="preview" i]', '[class*="advert" i]',
        '.ad', '[class*="-ad-"]', '[class$="-ad"]', '[class^="ad-"]',
    ].join(", ");
    let current;
    let revision = 0;
    let frame;

    function matchesPage(session) {
        if (session?.status !== "active") return false;
        const id = meloXinPageVideoId(new URL(location.href));
        return !!id && (id === session.videoId || id === session.item.bvid || id === `av${session.item.aid}`);
    }

    function token({sessionId, transitionId, videoId}) {
        return {sessionId, transitionId, videoId};
    }

    function mainVideo() {
        // 换源和贴片期间可能同时存在多个 video。没有唯一可见主播放器时不接管。
        const videos = [...document.querySelectorAll("video")].filter(video =>
            video.closest(containers) && !video.closest(ignored) &&
            video.getClientRects().length && video.checkVisibility({visibilityProperty: true, opacityProperty: true})
        );
        return videos.length === 1 ? videos[0] : null;
    }

    function confirmed(state) {
        const {video, session: {item}} = state;
        const part = new URL(location.href).searchParams.get("p");
        // 收藏夹时长按秒取整。时长不符可能是广告、预览片段或播放器仍在换源。
        return item.partCount === 1 && (!part || part === "1") && item.durationSeconds > 0 &&
            video?.readyState >= 1 && Number.isFinite(video.duration) &&
            Math.abs(video.duration - item.durationSeconds) < 2;
    }

    // 高频 timeupdate 只读取已绑定的正片。拖动提交和写入后台时再核对主播放器是否唯一。
    function hasProgress(state) {
        const {video} = state;
        return video?.isConnected && !state.ending && !state.reload && !video.error && !video.ended &&
            Number.isFinite(video.currentTime) && video.duration > 0 && matchesPage(state.session) && confirmed(state);
    }

    function updateProgress(state) {
        const {video} = state;
        if (!hasProgress(state)) {
            state.ui.progress(0, 0);
            return false;
        }
        state.ui.progress(video.currentTime, video.duration);
        return true;
    }

    function display(state) {
        if (current !== state || !document.body) return;
        const {session, video, message, reload} = state;
        const action = reload ? "重试" : video && !video.paused ? "暂停" : "继续播放";
        let hint = session.notice;
        if (!hint && session.item.partCount !== 1) hint = "仅单 P 视频可自动切换，请手动切歌。";
        if (!hint && video?.loop) hint = "请关闭 B 站播放器的单集循环，以便自动切歌。";
        state.ui.update(session, action, [message, hint].filter(Boolean).join(" "));
        updateProgress(state);
    }

    function warnAfterDelay(state) {
        clearTimeout(state.timer);
        state.timer = setTimeout(() => {
            if (current !== state) return;
            state.reload = "timeout";
            if (!state.video) {
                state.message = "未找到主播放器。视频可能已失效，可重试或切到下一首。";
            } else if (state.video.readyState < 2 || confirmed(state)) {
                state.message = "视频加载较慢，请检查网络，或切到下一首。";
            } else {
                state.message = "无法核对正片时长，请重试或手动切歌。";
            }
            display(state);
        }, 15000);
    }

    function canPlay(state) {
        return state.video && !state.video.error && mainVideo() === state.video && matchesPage(state.session);
    }

    function seek(state, seconds) {
        try {
            state.video.currentTime = seconds;
            return true;
        } catch {
            state.message = "无法调整视频进度，请重试或手动切歌。";
            state.reload = "error";
            display(state);
            return false;
        }
    }

    async function play(state) {
        const {video} = state;
        if (!canPlay(state)) {
            state.message = "播放器尚未就绪，请稍后再试。";
            display(state);
            return;
        }
        try {
            warnAfterDelay(state);
            await video.play();
            if (current === state && video === state.video) clearTimeout(state.timer);
        } catch (error) {
            if (current !== state || video !== state.video) return;
            clearTimeout(state.timer);
            if (error.name === "NotAllowedError") {
                state.reload = null;
                state.message = "自动播放受限，请点击继续播放，或点击视频中的播放按钮。";
            } else if (error.name === "AbortError") {
                if (video.paused && !video.ended) state.message = "播放已中断，请点击继续播放。";
            } else {
                state.message = "视频暂时无法播放，请重试或切到下一首。";
                state.reload = "error";
            }
            display(state);
        }
    }

    function inspect() {
        if (!current || !document.body) return;
        if (!chrome.runtime?.id || !matchesPage(current.session)) {
            detach();
            return;
        }
        const state = current;
        const video = mainVideo();
        if (state.video !== video) {
            state.video = video;
            state.message = "";
            state.reload = null;
            warnAfterDelay(state);
        }
        if (confirmed(state)) {
            if (video.readyState >= 2) clearTimeout(state.timer);
            if (!state.started) {
                // 只在首次确认正片时恢复和尝试播放，重建播放器或改模式不能打断用户暂停。
                state.started = true;
                // 续播时预留最后一秒，避免恢复后立即切歌。手动拖动仍可定位到最后一秒内。
                const position = Math.min(state.session.positionSeconds, video.duration - 1);
                if (position > 0 && !seek(state, position)) return;
                if (video.paused && !video.ended) void play(state);
            }
        } else if (video && state.session.item.partCount !== 1) {
            clearTimeout(state.timer);
        }
        display(state);
    }

    // 弹幕等无关 DOM 更新量很大，只在播放器变化时合并一次重新定位。
    const observer = new MutationObserver(records => {
        if (frame || !current) return;
        if (!chrome.runtime?.id) return detach();
        if (current.video?.isConnected && current.ui.host.isConnected &&
            !records.some(record => [...record.addedNodes].some(node =>
                node.nodeType === 1 && (node.matches("video") || node.querySelector("video"))))) return;
        frame = requestAnimationFrame(() => {
            frame = null;
            inspect();
        });
    });

    function detach() {
        if (!current) return;
        clearTimeout(current.timer);
        observer.disconnect();
        cancelAnimationFrame(frame);
        frame = null;
        current.ui.host.remove();
        current = null;
    }

    function apply(session) {
        if (current && session?.sessionId === current.session.sessionId &&
            session.transitionId < current.session.transitionId) return;
        if (!matchesPage(session)) return detach();
        if (current?.session.sessionId === session.sessionId && current.session.videoId === session.videoId) {
            current.session = session;
        } else {
            detach();
            // 旧面板上尚未松开的拖动不能影响下一首。
            const state = {session, lastSaved: performance.now()};
            state.ui = panel((action, payload) => command(state, action, payload), () => state.video);
            current = state;
            warnAfterDelay(current);
            observer.observe(document, {subtree: true, childList: true});
        }
        inspect();
    }

    async function refresh() {
        const version = ++revision;
        if (current && !matchesPage(current.session)) {
            const payload = token(current.session);
            detach();
            try {
                await send("LEAVE_QUEUE", payload);
            } catch {
                // 页面已切换时后台可能已先一步暂停会话。
            }
        }
        try {
            const {session} = await send("GET_ACTIVE_SESSION");
            if (version === revision) apply(session);
        } catch {
            if (version === revision) detach();
        }
    }

    async function command(state, action, payload) {
        if (state !== current || !matchesPage(state.session)) return;
        if (action === "SEEK") {
            const seconds = payload?.positionSeconds;
            if (!chrome.runtime?.id || !hasProgress(state) || mainVideo() !== state.video) {
                state.ui.progress(0, 0);
                return;
            }
            if (!Number.isFinite(seconds) || seconds < 0 || seconds > state.video.duration) return;
            if (seek(state, seconds)) updateProgress(state);
            return;
        }
        if (action === "PLAY") {
            if (state.reload) return location.reload();
            if (state.video && !state.video.paused && state.video === mainVideo()) return state.video.pause();
            return play(state);
        }
        try {
            const data = await send(action, {...token(state.session), ...payload});
            if (action === "STOP_QUEUE" && current === state) detach();
            if (current === state) return data;
        } catch (error) {
            state.message = error.message;
            display(state);
        }
    }

    async function onEnded(event) {
        const state = current;
        const video = event.target;
        if (!state || !event.isTrusted || !chrome.runtime?.id || !matchesPage(state.session) ||
            state.video !== video || video !== mainVideo() || !confirmed(state) ||
            !video.ended || video.error || video.seeking || !Number.isFinite(video.currentTime) ||
            video.currentTime < video.duration - 0.5) return;

        // 原生 ended 不冒泡且不能 preventDefault。在窗口捕获阶段只阻断已确认正片的推荐连播。
        event.stopImmediatePropagation();
        if (state.ending) return;
        state.ending = true;
        state.ui.progress(0, 0);
        try {
            const {effect, session} = await send("VIDEO_ENDED", token(state.session));
            if (current !== state) return;
            if (effect !== "replay") return detach();
            state.session = session;
            state.ending = false;
            if (video !== mainVideo() || !matchesPage(session)) {
                // 等待后台回复时播放器可能已重建，交给新元素完成本轮重播。
                state.started = false;
                return refresh();
            }
            if (seek(state, 0)) {
                updateProgress(state);
                void play(state);
            }
        } catch (error) {
            state.ending = false;
            state.message = error.message;
            display(state);
        }
    }

    async function onProgress({target}) {
        const state = current;
        if (!state || target !== state.video || !updateProgress(state) || target.paused ||
            performance.now() - state.lastSaved < 10000) return;
        state.lastSaved = performance.now();
        if (target !== mainVideo()) return state.ui.progress(0, 0);
        try {
            await send("UPDATE_PROGRESS", {...token(state.session), positionSeconds: target.currentTime});
        } catch (error) {
            if (!chrome.runtime?.id) return detach();
            state.message = error.message;
            display(state);
        }
    }

    function onMedia({target, type}) {
        if (!current || !(target instanceof HTMLVideoElement)) return;
        if (target !== current.video || ["loadedmetadata", "durationchange", "canplay"].includes(type)) inspect();
        const state = current;
        if (!state || target !== state.video) return;
        if (type === "error") {
            clearTimeout(state.timer);
            state.message = target.error?.code === 2 ? "网络连接中断，可重试或切到下一首。" : "视频不可用，可重试或切到下一首。";
            state.reload = "error";
        } else if (type === "playing" || (type === "canplay" && state.reload === "timeout" && !target.error)) {
            clearTimeout(state.timer);
            state.reload = null;
            state.message = "";
            if (state.session.item.partCount === 1 && !confirmed(state)) warnAfterDelay(state);
        } else if (type === "waiting") {
            warnAfterDelay(state);
        } else if (type === "pause" && target.paused && !target.ended && target.currentTime < 1 &&
            confirmed(state) && !state.message) {
            // 原生播放器可能已接受 play()，随后又在页面初始化阶段暂停。交给用户继续。
            clearTimeout(state.timer);
            state.message = "视频已暂停，请点击继续播放。";
        } else if (type === "pause" && !state.session.item.partCount && target.currentTime > 0 && !target.ended) {
            // 确认分 P 期间用户已主动暂停，稍后的查询结果只能更新提示。
            state.started = true;
        }
        display(state);
    }

    window.addEventListener("ended", onEnded, true);
    window.addEventListener("timeupdate", onProgress, true);
    for (const event of ["emptied", "loadedmetadata", "durationchange", "canplay", "playing", "pause", "seeked", "error", "waiting"]) {
        window.addEventListener(event, onMedia, true);
    }
    window.addEventListener("popstate", refresh);
    window.navigation?.addEventListener("currententrychange", refresh);
    window.addEventListener("pageshow", event => {
        if (event.persisted) void refresh();
    });
    window.addEventListener("pagehide", () => {
        revision++;
        detach();
    });
    chrome.runtime.onMessage.addListener(({action, payload}, sender, respond) => {
        if (sender.id !== chrome.runtime.id) return;
        if (action === "CHECK_URL") void refresh();
        if (action === "STATE_CHANGED") {
            revision++;
            apply(payload.session);
        }
        if (action === "CONTINUE") {
            const state = current;
            if (!state || state.session.sessionId !== payload.session.sessionId ||
                state.session.transitionId !== payload.session.transitionId) {
                respond({success: false, message: "播放器已切换，请重试。"});
                return;
            }
            if (!canPlay(state)) {
                respond({success: false, message: "播放器不可用，请刷新页面或手动切歌。"});
                return;
            }
            // 缓冲时 play() 可能长期未决。立即释放后台标签页队列，后续错误由面板提示。
            respond({success: true});
            void play(state);
        }
    });
    void refresh();
})();
