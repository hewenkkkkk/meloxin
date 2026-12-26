// 两个页面入口共用同一隔离世界，页面脚本无法直接调用这些函数。
const MeloXinUI = (() => {
    async function send(action, payload = {}) {
        let response;
        try {
            response = await chrome.runtime.sendMessage({action, requestId: crypto.randomUUID(), payload});
        } catch (cause) {
            throw new Error("与 MeloXin 的连接已断开，请刷新页面。", {cause});
        }
        if (!response?.success) throw new Error(response?.message || "操作未完成，请重试。");
        return response.data;
    }

    function element(tag, text = "") {
        const node = document.createElement(tag);
        node.textContent = text;
        return node;
    }

    function button(label, onClick) {
        const node = element("button", label);
        node.type = "button";
        node.addEventListener("click", event => {
            if (event.isTrusted) onClick();
        });
        return node;
    }

    function icon(path, filled = false) {
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("aria-hidden", "true");
        const shape = document.createElementNS(svg.namespaceURI, "path");
        shape.setAttribute("d", path);
        if (filled) shape.setAttribute("fill", "currentColor");
        svg.append(shape);
        return svg;
    }

    function time(seconds) {
        const value = Math.floor(seconds);
        const pad = number => String(number).padStart(2, "0");
        const hours = Math.floor(value / 3600);
        return (hours ? hours + ":" : "") + pad(Math.floor(value / 60) % 60) + ":" + pad(value % 60);
    }

    function surface(name, css) {
        const host = element("div");
        host.lang = "zh-CN";
        // 不向页面脚本暴露队列信息及操作按钮。
        const root = host.attachShadow({mode: "closed"});
        const aside = element("aside");
        aside.setAttribute("aria-label", name);
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(`
      :host {
        all: initial;
        position: fixed;
        z-index: 2147483000;
        inset-inline-end: max(16px, env(safe-area-inset-right));
        inset-block-end: max(22px, env(safe-area-inset-bottom));
        color-scheme: light dark;
        font: 13px/1.5 "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif;
      }
      * { box-sizing: border-box; }
      [hidden] { display: none !important; }
      aside {
        --paper: #fffefa;
        --ink: #252421;
        --quiet: #696760;
        --shade: #f3f2ed;
        --rule: #e4e2dc;
        --accent: #bb381e;
        --key: #d44225;
        --on-key: #fff;
        --playing: #fcefe8;
        color: var(--ink);
        background: var(--paper);
        font-variant-numeric: tabular-nums;
        max-inline-size: min(292px, 100vw - 32px);
        max-block-size: calc(100dvh - 44px);
        overflow: auto;
        scrollbar-width: thin;
        border: 1px solid var(--rule);
        border-radius: 10px;
        box-shadow: 0 3px 16px #15110d1a, 0 1px 3px #15110d0d;
      }
      @media (prefers-color-scheme: dark) {
        aside {
          --paper: #1c1c1b;
          --ink: #f5f3ee;
          --quiet: #b2b0aa;
          --shade: #292928;
          --rule: #393936;
          --accent: #ff866b;
          --key: #ff805f;
          --on-key: #221a18;
          --playing: #392923;
        }
      }
      svg {
        flex: none;
        inline-size: 17px;
        block-size: 17px;
        pointer-events: none;
        stroke: currentColor;
        stroke-width: 1.8;
        stroke-linecap: round;
        stroke-linejoin: round;
        fill: none;
      }
      :is(button, select, summary, input) {
        color: inherit;
        font: inherit;
        border: 0;
        background: transparent;
        border-radius: 5px;
        min-block-size: 32px;
        min-inline-size: 0;
      }
      :is(button, select, summary) { cursor: pointer; }
      :is(button, summary) { display: flex; align-items: center; gap: 5px; }
      button { justify-content: center; padding: 0 6px; }
      button:disabled { opacity: .48; cursor: default; }
      :is(button, select, summary):hover:not(:disabled) { background: var(--shade); }
      :is(button, select, summary, input):focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
      [role=status] { font-size: 12px; color: var(--quiet); overflow-wrap: anywhere; }
      [role=status]:empty { display: none; }
      @media (pointer: coarse) {
        :is(button, select, summary, input) { min-block-size: 44px; }
      }
      @media (forced-colors: active) {
        aside { --rule: CanvasText; --accent: LinkText; }
        button, input, select { border: 1px solid ButtonText; }
        [aria-current] { outline: 2px solid Highlight; outline-offset: -2px; }
      }
      ${css}
    `);
        root.adoptedStyleSheets = [sheet];
        root.append(aside);
        return {host, aside};
    }

    function showDedication(aside, video) {
        aside.querySelector(".dedication")?.remove();
        const overlay = element("div");
        overlay.className = "dedication";
        const bounds = video?.getBoundingClientRect();
        if (bounds) {
            const top = Math.max(0, bounds.top);
            const left = Math.max(0, bounds.left);
            const right = Math.min(document.documentElement.clientWidth, bounds.right);
            const bottom = Math.min(window.innerHeight, bounds.bottom);
            // 仅使用当前可见的视频区域。播放器尚未就绪或滚出视野时使用视口。
            if (right - left >= 200 && bottom - top >= 150) {
                overlay.style.inset = `${top}px auto auto ${left}px`;
                overlay.style.width = `${right - left}px`;
                overlay.style.height = `${bottom - top}px`;
            }
        }

        const card = element("div");
        card.className = "dedication-card";
        const message = element("p");
        message.setAttribute("role", "status");
        message.append(element("span", "为你而做的"), element("strong", "播放器~~"));
        const note = element("span", "♪");
        note.className = "dedication-note";
        note.setAttribute("aria-hidden", "true");
        card.append(message, note);
        overlay.append(card);

        if (matchMedia("(prefers-reduced-motion: no-preference)").matches) {
            const colors = ["#d55542", "#ef8a7c", "#f3c46e", "#f8db98", "#eeb5bb", "#7ebba6"];
            const pieces = document.createDocumentFragment();
            for (let index = 0; index < 110; index++) {
                const piece = element("span");
                const falls = index >= 64;
                const direction = index % 2 === 0 ? 1 : -1;
                piece.className = falls ? "confetti confetti-fall" : "confetti";
                piece.setAttribute("aria-hidden", "true");
                const start = falls ? 5 + Math.random() * 37 : 8 + Math.random() * 6;
                piece.style.left = `${direction === 1 ? start : 100 - start}%`;
                piece.style.backgroundColor = colors[Math.floor(Math.random() * colors.length)];
                const drift = falls ? 3 + Math.random() * 8 : 10 + Math.random() * 27;
                piece.style.setProperty("--spread", `${direction * drift}cqw`);
                if (!falls) piece.style.setProperty("--rise", `${-25 - Math.random() * 55}cqh`);
                piece.style.setProperty("--turn", `${direction * (300 + Math.random() * 460)}deg`);
                piece.style.setProperty("--duration", `${(falls ? 2400 : 2700) + Math.random() * 700}ms`);
                piece.style.setProperty("--delay", `${(falls ? 520 : 0) + Math.random() * (falls ? 550 : 270)}ms`);
                pieces.append(piece);
            }
            overlay.append(pieces);
        }

        aside.append(overlay);
        setTimeout(() => overlay.remove(), 4600);
    }

    function playlist(command, details, celebrate) {
        const pageSize = 100;
        const results = element("section");
        results.id = "playlist";
        results.hidden = true;
        const header = element("div");
        const count = element("span");
        count.setAttribute("role", "status");
        const pages = element("div");
        const previous = button("上一页", () => showPage(page - 1));
        const next = button("下一页", () => showPage(page + 1));
        const position = element("span");
        pages.append(previous, position, next);
        header.append(count, pages);
        const list = element("ol");
        list.setAttribute("aria-label", "播放列表");
        results.append(header, list);

        const search = element("search");
        const input = element("input");
        input.type = "search";
        input.placeholder = "搜索播放列表";
        input.title = "输入标题、BV 号或 AV 号，按回车播放第一条结果";
        input.setAttribute("aria-label", input.placeholder);
        input.setAttribute("aria-controls", results.id);
        input.autocomplete = "off";
        input.spellcheck = false;
        input.maxLength = 160;
        const toggle = button("", () => {
            if (results.hidden) {
                open();
                input.focus();
            } else close();
        });
        toggle.setAttribute("aria-controls", results.id);
        toggle.setAttribute("aria-expanded", "false");
        const toggleLabel = element("span", "列表");
        toggle.append(icon("M3 5h18M3 12h11M3 19h11m3-7 5 3.5-5 3.5z"), toggleLabel);
        search.append(icon("M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6"), input, toggle);
        details.append(results, search);

        let session, items, findMatches;
        let indices = [];
        let page = 0;
        let request = 0;

        function jump(index) {
            if (items?.[index]) command("JUMP", {index, targetVideoId: items[index].videoId});
        }

        function showPage(number) {
            page = number;
            const total = Math.ceil(indices.length / pageSize);
            pages.hidden = total <= 1;
            previous.disabled = page === 0;
            next.disabled = page + 1 >= total;
            position.textContent = `${page + 1}/${total}`;
            const fragment = document.createDocumentFragment();
            // 只渲染当前页。列表中的编号与点播命令都使用未筛选队列的下标。
            for (const index of indices.slice(page * pageSize, (page + 1) * pageSize)) {
                const row = element("li");
                const track = button("", () => jump(index));
                track.title = items[index].title;
                const duration = items[index].durationSeconds;
                track.append(element("span", String(index + 1).padStart(2, "0")), element("span", track.title),
                    element("span", duration ? time(duration) : "--:--"));
                if (index === session.currentIndex) track.setAttribute("aria-current", "true");
                row.append(track);
                fragment.append(row);
            }
            list.replaceChildren(fragment);
            const current = list.querySelector("[aria-current]");
            list.scrollTop = current && !input.value.trim() ? current.offsetTop - list.clientHeight / 2 : 0;
        }

        function filter() {
            if (!items) return;
            const query = input.value.trim();
            indices = query ? [...findMatches(query)] : [...items.keys()];
            count.textContent = !indices.length ? "没有匹配的视频" :
                query ? `匹配 ${indices.length} / ${items.length} 条` : `播放列表 · ${items.length} 条`;
            showPage(query ? 0 : Math.floor(session.currentIndex / pageSize));
        }

        async function load() {
            const version = ++request;
            items = findMatches = null;
            indices = [];
            list.replaceChildren();
            pages.hidden = true;
            count.textContent = "正在读取播放列表…";
            const data = await command("GET_PLAYLIST");
            if (request !== version || !results.isConnected) return;
            if (!data?.items?.length) {
                count.textContent = "无法读取，请收起后重试。";
                return;
            }
            items = data.items;
            findMatches = createMeloXinPlaylistSearch(items);
            filter();
        }

        function open() {
            if (!results.hidden) return;
            results.hidden = false;
            toggleLabel.textContent = "收起";
            toggle.setAttribute("aria-expanded", "true");
            void load();
        }

        function close() {
            request++;
            results.hidden = true;
            input.value = "";
            toggleLabel.textContent = "列表";
            toggle.setAttribute("aria-expanded", "false");
            items = findMatches = null;
            indices = [];
            list.replaceChildren();
        }

        input.addEventListener("focus", open);
        input.addEventListener("click", open);
        function updateSearch(event) {
            if (event.isComposing) return;
            // 只在用户编辑完成时触发。列表刷新响应继续按正常搜索处理。
            if (event.isTrusted && input.value === "mxmxmxmxmxmx") {
                input.value = "";
                celebrate();
            }
            if (results.hidden) open();
            else filter();
        }

        input.addEventListener("input", updateSearch);
        input.addEventListener("compositionend", updateSearch);
        input.addEventListener("keydown", event => {
            if (!event.isTrusted || event.isComposing || event.repeat) return;
            if (event.key === "Enter" && input.value.trim()) {
                event.preventDefault();
                jump(indices[0]);
            } else if (event.key === "Escape") {
                event.preventDefault();
                if (input.value) {
                    input.value = "";
                    filter();
                } else close();
            } else if (event.key === "ArrowDown" && indices.length) {
                event.preventDefault();
                list.querySelector("button")?.focus();
            }
        });
        details.addEventListener("toggle", () => {
            if (!details.open && !results.hidden) close();
        });

        return nextSession => {
            const refreshed = session?.folderFetchedAt !== nextSession.folderFetchedAt ||
                session?.total !== nextSession.total;
            session = nextSession;
            if (refreshed && !results.hidden) void load();
        };
    }

    function panel(command, getVideo) {
        const {host, aside} = surface("MeloXin 播放控制", `
      .dedication {
        position: fixed;
        inset: 0;
        container-type: size;
        display: grid;
        place-items: end center;
        overflow: hidden;
        pointer-events: none;
      }
      .dedication-card {
        position: relative;
        z-index: 1;
        inline-size: min(276px, calc(100% - 24px));
        margin-block-end: clamp(16px, 10cqh, 64px);
        padding: 16px clamp(14px, 4cqw, 25px) 18px;
        background: #fffaf0;
        border: 1px solid #eadbc9;
        border-inline-start: 3px solid #af493b;
        border-radius: 4px;
        box-shadow: 0 6px 26px #21181638;
      }
      .dedication-card p {
        margin: 0;
        color: #604c40;
        font: 400 17px/1.45 "Noto Serif SC", "Songti SC", SimSun, serif;
        letter-spacing: .1em;
      }
      .dedication-card strong {
        display: block;
        margin-block-start: 3px;
        color: #30251f;
        font-size: clamp(21px, 4.5cqw, 27px);
        font-weight: 600;
        letter-spacing: .04em;
      }
      .dedication-note {
        position: absolute;
        inset-inline-end: 18px;
        inset-block-end: 13px;
        color: #a33f32;
        font: 21px/1 Georgia, serif;
      }
      .confetti { display: none; }
      @media (prefers-reduced-motion: no-preference) {
        .dedication-card { animation: dedication 4.6s ease both; }
        .confetti {
          display: block;
          position: absolute;
          top: 76%;
          inline-size: clamp(5px, 1cqw, 10px);
          block-size: clamp(7px, 1.4cqw, 14px);
          border-radius: 1px;
          animation: confetti-flight var(--duration) linear var(--delay) both;
        }
        .confetti-fall {
          top: -3%;
          inline-size: clamp(3px, .55cqw, 6px);
          block-size: clamp(5px, .85cqw, 9px);
          animation-name: confetti-drift;
        }
      }
      @keyframes dedication {
        0% { opacity: 0; transform: translateY(10px); }
        24%, 83% { opacity: 1; transform: translateY(0); }
        100% { opacity: 0; }
      }
      @keyframes confetti-flight {
        0% { opacity: 0; transform: translate(0, 0) rotate(0deg); animation-timing-function: cubic-bezier(.15,.65,.45,1); }
        6% { opacity: .96; }
        38% { transform: translate(var(--spread), var(--rise)) rotate(calc(var(--turn) * .45)); animation-timing-function: ease-in; }
        77% { opacity: .92; }
        100% { opacity: 0; transform: translate(calc(var(--spread) * 1.28), 30cqh) rotate(var(--turn)); }
      }
      @keyframes confetti-drift {
        0% { opacity: 0; transform: translate(0, 0) rotate(0deg); }
        12% { opacity: .9; }
        45% { transform: translate(calc(var(--spread) * -.5), 44cqh) rotate(calc(var(--turn) * .45)); }
        80% { opacity: .9; }
        100% { opacity: 0; transform: translate(var(--spread), 104cqh) rotate(var(--turn)); }
      }
      details { padding: 3px 6px; }
      details[open] { inline-size: min(290px, 100vw - 34px); padding: 6px 14px 0; }
      summary {
        list-style: none;
        gap: 5px;
        padding: 0 5px;
        font: 700 15px/1.2 "Segoe UI", sans-serif;
        letter-spacing: -.45px;
      }
      details[open] summary { margin-inline: -5px; }
      summary svg { color: var(--key); stroke: none; }
      summary::after {
        content: "";
        inline-size: 6px;
        block-size: 6px;
        border: solid var(--quiet);
        border-width: 0 1.5px 1.5px 0;
        rotate: 225deg;
        margin: 4px 4px 0 6px;
      }
      details[open] summary::after { rotate: 45deg; margin-block: 0 4px; }
      small {
        margin-inline-start: auto;
        padding-inline-start: 8px;
        color: var(--quiet);
        font: 400 12px/1.2 "Segoe UI", sans-serif;
        letter-spacing: .1px;
      }
      h2 {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        font-size: 15px;
        line-height: 1.45;
        font-weight: 600;
        margin: 5px 0 2px;
        overflow: hidden;
        overflow-wrap: anywhere;
      }
      .timeline {
        display: flex;
        align-items: center;
        gap: 9px;
        color: var(--quiet);
        font-size: 11px;
      }
      input[type=range] {
        flex: 1;
        min-block-size: 26px;
        margin: 0;
        padding: 0;
        cursor: pointer;
        accent-color: var(--key);
      }
      @media (forced-colors: none) {
        input[type=range] { appearance: none; }
        input::-webkit-slider-runnable-track {
          height: 3px;
          border-radius: 2px;
          background: linear-gradient(to right, var(--key) var(--played), var(--rule) var(--played));
        }
        input::-webkit-slider-thumb {
          appearance: none;
          width: 9px;
          height: 9px;
          border-radius: 50%;
          margin-top: -3px;
          background: var(--key);
        }
        input:is(:hover,:focus-visible)::-webkit-slider-thumb { transform: scale(1.3); }
      }
      .controls {
        display: grid;
        grid-template-columns: 1fr 34px 40px 34px 1fr;
        align-items: center;
        gap: 7px;
        margin: 4px -5px 11px;
      }
      .controls button { padding: 0; min-block-size: 34px; }
      .controls svg { inline-size: 19px; block-size: 19px; }
      .controls .play {
        background: var(--key);
        color: var(--on-key);
        min-block-size: 40px;
        border-radius: 50%;
      }
      .controls .play:hover { background: var(--accent); }
      .controls .play svg { inline-size: 21px; block-size: 21px; }
      select, .stop { font-size: 12px; color: var(--quiet); }
      select { inline-size: 100%; padding-inline-start: 1px; }
      option { color: var(--ink); background: var(--paper); }
      .controls .stop { justify-self: end; padding-inline: 5px; }
      .stop:hover { color: var(--accent); }
      details > [role=status]:not(:empty) { margin-block: 0 10px; }
      search {
        display: flex;
        align-items: center;
        gap: 8px;
        border-block-start: 1px solid var(--rule);
        margin-inline: -14px;
        padding: 5px 9px 5px 14px;
        color: var(--quiet);
      }
      search input {
        flex: 1;
        color: var(--ink);
        min-inline-size: 0;
        padding: 0 3px;
      }
      @media (forced-colors: none) {
        search input:focus-visible { outline: 0; }
        search:focus-within { border-block-start-color: var(--accent); }
      }
      search input::placeholder { color: var(--quiet); opacity: 1; }
      search button { font-size: 12px; }
      search button[aria-expanded=true], search:focus-within > svg { color: var(--accent); }
      #playlist { border-block-start: 1px solid var(--rule); margin-inline: -14px; }
      #playlist > div, #playlist > div > div {
        display: flex;
        align-items: center;
        justify-content: space-between;
        min-block-size: 34px;
        font-size: 12px;
        color: var(--quiet);
      }
      #playlist > div { flex-wrap: wrap; padding: 1px 8px 1px 14px; }
      #playlist > div button { padding-inline: 6px; }
      ol {
        position: relative;
        list-style: none;
        margin: 0;
        padding: 0;
        max-block-size: clamp(68px, 100dvh - 318px, 204px);
        overflow: auto;
        overscroll-behavior: contain;
        scrollbar-width: thin;
      }
      li button {
        gap: 9px;
        inline-size: 100%;
        padding-inline: 14px;
        min-block-size: 34px;
        border-radius: 0;
        text-align: start;
      }
      li span { font-size: 12px; color: var(--quiet); }
      li span:nth-child(2) {
        flex: 1;
        font-size: 13px;
        color: inherit;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      li button[aria-current] {
        padding-inline-start: 11px;
        border-inline-start: 3px solid currentColor;
        color: var(--accent);
        font-weight: 600;
        background: var(--playing);
      }
      li [aria-current] span { color: inherit; }
      @media (pointer: coarse) {
        .controls { grid-template-columns: 1fr 44px 44px 44px 1fr; gap: 2px; }
        .controls button, input[type=range], li button { min-block-size: 44px; }
      }
    `);
        const details = element("details");
        details.open = !matchMedia("(max-width: 800px), (max-height: 450px)").matches;
        const summary = element("summary");
        const count = element("small");
        const title = element("h2");
        summary.append(icon("M6.5 5 22 2v13.2c0 2.3-2.4 4.2-5.2 4.2-2 0-3.5-1.1-3.5-2.9 0-2.3 2.5-4.2 5.2-4.2h.5V7.8l-9.5 1.9v8C9.5 20 7 22 4.3 22c-2 0-3.5-1.2-3.5-3 0-2.3 2.5-4.2 5.2-4.2h.5Z", true), "MeloXin", count);

        const timeline = element("div");
        timeline.className = "timeline";
        timeline.hidden = true;
        const elapsed = element("span");
        const duration = element("span");
        const slider = element("input");
        slider.type = "range";
        slider.min = "0";
        slider.step = "1";
        slider.setAttribute("aria-label", "播放进度");
        timeline.append(elapsed, slider, duration);

        // 拖动时预览目标时间，避免播放器的 timeupdate 把滑块拉回原处。
        let previewing = false;

        function paintTime() {
            const value = slider.valueAsNumber;
            elapsed.textContent = time(value);
            slider.style.setProperty("--played", (100 * value / Number(slider.max)) + "%");
            slider.setAttribute("aria-valuetext", elapsed.textContent + " / " + duration.textContent);
        }

        slider.addEventListener("input", event => {
            if (!event.isTrusted || timeline.hidden) return;
            previewing = true;
            paintTime();
        });
        slider.addEventListener("change", event => {
            if (!event.isTrusted || !previewing || timeline.hidden) return;
            previewing = false;
            command("SEEK", {positionSeconds: slider.valueAsNumber});
        });
        slider.addEventListener("pointercancel", () => {
            previewing = false;
        });

        const controls = element("div");
        controls.className = "controls";
        const mode = element("select");
        mode.setAttribute("aria-label", "播放模式");
        for (const [id, label] of Object.entries({
            loop: "列表循环",
            order: "顺序播放",
            shuffle: "随机播放",
            single: "单曲循环"
        })) {
            mode.add(new Option(label, id));
        }
        mode.addEventListener("change", () => command("SET_MODE", {mode: mode.value}));

        function transport(label, action, path) {
            const node = button("", () => command(action));
            node.setAttribute("aria-label", label);
            node.title = label;
            node.append(icon(path, true));
            return node;
        }

        const playPath = "M6.5 4.5v15L19.5 12z";
        const play = transport("继续播放", "PLAY", playPath);
        play.className = "play";
        const stop = button("退出队列", () => command("STOP_QUEUE"));
        stop.className = "stop";
        controls.append(mode,
            transport("上一首", "PREVIOUS", "M5 5v14M19 5.5v13L8.5 12z"),
            play,
            transport("下一首", "NEXT", "M19 5v14M5 5.5v13L15.5 12z"),
            stop);
        const status = element("div");
        status.setAttribute("role", "status");
        details.append(summary, title, timeline, controls, status);
        const updatePlaylist = playlist(command, details, () => showDedication(aside, getVideo?.()));
        // 避免操作搜索框、滑块或按钮时触发视频页的同名快捷键。
        for (const type of ["keydown", "keypress", "keyup"]) {
            details.addEventListener(type, event => event.stopPropagation());
        }
        aside.append(details);

        return {
            host,
            progress(seconds, total) {
                if (!(total >= 1)) {
                    timeline.hidden = true;
                    previewing = false;
                    return;
                }
                if (previewing) return;
                const max = String(Math.floor(total));
                const value = String(Math.floor(seconds));
                if (!timeline.hidden && slider.max === max && slider.value === value) return;
                timeline.hidden = false;
                if (slider.max !== max) {
                    slider.max = max;
                    duration.textContent = time(total);
                }
                slider.value = value;
                paintTime();
            },
            update(session, action, message) {
                updatePlaylist(session);
                title.textContent = title.title = session.item.title;
                count.textContent = `${session.currentIndex + 1} / ${session.total}`;
                mode.value = session.mode;
                if (play.title !== action) {
                    play.title = action;
                    play.setAttribute("aria-label", action);
                    if (action === "重试") play.replaceChildren(icon("M3 4v6h6m-6 0a9 9 0 1 1 2 8"));
                    else play.replaceChildren(icon(action === "暂停" ? "M6 5h3v14H6zM15 5h3v14h-3z" : playPath, true));
                }
                if (message !== status.textContent) {
                    status.textContent = message;
                    if (message) details.open = true;
                }
                if (!host.isConnected) document.body.append(host);
            },
        };
    }

    return {send, panel, surface, element, button};
})();
