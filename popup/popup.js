import {parseFolderId} from "../shared/identity.js";
import "../shared/playlist-search.js";

const byId = id => document.getElementById(id);
const input = byId("folder");
const list = byId("list");
const search = byId("playlistSearch");
const clearSearch = byId("clearSearch");
let findMatches;
let listTabStop;
const modes = byId("modes");
const hint = byId("hint");
let tabId;
let state = {};
let pending = null;
let edited = false;
let revision = 0;
let retry;

async function send(action, payload = {}) {
    let result;
    try {
        result = await chrome.runtime.sendMessage({
            action, requestId: crypto.randomUUID(), payload: {...payload, tabId},
        });
    } catch (cause) {
        throw new Error("暂时无法连接扩展后台，请重试。", {cause});
    }
    if (!result?.success) {
        throw Object.assign(new Error(result?.message || "操作未完成，请重试。"), {code: result?.errorCode});
    }
    return result.data;
}

function duration(value) {
    const seconds = Math.max(0, Math.floor(value || 0));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    const pad = n => String(n).padStart(2, "0");
    return (hours ? hours + ":" : "") + pad(minutes) + ":" + pad(seconds % 60);
}

function feedback(message = "", onRetry = null) {
    input.setAttribute("aria-invalid", "false");
    input.removeAttribute("aria-describedby");
    byId("feedback").hidden = !message;
    byId("error").textContent = message;
    byId("retry").hidden = !onRetry;
    byId("retry").textContent = onRetry === initialize ? "重新同步" : "重试";
    retry = onRetry;
}

function updateSource() {
    const id = parseFolderId(input.value);
    byId("load").textContent = id && id === state.folder?.folderId ? "刷新" : "读取";
    byId("detected").hidden = !id || id !== state.sourceFolderId;
    byId("detected").textContent = state.folder && id !== state.folder.folderId
        ? "点击「读取」切换收藏夹" : "已识别当前页";
}

function progress(loading) {
    const busy = Boolean(pending || loading);
    input.readOnly = busy;
    byId("load").hidden = Boolean(loading);
    byId("load").disabled = busy || tabId == null;
    byId("cancel").hidden = !loading;
    byId("loading").hidden = !loading;
    byId("queue").inert = Boolean(loading);
    byId("queue").setAttribute("aria-busy", String(busy));
    byId("resume").disabled = busy;
    byId("stop").disabled = busy;
    if (!loading) return;

    const {page, loaded, total} = loading;
    const meter = byId("progress");
    byId("progressText").textContent = page
        ? `第 ${page} 页 · 已读取 ${loaded} 条` : "正在读取收藏夹…";
    if (total > 0) {
        meter.max = total;
        meter.value = loaded;
    } else {
        meter.removeAttribute("value");
    }
}

// 整个列表只占一次 Tab，长歌单也能直接跳到底部的播放和模式控件。
function setListTabStop(button) {
    if (listTabStop === button) return;
    if (listTabStop) listTabStop.tabIndex = -1;
    listTabStop = button;
    if (button) button.tabIndex = 0;
}

function filterList() {
    const folder = state.folder;
    if (!folder?.items.length) return;
    const query = search.value.trim();
    const matches = query ? findMatches(query) : null;
    // 隐藏不匹配行，不改动队列或重建按钮，避免筛选后的序号被当成播放下标。
    list.querySelectorAll("li").forEach((row, index) => {
        const hidden = matches !== null && !matches.has(index);
        if (row.hidden !== hidden) row.hidden = hidden;
    });
    clearSearch.hidden = !search.value;
    byId("count").textContent = matches
        ? `匹配 ${matches.size} / ${folder.items.length} 条`
        : `${folder.items.length} 条` + (folder.skippedCount ? ` · 跳过 ${folder.skippedCount} 条` : "");
    list.hidden = matches?.size === 0;
    byId("noMatches").hidden = !list.hidden;
    list.scrollTop = 0;
    const current = list.querySelector("li:not([hidden]) [aria-current]");
    setListTabStop(current || list.querySelector("li:not([hidden]) button"));
    if (!query) current?.scrollIntoView({block: "center"});
}

function resetSearch() {
    search.value = "";
    filterList();
    search.focus();
}

function renderList(folder, index) {
    // 切歌时只更新高亮，避免重建长列表导致滚动位置和键盘焦点丢失。
    const key = folder ? `${folder.folderId}/${folder.fetchedAt}` : "";
    if (list.dataset.key !== key) {
        setListTabStop(null);
        const fragment = document.createDocumentFragment();
        for (const [i, item] of (folder?.items || []).entries()) {
            const row = document.createElement("li");
            const button = document.createElement("button");
            button.type = "button";
            button.tabIndex = -1;
            button.dataset.index = i;
            button.title = item.title;
            const number = document.createElement("span");
            number.textContent = String(i + 1).padStart(2, "0");
            const title = document.createElement("span");
            title.className = "truncate";
            title.textContent = item.title;
            const time = document.createElement("span");
            time.textContent = item.durationSeconds ? duration(item.durationSeconds) : "--:--";
            button.append(number, title, time);
            row.append(button);
            fragment.append(row);
        }
        list.replaceChildren(fragment);
        list.dataset.key = key;
        findMatches = folder ? createMeloXinPlaylistSearch(folder.items) : null;
        filterList();
    }
    const previous = list.querySelector("[aria-current]");
    const current = list.children[index]?.firstElementChild;
    byId("locate").hidden = !current;
    if (previous !== current) {
        previous?.removeAttribute("aria-current");
        current?.setAttribute("aria-current", "true");
        if (current && !current.parentElement.hidden) {
            setListTabStop(current);
            current.scrollIntoView({block: "center"});
        } else if (!current && previous) list.scrollTop = 0;
    }
}

function render(data) {
    const {session, folder, sourceFolderId, resume, loading} = data;
    if (folder?.folderId !== state.folder?.folderId || !folder?.items.length) search.value = "";
    if (!edited) input.value = sourceFolderId || folder?.folderId || "";
    state = data;
    updateSource();
    progress(loading);
    byId("stop").hidden = !session;
    byId("resume").hidden = !resume || Boolean(session);
    if (resume) {
        byId("resumeTitle").textContent = byId("resumeTitle").title = resume.title;
        byId("resumeTime").textContent = duration(resume.positionSeconds);
    }

    const count = folder?.items.length || 0;
    byId("queue").hidden = !count;
    byId("empty").hidden = Boolean(count);
    if (!count) {
        renderList(null);
        byId("emptyTitle").hidden = !folder;
        byId("emptyTitle").textContent = byId("emptyTitle").title = folder?.title || "";
        if (folder) {
            hint.textContent = folder.skippedCount
                ? `没有可播放的视频，已跳过 ${folder.skippedCount} 条不可用内容。\n请换一个收藏夹。`
                : "这个收藏夹是空的，添加视频后再刷新。";
        } else if (sourceFolderId) {
            hint.textContent = "点击「读取」查看这个收藏夹的播放列表。";
        } else {
            hint.textContent = "在 B 站打开收藏夹后，MeloXin 会自动填入 ID。";
        }
        return;
    }

    const status = session?.status;
    const labels = {paused: "队列已暂停", completed: "已播完"};
    byId("name").textContent = byId("name").title = folder.title;
    byId("position").textContent = `${(session?.currentIndex ?? 0) + 1} / ${count}`;
    byId("track").textContent = byId("track").title = (session?.item || folder.items[0]).title;
    byId("playLabel").textContent = !session ? "开始播放" : status === "completed" ? "重新播放" : "继续播放";
    byId("previous").disabled = byId("next").disabled = !session || status === "completed";
    byId("notice").textContent = [labels[status], session?.notice ||
    (status === "paused" ? "若已跳到推荐视频，请关闭 B 站自动连播。" : "")].filter(Boolean).join(" · ");
    if (session) byId(session.mode).checked = true;
    renderList(folder, session?.currentIndex);
}

async function synchronize() {
    // 后台也可能在弹窗打开时完成切歌。较早发出的查询不应覆盖新会话。
    const id = ++revision;
    const result = await send("GET_ACTIVE_SESSION");
    if (id === revision) render(result);
}

async function initialize() {
    feedback();
    try {
        const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
        if (tab?.id == null) throw new Error("无法识别当前标签页。");
        tabId = tab.id;
        await synchronize();
    } catch (error) {
        feedback(error.message, initialize);
    }
}

async function run(action, payload = {}) {
    if (pending || state.loading) return;
    ++revision;
    pending = action;
    const loading = action === "LOAD_FOLDER" || action === "RESUME_QUEUE";
    feedback();
    progress(loading ? {} : null);
    try {
        const result = await send(action, payload);
        if (action === "LOAD_FOLDER") render(result);
        else await synchronize();
        if (loading) {
            edited = true;
            input.value = state.folder?.folderId || "";
            updateSource();
            if (state.folder?.items.length) byId("play").focus();
        }
    } catch (error) {
        // 可能已由播放页切换了视频，先同步，避免重放过期的切歌请求。
        try {
            await synchronize();
        } catch {
            feedback(error.message, initialize);
            return;
        }
        if (error.code !== "CANCELLED") {
            feedback(error.message, loading ? () => run(action, payload) : initialize);
        }
    } finally {
        pending = null;
        progress(state.loading);
    }
}

function control(action, extra) {
    if (!state.session) return;
    const {sessionId, transitionId, videoId} = state.session;
    return run(action, {sessionId, transitionId, videoId, ...extra});
}

function play(index) {
    const targetVideoId = state.folder.items[index ?? 0].videoId;
    if (state.session && state.session.status !== "completed") {
        return index == null ? control("CONTINUE") : control("JUMP", {index, targetVideoId});
    }
    return run("START_QUEUE", {
        index: index ?? 0, targetVideoId, folderId: state.folder.folderId, mode: modes.querySelector(":checked").value,
    });
}

input.addEventListener("input", () => {
    edited = true;
    feedback();
    updateSource();
});

byId("source").addEventListener("submit", event => {
    event.preventDefault();
    const id = parseFolderId(input.value);
    if (!id) {
        feedback("请选择具体的 B 站收藏夹，粘贴含 fid 或 media_id 的链接，或输入数字 ID。");
        input.setAttribute("aria-invalid", "true");
        input.setAttribute("aria-describedby", "error");
        input.focus();
        return;
    }
    run("LOAD_FOLDER", {input: id});
});

byId("cancel").addEventListener("click", async () => {
    byId("cancel").disabled = true;
    try {
        await send("CANCEL_LOAD");
        if (!pending) await synchronize();
    } catch (error) {
        feedback(error.message, initialize);
    } finally {
        byId("cancel").disabled = false;
    }
});
byId("retry").addEventListener("click", () => retry?.());
byId("stop").addEventListener("click", () => control("STOP_QUEUE"));
byId("resume").addEventListener("click", () => run("RESUME_QUEUE"));
byId("previous").addEventListener("click", () => control("PREVIOUS"));
byId("next").addEventListener("click", () => control("NEXT"));
byId("play").addEventListener("click", () => play());
search.addEventListener("input", event => {
    if (!event.isComposing) filterList();
});
search.addEventListener("compositionend", filterList);
search.addEventListener("keydown", event => {
    if (event.isComposing || event.repeat) return;
    if (event.key === "Escape" && search.value) {
        event.preventDefault();
        resetSearch();
    } else if (event.key === "Enter" && search.value.trim()) {
        event.preventDefault();
        list.querySelector("li:not([hidden]) button")?.click();
    }
});
clearSearch.addEventListener("click", resetSearch);
byId("locate").addEventListener("click", () => {
    const current = list.querySelector("[aria-current]");
    if (current?.parentElement.hidden) resetSearch();
    current?.focus();
});
modes.addEventListener("change", event => {
    if (state.session) {
        if (pending) byId(state.session.mode).checked = true;
        else control("SET_MODE", {mode: event.target.value});
    }
});
list.addEventListener("keydown", event => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const row = event.target.closest("li");
    if (!row) return;
    event.preventDefault();
    const step = ["ArrowUp", "End"].includes(event.key) ? "previousElementSibling" : "nextElementSibling";
    let target = event.key === "Home" ? list.firstElementChild :
        event.key === "End" ? list.lastElementChild : row[step];
    while (target?.hidden) target = target[step];
    target?.firstElementChild.focus();
});
list.addEventListener("focusin", event => setListTabStop(event.target.closest("button")));
list.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (button) play(Number(button.dataset.index));
});

chrome.runtime.onMessage.addListener(({action, payload}) => {
    if (payload?.tabId !== tabId) return;
    if (action === "LOAD_PROGRESS" && !payload.done) {
        progress(payload);
        return;
    }
    // 重新打开弹窗时，先前的读取请求可能仍在后台运行。
    if (pending || !["STATE_CHANGED", "LOAD_PROGRESS"].includes(action)) return;
    (async () => {
        try {
            await synchronize();
            if (payload.message && payload.errorCode !== "CANCELLED") feedback(payload.message, initialize);
        } catch (error) {
            feedback(error.message, initialize);
        }
    })();
});

initialize();
