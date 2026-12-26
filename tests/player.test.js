import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {runInNewContext} from "node:vm";

const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const playerScripts = manifest.content_scripts.find(entry => entry.js.includes("content/player-observer.js"));
const observerCode = playerScripts.js
    .filter(path => path === "shared/video-page.js" || path === "content/player-observer.js")
    .map(path => readFileSync(new URL("../" + path, import.meta.url), "utf8")).join("\n");
const tick = () => new Promise(resolve => setImmediate(resolve));

class Video {
    paused = true;
    duration = 180.42;
    readyState = 4;
    currentTime = 0;
    isConnected = true;
    plays = 0;

    closest(selector) {
        return selector.includes("#bilibili-player") ? !this.preview : this.ad;
    }

    getClientRects() {
        return [1];
    }

    checkVisibility() {
        return this.isConnected;
    }

    pause() {
        this.paused = true;
    }

    async play() {
        this.plays++;
        if (this.blocked) throw new DOMException("Blocked", "NotAllowedError");
        this.paused = false;
        this.ended = false;
    }
}

async function setup({
                         video = new Video(), parts = 1, mode = "loop", positionSeconds = 0,
                         id = "BV1aa411Q7vV", url = `https://www.bilibili.com/video/${id}/`
                     } = {}) {
    const listeners = {};
    const env = {
        now: 0, scans: 0, calls: [], videos: [video], video,
        location: new URL(url),
        session: {
            sessionId: "s", transitionId: "t1", videoId: id, status: "active", mode, positionSeconds,
            item: {bvid: id, aid: "123", durationSeconds: 180, partCount: parts},
        },
        emit(type, target = video, isTrusted = true) {
            return listeners[type]({
                type, target, isTrusted, stopImmediatePropagation() {
                    env.stopped = true;
                }
            });
        },
        dispatch(action, session = env.session) {
            return new Promise(resolve => {
                const pending = env.receive({action, payload: {session}}, {id: "ext"}, resolve);
                if (!pending) resolve();
            });
        },
    };
    runInNewContext(observerCode, {
        window: {
            addEventListener(action, callback) {
                listeners[action] = callback;
            }
        },
        document: {
            body: {}, querySelectorAll() {
                env.scans++;
                return env.videos;
            }
        },
        HTMLVideoElement: Video, URL, location: env.location,
        performance: {now: () => env.now},
        setTimeout(callback) {
            env.timeout = callback;
        },
        clearTimeout() {
            env.timeout = null;
        },
        MutationObserver: class {
            constructor(callback) {
                env.mutate = callback;
            }

            observe() {
            }

            disconnect() {
                env.detached = true;
            }
        },
        requestAnimationFrame: queueMicrotask,
        cancelAnimationFrame() {
        },
        chrome: {
            runtime: {
                id: "ext", onMessage: {
                    addListener(callback) {
                        env.receive = callback;
                    }
                }
            }
        },
        MeloXinUI: {
            panel(command) {
                env.command = command;
                return {
                    host: {
                        isConnected: true, remove() {
                            env.removed = true;
                        }
                    },
                    update(session, action, message) {
                        Object.assign(env, {action, message});
                    },
                    progress(current, duration) {
                        env.progress = [current, duration];
                    },
                };
            },
            async send(action, payload) {
                env.calls.push({action, payload});
                if (action === "GET_PLAYLIST") return {items: [env.session.item, {videoId: "av99"}]};
                if (action === "VIDEO_ENDED" && mode === "single") {
                    env.session = {...env.session, transitionId: "t2"};
                    return {effect: "replay", session: env.session};
                }
                return {effect: "navigate", session: env.session};
            },
        },
    });
    await tick();
    env.calls.length = 0;
    return env;
}

function ending(video) {
    video.currentTime = video.duration;
    video.ended = true;
    video.paused = true;
    return video;
}

test("悬浮面板按需取列表，点播使用原队列下标，离队后不再发送请求", async () => {
    const env = await setup();
    const result = await env.command("GET_PLAYLIST");
    assert.equal(result.items[0].bvid, env.session.videoId);
    await env.command("JUMP", {index: 1, targetVideoId: result.items[1].videoId});
    assert.deepEqual(env.calls.map(call => call.action), ["GET_PLAYLIST", "JUMP"]);
    for (const {payload} of env.calls) {
        assert.equal(payload.sessionId, env.session.sessionId);
        assert.equal(payload.transitionId, env.session.transitionId);
        assert.equal(payload.videoId, env.session.videoId);
    }
    assert.equal(env.calls[1].payload.index, 1);
    assert.equal(env.calls[1].payload.targetVideoId, "av99");
    env.location.pathname = "/video/av999/";
    assert.equal(await env.command("GET_PLAYLIST"), undefined);
    assert.equal(env.calls.length, 2);
});

test("活动页首次加载即显示同 BV 队列，支持查列表和正片结束切歌", async () => {
    assert.ok(playerScripts.matches.includes("https://www.bilibili.com/festival/*"));
    const id = "BV1A54y1x7Dj";
    const env = await setup({id, url: "https://www.bilibili.com/festival/2021bnj?bvid=" + id});
    assert.equal(env.video.plays, 1);
    assert.equal((await env.command("GET_PLAYLIST")).items[0].bvid, id);
    await env.emit("ended", ending(env.video));
    assert.ok(env.stopped);
    assert.deepEqual(env.calls.map(call => call.action), ["GET_PLAYLIST", "VIDEO_ENDED"]);
});

test("活动页改为其他 BV 或移除、重复 bvid 后释放播放器", async () => {
    for (const search of ["?bvid=BV1A54y1x7Dj", "", "?bvid=BV1aa411Q7vV&bvid=BV1aa411Q7vV"]) {
        const env = await setup();
        env.location.href = "https://www.bilibili.com/festival/2021bnj?bvid=" + env.session.videoId;
        await env.emit("popstate");
        assert.equal(env.video.plays, 1);
        assert.ok(!env.removed);
        env.location.search = search;
        await env.emit("ended", ending(env.video));
        await env.emit("popstate");
        assert.ok(env.removed && !env.stopped);
        assert.deepEqual(env.calls.map(call => call.action), ["GET_ACTIVE_SESSION", "LEAVE_QUEUE", "GET_ACTIVE_SESSION"]);
    }
});

test("T11 仅捕获已确认的正片结束，连续事件只上报一次", async () => {
    const env = await setup();
    const video = ending(env.video);
    await env.emit("ended", video, false);
    assert.equal(env.calls.length, 0);
    assert.ok(!env.stopped);
    await Promise.all([env.emit("ended"), env.emit("ended")]);
    assert.ok(env.stopped);
    assert.equal(env.calls.length, 1);
    assert.equal(env.calls[0].action, "VIDEO_ENDED");
    assert.equal(env.calls[0].payload.sessionId, "s");
    assert.equal(env.calls[0].payload.transitionId, "t1");
    assert.ok(env.detached && env.removed);
});

test("T10 单曲归零重播，后续事件使用新切换标记", async () => {
    const env = await setup({mode: "single"});
    await env.emit("ended", ending(env.video));
    assert.equal(env.video.currentTime, 0);
    assert.equal(env.video.plays, 2);
    await env.command("NEXT");
    assert.equal(env.calls[1].action, "NEXT");
    assert.equal(env.calls[1].payload.transitionId, "t2");
});

test("T10/T12 等待重播回复时替换了播放器，下次结束仍可上报", async () => {
    const env = await setup({mode: "single"});
    const firstEnd = env.emit("ended", ending(env.video));
    const replacement = new Video();
    env.videos = [replacement];
    await firstEnd;
    assert.equal(replacement.plays, 1);
    await env.emit("ended", ending(replacement));
    assert.equal(env.calls.at(-1).action, "VIDEO_ENDED");
    assert.equal(env.calls.at(-1).payload.transitionId, "t2");
});

test("T12/T17 恢复时间有界，动态重建播放器后不打断暂停和手动定位", async () => {
    const env = await setup({positionSeconds: 999});
    assert.ok(env.video.currentTime > 170 && env.video.currentTime < env.video.duration);
    const replacement = new Video();
    replacement.currentTime = 30;
    env.video.isConnected = false;
    env.videos = [replacement];
    env.mutate([]);
    await tick();
    await env.emit("ended", ending(env.video));
    assert.equal(env.calls.length, 0);
    assert.equal(replacement.currentTime, 30);
    assert.equal(replacement.plays, 0);
    await env.emit("ended", ending(replacement));
    assert.equal(env.calls[0].action, "VIDEO_ENDED");
});

test("T14 被阻止时提示并等待点击，重新获取会话不反复播放", async () => {
    const video = Object.assign(new Video(), {blocked: true});
    const env = await setup({video});
    await env.dispatch("STATE_CHANGED");
    assert.match(env.message, /点击继续播放/);
    assert.equal(video.plays, 1);
    assert.ok(!video.muted);
    video.blocked = false;
    assert.equal((await env.dispatch("CONTINUE")).success, true);
    await env.emit("playing");
    assert.equal(env.message, "");
    assert.equal(video.plays, 2);
});

test("T14 原生播放器在起播后立即暂停，只提示继续，不循环强制播放", async () => {
    const env = await setup();
    env.video.currentTime = 0.221;
    env.video.pause();
    await env.emit("pause");
    assert.match(env.message, /点击继续播放/);
    await env.emit("canplay");
    assert.equal(env.video.plays, 1);
    await env.command("PLAY");
    await env.emit("playing");
    assert.equal(env.video.plays, 2);
    assert.equal(env.message, "");
});

test("T16 SPA 进入队列外视频不拦截结束事件，退出后移除面板", async () => {
    const env = await setup();
    env.location.pathname = "/video/av999/";
    await env.emit("ended", ending(env.video));
    await env.emit("popstate");
    assert.deepEqual(env.calls.map(call => call.action), ["LEAVE_QUEUE", "GET_ACTIVE_SESSION"]);
    assert.ok(env.removed && env.detached && !env.stopped);
    const stopped = await setup();
    await stopped.dispatch("STATE_CHANGED", null);
    await stopped.emit("ended", ending(stopped.video));
    assert.ok(stopped.removed && stopped.detached);
    assert.equal(stopped.calls.length, 0);
});

test("T19 广告、预览、多 P、时长不符和多播放器歧义均不接管", async () => {
    for (const config of [
        {video: Object.assign(new Video(), {preview: true})},
        {video: Object.assign(new Video(), {ad: true})},
        {video: Object.assign(new Video(), {duration: 15})},
        {parts: 2}, {parts: null},
    ]) {
        const env = await setup(config);
        assert.deepEqual(env.progress, [0, 0]);
        await env.command("SEEK", {positionSeconds: 10});
        assert.equal(env.video.currentTime, 0);
        await env.emit("ended", ending(env.video));
        assert.equal(env.video.plays, 0);
        assert.equal(env.calls.length, 0);
        assert.ok(!env.stopped);
    }
    const env = await setup();
    env.videos.push(new Video());
    await env.command("SEEK", {positionSeconds: 10});
    assert.equal(env.video.currentTime, 0);
    assert.deepEqual(env.progress, [0, 0]);
    await env.emit("ended", ending(env.video));
    assert.ok(!env.stopped);
    assert.equal(env.calls.length, 0);
});

test("面板进度随正片加载、播放、暂停和换源同步，不在高频事件扫描页面或写入后台", async () => {
    const video = Object.assign(new Video(), {readyState: 0});
    const env = await setup({video, positionSeconds: 35});
    assert.deepEqual(env.progress, [0, 0]);
    video.readyState = 4;
    await env.emit("loadedmetadata");
    assert.deepEqual(env.progress, [35, video.duration]);
    const scans = env.scans;
    for (const t of [35.25, 35.5, 36]) {
        video.currentTime = t;
        await env.emit("timeupdate");
        assert.deepEqual(env.progress, [t, video.duration]);
    }
    assert.equal(env.scans, scans);
    video.pause();
    video.currentTime = 37;
    await env.emit("pause");
    assert.deepEqual(env.progress, [37, video.duration]);
    env.now = 12000;
    video.currentTime = 48;
    await env.emit("timeupdate");
    assert.deepEqual(env.progress, [48, video.duration]);
    video.readyState = 0;
    await env.emit("emptied");
    assert.deepEqual(env.progress, [0, 0]);
    assert.equal(env.calls.length, 0);
});

test("拖动面板只定位当前正片，保持暂停或播放状态并拒绝越界和旧面板请求", async () => {
    const env = await setup();
    const {video, command} = env;
    await command("SEEK", {positionSeconds: 49.25});
    assert.equal(video.currentTime, 49.25);
    assert.deepEqual(env.progress, [49.25, video.duration]);
    assert.equal(video.paused, false);
    video.pause();
    await command("SEEK", {positionSeconds: 180});
    assert.equal(video.currentTime, 180);
    await command("SEEK", {positionSeconds: 0});
    assert.equal(video.currentTime, 0);
    assert.deepEqual(env.progress, [0, video.duration]);
    assert.equal(video.paused, true);
    assert.equal(video.plays, 1);
    for (const seconds of [-1, "10", NaN, Infinity, video.duration + 1]) {
        await command("SEEK", {positionSeconds: seconds});
        assert.equal(video.currentTime, 0);
    }
    await env.dispatch("STATE_CHANGED", {...env.session, sessionId: "new-session"});
    await command("SEEK", {positionSeconds: 42});
    assert.equal(video.currentTime, 0);
    env.location.pathname = "/video/av999/";
    await env.command("SEEK", {positionSeconds: 42});
    assert.equal(video.currentTime, 0);
    assert.equal(env.calls.length, 0);
});

test("异步确认单 P 后尝试播放，每 10 秒最多发送一次进度", async () => {
    const env = await setup({parts: null});
    await env.dispatch("STATE_CHANGED", {...env.session, item: {...env.session.item, partCount: 1}});
    assert.equal(env.video.plays, 1);
    env.video.currentTime = 12.25;
    for (env.now of [500, 10000, 10100, 19500]) await env.emit("timeupdate");
    assert.equal(env.calls.length, 1);
    assert.equal(env.calls[0].action, "UPDATE_PROGRESS");
    assert.equal(env.calls[0].payload.positionSeconds, 12.25);
});

test("分 P 确认前主动暂停，收到异步结果后仍保持暂停", async () => {
    const env = await setup({parts: null});
    env.video.currentTime = 4;
    await env.emit("pause");
    await env.dispatch("STATE_CHANGED", {...env.session, item: {...env.session.item, partCount: 1}});
    assert.equal(env.video.plays, 0);
    assert.equal(env.video.currentTime, 4);
});

test("播放器加载超时、媒体错误区分提示，均不自动跳转", async () => {
    const env = await setup({video: Object.assign(new Video(), {readyState: 0})});
    env.timeout();
    assert.match(env.message, /加载较慢/);
    env.video.error = {code: 2};
    await env.emit("error");
    assert.match(env.message, /网络连接中断/);
    env.video.error = {code: 4};
    await env.emit("error");
    assert.match(env.message, /不可用/);
    assert.equal(env.calls.length, 0);
});

test("CONTINUE 立即响应，不等缓冲完成；超时后重新就绪时解除重试状态", async () => {
    const video = Object.assign(new Video(), {readyState: 0});
    const env = await setup({video});
    video.play = () => new Promise(() => {
    });
    let accepted;
    env.receive({action: "CONTINUE", payload: {session: env.session}}, {id: "ext"},
        response => {
            accepted = response.success;
        });
    assert.equal(accepted, true);
    env.timeout();
    assert.equal(env.action, "重试");
    video.readyState = 4;
    await env.emit("canplay");
    assert.equal(env.action, "继续播放");
    assert.equal(env.message, "");
    video.paused = false;
    await env.emit("playing");
    assert.equal(env.action, "暂停");
});

test("恢复时设置进度失败会提示，不触发重试循环", async () => {
    const video = new Video();
    Object.defineProperty(video, "currentTime", {
        set() {
            throw new Error("not seekable");
        }
    });
    const env = await setup({video, positionSeconds: 50});
    await env.emit("canplay");
    assert.equal(video.plays, 0);
    assert.equal(env.action, "重试");
    assert.match(env.message, /调整视频进度/);
});

test("收藏夹快捷入口仅在选定收藏夹时显示，切换页面后忽略旧请求", async () => {
    const code = readFileSync(new URL("../content/favorites.js", import.meta.url), "utf8");
    const location = new URL("https://space.bilibili.com/555/favlist");
    const request = Promise.withResolvers();
    const calls = [];
    let change, click, visible;
    runInNewContext(code, {
        location,
        document: {
            body: {
                append(host) {
                    visible = host;
                    host.isConnected = true;
                }
            }, addEventListener() {
            }
        },
        window: {
            addEventListener() {
            }, navigation: {
                addEventListener(type, fn) {
                    change = fn;
                }
            }
        },
        chrome: {
            runtime: {
                onMessage: {
                    addListener() {
                    }
                }
            }
        },
        MeloXinUI: {
            surface() {
                return {
                    host: {
                        remove() {
                            this.isConnected = false;
                            visible = null;
                        }
                    },
                    aside: {
                        append() {
                        }
                    },
                };
            },
            element() {
                return {
                    setAttribute() {
                    }
                };
            },
            button(label, handler) {
                click = handler;
                return {};
            },
            async send(action, payload) {
                if (action === "GET_ACTIVE_SESSION") return {sourceFolderId: location.searchParams.get("fid")};
                calls.push({action, payload});
                if (action === "LOAD_FOLDER") await request.promise;
            },
        },
    });
    await tick();
    assert.ok(!visible);
    location.search = "?fid=123";
    await change();
    assert.ok(visible);
    const previous = click();
    await click();
    location.search = "?fid=456";
    await change();
    request.resolve();
    await previous;
    assert.deepEqual(calls.map(call => call.action), ["LOAD_FOLDER"]);
    await click();
    assert.equal(calls.at(-1).action, "START_QUEUE");
    assert.equal(calls.at(-1).payload.folderId, "456");
    assert.equal(calls.at(-1).payload.mode, "loop");
    location.pathname = "/555/dynamic";
    await change();
    assert.ok(!visible);
});
