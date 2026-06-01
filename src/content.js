(() => {
  "use strict";

  const API = {
    view: "https://api.bilibili.com/x/web-interface/view",
    nav: "https://api.bilibili.com/x/web-interface/nav",
    main: "https://api.bilibili.com/x/v2/reply",
    mainWbi: "https://api.bilibili.com/x/v2/reply/wbi/main",
    nested: "https://api.bilibili.com/x/v2/reply/reply"
  };

  const MIXIN_KEY_ENC_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
    27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
    37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
    22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52
  ];

  const state = {
    running: false,
    cancelled: false,
    rows: [],
    seen: new Set(),
    abortController: null,
    duplicateCount: 0,
    topCount: 0,
    nestedCount: 0,
    requestCount: 0,
    startedAt: 0,
    lastText: "",
    lastSummary: ""
  };

  const OPTION_KEY = "bce-options";
  const DEFAULT_OPTIONS = {
    includeNested: true,
    output: "clipboard_txt"
  };

  function createPanel() {
    if (document.querySelector(".bce-panel")) {
      return;
    }

    const panel = document.createElement("section");
    panel.className = "bce-panel";
    panel.innerHTML = `
      <div class="bce-title">
        <span>B站评论导出</span>
        <div class="bce-title-actions">
          <button class="bce-icon-button" type="button" title="收起" data-bce-collapse>−</button>
          <button class="bce-icon-button" type="button" title="关闭当前页面面板" data-bce-close>×</button>
        </div>
      </div>
      <div class="bce-body">
        <div class="bce-row">
          <label><input type="checkbox" data-bce-nested>含二级评论</label>
          <select class="bce-select" data-bce-output>
            <option value="clipboard_txt">复制文本</option>
            <option value="csv">下载 CSV</option>
            <option value="json">下载 JSON</option>
          </select>
        </div>
        <div class="bce-status" data-bce-status>准备好了。打开视频页后点提取并复制。</div>
        <div class="bce-row">
          <button class="bce-button bce-button-primary" data-bce-start>提取并复制</button>
          <button class="bce-button bce-button-secondary" data-bce-recopy disabled>再复制</button>
          <button class="bce-button bce-button-secondary" data-bce-stop disabled>停止</button>
        </div>
        <div class="bce-muted">默认复制 TXT 语料到剪贴板，适合直接粘给 AI。</div>
      </div>
    `;

    document.documentElement.appendChild(panel);
    restoreOptions(panel);

    panel.querySelector("[data-bce-start]").addEventListener("click", () => {
      const includeNested = panel.querySelector("[data-bce-nested]").checked;
      const output = panel.querySelector("[data-bce-output]").value;
      saveOptions({ includeNested, output });
      startExport({ includeNested, output }).catch((error) => {
        setStatus(state.cancelled ? summaryText("已停止。") : error.message || String(error), state.cancelled ? "" : "error");
        setRunning(false);
        state.abortController = null;
      });
    });

    panel.querySelector("[data-bce-stop]").addEventListener("click", () => {
      cancelExport();
    });

    panel.querySelector("[data-bce-recopy]").addEventListener("click", () => {
      recopyLastText().catch((error) => {
        setStatus(error.message || String(error), "error");
      });
    });

    panel.querySelector("[data-bce-collapse]").addEventListener("click", (event) => {
      event.stopPropagation();
      togglePanel();
    });

    panel.querySelector("[data-bce-close]").addEventListener("click", () => {
      cancelExport();
      panel.remove();
    });

    panel.querySelector("[data-bce-nested]").addEventListener("change", () => {
      saveCurrentOptions(panel);
    });

    panel.querySelector("[data-bce-output]").addEventListener("change", () => {
      saveCurrentOptions(panel);
      updateStartButtonText(panel);
    });

    panel.addEventListener("click", (event) => {
      if (!panel.classList.contains("bce-collapsed")) {
        return;
      }
      if (event.target.closest("[data-bce-collapse]")) {
        return;
      }
      expandPanel();
    });
  }

  function restoreOptions(panel) {
    const options = loadOptions();
    panel.querySelector("[data-bce-nested]").checked = options.includeNested;
    panel.querySelector("[data-bce-output]").value = options.output;
    updateStartButtonText(panel);
  }

  function loadOptions() {
    try {
      return {
        ...DEFAULT_OPTIONS,
        ...JSON.parse(localStorage.getItem(OPTION_KEY) || "{}")
      };
    } catch {
      return { ...DEFAULT_OPTIONS };
    }
  }

  function saveCurrentOptions(panel) {
    saveOptions({
      includeNested: panel.querySelector("[data-bce-nested]").checked,
      output: panel.querySelector("[data-bce-output]").value
    });
  }

  function saveOptions(options) {
    try {
      localStorage.setItem(OPTION_KEY, JSON.stringify({
        ...DEFAULT_OPTIONS,
        ...options
      }));
    } catch {
      // Remembering options is a convenience; exporting should still work without it.
    }
  }

  function updateStartButtonText(panel = document.querySelector(".bce-panel")) {
    if (!panel) {
      return;
    }
    const output = panel.querySelector("[data-bce-output]").value;
    panel.querySelector("[data-bce-start]").textContent = output === "clipboard_txt" ? "提取并复制" : "开始导出";
  }

  function updateRecopyButton(panel = document.querySelector(".bce-panel")) {
    if (!panel) {
      return;
    }
    panel.querySelector("[data-bce-recopy]").disabled = state.running || !state.lastText;
  }

  function togglePanel() {
    const panel = document.querySelector(".bce-panel");
    if (!panel) {
      return;
    }
    if (panel.classList.contains("bce-collapsed")) {
      expandPanel();
      updateRecopyButton();
    } else {
      collapsePanel();
    }
  }

  function collapsePanel() {
    const panel = document.querySelector(".bce-panel");
    if (!panel) {
      return;
    }
    panel.classList.add("bce-collapsed");
    panel.querySelector("[data-bce-collapse]").textContent = "+";
    panel.querySelector("[data-bce-collapse]").title = "展开";
  }

  function expandPanel() {
    const panel = document.querySelector(".bce-panel");
    if (!panel) {
      return;
    }
    panel.classList.remove("bce-collapsed");
    panel.querySelector("[data-bce-collapse]").textContent = "−";
    panel.querySelector("[data-bce-collapse]").title = "收起";
  }

  function cancelExport() {
    if (!state.running) {
      return;
    }
    state.cancelled = true;
    if (state.abortController) {
      state.abortController.abort();
    }
    setRunning(false);
    state.abortController = null;
    setStatus(summaryText("已停止。"));
  }

  function setRunning(running) {
    state.running = running;
    const panel = document.querySelector(".bce-panel");
    if (!panel) {
      return;
    }
    panel.querySelector("[data-bce-start]").disabled = running;
    panel.querySelector("[data-bce-stop]").disabled = !running;
    panel.querySelector("[data-bce-recopy]").disabled = running || !state.lastText;
    panel.querySelector("[data-bce-nested]").disabled = running;
    panel.querySelector("[data-bce-output]").disabled = running;
  }

  function setStatus(text, type = "") {
    const status = document.querySelector("[data-bce-status]");
    if (!status) {
      return;
    }
    status.classList.toggle("bce-error", type === "error");
    status.classList.toggle("bce-success", type === "success");
    status.textContent = text;
  }

  function resetState() {
    state.cancelled = false;
    state.rows = [];
    state.seen = new Set();
    state.abortController = new AbortController();
    state.duplicateCount = 0;
    state.topCount = 0;
    state.nestedCount = 0;
    state.requestCount = 0;
    state.startedAt = Date.now();
  }

  async function startExport(options) {
    if (state.running) {
      return;
    }
    resetState();
    expandPanel();
    setRunning(true);

    const video = await getVideoInfo();
    setStatus(`已识别视频：${video.title || video.bvid}\n开始抓取一级评论...`);

    const topReplies = await fetchTopReplies(video);
    if (state.cancelled) {
      setRunning(false);
      state.abortController = null;
      setStatus(summaryText("已停止，未导出。"));
      return;
    }

    if (options.includeNested) {
      const roots = topReplies.filter((reply) => Number(reply.rcount || 0) > 0);
      setStatus(`${progressText()}\n开始抓取二级评论：${roots.length} 个楼层`);
      await runPool(roots, 4, (reply) => fetchNestedReplies(video, reply));
    }

    if (state.cancelled) {
      setRunning(false);
      state.abortController = null;
      setStatus(summaryText("已停止，未导出。"));
      return;
    }

    if (!state.rows.length) {
      setRunning(false);
      state.abortController = null;
      setStatus("没有抓到评论，可能是评论区关闭、接口限流，或当前页面不是普通视频页。", "error");
      return;
    }

    const result = await exportRows(video, options.output);
    setRunning(false);
    state.abortController = null;
    if (result?.copied === false) {
      setStatus(`${summaryText("已提取，但自动复制被浏览器拦截。")}\n请点「再复制」。`, "error");
      expandPanel();
      updateRecopyButton();
      return;
    }
    setStatus(summaryText(options.output === "clipboard_txt" ? "已复制到剪贴板。" : "导出完成。"), "success");
    window.setTimeout(collapsePanel, 1200);
  }

  async function getVideoInfo() {
    const bvid = getBvid();
    if (!bvid) {
      throw new Error("没有在当前 URL 里找到 BV 号，请确认在 B 站视频页。");
    }

    const data = await apiGet(API.view, { bvid });
    const aid = data?.aid;
    if (!aid) {
      throw new Error("没有解析到 aid，B 站接口返回异常。");
    }

    return {
      bvid,
      aid,
      title: data.title || bvid,
      url: `https://www.bilibili.com/video/${bvid}/`,
      ownerName: data.owner?.name || "",
      ownerMid: data.owner?.mid || "",
      mixinKey: await getWbiMixinKey()
    };
  }

  function getBvid() {
    const match = location.href.match(/\/video\/(BV[a-zA-Z0-9]+)/);
    return match ? match[1] : "";
  }

  async function fetchTopReplies(video) {
    const collected = [];
    let total = 0;
    let page = 1;
    let offset = "";

    while (!state.cancelled) {
      const data = await apiGetWbi(API.mainWbi, {
        type: 1,
        oid: video.aid,
        mode: 3,
        pagination_str: JSON.stringify({ offset }),
        plat: 1,
        web_location: 1315875
      }, video.mixinKey);

      const topReplies = page === 1 && Array.isArray(data?.top_replies) ? data.top_replies : [];
      const replies = Array.isArray(data?.replies) ? data.replies : [];
      const cursor = data?.cursor || {};
      const pagination = cursor.pagination_reply || {};
      total = Number(cursor.all_count || total || replies.length || 0);

      if (!topReplies.length && !replies.length) {
        break;
      }

      for (const reply of [...topReplies, ...replies]) {
        addReply(reply, "一级", "", video);
        collected.push(reply);
      }

      page += 1;
      setStatus(`${progressText()}\n一级评论页：${page - 1}，接口总数：${total || "未知"}`);

      const nextOffset = pagination.next_offset || "";
      if (pagination.is_end || !nextOffset || nextOffset === offset) {
        break;
      }
      offset = nextOffset;
      await sleep(120);
    }

    return collected;
  }

  async function fetchNestedReplies(video, rootReply) {
    if (state.cancelled || !rootReply?.rpid) {
      return;
    }

    const pageSize = 20;
    let total = Number(rootReply.rcount || 0) || Infinity;
    let fetched = 0;
    let page = 1;

    while (!state.cancelled && fetched < total) {
      const data = await apiGet(API.nested, {
        type: 1,
        oid: video.aid,
        root: rootReply.rpid,
        pn: page,
        ps: pageSize
      });

      const replies = Array.isArray(data?.replies) ? data.replies : [];
      total = Number(data?.page?.count || total || replies.length || 0);

      if (!replies.length) {
        break;
      }

      for (const reply of replies) {
        addReply(reply, "二级", String(rootReply.rpid), video);
        fetched += 1;
      }

      page += 1;
      setStatus(`${progressText()}\n正在抓二级评论：root ${rootReply.rpid}`);

      if (replies.length < pageSize) {
        break;
      }
      await sleep(100);
    }
  }

  function addReply(reply, level, rootRpid, video) {
    if (!reply?.rpid) {
      return;
    }

    const rpid = String(reply.rpid);
    if (state.seen.has(rpid)) {
      state.duplicateCount += 1;
      return;
    }
    state.seen.add(rpid);

    if (level === "一级") {
      state.topCount += 1;
    } else {
      state.nestedCount += 1;
    }

    const member = reply.member || {};
    const content = reply.content || {};
    const control = reply.reply_control || {};

    state.rows.push({
      order: state.rows.length + 1,
      video_bvid: video.bvid,
      video_aid: String(video.aid),
      video_title: video.title,
      level,
      rpid,
      root_rpid: rootRpid,
      parent_rpid: reply.parent ? String(reply.parent) : "",
      user_mid: member.mid ? String(member.mid) : "",
      user_name: member.uname || "",
      user_level: member.level_info?.current_level ?? "",
      user_sex: member.sex || "",
      user_space: member.mid ? `https://space.bilibili.com/${member.mid}` : "",
      comment: content.message || "",
      pictures: Array.isArray(content.pictures) ? content.pictures.map((item) => item.img_src).filter(Boolean).join(" ") : "",
      like: reply.like ?? 0,
      reply_count: reply.rcount ?? 0,
      ctime: reply.ctime ? formatTime(reply.ctime) : "",
      ctime_unix: reply.ctime || "",
      location: control.location ? String(control.location).replace("IP属地：", "") : "",
      up_liked: reply.up_action?.like ? "是" : ""
    });
  }

  async function apiGet(url, params) {
    const requestUrl = `${url}?${new URLSearchParams(params).toString()}`;
    let lastError = null;

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        state.requestCount += 1;
        const response = await fetch(requestUrl, {
          credentials: "include",
          signal: state.abortController?.signal,
          headers: {
            accept: "application/json, text/plain, */*"
          }
        });

        if (!response.ok) {
          throw new Error(`接口请求失败：HTTP ${response.status}`);
        }

        const json = await response.json();
        if (json.code !== 0) {
          throw new Error(`B站接口错误：${json.code} ${json.message || ""}`.trim());
        }

        return json.data;
      } catch (error) {
        if (error?.name === "AbortError") {
          throw new Error("已停止。");
        }
        lastError = error;
        if (attempt < 3) {
          await sleep(350 * attempt);
        }
      }
    }

    throw lastError;
  }

  async function apiGetWbi(url, params, mixinKey) {
    return apiGet(url, signWbiParams(params, mixinKey));
  }

  async function getWbiMixinKey() {
    const data = await apiGet(API.nav, {});
    const imgKey = getWbiImageKey(data?.wbi_img?.img_url);
    const subKey = getWbiImageKey(data?.wbi_img?.sub_url);
    const rawKey = `${imgKey}${subKey}`;
    if (rawKey.length < 64) {
      throw new Error("没有拿到有效的 WBI key，无法请求新版评论接口。");
    }
    return MIXIN_KEY_ENC_TAB.map((index) => rawKey[index]).join("").slice(0, 32);
  }

  function getWbiImageKey(url) {
    const text = String(url || "");
    return text.slice(text.lastIndexOf("/") + 1).split(".")[0];
  }

  function signWbiParams(params, mixinKey) {
    const signed = {
      ...params,
      wts: Math.round(Date.now() / 1000)
    };
    const query = Object.keys(signed)
      .sort()
      .map((key) => {
        const value = String(signed[key]).replace(/[!'()*]/g, "");
        return `${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
      })
      .join("&");
    return {
      ...signed,
      w_rid: md5(`${query}${mixinKey}`)
    };
  }

  async function runPool(items, limit, worker) {
    let nextIndex = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (!state.cancelled) {
        const current = nextIndex;
        nextIndex += 1;
        if (current >= items.length) {
          break;
        }
        await worker(items[current], current);
      }
    });
    await Promise.all(workers);
  }

  async function exportRows(video, output) {
    const safeTitle = sanitizeFileName(video.title || video.bvid);
    const stamp = formatStamp(new Date());
    const readableRows = buildReadableRows(state.rows);
    const plainText = toPlainText(readableRows, video);
    state.lastText = plainText;
    state.lastSummary = `${video.title || video.bvid}，${readableRows.length} 条`;
    updateRecopyButton();

    if (output === "clipboard_txt") {
      return { copied: await copyText(plainText, { allowSilentFailure: true }) };
    }

    if (output === "json") {
      downloadFile(`${safeTitle}-评论-${stamp}.json`, JSON.stringify(readableRows, null, 2), "application/json;charset=utf-8");
      return { copied: null };
    }

    const filename = `${safeTitle}-评论-${stamp}.csv`;
    downloadFile(filename, toCsv(readableRows), "text/csv;charset=utf-8");
    return { copied: null };
  }

  function toPlainText(rows, video = {}) {
    const header = [
      `视频标题：${video.title || ""}`,
      `视频链接：${video.url || ""}`,
      "",
      "评论内容："
    ];
    const body = rows.map((row) => {
      if (row.level === "一级") {
        return `一级：${row.comment}`;
      }
      return `  ${row.level}：${row.comment.trim()}`;
    });
    return [...header, ...body].join("\n");
  }

  async function copyText(text, options = {}) {
    if (!text.trim()) {
      throw new Error("没有可复制的评论内容。");
    }

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fall back to the textarea method below.
    }

    const ok = copyTextWithTextarea(text);
    if (ok) {
      return true;
    }

    if (options.allowSilentFailure) {
      return false;
    }

    throw new Error("复制到剪贴板失败，请重新点击「再复制」或改用下载 CSV/JSON。");
  }

  function copyTextWithTextarea(text) {
    const activeElement = document.activeElement;
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "readonly");
    textarea.style.position = "fixed";
    textarea.style.left = "0";
    textarea.style.top = "0";
    textarea.style.width = "1px";
    textarea.style.height = "1px";
    textarea.style.padding = "0";
    textarea.style.border = "0";
    textarea.style.opacity = "0";
    textarea.style.zIndex = "-1";
    document.body.appendChild(textarea);
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    textarea.remove();
    if (activeElement?.focus) {
      activeElement.focus({ preventScroll: true });
    }
    return ok;
  }

  async function recopyLastText() {
    if (!state.lastText) {
      throw new Error("还没有上次提取结果，请先提取一次。");
    }
    await copyText(state.lastText);
    setStatus(`已再次复制上次结果。\n${state.lastSummary}`, "success");
    window.setTimeout(collapsePanel, 800);
  }

  function toCsv(rows) {
    const headers = ["层级", "评论内容"];
    const lines = [headers.map(csvCell).join(",")];
    for (const row of rows) {
      lines.push([row.level, row.comment].map(csvCell).join(","));
    }
    return `\uFEFF${lines.join("\r\n")}`;
  }

  function buildReadableRows(rows) {
    const topRows = rows
      .filter((row) => row.level === "一级")
      .sort((a, b) => a.order - b.order);
    const nestedRows = rows
      .filter((row) => row.level !== "一级")
      .sort((a, b) => a.order - b.order);
    const nestedByRoot = new Map();
    const knownTopRpids = new Set(topRows.map((row) => row.rpid));

    for (const row of nestedRows) {
      const root = row.root_rpid || row.parent_rpid || "";
      if (!nestedByRoot.has(root)) {
        nestedByRoot.set(root, []);
      }
      nestedByRoot.get(root).push(row);
    }

    const output = [];
    for (const topRow of topRows) {
      output.push({
        level: "一级",
        comment: cleanComment(topRow.comment)
      });

      const children = nestedByRoot.get(topRow.rpid) || [];
      for (const child of children) {
        output.push({
          level: child.parent_rpid && child.parent_rpid !== topRow.rpid ? "楼中楼" : "二级",
          comment: `  ${cleanComment(child.comment)}`
        });
      }
    }

    for (const row of nestedRows) {
      if (knownTopRpids.has(row.root_rpid)) {
        continue;
      }
      output.push({
        level: row.parent_rpid ? "楼中楼" : "二级",
        comment: `  ${cleanComment(row.comment)}`
      });
    }

    return output.filter((row) => row.comment.trim());
  }

  function cleanComment(comment) {
    let text = String(comment || "").trim();
    let previous = "";
    while (text && text !== previous) {
      previous = text;
      text = text.replace(/^回复\s*@?[^:：]+[:：]\s*/u, "").trim();
    }
    return text;
  }

  function csvCell(value) {
    const text = value == null ? "" : String(value);
    return `"${text.replace(/"/g, '""')}"`;
  }

  function downloadFile(filename, content, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function progressText() {
    return [
      `已抓：${state.rows.length} 条`,
      `一级：${state.topCount}`,
      `二级：${state.nestedCount}`,
      `去重跳过：${state.duplicateCount}`,
      `请求：${state.requestCount}`
    ].join("  ");
  }

  function summaryText(prefix) {
    const seconds = ((Date.now() - state.startedAt) / 1000).toFixed(1);
    return `${prefix}\n${progressText()}\n耗时：${seconds}s`;
  }

  function formatTime(unixSeconds) {
    const date = new Date(Number(unixSeconds) * 1000);
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function formatStamp(date) {
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  }

  function sanitizeFileName(name) {
    return String(name).replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim().slice(0, 80) || "bilibili";
  }

  function md5(input) {
    function safeAdd(x, y) {
      const lsw = (x & 0xffff) + (y & 0xffff);
      const msw = (x >> 16) + (y >> 16) + (lsw >> 16);
      return (msw << 16) | (lsw & 0xffff);
    }

    function bitRotateLeft(num, cnt) {
      return (num << cnt) | (num >>> (32 - cnt));
    }

    function md5Cmn(q, a, b, x, s, t) {
      return safeAdd(bitRotateLeft(safeAdd(safeAdd(a, q), safeAdd(x, t)), s), b);
    }

    function md5F(a, b, c, d, x, s, t) {
      return md5Cmn((b & c) | (~b & d), a, b, x, s, t);
    }

    function md5G(a, b, c, d, x, s, t) {
      return md5Cmn((b & d) | (c & ~d), a, b, x, s, t);
    }

    function md5H(a, b, c, d, x, s, t) {
      return md5Cmn(b ^ c ^ d, a, b, x, s, t);
    }

    function md5I(a, b, c, d, x, s, t) {
      return md5Cmn(c ^ (b | ~d), a, b, x, s, t);
    }

    function binlMd5(x, len) {
      x[len >> 5] |= 0x80 << (len % 32);
      x[(((len + 64) >>> 9) << 4) + 14] = len;

      let a = 1732584193;
      let b = -271733879;
      let c = -1732584194;
      let d = 271733878;

      for (let i = 0; i < x.length; i += 16) {
        const olda = a;
        const oldb = b;
        const oldc = c;
        const oldd = d;

        a = md5F(a, b, c, d, x[i], 7, -680876936);
        d = md5F(d, a, b, c, x[i + 1], 12, -389564586);
        c = md5F(c, d, a, b, x[i + 2], 17, 606105819);
        b = md5F(b, c, d, a, x[i + 3], 22, -1044525330);
        a = md5F(a, b, c, d, x[i + 4], 7, -176418897);
        d = md5F(d, a, b, c, x[i + 5], 12, 1200080426);
        c = md5F(c, d, a, b, x[i + 6], 17, -1473231341);
        b = md5F(b, c, d, a, x[i + 7], 22, -45705983);
        a = md5F(a, b, c, d, x[i + 8], 7, 1770035416);
        d = md5F(d, a, b, c, x[i + 9], 12, -1958414417);
        c = md5F(c, d, a, b, x[i + 10], 17, -42063);
        b = md5F(b, c, d, a, x[i + 11], 22, -1990404162);
        a = md5F(a, b, c, d, x[i + 12], 7, 1804603682);
        d = md5F(d, a, b, c, x[i + 13], 12, -40341101);
        c = md5F(c, d, a, b, x[i + 14], 17, -1502002290);
        b = md5F(b, c, d, a, x[i + 15], 22, 1236535329);

        a = md5G(a, b, c, d, x[i + 1], 5, -165796510);
        d = md5G(d, a, b, c, x[i + 6], 9, -1069501632);
        c = md5G(c, d, a, b, x[i + 11], 14, 643717713);
        b = md5G(b, c, d, a, x[i], 20, -373897302);
        a = md5G(a, b, c, d, x[i + 5], 5, -701558691);
        d = md5G(d, a, b, c, x[i + 10], 9, 38016083);
        c = md5G(c, d, a, b, x[i + 15], 14, -660478335);
        b = md5G(b, c, d, a, x[i + 4], 20, -405537848);
        a = md5G(a, b, c, d, x[i + 9], 5, 568446438);
        d = md5G(d, a, b, c, x[i + 14], 9, -1019803690);
        c = md5G(c, d, a, b, x[i + 3], 14, -187363961);
        b = md5G(b, c, d, a, x[i + 8], 20, 1163531501);
        a = md5G(a, b, c, d, x[i + 13], 5, -1444681467);
        d = md5G(d, a, b, c, x[i + 2], 9, -51403784);
        c = md5G(c, d, a, b, x[i + 7], 14, 1735328473);
        b = md5G(b, c, d, a, x[i + 12], 20, -1926607734);

        a = md5H(a, b, c, d, x[i + 5], 4, -378558);
        d = md5H(d, a, b, c, x[i + 8], 11, -2022574463);
        c = md5H(c, d, a, b, x[i + 11], 16, 1839030562);
        b = md5H(b, c, d, a, x[i + 14], 23, -35309556);
        a = md5H(a, b, c, d, x[i + 1], 4, -1530992060);
        d = md5H(d, a, b, c, x[i + 4], 11, 1272893353);
        c = md5H(c, d, a, b, x[i + 7], 16, -155497632);
        b = md5H(b, c, d, a, x[i + 10], 23, -1094730640);
        a = md5H(a, b, c, d, x[i + 13], 4, 681279174);
        d = md5H(d, a, b, c, x[i], 11, -358537222);
        c = md5H(c, d, a, b, x[i + 3], 16, -722521979);
        b = md5H(b, c, d, a, x[i + 6], 23, 76029189);
        a = md5H(a, b, c, d, x[i + 9], 4, -640364487);
        d = md5H(d, a, b, c, x[i + 12], 11, -421815835);
        c = md5H(c, d, a, b, x[i + 15], 16, 530742520);
        b = md5H(b, c, d, a, x[i + 2], 23, -995338651);

        a = md5I(a, b, c, d, x[i], 6, -198630844);
        d = md5I(d, a, b, c, x[i + 7], 10, 1126891415);
        c = md5I(c, d, a, b, x[i + 14], 15, -1416354905);
        b = md5I(b, c, d, a, x[i + 5], 21, -57434055);
        a = md5I(a, b, c, d, x[i + 12], 6, 1700485571);
        d = md5I(d, a, b, c, x[i + 3], 10, -1894986606);
        c = md5I(c, d, a, b, x[i + 10], 15, -1051523);
        b = md5I(b, c, d, a, x[i + 1], 21, -2054922799);
        a = md5I(a, b, c, d, x[i + 8], 6, 1873313359);
        d = md5I(d, a, b, c, x[i + 15], 10, -30611744);
        c = md5I(c, d, a, b, x[i + 6], 15, -1560198380);
        b = md5I(b, c, d, a, x[i + 13], 21, 1309151649);
        a = md5I(a, b, c, d, x[i + 4], 6, -145523070);
        d = md5I(d, a, b, c, x[i + 11], 10, -1120210379);
        c = md5I(c, d, a, b, x[i + 2], 15, 718787259);
        b = md5I(b, c, d, a, x[i + 9], 21, -343485551);

        a = safeAdd(a, olda);
        b = safeAdd(b, oldb);
        c = safeAdd(c, oldc);
        d = safeAdd(d, oldd);
      }
      return [a, b, c, d];
    }

    function str2binl(str) {
      const bin = [];
      const mask = 255;
      for (let i = 0; i < str.length * 8; i += 8) {
        bin[i >> 5] |= (str.charCodeAt(i / 8) & mask) << (i % 32);
      }
      return bin;
    }

    function binl2hex(binarray) {
      const hexTab = "0123456789abcdef";
      let str = "";
      for (let i = 0; i < binarray.length * 4; i += 1) {
        const byte = (binarray[i >> 2] >> ((i % 4) * 8)) & 255;
        str += hexTab.charAt((byte >>> 4) & 15) + hexTab.charAt(byte & 15);
      }
      return str;
    }

    const utf8 = unescape(encodeURIComponent(input));
    return binl2hex(binlMd5(str2binl(utf8), utf8.length * 8));
  }

  function sleep(ms) {
    return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
  }

  createPanel();
})();
